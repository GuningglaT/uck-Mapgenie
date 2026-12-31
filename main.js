'use strict';
/**
 * Electron main process: window, menu, the gamemap:// protocol that serves game assets from
 * the user-data folder, the IPC the sandboxed renderer uses and the HAR import.
 */
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, protocol, net, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const paths = require('./lib/paths'); // sets the app name (user-data folder) — keep it first
const settings = require('./lib/settings');
const collections = require('./lib/collections');
const archive = require('./lib/archive');
const library = require('./lib/library');
const log = require('./lib/log');

const isHttpUrl = (url) => typeof url === 'string' && /^https?:\/\//i.test(url);
// English everywhere, whatever the Windows display language: Chromium's own text (edit menus,
// form messages).
app.commandLine.appendSwitch('lang', 'en-US');
// Draw the map on the graphics card even where Chromium is wary of the Linux driver.
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
// Started from a terminal or launcher that has since closed, writing a log line must not crash the app.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});

// gamemap://<source>/<game slug>/<relative path>  ->  file inside that games folder
protocol.registerSchemesAsPrivileged([{ scheme: 'gamemap', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

function registerGameProtocol() {
  protocol.handle('gamemap', async (request) => {
    try {
      const url = new URL(request.url);
      const root = paths.sourceDir(url.hostname);
      const file = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
      if (!file.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return new Response('Not found', { status: 404 });
      const res = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(res.headers);
      headers.set('access-control-allow-origin', '*');
      return new Response(res.body, { status: res.status, headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

let mainWindow = null;
const send = (channel, payload) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload); };

// Remember the window size and position between runs (settings.json "window").
function savedBounds() {
  const w = settings.load().window;
  if (!w || !Number.isFinite(w.width) || !Number.isFinite(w.height)) return null;
  const area = screen.getDisplayMatching({ x: w.x || 0, y: w.y || 0, width: w.width, height: w.height }).workArea;
  const width = Math.min(Math.max(960, w.width), area.width);
  const height = Math.min(Math.max(600, w.height), area.height);
  const onScreen = Number.isFinite(w.x) && Number.isFinite(w.y) && w.x >= area.x - 50 && w.y >= area.y - 50 && w.x < area.x + area.width - 100 && w.y < area.y + area.height - 100;
  return { width, height, ...(onScreen ? { x: w.x, y: w.y } : {}), maximized: !!w.maximized };
}
function rememberBounds(win) {
  if (win.isDestroyed()) return;
  const b = win.getNormalBounds();
  settings.set({ window: { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() } });
}

// The window title always ends with the version: "uck Mapgenie 2.6.2", or "<game> — <map> · uck Mapgenie 2.6.2".
const windowTitle = (pageTitle) => {
  const base = `uck Mapgenie ${app.getVersion()}`;
  return pageTitle && pageTitle !== 'uck Mapgenie' ? `${pageTitle} · ${base}` : base;
};

function createWindow() {
  const saved = savedBounds();
  mainWindow = new BrowserWindow({
    width: saved ? saved.width : 1440,
    height: saved ? saved.height : 900,
    ...(saved && saved.x !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: 960,
    minHeight: 600,
    title: windowTitle(),
    backgroundColor: '#0b0f14',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.on('page-title-updated', (event, title) => {
    event.preventDefault();
    mainWindow.setTitle(windowTitle(title));
  });
  // A dead page leaves a blank window; say so (and log it) instead.
  mainWindow.webContents.on('render-process-gone', async (event, details) => {
    log.error('window page crashed', { reason: details.reason, exitCode: details.exitCode, electron: process.versions.electron });
    const win = mainWindow;
    if (!win || win.isDestroyed()) return;
    const { response } = await dialog.showMessageBox(win, {
      type: 'error',
      title: 'uck Mapgenie',
      message: 'The window stopped working',
      detail: `Reason: ${details.reason} (code ${details.exitCode}). Details are in app.log (Help → Show log folder).`,
      buttons: ['Reload', 'Quit'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0 && !win.isDestroyed()) win.webContents.reload();
    else app.quit();
  });
  if (saved && saved.maximized) mainWindow.maximize();
  let boundsTimer = null;
  const onBoundsChange = () => { clearTimeout(boundsTimer); boundsTimer = setTimeout(() => rememberBounds(mainWindow), 400); };
  mainWindow.on('resize', onBoundsChange);
  mainWindow.on('move', onBoundsChange);
  mainWindow.on('close', () => { clearTimeout(boundsTimer); rememberBounds(mainWindow); });
  mainWindow.on('closed', () => { mainWindow = null; });
  return mainWindow;
}

function buildMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Game library', accelerator: 'CmdOrCtrl+L', click: () => send('menu', 'library') },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Show game data folder', click: () => { fs.mkdirSync(paths.userGamesDir(), { recursive: true }); shell.openPath(paths.userGamesDir()); } },
        { label: 'Show progress backups folder', click: () => { fs.mkdirSync(paths.backupsDir(), { recursive: true }); shell.openPath(paths.backupsDir()); } },
        { label: 'Show log folder', click: () => { fs.mkdirSync(log.logDir(), { recursive: true }); shell.openPath(log.logDir()); } },
        { type: 'separator' },

      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}


// ---------- settings ----------
function settingsInfo() {
  return {
    gamesDir: paths.userGamesDir(), defaultGamesDir: paths.defaultGamesDir(), gamesDirCustom: !!settings.load().gamesDir,
    backupsDir: paths.backupsDir(), defaultBackupsDir: paths.defaultBackupsDir(), backupsDirCustom: !!settings.load().backupsDir,
    logDir: log.logDir(),
  };
}
const isInside = (child, parent) => { const rel = path.relative(parent, child); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

async function moveFolder(from, to) {
  if (path.resolve(from) === path.resolve(to)) return;
  if (isInside(to, from)) throw new Error('The new folder cannot be inside the current one');
  fs.mkdirSync(to, { recursive: true });
  if (!fs.existsSync(from)) return;
  try {
    for (const entry of fs.readdirSync(from)) fs.renameSync(path.join(from, entry), path.join(to, entry)); // same disk: instant
  } catch {
    await fs.promises.cp(from, to, { recursive: true, force: true }); // other disk: copy, then remove
    fs.rmSync(from, { recursive: true, force: true });
  }
  if (fs.existsSync(from) && fs.readdirSync(from).length === 0) fs.rmdirSync(from);
}

ipcMain.handle('settings:get', () => settingsInfo());
ipcMain.handle('settings:choose-folder', async (event, kind) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: kind === 'backups' ? 'Choose the folder for progress backups' : 'Choose the folder for game data',
    properties: ['openDirectory', 'createDirectory'],
  });
  return canceled || !filePaths.length ? null : filePaths[0];
});
/** Apply folder changes. { gamesDir?: string|null, backupsDir?: string|null, move?: boolean } — null means default. */
ipcMain.handle('settings:apply', async (event, change) => {
  if (job) throw new Error('Wait for the current download to finish first');
  const c = change || {};
  if ('gamesDir' in c) {
    const target = c.gamesDir ? path.resolve(String(c.gamesDir)) : paths.defaultGamesDir();
    const current = paths.userGamesDir();
    if (isInside(target, __dirname)) throw new Error('Pick a folder outside the application itself');
    if (c.move !== false) await moveFolder(current, target);
    settings.set({ gamesDir: c.gamesDir ? target : null });
    log.info('games folder changed', { from: current, to: target, moved: c.move !== false });
  }
  if ('backupsDir' in c) {
    const target = c.backupsDir ? path.resolve(String(c.backupsDir)) : paths.defaultBackupsDir();
    const current = paths.backupsDir();
    if (c.move !== false) await moveFolder(current, target);
    settings.set({ backupsDir: c.backupsDir ? target : null });
    log.info('backups folder changed', { from: current, to: target });
  }
  return settingsInfo();
});
ipcMain.handle('library:clean', (event, slug, what) => library.cleanGame(paths.assertSlug(slug, 'game slug'), String(what)));

// ---------- IPC ----------
ipcMain.handle('app:info', () => ({ version: app.getVersion() }));
ipcMain.handle('library:list', () => library.listGames());

let job = null; // one lookup or add at a time: { controller, stopTiles }
async function runJob(event, fn) {
  if (job) throw new Error('Another download is running — wait for it to finish or cancel it');
  job = { controller: new AbortController(), stopTiles: false };
  const current = job;
  const sender = event.sender;
  const onProgress = (p) => { if (!sender.isDestroyed()) sender.send('library:progress', p); };
  try {
    return await fn(onProgress, current.controller.signal, () => current.stopTiles);
  } finally {
    job = null;
  }
}
const cleanOpts = (opts) => ({
  tiles: !(opts && opts.tiles === false),
  media: !(opts && opts.media === false),
  maps: opts && Array.isArray(opts.maps) ? opts.maps.filter((s) => paths.SLUG_RE.test(String(s))) : null,
  zoomOffset: opts && Number.isFinite(Number(opts.zoomOffset)) ? Math.max(0, Math.min(4, Number(opts.zoomOffset))) : 0,
});
// Only HAR files picked in this dialog can be imported; the page refers to them by number.
const pickedHars = new Map();
let harCount = 0;
ipcMain.handle('library:pick', async (event) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    title: 'Choose one or more HAR files',
    filters: [{ name: 'HAR', extensions: ['har'] }],
    properties: ['openFile', 'multiSelections'],
  });
  const items = [];
  const errors = [];
  for (const file of canceled ? [] : filePaths) {
    try {
      const info = await library.lookupGame(file);
      harCount += 1;
      pickedHars.set(harCount, file);
      items.push({ id: harCount, file: path.basename(file), ...info });
    } catch (err) {
      errors.push({ file: path.basename(file), message: err.message });
    }
  }
  return { items, errors };
});
ipcMain.handle('library:add', (event, target, opts) => runJob(event, (onProgress, signal, shouldStop) => {
  const input = target && target.slug ? { slug: paths.assertSlug(target.slug, 'game slug') } : pickedHars.get(target && target.har);
  if (!input) throw new Error('Choose a HAR file first');
  return library.addGame(input, { ...cleanOpts(opts), shouldStop }, onProgress, signal);
}));

// ---------- collections ----------
let pickedPicture = null;
ipcMain.handle('collections:list', () => collections.list());
ipcMain.handle('collections:pick-cover', async (event) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    title: 'Choose a cover picture', filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp'] }], properties: ['openFile'],
  });
  if (canceled || !filePaths.length) return null;
  const preview = collections.preview(filePaths[0]);
  pickedPicture = filePaths[0];
  return preview;
});
ipcMain.handle('collections:save', (event, input) => {
  const id = collections.save(input, input && input.newCover ? pickedPicture : null);
  return id;
});
ipcMain.handle('collections:delete', async (event, id, name) => {
  if (!await confirmed(event, `Delete the collection "${String(name).slice(0, 80)}"?`, 'The games in it are not touched.')) return false;
  collections.remove(String(id));
  return true;
});
ipcMain.handle('library:cancel', () => { if (job) job.controller.abort(); return true; });
ipcMain.handle('library:stop-tiles', () => { if (job) job.stopTiles = true; return true; });
ipcMain.handle('library:remove', (event, slug) => library.removeGame(paths.assertSlug(slug, 'game slug')));
const confirmed = async (event, message, detail) => (await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
  type: 'warning', buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0, message, detail,
})).response === 1;
const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
ipcMain.handle('library:wipe-game', async (event, slug) => {
  paths.assertSlug(slug, 'game slug');
  if (job) throw new Error('Wait for the current download to finish');
  if (!await confirmed(event, `Delete everything of "${slug}"?`, 'The game, its downloads, your progress, notes, markers and backups. This cannot be undone.')) return false;
  library.removeGame(slug);
  rm(path.join(paths.backupsDir(), slug));
  return true;
});
ipcMain.handle('library:wipe-all', async (event) => {
  if (job) throw new Error('Wait for the current download to finish');
  if (!await confirmed(event, 'Wipe ALL data?', 'Every game, download, progress, note, marker and backup. This cannot be undone. Export your progress first if you may want it.')) return false;
  for (const game of library.listGames()) {
    if (game.source !== 'user') continue;
    library.removeGame(game.slug);
    rm(path.join(paths.backupsDir(), game.slug));
  }
  // Only what the app wrote: a folder chosen in Settings may hold other files too.
  if (!settings.load().backupsDir) rm(paths.backupsDir());
  collections.wipe();
  await event.sender.session.clearStorageData();
  setImmediate(() => event.sender.reload());
  return true;
});
ipcMain.handle('map:load', (event, src, gameSlug, mapSlug) => library.loadMap(String(src), gameSlug, mapSlug));

// Progress backups: a JSON copy of each map's collected/notes/custom markers next to the games,
// written by the renderer after every change, restored when the in-app database is empty.
const backupFile = (gameSlug, mapSlug) => path.join(paths.backupsDir(), paths.assertSlug(gameSlug, 'game slug'), `${paths.assertSlug(mapSlug, 'map slug')}.json`);
ipcMain.handle('backup:write', (event, gameSlug, mapSlug, json) => {
  const file = backupFile(gameSlug, mapSlug);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(json));
  return true;
});
ipcMain.handle('backup:read', (event, gameSlug, mapSlug) => {
  const file = backupFile(gameSlug, mapSlug);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
});

ipcMain.handle('progress:export', async (event, json, suggestedName, kind) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const text = kind === 'text';
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: text ? 'Save list' : 'Export progress',
    defaultPath: String(suggestedName || (text ? 'list.txt' : 'progress.json')).replace(/[^\w.-]+/g, '-'),
    filters: text ? [{ name: 'Text', extensions: ['txt', 'md'] }] : [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePath) return false;
  fs.writeFileSync(filePath, String(json));
  return true;
});

// ---------- full backup: the downloaded maps as well as the progress ----------
ipcMain.handle('backup:export', async (event, progressJson, slug) => {
  if (slug) paths.assertSlug(slug, 'game slug');
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: slug ? 'Export game' : 'Export everything',
    defaultPath: `uck-mapgenie-${slug || 'everything'}.uckbackup`,
    filters: [{ name: 'uck Mapgenie backup', extensions: ['uckbackup'] }],
  });
  if (canceled || !filePath) return null;
  const meta = { app: 'uck-mapgenie', version: app.getVersion(), progress: JSON.parse(progressJson) };
  const folders = slug ? [[path.join(paths.userGamesDir(), slug), `games/${slug}`]] : [[paths.userGamesDir(), 'games'], [collections.root(), 'collections']];
  return runJob(event, async (onProgress, signal) => {
    const files = await archive.pack({ file: filePath, meta, folders, signal, onProgress: (done, total) => onProgress({ stage: 'backup', message: 'Saving…', done, total }) });
    return { files, bytes: fs.statSync(filePath).size };
  });
});
ipcMain.handle('backup:import', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Restore a backup', filters: [{ name: 'uck Mapgenie backup', extensions: ['uckbackup'] }], properties: ['openFile'],
  });
  if (canceled || !filePaths.length) return null;
  return runJob(event, async (onProgress, signal) => {
    const target = paths.userGamesDir();
    fs.mkdirSync(target, { recursive: true });
    // unpacked next to the games folder first, so a damaged file changes nothing
    const staging = fs.mkdtempSync(path.join(target, '.restore-'));
    try {
      const meta = await archive.unpack({ file: filePaths[0], dir: staging, signal, onProgress: (done, total) => onProgress({ stage: 'backup', message: 'Restoring…', done, total }) });
      const from = path.join(staging, 'games');
      const slugs = fs.existsSync(from) ? fs.readdirSync(from).filter((s) => paths.SLUG_RE.test(s) && fs.existsSync(path.join(from, s, 'game.json'))) : [];
      for (const slug of slugs) {
        const to = path.join(target, slug);
        fs.rmSync(to, { recursive: true, force: true });
        fs.renameSync(path.join(from, slug), to);
      }
      const groups = collections.merge(path.join(staging, 'collections'), new Set(library.listGames().map((g) => g.slug)));
      return { games: slugs.length, collections: groups, progress: meta.progress || null };
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  });
});

ipcMain.handle('progress:import', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Import progress',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths.length) return null;
  return fs.readFileSync(filePaths[0], 'utf8');
});

ipcMain.handle('shell:open-external', (event, url) => (isHttpUrl(url) ? shell.openExternal(url) : undefined));

app.whenReady().then(() => {
  log.info('app start', { version: app.getVersion(), platform: process.platform, arch: process.arch, electron: process.versions.electron, packaged: app.isPackaged });
  registerGameProtocol();
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('child-process-gone', (event, details) => {
  if (details.reason !== 'clean-exit') log.warn('helper process ended', { type: details.type, reason: details.reason, exitCode: details.exitCode });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
