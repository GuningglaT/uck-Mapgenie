// What preload.js + main.js do on the desktop, for Android.
import { Buffer } from 'buffer';
import fs, { memory } from './fs.js';
import * as library from '../../lib/library.js';
import * as paths from '../../lib/paths.js';
import * as collections from '../../lib/collections.js';
import { version } from '../../package.json';

// ---------- downloads go through the app, where CORS does not apply ----------
const pageFetch = window.fetch.bind(window);
const waiting = new Map();
let netCount = 0;
window.__net = (id, status) => { const done = waiting.get(id); if (done) done(status); else window.Native.release(id); };
window.fetch = (input, init = {}) => {
  const url = String((input && input.url) || input);
  if (!/^https:\/\//i.test(url) || url.startsWith(`${location.origin}/`)) return pageFetch(input, init);
  return new Promise((resolve, reject) => {
    const { signal } = init;
    const aborted = () => new DOMException('Aborted', 'AbortError');
    if (signal && signal.aborted) { reject(aborted()); return; }
    const id = ++netCount;
    const stop = () => { waiting.delete(id); reject(aborted()); };
    if (signal) signal.addEventListener('abort', stop, { once: true });
    waiting.set(id, async (status) => {
      waiting.delete(id);
      if (signal) signal.removeEventListener('abort', stop);
      try {
        if (status !== 200) { if (!status) throw new TypeError('Failed to fetch'); resolve(new Response('', { status })); return; }
        const body = await (await pageFetch(`/net/${id}`)).arrayBuffer();
        resolve(new Response(body, { status: 200 }));
      } catch (err) { reject(err); } finally { window.Native.release(id); }
    });
    window.Native.download(id, url);
  });
};

// ---------- picking and saving files ----------
let requests = 0;
const pending = new Map();
const ask = (start) => new Promise((resolve) => { const id = ++requests; pending.set(id, resolve); start(id); });
window.__picked = (id, files) => { pending.get(id)(files); pending.delete(id); };
window.__saved = window.__picked;
async function pickFiles(type, multiple) {
  const files = await ask((id) => window.Native.pick(id, type, multiple));
  return files.map((f) => ({ ...f, path: `/pick/${f.id}/${f.name.replace(/[/\\]/g, '_')}` }));
}
async function load(file) { memory.set(file.path, Buffer.from(await (await pageFetch(`/pick/${file.id}`)).arrayBuffer())); }

// ---------- jobs ----------
let job = null;
const listeners = new Set();
const pickedHars = new Map();
let pickedPicture = null;
const backupFile = (game, map) => `/data/backups/${paths.assertSlug(game, 'game slug')}/${paths.assertSlug(map, 'map slug')}.json`;
const confirmed = (text) => window.confirm(text);

window.api = {
  appInfo: async () => ({ version }),
  listGames: async () => library.listGames(),
  loadMap: async (source, game, map) => {
    const out = library.loadMap(source, game, map);
    out.baseUrl = out.baseUrl.replace('gamemap://', '/gm/');
    return out;
  },
  pickHar: async () => {
    const items = [];
    const errors = [];
    // Android rarely knows the type of a .har file, so every file is offered
    for (const file of await pickFiles('*/*', true)) {
      pickedHars.set(Number(file.id), file);
      try {
        await load(file);
        items.push({ id: Number(file.id), file: file.name, ...(await library.lookupGame(file.path)) });
      } catch (err) {
        errors.push({ file: file.name, message: err.message });
      } finally {
        memory.delete(file.path); // read again when its turn comes: several HARs at once would not fit in memory
      }
    }
    return { items, errors };
  },
  addGame: async (target, opts) => {
    if (job) throw new Error('Another download is running');
    const file = target && target.har ? pickedHars.get(target.har) : null;
    if (!file && !(target && target.slug)) throw new Error('Choose a HAR file first');
    job = { controller: new AbortController(), stop: false };
    window.Native.busy(true);
    try {
      if (file) await load(file);
      const report = (p) => { for (const fn of listeners) fn(p); };
      return await library.addGame(file ? file.path : { slug: target.slug }, { ...opts, shouldStop: () => job.stop }, report, job.controller.signal);
    } finally {
      if (file) memory.delete(file.path);
      job = null;
      window.Native.busy(false);
    }
  },
  onJobProgress: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  cancelJob: async () => { if (job) job.controller.abort(); return true; },
  stopTiles: async () => { if (job) job.stop = true; return true; },
  removeGame: async (slug) => library.removeGame(slug),
  cleanGame: async (slug, what) => library.cleanGame(slug, what),
  wipeGame: async (slug) => {
    paths.assertSlug(slug, 'game slug');
    if (!confirmed(`Delete everything of "${slug}"? This cannot be undone.`)) return false;
    library.removeGame(slug);
    fs.rmSync(`/data/backups/${slug}`);
    return true;
  },
  wipeAll: async () => {
    if (!confirmed('Wipe ALL data? Every game, collection, progress, note and backup. This cannot be undone.')) return false;
    fs.rmSync('/data/games');
    fs.rmSync('/data/backups');
    collections.wipe();
    localStorage.clear();
    for (const db of await indexedDB.databases()) indexedDB.deleteDatabase(db.name);
    setTimeout(() => location.reload(), 300);
    return true;
  },
  listCollections: async () => collections.list(),
  pickCover: async () => {
    const [file] = await pickFiles('image/*', false);
    if (!file) return null;
    await load(file);
    const url = collections.preview(file.path);
    pickedPicture = file.path;
    return url;
  },
  saveCollection: async (input) => collections.save(input, input && input.newCover ? pickedPicture : null),
  deleteCollection: async (id, name) => {
    if (!confirmed(`Delete the collection "${name}"? The games in it are not touched.`)) return false;
    collections.remove(String(id));
    return true;
  },
  writeBackup: async (game, map, json) => {
    const file = backupFile(game, map);
    fs.mkdirSync(file.slice(0, file.lastIndexOf('/')));
    fs.writeFileSync(file, json);
    return true;
  },
  readBackup: async (game, map) => { try { return fs.readFileSync(backupFile(game, map), 'utf8'); } catch { return null; } },
  exportProgress: async (json, name) => ask((id) => window.Native.save(id, name || 'uck-mapgenie-progress.json', json)),
  importProgress: async () => {
    const [file] = await pickFiles('*/*', false);
    if (!file) return null;
    await load(file);
    const text = fs.readFileSync(file.path, 'utf8');
    memory.delete(file.path);
    return text;
  },
  openExternal: async (url) => { location.href = url; },
  getSettings: async () => ({ gamesDir: 'Inside the app', backupsDir: 'Inside the app' }),
  chooseFolder: async () => null,
  applySettings: async () => {},
  onMenu: () => () => {},
};
