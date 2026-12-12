import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const iconsDir = join(here, '..', 'src-tauri', 'icons');

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

function makePng(size) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const radius = size * 0.22;

  const insideRounded = (x, y) => {
    const nx = Math.min(x, size - 1 - x);
    const ny = Math.min(y, size - 1 - y);
    if (nx >= radius || ny >= radius) return true;
    const dx = radius - nx;
    const dy = radius - ny;
    return dx * dx + dy * dy <= radius * radius;
  };

  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < size; x += 1) {
      const offset = y * stride + 1 + x * 4;
      if (!insideRounded(x, y)) {
        raw[offset + 3] = 0;
        continue;
      }
      const t = (x / size) * 0.65 + (y / size) * 0.35;
      raw[offset] = Math.round(35 + t * 30);
      raw[offset + 1] = Math.round(80 + t * 50);
      raw[offset + 2] = Math.round(190 + t * 55);
      raw[offset + 3] = 255;

      const barWidth = size * 0.075;
      const top = size * 0.27;
      const bottom = size * 0.74;
      const left = size * 0.29;
      const right = size * 0.71;
      const horizontal = y >= top && y <= top + barWidth && x >= left && x <= right;
      const vertical = x >= size * 0.46 && x <= size * 0.54 && y >= top && y <= bottom;
      if (horizontal || vertical) {
        raw[offset] = 255;
        raw[offset + 1] = 255;
        raw[offset + 2] = 255;
      }
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeIco(png, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);

  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size;
  entry[1] = size >= 256 ? 0 : size;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(22, 12);

  return Buffer.concat([header, entry, png]);
}

function makeTrayPng(size) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < size; x += 1) {
      const offset = y * stride + 1 + x * 4;
      raw[offset + 3] = 0;
      const barWidth = Math.max(2, Math.round(size * 0.11));
      const top = Math.round(size * 0.22);
      const bottom = Math.round(size * 0.78);
      const left = Math.round(size * 0.22);
      const right = Math.round(size * 0.78);
      const horizontal = y >= top && y < top + barWidth && x >= left && x <= right;
      const vertical =
        x >= Math.round(size * 0.44) &&
        x < Math.round(size * 0.44) + barWidth &&
        y >= top &&
        y <= bottom;
      if (horizontal || vertical) {
        raw[offset] = 0;
        raw[offset + 1] = 0;
        raw[offset + 2] = 0;
        raw[offset + 3] = 255;
      }
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

writeFileSync(join(iconsDir, '32x32.png'), makePng(32));
writeFileSync(join(iconsDir, '128x128.png'), makePng(128));
writeFileSync(join(iconsDir, 'icon.ico'), makeIco(makePng(256), 256));
writeFileSync(join(iconsDir, 'tray-icon.png'), makeTrayPng(32));
console.log('icons written');
