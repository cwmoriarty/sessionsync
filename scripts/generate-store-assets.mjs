#!/usr/bin/env node
/**
 * Captures real Chrome-rendered store assets for Chrome Web Store & Firefox AMO:
 *   - store-assets/screenshot-1-viewer.png  (1280x800)
 *   - store-assets/screenshot-2-diff.png    (1280x800)
 *   - store-assets/screenshot-3-paths.png   (1280x800)
 *   - store-assets/promo-tile-440x280.png   (440x280)
 *
 * Uses only clean public sample URLs (no personal browsing history).
 */

import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension');
const OUT_DIR = path.join(ROOT, 'store-assets');

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

async function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    try {
      await fs.access(p);
      return p;
    } catch {
      // try next
    }
  }
  throw new Error('Could not locate Google Chrome / Chromium binary. Set CHROME_BIN.');
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

const SAMPLE_DATA_SCRIPT = `
<script>
(function() {
  const mode = new URLSearchParams(location.search).get('scene') || 'viewer';
  const now = Date.UTC(2026, 11, 16, 16, 30, 0);

  const chromeSession = {
    sourceName: 'Google Chrome (Work) — Session_13441820400000000',
    format: 'snss-session',
    browserHint: 'Chromium',
    timestamp: now - 1000 * 60 * 12,
    windows: [
      {
        id: 'w1',
        title: 'Window 1',
        tabs: [
          { id: 't1', title: 'SessionSync — Browser Session & Tab Recovery', url: 'https://sessionsync.app/', pinned: true, group: null },
          { id: 't2', title: 'cwmoriarty/sessionsync · GitHub', url: 'https://github.com/cwmoriarty/sessionsync', pinned: false, group: { id: 'g1', title: 'Release', color: 'green', collapsed: false } },
          { id: 't3', title: 'Chrome Extensions Manifest V3 Documentation', url: 'https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3', pinned: false, group: { id: 'g1', title: 'Release', color: 'green', collapsed: false } },
          { id: 't4', title: 'MDN Web Docs — SubtleCrypto API', url: 'https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto', pinned: false, group: { id: 'g2', title: 'Specs', color: 'blue', collapsed: false } },
          { id: 't5', title: 'SQLite Database File Format Specification', url: 'https://www.sqlite.org/fileformat.html', pinned: false, group: { id: 'g2', title: 'Specs', color: 'blue', collapsed: false } },
        ],
      },
      {
        id: 'w2',
        title: 'Window 2',
        tabs: [
          { id: 't6', title: 'Milkweed.app — Receipt Sync & Itemized Splits', url: 'https://milkweed.app/', pinned: false, group: null },
          { id: 't7', title: 'Hacker News', url: 'https://news.ycombinator.com/', pinned: false, group: null },
          { id: 't8', title: 'Mozilla Sync Storage 1.5 Protocol', url: 'https://mozilla-services.readthedocs.io/en/latest/storage/apis-1.5.html', pinned: false, group: { id: 'g3', title: 'Sync', color: 'purple', collapsed: false } },
        ],
      },
    ],
    closedWindows: [],
    closedTabs: [
      { id: 'c1', title: 'RFC 7518 — JSON Web Algorithms (JWA)', url: 'https://datatracker.ietf.org/doc/html/rfc7518', pinned: false },
    ],
    warnings: [],
    stats: { windows: 2, tabs: 8, closedWindows: 0, closedTabs: 1, totalUrls: 9 },
  };

  const openSession = {
    sourceName: 'Currently Open Tabs',
    format: 'live-open',
    browserHint: 'Live Browser',
    timestamp: now,
    windows: [
      {
        id: 'open-1',
        title: 'Open Window 1',
        tabs: [
          { id: 'o1', title: 'SessionSync', url: 'https://sessionsync.app/' },
          { id: 'o2', title: 'GitHub', url: 'https://github.com/cwmoriarty/sessionsync' },
          { id: 'o3', title: 'Milkweed', url: 'https://milkweed.app/' },
        ],
      },
    ],
    closedWindows: [],
    closedTabs: [],
    warnings: [],
  };

  const safariCloud = {
    sourceName: 'Safari (iCloud Tabs) — CloudTabs.db',
    format: 'safari-cloudtabs',
    browserHint: 'Safari (iCloud Tabs)',
    timestamp: now - 1000 * 60 * 35,
    windows: [
      {
        id: 's1',
        title: 'iPhone 17 Pro',
        tabs: [
          { id: 'st1', title: 'SessionSync — Local Backup Inspector', url: 'https://sessionsync.app/#inspector', pinned: false },
          { id: 'st2', title: 'WebKit Release Notes', url: 'https://webkit.org/blog/', pinned: false },
        ],
      },
      {
        id: 's2',
        title: 'MacBook Pro',
        tabs: [
          { id: 'st3', title: 'cwmoriarty.com', url: 'https://cwmoriarty.com/', pinned: true },
          { id: 'st4', title: 'Homebrew Formula Cookbook', url: 'https://docs.brew.sh/Formula-Cookbook', pinned: false },
        ],
      },
    ],
    closedWindows: [],
    closedTabs: [],
    warnings: [],
    stats: { windows: 2, tabs: 4, closedWindows: 0, closedTabs: 0, totalUrls: 4 },
  };

  const localFiles = [
    { browser: 'Google Chrome', profile: 'Work (Default)', name: 'Session_13441820400000000', path: '/mock/chrome-session', format: 'snss-session', size: 18420, mtime: now - 1000 * 60 * 12 },
    { browser: 'Firefox', profile: 'default-release', name: 'sessionstore-backups/recovery.jsonlz4', path: '/mock/ff-recovery', format: 'mozlz4', size: 64310, mtime: now - 1000 * 60 * 24 },
    { browser: 'Safari', profile: 'iCloud Tabs', name: 'CloudTabs.db', path: '/mock/safari-cloudtabs', format: 'safari-cloudtabs', size: 118784, mtime: now - 1000 * 60 * 35 },
    { browser: 'Safari', profile: 'Default', name: 'LastSession.plist', path: '/mock/safari-last', format: 'safari-plist', size: 22190, mtime: now - 1000 * 60 * 50 },
    { browser: 'Google Chrome', profile: 'Work (Default)', name: 'History (fallback)', path: '/mock/chrome-history', format: 'chrome-history', size: 2457600, mtime: now - 1000 * 60 * 5 },
  ];

  window.chrome = {
    runtime: {
      id: 'sessionsyncdemoextensionid000000',
      sendMessage: async (msg) => {
        if (msg.type === 'get_live_sessions') {
          return {
            ok: true,
            data: {
              openNow: openSession,
              recentlyClosed: { sourceName: 'Recently Closed', format: 'live-sessions', windows: [], closedWindows: [], closedTabs: chromeSession.closedTabs, warnings: [] },
              syncedDevices: [{ deviceName: 'MacBook Studio', session: chromeSession }],
            },
          };
        }
        if (msg.type === 'get_open_session') {
          return { ok: true, session: openSession };
        }
        if (msg.type === 'native_request' && msg.payload.type === 'scan') {
          return { ok: true, platform: 'darwin', files: localFiles };
        }
        if (msg.type === 'native_request' && msg.payload.type === 'read_file') {
          const s = msg.payload.path.includes('safari') ? safariCloud : chromeSession;
          return { ok: true, session: s };
        }
        return { ok: true, count: 1 };
      },
    },
    identity: {
      getRedirectURL: (suffix) => 'https://sessionsync.chromiumapp.org/' + (suffix || ''),
    },
    permissions: {
      request: async () => true,
    },
  };

  window.addEventListener('load', () => {
    setTimeout(() => {
      const localBtns = document.querySelectorAll('#local-list .source-item');
      if (mode === 'viewer' && localBtns[0]) {
        localBtns[0].click();
      } else if (mode === 'diff' && localBtns[0]) {
        localBtns[0].click();
        setTimeout(() => {
          const sel = document.getElementById('diff-select');
          if (sel) {
            sel.value = '__open__';
            sel.dispatchEvent(new Event('change'));
          }
        }, 120);
      } else if (mode === 'paths') {
        const drawers = document.querySelectorAll('.paths-drawer');
        drawers.forEach((d) => { d.open = true; });
        if (localBtns[2]) localBtns[2].click();
      }
    }, 150);
  });
})();
</script>
`;

const PROMO_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    width: 440px;
    height: 280px;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background: radial-gradient(circle at 85% 15%, #1d3a2d 0%, #111315 62%);
    color: #f1f3f5;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 28px;
  }
  .card {
    width: 100%;
    height: 100%;
    border: 1px solid rgba(116, 198, 157, 0.28);
    border-radius: 16px;
    background: rgba(24, 27, 30, 0.88);
    padding: 24px 26px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .top img {
    width: 52px;
    height: 52px;
    border-radius: 12px;
  }
  h1 {
    margin: 0;
    font-size: 26px;
    letter-spacing: -0.02em;
    line-height: 1.1;
  }
  .domain {
    font-size: 13px;
    color: #74c69d;
    font-weight: 500;
    margin-top: 3px;
  }
  p {
    margin: 0;
    font-size: 15px;
    line-height: 1.45;
    color: #d4d4d8;
  }
  .pills {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
  }
  .pill {
    font-size: 11.5px;
    font-weight: 600;
    padding: 4px 10px;
    border-radius: 999px;
    background: rgba(116, 198, 157, 0.14);
    border: 1px solid rgba(116, 198, 157, 0.35);
    color: #74c69d;
  }
</style>
</head>
<body>
  <div class="card">
    <div class="top">
      <img src="/icons/icon-128.png" alt="SessionSync">
      <div>
        <h1>SessionSync</h1>
        <div class="domain">sessionsync.app</div>
      </div>
    </div>
    <p>Recover lost tabs, windows, and tab groups from local browser profiles, backup files, and cloud sync.</p>
    <div class="pills">
      <span class="pill">Chrome &amp; Tab Groups</span>
      <span class="pill">Firefox</span>
      <span class="pill">Safari</span>
      <span class="pill">Local-Only</span>
    </div>
  </div>
</body>
</html>`;

async function main() {
  const chromeBin = await findChrome();
  await fs.mkdir(OUT_DIR, { recursive: true });

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/promo.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(PROMO_HTML);
        return;
      }
      const relPath = u.pathname === '/' ? 'viewer.html' : u.pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(EXT_DIR, relPath);
      if (!fullPath.startsWith(EXT_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(fullPath);
      const ext = path.extname(fullPath);
      if (relPath === 'viewer.html') {
        const html = data.toString('utf8').replace('<script type="module" src="viewer.js"></script>', `${SAMPLE_DATA_SCRIPT}\n  <script type="module" src="viewer.js"></script>`);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const jobs = [
    { url: `${baseUrl}/viewer.html?scene=viewer`, out: path.join(OUT_DIR, 'screenshot-1-viewer.png'), size: '1280,800' },
    { url: `${baseUrl}/viewer.html?scene=diff`, out: path.join(OUT_DIR, 'screenshot-2-diff.png'), size: '1280,800' },
    { url: `${baseUrl}/viewer.html?scene=paths`, out: path.join(OUT_DIR, 'screenshot-3-paths.png'), size: '1280,800' },
    { url: `${baseUrl}/promo.html`, out: path.join(OUT_DIR, 'promo-tile-440x280.png'), size: '440,280' },
  ];

  try {
    for (const job of jobs) {
      await execFileAsync(chromeBin, [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        '--virtual-time-budget=2500',
        `--window-size=${job.size}`,
        `--screenshot=${job.out}`,
        job.url,
      ]);
      console.log(`Captured ${path.relative(ROOT, job.out)} (${job.size})`);
    }
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
