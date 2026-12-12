// Browse: a Netflix-style catalogue for the host.
// Titles and posters come from TMDB; "where to watch" comes from TMDB's JustWatch data.
// Paid titles open in a synced tab on the service (through the extension);
// public-domain films from the Internet Archive play right in the room.
import { config, el, toast } from './util.js';

const TMDB = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
const ARCHIVE = 'https://archive.org';

// Services the extension can sync, matched by TMDB provider name, with their search pages.
const SERVICES = [
  { re: /^netflix/i, name: 'Netflix', search: q => 'https://www.netflix.com/search?q=' + q },
  { re: /amazon prime|prime video/i, name: 'Prime Video', search: q => 'https://www.primevideo.com/search/?phrase=' + q },
  { re: /disney/i, name: 'Disney+', search: q => 'https://www.disneyplus.com/search?q=' + q },
  { re: /hotstar|jiocinema/i, name: 'JioHotstar', search: q => 'https://www.hotstar.com/in/explore?search_query=' + q },
  { re: /crunchyroll/i, name: 'Crunchyroll', search: q => 'https://www.crunchyroll.com/search?q=' + q },
  { re: /^hulu/i, name: 'Hulu', search: q => 'https://www.hulu.com/search?q=' + q },
  { re: /^(max|hbo max)/i, name: 'Max', search: q => 'https://play.max.com/search?q=' + q },
  { re: /apple tv/i, name: 'Apple TV+', search: q => 'https://tv.apple.com/search?term=' + q },
];

export const region = () => String(config.watchRegion || (navigator.language || '').split('-')[1] || 'IN').toUpperCase();
const hasKey = () => !!config.tmdbApiKey;

const cache = new Map();
async function getJson(url, init) {
  if (cache.has(url)) return cache.get(url);
  const p = fetch(url, init).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  cache.set(url, p);
  p.catch(() => cache.delete(url));
  return p;
}

function tmdb(path, params = {}) {
  const key = config.tmdbApiKey;
  const u = new URL(TMDB + path);
  const bearer = key.length > 60; // a v4 "read access token" rather than a v3 key
  if (!bearer) u.searchParams.set('api_key', key);
  u.searchParams.set('language', 'en-US');
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return getJson(u.toString(), bearer ? { headers: { Authorization: 'Bearer ' + key } } : undefined);
}

const fromTmdb = (r, type) => ({
  kind: 'tmdb', type: r.media_type || type, id: r.id,
  title: r.title || r.name || 'Untitled',
  year: (r.release_date || r.first_air_date || '').slice(0, 4),
  poster: r.poster_path ? IMG + 'w342' + r.poster_path : '',
  backdrop: r.backdrop_path ? IMG + 'w780' + r.backdrop_path : '',
  overview: r.overview || '',
  rating: r.vote_average ? r.vote_average.toFixed(1) : '',
});

const ROWS = () => [
  { title: 'Trending this week', load: () => tmdb('/trending/all/week').then(d => d.results.filter(r => r.media_type !== 'person').map(r => fromTmdb(r))) },
  { title: 'On Netflix', load: () => tmdb('/discover/movie', { with_watch_providers: '8', watch_region: region(), sort_by: 'popularity.desc' }).then(d => d.results.map(r => fromTmdb(r, 'movie'))) },
  { title: 'On Prime Video', load: () => tmdb('/discover/movie', { with_watch_providers: '119', watch_region: region(), sort_by: 'popularity.desc' }).then(d => d.results.map(r => fromTmdb(r, 'movie'))) },
  { title: 'Anime', load: () => tmdb('/discover/tv', { with_genres: '16', with_original_language: 'ja', sort_by: 'popularity.desc' }).then(d => d.results.map(r => fromTmdb(r, 'tv'))) },
  { title: 'Popular shows', load: () => tmdb('/tv/popular').then(d => d.results.map(r => fromTmdb(r, 'tv'))) },
  { title: 'Indian films', load: () => tmdb('/discover/movie', { with_origin_country: 'IN', sort_by: 'popularity.desc', 'vote_count.gte': '50' }).then(d => d.results.map(r => fromTmdb(r, 'movie'))) },
];

// ---------- Internet Archive (public-domain feature films) ----------
function archiveSearch(q) {
  const clean = String(q || '').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').trim();
  // Older films with a playable MP4, skipping the collection's adult/exploitation corner.
  // Keeping to 1977 and earlier avoids most newer uploads that aren't really public domain.
  const query = (clean ? 'title:(' + clean + ') AND ' : '')
    + 'collection:(feature_films) AND mediatype:(movies) AND format:(MPEG4 OR h.264) AND year:[1900 TO 1977]'
    + ' -subject:(sex OR erotic OR nudity OR exploitation OR adult OR sexploitation OR burlesque)';
  const u = new URL(ARCHIVE + '/advancedsearch.php');
  u.searchParams.set('q', query);
  ['identifier', 'title', 'year', 'description'].forEach(f => u.searchParams.append('fl[]', f));
  u.searchParams.set('sort[]', 'downloads desc');
  u.searchParams.set('rows', clean ? '12' : '24');
  u.searchParams.set('output', 'json');
  return getJson(u.toString()).then(d => (d.response?.docs || []).map(r => ({
    kind: 'archive', id: r.identifier,
    title: Array.isArray(r.title) ? r.title[0] : (r.title || r.identifier),
    year: String(r.year || '').slice(0, 4),
    poster: ARCHIVE + '/services/img/' + encodeURIComponent(r.identifier),
    backdrop: '',
    overview: String(Array.isArray(r.description) ? r.description[0] : r.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600),
    rating: '',
  })));
}

export async function archiveVideoUrl(id) {
  const meta = await getJson(ARCHIVE + '/metadata/' + encodeURIComponent(id));
  const files = meta.files || [];
  const order = ['h.264', 'h.264 IA', 'MPEG4', '512Kb MPEG4'];
  let best = null;
  for (const fmt of order) { best = files.find(f => f.format === fmt && /\.mp4$/i.test(f.name)); if (best) break; }
  if (!best) best = files.find(f => /\.mp4$/i.test(f.name));
  if (!best) throw new Error('no mp4');
  return ARCHIVE + '/download/' + encodeURIComponent(id) + '/' + best.name.split('/').map(encodeURIComponent).join('/');
}

// ---------- UI ----------
export class Browse {
  constructor({ root, rows, input, dialog, onStream, onFree }) {
    Object.assign(this, { root, rowsEl: rows, input, dialog, onStream, onFree });
    this.started = false;
    this.timer = null;
    this.seq = 0;
    input.addEventListener('input', () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.search(input.value), 350); });
    input.addEventListener('keydown', e => { if (e.key === 'Escape') { input.value = ''; this.search(''); } });
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.home();
  }

  home() {
    const seq = ++this.seq;
    this.rowsEl.replaceChildren();
    if (!hasKey()) {
      this.rowsEl.append(el('div', { class: 'browse-note' },
        el('p', { class: 'strong', text: 'Browsing every movie and show needs a free TMDB key.' }),
        el('p', { class: 'hint', text: 'Sign up at themoviedb.org, then Settings → API, and paste the key into tmdbApiKey in config.js. Free films below already work.' })));
    } else {
      ROWS().forEach(r => this.row(r.title, r.load(), seq));
    }
    this.row('Free to watch now · plays right here', archiveSearch(''), seq);
  }

  async search(q) {
    q = q.trim();
    if (q.length < 2) return this.home();
    const seq = ++this.seq;
    this.rowsEl.replaceChildren();
    if (hasKey()) {
      const results = tmdb('/search/multi', { query: q, include_adult: 'false' })
        .then(d => d.results.filter(r => (r.media_type === 'movie' || r.media_type === 'tv') && r.poster_path).map(r => fromTmdb(r)));
      this.grid('Results for “' + q + '”', results, seq);
    }
    this.row('Free to watch · plays right here', archiveSearch(q), seq, true);
  }

  section(title) {
    const list = el('div', { class: 'tile-row', role: 'list' });
    const sec = el('section', { class: 'browse-row' }, el('h3', { class: 'mono', text: title.toUpperCase() }), list);
    for (let i = 0; i < 6; i++) list.append(el('div', { class: 'poster skeleton', role: 'listitem', 'aria-hidden': 'true' }));
    this.rowsEl.append(sec);
    return { sec, list };
  }

  async row(title, promise, seq, hideIfEmpty = false) {
    const { sec, list } = this.section(title);
    try {
      const items = await promise;
      if (seq !== this.seq) return;
      list.replaceChildren(...items.slice(0, 20).map(it => this.tile(it)));
      if (!items.length) {
        if (hideIfEmpty) sec.remove();
        else list.replaceChildren(el('p', { class: 'hint', text: 'Nothing here right now.' }));
      }
    } catch {
      if (seq !== this.seq) return;
      list.replaceChildren(el('p', { class: 'hint', text: 'Couldn\'t load this row. Check your connection' + (hasKey() ? ' or the TMDB key.' : '.') }));
    }
  }

  async grid(title, promise, seq) {
    const { sec, list } = this.section(title);
    list.className = 'tile-grid';
    try {
      const items = await promise;
      if (seq !== this.seq) return;
      list.replaceChildren(...items.map(it => this.tile(it)));
      if (!items.length) list.replaceChildren(el('p', { class: 'hint', text: 'No matches. Try another spelling.' }));
    } catch {
      if (seq === this.seq) list.replaceChildren(el('p', { class: 'hint', text: 'Search failed. Check your connection or the TMDB key.' }));
    }
  }

  tile(it) {
    const img = it.poster ? el('img', { src: it.poster, alt: '', loading: 'lazy', decoding: 'async' }) : el('span', { class: 'poster-fallback', text: it.title });
    img.addEventListener?.('error', () => img.replaceWith(el('span', { class: 'poster-fallback', text: it.title })));
    return el('button', { class: 'poster', type: 'button', role: 'listitem', 'aria-label': it.title + (it.year ? ', ' + it.year : ''), onclick: () => this.open(it) },
      img,
      it.kind === 'archive' ? el('span', { class: 'poster-badge mono', text: 'FREE' }) : null,
      el('span', { class: 'poster-title', text: it.title }),
      el('span', { class: 'poster-year mono', text: it.year || '' }));
  }

  async open(it) {
    const d = this.dialog;
    const body = el('div', { class: 'td-body' });
    const close = el('button', { class: 'td-close btn btn-line btn-sm', type: 'button', text: 'Close', onclick: () => d.close() });
    const art = it.backdrop || it.poster;
    d.replaceChildren(
      art ? el('img', { class: 'td-art', src: art, alt: '' }) : null,
      el('div', { class: 'td-main' },
        el('div', { class: 'td-head' },
          el('div', {},
            el('p', { class: 'mono small muted', text: [it.kind === 'archive' ? 'PUBLIC DOMAIN FILM' : it.type === 'tv' ? 'SHOW' : 'MOVIE', it.year, it.rating ? '★ ' + it.rating : ''].filter(Boolean).join(' / ') }),
            el('h2', { class: 'td-title', id: 'tdTitle', text: it.title })),
          close),
        it.overview ? el('p', { class: 'td-overview', text: it.overview }) : null,
        body));
    d.setAttribute('aria-labelledby', 'tdTitle');
    if (!d.open) d.showModal();

    if (it.kind === 'archive') {
      const btn = el('button', { class: 'btn btn-red btn-lg', type: 'button', text: 'Play in the room for everyone' });
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = 'Finding the video…';
        try { const url = await archiveVideoUrl(it.id); d.close(); this.onFree({ mode: 'mp4', url, title: it.title }); }
        catch { btn.disabled = false; btn.textContent = 'Play in the room for everyone'; toast('This film has no playable video file. Try another one.'); }
      };
      body.append(btn, el('p', { class: 'hint', text: 'Free and legal: from the Internet Archive\'s public-domain collection. Nobody needs an account.' }));
      return;
    }

    body.append(el('p', { class: 'mono small', text: 'WHERE TO WATCH IN ' + region() }), el('p', { class: 'hint', text: 'Checking…' }));
    let data;
    try { data = (await tmdb('/' + it.type + '/' + it.id + '/watch/providers')).results?.[region()]; }
    catch { body.lastChild.textContent = 'Couldn\'t check where it\'s streaming.'; return; }
    body.lastChild.remove();
    const subs = [...(data?.flatrate || []), ...(data?.free || []), ...(data?.ads || [])];
    const seen = new Set();
    const list = el('div', { class: 'td-providers' });
    const q = encodeURIComponent(it.title);
    for (const p of subs) {
      if (seen.has(p.provider_name)) continue;
      seen.add(p.provider_name);
      const svc = SERVICES.find(s => s.re.test(p.provider_name));
      const logo = p.logo_path ? el('img', { src: IMG + 'w92' + p.logo_path, alt: '', width: '28', height: '28' }) : null;
      if (svc) {
        list.append(el('button', { class: 'btn btn-ink provider', type: 'button', onclick: () => { d.close(); this.onStream({ mode: 'ext', url: svc.search(q), service: svc.name, title: it.title }); } },
          logo, el('span', { text: 'Watch together on ' + svc.name })));
      } else if (data?.link) {
        list.append(el('a', { class: 'btn btn-line provider', href: data.link, target: '_blank', rel: 'noopener' }, logo, el('span', { text: p.provider_name })));
      }
    }
    if (list.children.length) body.append(list);
    else body.append(el('p', { class: 'hint', text: 'Not on a subscription service in ' + region() + ' right now.' }));
    const rentBuy = [...(data?.rent || []), ...(data?.buy || [])].map(p => p.provider_name).filter((n, i, a) => a.indexOf(n) === i);
    if (rentBuy.length) body.append(el('p', { class: 'hint', text: 'Rent or buy: ' + rentBuy.slice(0, 6).join(', ') + '.' }));
    body.append(el('p', { class: 'hint', text: 'Everyone needs their own account on the service and the Syncparty extension on a computer. The service opens on a search for this title: pick it, press play, and the room follows you.' }));
  }
}
