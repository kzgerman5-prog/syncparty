// Small shared helpers.
export const $ = id => document.getElementById(id);
export const config = window.SYNCPARTY_CONFIG || {};

const store = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
  sessionGet(key) { try { return sessionStorage.getItem(key); } catch { return null; } },
  sessionSet(key, value) { try { sessionStorage.setItem(key, value); } catch {} },
};
export { store };

export function sessionId() {
  let id = store.sessionGet('syncparty-session');
  if (!id) { id = crypto.randomUUID(); store.sessionSet('syncparty-session', id); }
  return id;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, b => ALPHABET[b % ALPHABET.length]).join('');
}
// Accepts "PARTY-ABC…", "abc…", or a full invite link. Returns the 10-character code or ''.
export function normalizeCode(value) {
  let raw = String(value || '').trim();
  try { const u = new URL(raw); raw = u.searchParams.get('room') || raw; } catch {}
  return raw.toUpperCase().replace(/[^A-Z0-9-]/g, '').replace(/^PARTY-?/, '').replace(/-/g, '').slice(0, 10);
}
export const displayCode = code => 'PARTY-' + code;

export function cleanName(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 24);
}

let toastTimer = null;
export function toast(text, ms = 3500) {
  const el = $('toast');
  if (!el) return;
  el.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.textContent = ''; }, ms);
}

export async function copyText(value, okText) {
  try { await navigator.clipboard.writeText(value); toast(okText); }
  catch { window.prompt('Copy this:', value); }
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

export function fmtTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0');
}

export function recentRooms() { return store.get('syncparty-recent', []).filter(r => r && r.code); }
export function rememberRoom(code, asHost) {
  const list = recentRooms().filter(r => r.code !== code);
  list.unshift({ code, at: Date.now(), host: !!asHost });
  store.set('syncparty-recent', list.slice(0, 6));
}

export function applyTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#0e0e0e' : '#fafafa';
  document.querySelectorAll('.theme-toggle').forEach(b => { b.textContent = dark ? 'Light' : 'Dark'; b.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme'); });
  store.set('syncparty-theme', dark ? 'dark' : 'light');
}
export function initTheme() {
  const saved = store.get('syncparty-theme', null);
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));
}
