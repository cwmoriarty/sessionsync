import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { compressMozLz4 } from '../extension/parsers/index.js';

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve('bin/sessionsync.js');

test('sessionsync CLI outputs version and extension-path', async () => {
  const ver = await execFileAsync(process.execPath, [CLI_PATH, '--version']);
  assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+$/);

  const ext = await execFileAsync(process.execPath, [CLI_PATH, 'extension-path']);
  assert.ok(ext.stdout.trim().endsWith('/extension') || ext.stdout.trim().endsWith('\\extension'));
});

test('sessionsync CLI dumps a mozLz4 session file to JSON and Markdown', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sessionsync-cli-'));
  try {
    const filePath = path.join(tmpDir, 'recovery.jsonlz4');
    await fs.writeFile(
      filePath,
      compressMozLz4(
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
      )
    );

    const jsonOut = await execFileAsync(process.execPath, [CLI_PATH, 'dump', filePath, '--json']);
    const parsed = JSON.parse(jsonOut.stdout);
    assert.equal(parsed.windows[0].tabs[0].url, 'https://sessionsync.app/');

    const mdOut = await execFileAsync(process.execPath, [CLI_PATH, 'dump', filePath, '--markdown']);
    assert.match(mdOut.stdout, /\[SessionSync\]\(https:\/\/sessionsync\.app\/\)/);

    const currentPath = path.join(tmpDir, 'current.json');
    await fs.writeFile(currentPath, JSON.stringify([{ url: 'https://other.example.com/', title: 'Other' }]));
    const diffOut = await execFileAsync(process.execPath, [CLI_PATH, 'diff', filePath, currentPath, '--json']);
    const diffParsed = JSON.parse(diffOut.stdout);
    assert.equal(diffParsed.missingTabs.length, 1);
    assert.equal(diffParsed.missingTabs[0].url, 'https://sessionsync.app/');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
