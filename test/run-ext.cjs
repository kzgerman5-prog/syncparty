// Extension test: a web room picks a "streaming" video, two extension tabs keep it in sync.
// Also loads the real unpacked extension to make sure its background worker starts.
// Run: node test/run-ext.cjs path/to/test.webm
const path = require('path');
const os = require('os');
const fs = require('fs');
const { chromium } = require('playwright');
const startServer = require('./server.cjs');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (c, label, extra = '') => { console.log((c ? 'PASS ' : 'FAIL ') + label + (extra ? '  ' + extra : '')); if (!c) failures++; };

(async () => {
  const { server, base } = await startServer(process.argv[2]);

  // ---- 1. Real extension loads and its worker runs
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-ext-'));
  const extDir = path.resolve(__dirname, '..', 'extension');
  const pctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + extDir, '--load-extension=' + extDir],
  });
  let [sw] = pctx.serviceWorkers();
  if (!sw) sw = await pctx.waitForEvent('serviceworker', { timeout: 10000 }).catch(() => null);
  check(!!sw, 'extension background worker starts');
  if (sw) {
    const info = await sw.evaluate(() => ({ hasLib: typeof self.supabase?.createClient, hasCfg: !!self.SYNCPARTY_CONFIG?.url }));
    check(info.hasLib === 'function' && info.hasCfg, 'worker has supabase-js and config', JSON.stringify(info));
    const made = await sw.evaluate(() => { try { const c = self.supabase.createClient(self.SYNCPARTY_CONFIG.url, self.SYNCPARTY_CONFIG.publishableKey, { auth: { persistSession: false } }); return typeof c.channel; } catch (e) { return 'error: ' + e.message; } });
    check(made === 'function', 'worker can create a Realtime client', made);
    const extId = sw.url().split('/')[2];
    const pop = await pctx.newPage();
    const perr = [];
    pop.on('pageerror', e => perr.push(e.message));
    await pop.goto('chrome-extension://' + extId + '/popup.html');
    await sleep(500);
    check(await pop.isVisible('#unsupported') || await pop.isVisible('#joinForm'), 'popup opens', perr.join(' | '));
    await pop.setViewportSize({ width: 320, height: 300 });
    await pop.screenshot({ path: (process.argv[3] || '/tmp') + '/9-extension-popup.png' });
  }
  await pctx.close();

  // ---- 2. Sync logic, with the harness standing in for a streaming site
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  const watch = (p, who) => p.on('pageerror', e => errors.push(who + ': ' + e.message));

  const H = await ctx.newPage(); watch(H, 'host-web');
  await H.goto(base);
  await H.click('#view-landing .hero [data-intent="create"]');
  await H.fill('#displayName', 'Alex');
  await H.click('[data-action="create-room"]');
  await H.waitForSelector('#view-room:not([hidden])');
  const code = await H.evaluate(() => window.__syncparty.S.code);
  const hostId = await H.evaluate(() => window.__syncparty.S.sessionId);
  await H.click('.seg-btn[data-source="ext"]');
  await H.fill('#videoUrl', base + 'test/ext-harness.html');
  await H.click('[data-action="load-video"]');
  await sleep(300);
  check(await H.isVisible('.ext-panel'), 'host room shows the streaming panel');

  const G = await ctx.newPage(); watch(G, 'guest-web');
  await G.goto(base + '?room=' + code);
  await G.fill('#displayName', 'Sara');
  await G.click('[data-action="create-room"]');
  await G.waitForSelector('#view-room:not([hidden])');
  await sleep(700);
  check(await G.isVisible('.ext-panel'), 'guest room shows the streaming panel');
  const guestId = await G.evaluate(() => window.__syncparty.S.sessionId);

  const E1 = await ctx.newPage(); watch(E1, 'host-tab');
  await E1.goto(base + 'test/ext-harness.html#syncparty=' + code + '&sp_owner=' + hostId + '&sp_name=Alex');
  const E2 = await ctx.newPage(); watch(E2, 'guest-tab');
  await E2.goto(base + 'test/ext-harness.html#syncparty=' + code + '&sp_owner=' + guestId + '&sp_name=Sara');
  await sleep(2500);

  const extState = async p => p.evaluate(() => new Promise(r => {
    const h = e => { if (e.data?.__syncpartyTestReply) { removeEventListener('message', h); r(e.data.__syncpartyTestReply); } };
    addEventListener('message', h); postMessage({ __syncpartyTest: 'state' }, '*');
  }));
  check((await extState(E1)).host === true, 'host\'s streaming tab controls playback');
  check((await extState(E2)).host === false, 'guest\'s streaming tab follows');

  await E1.evaluate(() => document.getElementById('v').play());
  await sleep(4000);
  const t1 = await E1.evaluate(() => document.getElementById('v').currentTime);
  const t2 = await E2.evaluate(() => document.getElementById('v').currentTime);
  const playing2 = await E2.evaluate(() => !document.getElementById('v').paused);
  check(playing2, 'guest tab starts playing');
  check(Math.abs(t1 - t2) < 1.6, 'guest tab within 1.5s of host tab', `host ${t1.toFixed(2)} guest ${t2.toFixed(2)}`);

  await E1.evaluate(() => { const v = document.getElementById('v'); v.currentTime = v.currentTime + 20; });
  await sleep(2500);
  const s1 = await E1.evaluate(() => document.getElementById('v').currentTime);
  const s2 = await E2.evaluate(() => document.getElementById('v').currentTime);
  check(Math.abs(s1 - s2) < 1.6 && s1 > 20, 'guest tab follows a jump', `host ${s1.toFixed(2)} guest ${s2.toFixed(2)}`);

  await E1.evaluate(() => document.getElementById('v').pause());
  await sleep(1500);
  check(await E2.evaluate(() => document.getElementById('v').paused), 'guest tab pauses with host tab');
  const status = await G.textContent('#extStatus');
  check(/PAUSED|PLAYING/.test(status), 'web room shows the streaming status', status);

  // Hand host to Sara in the web room: her streaming tab should take control.
  H.on('dialog', d => d.accept());
  await H.click('[data-action="toggle-people"]');
  await H.selectOption('#peopleList select', 'host');
  await sleep(1500);
  check((await extState(E2)).host === true, 'new host\'s streaming tab takes control');
  check((await extState(E1)).host === false, 'old host\'s streaming tab now follows');

  check(errors.length === 0, 'no page errors', errors.join(' | '));
  await browser.close();
  server.close();
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
