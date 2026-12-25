# Local Reels — PWA

The original standalone Progressive Web App version of [Local Reels](../README.md):
an offline-first vertical video player (Instagram Reels style) for local
`.mp4` / `.webm` files. Vanilla HTML/CSS/JS, no frameworks.

**Live demo:** https://mohdsuhail1881.github.io/offline-player/pwa/

For the full feature list and the native Android APK, see the
[main README](../README.md).

## Files

| File | Purpose |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The app |
| `manifest.json` | PWA manifest (installable) |
| `sw.js` | Service worker (cache-first app shell) |
| `icons/` | App icons (SVG + PNG) |

## Run locally

```bash
python3 -m http.server 8080
```

Open `http://localhost:8080` in Chrome, tap **Select Folder**, and pick your
videos folder — subfolders are scanned recursively. On Android Chrome you can
also use **Install app / Add to Home screen**.

## Notes

- Folder access uses `showDirectoryPicker()` where available, with a
  `webkitdirectory` fallback that cannot persist the folder.
- On later launches, tap **Re-verify Permission** once if Chrome asks for
  folder access again.
- Bump `CACHE` in `sw.js` whenever you change any app file.
