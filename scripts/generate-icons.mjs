#!/usr/bin/env node
/**
 * Generates crisp PNG icons for SessionSync (16, 32, 48, 64, 128 px)
 * using milkweed.app green (#2d6a4f) and a clean stacked-tabs motif.
 * Zero external dependencies — uses Node's built-in zlib.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function signedRoundedRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function blendPixel(buf, idx, r, g, b, a) {
  const srcA = a / 255;
  const dstA = buf[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA === 0) return;
  buf[idx] = Math.round((r * srcA + buf[idx] * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((g * srcA + buf[idx + 1] * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((b * srcA + buf[idx + 2] * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const s = size;
  const aa = 1.0 / s;

  for (let py = 0; py < s; py++) {
    for (let px = 0; px < s; px++) {
      const u = (px + 0.5) / s;
      const v = (py + 0.5) / s;
      const idx = (py * s + px) * 4;

      // Rounded square background in milkweed green (#2d6a4f)
      const bgDist = signedRoundedRect(u, v, 0.5, 0.5, 0.45, 0.45, 0.2);
      const bgAlpha = Math.max(0, Math.min(1, 0.5 - bgDist / aa));
      if (bgAlpha > 0) {
        // Subtle vertical depth from #2d6a4f to #23533d
        const mix = v * 0.25;
        const r = Math.round(45 * (1 - mix) + 35 * mix);
        const g = Math.round(106 * (1 - mix) + 83 * mix);
        const b = Math.round(79 * (1 - mix) + 61 * mix);
        blendPixel(rgba, idx, r, g, b, bgAlpha * 255);
      }

      // Back window card (soft mint #b7e4c7)
      const backDist = signedRoundedRect(u, v, 0.56, 0.43, 0.22, 0.19, 0.05);
      const backAlpha = Math.max(0, Math.min(1, 0.5 - backDist / aa));
      if (backAlpha > 0) {
        blendPixel(rgba, idx, 183, 228, 199, backAlpha * 220);
      }

      // Front window card (white #ffffff)
      const frontDist = signedRoundedRect(u, v, 0.44, 0.57, 0.23, 0.2, 0.055);
      const frontAlpha = Math.max(0, Math.min(1, 0.5 - frontDist / aa));
      if (frontAlpha > 0) {
        blendPixel(rgba, idx, 255, 255, 255, frontAlpha * 255);
      }

      // Top tab bar notch inside front card (#2d6a4f)
      const barDist = signedRoundedRect(u, v, 0.44, 0.445, 0.16, 0.028, 0.015);
      const barAlpha = Math.max(0, Math.min(1, 0.5 - barDist / aa));
      if (barAlpha > 0) {
        blendPixel(rgba, idx, 45, 106, 79, barAlpha * 255);
      }

      // Two clean tab rows inside front card (#52b788)
      const row1 = signedRoundedRect(u, v, 0.44, 0.56, 0.15, 0.025, 0.012);
      const row2 = signedRoundedRect(u, v, 0.41, 0.65, 0.12, 0.025, 0.012);
      const rowAlpha = Math.max(
        Math.max(0, Math.min(1, 0.5 - row1 / aa)),
        Math.max(0, Math.min(1, 0.5 - row2 / aa))
      );
      if (rowAlpha > 0) {
        blendPixel(rgba, idx, 64, 145, 108, rowAlpha * 235);
      }
    }
  }

  return encodePng(s, s, rgba);
}

async function main() {
  const sizes = [16, 32, 48, 64, 128];
  const extIconsDir = path.join(rootDir, 'extension', 'icons');
  const docsAssetsDir = path.join(rootDir, 'docs', 'assets');
  await fs.mkdir(extIconsDir, { recursive: true });
  await fs.mkdir(docsAssetsDir, { recursive: true });

  for (const size of sizes) {
    const png = renderIcon(size);
    await fs.writeFile(path.join(extIconsDir, `icon-${size}.png`), png);
    if (size === 32 || size === 128) {
      await fs.writeFile(path.join(docsAssetsDir, `icon-${size}.png`), png);
    }
  }

  console.log(`Generated icons (${sizes.join(', ')}) in extension/icons and docs/assets.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
