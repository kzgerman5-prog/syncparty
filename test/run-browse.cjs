// Browse page test: TMDB and the Internet Archive are replaced with fixed sample answers.
// Run: node test/run-browse.cjs path/to/test.webm [screenshotDir]
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const startServer = require('./server.cjs');

const VIDEO = process.argv[2];
const SHOTS = process.argv[3] || '/tmp';
const ICON = fs.readFileSync(path.join(__dirname, '..', 'icons', 'icon-512.png'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (c, label, extra = '') => { console.log((c ? 'PASS ' : 'FAIL ') + label + (extra ? '  ' + extra : '')); if (!c) failures++; };

const names = ['Midnight Run', 'Paper Moon', 'Glass Harbor', 'The Long Field', 'Neon Rain', 'Quiet Hours', 'Second Sun', 'Low Tide', 'Red Line', 'North Window'];
const results = (type, n = 10) => ({ results: names.slice(0, n).map((t, i) => ({ id: 100 + i, media_type: type, title: type === 'movie' ? t : undefined, name: type === 'tv' ? t : undefined, release_date: '2024-05-0' + (i % 9 + 1), first_air_date: '2023-01-0' + (i % 9 + 1), poster_path: '/p' + i + '.jpg', backdrop_path: '/b' + i + '.jpg', overview: 'A sample overview for ' + t + '.', vote_average: 7.4 })) });

async function mockApis(ctx, withKey) {
  await ctx.route('**/config.js', async route => {
    const res = await route.fetch();
    route.fulfill({ response: res, body: (await res.text()) + (withKey ? "\nwindow.SYNCPARTY_CONFIG.tmdbApiKey='testkey';window.SYNCPARTY_CONFIG.watchRegion='IN';" : "\nwindow.SYNCPARTY_CONFIG.tmdbApiKey='';window.SYNCPARTY_CONFIG.watchRegion='IN';") });
  });
  await ctx.route('https://api.themoviedb.org/**', route => {
    const u = new URL(route.request().url());
    if (u.searchParams.get('api_key') !== 'testkey') return route.fulfill({ status: 401, body: '{}' });
    let body;
    if (u.pathname.endsWith('/watch/providers')) body = { results: { IN: { link: 'https://www.themoviedb.org/movie/100/watch', flatrate: [{ provider_name: 'Netflix', logo_path: '/n.png' }, { provider_name: 'Amazon Prime Video', logo_path: '/a.png' }, { provider_name: 'Zee5', logo_path: '/z.png' }], rent: [{ provider_name: 'Apple TV' }] } } };
    else if (u.pathname.includes('/search/multi')) body = { results: [...results('movie', 3).results, { id: 9, media_type: 'person', name: 'Someone' }] };
    else if (u.pathname.includes('/tv')) body = results('tv');
    else body = results(u.pathname.includes('trending') ? 'movie' : 'movie');
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  await ctx.route('https://image.tmdb.org/**', route => route.fulfill({ contentType: 'image/png', body: ICON }));
  await ctx.route('https://archive.org/advancedsearch.php**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ response: { docs: [{ identifier: 'night_of_the_living_dead', title: 'Night of the Living Dead', year: '1968', description: 'A public domain classic.' }, { identifier: 'his_girl_friday', title: 'His Girl Friday', year: '1940' }] } }) }));
  await ctx.route('https://archive.org/services/img/**', route => route.fulfill({ contentType: 'image/png', body: ICON }));
  await ctx.route('https://archive.org/metadata/**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ files: [{ name: 'film.ogv', format: 'Ogg Video' }, { name: 'film_512kb.mp4', format: '512Kb MPEG4' }] }) }));
  await ctx.route('https://archive.org/download/**', route => route.fulfill({ contentType: 'video/webm', body: fs.readFileSync(VIDEO) }));
  await ctx.route('https://www.netflix.com/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Netflix stand-in</title>' }));
}

(async () => {
  const { server, base } = await startServer(VIDEO);
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const errors = [];

  // ---- Without a TMDB key: only the free row, plus a note
  const c0 = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await mockApis(c0, false);
  const N = await c0.newPage();
  N.on('pageerror', e => errors.push('nokey: ' + e.message));
  await N.goto(base);
  await N.click('#view-landing .hero [data-intent="create"]');
  await N.fill('#displayName', 'Alex');
  await N.click('[data-action="create-room"]');
  await N.waitForSelector('#view-room:not([hidden])');
  check(await N.isHidden('#browse'), 'browse hidden until Streaming is picked');
  await N.click('.seg-btn[data-source="ext"]');
  await sleep(800);
  check(await N.isVisible('.browse-input'), 'big search bar shows on Streaming');
  check(await N.isVisible('.browse-note'), 'without a key: explains how to add one');
  check(await N.locator('.poster:not(.skeleton)').count() === 2, 'without a key: free films still show');
  await c0.close();

  // ---- With a key
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await mockApis(ctx, true);
  const H = await ctx.newPage();
  H.on('pageerror', e => errors.push('host: ' + e.message));
  await H.goto(base);
  await H.click('#view-landing .hero [data-intent="create"]');
  await H.fill('#displayName', 'Alex');
  await H.click('[data-action="create-room"]');
  await H.waitForSelector('#view-room:not([hidden])');
  const code = await H.evaluate(() => window.__syncparty.S.code);

  const G = await ctx.newPage();
  G.on('pageerror', e => errors.push('guest: ' + e.message));
  await G.goto(base + '?room=' + code);
  await G.fill('#displayName', 'Sara');
  await G.click('[data-action="create-room"]');
  await G.waitForSelector('#view-room:not([hidden])');
  check(await G.isHidden('#browse'), 'guests don\'t get the browse page');

  await H.click('.seg-btn[data-source="ext"]');
  await sleep(1200);
  const rows = await H.locator('.browse-row h3').allTextContents();
  check(rows.length === 7, '6 catalogue rows + free row', rows.join(' | '));
  check(await H.locator('.tile-row').first().locator('.poster:not(.skeleton)').count() === 10, 'trending row has posters');
  await H.locator('#browse').scrollIntoViewIfNeeded();
  await H.screenshot({ path: SHOTS + '/10-browse.png', fullPage: false });

  // search
  await H.fill('#browseQuery', 'midnight');
  await sleep(900);
  check(await H.locator('.tile-grid .poster').count() === 3, 'search shows results, people filtered out');
  check((await H.locator('.browse-row h3').allTextContents()).some(t => t.startsWith('FREE TO WATCH')), 'search also checks free films');
  await H.screenshot({ path: SHOTS + '/11-search.png' });

  // open a title
  await H.locator('.tile-grid .poster').first().click();
  await H.waitForSelector('#titleDialog[open] .td-providers');
  const buttons = await H.locator('#titleDialog .provider').allTextContents();
  check(buttons.some(b => b.includes('Watch together on Netflix')) && buttons.some(b => b.includes('Watch together on Prime Video')), 'dialog offers synced Netflix and Prime', buttons.join(' | '));
  check(buttons.some(b => b.includes('Zee5')), 'unsupported service shows as a plain link');
  check((await H.textContent('#titleDialog')).includes('Rent or buy: Apple TV'), 'rent/buy listed');
  await H.screenshot({ path: SHOTS + '/12-title.png' });

  const [popup] = await Promise.all([ctx.waitForEvent('page'), H.locator('#titleDialog .provider', { hasText: 'Netflix' }).click()]);
  await popup.waitForLoadState().catch(() => {});
  const purl = popup.url();
  check(purl.startsWith('https://www.netflix.com/search?q=Midnight%20Run#syncparty=' + code), 'opens Netflix search for the title, synced to the room', purl);
  await popup.close();
  await sleep(600);
  check((await G.textContent('.ext-panel h3')) === 'Midnight Run on Netflix', 'guest sees what\'s being watched', await G.textContent('.ext-panel h3'));
  check((await G.textContent('#nowTitle')) === 'Midnight Run', 'room title updates');

  // free film plays in the room
  await H.fill('#browseQuery', '');
  await H.dispatchEvent('#browseQuery', 'input');
  await sleep(900);
  await H.locator('.browse-row', { hasText: 'FREE TO WATCH' }).locator('.poster').first().click();
  await H.click('#titleDialog >> text=Play in the room for everyone');
  await sleep(1500);
  check(await H.evaluate(() => window.__syncparty.S.video?.url.endsWith('/night_of_the_living_dead/film_512kb.mp4')), 'picks the MP4 file from the Archive');
  await H.click('#playBtn');
  await sleep(2500);
  check(await G.evaluate(() => window.__syncparty.player.isPlaying()), 'free film plays for the guest too');
  check((await G.textContent('#nowTitle')) === 'Night of the Living Dead', 'guest sees the film title');

  // phone width
  const P = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await mockApis(P, true);
  const M = await P.newPage();
  await M.goto(base);
  await M.click('#view-landing .hero [data-intent="create"]');
  await M.fill('#displayName', 'Priya');
  await M.click('[data-action="create-room"]');
  await M.waitForSelector('#view-room:not([hidden])');
  await M.click('.seg-btn[data-source="ext"]');
  await sleep(1000);
  await M.locator('#browse').scrollIntoViewIfNeeded();
  await M.screenshot({ path: SHOTS + '/13-browse-phone.png' });
  check(!(await M.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), 'no sideways scroll on a phone');

  check(errors.length === 0, 'no page errors', errors.join(' | '));
  await browser.close();
  server.close();
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
