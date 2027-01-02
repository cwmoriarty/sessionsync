/**
 * Cross-platform browser profile scanner for macOS (darwin), Linux (linux), and Windows (win32).
 * Strictly read-only: only lists and stats session/backup files without modifying profiles.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const CHROMIUM_FILE_RE = /^(Session|Tabs)_\d+$/;
const FIREFOX_FILE_RE = /^(sessionstore|recovery|previous|upgrade).*\.jsonlz4$|^recovery\.baklz4$|^sessionstore\.js$|^places\.sqlite$/i;
const SAFARI_FILES = new Set([
  'LastSession.plist',
  'RecentlyClosedTabs.plist',
  'CloudTabs.db',
  'SafariTabs.db',
  'History.db',
]);
const CHROMIUM_FALLBACK_FILES = new Set(['History']);
const MAX_BACKUP_SCAN_FILES = 500;

/**
 * Strict filename allowlist used by both the scanner and Native Messaging read_file
 * so the native host can never be coerced into reading arbitrary system or credential files.
 */
/**
 * Expand leading `~`, `$HOME`, and Windows `%VAR%` environment placeholders
 * so paths copied from Target Start Paths work directly in custom folder scans and CLI commands.
 */
export function expandUserPath(rawPath, { homeDir = os.homedir(), env = process.env } = {}) {
  if (typeof rawPath !== 'string') return '';
  let out = rawPath.trim();
  if (!out) return '';

  if (out === '~') {
    out = homeDir;
  } else if (out.startsWith('~/') || out.startsWith('~\\')) {
    out = path.join(homeDir, out.slice(2));
  } else if (out === '$HOME') {
    out = homeDir;
  } else if (out.startsWith('$HOME/') || out.startsWith('$HOME\\')) {
    out = path.join(homeDir, out.slice(6));
  }

  out = out.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (match, name) => {
    const val = env?.[name] ?? env?.[name.toUpperCase()];
    return typeof val === 'string' && val.length > 0 ? val : match;
  });

  return out;
}

export function isAllowedSessionFilename(filename) {
  if (typeof filename !== 'string' || filename.length === 0) return false;
  return (
    CHROMIUM_FILE_RE.test(filename) ||
    FIREFOX_FILE_RE.test(filename) ||
    SAFARI_FILES.has(filename) ||
    CHROMIUM_FALLBACK_FILES.has(filename)
  );
}

export function getBrowserRoots({
  platform = process.platform,
  homeDir = os.homedir(),
  env = process.env,
} = {}) {
  const roots = [];

  if (platform === 'darwin') {
    const appSupport = path.join(homeDir, 'Library', 'Application Support');
    roots.push(
      { browser: 'Google Chrome', engine: 'chromium', dir: path.join(appSupport, 'Google', 'Chrome') },
      { browser: 'Google Chrome Beta', engine: 'chromium', dir: path.join(appSupport, 'Google', 'Chrome Beta') },
      { browser: 'Google Chrome Canary', engine: 'chromium', dir: path.join(appSupport, 'Google', 'Chrome Canary') },
      { browser: 'Chromium', engine: 'chromium', dir: path.join(appSupport, 'Chromium') },
      { browser: 'Brave', engine: 'chromium', dir: path.join(appSupport, 'BraveSoftware', 'Brave-Browser') },
      { browser: 'Microsoft Edge', engine: 'chromium', dir: path.join(appSupport, 'Microsoft Edge') },
      { browser: 'Arc', engine: 'chromium', dir: path.join(appSupport, 'Arc', 'User Data') },
      { browser: 'Vivaldi', engine: 'chromium', dir: path.join(appSupport, 'Vivaldi') },
      { browser: 'Firefox', engine: 'firefox', dir: path.join(appSupport, 'Firefox', 'Profiles') },
      { browser: 'Safari', engine: 'safari', dir: path.join(homeDir, 'Library', 'Containers', 'com.apple.Safari', 'Data', 'Library', 'Safari') },
      { browser: 'Safari', engine: 'safari', dir: path.join(homeDir, 'Library', 'Safari') },
      { browser: 'Zen Browser', engine: 'firefox', dir: path.join(appSupport, 'zen', 'Profiles') },
      { browser: 'LibreWolf', engine: 'firefox', dir: path.join(appSupport, 'librewolf', 'Profiles') }
    );
  } else if (platform === 'linux') {
    const configDir = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
    roots.push(
      { browser: 'Google Chrome', engine: 'chromium', dir: path.join(configDir, 'google-chrome') },
      { browser: 'Google Chrome Beta', engine: 'chromium', dir: path.join(configDir, 'google-chrome-beta') },
      { browser: 'Chromium', engine: 'chromium', dir: path.join(configDir, 'chromium') },
      { browser: 'Brave', engine: 'chromium', dir: path.join(configDir, 'BraveSoftware', 'Brave-Browser') },
      { browser: 'Microsoft Edge', engine: 'chromium', dir: path.join(configDir, 'microsoft-edge') },
      { browser: 'Vivaldi', engine: 'chromium', dir: path.join(configDir, 'vivaldi') },
      { browser: 'Firefox', engine: 'firefox', dir: path.join(homeDir, '.mozilla', 'firefox') },
      { browser: 'Firefox (Snap)', engine: 'firefox', dir: path.join(homeDir, 'snap', 'firefox', 'common', '.mozilla', 'firefox') },
      { browser: 'Firefox (Flatpak)', engine: 'firefox', dir: path.join(homeDir, '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox') },
      { browser: 'Zen Browser', engine: 'firefox', dir: path.join(homeDir, '.zen') },
      { browser: 'Zen Browser (Flatpak)', engine: 'firefox', dir: path.join(homeDir, '.var', 'app', 'app.zen_browser.zen', '.zen') },
      { browser: 'LibreWolf', engine: 'firefox', dir: path.join(homeDir, '.librewolf') }
    );
  } else if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    roots.push(
      { browser: 'Google Chrome', engine: 'chromium', dir: path.join(localAppData, 'Google', 'Chrome', 'User Data') },
      { browser: 'Google Chrome Beta', engine: 'chromium', dir: path.join(localAppData, 'Google', 'Chrome Beta', 'User Data') },
      { browser: 'Chromium', engine: 'chromium', dir: path.join(localAppData, 'Chromium', 'User Data') },
      { browser: 'Brave', engine: 'chromium', dir: path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data') },
      { browser: 'Microsoft Edge', engine: 'chromium', dir: path.join(localAppData, 'Microsoft', 'Edge', 'User Data') },
      { browser: 'Vivaldi', engine: 'chromium', dir: path.join(localAppData, 'Vivaldi', 'User Data') },
      { browser: 'Firefox', engine: 'firefox', dir: path.join(appData, 'Mozilla', 'Firefox', 'Profiles') },
      { browser: 'Zen Browser', engine: 'firefox', dir: path.join(appData, 'zen', 'Profiles') },
      { browser: 'LibreWolf', engine: 'firefox', dir: path.join(appData, 'librewolf', 'Profiles') }
    );
  }

  return roots;
}

async function safeReaddir(dir) {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function safeStat(filePath) {
  try {
    return await fs.stat(filePath);
  } catch {
    return null;
  }
}

async function readChromiumProfileName(profileDir, fallbackName) {
  try {
    const raw = await fs.readFile(path.join(profileDir, 'Preferences'), 'utf8');
    const prefs = JSON.parse(raw);
    const name = prefs?.profile?.name;
    if (typeof name === 'string' && name.trim().length > 0 && name !== fallbackName) {
      return `${name.trim()} (${fallbackName})`;
    }
  } catch {
    // Ignore missing or unreadable Preferences
  }
  return fallbackName;
}

function classifyFormat(filename) {
  if (filename.toLowerCase().endsWith('.jsonlz4') || filename.toLowerCase().endsWith('.baklz4')) {
    return 'mozlz4';
  }
  if (filename.startsWith('Session_')) return 'snss-session';
  if (filename.startsWith('Tabs_')) return 'snss-tabs';
  if (filename.toLowerCase().endsWith('.js') || filename.toLowerCase().endsWith('.json')) {
    return 'json';
  }
  if (filename.toLowerCase().endsWith('.plist')) return 'safari-plist';
  if (filename === 'CloudTabs.db') return 'safari-cloudtabs';
  if (filename === 'SafariTabs.db') return 'safari-tabsdb';
  if (filename === 'History.db') return 'safari-history';
  if (filename === 'History') return 'chrome-history';
  if (filename.toLowerCase() === 'places.sqlite') return 'firefox-places';
  return 'unknown';
}

async function scanChromiumRoot(root) {
  const results = [];
  const entries = await safeReaddir(root.dir);

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const profileDir = path.join(root.dir, entry.name);
    const sessionsDir = path.join(profileDir, 'Sessions');
    const sessionEntries = await safeReaddir(sessionsDir);
    const historyPath = path.join(profileDir, 'History');
    const historyStat = await safeStat(historyPath);
    const hasHistory = Boolean(historyStat && historyStat.isFile() && historyStat.size > 0);
    if (sessionEntries.length === 0 && !hasHistory) continue;

    const profileLabel = await readChromiumProfileName(profileDir, entry.name);

    for (const file of sessionEntries) {
      if (!file.isFile() || !CHROMIUM_FILE_RE.test(file.name)) continue;
      const fullPath = path.join(sessionsDir, file.name);
      const stat = await safeStat(fullPath);
      if (!stat || !stat.isFile() || stat.size === 0) continue;

      results.push({
        browser: root.browser,
        engine: 'chromium',
        profile: profileLabel,
        name: file.name,
        path: fullPath,
        format: classifyFormat(file.name),
        size: stat.size,
        mtime: Math.floor(stat.mtimeMs),
      });
    }

    // Also discover Chromium History SQLite database as fallback recovery source
    if (hasHistory) {
      results.push({
        browser: root.browser,
        engine: 'chromium',
        profile: profileLabel,
        name: 'History (fallback)',
        path: historyPath,
        format: 'chrome-history',
        size: historyStat.size,
        mtime: Math.floor(historyStat.mtimeMs),
      });
    }
  }

  return results;
}

async function scanFirefoxRoot(root) {
  const results = [];
  const entries = await safeReaddir(root.dir);

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const profileDir = path.join(root.dir, entry.name);
    const candidateDirs = [profileDir, path.join(profileDir, 'sessionstore-backups')];

    for (const dir of candidateDirs) {
      const files = await safeReaddir(dir);
      for (const file of files) {
        if (!file.isFile() || !FIREFOX_FILE_RE.test(file.name)) continue;
        const fullPath = path.join(dir, file.name);
        const stat = await safeStat(fullPath);
        if (!stat || !stat.isFile() || stat.size === 0) continue;

        results.push({
          browser: root.browser,
          engine: 'firefox',
          profile: entry.name,
          name: dir.endsWith('sessionstore-backups') ? `sessionstore-backups/${file.name}` : file.name,
          path: fullPath,
          format: classifyFormat(file.name),
          size: stat.size,
          mtime: Math.floor(stat.mtimeMs),
        });
      }
    }
  }

  return results;
}

async function scanSafariRoot(root) {
  const results = [];
  const entries = await safeReaddir(root.dir);

  for (const file of entries) {
    if (!file.isFile() || !SAFARI_FILES.has(file.name)) continue;
    const fullPath = path.join(root.dir, file.name);
    const stat = await safeStat(fullPath);
    if (!stat || !stat.isFile() || stat.size === 0) continue;

    const profile =
      file.name === 'CloudTabs.db'
        ? 'iCloud Tabs'
        : file.name === 'SafariTabs.db'
          ? 'Tab Groups'
          : file.name === 'History.db'
            ? 'History'
            : 'Default';
    results.push({
      browser: root.browser,
      engine: 'safari',
      profile,
      name: file.name === 'History.db' ? 'History.db (fallback)' : file.name,
      path: fullPath,
      format: classifyFormat(file.name),
      size: stat.size,
      mtime: Math.floor(stat.mtimeMs),
    });
  }

  return results;
}

/**
 * Recursively scan a custom backup directory (e.g. Time Machine or copied profile folder).
 */
export async function scanBackupDirectory(rootDir, maxDepth = 5, envOptions = {}) {
  const expandedRoot = expandUserPath(rootDir, envOptions);
  if (!expandedRoot) return [];
  const results = [];
  const visitedDirs = new Set();

  async function walk(dir, depth) {
    if (depth > maxDepth || results.length >= MAX_BACKUP_SCAN_FILES) return;
    let realDir;
    try {
      realDir = await fs.realpath(dir);
    } catch {
      return;
    }
    if (visitedDirs.has(realDir)) return;
    visitedDirs.add(realDir);

    const entries = await safeReaddir(dir);
    for (const entry of entries) {
      if (results.length >= MAX_BACKUP_SCAN_FILES) return;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'Cache') continue;
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        if (isAllowedSessionFilename(entry.name)) {
          const stat = await safeStat(fullPath);
          if (!stat || stat.size === 0) continue;
          const rel = path.relative(expandedRoot, fullPath);
          const format = classifyFormat(entry.name);
          results.push({
            browser: 'Backup Folder',
            engine: format.startsWith('safari')
              ? 'safari'
              : format === 'mozlz4' || format === 'firefox-places'
                ? 'firefox'
                : 'chromium',
            profile: path.dirname(rel) === '.' ? path.basename(expandedRoot) : path.dirname(rel),
            name: entry.name,
            path: fullPath,
            format,
            size: stat.size,
            mtime: Math.floor(stat.mtimeMs),
          });
        }
      }
    }
  }

  await walk(expandedRoot, 0);
  results.sort((a, b) => b.mtime - a.mtime);
  return results;
}

/**
 * Scan standard user profile directories (and optional custom backup directory) for session files.
 */
export async function scanProfiles(options = {}) {
  const roots = getBrowserRoots(options);
  const tasks = roots.map((root) => {
    if (root.engine === 'chromium') return scanChromiumRoot(root);
    if (root.engine === 'firefox') return scanFirefoxRoot(root);
    if (root.engine === 'safari') return scanSafariRoot(root);
    return Promise.resolve([]);
  });
  if (options.customDir) {
    tasks.push(scanBackupDirectory(options.customDir, 5, options));
  }

  const found = (await Promise.all(tasks)).flat();

  // Deduplicate by resolved path and sort newest first
  const seen = new Set();
  const deduped = [];
  for (const item of found) {
    const key = path.resolve(item.path);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ ...item, id: key });
  }

  deduped.sort((a, b) => b.mtime - a.mtime);
  return deduped;
}
