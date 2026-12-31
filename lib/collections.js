'use strict';
/** The user's own groups of games: a title, a cover picture of their choice and the games in it. */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const root = () => path.join(app.getPath('userData'), 'collections');
const file = () => path.join(root(), 'collections.json');
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

const read = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch (err) { if (err.code === 'ENOENT') return []; throw err; } };
const write = (list) => {
  fs.mkdirSync(root(), { recursive: true });
  fs.writeFileSync(`${file()}.tmp`, JSON.stringify(list, null, 2));
  fs.renameSync(`${file()}.tmp`, file());
};
const dataUrl = (p) => `data:${TYPES[path.extname(p).toLowerCase()]};base64,${fs.readFileSync(p).toString('base64')}`;

function checkImage(p) {
  if (!TYPES[path.extname(p).toLowerCase()]) throw new Error('Choose a PNG, JPG or WebP picture');
  if (fs.statSync(p).size > 8 * 1024 * 1024) throw new Error('That picture is over 8 MB');
  return p;
}
const list = () => read().map((c) => {
  let cover = null;
  if (c.cover) { try { cover = dataUrl(path.join(root(), c.cover)); } catch { /* picture gone */ } }
  return { id: c.id, name: c.name, games: c.games, cover };
});
const dropCover = (c) => { if (c.cover) fs.rmSync(path.join(root(), path.basename(c.cover)), { force: true }); };

/** @param {object} input { id?, name, games: [slug], removeCover? }, @param {string} [picture] file chosen by the user */
function save(input, picture) {
  const name = String((input && input.name) || '').trim().slice(0, 80);
  if (!name) throw new Error('Give the collection a title');
  const games = [...new Set((Array.isArray(input.games) ? input.games : []).map(String).filter((s) => /^[a-z0-9][a-z0-9_-]*$/i.test(s)))];
  const all = read();
  let c = all.find((x) => x.id === input.id);
  if (!c) { c = { id: `c${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`, cover: null }; all.push(c); }
  Object.assign(c, { name, games });
  if (picture || input.removeCover) { dropCover(c); c.cover = null; }
  if (picture) {
    fs.mkdirSync(root(), { recursive: true });
    c.cover = `${c.id}-${Date.now()}${path.extname(checkImage(picture)).toLowerCase()}`;
    fs.copyFileSync(picture, path.join(root(), c.cover));
  }
  write(all);
  return c.id;
}
function remove(id) {
  const all = read();
  const c = all.find((x) => x.id === id);
  if (c) dropCover(c);
  write(all.filter((x) => x.id !== id));
}
/** Add the collections of a restored backup (from `dir`) to the ones already here. */
function merge(dir, installed) {
  let incoming = [];
  try { incoming = JSON.parse(fs.readFileSync(path.join(dir, 'collections.json'), 'utf8')); } catch { return 0; }
  const all = read();
  fs.mkdirSync(root(), { recursive: true });
  let n = 0;
  for (const c of incoming) {
    if (!c || !/^c[a-z0-9]+$/.test(c.id) || typeof c.name !== 'string' || !Array.isArray(c.games)) continue;
    const games = c.games.filter((g) => installed.has(g));
    if (!games.length) continue;
    let cover = null;
    if (c.cover && TYPES[path.extname(c.cover).toLowerCase()] && fs.existsSync(path.join(dir, path.basename(c.cover)))) {
      cover = path.basename(c.cover);
      fs.copyFileSync(path.join(dir, cover), path.join(root(), cover));
    }
    const old = all.find((x) => x.id === c.id);
    if (old) Object.assign(old, { name: c.name, games: [...new Set([...old.games, ...games])], cover: cover || old.cover });
    else all.push({ id: c.id, name: c.name.slice(0, 80), games, cover });
    n++;
  }
  write(all);
  return n;
}
const wipe = () => fs.rmSync(root(), { recursive: true, force: true });

module.exports = { root, merge, list, save, remove, wipe, checkImage, preview: (p) => dataUrl(checkImage(p)) };
