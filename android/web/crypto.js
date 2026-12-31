// Only used to spot identical tiles: a fast 53-bit hash is enough, no cryptography involved.
export function createHash() {
  let out = '';
  return {
    update(buf) {
      let a = 0xdeadbeef ^ buf.length;
      let b = 0x41c6ce57 ^ buf.length;
      for (let i = 0; i < buf.length; i++) { a = Math.imul(a ^ buf[i], 2654435761); b = Math.imul(b ^ buf[i], 1597334677); }
      out = `${buf.length}-${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}`;
      return this;
    },
    digest: () => out,
  };
}
export default { createHash };
