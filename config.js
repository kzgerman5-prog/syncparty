// Syncparty settings. Everything here is visible to visitors by design:
// only ever put the Supabase *publishable* key here, never a secret or service_role key.
window.SYNCPARTY_CONFIG = {
  url: 'https://svhakcxuowjpnqpcuscn.supabase.co',
  publishableKey: 'sb_publishable_--txUrHkTMp6fnwMLdFlvA_yTzH79uk',

  // Where the web app lives. The Android app and the extension open this address.
  appUrl: 'https://kzgerman5-prog.github.io/syncparty/',

  // Sign-in options shown on the join screen. Email links work on every Supabase project.
  // Add 'google' after you turn on the Google provider in Supabase (see SETUP.md).
  authProviders: ['email'],

  // Streaming browse page. A free TMDB key (themoviedb.org → Settings → API) shows every
  // movie, show and anime with posters and where to watch. Either the "API Key" or the
  // longer "API Read Access Token" works. Without it, only the free films row appears.
  tmdbApiKey: 'cf7373ff293365c52c2497f64d8e51d0',
  // Country for "where to watch" (two letters, e.g. 'IN', 'US', 'AE'). Empty = from the browser.
  watchRegion: 'IN',

  // Voice and camera. STUN servers help two devices find each other.
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
  ],
  // Some networks (strict school, office or mobile carriers) need a relay (TURN) server.
  // Free options are in SETUP.md. Paste either a fixed server here:
  //   turn: { urls: ['turn:example.com:3478'], username: 'user', credential: 'pass' },
  turn: null,
  // …or a URL that returns a JSON list of ICE servers (Metered's free Open Relay gives you one):
  turnCredentialsUrl: '',

  // People per call. Calls connect everyone to everyone, which suits small rooms.
  maxCallSize: 8,

  // If a direct call can't connect, Syncparty offers this free hosted call as a backup.
  backupCallDomain: 'meet.ffmuc.net',
};
