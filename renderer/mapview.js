'use strict';
/**
 * Map view: Leaflet on a flat pixel grid for one map of one game.
 *
 * The CRS is a CRS.Simple variant whose scale is 2^(zoom − nativeMaxZoom), so Leaflet's zoom
 * levels line up with the tile pyramid and 1 unit = 1 pixel at the native max zoom.
 * Markers live in a cluster group (switchable to a plain group). Progress ("collected"), notes,
 * the user's own markers, filters and the last view are stored per map with LocalForage and
 * mirrored to a JSON backup on disk.
 *
 * Controls: click a marker for details, right-click (or the popup button) to toggle collected,
 * right-click an empty spot to add your own marker.
 */
window.MapView = (() => {
  const $ = (id) => document.getElementById(id);
  const el = {
    back: $('back-library'), gameTitle: $('game-title'), mapSelect: $('map-select'), mapTitle: $('map-title'),
    progressText: $('progress-text'), progressPct: $('progress-pct'), progressFill: $('progress-fill'), progressNote: $('progress-note'),
    regionFilter: $('region-filter'), nextBtn: $('next-uncollected'),
    titles: $('show-titles'), leftBtn: $('whats-left'), leftPanel: $('whats-left-panel'),
    search: $('search'), hideCollected: $('hide-collected'), showAll: $('show-all'), hideAll: $('hide-all'),
    cluster: $('cluster-markers'), regions: $('region-outlines'), regionsLabel: $('region-outlines-label'),
    visibleCount: $('visible-count'), categories: $('categories'), results: $('search-results'),
    exportBtn: $('export-progress'), importBtn: $('import-progress'), resetBtn: $('reset-progress'),
    tileStatus: $('tile-status'), toast: $('toast'), map: $('map'),
  };
  const CUSTOM = 'custom';
  const CUSTOM_COLOR = '#ffb347';
  let onBack = () => {};
  let onSwitch = () => {};
  let view = null; // the active map
  let toastTimer = null;

  // ---------- helpers ----------
  function toast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2400);
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function debounce(fn, ms) {
    let timer = null;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
  }
  function imageSize(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => resolve({ w: 0, h: 0 });
      img.src = src;
    });
  }
  const fmtDate = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(); };
  const ipcMessage = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const catId = (raw) => (raw === CUSTOM ? CUSTOM : Number(raw));
  const isCustomId = (id) => typeof id === 'string' && id.startsWith('c-');
  const newCustomId = () => `c-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  // Tiny markdown renderer for location notes: links, bold, italic, line breaks.
  // Links to other locations on the same map become in-app "jump to marker" links.
  function md(text) {
    let html = esc(text);
    html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
      const loc = url.match(/locationIds=(\d+)/);
      if (loc) return `<a href="#" data-goto="${loc[1]}">${label}</a>`;
      return `<a href="${url}" data-ext="1">${label}</a>`;
    });
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    return html.replace(/\n/g, '<br>');
  }

  // ---------- static wiring (once) ----------
  function init(opts) {
    onBack = opts.onBack || onBack;
    onSwitch = opts.onSwitch || onSwitch;
    el.back.addEventListener('click', () => onBack());
    el.mapSelect.addEventListener('change', () => { if (view) onSwitch(view.source, view.gameSlug, el.mapSelect.value); });
    el.categories.addEventListener('change', (e) => view && view.onCategoryChange(e));
    el.categories.addEventListener('click', (e) => { const b = e.target.closest('[data-track]'); if (b && view) { e.preventDefault(); view.toggleTracked(Number(b.dataset.track)); } });
    el.showAll.addEventListener('click', () => view && view.showAll());
    el.hideAll.addEventListener('click', () => view && view.hideAll());
    el.hideCollected.addEventListener('change', () => view && view.setHideCollected(el.hideCollected.checked));
    el.cluster.addEventListener('change', () => view && view.setClustering(el.cluster.checked));
    el.regions.addEventListener('change', () => view && view.setRegions(el.regions.checked));
    el.regionFilter.addEventListener('change', () => view && view.setRegionFilter(el.regionFilter.value));
    el.titles.addEventListener('change', () => view && view.setTitles(el.titles.checked));
    el.leftBtn.addEventListener('click', () => view && view.toggleWhatsLeft());
    el.leftPanel.addEventListener('click', (e) => {
      if (!view) return;
      const item = e.target.closest('[data-id]');
      const collect = e.target.closest('[data-collect-region]');
      const action = e.target.closest('[data-left]');
      if (item) view.focus(item.dataset.id);
      else if (collect) view.collectRegion(collect.dataset.collectRegion);
      else if (action && action.dataset.left === 'copy') view.copyLeft();
      else if (action && action.dataset.left === 'save') view.saveLeft();
      else if (action && action.dataset.left === 'close') view.toggleWhatsLeft(false);
    });
    el.nextBtn.addEventListener('click', () => view && view.nextUncollected());
    el.progressNote.addEventListener('click', (e) => { if (e.target.closest('[data-track-all]') && view) view.trackAll(); });
    document.addEventListener('keydown', (e) => {
      if (!view || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target && e.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
      if (e.key === 'Escape') {
        if (!typing) { view.closePopup(); return; }
        const popup = e.target.closest('.maplibregl-popup');
        const title = popup && popup.querySelector('.pp-title');
        e.target.blur();
        if (title) title.focus({ preventScroll: true }); // leaving a popup's field lands on its title; Escape again closes it
        return;
      }
      if (typing) return;
      if (e.key === 'n' || e.key === 'N') { e.preventDefault(); view.nextUncollected(); }
      else if (e.key === '/') { e.preventDefault(); el.search.focus(); el.search.select(); }
      else if (e.key === 'c' || e.key === 'C') { e.preventDefault(); view.collectOpen(); }
    });
    el.search.addEventListener('input', debounce(() => view && view.setSearch(el.search.value), 120));
    el.search.addEventListener('keydown', (e) => {
      if (!view) return;
      if (e.key === 'Enter') { e.preventDefault(); view.focusFirstResult(); }
      if (e.key === 'Escape') { el.search.value = ''; view.setSearch(''); }
      if (e.key === 'ArrowDown') { const first = el.results.querySelector('button[data-id]'); if (first) { e.preventDefault(); first.focus(); } }
    });
    // The result and what's-left rows are buttons (Enter opens the location); arrow keys walk them.
    const walkList = (panel) => panel.addEventListener('keydown', (e) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      const rows = [...panel.querySelectorAll('button[data-id]')];
      const i = rows.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : e.key === 'ArrowDown' ? Math.min(i + 1, rows.length - 1) : i - 1;
      if (next < 0) { if (panel === el.results) { el.search.focus(); el.search.select(); } return; } // up from the first result: back to the search box
      rows[next].focus();
    });
    walkList(el.results);
    walkList(el.leftPanel);
    document.getElementById('skip-to-map').addEventListener('click', () => el.map.focus({ preventScroll: true }));
    el.results.addEventListener('click', (e) => {
      const item = e.target.closest('[data-id]');
      if (item && view) view.focus(item.dataset.id);
    });
    el.exportBtn.addEventListener('click', () => view && view.exportProgress());
    el.importBtn.addEventListener('click', () => view && view.importProgress());
    el.resetBtn.addEventListener('click', () => view && view.resetProgress());
    // Leaflet stops click propagation at the popup wrapper, so listen in the capture phase.
    el.map.addEventListener('click', (e) => view && view.onMapClick(e), true);
    el.map.addEventListener('input', (e) => view && view.onMapInput(e), true);
    el.map.addEventListener('error', (e) => {
      if (e.target && e.target.tagName === 'IMG') {
        const wrap = e.target.closest('.pp-media');
        if (wrap) wrap.remove();
      }
    }, true);
    el.map.addEventListener('load', (e) => view && view.onImageLoad(e), true);
  }

  async function open(source, gameSlug, mapSlug) {
    close();
    el.gameTitle.textContent = 'Loading…';
    el.mapTitle.textContent = '';
    const payload = await window.api.loadMap(source, gameSlug, mapSlug);
    view = await createView(payload, source, gameSlug, mapSlug);
  }

  function close() {
    if (view) { view.destroy(); view = null; }
    el.categories.innerHTML = '';
    el.results.innerHTML = '';
    el.results.classList.add('hidden');
    el.categories.classList.remove('hidden');
  }

  // ---------- the game's own sidebar ----------
  const SKIN_VARS = ['background', 'text', 'accent', 'heading', 'button', 'field', 'border', 'radius'];
  // Some themes pair a dark button with dark text. Measure, and fall back to a tint of the text colour.
  function readable(side, theme) {
    const probe = document.createElement('span');
    side.appendChild(probe);
    const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (value) => {
      probe.style.color = '';
      probe.style.color = value;
      if (!probe.style.color) return null;
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = getComputedStyle(probe).color;
      paint.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const lum = (c) => [0.2126, 0.7152, 0.0722].reduce((sum, k, i) => sum + k * (c[i] / 255 <= 0.04045 ? c[i] / 255 / 12.92 : ((c[i] / 255 + 0.055) / 1.055) ** 2.4), 0);
    const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const over = (top, under) => top.map((v, i) => (i < 3 ? v * top[3] + under[i] * (1 - top[3]) : 1));
    const bgText = String(theme.vars.background || '#333');
    const firstColour = /gradient/.test(bgText) ? (bgText.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/i) || ['#333'])[0] : bgText;
    const bg = rgba(firstColour) || [51, 51, 51, 1];
    let text = rgba(theme.vars.text || '#ddd') || [221, 221, 221, 1];
    if (contrast(over(text, bg), bg) < 3) text = lum(bg) > 0.3 ? [34, 30, 26, 1] : [236, 230, 220, 1];
    const ink = `rgb(${text.slice(0, 3).join(',')})`;
    side.style.setProperty('--skin-text', ink);
    for (const name of ['button', 'field']) {
      const c = theme.vars[name] ? rgba(theme.vars[name]) : null;
      if (!c || contrast(text, over(c, bg)) < 3.5) side.style.setProperty(`--skin-${name}`, `color-mix(in srgb, ${ink} 10%, transparent)`);
    }
    side.classList.toggle('skin-light', lum(bg) > 0.35);
    probe.remove();
  }

  async function applySkin(theme, baseUrl, gameSlug) {
    const side = document.getElementById('sidebar');
    const toggle = document.getElementById('skin-toggle');
    const logo = document.getElementById('skin-logo');
    const set = (on) => {
      side.classList.toggle('skin-game', on);
      toggle.textContent = on ? 'Sidebar: game' : 'Sidebar: classic';
      toggle.setAttribute('aria-pressed', String(on));
    };
    toggle.classList.toggle('hidden', !theme);
    logo.classList.add('hidden');
    if (!theme) { set(false); return; }
    for (const name of SKIN_VARS) {
      if (theme.vars[name]) side.style.setProperty(`--skin-${name}`, theme.vars[name]); else side.style.removeProperty(`--skin-${name}`);
    }
    side.style.setProperty('--skin-image', theme.image ? `url("${baseUrl}/${theme.image}")` : 'none');
    side.style.removeProperty('--skin-font');
    if (theme.font) {
      try {
        const face = new FontFace(`skin-${gameSlug}`, `url("${baseUrl}/${theme.font}")`);
        document.fonts.add(await face.load());
        side.style.setProperty('--skin-font', `"skin-${gameSlug}"`);
      } catch { /* the normal font will do */ }
    }
    if (theme.logo) { logo.src = `${baseUrl}/${theme.logo}`; logo.classList.remove('hidden'); }
    side.classList.add('skin-game');
    readable(side, theme);
    set(localStorage.getItem(`skin:${gameSlug}`) !== 'classic');
    toggle.onclick = () => {
      const on = !side.classList.contains('skin-game');
      localStorage.setItem(`skin:${gameSlug}`, on ? 'game' : 'classic');
      set(on);
    };
  }

  // ---------- one map ----------
  async function createView(payload, source, gameSlug, mapSlug) {
    const { data, frames, game, tileSets, theme, mediaFiles, baseUrl } = payload;
    const T = data.map.tiles;
    const NATIVE_ZOOM = T.nativeMaxZoom;
    const mapBase = `${baseUrl}/maps/${mapSlug}`;
    const localMedia = new Set(mediaFiles);

    // header
    el.gameTitle.textContent = game.title;
    el.mapTitle.textContent = `${data.map.title} · ${data.markers.length} locations`;
    document.title = `${game.title} — ${data.map.title}`;
    const readyMaps = game.maps.filter((m) => m.ready && m.markerCount !== 0);
    el.mapSelect.innerHTML = readyMaps.map((m) => `<option value="${esc(m.slug)}"${m.slug === mapSlug ? ' selected' : ''}>${esc(m.title)}</option>`).join('');
    el.mapSelect.classList.toggle('hidden', readyMaps.length < 2);

    // ---------- persistence ----------
    // One small IndexedDB per map (the site's map ids are globally unique), mirrored to a JSON
    // backup on disk after every change; restored from the backup if the database is empty.
    const store = localforage.createInstance({ name: `game-map-tracker-map-${data.map.id}` });
    const get = async (key, fallback) => { const v = await store.getItem(key); return v === null || v === undefined ? fallback : v; };
    const state = {
      collected: await get('collected', {}),
      notes: await get('notes', {}),
      custom: await get('custom', []),
      // nothing chosen yet: start like the site does, with its secondary categories switched off
      hidden: new Set(await get('hiddenCategories', null) || data.categories.filter((c) => c.hidden).map((c) => c.id)),
      hideCollected: !!(await get('hideCollected', false)),
      cluster: !!(await get('clusterGl', false)),
      regions: !!(await get('regions', true)),
      tracked: await get('trackedCategories', null), // null = every category counts toward progress
      region: await get('regionFilter', null),
      titles: !!(await get('titles', true)),
      view: await get('view', null),
      search: '',
    };
    let backupPending = false;
    const writeBackupNow = () => {
      backupPending = false;
      const payload = { app: 'game-map-tracker', game: gameSlug, map: mapSlug, mapId: data.map.id, savedAt: new Date().toISOString(), collected: state.collected, notes: state.notes, custom: state.custom };
      window.api.writeBackup(gameSlug, mapSlug, JSON.stringify(payload)).catch(() => {});
    };
    const backupSoon = debounce(() => { if (backupPending) writeBackupNow(); }, 1500);
    const scheduleBackup = () => { backupPending = true; backupSoon(); };
    const flushBackup = () => { if (backupPending) writeBackupNow(); };
    window.addEventListener('beforeunload', flushBackup);
    const persist = {
      collected: () => { store.setItem('collected', state.collected); scheduleBackup(); },
      notes: () => { store.setItem('notes', state.notes); scheduleBackup(); },
      custom: () => { store.setItem('custom', state.custom); scheduleBackup(); },
      hidden: () => store.setItem('hiddenCategories', [...state.hidden]),
      hideCollected: () => store.setItem('hideCollected', state.hideCollected),
      cluster: () => store.setItem('clusterGl', state.cluster),
      regions: () => store.setItem('regions', state.regions),
      tracked: () => store.setItem('trackedCategories', state.tracked),
      region: () => store.setItem('regionFilter', state.region),
      titles: () => store.setItem('titles', state.titles),
      view: () => store.setItem('view', state.view),
    };
    const isTracked = (categoryId) => categoryId !== CUSTOM && (!state.tracked || state.tracked.includes(categoryId));
    let restoredFromBackup = false;
    if (!Object.keys(state.collected).length && !Object.keys(state.notes).length && !state.custom.length) {
      try {
        const raw = await window.api.readBackup(gameSlug, mapSlug);
        const b = raw ? JSON.parse(raw) : null;
        if (b && b.mapId === data.map.id) {
          state.collected = (b.collected && typeof b.collected === 'object') ? b.collected : {};
          state.notes = (b.notes && typeof b.notes === 'object') ? b.notes : {};
          state.custom = Array.isArray(b.custom) ? b.custom : [];
          if (Object.keys(state.collected).length || Object.keys(state.notes).length || state.custom.length) {
            store.setItem('collected', state.collected); store.setItem('notes', state.notes); store.setItem('custom', state.custom);
            restoredFromBackup = true;
          }
        }
      } catch { /* no usable backup */ }
    }
    const isCollected = (id) => Object.prototype.hasOwnProperty.call(state.collected, id);
    el.search.value = '';
    el.hideCollected.checked = state.hideCollected;
    el.cluster.checked = state.cluster;
    el.regions.checked = state.regions;
    el.titles.checked = state.titles;
    // region filter: only regions that actually have markers
    const regionCounts = new Map();
    for (const m of data.markers) if (m.regionId != null) regionCounts.set(m.regionId, (regionCounts.get(m.regionId) || 0) + 1);
    const regionOptions = data.regions.filter((r) => regionCounts.get(r.id)).sort((a, b) => a.title.localeCompare(b.title));
    if (state.region != null && !regionCounts.get(state.region)) state.region = null;
    el.regionFilter.innerHTML = '<option value="">All regions</option>' + regionOptions.map((r) => `<option value="${r.id}"${state.region === r.id ? ' selected' : ''}>${esc(r.title)} (${regionCounts.get(r.id)})</option>`).join('');
    el.regionFilter.classList.toggle('hidden', regionOptions.length < 1);

    const customCategory = { id: CUSTOM, groupId: CUSTOM, title: 'My markers', icon: null, info: 'Your own markers — right-click the map to add one', count: 0 };
    const categoriesById = new Map(data.categories.map((c) => [c.id, c]));
    categoriesById.set(CUSTOM, customCategory);
    const groupsById = new Map(data.groups.map((g) => [g.id, g]));
    const regionsById = new Map(data.regions.map((r) => [r.id, r]));

    // ---------- MapLibre map (GPU) ----------
    // The app keeps flat pixel coordinates at the native zoom; MapLibre wants longitude/latitude. Tiles are
    // ordinary Web Mercator tiles, so shifting by the map's first tile gives their real position back.
    // Some maps (RDR2) fill a whole Mercator world, leaving no room to pan past their edges: the map is
    // placed in the middle of a world four times as wide, so its tiles sit two zoom levels deeper.
    const K = 2;
    const SHIFT = 1.5;
    const WORLD = 256 * 2 ** NATIVE_ZOOM;
    const ORIGIN = { x: T.origin.x * 2 ** (NATIVE_ZOOM - T.minZoom) * 256, y: T.origin.y * 2 ** (NATIVE_ZOOM - T.minZoom) * 256 };
    const toLngLat = (x, y) => new maplibregl.MercatorCoordinate((ORIGIN.x + x + SHIFT * WORLD) / (WORLD * 4), (ORIGIN.y + y + SHIFT * WORLD) / (WORLD * 4)).toLngLat();
    const toXY = (ll) => { const c = maplibregl.MercatorCoordinate.fromLngLat(ll); return { x: c.x * WORLD * 4 - SHIFT * WORLD - ORIGIN.x, y: c.y * WORLD * 4 - SHIFT * WORLD - ORIGIN.y }; };
    const boundsOf = (pad) => {
      const w = data.map.width; const h = data.map.height; const p = Math.max(w, h) * pad;
      const sw = toLngLat(-p, h + p); const ne = toLngLat(w + p, -p);
      return [sw.lng, sw.lat, ne.lng, ne.lat];
    };
    let alive = true; // false once the view is destroyed: late timers and callbacks then do nothing

    // one entry per look of the map (atlas, satellite, day, night…)
    const looks = tileSets.map((set) => {
      const local = !!set.status.available;
      const have = new Set();
      for (const [z, list] of Object.entries(set.status.nonBlank || {})) for (const [y, x] of list) have.add(`${z}/${y}/${x}`);
      return { ...set, local, have, blank: null };
    });
    let look = Math.max(0, looks.findIndex((l) => l.name === localStorage.getItem(`look:${data.map.id}`)));
    const load = async (url, signal) => { const r = await fetch(url, { signal }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); };
    maplibregl.removeProtocol('gmt');
    maplibregl.addProtocol('gmt', async (params, abort) => {
      const [i, gz, gx, gy] = params.url.slice('gmt://'.length).split('/');
      const z = Number(gz) - K;
      const x = Number(gx) - SHIFT * 2 ** z;
      const y = Number(gy) - SHIFT * 2 ** z;
      const l = looks[Number(i)];
      if (!l.local) return { data: await load(`${l.remoteBaseUrl}/${l.pattern.replace('{z}', z).replace('{y}', y).replace('{x}', x)}`, abort.signal) };
      const base = `${mapBase}/${l.dir}`;
      if (l.have.has(`${z}/${y}/${x}`)) return { data: await load(`${base}/${z}/${y}/${x}.${l.status.extension}`, abort.signal) };
      if (!l.blank) l.blank = load(`${base}/blank.${l.status.extension}`);
      return { data: (await l.blank).slice(0) };
    });
    const sources = {};
    const layers = [{ id: 'bg', type: 'background', paint: { 'background-color': '#14110e' } }];
    looks.forEach((l, i) => {
      sources[`tiles${i}`] = { type: 'raster', tiles: [`gmt://${i}/{z}/{x}/{y}`], tileSize: 256, bounds: boundsOf(0), minzoom: l.minZoom + K, maxzoom: (l.local ? Math.min(l.status.maxZoom, l.nativeMaxZoom) : l.nativeMaxZoom) + K };
      layers.push({ id: `tiles${i}`, type: 'raster', source: `tiles${i}`, layout: { visibility: i === look ? 'visible' : 'none' }, paint: { 'raster-fade-duration': 0 } });
    });

    // The colour along the outer edge of the whole map (usually the sea), from its least detailed tiles.
    async function edgeColour(l) {
      const { cols, rows } = l;
      if (!cols || !rows || cols * rows > 64) return null;
      const seen = new Map();
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          if (row && col && row < rows - 1 && col < cols - 1) continue;
          const x = l.origin.x + col; const y = l.origin.y + row;
          try {
            if (l.local && !l.have.has(`${l.minZoom}/${y}/${x}`)) continue;
            const url = l.local ? `${mapBase}/${l.dir}/${l.minZoom}/${y}/${x}.${l.status.extension}`
              : `${l.remoteBaseUrl}/${l.pattern.replace('{z}', l.minZoom).replace('{y}', y).replace('{x}', x)}`;
            const bitmap = await createImageBitmap(new Blob([await load(url)]), { resizeWidth: 64, resizeHeight: 64 });
            const c = new OffscreenCanvas(64, 64).getContext('2d', { willReadFrequently: true });
            c.drawImage(bitmap, 0, 0);
            const px = c.getImageData(0, 0, 64, 64).data;
            for (let i = 0; i < 64; i++) {
              const sides = [];
              if (row === 0) sides.push(i);
              if (row === rows - 1) sides.push(63 * 64 + i);
              if (col === 0) sides.push(i * 64);
              if (col === cols - 1) sides.push(i * 64 + 63);
              for (const at of sides) {
                const p = at * 4;
                if (px[p + 3] < 200) continue;
                const key = `${px[p] >> 3},${px[p + 1] >> 3},${px[p + 2] >> 3}`;
                const v = seen.get(key) || [0, 0, 0, 0];
                v[0] += 1; v[1] += px[p]; v[2] += px[p + 1]; v[3] += px[p + 2];
                seen.set(key, v);
              }
            }
          } catch { /* a missing tile says nothing about the colour */ }
        }
      }
      const best = [...seen.values()].sort((a, b) => b[0] - a[0])[0];
      return best ? `rgb(${best.slice(1).map((v) => Math.round((v / best[0]) * 0.86)).join(',')})` : null;
    }
    // A tile set that names its own colour (GTA 6's sea) already surrounds the map seamlessly.
    const surround = async (l) => {
      if (!l.colour) l.colour = l.background || await edgeColour(l) || '#14110e';
      return l.colour;
    };
    const gl = new maplibregl.Map({
      container: el.map,
      style: { version: 8, sources, layers },
      center: toLngLat(data.map.start.x, data.map.start.y),
      zoom: data.map.start.zoom - 1 + K, // MapLibre counts 512 px tiles, and the world is 2^K wider
      minZoom: Math.max(0, T.minZoom - 1.5 + K),
      maxZoom: Math.min(22, T.maxZoom - 1 + K),
      maxBounds: boundsOf(0.75),
      renderWorldCopies: false,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      fadeDuration: 0,
      maxTileCacheSize: 1500,
    });
    gl.touchZoomRotate.disableRotation();
    // Wheel zoom that glides: each notch moves the target and every frame closes part of the gap.
    gl.scrollZoom.disable();
    let zoomTarget = null;
    let zoomAround = null;
    let zoomFrame = null;
    let zoomLast = 0;
    const zoomStep = (now) => {
      if (!alive || zoomTarget === null) { zoomFrame = null; return; }
      const gap = zoomTarget - gl.getZoom();
      const done = Math.abs(gap) < 0.004;
      const part = 1 - Math.exp(-Math.min(64, now - zoomLast) / 70);
      zoomLast = now;
      gl.easeTo({ zoom: done ? zoomTarget : gl.getZoom() + gap * part, around: zoomAround, duration: 0 }, { gliding: !done });
      if (done) { zoomTarget = null; zoomFrame = null; } else zoomFrame = requestAnimationFrame(zoomStep);
    };
    const onWheel = (e) => {
      if (e.target.closest('.maplibregl-popup')) return; // the popup scrolls by itself
      e.preventDefault();
      const px = e.deltaY * (e.deltaMode === 1 ? 40 : 1);
      const box = gl.getCanvas().getBoundingClientRect();
      zoomAround = gl.unproject([e.clientX - box.left, e.clientY - box.top]);
      const from = zoomTarget === null ? gl.getZoom() : zoomTarget;
      zoomTarget = Math.max(gl.getMinZoom(), Math.min(gl.getMaxZoom(), from - Math.max(-240, Math.min(240, px)) / 240));
      if (!zoomFrame) { zoomLast = performance.now() - 16; zoomFrame = requestAnimationFrame(zoomStep); }
    };
    el.map.addEventListener('wheel', onWheel, { passive: false });
    gl.on('mousedown', () => { zoomTarget = null; });
    gl.keyboard.disableRotation();
    const goHome = () => gl.jumpTo({ center: toLngLat(data.map.start.x, data.map.start.y), zoom: data.map.start.zoom - 1 + K });
    if (state.view && Number.isFinite(state.view.zoom)) gl.jumpTo({ center: toLngLat(state.view.x, state.view.y), zoom: state.view.zoom - 1 + K });
    const viewNow = () => ({ ...toXY(gl.getCenter()), zoom: gl.getZoom() + 1 - K });
    gl.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    const homeBar = document.createElement('div');
    homeBar.className = 'maplibregl-ctrl maplibregl-ctrl-group';
    homeBar.innerHTML = '<button type="button" class="mg-home" title="Reset view" aria-label="Reset view"><span class="ico ico-home" aria-hidden="true"></span></button>';
    homeBar.firstChild.addEventListener('click', goHome);
    gl.addControl({ onAdd: () => homeBar, onRemove: () => homeBar.remove() }, 'top-right');
    const tileText = () => {
      const l = looks[look];
      return l.local ? `Map tiles: offline copy (zoom ${l.status.minZoom}–${l.status.maxZoom})` : 'Map tiles: streaming from the map site (needs internet) — "Download missing files" saves them';
    };
    let gpuText = '';
    const showStatus = () => { el.tileStatus.textContent = tileText() + gpuText; };
    showStatus();
    if (looks.length > 1) {
      const bar = document.createElement('div');
      bar.className = 'maplibregl-ctrl maplibregl-ctrl-group mg-looks';
      for (const [i, l] of looks.entries()) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = l.name;
        b.setAttribute('aria-pressed', String(i === look));
        b.addEventListener('click', () => {
          look = i;
          localStorage.setItem(`look:${data.map.id}`, l.name);
          looks.forEach((_, k) => gl.setLayoutProperty(`tiles${k}`, 'visibility', k === i ? 'visible' : 'none'));
          surround(l).then((colour) => { if (alive && look === i) gl.setPaintProperty('bg', 'background-color', colour); });
          [...bar.children].forEach((c, k) => c.setAttribute('aria-pressed', String(k === i)));
          showStatus();
        });
        bar.appendChild(b);
      }
      gl.addControl({ onAdd: () => bar, onRemove: () => bar.remove() }, 'bottom-right');
    }
    await new Promise((resolve) => gl.once('style.load', resolve)); // not 'load': markers must not wait for tiles
    const startLook = look;
    surround(looks[startLook]).then((colour) => { if (alive && look === startLook) gl.setPaintProperty('bg', 'background-color', colour); });
    const ctx = gl.getCanvas().getContext('webgl2');
    const info = ctx && ctx.getExtension('WEBGL_debug_renderer_info');
    const gpu = info ? String(ctx.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    if (gpu) gpuText = ` · GPU: ${/swiftshader|llvmpipe|software/i.test(gpu) ? 'NOT USED (software)' : gpu.replace(/^ANGLE \(|\)$/g, '').split(',').slice(0, 2).join(' ')}`;
    showStatus();

    // ---------- region outlines and names ----------
    const rings = [];
    const regionLabels = [];
    for (const r of data.regions) {
      if (!r.polygons || !r.polygons.length) continue;
      for (const ring of r.polygons) rings.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring.map(([x, y]) => { const p = toLngLat(x, y); return [p.lng, p.lat]; })] } });
      if (r.center) {
        const node = document.createElement('div');
        node.className = 'region-label';
        node.textContent = r.title;
        regionLabels.push(new maplibregl.Marker({ element: node }).setLngLat(toLngLat(r.center.x, r.center.y)));
      }
    }
    gl.addSource('regions', { type: 'geojson', data: { type: 'FeatureCollection', features: rings } });
    gl.addLayer({ id: 'region-fill', type: 'fill', source: 'regions', paint: { 'fill-color': '#d3bc94', 'fill-opacity': 0.04 } });
    gl.addLayer({ id: 'region-line', type: 'line', source: 'regions', paint: { 'line-color': '#ffffff', 'line-opacity': 0.45, 'line-width': 1.5, 'line-dasharray': [4, 3] } });
    el.regionsLabel.classList.toggle('hidden', !rings.length);
    // Names that would overlap an earlier one stay hidden until there is room for them.
    function layoutRegions() {
      const taken = [];
      for (const label of regionLabels) {
        const node = label.getElement();
        if (!state.regions) { label.remove(); continue; }
        if (!node.isConnected) label.addTo(gl);
        const p = gl.project(label.getLngLat());
        const w = node.offsetWidth / 2 + 4; const h = node.offsetHeight / 2 + 2;
        const free = !taken.some((t) => Math.abs(t.x - p.x) < t.w + w && Math.abs(t.y - p.y) < t.h + h);
        node.style.visibility = free ? 'visible' : 'hidden';
        if (free) taken.push({ x: p.x, y: p.y, w, h });
      }
    }
    function setRegions(on) {
      state.regions = !!on;
      persist.regions();
      for (const id of ['region-fill', 'region-line']) gl.setLayoutProperty(id, 'visibility', state.regions ? 'visible' : 'none');
      layoutRegions();
    }

    // ---------- icons ----------
    const sheetUrl = `${baseUrl}/${data.icons.sheet}`;
    const sheetScale = data.icons.sheetScale || 1;
    const sheet = new Image();
    sheet.crossOrigin = 'anonymous';
    sheet.src = sheetUrl;
    await sheet.decode();
    const sheetSize = { w: sheet.naturalWidth, h: sheet.naturalHeight };
    const FALLBACK_FRAME = { x: 0, y: 0, width: 33, height: 44 };
    const frameFor = (category) => frames[category.icon] || frames.miscellaneous || Object.values(frames)[0] || FALLBACK_FRAME;
    function spriteStyle(frame, scale) {
      const size = `${(sheetSize.w / sheetScale) * scale}px ${(sheetSize.h / sheetScale) * scale}px`;
      return `background-image:url('${sheetUrl}');background-size:${size};` +
        `background-position:${-frame.x * scale}px ${-frame.y * scale}px;` +
        `width:${frame.width * scale}px;height:${frame.height * scale}px`;
    }
    // Bare symbols are drawn at two thirds, which is how big they look on the site.
    const pinScale = (f) => (f.center ? 2 / 3 : 1);
    const smallIcon = (category) => (category.id === CUSTOM ? '<span class="custom-dot"><span class="ico ico-star" aria-hidden="true"></span></span>' : catIcon(frameFor(category)));
    const catIcon = (f) => `<span class="cat-icon${f.glyph ? ' has-glyph' : ''}" style="${spriteStyle(f, 0.5)}"></span>${
      f.glyph ? `<span class="cat-icon glyph" style="${spriteStyle(f.glyph, 18 / Math.max(f.glyph.width, f.glyph.height))}"></span>` : ''}`;
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    const canvasFor = (w, h) => { const c = document.createElement('canvas'); c.width = Math.ceil(w * ratio); c.height = Math.ceil(h * ratio); const g = c.getContext('2d'); g.scale(ratio, ratio); return [c, g]; };
    const addImage = (id, c, g) => { if (!gl.hasImage(id)) gl.addImage(id, g.getImageData(0, 0, c.width, c.height), { pixelRatio: ratio }); };
    function ensureIcon(category, collected) {
      const id = `i-${category.id}${collected ? '-c' : ''}`;
      if (gl.hasImage(id)) return id;
      const f = frameFor(category);
      const w = f.width * pinScale(f); const h = f.height * pinScale(f);
      const [c, g] = canvasFor(w, h);
      if (collected) g.filter = 'grayscale(1) brightness(.75) opacity(.55)';
      g.drawImage(sheet, f.x * sheetScale, f.y * sheetScale, f.width * sheetScale, f.height * sheetScale, 0, 0, w, h);
      if (collected) {
        g.filter = 'none';
        g.fillStyle = '#2fd07e'; g.beginPath(); g.arc(w - 7, 7, 7, 0, 7); g.fill();
        g.strokeStyle = '#06210f'; g.lineWidth = 2; g.beginPath(); g.moveTo(w - 10.5, 7); g.lineTo(w - 8, 9.5); g.lineTo(w - 3.5, 4.5); g.stroke();
      }
      addImage(id, c, g);
      return id;
    }
    // Cluster bubbles are drawn when first needed: "c-<count>-<all collected>".
    gl.on('styleimagemissing', (e) => {
      const m = /^c-(\d+)-(\d)$/.exec(e.id);
      if (!m) return;
      const n = Number(m[1]); const size = n < 10 ? 30 : n < 100 ? 38 : 48;
      const [c, g] = canvasFor(size, size);
      g.fillStyle = m[2] === '1' ? '#2fd07e' : '#d3bc94'; g.strokeStyle = '#fff'; g.lineWidth = 2;
      g.beginPath(); g.arc(size / 2, size / 2, size / 2 - 1.5, 0, 7); g.fill(); g.stroke();
      g.fillStyle = '#241b10'; g.font = 'bold 12px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(n), size / 2, size / 2 + 0.5);
      addImage(e.id, c, g);
    });

    // ---------- popups and hover titles ----------
    let popup = null; // the open one, with the id of its location
    const popupListeners = { open: [], close: [] };
    function closePopup() { if (popup) popup.gl.remove(); }
    function showPopup(lngLat, html, id, className = 'mg-popup', closeButton = true) {
      closePopup();
      tip.remove();
      const p = new maplibregl.Popup({ className, closeButton, maxWidth: '380px', offset: 18, focusAfterOpen: false }).setLngLat(lngLat).setHTML(html);
      const wrap = {
        gl: p, id,
        getElement: () => p.getElement(),
        setContent: (h) => p.setHTML(h),
        update: () => { p.setLngLat(p.getLngLat()); keepInView(p); },
      };
      p.on('close', () => { if (popup === wrap) popup = null; for (const fn of popupListeners.close) fn({ popup: wrap }); });
      popup = wrap;
      p.addTo(gl);
      for (const fn of popupListeners.open) fn({ popup: wrap });
      keepInView(p);
      return wrap;
    }
    function keepInView(p) {
      requestAnimationFrame(() => {
        const node = alive && p.getElement();
        if (!node) return;
        const a = node.getBoundingClientRect(); const b = el.map.getBoundingClientRect(); const pad = 12;
        const dx = a.left < b.left + pad ? a.left - b.left - pad : a.right > b.right - pad ? a.right - b.right + pad : 0;
        const dy = a.top < b.top + pad ? a.top - b.top - pad : a.bottom > b.bottom - pad ? a.bottom - b.bottom + pad : 0;
        if (dx || dy) gl.panBy([dx, dy], { duration: 150 });
      });
    }
    const tip = new maplibregl.Popup({ className: 'gl-tip', closeButton: false, closeOnClick: false, offset: 18, focusAfterOpen: false });
    const showTip = (entry) => { if (!popup || popup.id !== entry.data.id) tip.setLngLat(toLngLat(entry.data.x, entry.data.y)).setText(entry.data.title || 'My marker').addTo(gl); };

    // ---------- markers ----------
    const entries = new Map(); // id -> { data, category, marker }
    const onMap = new Set(); // entries currently shown
    const isCustomEntry = (entry) => entry.category.id === CUSTOM;
    const openEntry = (entry) => showPopup(toLngLat(entry.data.x, entry.data.y), popupHtml(entry.data), entry.data.id);
    function makeEntry(m, category) {
      const entry = { data: m, category };
      entry.marker = {
        openPopup: () => openEntry(entry),
        isPopupOpen: () => !!popup && popup.id === m.id,
        getPopup: () => popup,
        setTooltipContent: () => {},
      };
      // Your own markers are few and draggable: they stay ordinary page elements.
      if (category.id === CUSTOM) {
        const node = document.createElement('div');
        node.className = 'mg-marker custom-marker';
        node.innerHTML = '<span class="mg-pin custom"><span class="custom-pin"></span></span>';
        const pin = new maplibregl.Marker({ element: node, anchor: 'bottom', draggable: true }).setLngLat(toLngLat(m.x, m.y));
        node.addEventListener('click', (e) => { e.stopPropagation(); openEntry(entry); });
        node.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); toggleCollected(m.id); });
        node.addEventListener('mouseenter', () => showTip(entry));
        node.addEventListener('mouseleave', () => tip.remove());
        pin.on('dragend', () => {
          const p = toXY(pin.getLngLat());
          m.x = Math.round(p.x); m.y = Math.round(p.y);
          persist.custom();
          if (entry.marker.isPopupOpen()) openEntry(entry);
        });
        entry.pin = pin;
      }
      entries.set(m.id, entry);
      return entry;
    }
    for (const m of data.markers) {
      const category = categoriesById.get(m.categoryId);
      if (category) makeEntry(m, category);
    }
    for (const c of state.custom) makeEntry(Object.assign(c, { categoryId: CUSTOM, media: [] }), customCategory);
    const byKey = new Map([...entries.keys()].map((id) => [String(id), id]));
    const entryOf = (feature) => entries.get(byKey.get(String(feature.properties.id)));

    function featureOf(entry) {
      const collected = isCollected(entry.data.id);
      const p = toLngLat(entry.data.x, entry.data.y);
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
        properties: { id: String(entry.data.id), icon: ensureIcon(entry.category, collected), anchor: frameFor(entry.category).center ? 'center' : 'bottom', done: collected ? 1 : 0 },
      };
    }
    const pinData = () => ({ type: 'FeatureCollection', features: [...onMap].filter((e) => !isCustomEntry(e)).map(featureOf) });
    let drawQueued = false;
    function draw() {
      if (drawQueued) return;
      drawQueued = true;
      requestAnimationFrame(() => {
        drawQueued = false;
        if (!alive) return;
        gl.getSource('pins').setData(pinData());
        for (const e of entries.values()) {
          if (!e.pin) continue;
          e.pin.getElement().classList.toggle('collected', isCollected(e.data.id));
          if (onMap.has(e)) e.pin.addTo(gl); else e.pin.remove();
        }
        updateTitles();
      });
    }
    const iconLayout = { 'icon-allow-overlap': true, 'icon-ignore-placement': true };
    function buildPinLayers() {
      for (const id of ['clusters', 'pins']) if (gl.getLayer(id)) gl.removeLayer(id);
      if (gl.getSource('pins')) gl.removeSource('pins');
      gl.addSource('pins', {
        type: 'geojson', data: pinData(), buffer: 64, maxzoom: Math.min(20, T.maxZoom + K),
        ...(state.cluster ? { cluster: true, clusterRadius: 48, clusterMaxZoom: Math.max(0, NATIVE_ZOOM - 2 + K), clusterProperties: { done: ['+', ['get', 'done']] } } : {}),
      });
      gl.addLayer({ id: 'pins', type: 'symbol', source: 'pins', filter: ['!', ['has', 'point_count']], layout: { ...iconLayout, 'icon-image': ['get', 'icon'], 'icon-anchor': ['get', 'anchor'] } });
      gl.addLayer({ id: 'clusters', type: 'symbol', source: 'pins', filter: ['has', 'point_count'], layout: { ...iconLayout, 'icon-image': ['concat', 'c-', ['to-string', ['get', 'point_count']], '-', ['case', ['==', ['get', 'done'], ['get', 'point_count']], '1', '0']] } });
    }
    buildPinLayers();

    gl.on('mousemove', 'pins', (e) => { const entry = entryOf(e.features[0]); gl.getCanvas().style.cursor = 'pointer'; if (entry) showTip(entry); });
    gl.on('mouseleave', 'pins', () => { gl.getCanvas().style.cursor = ''; tip.remove(); });
    gl.on('mouseenter', 'clusters', () => { gl.getCanvas().style.cursor = 'pointer'; });
    gl.on('mouseleave', 'clusters', () => { gl.getCanvas().style.cursor = ''; });
    gl.on('click', async (e) => {
      const [f] = gl.queryRenderedFeatures(e.point, { layers: ['pins', 'clusters'] });
      if (!f) return;
      if (f.properties.cluster) {
        const zoom = await gl.getSource('pins').getClusterExpansionZoom(f.properties.cluster_id);
        if (alive) gl.easeTo({ center: f.geometry.coordinates, zoom, duration: 250 });
      } else {
        const entry = entryOf(f);
        // after MapLibre's own close-on-click has run for this same event
        if (entry) setTimeout(() => { if (alive) openEntry(entry); }, 0);
      }
    });

    function matchesSearch(entry) {
      if (!state.search) return true;
      const m = entry.data;
      return `${m.title}\n${m.description || ''}\n${entry.category.title}\n${state.notes[m.id] || ''}`.toLowerCase().includes(state.search);
    }
    function isVisible(entry) {
      if (state.hidden.has(entry.data.categoryId)) return false;
      if (state.hideCollected && isCollected(entry.data.id)) return false;
      if (state.region != null && entry.data.categoryId !== CUSTOM && entry.data.regionId !== state.region) return false;
      return matchesSearch(entry);
    }
    let lastNextId = null;
    function nextUncollected() {
      const c = viewNow();
      let best = null;
      let bestDist = Infinity;
      for (const entry of entries.values()) {
        if (!isVisible(entry) || isCollected(entry.data.id)) continue;
        if (entry.data.id === lastNextId && entry.marker.isPopupOpen()) continue;
        const d = (entry.data.x - c.x) ** 2 + (entry.data.y - c.y) ** 2;
        if (d < bestDist) { bestDist = d; best = entry; }
      }
      if (!best) { toast(state.region != null || state.hidden.size || state.search ? 'Nothing uncollected left in the current filters' : 'Everything on this map is collected'); return; }
      lastNextId = best.data.id;
      focusMarker(best.data.id);
    }
    const countText = () => { el.visibleCount.textContent = `${onMap.size} of ${entries.size} shown`; };
    function applyFilters() {
      for (const entry of entries.values()) if (isVisible(entry)) onMap.add(entry); else onMap.delete(entry);
      countText();
      draw();
      if (leftOpen) renderLeft();
    }
    function setClustering(on) {
      state.cluster = !!on;
      persist.cluster();
      closePopup();
      buildPinLayers();
    }

    // ---------- location titles next to the pins when zoomed in ----------
    let titles = [];
    function updateTitles() {
      for (const t of titles) t.remove();
      titles = [];
      if (!state.titles || gl.getZoom() + 1 - K < T.nativeMaxZoom - 1) return;
      const b = gl.getBounds();
      const taken = []; // a title that would cover an earlier one is left out
      for (const entry of onMap) {
        const p = toLngLat(entry.data.x, entry.data.y);
        if (!b.contains(p)) continue;
        const node = document.createElement('div');
        node.className = 'pin-label';
        node.textContent = entry.data.title || 'My marker';
        titles.push(new maplibregl.Marker({ element: node, anchor: 'left', offset: [16, frameFor(entry.category).center ? 0 : -20] }).setLngLat(p).addTo(gl));
        const at = gl.project(p);
        const w = node.offsetWidth;
        if (taken.some((t) => Math.abs(t.y - at.y) < 20 && at.x < t.x + t.w && t.x < at.x + w)) titles.pop().remove();
        else taken.push({ x: at.x, y: at.y, w });
        if (titles.length >= 120) break;
      }
    }
    function setTitles(on) { state.titles = !!on; persist.titles(); updateTitles(); }
    const saveView = debounce(() => { if (!alive) return; state.view = viewNow(); persist.view(); }, 300);
    gl.on('movestart', () => { if (!titles.length) return; for (const t of titles) t.remove(); titles = []; });
    gl.on('moveend', (e) => { if (e.gliding) return; saveView(); layoutRegions(); updateTitles(); });
    setRegions(state.regions);

    function refreshEntry(entry) {
      if (entry.marker.isPopupOpen()) { popup.setContent(popupHtml(entry.data)); focusInPopup(popup, true); }
      draw();
    }
    function toggleCollected(id) {
      const entry = entries.get(id);
      if (!entry) return;
      if (isCollected(id)) delete state.collected[id];
      else state.collected[id] = new Date().toISOString();
      persist.collected();
      refreshEntry(entry);
      renderProgress();
      if (state.hideCollected) applyFilters();
      if (state.search) renderResults();
      if (leftOpen) renderLeft();
    }
    function focusMarker(id) {
      const entry = entries.get(id);
      if (!entry) return;
      let changed = false;
      if (state.hidden.has(entry.data.categoryId)) { state.hidden.delete(entry.data.categoryId); persist.hidden(); changed = true; }
      if (state.hideCollected && isCollected(id)) { state.hideCollected = false; el.hideCollected.checked = false; persist.hideCollected(); changed = true; }
      if (state.region != null && entry.data.categoryId !== CUSTOM && entry.data.regionId !== state.region) { state.region = null; el.regionFilter.value = ''; persist.region(); changed = true; }
      if (changed) { syncCategoryUI(); applyFilters(); }
      closePopup();
      gl.jumpTo({ center: toLngLat(entry.data.x, entry.data.y), zoom: Math.max(gl.getZoom(), T.nativeMaxZoom - 2 + K) });
      openEntry(entry);
    }

    // ---------- the user's own markers ----------
    // Right click: on a location it toggles "collected", on empty ground it offers a marker of your own.
    gl.on('contextmenu', (e) => {
      const [f] = gl.queryRenderedFeatures(e.point, { layers: ['pins', 'clusters'] });
      if (f) { if (!f.properties.cluster && entryOf(f)) toggleCollected(entryOf(f).data.id); return; }
      const p = toXY(e.lngLat);
      showPopup(e.lngLat, `<button type="button" class="pp-toggle" data-add-custom="${Math.round(p.x)},${Math.round(p.y)}">+ Add my marker here</button>`, null, 'mg-popup mg-add', false);
    });
    function addCustomMarker(x, y) {
      const c = { id: newCustomId(), categoryId: CUSTOM, title: 'My marker', description: '', x, y, media: [], createdAt: new Date().toISOString() };
      state.custom.push(c);
      persist.custom();
      const entry = makeEntry(c, customCategory);
      byKey.set(String(c.id), c.id);
      closePopup();
      if (isVisible(entry)) onMap.add(entry);
      draw();
      renderCounts();
      countText();
      setTimeout(() => {
        if (!alive) return;
        openEntry(entry);
        const input = el.map.querySelector('[data-custom-title]');
        if (input) { input.focus(); input.select(); }
      }, 50);
    }
    function deleteCustomMarker(id) {
      const entry = entries.get(id);
      if (!entry) return;
      if (!window.confirm(`Delete "${entry.data.title || 'My marker'}"?`)) return;
      closePopup();
      if (entry.pin) entry.pin.remove();
      onMap.delete(entry);
      entries.delete(id);
      state.custom = state.custom.filter((c) => c.id !== id);
      delete state.collected[id];
      delete state.notes[id];
      persist.custom(); persist.collected();
      draw();
      renderCounts();
      countText();
      if (state.search) renderResults();
    }
    const persistNotesSoon = debounce(() => persist.notes(), 400);
    const persistCustomSoon = debounce(() => persist.custom(), 400);

    // ---------- sidebar panels: categories, search results, what's left ----------
    let leftOpen = false;
    function syncPanels() {
      const which = state.search ? 'results' : (leftOpen ? 'left' : 'categories');
      el.results.classList.toggle('hidden', which !== 'results');
      el.leftPanel.classList.toggle('hidden', which !== 'left');
      el.categories.classList.toggle('hidden', which !== 'categories');
      el.leftBtn.classList.toggle('active', leftOpen);
    }
    function leftData() {
      const groups = new Map();
      for (const entry of entries.values()) {
        if (isCustomEntry(entry) || !isTracked(entry.data.categoryId) || isCollected(entry.data.id) || !isVisible(entry)) continue;
        const r = regionsById.get(entry.data.regionId);
        const key = r ? String(r.id) : 'none';
        if (!groups.has(key)) groups.set(key, { key, title: r ? r.title : 'No region', items: [] });
        groups.get(key).items.push(entry);
      }
      // named regions first (largest first), "No region" always last
      const list = [...groups.values()].sort((a, b) => (a.key === 'none') - (b.key === 'none') || b.items.length - a.items.length || a.title.localeCompare(b.title));
      for (const g of list) g.items.sort((a, b) => a.category.title.localeCompare(b.category.title) || String(a.data.title).localeCompare(String(b.data.title)));
      return list;
    }
    function renderLeft() {
      const list = leftData();
      const total = list.reduce((s, g) => s + g.items.length, 0);
      const sections = list.map((g) => {
        let lastCat = null;
        const items = g.items.map((e) => {
          const head = e.category.id !== lastCat ? `<li class="left-cat">${esc(e.category.title)}</li>` : '';
          lastCat = e.category.id;
          const sub = (state.notes[e.data.id] || e.data.description || '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*?/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
          return `${head}<li><button type="button" class="left-item" data-id="${esc(e.data.id)}"><span class="left-text"><span class="left-title">${esc(e.data.title)}</span>${sub ? `<span class="left-sub">${esc(sub)}</span>` : ''}</span>${state.notes[e.data.id] ? '<span class="ico ico-note muted" title="has a note"></span>' : ''}</button></li>`;
        }).join('');
        return `
          <section class="left-region">
            <header class="left-head"><span class="left-region-title">${esc(g.title)}</span><span class="count">${g.items.length}</span><button type="button" class="link" data-collect-region="${esc(g.key)}" title="Mark every listed location in this region as collected">mark all</button></header>
            <ul>${items}</ul>
          </section>`;
      }).join('');
      el.leftPanel.innerHTML = `
        <div class="left-toolbar">
          <strong>${total} left</strong><span class="muted small">${state.tracked || state.hidden.size || state.region != null ? ' in the current filters' : ''}</span>
          <span class="spacer"></span>
          <button type="button" class="link" data-left="copy" title="Copy the list as text">Copy</button>
          <button type="button" class="link" data-left="save" title="Save the list as a text file">Save…</button>
          <button type="button" class="link" data-left="close">Close</button>
        </div>
        ${total ? sections : '<div class="empty-note">Nothing left here — everything counted is collected.</div>'}`;
    }
    function leftText() {
      const lines = [`What's left — ${game.title} / ${data.map.title}`, ''];
      for (const g of leftData()) {
        lines.push(`## ${g.title} (${g.items.length})`);
        for (const e of g.items) lines.push(`- [ ] ${e.category.title}: ${e.data.title}`);
        lines.push('');
      }
      return lines.join('\n');
    }
    function toggleWhatsLeft(force) {
      leftOpen = force === undefined ? !leftOpen : !!force;
      if (leftOpen && state.search) { state.search = ''; el.search.value = ''; applyFilters(); }
      if (leftOpen) renderLeft();
      syncPanels();
    }
    function collectRegion(key) {
      const g = leftData().find((x) => x.key === key);
      if (!g) return;
      if (!window.confirm(`Mark all ${g.items.length} listed locations in "${g.title}" as collected?`)) return;
      const stamp = new Date().toISOString();
      for (const e of g.items) state.collected[e.data.id] = stamp;
      persist.collected();
      for (const e of g.items) refreshEntry(e);
      renderProgress();
      if (state.hideCollected) applyFilters();
      renderLeft();
      toast(`${g.items.length} marked as collected`);
    }

    // ---------- search results ----------
    let firstResultId = null;
    const RESULT_LIMIT = 300;
    function renderResults() {
      if (!state.search) {
        el.results.innerHTML = '';
        firstResultId = null;
        syncPanels();
        return;
      }
      const matches = [...entries.values()].filter(matchesSearch).sort((a, b) => String(a.data.title).localeCompare(String(b.data.title)));
      firstResultId = matches.length ? matches[0].data.id : null;
      const items = matches.slice(0, RESULT_LIMIT).map((e) => {
        const r = regionsById.get(e.data.regionId);
        const done = isCollected(e.data.id);
        return `<li><button type="button" class="result${done ? ' done' : ''}" data-id="${esc(e.data.id)}">
          ${smallIcon(e.category)}
          <span class="result-text"><span class="result-title">${esc(e.data.title || 'My marker')}</span><span class="result-meta">${esc(e.category.title)}${r ? ` · ${esc(r.title)}` : ''}${state.notes[e.data.id] ? ' · has a note' : ''}</span></span>
          ${done ? '<span class="result-check ico ico-check" title="collected"></span>' : ''}
        </button></li>`;
      }).join('');
      el.results.innerHTML = `<div class="results-head">${matches.length} match${matches.length === 1 ? '' : 'es'}${matches.length > RESULT_LIMIT ? ` · showing the first ${RESULT_LIMIT}` : ''} · Enter jumps to the first</div><ul>${items}</ul>`;
      syncPanels();
    }

    // ---------- popup ----------
    const mediaSrc = (media) => (localMedia.has(media.file) ? `${mapBase}/media/${media.file}` : media.url);
    function popupHtml(m) {
      const collected = isCollected(m.id);
      const toggle = `<button type="button" class="pp-toggle${collected ? ' done' : ''}" data-toggle="${esc(m.id)}">${collected ? '<span class="ico ico-check" aria-hidden="true"></span>Collected · click to undo' : 'Mark as collected <kbd aria-hidden="true">C</kbd>'}</button>`;
      if (m.categoryId === CUSTOM) {
        return `
          <div class="pp pp-custom">
            <div class="pp-head"><span class="pp-cat" style="color:${CUSTOM_COLOR}">My marker</span></div>
            <input type="text" class="pp-input" data-custom-title="${esc(m.id)}" value="${esc(m.title || '')}" placeholder="Title" maxlength="120">
            <textarea class="pp-notes" data-custom-notes="${esc(m.id)}" placeholder="Notes…" rows="3">${esc(m.description || '')}</textarea>
            ${toggle}
            <div class="pp-meta row between"><span>${collected ? `Found ${esc(fmtDate(state.collected[m.id]))} · ` : ''}x ${Math.round(m.x)}, y ${Math.round(m.y)}</span><button type="button" class="link danger" data-delete-custom="${esc(m.id)}">Delete marker</button></div>
          </div>`;
      }
      const c = categoriesById.get(m.categoryId);
      const g = groupsById.get(c.groupId);
      const r = regionsById.get(m.regionId);
      const media = m.media[0];
      return `
        <div class="pp">
          <h3 class="pp-title" tabindex="-1">${esc(m.title)}</h3>
          <div class="pp-head">
            <span class="pp-cat" style="color:${(g && g.color) || '#9aa'}">${esc(c.title)}</span>
            ${r ? `<span class="pp-sep">·</span><span class="pp-region">${esc(r.title)}</span>` : ''}
          </div>
          ${m.description ? `<div class="pp-desc">${md(m.description)}</div>` : ''}
          ${!m.description && c.info ? `<div class="pp-desc muted">${md(c.info)}</div>` : ''}
          ${media ? `<div class="pp-media${media.spoiler ? ' spoiler' : ''}"><img src="${esc(mediaSrc(media))}" alt="Screenshot of ${esc(m.title)}" loading="lazy"></div>` : ''}
          <textarea class="pp-notes" data-note="${m.id}" placeholder="Your notes…" rows="2">${esc(state.notes[m.id] || '')}</textarea>
          ${toggle}
          <div class="pp-meta">${collected ? `Found ${esc(fmtDate(state.collected[m.id]))} · ` : ''}#${m.id} · x ${Math.round(m.x)}, y ${Math.round(m.y)}</div>
        </div>`;
    }
    let openPopup = null;
    let focusReturn = null; // the list row (by location id) that opened the popup, so Escape can hand focus back to it
    popupListeners.open.push((e) => {
      openPopup = e.popup;
      const from = document.activeElement;
      focusReturn = from && from.dataset && from.dataset.id !== undefined ? from.dataset.id : null;
      focusInPopup(e.popup, false);
    });
    // Focus lives on the popup's title (or its one input or button), so keyboard and screen-reader users land on
    // what just opened. Re-rendering the content replaces that node and drops focus to the body, so after every
    // re-render it is put back, but only when it was in the popup: a click elsewhere keeps its own focus.
    function focusInPopup(popup, onlyIfLost) {
      const node = popup && popup.getElement && popup.getElement();
      const target = node && node.querySelector('.pp-title, .pp-input, [data-add-custom]');
      if (!target) return;
      const active = document.activeElement;
      if (onlyIfLost && active && active !== document.body && !el.map.contains(active)) return;
      target.focus({ preventScroll: true });
    }
    popupListeners.close.push((e) => {
      delete e.popup._relaidOut;
      openPopup = null;
      const id = focusReturn;
      focusReturn = null;
      if (!alive) return;
      // Hand focus back only when it was still inside the popup (or lost with it); a click elsewhere keeps its own focus.
      const active = document.activeElement;
      if (active && active !== document.body && !el.map.contains(active)) return;
      const sel = id !== null ? `button[data-id="${CSS.escape(String(id))}"]` : null;
      const row = sel && (el.results.querySelector(sel) || el.leftPanel.querySelector(sel));
      (row || el.map).focus({ preventScroll: true });
    });
    // ---------- sidebar ----------
    function categoryItem(c) {
      return `
        <li class="cat${state.hidden.has(c.id) ? ' off' : ''}" data-cat="${c.id}">
          <label class="chk">
            <input type="checkbox" class="cat-toggle" data-cat="${c.id}" ${state.hidden.has(c.id) ? '' : 'checked'}>
            ${smallIcon(c)}
            <span class="cat-title" title="${esc(c.info || c.title)}">${esc(c.title)}</span>
          </label>
          <button type="button" class="track${isTracked(c.id) ? ' on' : ''}" data-track="${c.id}" aria-pressed="${isTracked(c.id)}" aria-label="Count ${esc(c.title)} toward progress" title="${isTracked(c.id) ? 'Counts toward progress — click to leave it out' : 'Not counted toward progress — click to count it'}"><span class="ico ico-star" aria-hidden="true"></span></button>
          <span class="count" data-cat-count="${c.id}"></span>
        </li>`;
    }
    function syncTrackUI() {
      el.categories.classList.toggle('tracking-custom', !!state.tracked);
      for (const b of el.categories.querySelectorAll('[data-track]')) {
        const on = isTracked(Number(b.dataset.track));
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
        b.title = on ? 'Counts toward progress — click to leave it out' : 'Not counted toward progress — click to count it';
      }
    }
    function toggleTracked(categoryId) {
      const all = data.categories.map((c) => c.id);
      const current = state.tracked ? [...state.tracked] : all;
      const next = current.includes(categoryId) ? current.filter((id) => id !== categoryId) : [...current, categoryId];
      state.tracked = next.length === all.length ? null : next;
      persist.tracked();
      syncTrackUI();
      renderProgress();
      if (leftOpen) renderLeft();
    }
    function trackAll() { state.tracked = null; persist.tracked(); syncTrackUI(); renderProgress(); if (leftOpen) renderLeft(); }
    function renderCategories() {
      const sections = [`
        <section class="group custom-group">
          <header class="group-head">
            <label class="chk">
              <input type="checkbox" class="cat-toggle" data-cat="${CUSTOM}" ${state.hidden.has(CUSTOM) ? '' : 'checked'}>
              <span class="group-title" style="color:${CUSTOM_COLOR}">My markers</span>
            </label>
            <span class="count" data-cat-count="${CUSTOM}"></span>
          </header>
          <div class="hint muted small">Right-click the map to add one</div>
        </section>`];
      for (const g of data.groups) {
        const cats = data.categories.filter((c) => c.groupId === g.id);
        if (!cats.length) continue;
        sections.push(`
          <section class="group" data-group="${g.id}">
            <header class="group-head">
              <label class="chk">
                <input type="checkbox" class="group-toggle" data-group="${g.id}">
                <span class="group-title" style="color:${g.color || '#ccc'}">${esc(g.title)}</span>
              </label>
              <span class="count" data-group-count="${g.id}"></span>
            </header>
            <ul class="cats">${cats.map(categoryItem).join('')}</ul>
          </section>`);
      }
      const orphans = data.categories.filter((c) => !groupsById.has(c.groupId));
      if (orphans.length) {
        sections.push(`<section class="group"><header class="group-head"><span class="group-title">Other</span></header><ul class="cats">${orphans.map(categoryItem).join('')}</ul></section>`);
      }
      el.categories.innerHTML = sections.join('');
      syncCategoryUI();
      renderCounts();
    }
    function syncCategoryUI() {
      for (const input of el.categories.querySelectorAll('.cat-toggle')) {
        const id = catId(input.dataset.cat);
        input.checked = !state.hidden.has(id);
        const row = input.closest('.cat');
        if (row) row.classList.toggle('off', state.hidden.has(id));
      }
      for (const input of el.categories.querySelectorAll('.group-toggle')) {
        const gid = Number(input.dataset.group);
        const cats = data.categories.filter((c) => c.groupId === gid);
        const visible = cats.filter((c) => !state.hidden.has(c.id)).length;
        input.checked = visible === cats.length;
        input.indeterminate = visible > 0 && visible < cats.length;
      }
    }
    function renderCounts() {
      const foundByCat = new Map();
      for (const id of Object.keys(state.collected)) {
        const entry = entries.get(isCustomId(id) ? id : Number(id));
        if (entry) foundByCat.set(entry.category.id, (foundByCat.get(entry.category.id) || 0) + 1);
      }
      const groupTotals = new Map();
      for (const c of data.categories) {
        const found = foundByCat.get(c.id) || 0;
        const node = el.categories.querySelector(`[data-cat-count="${c.id}"]`);
        if (node) { node.textContent = `${found}/${c.count}`; node.classList.toggle('done', c.count > 0 && found === c.count); }
        const gt = groupTotals.get(c.groupId) || { found: 0, total: 0 };
        gt.found += found; gt.total += c.count;
        groupTotals.set(c.groupId, gt);
      }
      for (const [gid, gt] of groupTotals) {
        const node = el.categories.querySelector(`[data-group-count="${gid}"]`);
        if (node) { node.textContent = `${gt.found}/${gt.total}`; node.classList.toggle('done', gt.total > 0 && gt.found === gt.total); }
      }
      const customNode = el.categories.querySelector(`[data-cat-count="${CUSTOM}"]`);
      if (customNode) {
        const found = foundByCat.get(CUSTOM) || 0;
        customNode.textContent = `${found}/${state.custom.length}`;
        customNode.classList.toggle('done', state.custom.length > 0 && found === state.custom.length);
      }
    }
    function renderProgress() {
      let total = 0;
      let found = 0;
      for (const entry of entries.values()) {
        if (isCustomId(entry.data.id) || !isTracked(entry.data.categoryId)) continue;
        total++;
        if (isCollected(entry.data.id)) found++;
      }
      const pct = total ? Math.round((found / total) * 100) : 0;
      el.progressText.innerHTML = `<strong>${found}</strong> / ${total} found`;
      el.progressPct.textContent = `${pct}%`;
      el.progressFill.style.width = `${pct}%`;
      const trackedCount = state.tracked ? state.tracked.length : data.categories.length;
      el.progressNote.classList.toggle('hidden', !state.tracked);
      if (state.tracked) el.progressNote.innerHTML = `${trackedCount} of ${data.categories.length} categories counted (starred in the list) · <button type="button" class="link" data-track-all="1">count all</button>`;
      renderCounts();
    }

    await applySkin(theme, baseUrl, gameSlug);
    renderCategories();
    renderProgress();
    applyFilters();
    syncPanels();
    if (restoredFromBackup) toast('Progress restored from the backup file');

    // ---------- handlers used by the static wiring ----------
    return {
      source, gameSlug, mapSlug,
      destroy() {
        alive = false;
        // keep the view the user left (a pending debounced save would otherwise be dropped)
        try { state.view = viewNow(); persist.view(); } catch { /* map not laid out */ }
        flushBackup(); window.removeEventListener('beforeunload', flushBackup); el.map.removeEventListener('wheel', onWheel); gl.remove(); popup = null; openPopup = null; leftOpen = false; el.leftPanel.innerHTML = ''; el.leftBtn.classList.remove('active'); },
      focus: (id) => focusMarker(isCustomId(id) ? id : Number(id)),
      focusFirstResult() { if (firstResultId !== null) focusMarker(firstResultId); },
      onCategoryChange(e) {
        const t = e.target;
        if (t.classList.contains('cat-toggle')) {
          const id = catId(t.dataset.cat);
          if (t.checked) state.hidden.delete(id); else state.hidden.add(id);
        } else if (t.classList.contains('group-toggle')) {
          const gid = Number(t.dataset.group);
          for (const c of data.categories) {
            if (c.groupId !== gid) continue;
            if (t.checked) state.hidden.delete(c.id); else state.hidden.add(c.id);
          }
        } else return;
        persist.hidden(); syncCategoryUI(); applyFilters();
      },
      showAll() { state.hidden.clear(); persist.hidden(); syncCategoryUI(); applyFilters(); },
      hideAll() { for (const c of data.categories) state.hidden.add(c.id); state.hidden.add(CUSTOM); persist.hidden(); syncCategoryUI(); applyFilters(); },
      setHideCollected(value) { state.hideCollected = !!value; persist.hideCollected(); applyFilters(); },
      setClustering,
      setRegions,
      setRegionFilter(value) { state.region = value === '' ? null : Number(value); persist.region(); applyFilters(); if (state.search) renderResults(); },
      setTitles,
      toggleWhatsLeft,
      collectRegion,
      async copyLeft() { try { await navigator.clipboard.writeText(leftText()); toast('List copied'); } catch { toast('Could not copy'); } },
      async saveLeft() { const ok = await window.api.exportProgress(leftText(), `${gameSlug}-${mapSlug}-whats-left.txt`, 'text'); if (ok) toast('List saved'); },
      nextUncollected,
      toggleTracked,
      trackAll,
      closePopup() { closePopup(); },
      collectOpen() {
        const btn = el.map.querySelector('.maplibregl-popup [data-toggle]');
        if (!btn) { toast('Open a marker first (click it), then press C'); return; }
        toggleCollected(isCustomId(btn.dataset.toggle) ? btn.dataset.toggle : Number(btn.dataset.toggle));
      },
      setSearch(value) { state.search = String(value).trim().toLowerCase(); applyFilters(); renderResults(); },
      onMapClick(e) {
        const t = e.target.closest('[data-toggle],[data-goto],[data-ext],[data-add-custom],[data-delete-custom],.pp-media.spoiler');
        if (!t) return;
        // Re-rendering the popup detaches the clicked element, after which Leaflet can no longer
        // tell the click came from inside the popup and would close it as a map click.
        e.stopPropagation();
        if (t.dataset.toggle) toggleCollected(isCustomId(t.dataset.toggle) ? t.dataset.toggle : Number(t.dataset.toggle));
        else if (t.dataset.goto) { e.preventDefault(); focusMarker(Number(t.dataset.goto)); }
        else if (t.dataset.ext) { e.preventDefault(); window.api.openExternal(t.getAttribute('href')); }
        else if (t.dataset.addCustom) { const [x, y] = t.dataset.addCustom.split(',').map(Number); addCustomMarker(x, y); }
        else if (t.dataset.deleteCustom) deleteCustomMarker(t.dataset.deleteCustom);
        else if (t.classList.contains('spoiler')) t.classList.remove('spoiler');
      },
      onMapInput(e) {
        const t = e.target;
        if (!t || !t.dataset) return;
        if (t.dataset.note) {
          const id = Number(t.dataset.note);
          if (t.value.trim()) state.notes[id] = t.value; else delete state.notes[id];
          persistNotesSoon();
        } else if (t.dataset.customTitle) {
          const entry = entries.get(t.dataset.customTitle);
          if (!entry) return;
          entry.data.title = t.value;
          entry.marker.setTooltipContent(t.value || 'My marker');
          persistCustomSoon();
        } else if (t.dataset.customNotes) {
          const entry = entries.get(t.dataset.customNotes);
          if (!entry) return;
          entry.data.description = t.value;
          persistCustomSoon();
        }
      },
      onImageLoad(e) {
        // The popup auto-pans when it opens, before its screenshot has a height; lay it out again once.
        if (!openPopup || openPopup._relaidOut || e.target.tagName !== 'IMG' || !e.target.closest('.pp-media')) return;
        openPopup._relaidOut = true;
        openPopup.update();
        focusInPopup(openPopup, true);
      },
      async exportProgress() {
        const payload = { app: 'game-map-tracker', game: gameSlug, map: mapSlug, mapId: data.map.id, exportedAt: new Date().toISOString(), collected: state.collected, notes: state.notes, custom: state.custom };
        const ok = await window.api.exportProgress(JSON.stringify(payload, null, 2), `${gameSlug}-${mapSlug}-progress.json`);
        if (ok) toast('Progress exported');
      },
      async importProgress() {
        const text = await window.api.importProgress();
        if (!text) return;
        try {
          const parsed = JSON.parse(text);
          const one = parsed && Array.isArray(parsed.maps) ? parsed.maps.find((m) => m.mapId === data.map.id) : parsed;
          if (!one) throw new Error('That file has no progress for this map');
          if (one.mapId && one.mapId !== data.map.id) throw new Error(`That file is for a different map (${one.game || '?'} / ${one.map || '?'})`);
          const src = one && typeof one.collected === 'object' ? one.collected : one;
          if (!src || typeof src !== 'object') throw new Error('That file is not a progress export');
          let imported = 0;
          for (const [key, value] of Object.entries(src)) {
            const id = isCustomId(key) ? key : Number(key);
            if (!entries.has(id) && !isCustomId(key)) continue;
            state.collected[id] = typeof value === 'string' ? value : new Date().toISOString();
            imported++;
          }
          if (one.notes && typeof one.notes === 'object') Object.assign(state.notes, one.notes);
          if (Array.isArray(one.custom)) {
            for (const c of one.custom) {
              if (!c || !isCustomId(c.id) || entries.has(c.id)) continue;
              const copy = { id: c.id, categoryId: CUSTOM, title: String(c.title || 'My marker'), description: String(c.description || ''), x: Number(c.x), y: Number(c.y), media: [], createdAt: c.createdAt || new Date().toISOString() };
              if (!Number.isFinite(copy.x) || !Number.isFinite(copy.y)) continue;
              state.custom.push(copy);
              makeEntry(copy, customCategory);
            }
          }
          persist.collected(); persist.notes(); persist.custom();
          for (const entry of entries.values()) refreshEntry(entry);
          renderProgress();
          applyFilters();
          if (state.search) renderResults();
          toast(`Imported ${imported} collected marker${imported === 1 ? '' : 's'}`);
        } catch (err) {
          toast(err.message || 'That file is not a progress export');
        }
      },
      resetProgress() {
        if (!window.confirm('Clear every collected marker on this map? Notes and your own markers are kept. This cannot be undone (export first if unsure).')) return;
        state.collected = {};
        persist.collected();
        for (const entry of entries.values()) refreshEntry(entry);
        renderProgress();
        applyFilters();
        if (state.search) renderResults();
        toast('Progress reset');
      },
    };
  }

  return { init, open, close, toast };
})();
