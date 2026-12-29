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
const HOST_PATH = path.resolve('native-host/host.js');

test('sessionsync CLI and sessionsync-host CLI both output matching versions and extension-path', async () => {
  const ver = await execFileAsync(process.execPath, [CLI_PATH, '--version']);
  assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+$/);

  const hostVer = await execFileAsync(process.execPath, [HOST_PATH, '--version']);
  assert.equal(hostVer.stdout.trim(), ver.stdout.trim());

  const ext = await execFileAsync(process.execPath, [CLI_PATH, 'extension-path']);
  assert.ok(ext.stdout.trim().endsWith('/extension') || ext.stdout.trim().endsWith('\\extension'));

  // Verify SESSIONSYNC_ROOT evergreen Homebrew opt_libexec override
  const optExt = await execFileAsync(process.execPath, [CLI_PATH, 'extension-path'], {
    env: { ...process.env, SESSIONSYNC_ROOT: '/opt/homebrew/opt/sessionsync/libexec' },
  });
  assert.equal(optExt.stdout.trim(), path.join('/opt/homebrew/opt/sessionsync/libexec', 'extension'));
});

test('cmdInstallHost registers only installed browsers without creating folders for absent ones', async () => {
  const { cmdInstallHost } = await import('../bin/sessionsync.js');
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'sessionsync-install-'));
  try {
    const chromeBase = path.join(tmpHome, '.config', 'google-chrome');
    await fs.mkdir(chromeBase, { recursive: true });

    await cmdInstallHost(['--chrome-id', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'], {
      platform: 'linux',
      homeDir: tmpHome,
      env: {},
    });

    const chromeManifest = path.join(chromeBase, 'NativeMessagingHosts', 'com.sessionsync.host.json');
    const stat = await fs.stat(chromeManifest);
    assert.ok(stat.isFile());

    // Uninstalled browsers (e.g. vivaldi) must not have directories created
    await assert.rejects(() => fs.stat(path.join(tmpHome, '.config', 'vivaldi')));
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('extension/parsers and docs/parsers stay byte-for-byte in sync', async () => {
  const extDir = path.resolve('extension/parsers');
  const docsDir = path.resolve('docs/parsers');
  const [extFiles, docsFiles] = await Promise.all([fs.readdir(extDir), fs.readdir(docsDir)]);
  assert.deepEqual(extFiles.sort(), docsFiles.sort());
  for (const name of extFiles) {
    const [a, b] = await Promise.all([
      fs.readFile(path.join(extDir, name)),
      fs.readFile(path.join(docsDir, name)),
    ]);
    assert.equal(Buffer.compare(a, b), 0, `Parser drift detected in ${name}; run npm run sync:parsers`);
  }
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
