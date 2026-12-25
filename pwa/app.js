'use strict';
(() => {
  const VIDEO_RE = /\.(mp4|webm|m4v|mov)$/i;
  const MAX_ZOOM = 18;
  const SPEEDS = [1, 0.5, 0.25, 0.1, 0.0625, 1.25, 1.5, 2, 2.25, 2.5, 3, 3.5, 5,];
  const $ = (id) => document.getElementById(id);

 const el = {
    scroller: $('scroller'), topbar: $('topbar'), start: $('start'), status: $('status'),
    pick: $('pickBtn'), verify: $('verifyBtn'), sort: $('sortBtn'), auto: $('autoBtn'),
    speed: $('speedBtn'), fit: $('fitBtn'), mute: $('muteBtn'), vol: $('volSlider'),
    fav: $('favBtn'), clean: $('cleanBtn'), drawerBtn: $('drawerBtn'), refresh: $('refreshBtn'),
    folder: $('folderBtn'), fallback: $('fallbackInput'), zoomBadge: $('zoomBadge'), pcNav: $('pcNav'),
    prevBtn: $('prevBtn'), nextBtn: $('nextBtn'), zoomInBtn: $('zoomInBtn'), zoomOutBtn: $('zoomOutBtn'),
    drawer: $('drawer'), drawerClose: $('drawerClose'), searchInput: $('searchInput'),
    favOnlyCheck: $('favOnlyCheck'), favCount: $('favCount'), folderFilter: $('folderFilter'),
    filterInfo: $('filterInfo'), fileList: $('fileList'),
    radialMenu: $('radialMenu'), radialToggle: $('radialToggle'),
    radialMenu: $('radialMenu'), radialToggle: $('radialToggle'),
    radialClose: $('radialClose'), radialBackdrop: $('radialBackdrop'), rotate: $('rotateBtn'),
    radialBackdrop: $('radialBackdrop'), rotate: $('rotateBtn'),
  };

  const loadJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };

  const state = {
    allFiles: [],
    files: [],
    mode: localStorage.getItem('mode') === 'random' ? 'random' : 'seq',
    autoAdvance: localStorage.getItem('autoAdvance') === '1',
    fitCover: localStorage.getItem('fitCover') === '1',
    speedIdx: Number(localStorage.getItem('speedIdx')) || 0,
    muted: localStorage.getItem('muted') === '1',
    volume: Number(localStorage.getItem('volume') ?? 1),
    favorites: new Set(loadJSON('favorites', [])),
    filterFolder: '',
    filterQuery: '',
    favOnly: false,
    rootHandle: null,
  };

  const mod = (a, n) => ((a % n) + n) % n;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const fmtTime = (s) => {
    if (!isFinite(s) || s < 0) return '0:00';
    const m = Math.floor(s / 60), sec = Math.floor(s % 60);
    return `${m}:${sec < 10 ? '0' : ''}${sec}`;
  };

  /* ---------------------------- IndexedDB ---------------------------- */
  const idb = {
    db: null,
    open() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open('local-reels', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('kv');
        req.onsuccess = () => { this.db = req.result; resolve(); };
        req.onerror = () => reject(req.error);
      });
    },
    get(key) {
      return new Promise((resolve, reject) => {
        const q = this.db.transaction('kv').objectStore('kv').get(key);
        q.onsuccess = () => resolve(q.result);
        q.onerror = () => reject(q.error);
      });
    },
    set(key, value) {
      return new Promise((resolve, reject) => {
        const tx = this.db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
  };

  /* ------------------------ Folder scanning -------------------------- */
  async function scanDirectory(dir, prefix, out, onProgress) {
    const entries = [];
    try {
      for await (const [name, handle] of dir.entries()) entries.push([name, handle]);
    } catch (err) {
      console.warn('Cannot read directory', prefix, err);
      return;
    }
    entries.sort((a, b) => natural(a[0], b[0]));
    for (const [name, handle] of entries) {
      if (name.startsWith('.')) continue;
      if (handle.kind === 'directory') {
        await scanDirectory(handle, prefix + name + '/', out, onProgress);
      } else if (VIDEO_RE.test(name)) {
        out.push({ name, path: prefix + name, folder: prefix.slice(0, -1) || '/', handle });
        if (out.length % 25 === 0) onProgress(out.length);
      }
    }
  }

  async function hasPermission(handle, request) {
    const opts = { mode: 'read' };
    if ((await handle.queryPermission(opts)) === 'granted') return true;
    if (request) return (await handle.requestPermission(opts)) === 'granted';
    return false;
  }

  function setStatus(text) { el.status.textContent = text; }

  function showStart({ verify = false } = {}) {
    teardownFeed();
    el.start.hidden = false;
    el.verify.hidden = !verify;
  }

  async function loadFromHandle(handle) {
    showStart();
    setStatus('Scanning folder…');
    const out = [];
    try {
      await scanDirectory(handle, '', out, (n) => setStatus(`Scanning… ${n} videos found`));
    } catch (err) {
      setStatus('Scan failed: ' + err.message);
      return;
    }
    if (!out.length) { setStatus('No supported videos found in that folder.'); return; }
    state.allFiles = out;
    populateFolders();
    applyFilters(true);
  }

  async function pickFolder() {
    if (window.showDirectoryPicker) {
      try {
        const handle = await window.showDirectoryPicker({ id: 'local-reels', mode: 'read' });
        state.rootHandle = handle;
        try { await idb.set('root', handle); } catch {}
        await loadFromHandle(handle);
      } catch (err) {
        if (err.name !== 'AbortError') { showStart(); setStatus('Could not open folder: ' + err.message); }
      }
    } else {
      el.fallback.click();
    }
  }

  el.fallback.addEventListener('change', () => {
    const list = Array.from(el.fallback.files || [])
      .filter((f) => VIDEO_RE.test(f.name))
      .map((f) => {
        const p = f.webkitRelativePath || f.name;
        const slash = p.lastIndexOf('/');
        return { name: f.name, path: p, folder: slash > 0 ? p.slice(0, slash) : '/', file: f };
      })
      .filter((it) => !it.path.split('/').some((seg) => seg.startsWith('.')));
    list.sort((a, b) => natural(a.path, b.path));
    el.fallback.value = '';
    if (!list.length) { showStart(); setStatus('No supported videos found in that folder.'); return; }
    state.allFiles = list;
    populateFolders();
    applyFilters(true);
  });

  // Drag & Drop folder support on PC
  el.start.addEventListener('dragover', (e) => { e.preventDefault(); el.start.classList.add('drag-over'); });
  el.start.addEventListener('dragleave', () => el.start.classList.remove('drag-over'));
  el.start.addEventListener('drop', async (e) => {
    e.preventDefault();
    el.start.classList.remove('drag-over');
    const item = [...(e.dataTransfer.items || [])].find((i) => i.getAsFileSystemHandle);
    if (!item) return;
    const handle = await item.getAsFileSystemHandle();
    if (handle && handle.kind === 'directory') {
      state.rootHandle = handle;
      try { await idb.set('root', handle); } catch {}
      await loadFromHandle(handle);
    }
  });

  async function verifyPermission() {
    if (!state.rootHandle) return pickFolder();
    try {
      if (await hasPermission(state.rootHandle, true)) await loadFromHandle(state.rootHandle);
      else setStatus('Permission was not granted. Tap again, or select the folder manually.');
    } catch {
      setStatus('Saved folder is no longer available. Please select it again.');
      el.verify.hidden = true;
    }
  }

  /* ----------------------- True Shuffle Navigation ------------------- */
  const nav = {
    cur: 0, order: [], pos: 0,
    buildOrder(startIdx) {
      const n = state.files.length;
      this.order = Array.from({ length: n }, (_, i) => i);
      if (state.mode === 'random') {
        for (let i = n - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [this.order[i], this.order[j]] = [this.order[j], this.order[i]];
        }
        const idx = this.order.indexOf(startIdx);
        if (idx > 0) [this.order[0], this.order[idx]] = [this.order[idx], this.order[0]];
        this.pos = 0;
      } else {
        this.pos = clamp(startIdx, 0, Math.max(0, n - 1));
      }
      this.cur = this.order[this.pos] ?? 0;
    },
    at(off) {
      const n = this.order.length;
      if (!n) return 0;
      return this.order[mod(this.pos + off, n)];
    },
    move(dir) {
      const n = this.order.length;
      if (!n) return;
      this.pos = mod(this.pos + dir, n);
      this.cur = this.order[this.pos];
    },
  };

  /* --------------------------- Slide pool ---------------------------- */
  let slides = [];
  let active = null;
  let touching = false;
  let settleTimer = 0;
  let settleTries = 0;
  let errorStreak = 0;
  let rafId = 0;

  const io = new IntersectionObserver(onIntersect, { root: el.scroller, threshold: [0, 0.6] });

  function div(cls, text) {
    const d = document.createElement('div');
    d.className = cls;
    if (text !== undefined) d.textContent = text;
    return d;
  }

  /* ----------------------- 10x Zoom & Pan Engine --------------------- */
  function applyZoom(slide) {
    const { z } = slide;
    const rect = slide.stage.getBoundingClientRect();
    const w = rect.width || 1, h = rect.height || 1;
    if (z.scale <= 1.001) {
      z.scale = 1; z.tx = 0; z.ty = 0;
    } else {
      z.scale = clamp(z.scale, 1, MAX_ZOOM);
      // Allow panning all the way to every corner & edge
      const minX = w - w * z.scale;
      const minY = h - h * z.scale;
      z.tx = clamp(z.tx, minX, 0);
      z.ty = clamp(z.ty, minY, 0);
    }
    slide.v.style.transform = `translate3d(${z.tx}px, ${z.ty}px, 0) scale(${z.scale})`;
    if (slide === active) syncZoomUI(slide);
  }

  function zoomAt(slide, newScale, clientX, clientY) {
    const rect = slide.stage.getBoundingClientRect();
    const cx = clientX - rect.left;
    const cy = clientY - rect.top;
    const oldScale = slide.z.scale;
    const clamped = clamp(newScale, 1, MAX_ZOOM);
    const ratio = clamped / oldScale;
    slide.z.tx = cx - (cx - slide.z.tx) * ratio;
    slide.z.ty = cy - (cy - slide.z.ty) * ratio;
    slide.z.scale = clamped;
    applyZoom(slide);
  }

  function resetZoom(slide = active) {
    if (!slide) return;
    slide.z.scale = 1; slide.z.tx = 0; slide.z.ty = 0;
    applyZoom(slide);
  }

  function syncZoomUI(slide) {
    const zoomed = slide && slide.z.scale > 1.01;
    el.scroller.classList.toggle('zoom-locked', zoomed);
    el.zoomBadge.hidden = !zoomed;
    if (zoomed) el.zoomBadge.textContent = `${slide.z.scale.toFixed(1)}x ✕`;
  }

  function makeSlide(fileIdx) {
    const item = state.files[fileIdx];
    const section = document.createElement('section');
    section.className = 'slide';

    const stage = div('video-stage');
    const v = document.createElement('video');
    v.loop = !state.autoAdvance;
    v.muted = state.muted;
    v.volume = state.volume;
    v.playbackRate = SPEEDS[state.speedIdx];
    v.playsInline = true;
    v.preload = 'metadata';
    v.controls = false;
    v.disablePictureInPicture = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');

    const info = div('info');
    const timeEl = div('time', '0:00 / 0:00');
    const meta = div('meta');
    meta.append(div('count', `${fileIdx + 1} / ${state.files.length}`), timeEl);
    info.append(div('name', item.name), div('path', item.folder), meta);

    const progressWrap = div('progress-wrap');
    const progress = div('progress');
    const bar = document.createElement('i');
    const timeTip = div('time-tip', '0:00');
    progress.appendChild(bar);
    progressWrap.append(progress, timeTip);

    const flash = div('flash');
    stage.appendChild(v);
    section.append(stage, info, progressWrap, flash);

    const slide = {
      el: section, stage, v, bar, timeEl, flash, idx: fileIdx,
      url: null, dead: false, loading: null, userPaused: false,
      z: { scale: 1, tx: 0, ty: 0 },
    };
    section._slide = slide;

    v.addEventListener('playing', () => { errorStreak = 0; });
    v.addEventListener('error', () => { if (!slide.dead && slide.url) showError(slide); });
    v.addEventListener('ended', () => {
      if (state.autoAdvance && slide === active && state.files.length > 1) {
        resetZoom(slide);
        scrollToNext();
      }
    });

    // Interactive Scrubber
    let scrubbing = false;
    const scrubTo = (clientX) => {
      const r = progressWrap.getBoundingClientRect();
      const pct = clamp((clientX - r.left) / r.width, 0, 1);
      if (v.duration) {
        v.currentTime = pct * v.duration;
        bar.style.transform = `scaleX(${pct})`;
        timeTip.textContent = `${fmtTime(v.currentTime)} / ${fmtTime(v.duration)}`;
      }
    };
    progressWrap.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      scrubbing = true;
      progressWrap.classList.add('scrubbing');
      progressWrap.setPointerCapture(e.pointerId);
      scrubTo(e.clientX);
    });
    progressWrap.addEventListener('pointermove', (e) => { if (scrubbing) { e.stopPropagation(); scrubTo(e.clientX); } });
    const endScrub = (e) => {
      if (!scrubbing) return;
      e.stopPropagation();
      scrubbing = false;
      progressWrap.classList.remove('scrubbing');
    };
    progressWrap.addEventListener('pointerup', endScrub);
    progressWrap.addEventListener('pointercancel', endScrub);
    progressWrap.addEventListener('click', (e) => e.stopPropagation());

    // Unified Pointer Gestures: Pinch-to-Zoom, Pan, Long-Press 2x, Double-Tap Seek/Reset, Tap Pause
    const pointers = new Map();
    let pinchStartDist = 0, pinchStartScale = 1;
    let panStartX = 0, panStartY = 0, panTx = 0, panTy = 0;
    let downX = 0, downY = 0, moved = false, didMulti = false;
    let holdTimer = 0, holding2x = false;
    let lastTap = 0, tapTimer = 0;

    stage.addEventListener('pointerdown', (e) => {
      if (slide !== active || e.button === 2) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      stage.setPointerCapture(e.pointerId);

      if (pointers.size === 1) {
        moved = false; didMulti = false;
        downX = e.clientX; downY = e.clientY;
        panStartX = e.clientX; panStartY = e.clientY;
        panTx = slide.z.tx; panTy = slide.z.ty;
        if (slide.z.scale > 1.01) stage.classList.add('panning');

        // Long-press for 2x speed (only when not zoomed)
        if (slide.z.scale <= 1.01) {
          clearTimeout(holdTimer);
          holdTimer = setTimeout(() => {
            if (!moved && pointers.size === 1 && !v.paused) {
              holding2x = true;
              v.playbackRate = 2;
              doFlash(flash, '2x ⏩');
            }
          }, 380);
        }
      } else if (pointers.size === 2) {
        didMulti = true;
        clearTimeout(holdTimer);
        const [p1, p2] = [...pointers.values()];
        pinchStartDist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
        pinchStartScale = slide.z.scale;
      }
    });

    stage.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        const [p1, p2] = [...pointers.values()];
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const midX = (p1.x + p2.x) / 2, midY = (p1.y + p2.y) / 2;
        zoomAt(slide, pinchStartScale * (dist / pinchStartDist), midX, midY);
        return;
      }

      if (pointers.size === 1) {
        const dx = e.clientX - downX, dy = e.clientY - downY;
        if (Math.hypot(dx, dy) > 8) { moved = true; clearTimeout(holdTimer); }
        if (slide.z.scale > 1.01) {
          slide.z.tx = panTx + (e.clientX - panStartX);
          slide.z.ty = panTy + (e.clientY - panStartY);
          applyZoom(slide);
        }
      }
    });

    const onPointerUp = (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      stage.classList.remove('panning');
      clearTimeout(holdTimer);

      if (holding2x) {
        holding2x = false;
        v.playbackRate = SPEEDS[state.speedIdx];
        return;
      }
      if (pointers.size === 1) {
        // Re-anchor pan if one finger lifted from pinch
        const [rem] = [...pointers.values()];
        panStartX = rem.x; panStartY = rem.y;
        panTx = slide.z.tx; panTy = slide.z.ty;
        return;
      }
      if (moved || didMulti) return;

      // Single vs Double Tap
      const now = Date.now();
      const rect = stage.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / rect.width;

      if (now - lastTap < 260) {
        clearTimeout(tapTimer);
        lastTap = 0;
        if (slide.z.scale > 1.01) {
          resetZoom(slide);
          doFlash(flash, '1x');
        } else if (relX < 0.35) {
          v.currentTime = Math.max(0, v.currentTime - 5);
          doFlash(flash, '↺ 5s');
        } else if (relX > 0.65) {
          v.currentTime = Math.min(v.duration || 0, v.currentTime + 5);
          doFlash(flash, '5s ↻');
        }
      } else {
        lastTap = now;
        tapTimer = setTimeout(() => {
          if (v.paused) { slide.userPaused = false; playVideo(slide); doFlash(flash, '▶'); }
          else { slide.userPaused = true; v.pause(); doFlash(flash, '⏸'); }
        }, 220);
      }
    };
    stage.addEventListener('pointerup', onPointerUp);
    stage.addEventListener('pointercancel', onPointerUp);

    return slide;
  }

  function doFlash(node, glyph) {
    node.textContent = glyph;
    node.classList.remove('show');
    void node.offsetWidth;
    node.classList.add('show');
  }

  function showError(slide) {
    if (!slide.el.querySelector('.error-msg')) {
      slide.el.appendChild(div('error-msg', `Can't play "${state.files[slide.idx].name}"`));
    }
    if (slide === active && ++errorStreak <= 5 && state.files.length > 1) {
      setTimeout(() => { if (slide === active && !slide.dead) scrollToNext(); }, 900);
    }
  }

  function scrollToNext() {
    resetZoom();
    el.scroller.scrollTo({ top: el.scroller.clientHeight * 2, behavior: 'smooth' });
  }
  function scrollToPrev() {
    resetZoom();
    el.scroller.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function ensureSrc(slide, isActive = false) {
    if (slide.dead) return;
    slide.v.preload = isActive ? 'auto' : 'metadata';
    if (slide.url) return;
    if (slide.loading) return slide.loading;
    slide.loading = (async () => {
      try {
        const item = state.files[slide.idx];
        const file = item.file || (await item.handle.getFile());
        if (slide.dead) return;
        slide.url = URL.createObjectURL(file);
        slide.v.src = slide.url + '#t=0.001';
      } catch (err) {
        console.warn('Load failed', err);
        if (!slide.dead) showError(slide);
      } finally {
        slide.loading = null;
      }
    })();
    return slide.loading;
  }

  function release(slide) {
    slide.dead = true;
    io.unobserve(slide.el);
    if (active === slide) active = null;
    try { slide.v.pause(); } catch {}
    slide.v.removeAttribute('src');
    slide.v.load();
    if (slide.url) URL.revokeObjectURL(slide.url);
    slide.url = null;
    slide.el.remove();
  }

  function playVideo(slide) {
    const v = slide.v;
    v.muted = state.muted;
    v.volume = state.volume;
    v.playbackRate = SPEEDS[state.speedIdx];
    const p = v.play();
    if (p && p.catch) {
      p.catch((err) => {
        if (err.name === 'NotAllowedError' && !v.muted) {
          state.muted = true; v.muted = true; syncUI();
          v.play().catch(() => {});
        }
      });
    }
  }

  function startProgressLoop() {
    cancelAnimationFrame(rafId);
    const tick = () => {
      if (active && !active.dead && active.v.duration) {
        const v = active.v;
        active.bar.style.transform = `scaleX(${v.currentTime / v.duration})`;
        active.timeEl.textContent = `${fmtTime(v.currentTime)} / ${fmtTime(v.duration)}`;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function updateMediaSession(item) {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: item.name, artist: item.folder, album: 'Local Reels' });
    navigator.mediaSession.setActionHandler('play', () => active && playVideo(active));
    navigator.mediaSession.setActionHandler('pause', () => active && active.v.pause());
    navigator.mediaSession.setActionHandler('nexttrack', scrollToNext);
    navigator.mediaSession.setActionHandler('previoustrack', scrollToPrev);
  }

  async function activate(slide) {
    active = slide;
    slide.userPaused = false;
    syncZoomUI(slide);
    syncFavUI();
    const item = state.files[slide.idx];
    try { localStorage.setItem('lastPath', item.path); } catch {}
    updateMediaSession(item);
    await ensureSrc(slide, true);
    if (active !== slide || slide.dead) return;
    playVideo(slide);
  }

  function deactivate(slide) {
    resetZoom(slide);
    try { slide.v.pause(); slide.v.currentTime = 0; } catch {}
  }

  function onIntersect(entries) {
    for (const e of entries) {
      const s = e.target._slide;
      if (!s || s.dead) continue;
      if (e.intersectionRatio >= 0.6) {
        if (active !== s) activate(s);
      } else {
        if (active === s) active = null;
        deactivate(s);
      }
    }
  }

  function preloadNeighbors() {
    if (!slides.length) return;
    ensureSrc(slides[1], true);
    ensureSrc(slides[0], false);
    ensureSrc(slides[2], false);
  }

  function alignScroll() {
    const sc = el.scroller;
    sc.style.scrollSnapType = 'none';
    sc.scrollTop = sc.clientHeight;
    requestAnimationFrame(() => { sc.style.scrollSnapType = ''; });
  }

  function clearSlides() {
    cancelAnimationFrame(rafId);
    slides.forEach(release);
    slides = [];
    active = null;
    syncZoomUI(null);
  }

  function buildWindow() {
    clearSlides();
    slides = [-1, 0, 1].map((o) => makeSlide(nav.at(o)));
    slides.forEach((s) => el.scroller.appendChild(s.el));
    alignScroll();
    slides.forEach((s) => io.observe(s.el));
    preloadNeighbors();
    startProgressLoop();
  }

  function shift(dir) {
    nav.move(dir);
    let fresh, gone;
    if (dir > 0) {
      fresh = makeSlide(nav.at(1));
      el.scroller.appendChild(fresh.el);
      slides.push(fresh);
      gone = slides.shift();
    } else {
      fresh = makeSlide(nav.at(-1));
      el.scroller.insertBefore(fresh.el, el.scroller.firstChild);
      slides.unshift(fresh);
      gone = slides.pop();
    }
    release(gone);
    alignScroll();
    io.observe(fresh.el);
    preloadNeighbors();
  }

  function settle() {
    if (touching || slides.length !== 3 || el.scroller.classList.contains('zoom-locked')) return;
    const sc = el.scroller;
    const H = sc.clientHeight;
    if (!H) return;
    const i = Math.round(sc.scrollTop / H);
    if (Math.abs(sc.scrollTop - i * H) > 2) {
      if (++settleTries > 8) { settleTries = 0; sc.scrollTop = i * H; }
      clearTimeout(settleTimer);
      settleTimer = setTimeout(settle, 100);
      return;
    }
    settleTries = 0;
    if (i === 0) shift(-1);
    else if (i === 2) shift(1);
  }

  const queueSettle = (d) => { clearTimeout(settleTimer); settleTimer = setTimeout(settle, d); };
  el.scroller.addEventListener('scroll', () => queueSettle(140), { passive: true });
  el.scroller.addEventListener('scrollend', () => queueSettle(0), { passive: true });
  el.scroller.addEventListener('touchstart', () => { touching = true; }, { passive: true });
  const touchDone = () => { touching = false; queueSettle(120); };
  el.scroller.addEventListener('touchend', touchDone, { passive: true });
  el.scroller.addEventListener('touchcancel', touchDone, { passive: true });

  // PC Wheel: Ctrl+Wheel zooms at cursor; normal wheel navigates cleanly
  let lastWheel = 0;
  el.scroller.addEventListener('wheel', (e) => {
    if (!active) return;
    if (e.ctrlKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 0.85;
      zoomAt(active, active.z.scale * factor, e.clientX, e.clientY);
      return;
    }
    if (active.z.scale > 1.01) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    const now = Date.now();
    if (now - lastWheel < 320 || Math.abs(e.deltaY) < 10) return;
    lastWheel = now;
    if (e.deltaY > 0) scrollToNext();
    else scrollToPrev();
  }, { passive: false });

  // PC Keyboard Shortcuts
  window.addEventListener('keydown', (e) => {
    if (el.scroller.hidden || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (!active) return;
    switch (e.key) {
      case 'ArrowDown': case 'j': case 'J': e.preventDefault(); scrollToNext(); break;
      case 'ArrowUp': case 'k': case 'K': e.preventDefault(); scrollToPrev(); break;
      case ' ':
        e.preventDefault();
        if (active.v.paused) { active.userPaused = false; playVideo(active); doFlash(active.flash, '▶'); }
        else { active.userPaused = true; active.v.pause(); doFlash(active.flash, '⏸'); }
        break;
      case 'ArrowRight': e.preventDefault(); active.v.currentTime = Math.min(active.v.duration || 0, active.v.currentTime + 5); doFlash(active.flash, '5s ↻'); break;
      case 'ArrowLeft': e.preventDefault(); active.v.currentTime = Math.max(0, active.v.currentTime - 5); doFlash(active.flash, '↺ 5s'); break;
      case 'm': case 'M': el.mute.click(); break;
      case 'c': case 'C': el.clean.click(); break;
      case 'f': case 'F':
        if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
        else document.exitFullscreen().catch(() => {});
        break;
      case '+': case '=': {
        const r = active.stage.getBoundingClientRect();
        zoomAt(active, active.z.scale * 1.25, r.left + r.width / 2, r.top + r.height / 2);
        break;
      }
      case '-': case '_': {
        const r = active.stage.getBoundingClientRect();
        zoomAt(active, active.z.scale * 0.8, r.left + r.width / 2, r.top + r.height / 2);
        break;
      }
      case '[': { // Instant Max Slow-Down toggle (0.0625x <-> 1x)
        const minIdx = SPEEDS.indexOf(0.0625);
        state.speedIdx = state.speedIdx === minIdx ? 0 : minIdx;
        localStorage.setItem('speedIdx', state.speedIdx);
        slides.forEach((s) => { s.v.playbackRate = SPEEDS[state.speedIdx]; });
        syncUI();
        doFlash(active.flash, `${SPEEDS[state.speedIdx]}x`);
        break;
      }
      case ']': // Cycle speed
        el.speed.click();
        doFlash(active.flash, `${SPEEDS[state.speedIdx]}x`);
        break;
      case 'r': case 'R': el.rotate.click(); break;
      case '0': case 'Escape': resetZoom(); break;
    }
  });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (slides.length) { alignScroll(); if (active) applyZoom(active); } }, 150);
  });

  document.addEventListener('visibilitychange', () => {
    if (!active) return;
    if (document.hidden) active.v.pause();
    else if (!active.userPaused) playVideo(active);
  });

  /* --------------------------- Drawer & Filters ---------------------- */
  function populateFolders() {
    const folders = [...new Set(state.allFiles.map((f) => f.folder))].sort(natural);
    el.folderFilter.innerHTML = '<option value="">All folders</option>' +
      folders.map((f) => `<option value="${f.replace(/"/g, '&quot;')}">${f}</option>`).join('');
  }

  function applyFilters(initial = false) {
    const q = state.filterQuery.trim().toLowerCase();
    const filtered = state.allFiles.filter((f) => {
      if (state.favOnly && !state.favorites.has(f.path)) return false;
      if (state.filterFolder && f.folder !== state.filterFolder) return false;
      if (q && !f.name.toLowerCase().includes(q)) return false;
      return true;
    });
    el.filterInfo.textContent = `${filtered.length} of ${state.allFiles.length} videos`;
    el.favCount.textContent = state.favorites.size;
    if (!filtered.length) {
      el.fileList.innerHTML = '<li style="opacity:.6">No matching videos</li>';
      if (initial) { showStart(); setStatus('No matching videos.'); }
      return;
    }
    state.files = filtered;
    renderFileList();
    startFeed();
  }

  function renderFileList() {
    const curPath = active ? state.files[active.idx]?.path : '';
    el.fileList.innerHTML = '';
    const frag = document.createDocumentFragment();
    state.files.slice(0, 300).forEach((f, i) => {
      const li = document.createElement('li');
      li.textContent = f.name;
      if (f.path === curPath) li.className = 'current';
      li.addEventListener('click', () => {
        nav.buildOrder(i);
        buildWindow();
        el.drawer.hidden = true;
      });
      frag.appendChild(li);
    });
    el.fileList.appendChild(frag);
  }

  /* --------------------------- Feed lifecycle ------------------------ */
  function startFeed() {
    el.start.hidden = true;
    el.scroller.hidden = false;
    el.topbar.hidden = false;
    el.pcNav.hidden = false;
    el.radialMenu.hidden = false;

    const last = localStorage.getItem('lastPath');
    let startIdx = Math.max(0, state.files.findIndex((f) => f.path === last));
    if (state.mode === 'random') startIdx = Math.floor(Math.random() * state.files.length);
    nav.buildOrder(startIdx);
    buildWindow();
  }

  function teardownFeed() {
    clearSlides();
    el.scroller.hidden = true;
    el.topbar.hidden = true;
    el.pcNav.hidden = true;
    el.drawer.hidden = true;
    el.radialMenu.hidden = true;
    el.radialBackdrop.hidden = true;
    el.radialMenu.classList.remove('open');
  }

  function syncFavUI() {
    const isFav = active && state.favorites.has(state.files[active.idx]?.path);
    el.fav.textContent = isFav ? '❤️' : '🤍';
    el.favCount.textContent = state.favorites.size;
  }

  function syncUI() {
    el.sort.textContent = state.mode === 'seq' ? 'Seq' : 'Shuffle';
    el.auto.textContent = state.autoAdvance ? 'Auto' : 'Loop';
    el.speed.textContent = `${SPEEDS[state.speedIdx]}x`;
    el.fit.textContent = state.fitCover ? 'Fill' : 'Fit';
    document.body.classList.toggle('fit-cover', state.fitCover);
    el.mute.textContent = state.muted || state.volume === 0 ? '🔇' : '🔊';
    syncFavUI();
  }

  function bindUI() {
    el.pick.addEventListener('click', pickFolder);
    el.refresh?.addEventListener('click', async () => {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      location.reload();
    });
    el.folder.addEventListener('click', pickFolder);
    el.verify.addEventListener('click', verifyPermission);
    el.prevBtn.addEventListener('click', scrollToPrev);
    el.nextBtn.addEventListener('click', scrollToNext);
    el.zoomBadge.addEventListener('click', () => resetZoom());
    el.zoomInBtn.addEventListener('click', () => {
      if (!active) return;
      const r = active.stage.getBoundingClientRect();
      zoomAt(active, active.z.scale * 1.35, r.left + r.width / 2, r.top + r.height / 2);
    });
    el.zoomOutBtn.addEventListener('click', () => {
      if (!active) return;
      const r = active.stage.getBoundingClientRect();
      zoomAt(active, active.z.scale * 0.75, r.left + r.width / 2, r.top + r.height / 2);
    });

    el.sort.addEventListener('click', () => {
      state.mode = state.mode === 'seq' ? 'random' : 'seq';
      localStorage.setItem('mode', state.mode);
      syncUI();
      if (active) { nav.buildOrder(active.idx); buildWindow(); }
    });
    el.auto.addEventListener('click', () => {
      state.autoAdvance = !state.autoAdvance;
      localStorage.setItem('autoAdvance', state.autoAdvance ? '1' : '0');
      slides.forEach((s) => { s.v.loop = !state.autoAdvance; });
      syncUI();
    });
    el.speed.addEventListener('click', () => {
      state.speedIdx = (state.speedIdx + 1) % SPEEDS.length;
      localStorage.setItem('speedIdx', state.speedIdx);
      slides.forEach((s) => { s.v.playbackRate = SPEEDS[state.speedIdx]; });
      syncUI();
    });
    el.fit.addEventListener('click', () => {
      state.fitCover = !state.fitCover;
      localStorage.setItem('fitCover', state.fitCover ? '1' : '0');
      syncUI();
    });
    el.mute.addEventListener('click', () => {
      state.muted = !state.muted;
      localStorage.setItem('muted', state.muted ? '1' : '0');
      slides.forEach((s) => { s.v.muted = state.muted; });
      syncUI();
      if (active && !active.userPaused && active.v.paused) playVideo(active);
    });
    el.fav.addEventListener('click', () => {
      if (!active) return;
      const p = state.files[active.idx].path;
      if (state.favorites.has(p)) state.favorites.delete(p);
      else state.favorites.add(p);
      localStorage.setItem('favorites', JSON.stringify([...state.favorites]));
      syncFavUI();
    });
    el.clean.addEventListener('click', () => document.body.classList.toggle('clean-mode'));
    const closeRadial = () => {
      el.radialMenu.classList.remove('open');
      el.radialBackdrop.hidden = true;
    };
    el.radialToggle.addEventListener('click', () => {
      const opening = !el.radialMenu.classList.contains('open');
      el.radialMenu.classList.toggle('open', opening);
      el.radialBackdrop.hidden = !opening;
    });
    el.radialBackdrop.addEventListener('click', closeRadial);
    el.radialClose.addEventListener('click', closeRadial);

    el.rotate.addEventListener('click', () => {
      const rotated = document.body.classList.toggle('rotate-video');
      el.rotate.style.color = rotated ? '#3b82f6' : '#111';
      resetZoom();
      closeRadial();
    });

    el.drawerBtn.addEventListener('click', () => { renderFileList(); el.drawer.hidden = !el.drawer.hidden; });
    el.drawerClose.addEventListener('click', () => { el.drawer.hidden = true; });
    el.searchInput.addEventListener('input', () => { state.filterQuery = el.searchInput.value; applyFilters(); });
    el.folderFilter.addEventListener('change', () => { state.filterFolder = el.folderFilter.value; applyFilters(); });
    el.favOnlyCheck.addEventListener('change', () => { state.favOnly = el.favOnlyCheck.checked; applyFilters(); });
  }

  /* ------------------------------ Boot ------------------------------- */
  async function init() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW registration failed', e));
      });
    }
    bindUI();
    syncUI();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    try { await idb.open(); state.rootHandle = (await idb.get('root')) || null; } catch { state.rootHandle = null; }

    if (state.rootHandle) {
      try {
        if (await hasPermission(state.rootHandle, false)) { await loadFromHandle(state.rootHandle); return; }
        setStatus(`Folder "${state.rootHandle.name}" is saved. Tap below to re-verify access.`);
        el.verify.hidden = false;
        return;
      } catch {
        state.rootHandle = null;
      }
    }
    if (!window.showDirectoryPicker) {
      setStatus('This browser has no directory picker. A basic folder chooser will be used, and it must be repeated each launch.');
    }
  }

  init();
})();