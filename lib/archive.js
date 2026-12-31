'use strict';
/**
 * The full backup: downloaded games, collections and progress in one file.
 * Format: "UCKBACKUP1\n", then for every file a JSON line {"p": path, "s": size} followed by its bytes, then {"end": true}.
 */
const fs = require('fs');
const path = require('path');

const MAGIC = 'UCKBACKUP1\n';
const CHUNK = 1024 * 1024;

function walk(root, prefix, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.isDirectory()) walk(path.join(root, e.name), `${prefix}/${e.name}`, out);
    else if (e.isFile() && !e.name.endsWith('.tmp')) out.push([path.join(root, e.name), `${prefix}/${e.name}`]);
  }
  return out;
}
const tick = () => new Promise((r) => setImmediate(r));
const check = (signal) => { if (signal && signal.aborted) { const e = new Error('Cancelled'); e.name = 'CancelledError'; throw e; } };
const writeAll = (fd, buf, length = buf.length) => { for (let at = 0; at < length;) at += fs.writeSync(fd, buf, at, length - at); };

/** @param {object} o { file, meta, folders: [[dir, nameInArchive]], onProgress, signal } */
async function pack({ file, meta, folders, onProgress = () => {}, signal }) {
  const list = folders.flatMap(([dir, name]) => walk(dir, name));
  const tmp = `${file}.part`;
  const fd = fs.openSync(tmp, 'w');
  const buf = Buffer.alloc(CHUNK);
  try {
    writeAll(fd, Buffer.from(MAGIC));
    const entry = (p, s) => writeAll(fd, Buffer.from(`${JSON.stringify({ p, s })}\n`));
    const data = Buffer.from(JSON.stringify(meta));
    entry('backup.json', data.length);
    writeAll(fd, data);
    for (let i = 0; i < list.length; i++) {
      check(signal);
      const [from, name] = list[i];
      const size = fs.statSync(from).size;
      entry(name, size);
      const src = fs.openSync(from, 'r');
      try {
        for (let left = size; left > 0;) {
          const n = fs.readSync(src, buf, 0, Math.min(CHUNK, left), null);
          if (!n) throw new Error(`${name} changed while it was being saved`);
          writeAll(fd, buf, n);
          left -= n;
        }
      } finally { fs.closeSync(src); }
      if (i % 50 === 0) { onProgress(i, list.length); await tick(); }
    }
    writeAll(fd, Buffer.from('{"end":true}\n'));
    fs.closeSync(fd);
    fs.renameSync(tmp, file);
    return list.length;
  } catch (err) {
    try { fs.closeSync(fd); } catch { /* already closed */ }
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

const SAFE = /^(backup\.json|(games|collections)\/[^\\\0]+)$/;

/** Extract into `dir` (which should be empty). Returns the content of backup.json. */
async function unpack({ file, dir, onProgress = () => {}, signal }) {
  const fd = fs.openSync(file, 'r');
  const total = fs.fstatSync(fd).size;
  let at = 0;
  const read = (n) => {
    const out = Buffer.alloc(n);
    for (let got = 0; got < n;) {
      const k = fs.readSync(fd, out, got, n - got, at + got);
      if (!k) throw new Error('The backup file is cut short');
      got += k;
    }
    at += n;
    return out;
  };
  const line = () => {
    const bytes = [];
    for (let c = read(1)[0]; c !== 10; c = read(1)[0]) { bytes.push(c); if (bytes.length > 4096) throw new Error('The backup file is damaged'); }
    return Buffer.from(bytes).toString('utf8');
  };
  try {
    if (total < MAGIC.length || read(MAGIC.length).toString() !== MAGIC) throw new Error('That is not a uck Mapgenie backup');
    for (let i = 0; ; i++) {
      check(signal);
      const head = JSON.parse(line());
      if (head.end) break;
      const { p, s } = head;
      if (typeof p !== 'string' || !SAFE.test(p) || p.split('/').includes('..') || !Number.isSafeInteger(s) || s < 0 || s > total) throw new Error('The backup file is damaged');
      const to = path.join(dir, ...p.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const out = fs.openSync(to, 'w');
      try { for (let left = s; left > 0;) { const part = read(Math.min(CHUNK, left)); writeAll(out, part); left -= part.length; } } finally { fs.closeSync(out); }
      if (i % 50 === 0) { onProgress(at, total); await tick(); }
    }
    return JSON.parse(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8'));
  } finally { fs.closeSync(fd); }
}

module.exports = { pack, unpack };
