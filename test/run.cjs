// End-to-end test: three people in one room, with mocked Realtime between tabs.
// Run: node test/run.cjs [path/to/test.webm] [screenshotDir]
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const VIDEO = process.argv[2];
const SHOTS = process.argv[3] || path.join(ROOT, 'test', 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.webm': 'video/webm', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/vendor/supabase.js') p = '/test/mock-supabase.js';
  let file = p === '/media/test.webm' ? VIDEO : path.join(ROOT, p.endsWith('/') ? p + 'index.html' : p);
  if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end('nf'); }
  const stat = fs.statSync(file);
  const type = TYPES[path.extname(file)] || 'application/octet-stream';
  const range = req.headers.range;
  if (range) {
    const [s, e] = range.replace('bytes=', '').split('-');
    const start = Number(s), end = e ? Number(e) : stat.size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(file).pipe(res);
});

const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
function check(cond, label, extra = '') {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

(async () => {
  await new Promise(r => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, permissions: ['microphone', 'camera'] });
  const errors = [];
  const watch = (page, who) => {
    page.on('pageerror', e => errors.push(who + ': ' + e.message));
    page.on('console', m => { if (m.type() === 'error' && !/youtube|favicon|ERR_|404/i.test(m.text())) errors.push(who + ' console: ' + m.text()); });
  };

  // ---- Host creates a room
  const A = await ctx.newPage(); watch(A, 'A');
  await A.goto(base);
  check(await A.isVisible('#view-landing'), 'landing shows');
  await A.screenshot({ path: SHOTS + '/1-landing.png' });
  await A.click('#view-landing .hero [data-intent="create"]');
  check(await A.isVisible('#view-join'), 'join view shows');
  await A.fill('#displayName', 'Alex');
  await A.screenshot({ path: SHOTS + '/2-join.png' });
  await A.click('[data-action="create-room"]');
  await A.waitForSelector('#view-room:not([hidden])');
  check(await A.evaluate(() => document.body.classList.contains('is-host')), 'creator is host');
  const code = await A.evaluate(() => window.__syncparty.S.code);
  check(/^[A-Z0-9]{10}$/.test(code), 'room code made', code);

  // ---- Guest joins from the invite link
  const B = await ctx.newPage(); watch(B, 'B');
  await B.goto(base + '?room=' + code);
  check(await B.isVisible('#view-join'), 'invite opens join view');
  check((await B.textContent('[data-action="create-room"]')).includes('PARTY-' + code), 'big button says Join PARTY-code');
  await B.fill('#displayName', 'Sara');
  await B.click('[data-action="create-room"]');
  await B.waitForSelector('#view-room:not([hidden])');
  await sleep(600);
  check(await B.evaluate(() => !document.body.classList.contains('is-host')), 'joiner is guest');
  check((await A.textContent('#presentCount')) === '2 PRESENT', 'host sees 2 present', await A.textContent('#presentCount'));
  check((await B.textContent('#guestStatus')).includes('Alex is hosting'), 'guest sees host', await B.textContent('#guestStatus'));

  // ---- Load a video and play
  await A.click('.seg-btn[data-source="mp4"]');
  await A.fill('#videoUrl', base + 'media/test.webm');
  await A.click('[data-action="load-video"]');
  await B.waitForFunction(() => window.__syncparty.player.ready, null, { timeout: 8000 });
  check(true, 'guest loaded the same video');
  await A.click('#playBtn');
  await sleep(3500);
  let tA = await A.evaluate(() => window.__syncparty.player.time());
  let tB = await B.evaluate(() => window.__syncparty.player.time());
  check(await B.evaluate(() => window.__syncparty.player.isPlaying()), 'guest is playing');
  check(Math.abs(tA - tB) < 1.0, 'guest within 1s of host after play', `host ${tA.toFixed(2)} guest ${tB.toFixed(2)}`);

  // seek forward 10s
  await A.click('[data-action="seek"][data-delta="10"]');
  await sleep(2500);
  tA = await A.evaluate(() => window.__syncparty.player.time());
  tB = await B.evaluate(() => window.__syncparty.player.time());
  check(Math.abs(tA - tB) < 1.2 && tA > 12, 'guest follows a +10s seek', `host ${tA.toFixed(2)} guest ${tB.toFixed(2)}`);

  // guest drifts on its own: the room pulls it back
  await B.evaluate(() => { window.__syncparty.player.seek(window.__syncparty.player.time() + 6); });
  await sleep(3500);
  tA = await A.evaluate(() => window.__syncparty.player.time());
  tB = await B.evaluate(() => window.__syncparty.player.time());
  check(Math.abs(tA - tB) < 1.2, 'drifted guest is pulled back', `host ${tA.toFixed(2)} guest ${tB.toFixed(2)}`);

  // pause
  await A.click('#playBtn');
  await sleep(1500);
  check(!(await B.evaluate(() => window.__syncparty.player.isPlaying())), 'guest pauses with host');
  await A.screenshot({ path: SHOTS + '/3-room-host.png' });

  // ---- Chat with mention
  await B.fill('#chatInput', 'hi @Al');
  await B.dispatchEvent('#chatInput', 'input');
  await B.press('#chatInput', 'Enter'); // picks @Alex from the list
  check((await B.inputValue('#chatInput')) === 'hi @Alex ', 'Enter completes the mention', await B.inputValue('#chatInput'));
  await B.press('#chatInput', 'Enter'); // sends
  await sleep(500);
  check(await A.locator('.msg.mention').count() === 1, 'host gets the mention');

  // ---- Third person, then a 3-way call
  const C = await ctx.newPage(); watch(C, 'C');
  await C.goto(base + '?room=' + code);
  await C.fill('#displayName', 'Omar');
  await C.click('[data-action="create-room"]');
  await C.waitForSelector('#view-room:not([hidden])');
  await sleep(800);
  check((await C.evaluate(() => window.__syncparty.player.ready)), 'late joiner gets the video');

  await A.click('[data-action="call-join"][data-cam="0"]');
  await B.click('[data-action="call-join"][data-cam="1"]');
  await C.click('[data-action="call-join"][data-cam="0"]');
  const connected = p => p.evaluate(() => [...window.__syncparty.call.peers.values()].filter(x => x.pc.connectionState === 'connected').length);
  let ok = false;
  for (let i = 0; i < 30 && !ok; i++) { await sleep(500); ok = (await connected(A)) === 2 && (await connected(B)) === 2 && (await connected(C)) === 2; }
  check(ok, '3-way call: everyone connected to everyone', `A ${await connected(A)} B ${await connected(B)} C ${await connected(C)}`);
  check(await A.locator('#tiles .tile').count() === 3, 'host sees 3 call tiles');
  const remoteHasAudio = await A.evaluate(() => [...window.__syncparty.call.peers.values()].every(p => p.stream.getAudioTracks().length > 0));
  check(remoteHasAudio, 'audio arrives from both peers');
  const bVideo = await A.evaluate(id => window.__syncparty.call.peers.get(id)?.stream.getVideoTracks().length, await B.evaluate(() => window.__syncparty.S.sessionId));
  check(bVideo > 0, 'camera video arrives from Sara');

  // camera on mid-call (no renegotiation needed)
  await C.click('[data-action="call-cam"]');
  await sleep(1500);
  const cCam = await A.evaluate(() => window.__syncparty.members().find(m => m.name === 'Omar')?.cam);
  check(cCam === true, 'turning a camera on mid-call shows for others');
  await A.screenshot({ path: SHOTS + '/4-room-call.png' });

  // mute
  await B.click('#micBtn');
  await sleep(600);
  check(await A.evaluate(() => window.__syncparty.members().find(m => m.name === 'Sara')?.mic === false), 'mute shows for others');

  // Omar leaves the call; others drop the link
  await C.click('[data-action="call-leave"]');
  await sleep(800);
  check((await connected(A)) === 1, 'leaving the call closes links', String(await connected(A)));

  // ---- Reaction
  await B.click('.react[data-react="laugh"]');
  await sleep(300);
  check(await A.locator('.floater').count() >= 1, 'reaction floats for others');

  // ---- Host leaves: host passes to the earliest guest
  await A.click('.room-bar [data-action="leave-room"]');
  await sleep(1500);
  check(await B.evaluate(() => window.__syncparty.S.role) === 'host', 'host leaving hands host to Sara');
  check(await C.evaluate(() => window.__syncparty.S.role) === 'guest', 'Omar stays guest');
  check(await A.isVisible('#view-landing'), 'leaver returns to landing');

  // ---- Reload keeps you in the room
  await C.reload();
  await C.waitForSelector('#view-room:not([hidden])', { timeout: 5000 });
  check(true, 'reload drops you back into the room');

  // ---- Mobile layout screenshots
  const M = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const P = await M.newPage(); watch(P, 'Phone');
  await P.goto(base);
  await P.screenshot({ path: SHOTS + '/5-phone-landing.png' });
  await P.goto(base + '?room=' + code);
  await P.screenshot({ path: SHOTS + '/6-phone-join.png' });
  // phone in its own context can't see the BroadcastChannel room, so it shows the room shell only
  await P.fill('#displayName', 'Priya');
  await P.click('[data-action="create-room"]');
  await P.waitForSelector('#view-room:not([hidden])');
  await sleep(500);
  await P.screenshot({ path: SHOTS + '/7-phone-room.png', fullPage: true });
  const overflow = await P.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check(!overflow, 'no sideways scroll on a phone');

  // dark theme shot
  await B.click('.room-bar .theme-toggle');
  await B.mouse.move(5, 500);
  await sleep(500);
  await B.screenshot({ path: SHOTS + '/8-room-dark.png' });

  check(errors.length === 0, 'no page errors', errors.slice(0, 8).join(' | '));
  await browser.close();
  server.close();
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
