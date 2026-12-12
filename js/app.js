// Syncparty v2 — rooms, sync, chat and calls over Supabase Realtime (broadcast + presence).
import { $, config, store, sessionId, makeCode, normalizeCode, displayCode, cleanName, toast, copyText, el, fmtTime, recentRooms, rememberRoom, applyTheme, initTheme } from './util.js';
import { initAuth, onAuth, currentUser, displayNameOf, signInWithEmail, signInWithGoogle, signOut, saveDisplayName, providers } from './auth.js';
import { Player, parseYouTube, serviceName } from './player.js';
import { Call } from './call.js';
import { Browse } from './browse.js';

const S = {
  sessionId: sessionId(),
  name: '',
  role: null,            // 'host' | 'guest'
  code: '',
  client: null,
  channel: null,
  connected: false,
  joinedAt: 0,
  hostSince: 0,
  video: null,
  lastState: null,       // last playback state (host: what we sent; guest: what we received)
  clockOffset: 0,        // host clock minus our clock, in ms
  clockRtt: Infinity,
  banned: new Set(),
  chatSeen: new Set(),
  source: 'youtube',
  noHostSince: 0,
  mentionCands: [],
  mentionIdx: 0,
  intent: 'create',
  timers: [],
};

// ---------- Supabase ----------
function getClient() {
  if (S.client) return S.client;
  if (!window.supabase?.createClient || !config.url || !config.publishableKey || /YOUR[-_]/i.test(config.url + config.publishableKey)) return null;
  S.client = window.supabase.createClient(config.url, config.publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    realtime: { params: { eventsPerSecond: 40 } },
  });
  return S.client;
}

// ---------- Views ----------
function show(view) {
  for (const v of ['landing', 'join', 'room']) $('view-' + v).hidden = v !== view;
  document.body.dataset.view = view;
  window.scrollTo(0, 0);
}

function goLanding() {
  history.replaceState(null, '', location.pathname);
  show('landing');
}

function goJoin(intent) {
  S.intent = intent;
  show('join');
  const user = currentUser();
  const name = $('displayName');
  if (!name.value) name.value = store.get('syncparty-name', '') || displayNameOf(user);
  const createBtn = document.querySelector('[data-action="create-room"]');
  const invite = intent === 'invite' && normalizeCode($('roomCode').value).length === 10;
  createBtn.textContent = invite ? 'Join ' + displayCode(normalizeCode($('roomCode').value)) : 'Start a room';
  createBtn.dataset.mode = invite ? 'join' : 'create';
  renderRecent();
  setTimeout(() => {
    if (intent === 'signin') $('authEmail').focus();
    else if (!name.value) name.focus();
    else if (intent === 'join') $('roomCode').focus();
  }, 30);
}

function renderAccount(user) {
  const signedIn = !!user;
  $('signedOut').hidden = signedIn;
  $('signedIn').hidden = !signedIn;
  $('joinModeLabel').textContent = signedIn ? 'SIGNED IN' : 'GUEST';
  $('joinHint').textContent = signedIn ? 'Your name and recent rooms follow you on this device.' : 'Guest rooms disappear when everyone leaves.';
  $('landingSignIn').textContent = signedIn ? (displayNameOf(user) || 'Account') : 'Sign in';
  if (signedIn) {
    $('signedEmail').textContent = user.email || displayNameOf(user);
    const n = $('displayName');
    if (!n.value) n.value = displayNameOf(user);
  }
  $('googleBtn').hidden = !providers().includes('google');
}

function renderRecent() {
  const list = recentRooms();
  $('recentBlock').hidden = !list.length;
  const ul = $('recentList');
  ul.replaceChildren();
  list.forEach(r => {
    const ago = Math.max(1, Math.round((Date.now() - r.at) / 60000));
    const when = ago < 60 ? ago + ' MIN AGO' : ago < 1440 ? Math.round(ago / 60) + ' H AGO' : Math.round(ago / 1440) + ' D AGO';
    ul.append(el('li', {}, el('button', { type: 'button', onclick: () => { $('roomCode').value = displayCode(r.code); joinRoom(); } },
      el('span', { class: 'mono', text: displayCode(r.code) }),
      el('span', { class: 'mono small muted', text: when + (r.host ? ' / HOST' : '') }))));
  });
}

// ---------- Entering and leaving rooms ----------
function readName() {
  const name = cleanName($('displayName').value);
  if (!name) { toast('Add your name first.'); $('displayName').focus(); return null; }
  store.set('syncparty-name', name);
  saveDisplayName(name);
  return name;
}

function createRoom() {
  if ($('view-join').querySelector('[data-action="create-room"]').dataset.mode === 'join') return joinRoom();
  const name = readName();
  if (!name) return;
  if (!getClient()) return toast('Syncparty isn\'t connected to its server yet. The owner needs to finish setup in config.js.');
  enterRoom(makeCode(), 'host', name);
}

function joinRoom() {
  const name = readName();
  if (!name) return;
  const code = normalizeCode($('roomCode').value);
  if (code.length !== 10) { toast('Enter the 10-character room code, or open the invite link.'); $('roomCode').focus(); return; }
  if (!getClient()) return toast('Syncparty isn\'t connected to its server yet.');
  enterRoom(code, 'guest', name);
}

function enterRoom(code, role, name, restored = {}) {
  S.code = code;
  S.role = role;
  S.name = name;
  S.joinedAt = restored.joinedAt || Date.now();
  S.hostSince = role === 'host' ? (restored.hostSince || Date.now()) : 0;
  S.banned = new Set(restored.banned || []);
  S.video = null; S.lastState = null; S.clockOffset = 0; S.clockRtt = Infinity; S.noHostSince = 0;
  S.chatSeen.clear();
  $('messages').replaceChildren();
  history.replaceState(null, '', location.pathname + '?room=' + code);
  saveActive();
  rememberRoom(code, role === 'host');
  show('room');
  $('roomCodeDisplay').textContent = displayCode(code);
  player.clear();
  showEmpty(role === 'host' ? 'PICK A VIDEO BELOW TO START' : 'WAITING FOR THE HOST TO PICK A VIDEO');
  setNow(null);
  updateRoleUI();
  addSystem(role === 'host' ? 'You started the room. Share the invite link to bring people in.' : 'You joined ' + displayCode(code) + '.');
  connect();
  startTimers();
}

function saveActive() {
  store.sessionSet('syncparty-active', JSON.stringify({ code: S.code, role: S.role, name: S.name, joinedAt: S.joinedAt, hostSince: S.hostSince, banned: [...S.banned] }));
}

async function leaveRoom() {
  if (!S.role) return goLanding();
  call.leave();
  if (S.role === 'host') {
    const next = members().filter(m => m.sessionId !== S.sessionId).sort(byJoin)[0];
    if (next) await sendHostTransfer(next);
  }
  disconnect();
  stopTimers();
  player.clear();
  S.role = null;
  try { sessionStorage.removeItem('syncparty-active'); } catch {}
  document.body.classList.remove('is-host');
  goLanding();
}

function disconnect() {
  if (S.channel && S.client) { try { S.channel.untrack(); } catch {} S.client.removeChannel(S.channel); }
  S.channel = null;
  S.connected = false;
}

// ---------- Realtime channel ----------
function connect() {
  const client = getClient();
  if (!client) return;
  disconnect();
  S.connected = false;
  setGuestStatus('warn', 'Connecting to the room…');
  const ch = client.channel('party:' + S.code, {
    config: { private: false, broadcast: { self: false }, presence: { key: S.sessionId } },
  });
  S.channel = ch;
  const on = (event, fn) => ch.on('broadcast', { event }, ({ payload }) => { try { fn(payload || {}); } catch (e) { console.error(e); } });
  on('playback', onPlayback);
  on('sync-request', () => { if (S.role === 'host') hostPublish(true); });
  on('ping', p => { if (S.role === 'host') broadcast('pong', { to: p.from, t0: p.t0, hostNow: Date.now() }); });
  on('pong', onPong);
  on('chat', renderChat);
  on('react', p => floatReaction(p.kind, p.name));
  on('moderation', onModeration);
  on('host-transfer', onHostTransfer);
  on('rtc', p => call.handleSignal(p));
  ch.on('presence', { event: 'sync' }, onPresence);
  ch.on('presence', { event: 'join' }, ({ newPresences }) => {
    newPresences.forEach(p => {
      if (p.sessionId === S.sessionId || p.kind === 'player') return;
      if (S.role === 'host' && S.banned.has(p.sessionId)) broadcast('moderation', { action: 'ban', target: p.sessionId, actor: S.sessionId });
      else if (S.connected) addSystem((p.name || 'Someone') + ' joined.');
    });
  });
  ch.on('presence', { event: 'leave' }, ({ leftPresences }) => {
    leftPresences.forEach(p => {
      if (p.sessionId === S.sessionId || p.kind === 'player') return;
      if (!members().some(m => m.sessionId === p.sessionId)) addSystem((p.name || 'Someone') + ' left.');
    });
  });
  ch.subscribe(async status => {
    if (S.channel !== ch) return;
    if (status === 'SUBSCRIBED') {
      S.connected = true;
      await track();
      if (S.role === 'guest') {
        broadcast('sync-request', {});
        measureClock();
      } else {
        hostPublish(true);
      }
      onPresence();
    } else if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) {
      S.connected = false;
      setGuestStatus('red', 'Can\'t reach the room right now.', true);
      if (status !== 'CLOSED') toast('Lost the connection to the room. Retrying…');
    }
  });
}

async function broadcast(event, payload) {
  if (!S.channel) return false;
  try { return (await S.channel.send({ type: 'broadcast', event, payload })) === 'ok'; } catch { return false; }
}

async function track() {
  if (!S.channel || !S.connected) return;
  const c = call.state;
  try {
    await S.channel.track({
      sessionId: S.sessionId, name: S.name, role: S.role, kind: 'web',
      joinedAt: S.joinedAt, hostSince: S.hostSince,
      inCall: c.inCall, mic: c.mic, cam: c.cam, account: !!currentUser(),
    });
  } catch {}
}

function allPresences() {
  if (!S.channel) return [];
  return Object.values(S.channel.presenceState()).flat().filter(p => p && typeof p.sessionId === 'string');
}
const byJoin = (a, b) => (a.joinedAt || 0) - (b.joinedAt || 0) || (a.sessionId < b.sessionId ? -1 : 1);

function members() {
  const map = new Map();
  for (const p of allPresences()) {
    if (p.kind === 'player') continue;
    map.set(p.sessionId, { ...p, name: cleanName(p.name) || 'Guest' });
  }
  if (!map.has(S.sessionId) && S.role) map.set(S.sessionId, { sessionId: S.sessionId, name: S.name, role: S.role, joinedAt: S.joinedAt, hostSince: S.hostSince, ...call.state });
  return [...map.values()];
}

function onPresence() {
  resolveHost();
  renderPeople();
  const n = members().length;
  $('presentCount').textContent = n + ' PRESENT';
  call.syncPeers();
  updateCallUI();
  updateGuestStatus();
}

// Two hosts (e.g. after a reconnect)? The one who became host first keeps it.
function resolveHost() {
  const ignore = S.ignoreHost && Date.now() < S.ignoreHost.until ? S.ignoreHost.id : null;
  const hosts = members().filter(m => m.role === 'host' && m.sessionId !== ignore);
  if (S.role === 'host') {
    const senior = hosts.find(h => h.sessionId !== S.sessionId && ((h.hostSince || 0) < S.hostSince || ((h.hostSince || 0) === S.hostSince && h.sessionId < S.sessionId)));
    if (senior) { setRole('guest'); addSystem(senior.name + ' is the host.'); }
    return;
  }
  if (hosts.length) S.noHostSince = 0;
  else if (!S.noHostSince) S.noHostSince = Date.now();
}

function checkHostless() {
  if (S.role !== 'guest' || !S.connected || !S.noHostSince || Date.now() - S.noHostSince < 8000) return;
  const first = members().sort(byJoin)[0];
  if (first?.sessionId === S.sessionId) {
    becomeHost();
    addSystem('The host left, so you\'re the host now.');
    broadcast('chat', systemChat(S.name + ' is now the host.'));
  }
}

function setRole(role) {
  S.role = role;
  S.hostSince = role === 'host' ? Date.now() : 0;
  saveActive();
  updateRoleUI();
  track();
}

function becomeHost() {
  const st = S.lastState;
  setRole('host');
  S.clockOffset = 0; S.clockRtt = Infinity;
  if (S.video && S.video.mode === 'youtube') {
    // YouTube's controls are fixed when the player loads, so reload it with host controls.
    const at = player.time(), playing = player.isPlaying();
    pendingResume = { at, playing };
    player.mount(S.video);
  } else player.setHostMode(true);
  if (st) hostPublish(true);
}
let pendingResume = null;

function updateRoleUI() {
  const host = S.role === 'host';
  document.body.classList.toggle('is-host', host);
  $('roleBadge').textContent = host ? 'HOST' : 'GUEST';
  player.setHostMode(host);
  if (host && S.source === 'ext') browse.start();
  renderPeople();
}

// ---------- Clock sync (so "now" means the same thing on every device) ----------
function measureClock() {
  S.clockRtt = Infinity;
  [0, 350, 800].forEach(d => setTimeout(() => S.role === 'guest' && broadcast('ping', { from: S.sessionId, t0: Date.now() }), d));
}
function onPong(p) {
  if (p.to !== S.sessionId || S.role !== 'guest') return;
  const t1 = Date.now();
  const rtt = t1 - p.t0;
  if (rtt < 0 || rtt > 10000) return;
  if (rtt <= S.clockRtt) { S.clockRtt = rtt; S.clockOffset = p.hostNow - (p.t0 + t1) / 2; }
}
const targetTime = st => Math.max(0, (Number(st.time) || 0) + (st.playing ? (Date.now() + S.clockOffset - (st.at || Date.now())) / 1000 : 0));

// ---------- Playback ----------
const player = new Player($('playerFrame'), {
  isHost: () => S.role === 'host',
  onHostEvent: () => { clearTimeout(hostEventTimer); hostEventTimer = setTimeout(() => hostPublish(true), 120); },
  onReady: () => {
    $('fsBtn').disabled = !S.video || S.video.mode === 'ext';
    if (S.role === 'host') {
      if (pendingResume) { const r = pendingResume; pendingResume = null; player.seek(r.at); if (r.playing) player.play().catch(() => {}); }
      setTimeout(() => hostPublish(true), 400);
    } else applyNow(true);
    setNow(S.lastState);
  },
  onError: msg => { toast(msg, 6000); setPlayStatus('CAN\'T PLAY'); },
  onOpenExt: openExtTab,
});
let hostEventTimer = null;

function sameVideo(a, b) {
  if (!a || !b || a.mode !== b.mode) return false;
  return a.mode === 'youtube' ? a.id === b.id : a.url === b.url;
}

function setSource(source) {
  S.source = source;
  document.querySelectorAll('.seg-btn').forEach(b => b.setAttribute('aria-selected', String(b.dataset.source === source)));
  const input = $('videoUrl');
  input.placeholder = source === 'youtube' ? 'Paste a YouTube link or video ID' : source === 'mp4' ? 'Paste a direct video link (.mp4 or .webm)' : 'Paste a Netflix, Prime Video, Disney+ or other streaming link';
  $('sourceHint').textContent = source === 'ext'
    ? 'Everyone needs the Syncparty extension and their own account on that service. The video plays in their own tab.'
    : 'Each person\'s device plays the video itself. Syncparty only keeps everyone at the same moment.';
  $('urlError').hidden = true;
  $('browse').hidden = source !== 'ext';
  if (source === 'ext' && S.role === 'host') browse.start();
}

const browse = new Browse({
  root: $('browse'), rows: $('browseRows'), input: $('browseQuery'), dialog: $('titleDialog'),
  onStream: video => {
    setVideo(video);
    openExtTab(); // the click that picked the title lets us open the host's synced tab right away
  },
  onFree: video => { setVideo(video); },
});

function loadVideo() {
  if (S.role !== 'host') return;
  const raw = $('videoUrl').value.trim();
  const fail = msg => { $('urlError').textContent = msg; $('urlError').hidden = false; };
  let video;
  if (S.source === 'youtube') {
    const id = parseYouTube(raw);
    if (!id) return fail('That doesn\'t look like a YouTube link or video ID.');
    video = { mode: 'youtube', id };
  } else {
    let url;
    try { url = new URL(raw); } catch { return fail('Paste the full link, starting with https://'); }
    if (!/^https?:$/.test(url.protocol)) return fail('Links must start with http:// or https://');
    if (S.source === 'ext' && /(^|\.)youtube\.com$|youtu\.be$/.test(url.hostname)) { setSource('youtube'); return loadVideo(); }
    video = S.source === 'mp4' ? { mode: 'mp4', url: url.href } : { mode: 'ext', url: url.href, service: serviceName(url.href) };
  }
  $('urlError').hidden = true;
  $('videoUrl').value = '';
  setVideo(video);
}

function setVideo(video) {
  if (S.role !== 'host') return;
  S.video = video;
  S.lastState = { video, playing: false, time: 0, at: Date.now(), title: video.title || '' };
  hideEmpty();
  player.mount(video);
  setNow(S.lastState);
  hostPublish(true);
  addSystem(video.title ? 'You picked ' + video.title + '.' : 'You loaded a new video.');
  $('playerFrame').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function hostPublish(force) {
  if (S.role !== 'host' || !S.video) return;
  if (S.video.mode === 'ext') {
    // The host's extension tab sends the real timing; the web room only announces the source.
    const st = { video: S.video, playing: false, time: 0, at: Date.now(), title: S.video.title || S.video.service, announce: true };
    S.lastState = st;
    if (force) broadcast('playback', st);
    return;
  }
  if (!player.ready) { if (force) broadcast('playback', S.lastState); return; }
  const st = { video: S.video, playing: player.isPlaying(), time: player.time(), at: Date.now(), title: player.title() || S.lastState?.title || '' };
  S.lastState = st;
  broadcast('playback', st);
  setNow(st);
  setPlayStatus();
}

function onPlayback(st) {
  if (!st?.video) return;
  if (st.fromPlayer) {
    // Timing from someone's extension tab (streaming services).
    if (S.video?.mode === 'ext') player.setExtState(st);
    return;
  }
  if (S.role === 'host') return;
  S.lastState = st;
  if (!sameVideo(st.video, S.video)) {
    S.video = st.video;
    hideEmpty();
    player.mount(st.video);
    setNow(st);
    return; // onReady applies the state
  }
  if (st.title) setNow(st);
  applyNow(true);
}

let tapNeeded = false;
function applyNow(fromEvent) {
  const st = S.lastState;
  if (S.role !== 'guest' || !st?.video || !player.ready || st.video.mode === 'ext') { setPlayStatus(); return; }
  const target = targetTime(st);
  const drift = player.time() - target;
  if (Math.abs(drift) > 1.0) { player.seek(target); player.setRate(1); }
  else if (player.mode === 'mp4' && st.playing) player.setRate(Math.abs(drift) < 0.12 ? 1 : drift > 0 ? 0.95 : 1.05);
  else player.setRate(1);
  if (tapNeeded && player.isPlaying()) { tapNeeded = false; document.querySelectorAll('.tap-sync').forEach(n => n.remove()); }
  if (st.playing && !player.isPlaying()) {
    player.play().then(() => {
      if (player.mode === 'youtube') setTimeout(() => { if (S.lastState?.playing && !player.isPlaying()) needTap(); }, 2500);
    }).catch(() => needTap());
  } else if (!st.playing && player.isPlaying()) player.pause();
  $('syncDot').className = 'live-dot ' + (Math.abs(drift) < 1.2 ? 'ok' : 'warn');
  setPlayStatus();
}

function needTap() {
  if (tapNeeded) return;
  tapNeeded = true;
  const btn = el('button', { class: 'btn btn-red btn-lg tap-sync', type: 'button', text: 'Tap to start in sync', onclick: () => { tapNeeded = false; btn.remove(); player.play().catch(() => {}); applyNow(); } });
  btn.style.cssText = 'position:absolute;z-index:5;left:50%;top:50%;transform:translate(-50%,-50%)';
  $('playerFrame').append(btn);
}

function showEmpty(text) {
  $('playerEmptyText').textContent = text;
  $('playerEmpty').hidden = false;
  $('playerTag').hidden = true;
  $('fsBtn').disabled = true;
}
function hideEmpty() {
  $('playerEmpty').hidden = true;
  document.querySelectorAll('.tap-sync').forEach(n => n.remove());
  tapNeeded = false;
}

function setNow(st) {
  const host = members().find(m => m.role === 'host');
  if (!st?.video) {
    $('nowTitle').textContent = 'Nothing playing yet';
    $('nowSub').textContent = S.role === 'host' ? 'Pick something below. Everyone else follows you.' : 'The host picks what everyone watches.';
    return;
  }
  const v = st.video;
  const src = v.mode === 'youtube' ? 'YouTube' : v.mode === 'mp4' ? 'Video link' : (v.service || serviceName(v.url)) + ' via extension';
  const title = st.title || player.title() || (v.mode === 'ext' ? 'Watching on ' + (v.service || serviceName(v.url)) : v.mode === 'youtube' ? 'YouTube video' : 'Video');
  $('nowTitle').textContent = title;
  $('nowSub').textContent = (host ? 'Hosted by ' + host.name + ' · ' : '') + src;
  $('playerTag').textContent = (v.mode === 'ext' ? 'STREAMING' : v.mode === 'youtube' ? 'YOUTUBE' : 'VIDEO LINK') + ' / SYNCED';
  $('playerTag').hidden = v.mode === 'ext';
}

function setPlayStatus(override) {
  if (override) { $('playStatus').textContent = override; return; }
  if (!S.video) { $('playStatus').textContent = 'NO VIDEO'; return; }
  if (S.video.mode === 'ext') { $('playStatus').textContent = 'SYNCED THROUGH THE EXTENSION'; return; }
  const playing = player.isPlaying();
  $('playStatus').textContent = (playing ? 'PLAYING' : 'PAUSED') + ' · ' + fmtTime(player.time());
  $('playBtn').textContent = playing ? 'Pause' : 'Play';
  if (S.role === 'host') $('syncDot').className = 'live-dot ' + (S.connected ? 'ok' : 'warn');
}

function togglePlay() {
  if (S.role !== 'host' || !player.ready) return;
  if (player.isPlaying()) player.pause();
  else player.play().catch(() => toast('Press play again to start the video.'));
  setTimeout(() => hostPublish(true), 200);
}

function seekBy(delta) {
  if (S.role !== 'host' || !player.ready) return;
  player.seek(Math.max(0, player.time() + delta));
  setTimeout(() => hostPublish(true), 250);
}

function resync() {
  broadcast('sync-request', {});
  measureClock();
  applyNow();
  toast('Catching up with the host…');
}

function extHash() {
  return 'syncparty=' + S.code + '&sp_owner=' + encodeURIComponent(S.sessionId) + '&sp_name=' + encodeURIComponent(S.name);
}
function openExtTab() {
  if (!S.video?.url) return;
  const u = new URL(S.video.url);
  u.hash = extHash();
  window.open(u.toString(), '_blank', 'noopener');
  if (!document.documentElement.dataset.syncpartyExtension) toast('If the tab doesn\'t sync, install the Syncparty extension first.', 6000);
}

async function toggleFullscreen() {
  const frame = $('playerFrame');
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (frame.requestFullscreen) await frame.requestFullscreen();
    else if (frame.webkitRequestFullscreen) frame.webkitRequestFullscreen();
    else if (player.media?.webkitEnterFullscreen) player.media.webkitEnterFullscreen();
  } catch { toast('Full screen isn\'t available here.'); }
}

// ---------- Guest status ----------
function setGuestStatus(level, text, retry = false) {
  $('guestDot').className = 'live-dot ' + level;
  $('guestStatus').textContent = text;
  $('retryBtn').hidden = !retry;
}
function updateGuestStatus() {
  if (S.role !== 'guest') return;
  if (!S.connected) return;
  const host = members().find(m => m.role === 'host');
  if (host) setGuestStatus('ok', 'Connected · ' + host.name + ' is hosting');
  else setGuestStatus('warn', 'Waiting for the host…');
}

// ---------- People and moderation ----------
function renderPeople() {
  const ul = $('peopleList');
  ul.replaceChildren();
  members().sort(byJoin).forEach(m => {
    const tags = [m.role === 'host' ? 'HOST' : '', m.inCall ? 'IN CALL' : '', m.account ? '' : 'GUEST'].filter(Boolean).join(' / ');
    const li = el('li', {}, el('span', { text: m.name + (m.sessionId === S.sessionId ? ' (you)' : '') }), el('span', { class: 'tag', text: tags }));
    if (S.role === 'host' && m.sessionId !== S.sessionId) {
      const sel = el('select', { 'aria-label': 'Manage ' + m.name },
        el('option', { value: '', text: 'Manage' }), el('option', { value: 'host', text: 'Make host' }),
        el('option', { value: 'remove', text: 'Remove' }), el('option', { value: 'ban', text: 'Ban' }));
      sel.addEventListener('change', () => { const a = sel.value; sel.value = ''; if (a) moderate(m, a); });
      li.append(sel);
    }
    ul.append(li);
  });
  $('peopleToggle').textContent = 'People · ' + members().length;
}

async function sendHostTransfer(to) {
  const ok = await broadcast('host-transfer', { from: S.sessionId, to: to.sessionId, toName: to.name, banned: [...S.banned], state: S.lastState });
  return ok;
}

async function moderate(m, action) {
  const verb = action === 'host' ? 'Make ' + m.name + ' the host' : (action === 'ban' ? 'Ban ' : 'Remove ') + m.name;
  if (!window.confirm(verb + '?')) return;
  if (action === 'host') {
    if (!(await sendHostTransfer(m))) return toast('Couldn\'t hand over host. Try again.');
    setRole('guest');
    S.noHostSince = 0;
    addSystem(m.name + ' is now the host.');
    broadcast('chat', systemChat(m.name + ' is now the host.'));
    return;
  }
  if (action === 'ban') { S.banned.add(m.sessionId); saveActive(); }
  await broadcast('moderation', { action, target: m.sessionId, actor: S.sessionId });
  addSystem(m.name + (action === 'ban' ? ' was banned.' : ' was removed.'));
}

function onModeration(p) {
  if (p.target !== S.sessionId) return;
  const actor = members().find(m => m.sessionId === p.actor);
  if (!actor || actor.role !== 'host') return;
  const msg = p.action === 'ban' ? 'The host banned you from this room.' : 'The host removed you from this room.';
  call.leave();
  disconnect();
  stopTimers();
  player.clear();
  S.role = null;
  try { sessionStorage.removeItem('syncparty-active'); } catch {}
  goLanding();
  toast(msg, 6000);
}

function onHostTransfer(p) {
  if (p.to !== S.sessionId || S.role === 'host') return;
  const from = members().find(m => m.sessionId === p.from);
  if (from && from.role !== 'host') return;
  S.banned = new Set(Array.isArray(p.banned) ? p.banned.filter(x => typeof x === 'string').slice(0, 200) : []);
  if (p.state?.video && !S.lastState) S.lastState = p.state;
  // The old host's presence can lag behind the hand-over; don't let it count as a rival host.
  S.ignoreHost = { id: p.from, until: Date.now() + 10000 };
  becomeHost();
  toast('You\'re the host now.');
}

// ---------- Chat ----------
function systemChat(text) { return { id: crypto.randomUUID(), system: true, text, time: Date.now() }; }

function addSystem(text) {
  const box = $('messages');
  const stick = nearBottom();
  box.append(el('div', { class: 'sys', text }));
  if (stick) box.scrollTop = box.scrollHeight;
}

function nearBottom() { const b = $('messages'); return b.scrollHeight - b.scrollTop - b.clientHeight < 60; }

function renderChat(m) {
  if (!m?.id || S.chatSeen.has(m.id)) return;
  S.chatSeen.add(m.id);
  if (S.chatSeen.size > 500) S.chatSeen.delete(S.chatSeen.values().next().value);
  if (m.system) return addSystem(String(m.text || '').slice(0, 200));
  const mine = m.sessionId === S.sessionId;
  const mentioned = !mine && Array.isArray(m.mentions) && m.mentions.includes(S.sessionId);
  const stick = nearBottom() || mine;
  const time = new Date(m.time || Date.now()).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const row = el('div', { class: 'msg' + (mentioned ? ' mention' : '') },
    el('b', { text: mine ? 'You' : cleanName(m.name) || 'Guest' }),
    document.createTextNode(String(m.text || '').slice(0, 500)),
    el('time', { text: time }));
  $('messages').append(row);
  if (stick) $('messages').scrollTop = $('messages').scrollHeight;
  if (mentioned) notifyMention(m);
}

function notifyMention(m) {
  const who = cleanName(m.name) || 'Someone';
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification('Syncparty', { body: who + ': ' + String(m.text || '').slice(0, 120) }); return; } catch {}
  }
  toast(who + ' mentioned you.');
}

function mentionsIn(text) {
  const ids = [];
  members().filter(p => p.sessionId !== S.sessionId).sort((a, b) => b.name.length - a.name.length).forEach(p => {
    const re = new RegExp('(^|[\\s(])@' + p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[\\s.,!?;:)])', 'i');
    if (re.test(text)) ids.push(p.sessionId);
  });
  return ids;
}

function sendChat(e) {
  e.preventDefault();
  const input = $('chatInput');
  const text = input.value.trim().slice(0, 500);
  if (!text) return;
  if (!S.connected) return toast('Wait a moment, still connecting.');
  const m = { id: crypto.randomUUID(), sessionId: S.sessionId, name: S.name, text, time: Date.now(), mentions: mentionsIn(text) };
  renderChat(m);
  broadcast('chat', m);
  input.value = '';
  updateMentions();
  if (m.mentions.length && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
}

function updateMentions() {
  const input = $('chatInput');
  const box = $('mentionList');
  const before = input.value.slice(0, input.selectionStart);
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  box.replaceChildren();
  if (!match) { box.hidden = true; S.mentionCands = []; return; }
  const prefix = match[2].toLowerCase();
  S.mentionCands = members().filter(p => p.sessionId !== S.sessionId && p.name.toLowerCase().startsWith(prefix));
  S.mentionIdx = 0;
  S.mentionCands.forEach((p, i) => box.append(el('button', { type: 'button', role: 'option', class: i === 0 ? 'active' : '', text: '@' + p.name,
    onmousedown: ev => ev.preventDefault(), onclick: () => insertMention(p.name) })));
  box.hidden = !S.mentionCands.length;
}

function insertMention(name) {
  const input = $('chatInput');
  const before = input.value.slice(0, input.selectionStart);
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return;
  const start = before.length - match[0].length + match[1].length;
  input.setRangeText('@' + name + ' ', start, input.selectionStart, 'end');
  input.focus();
  updateMentions();
}

// ---------- Reactions ----------
const REACT_LABEL = { laugh: 'HA HA', wow: 'WOW', love: '♥', clap: 'CLAP' };
function floatReaction(kind, name) {
  const label = REACT_LABEL[kind];
  if (!label) return;
  const n = el('div', { class: 'floater', text: label + (name ? ' · ' + cleanName(name) : '') });
  n.style.left = (10 + Math.random() * 70) + 'vw';
  $('reactLayer').append(n);
  setTimeout(() => n.remove(), 2700);
}
let lastReact = 0;
function sendReaction(kind) {
  if (Date.now() - lastReact < 400) return;
  lastReact = Date.now();
  floatReaction(kind, 'you');
  broadcast('react', { kind, name: S.name });
}

// ---------- Calls ----------
const call = new Call({
  me: () => ({ sessionId: S.sessionId, name: S.name }),
  send: payload => broadcast('rtc', payload),
  members: () => members(),
  onChange: () => { track(); updateCallUI(); },
  tiles: $('tiles'),
});

function updateCallUI() {
  const st = call.state;
  $('callIdle').hidden = st.inCall;
  $('callActive').hidden = !st.inCall;
  $('micBtn').textContent = st.mic ? 'Mic on' : 'Muted';
  $('micBtn').setAttribute('aria-pressed', String(st.mic));
  $('camBtn').textContent = st.cam ? 'Camera on' : 'Camera off';
  $('camBtn').setAttribute('aria-pressed', String(st.cam));
  const inCall = members().filter(m => m.inCall);
  $('callCount').textContent = inCall.length ? inCall.length + ' IN CALL' : 'NOBODY IN CALL';
  const hint = $('callHint');
  hint.replaceChildren();
  if (st.inCall && call.hasFailures()) {
    hint.append('Couldn\'t connect to everyone. Some networks block direct calls. ',
      el('a', { href: backupCallUrl(), target: '_blank', rel: 'noopener', text: 'Open the backup call' }), '.');
  } else if (!st.inCall) {
    hint.textContent = inCall.length ? inCall.map(m => m.name).join(', ') + (inCall.length === 1 ? ' is' : ' are') + ' talking. Join to hear them.' : 'Your microphone and camera stay off until you join.';
  }
  call.render();
}

function backupCallUrl() {
  return 'https://' + (config.backupCallDomain || 'meet.ffmuc.net') + '/syncparty-' + S.code.toLowerCase()
    + '#userInfo.displayName=' + encodeURIComponent('"' + S.name + '"') + '&config.prejoinConfig.enabled=false';
}

// ---------- Timers ----------
function startTimers() {
  stopTimers();
  S.timers.push(setInterval(() => { if (S.role === 'host' && S.video && S.video.mode !== 'ext') hostPublish(false); }, 4000));
  S.timers.push(setInterval(() => { if (S.role === 'guest') applyNow(); else setPlayStatus(); checkHostless(); }, 1500));
  S.timers.push(setInterval(() => { if (S.role === 'guest' && S.connected) measureClock(); }, 30000));
  // Tell everyone (host included) when the room can't reach the server.
  const since = Date.now();
  S.timers.push(setInterval(() => {
    if (S.connected) S.lastOnline = Date.now();
    const down = !S.connected && Date.now() - Math.max(S.lastOnline || 0, since) > 5000;
    $('offlineBanner').hidden = !down;
    if (down) $('presentCount').textContent = 'OFFLINE';
  }, 1000));
}
function stopTimers() { S.timers.forEach(clearInterval); S.timers = []; }

// ---------- Wiring ----------
const actions = {
  'theme': () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'),
  'go-landing': (_, e) => { e.preventDefault(); goLanding(); },
  'go-join': b => goJoin(b.dataset.intent || 'create'),
  'create-room': createRoom,
  'join-room': joinRoom,
  'email-link': async () => {
    const email = $('authEmail').value.trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) { toast('Enter your email address.'); return; }
    if (!getClient()) return;
    try { await signInWithEmail(email); $('authHint').textContent = 'Check your inbox for a sign-in link from Supabase. It opens Syncparty signed in.'; toast('Sign-in link sent to ' + email + '.'); }
    catch (err) { toast(/rate/i.test(err?.message || '') ? 'Too many sign-in emails. Wait a few minutes and try again.' : 'Couldn\'t send the link: ' + (err?.message || 'unknown error')); }
  },
  'google': async () => { try { await signInWithGoogle(); } catch (err) { toast('Google sign-in isn\'t set up yet.'); } },
  'sign-out': async () => { await signOut(); toast('Signed out.'); },
  'copy-code': () => copyText(displayCode(S.code), 'Room code copied.'),
  'copy-invite': () => {
    const url = new URL(location.href); url.search = '?room=' + S.code; url.hash = '';
    if (navigator.share && matchMedia('(pointer: coarse)').matches) navigator.share({ title: 'Join my Syncparty', url: url.toString() }).catch(() => {});
    else copyText(url.toString(), 'Invite link copied.');
  },
  'leave-room': (_, e) => { e.preventDefault(); leaveRoom(); },
  'fullscreen': toggleFullscreen,
  'toggle-play': togglePlay,
  'seek': b => seekBy(Number(b.dataset.delta) || 0),
  'resync': resync,
  'retry': () => connect(),
  'load-video': loadVideo,
  'call-join': b => call.join(b.dataset.cam === '1'),
  'call-mic': () => call.toggleMic(),
  'call-cam': () => call.toggleCam(),
  'call-leave': () => call.leave(),
  'toggle-people': () => { const ul = $('peopleList'); ul.hidden = !ul.hidden; $('peopleToggle').setAttribute('aria-expanded', String(!ul.hidden)); },
};

document.addEventListener('click', e => {
  const b = e.target.closest('[data-action]');
  if (b && actions[b.dataset.action]) actions[b.dataset.action](b, e);
  const seg = e.target.closest('.seg-btn');
  if (seg) setSource(seg.dataset.source);
  const r = e.target.closest('.react');
  if (r) sendReaction(r.dataset.react);
});
$('chatForm').addEventListener('submit', sendChat);
$('chatInput').addEventListener('input', updateMentions);
$('chatInput').addEventListener('keydown', e => {
  const open = !$('mentionList').hidden && S.mentionCands.length;
  if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    S.mentionIdx = (S.mentionIdx + (e.key === 'ArrowDown' ? 1 : -1) + S.mentionCands.length) % S.mentionCands.length;
    [...$('mentionList').children].forEach((n, i) => n.classList.toggle('active', i === S.mentionIdx));
  } else if (open && (e.key === 'Enter' || e.key === 'Tab')) { e.preventDefault(); insertMention(S.mentionCands[S.mentionIdx].name); }
  else if (e.key === 'Escape') $('mentionList').hidden = true;
});
$('roomCode').addEventListener('input', e => { const c = normalizeCode(e.target.value); e.target.value = c ? displayCode(c) : ''; });
$('roomCode').addEventListener('keydown', e => { if (e.key === 'Enter') joinRoom(); });
$('displayName').addEventListener('keydown', e => { if (e.key === 'Enter') createRoom(); });
$('videoUrl').addEventListener('keydown', e => { if (e.key === 'Enter') loadVideo(); });
$('authEmail').addEventListener('keydown', e => { if (e.key === 'Enter') actions['email-link'](); });
window.addEventListener('pagehide', () => { if (call.state.inCall) call.leave(); });

// ---------- Start ----------
initTheme();
setSource('youtube');
const client = getClient();
initAuth(client);
onAuth(renderAccount);

(function start() {
  const params = new URLSearchParams(location.search);
  const invite = normalizeCode(params.get('room') || '');
  let active = null;
  try { active = JSON.parse(sessionStorage.getItem('syncparty-active') || 'null'); } catch {}
  if (active && active.code && active.code === invite && active.name && client) {
    // A reload inside a room: drop straight back in with the same role.
    return enterRoom(active.code, active.role === 'host' ? 'host' : 'guest', active.name, active);
  }
  if (invite.length === 10) { $('roomCode').value = displayCode(invite); return goJoin('invite'); }
  show('landing');
})();

// Android app: invite links (…/syncparty/?room=…) open the app; load the room they point to.
(function nativeLinks() {
  const App = window.Capacitor?.Plugins?.App;
  if (!App) return;
  document.documentElement.dataset.native = 'android';
  const open = url => {
    try {
      const u = new URL(url);
      const room = normalizeCode(u.searchParams.get('room') || '');
      if (room.length === 10 && room !== S.code) location.href = location.pathname + '?room=' + room;
    } catch {}
  };
  App.addListener?.('appUrlOpen', e => open(e?.url));
  App.getLaunchUrl?.().then(r => r?.url && open(r.url)).catch(() => {});
  // Android back button: leave the room view instead of closing the app.
  App.addListener?.('backButton', () => { if (S.role) leaveRoom(); else if (!$('view-landing').hidden) App.exitApp?.(); else goLanding(); });
})();

// For tests and debugging in the console.
window.__syncparty = { S, members, player, call };
