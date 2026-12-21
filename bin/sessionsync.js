#!/usr/bin/env node
/**
 * SessionSync CLI.
 * Commands:
 *   sessionsync scan [--dir <folder>] [--json]
 *   sessionsync dump <file> [--json | --markdown]
 *   sessionsync diff <backup-file> <current-file> [--json | --markdown]
 *   sessionsync install-host [--chrome-id <id>] [--firefox-id <id>]
 *   sessionsync uninstall-host
 *   sessionsync extension-path
 *   sessionsync --version
 */

import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { scanProfiles } from '../native-host/scanner.js';
import { parseSessionBuffer, sessionToMarkdown, diffSessions } from '../extension/parsers/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const HOST_NAME = 'com.sessionsync.host';
const DEFAULT_CHROME_ID = process.env.SESSIONSYNC_CHROME_ID || '';
const DEFAULT_FIREFOX_ID = 'sessionsync@sessionsync.app';

async function getVersion() {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  return pkg.version || '0.1.0';
}

function printHelp() {
  console.log(`SessionSync — local browser session & tab recovery

Usage:
  sessionsync scan [--dir <backup-folder>] [--json]
  sessionsync dump <session-file> [--json | --markdown]
  sessionsync diff <backup-file> <current-file> [--json | --markdown]
  sessionsync install-host [--chrome-id <extension-id>] [--firefox-id <gecko-id>]
  sessionsync uninstall-host
  sessionsync extension-path
  sessionsync --version`);
}

function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  return '';
}

function getNativeHostDirs(platform = process.platform, homeDir = os.homedir(), env = process.env) {
  if (platform === 'darwin') {
    const appSupport = path.join(homeDir, 'Library', 'Application Support');
    return {
      launcherDir: path.join(appSupport, 'SessionSync'),
      chromium: [
        path.join(appSupport, 'Google', 'Chrome', 'NativeMessagingHosts'),
        path.join(appSupport, 'Chromium', 'NativeMessagingHosts'),
        path.join(appSupport, 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts'),
        path.join(appSupport, 'Microsoft Edge', 'NativeMessagingHosts'),
        path.join(appSupport, 'Arc', 'User Data', 'NativeMessagingHosts'),
        path.join(appSupport, 'Vivaldi', 'NativeMessagingHosts'),
      ],
      firefox: [path.join(appSupport, 'Mozilla', 'NativeMessagingHosts')],
    };
  }
  if (platform === 'linux') {
    const configDir = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
    const dataDir = env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share');
    return {
      launcherDir: path.join(dataDir, 'sessionsync'),
      chromium: [
        path.join(configDir, 'google-chrome', 'NativeMessagingHosts'),
        path.join(configDir, 'chromium', 'NativeMessagingHosts'),
        path.join(configDir, 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts'),
        path.join(configDir, 'microsoft-edge', 'NativeMessagingHosts'),
        path.join(configDir, 'vivaldi', 'NativeMessagingHosts'),
      ],
      firefox: [path.join(homeDir, '.mozilla', 'native-messaging-hosts')],
    };
  }
  return null;
}

async function cmdScan(args) {
  const customDir = getFlagValue(args, '--dir') || undefined;
  const asJson = args.includes('--json');
  const files = await scanProfiles({ customDir });

  if (asJson) {
    console.log(JSON.stringify(files, null, 2));
    return;
  }

  if (files.length === 0) {
    console.log('No browser session files found.');
    return;
  }

  for (const file of files) {
    const ts = new Date(file.mtime).toISOString().slice(0, 16).replace('T', ' ');
    const kb = (file.size / 1024).toFixed(1);
    console.log(`${ts}  ${kb.padStart(7)} KB  [${file.browser} / ${file.profile}]  ${file.path}`);
  }
}

async function cmdDump(args) {
  const asJson = args.includes('--json');
  const asMd = args.includes('--markdown') || args.includes('--md');
  const filePath = args.find((a) => !a.startsWith('-'));

  if (!filePath) {
    console.error('Usage: sessionsync dump <session-file> [--json | --markdown]');
    process.exitCode = 1;
    return;
  }

  const resolved = path.resolve(filePath);
  const buf = await fs.readFile(resolved);
  const session = parseSessionBuffer(buf, { sourceName: path.basename(resolved) });

  if (asJson) {
    console.log(JSON.stringify(session, null, 2));
    return;
  }

  if (asMd) {
    console.log(sessionToMarkdown(session));
    return;
  }

  console.log(`${session.sourceName} (${session.format}) — ${session.stats.totalUrls} tab(s) across ${session.stats.windows} window(s)`);
  for (const win of session.windows) {
    console.log(`\n## ${win.title} (${win.tabs.length})`);
    for (const tab of win.tabs) {
      console.log(`  - ${tab.title}\n    ${tab.url}`);
    }
  }
  if (session.closedWindows.length > 0) {
    console.log(`\n## Closed Windows (${session.closedWindows.length})`);
    for (const win of session.closedWindows) {
      console.log(`  ### ${win.title} (${win.tabs.length})`);
      for (const tab of win.tabs) {
        console.log(`    - ${tab.title}\n      ${tab.url}`);
      }
    }
  }
  if (session.closedTabs.length > 0) {
    console.log(`\n## Recently Closed Tabs (${session.closedTabs.length})`);
    for (const tab of session.closedTabs) {
      console.log(`  - ${tab.title}\n    ${tab.url}`);
    }
  }
}

async function cmdDiff(args) {
  const asJson = args.includes('--json');
  const asMd = args.includes('--markdown') || args.includes('--md');
  const positional = args.filter((a) => !a.startsWith('-'));
  if (positional.length < 2) {
    console.error('Usage: sessionsync diff <backup-file> <current-file> [--json | --markdown]');
    process.exitCode = 1;
    return;
  }

  const [backupPath, currentPath] = positional.map((p) => path.resolve(p));
  const [backupBuf, currentBuf] = await Promise.all([fs.readFile(backupPath), fs.readFile(currentPath)]);
  const backup = parseSessionBuffer(backupBuf, { sourceName: path.basename(backupPath) });
  const current = parseSessionBuffer(currentBuf, { sourceName: path.basename(currentPath) });
  const diff = diffSessions(backup, current);

  if (asJson) {
    console.log(JSON.stringify(diff, null, 2));
    return;
  }
  if (asMd) {
    console.log(sessionToMarkdown(diff.missingSession));
    return;
  }

  console.log(
    `Missing from ${diff.baselineName}: ${diff.missingTabs.length} unique tab(s) (${diff.sharedTabs.length} already present, ${diff.missingDuplicates} duplicate(s) skipped)`
  );
  for (const win of diff.missingSession.windows) {
    console.log(`\n## ${win.title} (${win.tabs.length})`);
    for (const tab of win.tabs) {
      console.log(`  - ${tab.title}\n    ${tab.url}`);
    }
  }
}

export async function cmdInstallHost(args) {
  const dirs = getNativeHostDirs();
  if (!dirs) {
    console.error('Use native-host\\install.ps1 on Windows.');
    process.exitCode = 1;
    return;
  }

  const chromeId = getFlagValue(args, '--chrome-id') || DEFAULT_CHROME_ID;
  if (chromeId && !/^[a-p]{32}$/.test(chromeId)) {
    console.error(`Invalid --chrome-id "${chromeId}" (expected 32 lowercase letters a-p from chrome://extensions).`);
    process.exitCode = 1;
    return;
  }
  const firefoxId = getFlagValue(args, '--firefox-id') || DEFAULT_FIREFOX_ID;
  const hostJs = path.join(ROOT_DIR, 'native-host', 'host.js');

  await fs.mkdir(dirs.launcherDir, { recursive: true });
  const launcherPath = path.join(dirs.launcherDir, 'run-host.sh');
  const launcherScript = `#!/usr/bin/env bash\nexec "${process.execPath}" "${hostJs}" "$@"\n`;
  await fs.writeFile(launcherPath, launcherScript, { mode: 0o755 });
  await fs.chmod(launcherPath, 0o755);

  const originId = chromeId || 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  if (!chromeId) {
    console.warn('Note: No --chrome-id supplied. Re-run with: sessionsync install-host --chrome-id <extension-id>');
  }

  const chromiumManifest = JSON.stringify(
    {
      name: HOST_NAME,
      description: 'SessionSync local browser profile scanner (read-only)',
      path: launcherPath,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${originId}/`],
    },
    null,
    2
  );

  for (const dir of dirs.chromium) {
    await fs.mkdir(dir, { recursive: true });
    const target = path.join(dir, `${HOST_NAME}.json`);
    await fs.writeFile(target, `${chromiumManifest}\n`, 'utf8');
    console.log(`Installed: ${target}`);
  }

  const firefoxManifest = JSON.stringify(
    {
      name: HOST_NAME,
      description: 'SessionSync local browser profile scanner (read-only)',
      path: launcherPath,
      type: 'stdio',
      allowed_extensions: [firefoxId],
    },
    null,
    2
  );

  for (const dir of dirs.firefox) {
    await fs.mkdir(dir, { recursive: true });
    const target = path.join(dir, `${HOST_NAME}.json`);
    await fs.writeFile(target, `${firefoxManifest}\n`, 'utf8');
    console.log(`Installed: ${target}`);
  }

  console.log('Done. Reload SessionSync in your browser to scan local profiles.');
}

export async function cmdUninstallHost() {
  const dirs = getNativeHostDirs();
  if (!dirs) {
    console.error('On Windows, remove the HKCU NativeMessagingHosts registry keys.');
    process.exitCode = 1;
    return;
  }

  const targets = [
    ...dirs.chromium.map((d) => path.join(d, `${HOST_NAME}.json`)),
    ...dirs.firefox.map((d) => path.join(d, `${HOST_NAME}.json`)),
    path.join(dirs.launcherDir, 'run-host.sh'),
  ];

  for (const file of targets) {
    try {
      await fs.unlink(file);
      console.log(`Removed: ${file}`);
    } catch {
      // ignore missing
    }
  }
  console.log('Done.');
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    printHelp();
    return;
  }

  if (cmd === '-v' || cmd === '--version' || cmd === 'version') {
    console.log(await getVersion());
    return;
  }

  if (cmd === 'extension-path') {
    console.log(path.join(ROOT_DIR, 'extension'));
    return;
  }

  if (cmd === 'scan') {
    await cmdScan(args.slice(1));
    return;
  }

  if (cmd === 'dump') {
    await cmdDump(args.slice(1));
    return;
  }

  if (cmd === 'diff') {
    await cmdDiff(args.slice(1));
    return;
  }

  if (cmd === 'install-host') {
    await cmdInstallHost(args.slice(1));
    return;
  }

  if (cmd === 'uninstall-host') {
    await cmdUninstallHost();
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exitCode = 1;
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
  main().catch((err) => {
    console.error(err?.message || String(err));
    process.exit(1);
  });
}
