import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const iconsDir = join(here, '..', 'src-tauri', 'icons');

const SS = 8;
const INK = 8; // app icon tile colour, #080808
const WHITE = 255;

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

function png(size, pixels) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0;
    pixels.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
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

/** Signed distance to a rounded rectangle; negative means inside. */
function sdRoundRect(px, py, cx, cy, halfW, halfH, radius) {
  const dx = Math.abs(px - cx) - (halfW - radius);
  const dy = Math.abs(py - cy) - (halfH - radius);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return outside + Math.min(Math.max(dx, dy), 0) - radius;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const lengthSq = abx * abx + aby * aby;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lengthSq));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function onStroke(px, py, points, halfWidth) {
  for (let i = 0; i < points.length - 1; i += 1) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    if (sdSegment(px, py, ax, ay, bx, by) <= halfWidth) return true;
  }
  return false;
}

function appSample(px, py, size) {
  const half = size / 2;
  if (sdRoundRect(px, py, half, half, half, half, size * 0.23) > 0) {
    return { bg: 0, mark: 0 };
  }

  const detail = size <= 24 ? 1.16 : 1;
  const box = sdRoundRect(px, py, half, half, size * 0.32, size * 0.32, size * 0.085);
  const boxStroke = Math.abs(box) <= size * 0.0325 * detail;
  const check = onStroke(
    px,
    py,
    [
      [size * 0.315, size * 0.505],
      [size * 0.445, size * 0.635],
      [size * 0.685, size * 0.375],
    ],
    size * 0.0375 * detail,
  );

  return { bg: 1, mark: boxStroke || check ? 1 : 0 };
}

function traySample(px, py, size) {
  const half = size / 2;
  const box = sdRoundRect(px, py, half, half, size * 0.35, size * 0.35, size * 0.1);
  const boxStroke = Math.abs(box) <= size * 0.0425;
  const check = onStroke(
    px,
    py,
    [
      [size * 0.31, size * 0.505],
      [size * 0.44, size * 0.635],
      [size * 0.69, size * 0.365],
    ],
    size * 0.05,
  );
  return boxStroke || check ? 1 : 0;
}

function renderApp(size) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let bg = 0;
      let mark = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const sample = appSample(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS, size);
          bg += sample.bg;
          mark += sample.mark;
        }
      }
      bg /= SS * SS;
      mark /= SS * SS;
      const offset = (y * size + x) * 4;
      const value = bg > 0 ? Math.round((INK * (bg - mark) + WHITE * mark) / bg) : 0;
      pixels[offset] = value;
      pixels[offset + 1] = value;
      pixels[offset + 2] = value;
      pixels[offset + 3] = Math.round(bg * 255);
    }
  }
  return png(size, pixels);
}

function renderTray(size) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let coverage = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          coverage += traySample(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS, size);
        }
      }
      coverage /= SS * SS;
      const offset = (y * size + x) * 4;
      pixels[offset] = 0;
      pixels[offset + 1] = 0;
      pixels[offset + 2] = 0;
      pixels[offset + 3] = Math.round(coverage * 255);
    }
  }
  return png(size, pixels);
}

function makeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  let offset = 6 + images.length * 16;
  const entries = images.map(({ size, data }) => {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });

  return Buffer.concat([header, ...entries, ...images.map((image) => image.data)]);
}

const appSizes = [16, 24, 32, 48, 64, 128, 256];

writeFileSync(join(iconsDir, '32x32.png'), renderApp(32));
writeFileSync(join(iconsDir, '128x128.png'), renderApp(128));
writeFileSync(
  join(iconsDir, 'icon.ico'),
  makeIco(appSizes.map((size) => ({ size, data: renderApp(size) }))),
);
writeFileSync(join(iconsDir, 'tray-icon.png'), renderTray(32));
console.log('icons written: 32x32.png, 128x128.png, icon.ico (7 sizes), tray-icon.png');
