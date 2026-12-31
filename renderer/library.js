'use strict';
/** Library: games, collections, the HAR import queue, settings and help. */
window.Library = (() => {
  const ICON = {
    pin: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>',
    drive: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M22 12H2l3.500-7h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6ZM6 16h.01M10 16h.01"/></svg>',
  };
  const $ = (id) => document.getElementById(id);
  const el = {
    add: $('add-submit'), cancelBtn: $('cancel-btn'), stopBtn: $('stop-tiles-btn'), queue: $('queue'), start: $('queue-start'), clear: $('queue-clear'),
    tiles: $('add-tiles'), zoom: $('add-zoom'), media: $('add-media'), progress: $('add-progress'), fill: $('add-fill'), log: $('add-log'),
    list: $('game-list'), empty: $('lib-empty'), search: $('game-search'), sort: $('game-sort'), mode: $('view-mode'),
    settingsPanel: $('settings-panel'), gamesDir: $('games-dir'), backupsDir: $('backups-dir'), settingsMove: $('settings-move'), settingsStatus: $('settings-status'),
  };
  const MB = (b) => {
    if (!b) return '0 MB';
    if (b >= 1048576 * 1000) return `${(b / 1073741824).toFixed(1)} GB`;
    if (b >= 1048576) return `${Math.round(b / 1048576)} MB`;
    return `${Math.max(1, Math.round(b / 1024))} KB`;
  };
  let onOpen = () => {};
  let moved = () => {};
  let current = 'games';
  let games = [];
  let collections = [];
  const progress = new Map();
  let openCollection = null;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ipcMessage = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const toast = (m) => window.MapView.toast(m);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  async function progressFor(game) {
    let found = 0;
    let total = 0;
    for (const m of game.maps) {
      total += m.markerCount || 0;
      try {
        const collected = await localforage.createInstance({ name: `game-map-tracker-map-${m.id}` }).getItem('collected');
        found += collected ? Object.keys(collected).length : 0;
      } catch { /* no progress yet */ }
    }
    return { found, total, pct: total ? Math.round((found / total) * 100) : 0 };
  }

  const coverUrl = (g) => (g.cover ? `gamemap://${esc(g.source)}/${esc(g.slug)}/${esc(g.cover)}` : '');

  function gameCard(g, index) {
    const p = progress.get(g.slug) || { found: 0, total: 0, pct: 0 };
    const tiles = g.sizes ? g.sizes.tiles : 0;
    const media = g.sizes ? g.sizes.media : 0;
    const cover = coverUrl(g);
    const shots = g.maps.reduce((n, m) => n + (m.mediaCount || 0), 0);
    const first = g.maps.find((m) => m.ready);
    const maps = g.maps.map((m) => {
      const native = m.tiles.nativeMaxZoom || m.nativeMaxZoom || null;
      const partial = m.tiles.available && native && m.tiles.maxZoom < native;
      return `<li><button type="button" class="map-row" data-open="${esc(m.slug)}" ${m.ready ? '' : 'disabled'}><span class="map-name">${ICON.pin}${esc(m.title)}</span><small>${m.markerCount || 0}</small></button>${partial ? `<button type="button" class="link" data-detail="${esc(m.slug)}" title="Download the finer zoom levels">add detail</button>` : ''}</li>`;
    }).join('');
    return `
      <article class="gcard" data-game="${esc(g.slug)}" data-source="${esc(g.source)}">
        <div class="art${cover ? (g.coverKind === 'logo' ? ' logo' : ' photo') : ''}${first ? ' opens' : ''}"${first ? ` data-cover="${esc(first.slug)}" role="button" tabindex="0" aria-label="Open ${esc(g.title)}"` : ''}>
          ${cover ? `<div class="pic" style="background-image:url('${cover}')"></div>` : `<div class="art-title">${esc(g.title)}</div>`}
          <span class="sector">SECTOR / ${String(index + 1).padStart(2, '0')}</span>
          <details class="menu">
            <summary title="More actions" aria-label="More actions"><span class="ico ico-more" aria-hidden="true"></span></summary>
            <div class="menu-items">
              <button type="button" data-update="1" title="Fetch any missing tiles and screenshots">Download missing files</button>
              <button type="button" data-clean="tiles" ${tiles ? '' : 'disabled'}>Delete offline tiles <span class="size">${MB(tiles)}</span></button>
              <button type="button" data-clean="media" ${media ? '' : 'disabled'}>Delete screenshots <span class="size">${MB(media)}</span></button>
              ${g.source === 'user' ? '<hr>' + (window.api.exportFull ? '<button type="button" data-export="1">Export game (maps and progress)</button>' : '') + '<button type="button" class="danger" data-remove="1">Remove game (keep progress)</button><button type="button" class="danger" data-wipe="1">Delete game and progress</button>' : ''}
            </div>
          </details>
        </div>
        <div class="gbody">
          <div class="row between"><h3>${esc(g.title)}</h3>${g.maps.some((m) => m.tiles.available) ? '<span class="local">✓ Local</span>' : ''}</div>
          <div class="progress-line"><span>${p.found} / ${p.total} discovered</span><span>${p.pct}%</span></div>
          <div class="progress-bar"><div style="width:${p.pct}%"></div></div>
          <ul class="map-rows">${maps}</ul>
          <div class="gfoot"><span class="map-name">${ICON.drive}${MB(tiles + media)} · ${plural(shots, 'screenshot')}</span>${first ? `<button type="button" class="link" data-open="${esc(first.slug)}">Explore →</button>` : ''}</div>
        </div>
      </article>`;
  }

  function render() {
    const q = el.search.value.trim().toLowerCase();
    let shown = games.filter((g) => !q || [g.title, ...g.maps.map((m) => m.title)].some((t) => t.toLowerCase().includes(q)));
    if (el.sort.value === 'name') shown = [...shown].sort((a, b) => a.title.localeCompare(b.title));
    if (el.sort.value === 'progress') shown = [...shown].sort((a, b) => progress.get(b.slug).pct - progress.get(a.slug).pct);
    el.empty.classList.toggle('hidden', games.length > 0);
    el.list.innerHTML = shown.map((g) => gameCard(g, games.indexOf(g))).join('');
    for (const id of ['nav-games', 'stat-games', 'count-games']) $(id).textContent = games.length;
    $('nav-collections').textContent = collections.length;
    $('stat-places').textContent = games.reduce((n, g) => n + g.maps.reduce((s, m) => s + (m.markerCount || 0), 0), 0).toLocaleString('en-US');
    $('stat-size').textContent = MB(games.reduce((n, g) => n + (g.sizes ? g.sizes.tiles + g.sizes.media : 0), 0));
    renderCollections();
  }

  const bySlug = (slug) => games.find((g) => g.slug === slug);
  function collectionCard(c) {
    const members = c.games.map(bySlug).filter(Boolean);
    const mosaic = members.filter((g) => g.cover).slice(0, 4).map((g) => `<div style="background-image:url('${coverUrl(g)}')"></div>`).join('');
    const art = c.cover ? `<div class="pic" style="background-image:url('${c.cover}')"></div>` : mosaic ? `<div class="mosaic">${mosaic}</div>` : `<div class="art-title">${esc(c.name)}</div>`;
    return `<button type="button" class="gcard coll" data-collection="${esc(c.id)}"><div class="art${c.cover ? ' photo' : ''}">${art}</div><div class="gbody"><h3>${esc(c.name)}</h3><div class="gfoot"><span>${plural(members.length, 'game')}</span><span>Open →</span></div></div></button>`;
  }
  function renderCollections() {
    $('collection-list').innerHTML = collections.length ? collections.map(collectionCard).join('') : '<div class="empty"><h3>No collections yet</h3><p class="muted">Create one to group a saga or a genre.</p></div>';
    const c = collections.find((x) => x.id === openCollection);
    if (!c) return;
    const members = c.games.map(bySlug).filter(Boolean);
    $('collection-title').textContent = c.name;
    $('collection-sub').textContent = plural(members.length, 'game');
    $('collection-members').innerHTML = members.map((g, i) => gameCard(g, i)).join('') || '<div class="empty"><p class="muted">No games in it yet — press Edit.</p></div>';
  }

  const NAMES = { games: 'Your games', collections: 'Collections', collection: 'Collections', settings: 'Settings', help: 'Help & guide' };
  function restore(place) {
    openCollection = place.collection;
    renderCollections();
    // a collection that was deleted since falls back to the list of collections
    show(place.view === 'collection' && !collections.some((c) => c.id === openCollection) ? 'collections' : place.view);
  }

  function show(view) {
    current = view;
    for (const page of document.querySelectorAll('[data-page]')) page.classList.toggle('hidden', page.dataset.page !== view);
    for (const item of document.querySelectorAll('.nav-item')) item.classList.toggle('on', item.dataset.view === (view === 'collection' ? 'collections' : view));
    $('crumb').textContent = NAMES[view];
    if (view === 'settings') renderSettings();
    document.querySelector('#library .main').scrollTop = 0;
  }

  async function refresh() {
    games = await window.api.listGames();
    collections = await window.api.listCollections();
    for (const g of games) progress.set(g.slug, await progressFor(g));
    render();
    return games;
  }

  // ---------- the download queue ----------
  const queue = []; // { key, label, target, opts?, state: 'ready' | 'waiting' | 'running' | 'done' | 'failed', note }
  let running = null;
  let keys = 0;
  const STATE = { ready: 'Ready', waiting: 'Waiting', running: 'Downloading', done: 'Done', failed: 'Failed' };
  const optionsNow = () => ({ tiles: el.tiles.checked, media: el.media.checked, zoomOffset: Number(el.zoom.value) || 0 });

  function renderQueue() {
    el.queue.innerHTML = queue.map((q) => `<li class="${q.state}"><span class="q-name">${esc(q.label)}</span><span class="q-note">${esc(q.note || '')}</span><span class="q-state">${STATE[q.state]}</span>${q.state === 'running' ? '' : `<button type="button" class="link" data-drop="${q.key}" aria-label="Remove">✕</button>`}</li>`).join('');
    el.start.classList.toggle('hidden', !queue.some((q) => q.state === 'ready'));
    el.clear.classList.toggle('hidden', !queue.some((q) => q.state === 'done' || q.state === 'failed'));
    el.cancelBtn.classList.toggle('hidden', !running);
    if (!running) el.stopBtn.classList.add('hidden');
  }

  function enqueue(label, target, opts, state = 'waiting') {
    queue.push({ key: ++keys, label, target, opts, state });
    $('add-card').classList.remove('hidden');
    renderQueue();
    pump();
  }

  async function pump() {
    if (running) return;
    const item = queue.find((q) => q.state === 'waiting');
    if (!item) { renderQueue(); return; }
    running = item;
    item.state = 'running';
    renderQueue();
    el.progress.classList.remove('hidden');
    el.log.innerHTML = '';
    el.fill.style.width = '0%';
    el.cancelBtn.disabled = false;
    el.stopBtn.disabled = false;
    el.stopBtn.textContent = 'Stop tiles at this zoom';
    let lastStage = null;
    const unsubscribe = window.api.onJobProgress((p) => {
      if (p.stage !== lastStage || !Number.isFinite(p.total)) logLine(p.message, p.stage === 'done' ? 'ok' : '');
      else el.log.lastChild.textContent = p.message;
      lastStage = p.stage;
      if (Number.isFinite(p.total) && p.total > 0) el.fill.style.width = `${Math.round((p.done / p.total) * 100)}%`;
      el.stopBtn.classList.toggle('hidden', !(p.stage === 'tiles' && p.canStop));
    });
    try {
      const game = await window.api.addGame(item.target, item.opts);
      item.state = 'done';
      el.fill.style.width = '100%';
      toast(`${game.title} is ready`);
    } catch (err) {
      const msg = ipcMessage(err);
      item.state = 'failed';
      item.note = msg === 'Cancelled' ? 'Cancelled' : msg;
      logLine(msg === 'Cancelled' ? 'Cancelled — anything already downloaded was kept' : `Failed: ${msg}`, 'error');
    } finally {
      unsubscribe();
      running = null;
      await refresh();
      pump();
    }
  }

  async function pick() {
    try {
      const { items, errors } = await window.api.pickHar();
      for (const i of items) {
        // one click for the usual case: while a queue is running, new files just join it
        enqueue(`${i.title} — ${(i.maps[0] && i.maps[0].title) || i.file}`, { har: i.id }, null, running ? 'waiting' : 'ready');
      }
      for (const e of errors) queue.push({ key: ++keys, label: e.file, state: 'failed', note: e.message });
      if (items.length || errors.length) $('add-card').classList.remove('hidden');
      if (running) for (const q of queue) if (q.state === 'waiting' && !q.opts) q.opts = optionsNow();
      renderQueue();
    } catch (err) {
      toast(ipcMessage(err));
    }
  }

  function start() {
    for (const q of queue) if (q.state === 'ready') { q.state = 'waiting'; q.opts = optionsNow(); }
    pump();
  }

  function logLine(text, cls) {
    const li = document.createElement('li');
    li.textContent = text;
    if (cls) li.className = cls;
    el.log.appendChild(li);
    while (el.log.children.length > 60) el.log.removeChild(el.log.firstChild);
    el.log.scrollTop = el.log.scrollHeight;
  }

  // ---------- collection editor ----------
  let editing = null; // { id, cover, newCover, removeCover }
  function editCollection(c) {
    editing = { id: c ? c.id : null, newCover: false, removeCover: false };
    show('collections');
    $('collection-form').classList.remove('hidden');
    $('collection-name').value = c ? c.name : '';
    paintCover(c && c.cover);
    $('collection-games').innerHTML = games.map((g) => `<label class="chk"><input type="checkbox" value="${esc(g.slug)}" ${c && c.games.includes(g.slug) ? 'checked' : ''}> ${esc(g.title)}</label>`).join('') || '<span class="muted">Add a game first.</span>';
    $('collection-name').focus();
  }
  function paintCover(url) {
    $('cover-pick').style.backgroundImage = url ? `url('${url}')` : '';
    $('cover-pick').textContent = url ? '' : 'Choose cover';
    $('cover-pick').setAttribute('aria-label', 'Choose cover picture');
  }

  const mapStore = (mapId) => localforage.createInstance({ name: `game-map-tracker-map-${mapId}` });

  async function progressOf(list) {
    const maps = [];
    for (const g of list) {
      for (const m of g.maps) {
        const s = mapStore(m.id);
        maps.push({ game: g.slug, map: m.slug, mapId: m.id, collected: (await s.getItem('collected')) || {}, notes: (await s.getItem('notes')) || {}, custom: (await s.getItem('custom')) || [] });
      }
    }
    return { app: 'game-map-tracker', kind: 'all', exportedAt: new Date().toISOString(), maps };
  }

  async function exportAll() {
    const payload = await progressOf(games);
    const { maps } = payload;
    const ok = await window.api.exportProgress(JSON.stringify(payload, null, 2), 'uck-mapgenie-progress.json');
    if (ok) toast(`Exported progress for ${maps.length} map${maps.length === 1 ? '' : 's'}`);
  }

  async function importAll() {
    const text = await window.api.importProgress();
    if (!text) return;
    let parsed;
    try { parsed = JSON.parse(text); } catch { toast('That file is not a progress export'); return; }
    const list = parsed && Array.isArray(parsed.maps) ? parsed.maps : (parsed && parsed.mapId ? [parsed] : []);
    if (!list.length) { toast('That file has no progress in it'); return; }
    const touched = await applyProgress(list);
    toast(touched ? `Imported progress for ${touched} map${touched === 1 ? '' : 's'}` : 'None of the maps in that file are installed');
    await refresh();
  }

  /** Add saved progress to the installed maps; returns how many maps it was for. */
  async function applyProgress(list) {
    let touched = 0;
    for (const one of list) {
      const owner = games.find((g) => g.maps.some((m) => m.id === one.mapId));
      const mapMeta = owner && owner.maps.find((m) => m.id === one.mapId);
      if (!mapMeta) continue;
      const s = mapStore(one.mapId);
      const collected = Object.assign((await s.getItem('collected')) || {}, (one.collected && typeof one.collected === 'object') ? one.collected : {});
      const notes = Object.assign((await s.getItem('notes')) || {}, (one.notes && typeof one.notes === 'object') ? one.notes : {});
      const custom = (await s.getItem('custom')) || [];
      for (const c of Array.isArray(one.custom) ? one.custom : []) if (c && c.id && !custom.some((x) => x.id === c.id)) custom.push(c);
      await s.setItem('collected', collected); await s.setItem('notes', notes); await s.setItem('custom', custom);
      window.api.writeBackup(owner.slug, mapMeta.slug, JSON.stringify({ app: 'game-map-tracker', game: owner.slug, map: mapMeta.slug, mapId: one.mapId, savedAt: new Date().toISOString(), collected, notes, custom })).catch(() => {});
      touched++;
    }
    return touched;
  }

  // ---------- full backup ----------
  async function fullJob(work) {
    if (running) { toast('Wait for the downloads to finish'); return; }
    const status = $('backup-status');
    const off = window.api.onJobProgress((p) => { if (p.stage === 'backup') status.textContent = `${p.message} ${Math.round((p.done / Math.max(1, p.total)) * 100)}%`; });
    running = { backup: true };
    try { await work(status); } catch (err) { status.textContent = ipcMessage(err); toast(ipcMessage(err)); } finally { off(); running = null; renderQueue(); pump(); }
  }
  const exportFull = (list, slug) => fullJob(async (status) => {
    status.textContent = 'Choose where to save it…';
    const done = await window.api.exportFull(JSON.stringify(await progressOf(list)), slug);
    status.textContent = done ? `Saved ${MB(done.bytes)}.` : '';
    if (done) toast(`Backup saved (${MB(done.bytes)})`);
  });
  const importFull = () => fullJob(async (status) => {
    const done = await window.api.importFull();
    if (!done) return;
    await refresh();
    if (done.progress) await applyProgress(done.progress.maps || []);
    await refresh();
    status.textContent = `Restored ${plural(done.games, 'game')}${done.collections ? ` and ${plural(done.collections, 'collection')}` : ''}.`;
    toast(status.textContent);
  });

  // ---------- settings ----------
  async function renderSettings() {
    const s = await window.api.getSettings();
    el.gamesDir.textContent = s.gamesDir; el.gamesDir.title = s.gamesDir;
    el.backupsDir.textContent = s.backupsDir; el.backupsDir.title = s.backupsDir;
    el.settingsPanel.querySelector('[data-default="games"]').classList.toggle('hidden', !s.gamesDirCustom);
    el.settingsPanel.querySelector('[data-default="backups"]').classList.toggle('hidden', !s.backupsDirCustom);
  }
  async function applySettings(change) {
    el.settingsStatus.textContent = el.settingsMove.checked ? 'Moving files… this can take a while for large folders.' : 'Saving…';
    try {
      await window.api.applySettings({ ...change, move: el.settingsMove.checked });
      el.settingsStatus.textContent = '';
      toast('Settings saved');
      await renderSettings();
      await refresh();
    } catch (err) {
      el.settingsStatus.textContent = '';
      toast(ipcMessage(err));
    }
  }

  async function cardClick(e) {
    const card = e.target.closest('.gcard');
    if (!card) return;
    const art = e.target.closest('[data-cover]');
    if (art && !e.target.closest('details.menu')) { onOpen(card.dataset.source, card.dataset.game, art.dataset.cover); return; }
    const btn = e.target.closest('button');
    if (!btn) return;
    for (const d of document.querySelectorAll('details.menu[open]')) d.open = false;
    const slug = card.dataset.game;
    const g = bySlug(slug);
    if (!g) return;
    const saved = g.importOptions || { tiles: true, media: true };
    if (btn.dataset.export) { show('settings'); exportFull([g], slug); }
    else if (btn.dataset.open) onOpen(card.dataset.source, slug, btn.dataset.open);
    else if (btn.dataset.update) {
      show('games');
      enqueue(`${g.title} — missing files`, { slug }, { ...saved, zoomOffset: 0, maps: g.maps.map((m) => m.slug) });
    } else if (btn.dataset.detail) {
      show('games');
      enqueue(`${g.title} — more detail`, { slug }, { ...saved, tiles: true, zoomOffset: 0, maps: [btn.dataset.detail] });
    } else if (running && (btn.dataset.clean || btn.dataset.wipe || btn.dataset.remove)) {
      toast('Wait for the downloads to finish');
    } else if (btn.dataset.clean) {
      const what = btn.dataset.clean;
      if (!window.confirm(`Delete the downloaded ${what === 'tiles' ? 'map tiles' : 'screenshots'} of ${g.title}? Your progress and the map data stay.`)) return;
      try { const r = await window.api.cleanGame(slug, what); toast(`Freed ${MB(r.freed)}`); } catch (err) { toast(ipcMessage(err)); }
      await refresh();
    } else if (btn.dataset.wipe) {
      try {
        const ids = g.maps.map((m) => m.id); // the progress databases are named after them
        if (await window.api.wipeGame(slug)) {
          for (const id of ids) await localforage.createInstance({ name: `game-map-tracker-map-${id}` }).clear();
          toast('Game and progress deleted');
        }
      } catch (err) { toast(ipcMessage(err)); }
      await refresh();
    } else if (btn.dataset.remove) {
      if (!window.confirm(`Remove ${g.title} and its downloads? Your collected progress is kept.`)) return;
      try { await window.api.removeGame(slug); toast('Game removed'); } catch (err) { toast(ipcMessage(err)); }
      await refresh();
    }
  }

  function setMode(list) {
    $('library').classList.toggle('as-list', list);
    el.mode.textContent = list ? '▦ Grid view' : '☰ List view';
    localStorage.setItem('library-view', list ? 'list' : 'grid');
  }

  function init(opts) {
    onOpen = opts.onOpen || onOpen;
    moved = () => opts.onMove({ view: current, collection: current === 'collection' ? openCollection : null });
    document.querySelector('#library').addEventListener('keydown', (e) => {
      const art = e.target.closest('[data-cover]');
      if (art && e.target === art && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); art.click(); }
    });
    document.querySelector('#library').addEventListener('click', (e) => {
      const view = e.target.closest('[data-view]');
      if (view) { show(view.dataset.view); moved(); }
    });
    el.settingsPanel.addEventListener('click', async (e) => {
      const choose = e.target.closest('[data-choose]');
      const useDefault = e.target.closest('[data-default]');
      if (choose) {
        const kind = choose.dataset.choose;
        const folder = await window.api.chooseFolder(kind);
        if (folder) applySettings(kind === 'games' ? { gamesDir: folder } : { backupsDir: folder });
      } else if (useDefault) {
        applySettings(useDefault.dataset.default === 'games' ? { gamesDir: null } : { backupsDir: null });
      }
    });
    $('full-card').classList.toggle('hidden', !window.api.exportFull);
    $('export-full').addEventListener('click', () => exportFull(games, null));
    $('import-full').addEventListener('click', importFull);
    $('export-all').addEventListener('click', () => exportAll().catch((err) => toast(ipcMessage(err))));
    $('import-all').addEventListener('click', () => importAll().catch((err) => toast(ipcMessage(err))));
    $('wipe-all').addEventListener('click', async () => {
      if (running) { toast('Wait for the downloads to finish'); return; }
      try { await window.api.wipeAll(); } catch (err) { toast(ipcMessage(err)); }
    });
    $('add-open').addEventListener('click', () => { $('add-card').classList.remove('hidden'); pick(); });
    el.add.addEventListener('click', pick);
    $('add-close').addEventListener('click', () => $('add-card').classList.add('hidden')); // downloads carry on
    el.start.addEventListener('click', start);
    el.clear.addEventListener('click', () => { for (let i = queue.length - 1; i >= 0; i--) if (queue[i].state === 'done' || queue[i].state === 'failed') queue.splice(i, 1); renderQueue(); });
    el.queue.addEventListener('click', (e) => {
      const drop = e.target.closest('[data-drop]');
      if (!drop) return;
      queue.splice(queue.findIndex((q) => q.key === Number(drop.dataset.drop)), 1);
      renderQueue();
    });
    el.cancelBtn.addEventListener('click', () => { el.cancelBtn.disabled = true; window.api.cancelJob().catch(() => {}); });
    el.stopBtn.addEventListener('click', () => { el.stopBtn.disabled = true; el.stopBtn.textContent = 'Stopping after this zoom…'; window.api.stopTiles().catch(() => {}); });
    el.search.addEventListener('input', render);
    el.sort.addEventListener('change', render);
    el.mode.addEventListener('click', () => setMode(!$('library').classList.contains('as-list')));
    el.list.addEventListener('click', cardClick);
    $('collection-members').addEventListener('click', cardClick);
    document.addEventListener('click', (e) => {
      const keep = e.target.closest('details.menu');
      for (const d of document.querySelectorAll('details.menu[open]')) if (d !== keep) d.open = false;
    });

    $('new-collection').addEventListener('click', () => editCollection(null));
    $('collection-cancel').addEventListener('click', () => $('collection-form').classList.add('hidden'));
    $('cover-pick').addEventListener('click', async () => {
      try {
        const url = await window.api.pickCover();
        if (url) { editing.newCover = true; editing.removeCover = false; paintCover(url); }
      } catch (err) { toast(ipcMessage(err)); }
    });
    $('cover-remove').addEventListener('click', () => { editing.newCover = false; editing.removeCover = true; paintCover(null); });
    $('collection-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await window.api.saveCollection({ ...editing, name: $('collection-name').value, games: [...$('collection-games').querySelectorAll('input:checked')].map((i) => i.value) });
        $('collection-form').classList.add('hidden');
        await refresh();
      } catch (err) { toast(ipcMessage(err)); }
    });
    $('collection-list').addEventListener('click', (e) => {
      const card = e.target.closest('[data-collection]');
      if (!card) return;
      openCollection = card.dataset.collection;
      renderCollections();
      show('collection');
      moved();
    });
    $('collection-edit').addEventListener('click', () => editCollection(collections.find((c) => c.id === openCollection)));
    $('collection-delete').addEventListener('click', async () => {
      const c = collections.find((x) => x.id === openCollection);
      if (c && await window.api.deleteCollection(c.id, c.name)) { openCollection = null; await refresh(); show('collections'); }
    });
    setMode(localStorage.getItem('library-view') === 'list');
    show('games');
  }

  return { init, refresh, restore, toast };
})();
