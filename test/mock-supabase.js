// Test double for supabase-js: Realtime broadcast + presence between tabs of one browser,
// over BroadcastChannel. Only used by the local test runner, never shipped to users.
(function () {
  function Channel(name, opts) {
    const key = opts?.config?.presence?.key || Math.random().toString(36).slice(2);
    const bc = new BroadcastChannel('mock-rt:' + name);
    const handlers = [];
    const state = {};
    let mine = null;
    let subscribed = false;
    const fire = (type, filter, arg) => handlers.forEach(h => { if (h.type === type && (!h.filter.event || h.filter.event === filter)) h.cb(arg); });
    bc.onmessage = ({ data }) => {
      if (!subscribed) return;
      if (data.kind === 'broadcast') fire('broadcast', data.event, { payload: data.payload });
      if (data.kind === 'presence') {
        const existed = !!state[data.key];
        state[data.key] = [data.payload];
        fire('presence', 'sync', {});
        if (!existed) fire('presence', 'join', { newPresences: [data.payload] });
      }
      if (data.kind === 'presence-leave' && state[data.key]) {
        const left = state[data.key];
        delete state[data.key];
        fire('presence', 'sync', {});
        fire('presence', 'leave', { leftPresences: left });
      }
      if (data.kind === 'presence-req' && mine) bc.postMessage({ kind: 'presence', key, payload: mine });
    };
    const leave = () => { if (mine) bc.postMessage({ kind: 'presence-leave', key }); };
    addEventListener('pagehide', leave);
    const ch = {
      on(type, filter, cb) { handlers.push({ type, filter: filter || {}, cb }); return ch; },
      subscribe(cb) {
        setTimeout(() => { subscribed = true; bc.postMessage({ kind: 'presence-req' }); cb && cb('SUBSCRIBED'); }, 50);
        return ch;
      },
      async send({ event, payload }) { bc.postMessage({ kind: 'broadcast', event, payload: JSON.parse(JSON.stringify(payload)) }); return 'ok'; },
      async track(payload) {
        mine = payload; state[key] = [payload];
        bc.postMessage({ kind: 'presence', key, payload });
        fire('presence', 'sync', {});
        return 'ok';
      },
      async untrack() { leave(); mine = null; delete state[key]; return 'ok'; },
      presenceState() { return JSON.parse(JSON.stringify(state)); },
      _close() { leave(); subscribed = false; bc.close(); removeEventListener('pagehide', leave); },
    };
    return ch;
  }
  window.supabase = {
    createClient() {
      return {
        channel: (name, opts) => Channel(name, opts),
        removeChannel: ch => ch?._close?.(),
        auth: {
          async getSession() { return { data: { session: null } }; },
          onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
          async signInWithOtp() { window.__otpSent = true; return { error: null }; },
          async signInWithOAuth() { return { error: null }; },
          async signOut() { return { error: null }; },
          async updateUser() { return { error: null }; },
        },
      };
    },
  };
})();
