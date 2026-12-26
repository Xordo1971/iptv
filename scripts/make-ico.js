// Junta varios PNG en un .ico multi-tamaño (Windows admite PNG dentro del ICO).
// Uso: node scripts/make-ico.js salida.ico 16.png 24.png 32.png ...
const fs = require('fs');
const [out, ...files] = process.argv.slice(2);
const imgs = files.map(f => {
  const buf = fs.readFileSync(f);
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20); // cabecera IHDR del PNG
  return { buf, w, h };
});
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(imgs.length, 4);
let offset = 6 + 16 * imgs.length;
const entries = imgs.map(({ buf, w, h }) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(w >= 256 ? 0 : w, 0); e.writeUInt8(h >= 256 ? 0 : h, 1);
  e.writeUInt8(0, 2); e.writeUInt8(0, 3);
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(buf.length, 8); e.writeUInt32LE(offset, 12);
  offset += buf.length;
  return e;
});
fs.writeFileSync(out, Buffer.concat([header, ...entries, ...imgs.map(i => i.buf)]));
console.log(`${out}: ${imgs.map(i => i.w).join(', ')} px`);
