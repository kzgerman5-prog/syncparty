// Syncparty extension, background worker.
// Holds one Realtime connection per synced tab and relays messages to that tab's content script.
// The sync logic itself lives in content.js, next to the video.
importScripts('vendor/supabase.js', 'config.js');

let client = null;
function getClient() {
  if (client) return client;
  const c = self.SYNCPARTY_CONFIG || {};
  client = self.supabase.createClient(c.url, c.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    realtime: { params: { eventsPerSecond: 20 } },
  });
  return client;
}

const tabs = new Map(); // tabId -> { port, channel, room }

const roomKey = tabId => 'room:' + tabId;

async function saveRoom(tabId, room) {
  try { await chrome.storage.session.set({ [roomKey(tabId)]: room }); } catch {}
}
async function loadRoom(tabId) {
  try { return (await chrome.storage.session.get(roomKey(tabId)))[roomKey(tabId)] || null; } catch { return null; }
}
async function forgetRoom(tabId) {
  try { await chrome.storage.session.remove(roomKey(tabId)); } catch {}
}

function closeChannel(tabId) {
  const t = tabs.get(tabId);
  if (t?.channel) {
    try { t.channel.untrack(); } catch {}
    try { getClient().removeChannel(t.channel); } catch {}
    t.channel = null;
  }
}

function presenceList(channel) {
  try { return Object.values(channel.presenceState()).flat(); } catch { return []; }
}

function join(tabId, port, room) {
  closeChannel(tabId);
  const entry = tabs.get(tabId) || { port };
  entry.port = port;
  entry.room = room;
  tabs.set(tabId, entry);
  const ch = getClient().channel('party:' + room.code, {
    config: { private: false, broadcast: { self: false }, presence: { key: room.sessionId } },
  });
  entry.channel = ch;
  const post = msg => { try { entry.port?.postMessage(msg); } catch {} };
  for (const event of ['playback', 'sync-request', 'ping', 'pong', 'chat', 'host-transfer']) {
    ch.on('broadcast', { event }, ({ payload }) => post({ t: 'broadcast', event, payload }));
  }
  ch.on('presence', { event: 'sync' }, () => post({ t: 'presence', list: presenceList(ch) }));
  ch.subscribe(status => {
    post({ t: 'status', status });
    if (status === 'SUBSCRIBED') post({ t: 'presence', list: presenceList(ch) });
  });
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'syncparty') return;
  const tabId = port.sender?.tab?.id;
  if (tabId == null) return;
  port.onMessage.addListener(async msg => {
    const entry = tabs.get(tabId);
    if (msg.t === 'resume') {
      const room = await loadRoom(tabId);
      port.postMessage({ t: 'resume', room });
    } else if (msg.t === 'join') {
      await saveRoom(tabId, msg.room);
      join(tabId, port, msg.room);
    } else if (msg.t === 'send' && entry?.channel) {
      entry.channel.send({ type: 'broadcast', event: msg.event, payload: msg.payload }).catch(() => {});
    } else if (msg.t === 'track' && entry?.channel) {
      entry.channel.track(msg.payload).catch(() => {});
    } else if (msg.t === 'leave') {
      closeChannel(tabId);
      await forgetRoom(tabId);
    }
    // 'keepalive' needs no reply: receiving it keeps this worker awake.
  });
  port.onDisconnect.addListener(() => {
    const entry = tabs.get(tabId);
    if (entry?.port === port) { closeChannel(tabId); tabs.delete(tabId); }
  });
});

chrome.tabs.onRemoved.addListener(tabId => { closeChannel(tabId); tabs.delete(tabId); forgetRoom(tabId); });
