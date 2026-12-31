'use strict';
/**
 * The game library: lists installed games, looks up and adds a game from its map page (data,
 * icons, tiles, screenshots) and removes games. Used by the app's main process and by
 * scripts/add-game.js.
 *
 * On disk:
 *   <games dir>/<game slug>/game.json                 title, source link, maps, import options
 *   <games dir>/<game slug>/markers/                  marker icon sprite (markers.json + png, @2x variants)
 *   <games dir>/<game slug>/maps/<map slug>/markers.json
 *   <games dir>/<game slug>/maps/<map slug>/tiles/    {z}/{y}/{x}.jpg + blank.jpg + manifest.json
 *   <games dir>/<game slug>/maps/<map slug>/media/    location screenshots
 */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { readHar } = require('./har');
const { saveTheme } = require('./theme');
const { buildMapData } = require('./build-markers');
const { downloadTiles, readManifest } = require('./tiles');
const { downloadMedia } = require('./media');
const { fetchBuffer } = require('./net');
const log = require('./log');

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Total size of a folder in bytes (0 when missing). */
function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) { try { total += fs.statSync(p).size; } catch { /* vanished */ } }
    }
  };
  walk(dir);
  return total;
}

/** The offline tile folders of a map: one per look. */
function tileDirs(mapDir) {
  try { return fs.readdirSync(mapDir).filter((n) => n === 'tiles' || n.startsWith('tiles-')).map((n) => path.join(mapDir, n)); } catch { return []; }
}
function tileStatusOf(dir) {
  const manifest = readManifest(dir);
  return manifest && manifest.maxZoom
    ? { available: true, minZoom: manifest.minZoom, maxZoom: manifest.maxZoom, extension: manifest.extension || 'jpg', nonBlank: Object.fromEntries(Object.entries(manifest.zooms).map(([z, v]) => [z, v.nonBlank || []])) }
    : { available: false };
}

// Walking every tile and screenshot on each library refresh is slow (thousands of files, slower
// still inside a packaged build), so sizes are cached per game and refreshed only when the
// downloaded files change (add, update, clean).
function computeSizes(gameDir, maps) {
  const sizes = { tiles: 0, media: 0 };
  for (const m of maps || []) {
    for (const d of tileDirs(path.join(gameDir, 'maps', m.slug))) sizes.tiles += dirSize(d);
    sizes.media += dirSize(path.join(gameDir, 'maps', m.slug, 'media'));
  }
  try { fs.writeFileSync(path.join(gameDir, 'sizes.json'), JSON.stringify({ ...sizes, computedAt: new Date().toISOString() })); } catch { /* read-only bundled game */ }
  return sizes;
}
function cachedSizes(gameDir, maps) {
  try {
    const s = readJson(path.join(gameDir, 'sizes.json'));
    if (Number.isFinite(s.tiles) && Number.isFinite(s.media)) return { tiles: s.tiles, media: s.media };
  } catch { /* not computed yet */ }
  return computeSizes(gameDir, maps);
}

function mapStatus(dir) {
  const manifest = readManifest(path.join(dir, 'tiles'));
  const mediaDir = path.join(dir, 'media');
  return {
    ready: fs.existsSync(path.join(dir, 'markers.json')),
    tiles: manifest && manifest.maxZoom
      ? { available: true, minZoom: manifest.minZoom, maxZoom: manifest.maxZoom, nativeMaxZoom: manifest.nativeMaxZoom || null, bytes: Object.values(manifest.zooms || {}).reduce((s, v) => s + (v.bytes || 0), 0) }
      : { available: false },
    mediaCount: fs.existsSync(mediaDir) ? fs.readdirSync(mediaDir).length : 0,
  };
}

const MB = (bytes) => `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB`;

/** Prefer a logo-style image for the card; fall back to the page's preview picture. */
async function downloadCover(gameDir, page, signal, fetch) {
  // Pages saved by 3.0 and 4.0 kept the wrong logo: the large one sits next to the preview picture.
  const sibling = page.cover && /\/preview\.\w+$/.test(page.cover) ? page.cover.replace(/preview\.\w+$/, 'logo-512.png') : null;
  for (const [kind, url] of [['logo', sibling], ['logo', page.logo], ['image', page.cover]]) {
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const ext = (url.match(/\.(png|jpe?g|webp)(?:[?#]|$)/i) || [null, 'png'])[1].toLowerCase().replace('jpeg', 'jpg');
    try {
      const buf = await fetch(url, { signal });
      if (!buf || buf.length < 1000) continue;
      const file = `cover.${ext}`;
      for (const old of ['cover.png', 'cover.jpg', 'cover.webp']) if (old !== file) fs.rmSync(path.join(gameDir, old), { force: true });
      fs.writeFileSync(path.join(gameDir, file), buf);
      return { file, kind };
    } catch (err) {
      if (err.name === 'CancelledError') throw err;
    }
  }
  return null;
}

/** Compare a freshly built map against the one on disk. */
function diffMaps(prevFile, data) {
  if (!fs.existsSync(prevFile)) return null;
  try {
    const prev = new Map(readJson(prevFile).markers.map((m) => [m.id, m.title]));
    let added = 0;
    let renamed = 0;
    for (const m of data.markers) { if (!prev.has(m.id)) added++; else if (prev.get(m.id) !== m.title) renamed++; }
    const ids = new Set(data.markers.map((m) => m.id));
    let removed = 0;
    for (const id of prev.keys()) if (!ids.has(id)) removed++;
    return { added, removed, renamed };
  } catch { return null; }
}
const diffText = (d) => (d ? (d.added || d.removed || d.renamed ? `${d.added} new, ${d.removed} removed, ${d.renamed} renamed` : 'no changes') : 'first import');

function listGames() {
  const games = [];
  for (const { source: src, dir } of paths.gamesDirs()) {
    if (!fs.existsSync(dir)) continue;
    for (const slug of fs.readdirSync(dir)) {
      if (!paths.SLUG_RE.test(slug) || games.some((g) => g.slug === slug)) continue; // user copy wins over bundled
      const file = path.join(dir, slug, 'game.json');
      if (!fs.existsSync(file)) continue;
      let game;
      try { game = readJson(file); } catch { continue; }
      const maps = (game.maps || []).map((m) => ({ ...m, ...mapStatus(path.join(dir, slug, 'maps', m.slug)) }));
      const sizes = cachedSizes(path.join(dir, slug), maps);
      games.push({ source: src, slug, title: game.title || slug, sourceUrl: game.source, addedAt: game.addedAt, importOptions: game.importOptions || null, cover: game.cover || null, coverKind: game.coverKind || 'image', sizes, maps });
    }
  }
  return games.sort((a, b) => a.title.localeCompare(b.title));
}

function loadMap(src, gameSlug, mapSlug) {
  const gameDir = paths.gameDir(src, gameSlug);
  const dir = paths.mapDir(src, gameSlug, mapSlug);
  const game = readJson(path.join(gameDir, 'game.json'));
  const data = readJson(path.join(dir, 'markers.json'));
  const frames = readJson(path.join(gameDir, data.icons.frames));
  const mediaDir = path.join(dir, 'media');
  const sets = data.map.tiles.sets || [{ ...data.map.tiles, name: 'Map', dir: 'tiles' }];
  let theme = null;
  try { theme = readJson(path.join(gameDir, 'theme', 'theme.json')); } catch { /* imported without one */ }
  return {
    baseUrl: `gamemap://${src}/${gameSlug}`,
    game: {
      slug: gameSlug, title: game.title, sourceUrl: game.source,
      maps: (game.maps || []).map((m) => ({ ...m, ...mapStatus(path.join(gameDir, 'maps', m.slug)) })),
    },
    data,
    frames,
    theme,
    tileSets: sets.map((set) => ({ ...set, status: tileStatusOf(path.join(dir, set.dir)) })),
    mediaFiles: fs.existsSync(mediaDir) ? fs.readdirSync(mediaDir) : [],
  };
}

function removeGame(gameSlug) {
  const dir = paths.gameDir('user', gameSlug);
  if (!fs.existsSync(path.join(dir, 'game.json'))) throw new Error(`"${gameSlug}" is not an installed game`);
  fs.rmSync(dir, { recursive: true, force: true });
  log.info('game removed', { game: gameSlug });
  return true;
}

/** Delete a game's downloaded tiles or screenshots to free space; data and progress stay. */
function cleanGame(gameSlug, what) {
  if (what !== 'tiles' && what !== 'media') throw new Error(`Nothing to clean called "${what}"`);
  const dir = paths.gameDir('user', gameSlug);
  const game = readJson(path.join(dir, 'game.json'));
  let freed = 0;
  for (const m of game.maps || []) {
    const mapDir = path.join(dir, 'maps', m.slug);
    for (const target of what === 'tiles' ? tileDirs(mapDir) : [path.join(mapDir, what)]) {
      freed += dirSize(target);
      fs.rmSync(target, { recursive: true, force: true });
    }
  }
  if (game.importOptions) {
    game.importOptions[what] = false;
    fs.writeFileSync(path.join(dir, 'game.json'), JSON.stringify(game, null, 2));
  }
  computeSizes(dir, game.maps);
  log.info('game cleaned', { game: gameSlug, what, freed });
  return { freed };
}

async function downloadSprite(gameDir, page, signal, fetch) {
  const dir = path.join(gameDir, 'markers');
  fs.mkdirSync(dir, { recursive: true });
  const base = page.spriteBaseUrl;
  if (!base) throw new Error('Could not find the marker icon sprite on the map page');
  if (base.includes('/icon-set/')) {
    // Newer maps ship an "atlas" sheet: convert it to the markers.json layout (1x units).
    const atlas = JSON.parse((await fetch(`${base}atlas@2x.json`, { signal })).toString('utf8'));
    const frames = {};
    // "g.<icon>.<variant>" is a bare symbol, "m.<icon>.<hash>" a complete map pin: the pin wins where a map has one.
    for (const kind of ['g', 'm']) {
      for (const [key, f] of Object.entries(atlas)) {
        const type = key.slice(0, key.indexOf('.'));
        const name = key.slice(key.indexOf('.') + 1, key.lastIndexOf('.'));
        if (type !== kind) continue;
        const r = f.pixelRatio || 2;
        const bare = frames[name]; // where the pin replaces a bare symbol, the sidebar can still use the symbol
        frames[name] = { x: f.x / r, y: f.y / r, width: f.width / r, height: f.height / r, center: kind === 'g' };
        if (kind === 'm' && bare && bare.center) frames[name].glyph = { x: bare.x, y: bare.y, width: bare.width, height: bare.height };
      }
    }
    if (frames['@default'] && !frames.miscellaneous) frames.miscellaneous = frames['@default'];
    fs.writeFileSync(path.join(dir, 'markers.json'), JSON.stringify(frames));
    fs.writeFileSync(path.join(dir, 'markers@2x.png'), await fetch(`${base}atlas@2x.png`, { signal }));
    return { sheet: 'markers/markers@2x.png', sheetScale: 2, frames: 'markers/markers.json' };
  }
  const got = {};
  for (const file of ['markers.json', 'markers.png', 'markers@2x.json', 'markers@2x.png']) {
    try {
      const buf = await fetch(`${base}${file}`, { signal });
      if (buf) { fs.writeFileSync(path.join(dir, file), buf); got[file] = true; }
    } catch (err) {
      if (err.name === 'CancelledError') throw err;
    }
  }
  if (!got['markers.json'] || !(got['markers.png'] || got['markers@2x.png'])) throw new Error('Could not download the marker icon sprite');
  return got['markers@2x.png']
    ? { sheet: 'markers/markers@2x.png', sheetScale: 2, frames: 'markers/markers.json' }
    : { sheet: 'markers/markers.png', sheetScale: 1, frames: 'markers/markers.json' };
}

const cleanTitle = (t) => String(t || '').replace(/\s*\|[^|]*$/, '').replace(/\s*(Interactive\s+)?Map\s*$/i, '').trim();

/** Point category icons whose name is spelled differently at their frame; return those with no icon at all. */
function matchIcons(gameDir, built) {
  const file = path.join(gameDir, 'markers', 'markers.json');
  const frames = readJson(file);
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const byNorm = new Map(Object.keys(frames).map((k) => [norm(k), k]));
  const missing = new Set();
  for (const b of built) {
    for (const c of b.data.categories) {
      if (frames[c.icon]) continue;
      const k = byNorm.get(norm(c.icon)) || byNorm.get(norm(c.title));
      if (k) frames[c.icon] = frames[k]; else missing.add(c.title);
    }
  }
  fs.writeFileSync(file, JSON.stringify(frames));
  return [...missing];
}

/** A HAR file path, or { slug } for a game whose page data was saved when it was imported. */
function sourcesFor(input, wanted) {
  if (typeof input === 'string') {
    const har = readHar(input);
    return { ...har, pages: [{ page: har.page, pageUrl: har.pageUrl }] };
  }
  const gameDir = paths.gameDir('user', input.slug);
  const game = readJson(path.join(gameDir, 'game.json'));
  const pages = (game.maps || []).filter((m) => !wanted || wanted.includes(m.slug)).map((m) => {
    const file = path.join(gameDir, 'maps', m.slug, 'page.json');
    if (!fs.existsSync(file)) throw new Error(`Import the HAR file of "${m.title}" again — this game was added by an older version`);
    return readJson(file);
  });
  if (!pages.length) throw new Error('None of the requested maps exist for this game');
  const { site, gameSlug, root } = pages[0];
  return { site, gameSlug, root, pages, files: new Map() };
}

const mapsOf = (page) => (page.mapData.maps && page.mapData.maps.length ? page.mapData.maps : [page.mapData.map])
  .map((m) => ({ id: m.id, slug: m.slug, title: m.title }));
const titleOf = (page, gameSlug) => (page.game && page.game.title) || cleanTitle(page.title) || gameSlug;

/** Find out what a HAR file holds before adding it. */
async function lookupGame(input) {
  const { gameSlug, pages } = sourcesFor(input);
  const { page } = pages[0];
  const installed = fs.existsSync(path.join(paths.gameDir('user', gameSlug), 'game.json'));
  return { gameSlug, title: titleOf(page, gameSlug), maps: mapsOf(page).filter((m) => m.slug === page.mapData.map.slug), installed };
}

/**
 * Add (or refresh) a game.
 * @param {string} input   HAR file path, or { slug } to download an installed game's files again
 * @param {object} [opts]  { tiles: true, media: true, maps: null | ['slug'], zoomOffset: 0, dest: 'user', shouldStop }
 *                         zoomOffset: how many zoom levels below full detail to stop tile downloads at
 *                         shouldStop: () => boolean, polled between zoom levels to end tile downloads early
 * @param {(p: {stage:string, message:string, done?:number, total?:number}) => void} [onProgress]
 * @param {AbortSignal} [signal]
 */
async function addGame(input, opts = {}, onProgress = () => {}, signal) {
  const started = Date.now();
  try {
    const result = await addGameInner(input, opts, onProgress, signal);
    log.info('game added', { input, maps: result.maps.length, seconds: Math.round((Date.now() - started) / 1000) });
    return result;
  } catch (err) {
    if (err.name === 'CancelledError' || err.message === 'Cancelled') log.info('add cancelled', { input });
    else log.error('add failed', { input, message: err.message, stack: err.stack });
    throw err;
  }
}

async function addGameInner(input, opts, onProgress, signal) {
  const { tiles = true, media = true, maps = null, zoomOffset = 0, dest = 'user', shouldStop = () => false } = opts;
  const report = (stage, message, extra = {}) => onProgress({ stage, message, ...extra });

  report('read', 'Reading the map data…');
  const { site, gameSlug, root, pages, files } = sourcesFor(input, maps);
  const first = pages[0].page;
  const gameTitle = titleOf(first, gameSlug);
  // Assets come out of the HAR when it holds them, and from the site otherwise.
  const fetch = async (url, o) => files.get(String(url).replace(/[?#].*$/, '')) || fetchBuffer(url, o);

  const gameDir = paths.gameDir(dest, gameSlug);
  fs.mkdirSync(gameDir, { recursive: true });
  const gameFile = path.join(gameDir, 'game.json');
  const previous = fs.existsSync(gameFile) ? readJson(gameFile) : null;
  const built = [];
  for (const { page, pageUrl } of pages) {
    const data = buildMapData(page, { gameSlug, gameTitle, pageUrl });
    if (!data.markers.length) continue;
    const dir = path.join(gameDir, 'maps', data.map.slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify({ site, gameSlug, root, pageUrl, page }));
    built.push({ dir, data, meta: { id: data.map.id, slug: data.map.slug, title: data.map.title, markerCount: data.markers.length, nativeMaxZoom: data.map.tiles.nativeMaxZoom } });
    const diff = diffMaps(path.join(dir, 'markers.json'), data);
    report('read', `${data.map.title}: ${data.markers.length} locations in ${data.categories.length} categories${diff ? ` — ${diffText(diff)}` : ''}`);
  }
  if (!built.length) throw new Error('This map has no locations');

  report('sprite', 'Downloading marker icons…');
  const icons = await downloadSprite(gameDir, first, signal, fetch);
  const missing = matchIcons(gameDir, built);
  if (missing.length) {
    log.warn('categories without an icon', { game: gameSlug, missing });
    report('sprite', `${missing.length} categories have no icon of their own: ${missing.join(', ')}`);
  }
  for (const b of built) {
    b.data.icons = icons;
    fs.writeFileSync(path.join(b.dir, 'markers.json'), JSON.stringify(b.data));
  }
  report('sprite', 'Downloading the cover image…');
  const cover = await downloadCover(gameDir, first, signal, fetch);
  if (first.themeUrl) {
    report('sprite', 'Saving the look of the game…');
    try { await saveTheme(gameDir, first.themeUrl, first.logo, fetch, signal); } catch (err) {
      if (err.name === 'CancelledError') throw err;
      log.warn('theme not saved', { game: gameSlug, error: err.message });
      report('sprite', 'The game\'s own sidebar could not be saved; the classic one is used');
    }
  }
  // Keep the maps of this game that were imported earlier.
  const allMaps = [...((previous && previous.maps) || []).filter((m) => !built.some((b) => b.meta.slug === m.slug)), ...built.map((b) => b.meta)];
  const gameJson = {
    slug: gameSlug,
    title: gameTitle,
    source: root ? `${site}/` : `${site}/${gameSlug}`,
    cover: cover ? cover.file : null,
    coverKind: cover ? cover.kind : null,
    addedAt: (previous && previous.addedAt) || new Date().toISOString(),
    importOptions: { tiles, media, zoomOffset, maps: allMaps.map((m) => m.slug) },
    maps: allMaps,
  };
  fs.writeFileSync(path.join(gameDir, 'game.json'), JSON.stringify(gameJson, null, 2));

  if (tiles) {
    for (const b of built) {
      for (const [i, set] of b.data.map.tiles.sets.entries()) {
        const label = `${b.meta.title} (${set.name})`;
        const maxZoom = Math.max(set.minZoom, set.nativeMaxZoom - Math.max(0, Number(zoomOffset) || 0));
        report('tiles', `${label}: downloading map tiles…`);
        let sizeNote = '';
        try {
          await downloadTiles({
            dir: path.join(b.dir, set.dir), tiles: set, maxZoom, signal, shouldStop,
            onProgress: (p) => {
              if (p.levelDone) { sizeNote = ` · ${MB(p.downloadedBytes)} so far`; return; }
              report('tiles', `${label}: tiles, zoom ${p.zoom} of ${set.nativeMaxZoom} — ${p.done}/${p.total}${sizeNote}`, { done: p.done, total: p.total, zoom: p.zoom, canStop: p.zoom > set.minZoom });
            },
          });
        } catch (err) {
          // A missing extra look must not undo the whole import.
          if (err.name === 'CancelledError' || i === 0) throw err;
          report('tiles', `${label}: could not be downloaded (${err.message})`);
        }
        if (shouldStop()) report('tiles', `${label}: stopped early — the map works at the detail downloaded so far`);
      }
    }
  }
  if (media) {
    for (const b of built) {
      report('media', `${b.meta.title}: downloading screenshots…`);
      await downloadMedia({
        dir: path.join(b.dir, 'media'), markers: b.data.markers, signal,
        onProgress: (p) => report('media', `${b.meta.title}: screenshots ${p.done}/${p.total} (${(p.bytes / 1048576).toFixed(1)} MB)`, { done: p.done, total: p.total }),
      });
    }
  }
  computeSizes(gameDir, gameJson.maps);
  report('done', `Added ${gameTitle}: ${built.length} map${built.length === 1 ? '' : 's'}, ${built.reduce((s, b) => s + b.meta.markerCount, 0)} locations`);
  return gameJson;
}

module.exports = { listGames, loadMap, lookupGame, addGame, removeGame, cleanGame, dirSize };
