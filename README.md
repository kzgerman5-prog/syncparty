# Syncparty

Make a room, send the link and watch together in sync. Talk over it with voice or camera, chat, react.
A GZ Media project.

**Live:** https://kzgerman5-prog.github.io/syncparty/ · **Setup checklist:** [SETUP.md](SETUP.md)

## What's in v2
- **New design** (Swiss): landing page, sign-in or guest, and the room. Light and dark, phone-first layout.
- **Better sync**: every device measures its clock against the host's, the host sends its position every few seconds, and guests are pulled back if they drift more than a second (direct videos are nudged smoothly).
- **Calls in the room**: voice and camera tiles beside the video, mute, camera on/off, speaking indicator. No pop-up window. Backup hosted call if a network blocks direct calls.
- **Rooms survive the host leaving**: hosting passes to the next person automatically. Reloading drops you back into your room.
- **Accounts or guest**: guests just type a name. Email sign-in links (Google optional) keep your name and recent rooms.
- **Reactions**, @mentions, people list with host controls (make host, remove, ban).
- **Browse page** on Streaming: big search, Netflix-style rows (TMDB), where-to-watch per title (JustWatch data via TMDB), and free public-domain films from the Internet Archive that play right in the room.
- **Streaming services** through the browser extension in `extension/`: Netflix, Prime Video, Disney+, JioHotstar, Max, Hulu, Crunchyroll, Apple TV+.
- **Android app** in `android/` (Capacitor), built into an APK by GitHub Actions.

## How it works
- Static site (no build step): `index.html`, `css/`, `js/`, served by GitHub Pages.
- Rooms are Supabase Realtime channels (`party:<code>`): presence lists who's here, broadcast carries playback, chat and call messages. Nothing is stored in a database.
- Each person's device plays the video itself; only play/pause/time is shared.
- Calls are WebRTC connections between everyone in the call, signalled over the same channel. Good for small rooms (up to 8 by default).

| Folder | What it is |
|---|---|
| `js/app.js` | Rooms, presence, host hand-over, sync, chat, reactions |
| `js/player.js` | YouTube, direct video and streaming (extension) sources |
| `js/browse.js` | Streaming browse page: search, rows, where to watch, free films |
| `js/call.js` | Voice and camera calls |
| `js/auth.js` | Optional sign-in |
| `extension/` | Browser extension for streaming services |
| `android/`, `capacitor.config.json` | Android app shell |
| `supabase/schema.sql` | Tables for later account features |
| `test/` | Automated tests (fake Realtime between browser tabs) |

## Run locally
```
python -m http.server 8000
```
Then open http://localhost:8000.

## Tests
```
npm install
node test/run.cjs path/to/any.webm      # rooms, sync, chat, 3-way call, host hand-over, phone layout
node test/run-ext.cjs path/to/any.webm  # extension: worker starts, streaming tabs follow the host
node test/run-browse.cjs path/to/any.webm # browse page with sample TMDB/Archive answers
```
The tests replace Supabase with a fake that links browser tabs, so they run offline.
