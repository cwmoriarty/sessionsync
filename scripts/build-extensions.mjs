#!/usr/bin/env node
/**
 * Builds clean, store-ready Chrome (.zip) and Firefox (.xpi) extension packages
 * from extension/ into dist/ with zero external dependencies.
 *
 * - Chrome package: strips Firefox-only browser_specific_settings, keeps MV3 service_worker.
 * - Firefox package: converts background.service_worker -> background.scripts + type: module,
 *   and sets gecko data_collection_permissions: { required: ["none"] } for AMO.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension');
const DIST_DIR = path.join(ROOT, 'dist');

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

/**
 * Pure-JS ZIP archive builder (Store/Deflate) compatible with Chrome Web Store & Firefox AMO.
 */
function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name.replace(/\\/g, '/'), 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header sig
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5990, 12); // fixed DOS date for deterministic builds
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central dir sig
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5990, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

async function collectFiles(dir, baseDir = dir) {
  const out = [];
  const items = await fs.readdir(dir, { withFileTypes: true });
  items.sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    if (item.name === '.DS_Store' || item.name.startsWith('.')) continue;
    const full = path.join(dir, item.name);
    if (item.isDirectory()) {
      out.push(...(await collectFiles(full, baseDir)));
    } else if (item.isFile()) {
      const rel = path.relative(baseDir, full);
      const data = await fs.readFile(full);
      out.push({ name: rel, data });
    }
  }
  return out;
}

async function writeTree(targetDir, entries) {
  await fs.rm(targetDir, { recursive: true, force: true });
  for (const entry of entries) {
    const dest = path.join(targetDir, entry.name);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, entry.data);
  }
}

async function main() {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const baseManifest = JSON.parse(await fs.readFile(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  const version = pkg.version || baseManifest.version;
  baseManifest.version = version;

  const baseFiles = (await collectFiles(EXT_DIR)).filter((f) => f.name !== 'manifest.json');

  // 1. Chrome / Chromium MV3 package
  const chromeManifest = structuredClone(baseManifest);
  delete chromeManifest.browser_specific_settings;

  const chromeEntries = [
    { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(chromeManifest, null, 2)}\n`, 'utf8') },
    ...baseFiles,
  ];
  await writeTree(path.join(DIST_DIR, 'chrome'), chromeEntries);
  const chromeZipPath = path.join(DIST_DIR, `sessionsync-chrome-v${version}.zip`);
  await fs.writeFile(chromeZipPath, createZipBuffer(chromeEntries));

  // 2. Firefox MV3 package (.xpi)
  const firefoxManifest = structuredClone(baseManifest);
  firefoxManifest.background = {
    scripts: ['background.js'],
    type: 'module',
  };
  firefoxManifest.browser_specific_settings = {
    gecko: {
      id: 'sessionsync@sessionsync.app',
      strict_min_version: '121.0',
      data_collection_permissions: {
        required: ['none'],
      },
    },
  };

  const firefoxEntries = [
    { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(firefoxManifest, null, 2)}\n`, 'utf8') },
    ...baseFiles,
  ];
  await writeTree(path.join(DIST_DIR, 'firefox'), firefoxEntries);
  const firefoxXpiPath = path.join(DIST_DIR, `sessionsync-firefox-v${version}.xpi`);
  await fs.writeFile(firefoxXpiPath, createZipBuffer(firefoxEntries));

  console.log(`Built Chrome package:  ${path.relative(ROOT, chromeZipPath)}`);
  console.log(`Built Firefox package: ${path.relative(ROOT, firefoxXpiPath)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
