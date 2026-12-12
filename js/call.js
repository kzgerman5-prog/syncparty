// In-room voice and camera. Everyone in the call connects directly to everyone else (a "mesh"),
// with Supabase Realtime carrying the connection messages. Free, and right for small rooms.
//
// To avoid two people calling each other at the same moment, the person with the smaller
// session id always starts the connection for each pair ("initiator").
import { config, el, toast } from './util.js';

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO = { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 } };

export class Call {
  constructor({ me, send, members, onChange, tiles }) {
    this.me = me;              // () => { sessionId, name }
    this.send = send;          // payload => Promise<bool>  (broadcasts an 'rtc' event)
    this.members = members;    // () => presence list of people in the room
    this.onChange = onChange;  // () => void   (app re-tracks presence and re-renders controls)
    this.tilesEl = tiles;
    this.inCall = false;
    this.mic = true;
    this.cam = false;
    this.local = null;         // MediaStream
    this.peers = new Map();    // sessionId -> peer
    this.tiles = new Map();    // sessionId -> { root, video, initial, label }
    this.iceServers = null;
    this.audioCtx = null;
    this.meters = new Map();
    this.failed = new Set();
    this.meterTimer = null;
  }

  get state() { return { inCall: this.inCall, mic: this.mic, cam: this.cam }; }

  async loadIceServers() {
    if (this.iceServers) return this.iceServers;
    const list = Array.isArray(config.iceServers) ? [...config.iceServers] : [{ urls: 'stun:stun.l.google.com:19302' }];
    if (config.turn?.urls) list.push(config.turn);
    if (config.turnCredentialsUrl) {
      try {
        const res = await fetch(config.turnCredentialsUrl, { cache: 'no-store' });
        const extra = await res.json();
        if (Array.isArray(extra)) list.push(...extra);
        else if (Array.isArray(extra?.iceServers)) list.push(...extra.iceServers);
      } catch { /* fall back to STUN only */ }
    }
    this.iceServers = list;
    return list;
  }

  inCallMembers() {
    const me = this.me().sessionId;
    return this.members().filter(m => m.inCall && m.sessionId !== me);
  }

  async join(withCamera) {
    if (this.inCall) return;
    const max = config.maxCallSize || 8;
    if (this.inCallMembers().length >= max) { toast('This call is full (' + max + ' people). Try again when someone leaves.'); return; }
    if (!navigator.mediaDevices?.getUserMedia) { toast('This browser can\'t use the microphone. Try Chrome, Edge, Firefox or Safari.'); return; }
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: withCamera ? VIDEO : false });
    } catch (err) {
      if (withCamera) {
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: false }); toast('Camera unavailable, so you joined with voice only.'); }
        catch (e2) { return this.mediaError(e2); }
      } else return this.mediaError(err);
    }
    await this.loadIceServers();
    this.local = stream;
    this.mic = true;
    this.cam = stream.getVideoTracks().length > 0;
    this.inCall = true;
    this.failed.clear();
    try { this.audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch {}
    this.watchLevel(this.me().sessionId, stream);
    this.meterTimer = setInterval(() => this.readMeters(), 220);
    this.onChange();
    await this.send({ type: 'hello', from: this.me().sessionId });
    this.syncPeers();
    this.render();
  }

  mediaError(err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'SecurityError') toast('Microphone access was blocked. Allow it in your browser\'s site settings, then try again.', 6000);
    else if (name === 'NotFoundError') toast('No microphone was found on this device.');
    else toast('Could not start your microphone. Close other apps using it and try again.');
  }

  leave(silent = false) {
    if (!this.inCall) return;
    this.inCall = false;
    if (!silent) this.send({ type: 'bye', from: this.me().sessionId });
    for (const id of [...this.peers.keys()]) this.closePeer(id);
    this.local?.getTracks().forEach(t => t.stop());
    this.local = null;
    this.cam = false;
    clearInterval(this.meterTimer);
    this.meters.clear();
    try { this.audioCtx?.close(); } catch {}
    this.audioCtx = null;
    this.onChange();
    this.render();
  }

  toggleMic() {
    if (!this.local) return;
    this.mic = !this.mic;
    this.local.getAudioTracks().forEach(t => { t.enabled = this.mic; });
    this.onChange();
    this.render();
  }

  async toggleCam() {
    if (!this.local) return;
    if (this.cam) {
      this.local.getVideoTracks().forEach(t => { t.stop(); this.local.removeTrack(t); });
      this.cam = false;
      for (const p of this.peers.values()) this.videoSender(p)?.replaceTrack(null).catch(() => {});
    } else {
      let track;
      try { track = (await navigator.mediaDevices.getUserMedia({ video: VIDEO })).getVideoTracks()[0]; }
      catch { toast('Could not turn on your camera. Check your browser\'s camera permission.'); return; }
      this.local.addTrack(track);
      this.cam = true;
      for (const p of this.peers.values()) this.videoSender(p)?.replaceTrack(track).catch(() => {});
    }
    this.onChange();
    this.render();
  }

  videoSender(peer) {
    const t = peer.pc.getTransceivers().find(x => x.receiver.track?.kind === 'video');
    return t?.sender || null;
  }

  isInitiator(otherId) { return this.me().sessionId < otherId; }

  // Called on every presence change and after joining.
  syncPeers() {
    if (!this.inCall) return;
    const present = new Set(this.inCallMembers().map(m => m.sessionId));
    for (const id of [...this.peers.keys()]) if (!present.has(id)) this.closePeer(id);
    for (const id of present) if (!this.peers.has(id) && this.isInitiator(id)) this.startPeer(id);
    this.render();
  }

  makePeer(id, initiator) {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers || [] });
    const peer = { id, pc, initiator, pendingIce: [], stream: new MediaStream(), restarts: 0, downTimer: null };
    pc.onicecandidate = e => { if (e.candidate) this.send({ type: 'ice', from: this.me().sessionId, to: id, candidate: e.candidate.toJSON() }); };
    pc.ontrack = e => {
      if (!peer.stream.getTracks().includes(e.track)) peer.stream.addTrack(e.track);
      if (e.track.kind === 'audio') this.watchLevel(id, peer.stream);
      this.render();
    };
    pc.onconnectionstatechange = () => this.onPeerState(peer);
    this.peers.set(id, peer);
    return peer;
  }

  async startPeer(id) {
    const peer = this.makePeer(id, true);
    try {
      const audio = this.local?.getAudioTracks()[0] || null;
      const video = this.local?.getVideoTracks()[0] || null;
      const a = peer.pc.addTransceiver('audio', { direction: 'sendrecv' });
      const v = peer.pc.addTransceiver('video', { direction: 'sendrecv' });
      await a.sender.replaceTrack(audio);
      await v.sender.replaceTrack(video);
      if (this.peers.get(id) === peer) await this.offer(peer, false);
    } catch (e) { if (this.peers.get(id) === peer) console.warn('[call] start failed', e); }
  }

  async offer(peer, iceRestart) {
    try {
      const offer = await peer.pc.createOffer({ iceRestart });
      await peer.pc.setLocalDescription(offer);
      await this.send({ type: 'offer', from: this.me().sessionId, to: peer.id, sdp: peer.pc.localDescription.toJSON() });
    } catch (e) { console.warn('[call] offer failed', e); }
  }

  async handleSignal(msg) {
    const me = this.me().sessionId;
    if (!msg || msg.from === me) return;
    if (msg.to && msg.to !== me) return;
    if (msg.type === 'bye') { this.closePeer(msg.from); this.render(); return; }
    if (!this.inCall) return;

    if (msg.type === 'hello') {
      // Someone (re)joined: drop any stale connection; the initiator starts a fresh one.
      if (this.peers.has(msg.from)) this.closePeer(msg.from);
      if (this.isInitiator(msg.from)) this.startPeer(msg.from);
      return;
    }

    if (msg.type === 'offer') {
      let peer = this.peers.get(msg.from);
      if (peer && peer.initiator) return; // the other side shouldn't offer to us; ignore
      if (!peer) peer = this.makePeer(msg.from, false);
      try {
        await peer.pc.setRemoteDescription(msg.sdp);
        const audio = this.local?.getAudioTracks()[0] || null;
        const video = this.local?.getVideoTracks()[0] || null;
        for (const t of peer.pc.getTransceivers()) {
          const kind = t.receiver.track?.kind;
          if (!kind) continue;
          if (t.direction !== 'sendrecv') t.direction = 'sendrecv';
          await t.sender.replaceTrack(kind === 'audio' ? audio : video);
        }
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        await this.send({ type: 'answer', from: me, to: msg.from, sdp: peer.pc.localDescription.toJSON() });
        this.flushIce(peer);
      } catch (e) { if (this.peers.get(msg.from) === peer) console.warn('[call] answer failed', e); }
      return;
    }

    const peer = this.peers.get(msg.from);
    if (!peer) return;
    if (msg.type === 'answer') {
      try { await peer.pc.setRemoteDescription(msg.sdp); this.flushIce(peer); } catch (e) { console.warn('[call] remote answer failed', e); }
    } else if (msg.type === 'ice') {
      if (peer.pc.remoteDescription) peer.pc.addIceCandidate(msg.candidate).catch(() => {});
      else peer.pendingIce.push(msg.candidate);
    }
  }

  flushIce(peer) {
    const list = peer.pendingIce.splice(0);
    list.forEach(c => peer.pc.addIceCandidate(c).catch(() => {}));
  }

  onPeerState(peer) {
    const s = peer.pc.connectionState;
    clearTimeout(peer.downTimer);
    if (s === 'connected') { this.failed.delete(peer.id); peer.restarts = 0; }
    if (s === 'disconnected') peer.downTimer = setTimeout(() => this.recover(peer), 5000);
    if (s === 'failed') this.recover(peer);
    this.render();
  }

  recover(peer) {
    if (!this.peers.has(peer.id) || peer.pc.connectionState === 'connected') return;
    if (peer.initiator && peer.restarts < 2) { peer.restarts++; this.offer(peer, true); return; }
    this.failed.add(peer.id);
    this.render();
    this.onChange();
  }

  closePeer(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    clearTimeout(peer.downTimer);
    try { peer.pc.close(); } catch {}
    this.peers.delete(id);
    this.meters.delete(id);
    this.failed.delete(id);
  }

  // Voice activity: a quiet analyser per stream, read a few times a second.
  watchLevel(id, stream) {
    if (!this.audioCtx || this.meters.has(id) || !stream.getAudioTracks().length) return;
    try {
      const src = this.audioCtx.createMediaStreamSource(stream);
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      this.meters.set(id, { analyser, buf: new Uint8Array(analyser.fftSize), level: 0 });
    } catch {}
  }

  readMeters() {
    for (const [id, m] of this.meters) {
      m.analyser.getByteTimeDomainData(m.buf);
      let sum = 0;
      for (const v of m.buf) { const d = (v - 128) / 128; sum += d * d; }
      const rms = Math.sqrt(sum / m.buf.length);
      m.level = m.level * 0.6 + rms * 0.4;
      const tile = this.tiles.get(id);
      const muted = id === this.me().sessionId ? !this.mic : this.members().find(x => x.sessionId === id)?.mic === false;
      tile?.root.classList.toggle('speaking', !muted && m.level > 0.035);
    }
  }

  tileFor(id) {
    let t = this.tiles.get(id);
    if (t) return t;
    const video = el('video', { autoplay: true, playsinline: true });
    const initial = el('span', { class: 'initial' });
    const label = el('span', { class: 'name' });
    const status = el('span', { class: 'mono small' });
    const root = el('div', { class: 'tile' }, video, initial, el('div', { class: 'meta' }, label, status));
    t = { root, video, initial, label, status, stream: null };
    this.tiles.set(id, t);
    return t;
  }

  render() {
    const meId = this.me().sessionId;
    const people = [];
    if (this.inCall) people.push({ sessionId: meId, name: this.me().name + ' (you)', mic: this.mic, cam: this.cam, self: true });
    for (const m of this.inCallMembers()) people.push({ sessionId: m.sessionId, name: m.name, mic: m.mic !== false, cam: !!m.cam });
    if (!this.inCall) people.length = 0; // only show tiles to people in the call (they can hear it)
    const keep = new Set(people.map(p => p.sessionId));
    for (const [id, t] of this.tiles) if (!keep.has(id)) { t.root.remove(); this.tiles.delete(id); }

    people.forEach(p => {
      const t = this.tileFor(p.sessionId);
      const stream = p.self ? this.local : this.peers.get(p.sessionId)?.stream || null;
      if (t.stream !== stream) {
        t.stream = stream;
        t.video.srcObject = stream;
        t.video.muted = !!p.self;
        if (stream) t.video.play?.().catch(() => {});
      }
      t.video.style.visibility = p.cam ? 'visible' : 'hidden';
      t.initial.textContent = (p.name || '?').trim().slice(0, 1).toUpperCase();
      t.initial.hidden = !!p.cam;
      t.label.textContent = p.name;
      const peer = this.peers.get(p.sessionId);
      const failed = this.failed.has(p.sessionId);
      const connecting = !p.self && (!peer || !['connected'].includes(peer.pc.connectionState));
      t.status.textContent = failed ? 'NO LINK' : connecting ? '…' : p.mic ? '' : 'MUTED';
      t.root.classList.toggle('off', !p.mic || failed);
      if (t.root.parentNode !== this.tilesEl) this.tilesEl.append(t.root);
    });
  }

  hasFailures() { return this.failed.size > 0; }
}
