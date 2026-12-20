import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  encodeNativeMessage,
  createMessageDecoder,
  handleRequest,
} from '../native-host/host.js';
import { compressMozLz4 } from '../extension/parsers/index.js';

test('Native Messaging frame encoder and streaming decoder handle split chunks', () => {
  const m1 = encodeNativeMessage({ id: 1, type: 'ping' });
  const m2 = encodeNativeMessage({ id: 2, type: 'scan' });
  const combined = Buffer.concat([m1, m2]);

  const received = [];
  const push = createMessageDecoder((msg) => received.push(msg));

  // Feed 3 bytes at a time to simulate arbitrary stream chunking
  for (let i = 0; i < combined.length; i += 3) {
    push(combined.subarray(i, i + 3));
  }

  assert.deepEqual(received, [
    { id: 1, type: 'ping' },
    { id: 2, type: 'scan' },
  ]);
});

test('handleRequest processes ping and read_file on a mozLz4 session file', async () => {
  const [pingRes] = await handleRequest({ id: 'p1', type: 'ping' });
  assert.equal(pingRes.ok, true);
  assert.equal(pingRes.name, 'com.sessionsync.host');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sessionsync-host-'));
  try {
    const filePath = path.join(tmpDir, 'recovery.jsonlz4');
    const payload = compressMozLz4(
      JSON.stringify({
        windows: [
          {
            tabs: [
              {
                index: 1,
                entries: [{ url: 'https://sessionsync.app/', title: 'SessionSync' }],
              },
            ],
          },
        ],
      })
    );
    await fs.writeFile(filePath, payload);

    const [readRes] = await handleRequest({ id: 'r1', type: 'read_file', path: filePath });
    assert.equal(readRes.ok, true);
    assert.equal(readRes.session.windows[0].tabs[0].url, 'https://sessionsync.app/');

    // Security: reject arbitrary non-session files and symlinks pointing to non-session files
    const secretPath = path.join(tmpDir, 'secrets.json');
    await fs.writeFile(secretPath, JSON.stringify({ secret: 'top-secret' }));
    const [denyDirect] = await handleRequest({ id: 'r2', type: 'read_file', path: secretPath });
    assert.equal(denyDirect.ok, false);
    assert.match(denyDirect.error, /Access denied/);

    const symlinkPath = path.join(tmpDir, 'previous.jsonlz4');
    await fs.symlink(secretPath, symlinkPath);
    const [denySymlink] = await handleRequest({ id: 'r3', type: 'read_file', path: symlinkPath });
    assert.equal(denySymlink.ok, false);
    assert.match(denySymlink.error, /Access denied/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
