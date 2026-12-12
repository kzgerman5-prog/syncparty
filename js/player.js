// One interface over three sources: YouTube, a direct video link, and streaming services via the extension.
import { el } from './util.js';

const SERVICES = [
  [/(^|\.)netflix\.com$/, 'Netflix'],
  [/(^|\.)(primevideo\.com|amazon\.[a-z.]+)$/, 'Prime Video'],
  [/(^|\.)disneyplus\.com$/, 'Disney+'],
  [/(^|\.)hotstar\.com$/, 'Hotstar'],
  [/(^|\.)(max\.com|hbomax\.com)$/, 'Max'],
  [/(^|\.)hulu\.com$/, 'Hulu'],
  [/(^|\.)crunchyroll\.com$/, 'Crunchyroll'],
  [/(^|\.)(jiocinema\.com|jiohotstar\.com)$/, 'JioHotstar'],
  [/(^|\.)tv\.apple\.com$/, 'Apple TV+'],
];

export function serviceName(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    for (const [re, name] of SERVICES) if (re.test(host)) return name;
    return host;
  } catch { return 'streaming site'; }
}

export function parseYouTube(raw) {
  const value = String(raw || '').trim();
  if (/^[\w-]{11}$/.test(value)) return value;
  let url;
  try { url = new URL(value.includes('://') ? value : 'https://' + value); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  }
  if (!['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(host)) return null;
  const id = url.pathname === '/watch' ? (url.searchParams.get('v') || '') : (url.pathname.match(/^\/(?:embed|shorts|live)\/([^/?]+)/)?.[1] || '');
  return /^[\w-]{11}$/.test(id) ? id : null;
}

let ytPromise = null;
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve();
  if (ytPromise) return ytPromise;
  ytPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { ytPromise = null; reject(new Error('YouTube API failed to load')); };
    document.head.append(s);
    setTimeout(() => reject(new Error('YouTube API timed out')), 15000);
  });
  return ytPromise;
}

export class Player {
  constructor(frame, hooks) {
    this.frame = frame;
    this.hooks = hooks; // { isHost, onHostEvent(kind), onReady(), onError(msg), onOpenExt() }
    this.video = null;
    this.yt = null;
    this.media = null;
    this.ready = false;
    this.generation = 0;
    this.extState = null;
  }

  get mode() { return this.video?.mode || null; }

  clear() {
    this.generation++;
    try { this.yt?.destroy(); } catch {}
    if (this.media) { try { this.media.pause(); this.media.removeAttribute('src'); this.media.load(); } catch {} }
    this.yt = null; this.media = null; this.ready = false; this.video = null; this.extState = null;
    this.frame.querySelectorAll('.player-slot').forEach(n => n.remove());
  }

  mount(video) {
    this.clear();
    this.video = video;
    const gen = this.generation;
    const host = this.hooks.isHost();
    this.frame.classList.toggle('guest-lock', !host);
    const slot = el('div', { class: 'player-slot' });
    this.frame.prepend(slot);

    if (video.mode === 'mp4') {
      const v = el('video', { playsinline: true, preload: 'auto' });
      v.controls = host;
      v.src = video.url;
      v.addEventListener('loadedmetadata', () => { if (gen === this.generation) { this.ready = true; this.hooks.onReady(); } });
      v.addEventListener('play', () => this.hooks.isHost() && this.hooks.onHostEvent('play'));
      v.addEventListener('pause', () => this.hooks.isHost() && !v.seeking && this.hooks.onHostEvent('pause'));
      v.addEventListener('seeked', () => this.hooks.isHost() && this.hooks.onHostEvent('seek'));
      v.addEventListener('error', () => this.hooks.onError('This video link could not be played. Try a public link that ends in .mp4 or .webm.'));
      slot.append(v);
      this.media = v;
      return;
    }

    if (video.mode === 'youtube') {
      const box = el('div', { id: 'yt-' + gen });
      slot.append(box);
      loadYouTubeApi().then(() => {
        if (gen !== this.generation) return;
        this.yt = new YT.Player(box.id, {
          videoId: video.id, width: '100%', height: '100%',
          playerVars: { autoplay: 0, controls: host ? 1 : 0, disablekb: host ? 0 : 1, fs: 0, iv_load_policy: 3, modestbranding: 1, playsinline: 1, rel: 0 },
          events: {
            onReady: () => { if (gen === this.generation) { this.ready = true; this.hooks.onReady(); } },
            onStateChange: e => {
              if (!this.hooks.isHost()) return;
              if (e.data === YT.PlayerState.PLAYING) this.hooks.onHostEvent('play');
              else if (e.data === YT.PlayerState.PAUSED || e.data === YT.PlayerState.ENDED) this.hooks.onHostEvent('pause');
            },
            onError: e => {
              const code = e?.data;
              this.hooks.onError([101, 150].includes(code) ? 'The owner of this video doesn\'t allow it to play outside YouTube.'
                : code === 100 ? 'This video is private, removed or unavailable.' : 'YouTube could not play this video.');
            },
          },
        });
      }).catch(() => { if (gen === this.generation) this.hooks.onError('The YouTube player could not load. Check your connection.'); });
      return;
    }

    if (video.mode === 'ext') {
      const service = video.service || serviceName(video.url);
      const panel = el('div', { class: 'ext-panel' },
        el('p', { class: 'mono small', text: 'STREAMING / VIA EXTENSION' }),
        el('h3', { text: video.title ? video.title + ' on ' + service : 'Watching on ' + service }),
        el('p', { text: 'Everyone opens it in their own tab, signed in to their own ' + service + ' account. The Syncparty extension keeps the tabs in sync. Chat and voice stay here.' }),
        el('p', { class: 'mono small', id: 'extStatus', text: 'NOT STARTED YET' }),
      );
      const actions = el('div', { class: 'row gap' },
        el('button', { class: 'btn btn-red', type: 'button', text: 'Open synced tab', onclick: () => this.hooks.onOpenExt() }),
      );
      const touchOnly = document.documentElement.dataset.native || matchMedia('(pointer: coarse)').matches;
      if (touchOnly) {
        panel.append(el('p', { class: 'mono small', text: 'STREAMING SYNC NEEDS A COMPUTER (CHROME OR EDGE). ON A PHONE, START THE SAME EPISODE AND STAY IN CHAT AND VOICE HERE.' }));
      } else if (!document.documentElement.dataset.syncpartyExtension) {
        actions.append(el('a', { class: 'btn btn-line', href: 'extension/INSTALL.html', target: '_blank', rel: 'noopener', text: 'Get the extension' }));
      }
      panel.append(actions);
      slot.append(panel);
      this.ready = true;
      queueMicrotask(() => gen === this.generation && this.hooks.onReady());
    }
  }

  setHostMode(isHost) {
    this.frame.classList.toggle('guest-lock', !isHost);
    if (this.media) this.media.controls = isHost;
  }

  time() {
    try {
      if (this.media) return this.media.currentTime || 0;
      if (this.yt?.getCurrentTime) return this.yt.getCurrentTime() || 0;
      if (this.extState) return this.extState.time + (this.extState.playing ? (Date.now() - this.extState.localAt) / 1000 : 0);
    } catch {}
    return 0;
  }

  isPlaying() {
    try {
      if (this.media) return !this.media.paused && !this.media.ended;
      if (this.yt?.getPlayerState) return [YT.PlayerState.PLAYING, YT.PlayerState.BUFFERING].includes(this.yt.getPlayerState());
      if (this.extState) return !!this.extState.playing;
    } catch {}
    return false;
  }

  title() {
    if (this.video?.title) return this.video.title;
    try {
      if (this.yt?.getVideoData) return this.yt.getVideoData()?.title || '';
      if (this.media) return decodeURIComponent(new URL(this.video.url).pathname.split('/').pop() || '') || 'Video link';
    } catch {}
    return '';
  }

  // Returns a promise that rejects if the browser blocked playback.
  play() {
    if (this.media) return this.media.play();
    if (this.yt?.playVideo) { this.yt.playVideo(); return Promise.resolve(); }
    return Promise.resolve();
  }
  pause() { try { this.media ? this.media.pause() : this.yt?.pauseVideo?.(); } catch {} }
  seek(t) {
    try {
      if (this.media) this.media.currentTime = t;
      else this.yt?.seekTo?.(t, true);
    } catch {}
  }
  setRate(r) { if (this.media && Math.abs(this.media.playbackRate - r) > 0.001) this.media.playbackRate = r; }
  setExtState(st) {
    this.extState = { ...st, localAt: Date.now() };
    const s = document.getElementById('extStatus');
    if (s) s.textContent = (st.playing ? 'PLAYING' : 'PAUSED') + ' / HOST AT ' + new Date(st.time * 1000).toISOString().slice(11, 19);
  }
}
