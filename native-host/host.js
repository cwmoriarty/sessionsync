#!/usr/bin/env node
/**
 * SessionSync Native Messaging Host (com.sessionsync.host).
 * Speaks standard 4-byte little-endian length-prefixed UTF-8 JSON over stdin/stdout.
 * Strictly read-only on user profile files.
 */

import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanProfiles, isAllowedSessionFilename, expandUserPath } from './scanner.js';
import { parseSessionBuffer } from '../extension/parsers/index.js';

export const HOST_NAME = 'com.sessionsync.host';
export const HOST_VERSION = '0.4.0';
export const MAX_FILE_BYTES = 64 * 1024 * 1024; // 64 MB read safety cap
export const CHUNK_CHAR_LIMIT = 650_000; // Safely below Chrome/Firefox 1 MB Native Messaging limit

/**
 * Encode a JS object into a Native Messaging length-prefixed Buffer.
 */
export function encodeNativeMessage(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const frame = Buffer.allocUnsafe(4 + payload.length);
  frame.writeUInt32LE(payload.length, 0);
  payload.copy(frame, 4);
  return frame;
}

/**
 * Create a streaming frame decoder that invokes onMessage(obj) for each complete message.
 */
export function createMessageDecoder(onMessage) {
  let buffer = Buffer.alloc(0);

  return function push(chunk) {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);

    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (length === 0 || length > 32 * 1024 * 1024) {
        throw new Error(`Invalid Native Messaging frame length: ${length}`);
      }
      if (buffer.length < 4 + length) break;

      const jsonText = buffer.subarray(4, 4 + length).toString('utf8');
      buffer = buffer.subarray(4 + length);
      const parsed = JSON.parse(jsonText);
      onMessage(parsed);
    }
  };
}

/**
 * Handle a single request message and return an array of response messages to send.
 */
export async function handleRequest(msg) {
  const id = msg?.id ?? null;
  const type = msg?.type;

  try {
    if (type === 'ping') {
      return [
        {
          id,
          ok: true,
          name: HOST_NAME,
          version: HOST_VERSION,
          platform: process.platform,
        },
      ];
    }

    if (type === 'scan') {
      const customDir = typeof msg.customDir === 'string' && msg.customDir.trim() ? msg.customDir.trim() : undefined;
      const files = await scanProfiles({ customDir });
      return [
        {
          id,
          ok: true,
          platform: process.platform,
          files,
        },
      ];
    }

    if (type === 'read_file') {
      const filePath = msg?.path;
      if (typeof filePath !== 'string' || filePath.trim().length === 0) {
        return [{ id, ok: false, error: 'Missing file path.' }];
      }

      const requestedPath = path.resolve(expandUserPath(filePath));
      const resolved = await fs.realpath(requestedPath);
      const baseName = path.basename(resolved);
      if (!isAllowedSessionFilename(path.basename(requestedPath)) || !isAllowedSessionFilename(baseName)) {
        return [
          {
            id,
            ok: false,
            error: `Access denied: "${baseName}" is not an allowed browser session or history file.`,
          },
        ];
      }

      const stat = await fs.stat(resolved);
      if (!stat.isFile()) {
        return [{ id, ok: false, error: 'Target path is not a regular file.' }];
      }
      if (stat.size > MAX_FILE_BYTES) {
        return [{ id, ok: false, error: `File exceeds ${MAX_FILE_BYTES / (1024 * 1024)} MB safety limit.` }];
      }

      const buf = await fs.readFile(resolved);
      const session = parseSessionBuffer(buf, {
        sourceName: msg.sourceName || baseName,
      });

      const payload = { id, ok: true, session };
      const serialized = JSON.stringify(payload);
      if (Buffer.byteLength(serialized, 'utf8') <= CHUNK_CHAR_LIMIT) {
        return [payload];
      }

      // Split oversized session JSON into chunks under the 1 MB Native Messaging cap
      const sessionJson = JSON.stringify(session);
      const chunks = [];
      const totalChunks = Math.ceil(sessionJson.length / CHUNK_CHAR_LIMIT);
      for (let i = 0; i < totalChunks; i++) {
        chunks.push({
          id,
          ok: true,
          chunked: true,
          chunkIndex: i,
          totalChunks,
          data: sessionJson.slice(i * CHUNK_CHAR_LIMIT, (i + 1) * CHUNK_CHAR_LIMIT),
        });
      }
      return chunks;
    }

    return [{ id, ok: false, error: `Unknown command: ${String(type)}` }];
  } catch (err) {
    return [{ id, ok: false, error: err?.message || String(err) }];
  }
}

function startStdioHost() {
  let chain = Promise.resolve();

  const writeResponse = (obj) =>
    new Promise((resolve, reject) => {
      const frame = encodeNativeMessage(obj);
      const ok = process.stdout.write(frame, (err) => {
        if (err) reject(err);
      });
      if (ok) resolve();
      else process.stdout.once('drain', resolve);
    });

  const decode = createMessageDecoder((msg) => {
    chain = chain
      .then(async () => {
        const responses = await handleRequest(msg);
        for (const res of responses) {
          await writeResponse(res);
        }
      })
      .catch(async (err) => {
        await writeResponse({ id: msg?.id ?? null, ok: false, error: err?.message || String(err) });
      });
  });

  process.stdin.on('data', (chunk) => {
    try {
      decode(chunk);
    } catch (err) {
      chain = chain.then(() => writeResponse({ ok: false, error: err?.message || String(err) }));
      process.exitCode = 1;
      process.stdin.pause();
    }
  });

  process.stdin.on('end', () => {
    chain.finally(() => {
      process.stdout.end();
    });
  });
}

function printUsage() {
  console.log(`SessionSync Native Messaging helper
Usage:
  sessionsync-host --install [--chrome-id <id>] [--firefox-id <id>]
  sessionsync-host --uninstall
  sessionsync-host --scan [--dir <backup-folder>]
  sessionsync-host --version`);
}

function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : '';
}

async function runCliOrHost() {
  const args = process.argv.slice(2);
  if (args.length > 0) {
    switch (args[0]) {
      case '--version':
      case '-v':
        console.log(HOST_VERSION);
        return;
      case '--help':
      case '-h':
        printUsage();
        return;
      case '--scan': {
        const customDir = getFlagValue(args, '--dir') || undefined;
        const files = await scanProfiles({ customDir });
        console.log(JSON.stringify(files, null, 2));
        return;
      }
      case '--install': {
        const { cmdInstallHost } = await import('../bin/sessionsync.js');
        await cmdInstallHost(args.slice(1));
        return;
      }
      case '--uninstall': {
        const { cmdUninstallHost } = await import('../bin/sessionsync.js');
        await cmdUninstallHost();
        return;
      }
      default:
        if (args[0].startsWith('-') && !args[0].startsWith('--parent-window')) {
          console.error(`Unknown flag: ${args[0]}\n`);
          printUsage();
          process.exitCode = 1;
          return;
        }
        break;
    }
  }

  if (process.stdin.isTTY) {
    printUsage();
    return;
  }

  startStdioHost();
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fsSync.realpathSync(process.argv[1]) === fsSync.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isExecutedDirectly()) {
  runCliOrHost().catch((err) => {
    console.error(err?.message || String(err));
    process.exit(1);
  });
}
