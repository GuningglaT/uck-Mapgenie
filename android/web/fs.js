// The parts of Node's fs that lib/ uses, over the native bridge. Picked files live in memory.
import { Buffer } from 'buffer';
export const memory = new Map(); // "/pick/<id>/<name>" -> Buffer
const N = () => window.Native;
const fail = (p, code = 'ENOENT') => { const e = new Error(`${code}: ${p}`); e.code = code; throw e; };
const stat = (p) => (memory.has(p) ? String(memory.get(p).length) : N().stat(p));
export const existsSync = (p) => stat(p) !== null;
export function statSync(p) {
  const s = stat(p);
  if (s === null) fail(p);
  return { size: s === 'd' ? 0 : Number(s), isDirectory: () => s === 'd', isFile: () => s !== 'd' };
}
export function readFileSync(p, enc) {
  let buf = memory.get(p);
  if (!buf) { const b = N().read(p); if (b === null) fail(p); buf = Buffer.from(b, 'base64'); }
  return enc ? buf.toString('utf8') : buf;
}
const put = (p, data, append) => { if (!N().write(p, Buffer.from(data).toString('base64'), append)) fail(p, 'EIO'); };
export const writeFileSync = (p, data) => put(p, data, false);
export const appendFileSync = (p, data) => put(p, data, true);
export const mkdirSync = (p) => { if (!N().mkdirs(p)) fail(p, 'EIO'); };
export function readdirSync(p, opts) {
  const raw = N().list(p);
  if (raw === null) fail(p);
  return JSON.parse(raw).map((n) => {
    const name = n.slice(1);
    const dir = n[0] === 'd';
    return opts && opts.withFileTypes ? { name, isDirectory: () => dir, isFile: () => !dir } : name;
  });
}
export const rmSync = (p) => N().remove(p);
export const rmdirSync = rmSync;
export const unlinkSync = rmSync;
export const renameSync = (a, b) => { if (!N().rename(a, b)) fail(a, 'EIO'); };
export const copyFileSync = (a, b) => writeFileSync(b, readFileSync(a));
export default { existsSync, statSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, readdirSync, rmSync, rmdirSync, unlinkSync, renameSync, copyFileSync };
