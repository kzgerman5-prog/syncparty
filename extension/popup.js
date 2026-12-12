const $ = id => document.getElementById(id);
const cfg = self.SYNCPARTY_CONFIG || {};

function normalizeCode(value) {
  let raw = String(value || '').trim();
  try { const u = new URL(raw); raw = u.searchParams.get('room') || new URLSearchParams(u.hash.slice(1)).get('syncparty') || raw; } catch {}
  return raw.toUpperCase().replace(/[^A-Z0-9-]/g, '').replace(/^PARTY-?/, '').replace(/-/g, '').slice(0, 10);
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function ask(tab, msg) {
  try { return await chrome.tabs.sendMessage(tab.id, msg); } catch { return null; }
}

async function refresh() {
  const tab = await activeTab();
  const status = tab ? await ask(tab, { t: 'popup-status' }) : null;
  $('inRoom').hidden = $('joinForm').hidden = $('unsupported').hidden = true;
  if (!status) { $('unsupported').hidden = false; return; }
  $('svc').textContent = (status.service || '').toUpperCase();
  if (status.room) {
    $('inRoom').hidden = false;
    $('roomLine').textContent = 'PARTY-' + status.room.code + (status.people ? ' / ' + status.people + ' IN ROOM' : '');
    $('roleLine').textContent = !status.connected ? 'Connecting…' : !status.video ? 'Start the video to sync it.' : status.host ? 'You control playback for everyone.' : 'Following the host.';
  } else {
    $('joinForm').hidden = false;
    const saved = await chrome.storage.local.get(['name', 'code']);
    $('name').value = saved.name || '';
    $('code').value = saved.code ? 'PARTY-' + saved.code : '';
  }
}

$('join').addEventListener('click', async () => {
  const code = normalizeCode($('code').value);
  const name = $('name').value.trim().slice(0, 24) || 'Viewer';
  if (code.length !== 10) { $('code').focus(); return; }
  await chrome.storage.local.set({ name, code });
  const tab = await activeTab();
  await ask(tab, { t: 'popup-join', code, name, host: $('host').checked });
  setTimeout(refresh, 600);
});

$('leave').addEventListener('click', async () => { await ask(await activeTab(), { t: 'popup-leave' }); refresh(); });

$('inject').addEventListener('click', async () => {
  const tab = await activeTab();
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    setTimeout(refresh, 300);
  } catch { $('unsupported').querySelector('p').textContent = 'This page can\'t be synced (browser pages and some sites block extensions).'; }
});

$('openApp').addEventListener('click', e => { e.preventDefault(); chrome.tabs.create({ url: cfg.appUrl || 'https://kzgerman5-prog.github.io/syncparty/' }); });

refresh();
