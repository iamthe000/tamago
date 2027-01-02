'use strict';

// pages/egg.svg と同じ卵を build/icon.png (512x512) に描く。
// Windows / macOS / Linux のどのビルドでもアイコンが用意できるよう、
// Pillow 等の外部ツールなしで Node だけで PNG を生成する
// （npm ci の postinstall と、直接実行の両方から呼ばれる）。

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 512;

function bezier(p0, p1, p2, p3, steps = 64) {
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    pts.push([
      u ** 3 * p0[0] + 3 * u ** 2 * t * p1[0] + 3 * u * t ** 2 * p2[0] + t ** 3 * p3[0],
      u ** 3 * p0[1] + 3 * u ** 2 * t * p1[1] + 3 * u * t ** 2 * p2[1] + t ** 3 * p3[1],
    ]);
  }
  return pts;
}

// egg.svg の viewBox 72x88 のパスを再現する
// M36 3 C50 3 66 34 66 55 A30 30 0 1 1 6 55 C6 34 22 3 36 3 Z
function eggOutline() {
  const pts = bezier([36, 3], [50, 3], [66, 34], [66, 55]);
  for (let i = 1; i <= 64; i += 1) {
    const a = (Math.PI * i) / 64;
    pts.push([36 + 30 * Math.cos(a), 55 + 30 * Math.sin(a)]);
  }
  return pts.concat(bezier([6, 55], [6, 34], [22, 3], [36, 3]));
}

function scaledOutline(outline, scale, cx, cy) {
  return outline.map(([x, y]) => [cx + (x - cx) * scale, cy + (y - cy) * scale]);
}

// 走査線で多角形を塗る。pixels は RGBA の Uint8Array (SIZE x SIZE)。
function fillPolygon(pixels, polygon, color, toPixel) {
  const pts = polygon.map(toPixel);
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of pts) {
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(SIZE - 1, Math.ceil(maxY));
  for (let y = y0; y <= y1; y += 1) {
    const scanY = y + 0.5;
    const crossings = [];
    for (let i = 0; i < pts.length; i += 1) {
      const [x1, yy1] = pts[i];
      const [x2, yy2] = pts[(i + 1) % pts.length];
      if ((yy1 <= scanY && yy2 > scanY) || (yy2 <= scanY && yy1 > scanY)) {
        crossings.push(x1 + ((scanY - yy1) / (yy2 - yy1)) * (x2 - x1));
      }
    }
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const x0 = Math.max(0, Math.round(crossings[i]));
      const x1 = Math.min(SIZE - 1, Math.round(crossings[i + 1]));
      for (let x = x0; x <= x1; x += 1) {
        const offset = (y * SIZE + x) * 4;
        pixels[offset] = color[0];
        pixels[offset + 1] = color[1];
        pixels[offset + 2] = color[2];
        pixels[offset + 3] = 255;
      }
    }
  }
}

function fillCircle(pixels, cx, cy, radius, color, toPixel) {
  const [px, py] = toPixel([cx, cy]);
  const scale = toPixel([1, 0])[0] - toPixel([0, 0])[0];
  const r = radius * scale;
  const y0 = Math.max(0, Math.floor(py - r));
  const y1 = Math.min(SIZE - 1, Math.ceil(py + r));
  for (let y = y0; y <= y1; y += 1) {
    const dy = y + 0.5 - py;
    const half = Math.sqrt(Math.max(0, r * r - dy * dy));
    const x0 = Math.max(0, Math.round(px - half));
    const x1 = Math.min(SIZE - 1, Math.round(px + half));
    for (let x = x0; x <= x1; x += 1) {
      const offset = (y * SIZE + x) * 4;
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = 255;
    }
  }
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(pixels) {
  const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
  for (let y = 0; y < SIZE; y += 1) {
    raw[y * (SIZE * 4 + 1)] = 0; // filter: none
    Buffer.from(pixels.buffer, y * SIZE * 4, SIZE * 4)
      .copy(raw, y * (SIZE * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderIconPng() {
  const pixels = new Uint8Array(SIZE * SIZE * 4);
  // 72x88 を 512x512 に収める（余白あり、中央寄せ）。make-icon.py と同じ配置
  const scale = (SIZE * 0.82) / 88;
  const ox = (SIZE - 72 * scale) / 2;
  const oy = (SIZE - 88 * scale) / 2;
  const toPixel = ([x, y]) => [ox + x * scale, oy + y * scale];
  const outline = eggOutline();
  const black = [34, 34, 34];
  // 輪郭線は、黒い卵の上に少し小さい白い卵を重ねて作る
  fillPolygon(pixels, outline, black, toPixel);
  fillPolygon(pixels, scaledOutline(outline, 0.955, 36, 47), [255, 255, 255], toPixel);
  // 黄身: 中心(36,56) 半径15。輪郭も同じ重ね方
  fillCircle(pixels, 36, 56, 15.8, black, toPixel);
  fillCircle(pixels, 36, 56, 15, [246, 196, 83], toPixel);
  return encodePng(pixels);
}

function main() {
  const out = path.join(__dirname, '..', 'build', 'icon.png');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, renderIconPng());
  console.log(`wrote ${path.normalize(out)} (${SIZE}x${SIZE})`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    // postinstall から呼ばれたときにインストール自体を失敗させない。
    // アイコンが無ければビルド時に気付ける。
    console.error(`icon generation failed: ${error && error.message ? error.message : error}`);
  }
}

module.exports = { renderIconPng };
