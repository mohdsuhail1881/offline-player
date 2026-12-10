# Local Reels

Offline-first vertical video player (Instagram Reels style) for local .mp4 / .webm files.
Vanilla JS, no frameworks.

## Files
- index.html, style.css, app.js - the app
- manifest.json - PWA manifest
- sw.js - service worker (cache-first app shell)
- icons/ - 192, 512 and maskable 512 PNG icons (placeholders - replace with your own artwork)

## Run / deploy
1. Host the folder over HTTPS (GitHub Pages, Netlify, Cloudflare Pages) or run locally:
   `python3 -m http.server 8080` and open http://localhost:8080
2. Open in Chrome on Android, then menu > Install app / Add to Home screen.
3. Tap "Select Folder" and pick your videos folder. Subfolders are scanned recursively.
4. On later launches, tap "Re-verify Permission" once if Chrome asks for access again.

## Notes
- If showDirectoryPicker() is unavailable, a webkitdirectory fallback is used; it cannot persist the folder.
- Bump CACHE in sw.js whenever you change any app file.
