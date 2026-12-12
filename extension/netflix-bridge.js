// Runs inside Netflix's own page. Netflix breaks if a video's time is changed directly,
// so seeking (and play/pause, for safety) goes through Netflix's player API instead.
(() => {
  if (window.__syncpartyBridge) return;
  window.__syncpartyBridge = true;
  function player() {
    try {
      const vp = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
      const id = vp.getAllPlayerSessionIds().find(s => s.startsWith('watch')) || vp.getAllPlayerSessionIds()[0];
      return vp.getVideoPlayerBySessionId(id);
    } catch { return null; }
  }
  window.addEventListener('message', e => {
    if (e.source !== window || !e.data || typeof e.data.__syncparty !== 'string') return;
    const p = player();
    const v = document.querySelector('video');
    try {
      if (e.data.__syncparty === 'seek') { if (p) p.seek(Number(e.data.value) || 0); }
      else if (e.data.__syncparty === 'play') { if (p) p.play(); else v?.play(); }
      else if (e.data.__syncparty === 'pause') { if (p) p.pause(); else v?.pause(); }
    } catch {}
  });
})();
