<div align="center">

# 🎬 Local Reels

**Offline-first vertical video player (Instagram Reels style) for your own local videos.**

Play thousands of clips directly from your folders — including nested subfolders and dot-prefixed folders like `.hidden` — with zero cloud uploads, zero tracking, and no frameworks.

[![Android 13+](https://img.shields.io/badge/Android-13%2B-3DDC84?logo=android&logoColor=white)](apk/)
[![Capacitor 9](https://img.shields.io/badge/Capacitor-9-119EFF?logo=capacitor&logoColor=white)](apk/)
[![PWA](https://img.shields.io/badge/PWA-Installable-5A0FC8?logo=pwa&logoColor=white)](pwa/)
[![100% Offline](https://img.shields.io/badge/100%25-Offline-success)](#-privacy)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[**📥 Download APK**](https://github.com/mohdsuhail1881/offline-player/releases/download/v1.0/LocalReels-v1.0-debug.apk) · [**🌐 Try the PWA**](https://mohdsuhail1881.github.io/offline-player/pwa/) · [**🐛 Report a Bug**](https://github.com/mohdsuhail1881/offline-player/issues)

</div>

---

## 📖 Table of Contents

- [Features](#-features)
- [Install](#-install)
- [Tech Stack](#-tech-stack)
- [Project Structure](#-project-structure)
- [Build from Source](#-build-the-apk-from-source)
- [Run the PWA](#-run-the-original-pwa)
- [Privacy](#-privacy)
- [Test Checklist](#-debug-apk-test-checklist)
- [Contributing](#-contributing)
- [License](#-license)

---

## ✨ Features

### Folder Scanning & Playback

- **Persistent Android SAF access** (`ACTION_OPEN_DOCUMENT_TREE` + `takePersistableUriPermission`) — remembers your folder across restarts
- **Iterative recursive subfolder scanner** (`DocumentsContract` + single `ContentProviderClient`, max 1 open cursor at a time) built to handle **3,000+ videos** across deep folder trees
- **Includes hidden folders** (such as `.hidden`) and dot-prefixed video files; skips only `.thumbnails`, `.`, `..`, and macOS `._*` junk files
- **Supported formats:** `.mp4`, `.webm`, `.m4v`, `.mov` (with natural numeric sorting and live scan progress)
- **Scan diagnostics** in the Library drawer (`☰`): total videos, folders scanned, other video formats found (e.g., `.mkv`/`.3gp`), and any unreadable folders
- **Reliable local video streaming** via a token-protected loopback HTTP/1.1 range server (`206 Partial Content` + `FileChannel.position()` instant seeking)
- **Single-active-audio isolation** — preloaded neighbor slides remain muted and pending `play()` / tap callbacks are cancelled on swipe so audio never bleeds from adjacent videos
- **Virtualized 3-slide vertical feed** with CSS scroll-snap and neighbor preloading
- **Immersive fullscreen** — hides the Android status bar (battery, clock, notifications) and bottom navigation bar during playback (swipe from screen edge to peek)
- **Keep screen on** (`FLAG_KEEP_SCREEN_ON`) while a video is actively playing; clears when paused, ended, or backgrounded
- **Auto-skip on playback error** (up to 5 consecutive errors) with an error overlay
- **Android Back button handling** — closes controls list → closes Library drawer → resets zoom → exits Clean mode → exits app
- **Adaptive & Android 13+ monochrome themed icon** + dark native splash screen

### Gestures & Controls

- **Single-tap anywhere on video:** Pause / Play (`⏸` / `▶`)
- **Double-tap anywhere on video:** Mute / Unmute (`🔇` / `🔊`, persisted)
- **Long-press:** Temporary `2x` playback speed while holding
- **Pinch-to-zoom (up to 18x)** + **single-finger pan** when zoomed + floating `1.0x ✕` reset badge
- **Bottom progress scrubber** with drag-to-seek and live time tooltip
- **Bottom-right `＋` List (LOV) menu** expanding upward with live status badges:
  - **Rotate 90°** (landscape videos)
  - **Playback Speed** (`1x`, `0.5x`, `0.25x`, `0.1x`, `0.0625x`, `1.25x`, `1.5x`, `2x`, `2.25x`, `2.5x`, `3x`, `3.5x`, `5x`)
  - **Display Mode** (`Fit` / `Fill`)
  - **Playback Mode** (`Loop` / `Auto`-advance)
  - **Favorite** (`🤍` / `❤️`)
  - **Sound** (`On` / `Muted`)
  - **Change Folder**
  - **Rescan Folder**
- **Ultra-subtle Clean Mode** (eye icon in top-right) — hides all UI and top gradient, blending the outline eye icon discreetly into both light and dark videos (`mix-blend-mode: difference`)
- **Sequential / Shuffle** (`Seq` / `Shuffle`) mode + **Resume** last played video in Sequential mode

### Library Drawer (`☰`)

- Live **filename search**
- **Favorites only** checkbox with saved count
- **Subfolder dropdown** filter
- Match count + scan diagnostics summary
- Tap any video to jump straight to it (renders first 300 entries in the drawer list for fast scrolling; all videos remain in the feed)

### Keyboard / Mouse Support (Tablets, DeX, Desktop)

- `↑`/`↓` or `k`/`j`: Previous / Next video
- `Space`: Pause / Play
- `←`/`→`: Seek `-5s` / `+5s`
- `M`: Mute • `C`: Clean mode • `S`: Seq / Shuffle • `R`: Rotate 90° • `F`: Fullscreen
- `[` Toggle `0.0625x` ↔ `1x` • `]` Cycle speed
- `Ctrl + Wheel` or `+`/`-`: Zoom • `0` / `Esc`: Reset zoom / close menus

---

## 📥 Install

### Android APK (recommended)

1. Download **[LocalReels-v1.0-debug.apk](https://github.com/mohdsuhail1881/offline-player/releases/download/v1.0/LocalReels-v1.0-debug.apk)** (~10.5 MB) from the [v1.0 release](https://github.com/mohdsuhail1881/offline-player/releases/tag/v1.0) to your phone (**Android 13 or higher**).
2. Open the APK file and allow **Install unknown apps** if Android prompts you.
3. Launch **Local Reels**, tap **Select Folder**, pick your main videos folder, and tap **Use this folder → Allow**.

### Progressive Web App

Open **[mohdsuhail1881.github.io/offline-player](https://mohdsuhail1881.github.io/offline-player/pwa/)** in Chrome on Android, then tap **Install app** / **Add to Home screen**. No APK needed — folder access uses the browser's directory picker.

---

## 🛠️ Tech Stack

| Layer | Technology |
| --- | --- |
| Android app | Capacitor 9 + custom Java plugins (SAF picker, loopback range server) |
| Web UI | Vanilla HTML / CSS / JavaScript — zero frameworks, zero dependencies |
| Folder access | Android Storage Access Framework (`ACTION_OPEN_DOCUMENT_TREE`) |
| Video streaming | Token-protected `127.0.0.1` HTTP/1.1 range server (`206 Partial Content`) |
| PWA | Service Worker (cache-first shell) + Web App Manifest |
| Min. Android | API 33 (Android 13) |

---

## 📂 Project Structure

```text
.
├── release/
│   └── LocalReels-v1.0-debug.apk      # Ready-to-install Android 13+ debug APK
├── apk/
│   ├── capacitor.config.json          # Capacitor config (com.localreels.app)
│   ├── package.json
│   ├── package-lock.json
│   ├── www/                           # Web UI used by Capacitor
│   │   ├── index.html
│   │   ├── style.css
│   │   ├── app.js
│   │   └── icons/
│   └── android/                       # Native Android Studio project (minSdk 33)
│       └── app/src/main/java/com/localreels/app/
│           ├── MainActivity.java      # Splash, edge-to-edge, immersive bars, back button
│           ├── LocalReelsPlugin.java  # SAF picker, persistable perms, iterative scan, wake lock
│           └── LocalVideoServer.java  # Token-protected 127.0.0.1 HTTP range server
├── pwa/                               # Original standalone PWA (also live on GitHub Pages)
│   ├── index.html
│   ├── style.css
│   ├── app.js
│   ├── manifest.json
│   ├── sw.js
│   └── icons/
├── index.html                         # Redirects the GitHub Pages root to pwa/
├── .gitignore
├── .gitattributes
├── LICENSE
└── README.md
```

> Generated files (`node_modules/`, Gradle build outputs, `cap sync` copies under `android/app/src/main/assets/`) are git-ignored and regenerated during the build.

---

## 🔨 Build the APK from Source

### Prerequisites

- **Node.js LTS** (with `npm`)
- **Android Studio** (or Android SDK + JDK compatible with Gradle 9.8)
- Android SDK Platform **37** (`compileSdkVersion = 37`, `minSdkVersion = 33`)

### Steps

```bash
cd apk
npm install
npx cap sync android
cd android
```

- **Windows (PowerShell):**
  ```powershell
  .\gradlew.bat assembleDebug
  ```
- **macOS / Linux:**
  ```bash
  chmod +x gradlew   # first time only, if needed
  ./gradlew assembleDebug
  ```

The compiled APK will be generated at:
`apk/android/app/build/outputs/apk/debug/app-debug.apk`

---

## 🌐 Run the Original PWA

Serve the `pwa/` directory over HTTPS (or `localhost`):

```bash
cd pwa
python3 -m http.server 8080
```

Open `http://localhost:8080` in Chrome, tap **Select Folder**, or use **Install app / Add to Home screen**.

---

## 🔒 Privacy

Local Reels is **100% offline** — zero cloud uploads, zero tracking, zero analytics. Your videos never leave your device.

Although `android.permission.INTERNET` is declared so Android WebView can stream from the app's own token-protected loopback server (`127.0.0.1`), no data ever leaves your device. Cleartext traffic is blocked for all external domains via `network_security_config.xml`.

---

## ✅ Debug APK Test Checklist

- [ ] Install APK on Android 13+ device
- [ ] Verify launcher icon (and monochrome themed icon) and dark splash screen
- [ ] Tap **Select Folder**, choose a folder with nested subfolders / `.hidden`, grant access
- [ ] Confirm all videos scan (check count under `☰` Library)
- [ ] Confirm videos play smoothly with no audio bleed from adjacent slides
- [ ] Test swipe up/down, single-tap pause/play, double-tap mute/unmute, hold `2x`, pinch zoom & pan, scrubber
- [ ] Test bottom-right `＋` LOV list menu (`Rotate`, `Speed`, `Display`, `Playback`, `Favorite`, `Sound`, `Change Folder`, `Rescan Folder`)
- [ ] Test Clean mode eye icon on both dark and bright videos
- [ ] Test `Seq` / `Shuffle`, **Favorites only**, **Mute**, **Search**, and subfolder filter
- [ ] Force-close and reopen: confirm folder is remembered and `Seq` mode resumes at last video
- [ ] Confirm Android status/nav bars stay hidden during playback, Back button closes overlays cleanly, and screen stays on while playing

---

## 🤝 Contributing

Issues and pull requests are welcome. If you find a bug, please include your Android version, device model, and the steps to reproduce it.

---

## 📄 License

Released under the [MIT License](LICENSE). Copyright © 2026 Mohd Suhail.
