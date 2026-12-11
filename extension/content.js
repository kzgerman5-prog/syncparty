// Syncparty extension, in the streaming page. Finds the video and keeps it in step with the room.
(() => {
  if (window.__syncpartyLoaded) return;
  window.__syncpartyLoaded = true;

  const IS_NETFLIX = /(^|\.)netflix\.com$/.test(location.hostname);
  const SERVICE = (() => {
    const h = location.hostname.replace(/^www\./, '');
    if (/netflix/.test(h)) return 'Netflix';
    if (/primevideo|amazon/.test(h)) return 'Prime Video';
    if (/disneyplus/.test(h)) return 'Disney+';
    if (/hotstar|jiocinema/.test(h)) return 'JioHotstar';
    if (/max\.com/.test(h)) return 'Max';
    if (/hulu/.test(h)) return 'Hulu';
    if (/crunchyroll/.test(h)) return 'Crunchyroll';
    if (/apple/.test(h)) return 'Apple TV+';
    return h;
  })();

  const st = {
    room: null,          // { code, name, owner, sessionId, forceHost }
    port: null,
    connected: false,
    presence: [],
    video: null,
    last: null,          // last state from the host's tab
    clockOffset: 0,
    clockRtt: Infinity,
    applying: 0,         // time until which our own video events are ignored
    timers: [],
  };

  // ---------- Who controls playback ----------
  function isHost() {
    if (!st.room) return false;
    if (st.room.forceHost) return true;
    const owner = st.presence.find(p => p.sessionId === st.room.owner && p.kind !== 'player');
    return owner?.role === 'host';
  }
  const people = () => st.presence.filter(p => p.kind !== 'player');

  // ---------- Finding and driving the video ----------
  function findVideo() {
    let best = null, area = 0;
    document.querySelectorAll('video').forEach(v => {
      const r = v.getBoundingClientRect();
      const a = r.width * r.height;
      if (a > area && v.readyState > 0) { best = v; area = a; }
    });
    if (best !== st.video) {
      st.video?.removeEventListener('play', onLocal);
      st.video?.removeEventListener('pause', onLocal);
      st.video?.removeEventListener('seeked', onLocal);
      st.video = best;
      if (best) {
        best.addEventListener('play', onLocal);
        best.addEventListener('pause', onLocal);
        best.addEventListener('seeked', onLocal);
      }
      render();
    }
    return best;
  }

  function netflix(cmd, value) {
    window.postMessage({ __syncparty: cmd, value }, location.origin);
  }
  function seekTo(seconds) {
    if (!st.video) return;
    st.applying = Date.now() + 800;
    if (IS_NETFLIX) netflix('seek', Math.round(seconds * 1000));
    else st.video.currentTime = seconds;
  }
  function play() {
    st.applying = Date.now() + 800;
    if (IS_NETFLIX) netflix('play');
    else st.video?.play().catch(() => showNote('Click play once to start in sync.'));
  }
  function pause() {
    st.applying = Date.now() + 800;
    if (IS_NETFLIX) netflix('pause');
    else st.video?.pause();
  }

  // ---------- Host side ----------
  function onLocal() {
    if (!isHost() || Date.now() < st.applying) return;
    clearTimeout(onLocal.t);
    onLocal.t = setTimeout(publish, 150);
  }

  function pageUrl() { const u = new URL(location.href); u.hash = ''; return u.toString(); }

  function publish() {
    const v = st.video || findVideo();
    if (!v || !isHost()) return;
    send('playback', {
      video: { mode: 'ext', url: pageUrl(), service: SERVICE },
      playing: !v.paused && !v.ended,
      time: v.currentTime,
      at: Date.now(),
      title: document.title.replace(/\s*[|-]\s*(Netflix|Prime Video|Disney\+).*$/i, '').slice(0, 120),
      fromPlayer: true,
    });
  }

  // ---------- Follower side ----------
  function apply() {
    const s = st.last;
    const v = st.video || findVideo();
    if (!s || !v || isHost()) return;
    const target = s.time + (s.playing ? (Date.now() + st.clockOffset - s.at) / 1000 : 0);
    if (Math.abs(v.currentTime - target) > 1.5) seekTo(target);
    if (s.playing && v.paused) play();
    else if (!s.playing && !v.paused) pause();
    render();
  }

  function measureClock() {
    st.clockRtt = Infinity;
    [0, 400, 900].forEach(d => setTimeout(() => send('ping', { from: st.room?.sessionId, t0: Date.now() }), d));
  }

  // ---------- Messages from the room ----------
  function onMessage(msg) {
    if (msg.t === 'resume') { if (msg.room && !st.room) start(msg.room, false); return; }
    if (msg.t === 'status') {
      st.connected = msg.status === 'SUBSCRIBED';
      if (st.connected) { track(); measureClock(); send('sync-request', {}); }
      render();
      return;
    }
    if (msg.t === 'presence') { st.presence = msg.list || []; render(); return; }
    if (msg.t !== 'broadcast') return;
    const p = msg.payload || {};
    switch (msg.event) {
      case 'playback':
        if (p.fromPlayer && !isHost()) { st.last = p; apply(); }
        break;
      case 'sync-request':
        if (isHost()) publish();
        break;
      case 'ping':
        if (isHost()) send('pong', { to: p.from, t0: p.t0, hostNow: Date.now() });
        break;
      case 'pong': {
        if (p.to !== st.room?.sessionId) break;
        const t1 = Date.now(), rtt = t1 - p.t0;
        if (rtt >= 0 && rtt <= st.clockRtt) { st.clockRtt = rtt; st.clockOffset = p.hostNow - (p.t0 + t1) / 2; }
        break;
      }
    }
  }

  function connectPort() {
    if (st.port) return st.port;
    st.port = chrome.runtime.connect({ name: 'syncparty' });
    st.port.onMessage.addListener(onMessage);
    st.port.onDisconnect.addListener(() => {
      st.port = null; st.connected = false; render();
      // The worker restarted (or the extension updated). Reconnect if we were in a room.
      if (st.room) setTimeout(() => { try { connectPort(); st.port.postMessage({ t: 'join', room: st.room }); } catch {} }, 1000);
    });
    return st.port;
  }
  const send = (event, payload) => { try { st.port?.postMessage({ t: 'send', event, payload }); } catch {} };
  const track = () => { try { st.port?.postMessage({ t: 'track', payload: { sessionId: st.room.sessionId, kind: 'player', owner: st.room.owner || null, name: st.room.name, service: SERVICE } }); } catch {} };

  function start(room, fresh = true) {
    st.room = { ...room, sessionId: room.sessionId || 'ext-' + crypto.randomUUID() };
    connectPort().postMessage({ t: 'join', room: st.room });
    st.timers.forEach(clearInterval);
    st.timers = [
      setInterval(findVideo, 2000),
      setInterval(() => { if (isHost()) publish(); else apply(); }, 3000),
      setInterval(() => { try { st.port?.postMessage({ t: 'keepalive' }); } catch {} }, 20000),
      setInterval(() => { if (!isHost() && st.connected) measureClock(); }, 30000),
    ];
    findVideo();
    render();
    if (fresh) showNote('Synced to room PARTY-' + room.code + '.');
  }

  function stop() {
    try { st.port?.postMessage({ t: 'leave' }); } catch {}
    st.timers.forEach(clearInterval);
    st.timers = [];
    st.room = null; st.last = null; st.connected = false;
    render();
  }

  // ---------- Small on-page badge ----------
  let host = null, shadow = null, noteTimer = null;
  function ensureBadge() {
    if (host) return;
    host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;';
    shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `<style>
      .b{font:12px/1.35 ui-monospace,Menlo,Consolas,monospace;background:#111;color:#fafafa;border:1px solid #fafafa;padding:8px 10px;display:flex;gap:10px;align-items:center;max-width:360px;opacity:.92}
      .b:hover{opacity:1}.r{color:#ff4a3d}.n{color:#d6d6d6}
      button{font:inherit;background:none;border:1px solid #fafafa;color:#fafafa;padding:4px 8px;cursor:pointer}
      .note{margin-top:6px;background:#fafafa;color:#111;padding:6px 10px;font:12px ui-monospace,Menlo,monospace}
    </style><div class="b"><span><b>syncparty<span class="r">.</span></b> <span class="t"></span></span><button type="button">Leave</button></div><div class="note" hidden></div>`;
    shadow.querySelector('button').addEventListener('click', stop);
    placeBadge();
  }
  function placeBadge() {
    if (!host) return;
    const parent = document.fullscreenElement || document.documentElement;
    if (host.parentNode !== parent) parent.append(host);
  }
  document.addEventListener('fullscreenchange', placeBadge);

  function render() {
    if (!st.room) { host?.remove(); host = null; return; }
    ensureBadge();
    const n = people().length;
    const role = !st.connected ? 'CONNECTING' : !st.video ? 'NO VIDEO FOUND' : isHost() ? 'YOU CONTROL PLAYBACK' : 'FOLLOWING THE HOST';
    shadow.querySelector('.t').textContent = 'PARTY-' + st.room.code + ' / ' + role + (n ? ' / ' + n + ' IN ROOM' : '');
  }
  function showNote(text) {
    ensureBadge();
    const note = shadow.querySelector('.note');
    note.textContent = text;
    note.hidden = false;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { note.hidden = true; }, 5000);
  }

  // ---------- Popup and start-up ----------
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.t === 'popup-status') {
      reply({ room: st.room ? { code: st.room.code, name: st.room.name } : null, connected: st.connected, host: isHost(), video: !!(st.video || findVideo()), service: SERVICE, people: people().length });
    } else if (msg?.t === 'popup-join') {
      start({ code: msg.code, name: msg.name, owner: null, forceHost: !!msg.host });
      reply({ ok: true });
    } else if (msg?.t === 'popup-leave') {
      stop();
      reply({ ok: true });
    }
  });

  function fromHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const code = (h.get('syncparty') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 10) return null;
    return { code, owner: h.get('sp_owner') || null, name: (h.get('sp_name') || 'Viewer').slice(0, 24), forceHost: false };
  }

  const fresh = fromHash();
  if (fresh) start(fresh);
  else { try { connectPort().postMessage({ t: 'resume' }); } catch {} }

  // Expose a tiny hook for automated tests only.
  window.addEventListener('message', e => {
    if (e.source === window && e.data?.__syncpartyTest === 'state') window.postMessage({ __syncpartyTestReply: { host: isHost(), connected: st.connected, hasVideo: !!st.video, offset: st.clockOffset } }, '*');
  });
})();
