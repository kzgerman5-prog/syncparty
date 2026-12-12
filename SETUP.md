# Syncparty setup checklist

Everything here is free. Steps 1–2 are needed to go live; the rest add features.

## 1. Put the new version live
Merge the `v2-swiss-rebuild` pull request into `main` on GitHub. The **Deploy to GitHub Pages** workflow publishes it to
https://kzgerman5-prog.github.io/syncparty/ within a couple of minutes.

To try it before merging, download the branch and run `python -m http.server 8000` in the folder, then open http://localhost:8000.

## 2. Let email sign-in links come back to the site (2 minutes)
Supabase → your project → **Authentication → URL Configuration**:
- **Site URL**: `https://kzgerman5-prog.github.io/syncparty/`
- **Redirect URLs**: add `https://kzgerman5-prog.github.io/syncparty/**` and `http://localhost:8000/**`

Without this, the sign-in email links open `localhost:3000` instead of Syncparty.
Supabase's built-in email sender only sends a few emails per hour. That's fine to start; later you can add free SMTP (e.g. Resend or Brevo) under **Authentication → Emails → SMTP**.

## 3. (Optional) Google sign-in
1. Google Cloud Console → APIs & Services → Credentials → **Create OAuth client ID** (Web application).
   Authorised redirect URI: `https://svhakcxuowjpnqpcuscn.supabase.co/auth/v1/callback`
2. Supabase → **Authentication → Sign In / Providers → Google**: paste the client ID and secret, enable.
3. In `config.js` change `authProviders: ['email']` to `authProviders: ['email', 'google']`.

## 4. (Recommended) A relay so calls work on strict networks
Most home Wi-Fi connects directly. Some school, office and mobile networks need a relay ("TURN") server, which is what made the old in-app calls stall.
Free option: **Metered Open Relay** (https://www.metered.ca/tools/openrelay/), 20 GB a month.
1. Sign up and create a TURN app.
2. Copy the credentials API URL. It looks like `https://YOURAPP.metered.live/api/v1/turn/credentials?apiKey=...`
3. Paste it into `config.js` as `turnCredentialsUrl: '...'`.

Until then, if a call can't connect, Syncparty shows a link to the free backup call (the old Freifunk Jitsi server).

## 5. Streaming services (Netflix, Prime Video, Disney+…)
After step 1, the extension zip is at https://kzgerman5-prog.github.io/syncparty/extension/INSTALL.html with install steps.
Publishing it on the Chrome Web Store costs a one-time $5 developer fee; until then, people install it with "Load unpacked".
If you ever move the site to another address, update `appUrl` in `extension/config.js` and the `site-flag.js` match in `extension/manifest.json`.

## 5b. Browse page for Streaming (free TMDB key)
When the host picks **Streaming**, a big search bar and Netflix-style rows appear. Free public-domain films work right away.
To show every movie, show and anime with posters and "where to watch":
1. Sign up at https://www.themoviedb.org/signup, then Settings → API → request a free Developer key.
2. Paste the **API Key** (or the longer **API Read Access Token**) into `config.js` as `tmdbApiKey: '...'`.
3. Optional: set `watchRegion: 'IN'` (or your country) for the "where to watch" lists.

## 6. Android app
The **Build Android app** workflow builds `syncparty.apk` on every change to the Android project:
- From a branch: open the workflow run on GitHub → **Artifacts** → `syncparty-android`.
- From `main`: the **Android app (latest)** release has `syncparty.apk` for direct download on a phone.
To force a build: Actions → Build Android app → **Run workflow**.

The app loads the live website, so updating the site updates the app. If the site address changes, update `server.url` in `capacitor.config.json`.

## 7. (Later) Account features: profiles, saved rooms, friends
Run `supabase/schema.sql` in Supabase → SQL Editor. The tables and security rules are ready; the app doesn't use them yet.

## Free plan limits to know
Supabase's free Realtime allows 200 people connected at once and 100 messages per second across the whole project ([limits](https://supabase.com/docs/guides/realtime/limits)).
That's plenty for friends and early users. When you outgrow it: Supabase Pro, and a hosted call server (LiveKit) instead of everyone-to-everyone calls.
