import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { scanProfiles, getBrowserRoots, expandUserPath } from '../native-host/scanner.js';
import { compressMozLz4 } from '../extension/parsers/index.js';
import { TARGET_START_PATHS, detectClientOs } from '../extension/parsers/paths.js';

test('TARGET_START_PATHS includes macOS, Windows, and Linux start paths and detectClientOs maps platforms', () => {
  assert.ok(TARGET_START_PATHS.darwin.paths.some((p) => p.path.includes('Google/Chrome/Default/Sessions')));
  assert.ok(TARGET_START_PATHS.win32.paths.some((p) => p.path.includes('%LOCALAPPDATA%')));
  assert.ok(TARGET_START_PATHS.linux.paths.some((p) => p.path.includes('.mozilla/firefox')));
  assert.equal(detectClientOs({ platform: 'MacIntel' }), 'darwin');
  assert.equal(detectClientOs({ platform: 'Win32' }), 'win32');
  assert.equal(detectClientOs({ platform: 'Linux x86_64' }), 'linux');
});

test('getBrowserRoots resolves expected profile locations across darwin, linux, and win32', () => {
  const macRoots = getBrowserRoots({ platform: 'darwin', homeDir: '/Users/alice' });
  assert.ok(macRoots.some((r) => r.browser === 'Google Chrome' && r.dir.includes('Library/Application Support/Google/Chrome')));
  assert.ok(macRoots.some((r) => r.browser === 'Firefox' && r.dir.includes('Library/Application Support/Firefox/Profiles')));
  assert.ok(macRoots.some((r) => r.browser === 'Safari' && r.dir.includes('Containers/com.apple.Safari/Data/Library/Safari')));

  const linuxRoots = getBrowserRoots({ platform: 'linux', homeDir: '/home/alice', env: {} });
  assert.ok(linuxRoots.some((r) => r.browser === 'Google Chrome' && r.dir.includes('.config/google-chrome')));
  assert.ok(linuxRoots.some((r) => r.browser === 'Firefox' && r.dir.includes('.mozilla/firefox')));

  const winRoots = getBrowserRoots({
    platform: 'win32',
    homeDir: 'C:\\Users\\alice',
    env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', APPDATA: 'C:\\Users\\alice\\AppData\\Roaming' },
  });
  assert.ok(winRoots.some((r) => r.browser === 'Google Chrome' && r.dir.includes('Google') && r.dir.includes('User Data')));
  assert.ok(winRoots.some((r) => r.browser === 'Firefox' && r.dir.includes('Mozilla') && r.dir.includes('Profiles')));
});

test('scanProfiles discovers Chromium Sessions and Firefox sessionstore-backups in a simulated home dir', async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'sessionsync-scan-'));
  try {
    // Simulate Linux layout
    const chromeSessions = path.join(tmpHome, '.config', 'google-chrome', 'Default', 'Sessions');
    await fs.mkdir(chromeSessions, { recursive: true });
    await fs.writeFile(
      path.join(tmpHome, '.config', 'google-chrome', 'Default', 'Preferences'),
      JSON.stringify({ profile: { name: 'Work' } })
    );
    await fs.writeFile(path.join(chromeSessions, 'Session_13378900000'), Buffer.from('SNSS\x03\x00\x00\x00'));
    await fs.writeFile(path.join(chromeSessions, 'Tabs_13378900001'), Buffer.from('SNSS\x03\x00\x00\x00'));

    const ffBackups = path.join(tmpHome, '.mozilla', 'firefox', 'abcd1234.default-release', 'sessionstore-backups');
    await fs.mkdir(ffBackups, { recursive: true });
    await fs.writeFile(path.join(ffBackups, 'recovery.jsonlz4'), compressMozLz4('{"windows":[]}'));

    const backupDir = path.join(tmpHome, 'my-backup');
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(path.join(backupDir, 'previous.jsonlz4'), compressMozLz4('{"windows":[]}'));

    const found = await scanProfiles({
      platform: 'linux',
      homeDir: tmpHome,
      env: {},
      customDir: backupDir,
    });

    assert.equal(found.length, 4);
    assert.ok(found.some((f) => f.browser === 'Google Chrome' && f.profile === 'Work (Default)' && f.name === 'Session_13378900000'));
    assert.ok(found.some((f) => f.browser === 'Google Chrome' && f.name === 'Tabs_13378900001'));
    assert.ok(found.some((f) => f.browser === 'Firefox' && f.name === 'sessionstore-backups/recovery.jsonlz4'));
    assert.ok(found.some((f) => f.browser === 'Backup Folder' && f.name === 'previous.jsonlz4'));

    // Verify ~/... expansion works in scanProfiles customDir
    const viaTilde = await scanProfiles({
      platform: 'linux',
      homeDir: tmpHome,
      env: {},
      customDir: '~/my-backup',
    });
    assert.ok(viaTilde.some((f) => f.browser === 'Backup Folder' && f.name === 'previous.jsonlz4'));
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('expandUserPath expands ~, $HOME, and %VAR% placeholders', () => {
  assert.equal(expandUserPath('~/Backups', { homeDir: '/Users/alice', env: {} }), path.join('/Users/alice', 'Backups'));
  assert.equal(expandUserPath('$HOME/Backups', { homeDir: '/Users/alice', env: {} }), path.join('/Users/alice', 'Backups'));
  assert.equal(
    expandUserPath('%LOCALAPPDATA%\\Google\\Chrome', {
      homeDir: 'C:\\Users\\alice',
      env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
    }),
    'C:\\Users\\alice\\AppData\\Local\\Google\\Chrome'
  );
});
