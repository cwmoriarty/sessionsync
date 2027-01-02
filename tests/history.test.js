import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseSessionBuffer, parseHistoryDatabase, openSqliteReadOnly } from '../extension/parsers/index.js';

const execFileAsync = promisify(execFile);

test('Chrome History SQLite fallback parser extracts visible URLs grouped by date', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sessionsync-ch-hist-'));
  const dbPath = path.join(tmpDir, 'History');
  try {
    // 2026-12-15T12:00:00Z in Chrome microseconds since 1601-01-01
    const dec15Ms = Date.UTC(2026, 11, 15, 12, 0, 0);
    const dec14Ms = Date.UTC(2026, 11, 14, 15, 30, 0);
    const toChromeMicros = (ms) => (ms + 11644473600000) * 1000;

    const sql = `
      CREATE TABLE urls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url LONGVARCHAR,
        title LONGVARCHAR,
        visit_count INTEGER DEFAULT 0 NOT NULL,
        typed_count INTEGER DEFAULT 0 NOT NULL,
        last_visit_time INTEGER NOT NULL,
        hidden INTEGER DEFAULT 0 NOT NULL
      );
      INSERT INTO urls VALUES (1, 'https://sessionsync.app/', 'SessionSync', 5, 1, ${toChromeMicros(dec15Ms)}, 0);
      INSERT INTO urls VALUES (2, 'https://github.com/cwmoriarty/sessionsync', 'GitHub Repo', 2, 0, ${toChromeMicros(dec14Ms)}, 0);
      INSERT INTO urls VALUES (3, 'https://hidden.example.com/', 'Hidden Redirect', 1, 0, ${toChromeMicros(dec15Ms)}, 1);
      INSERT INTO urls VALUES (4, 'chrome://extensions', 'Extensions', 1, 0, ${toChromeMicros(dec15Ms)}, 0);
    `;
    await execFileAsync('sqlite3', [dbPath, sql]);
    const raw = new Uint8Array(await fs.readFile(dbPath));

    const session = parseSessionBuffer(raw, { sourceName: 'History' });
    assert.equal(session.format, 'chrome-history');
    assert.equal(session.browserHint, 'Chromium History');
    assert.equal(session.windows.length, 2);
    assert.equal(session.windows[0].title, 'Visited 2026-12-15');
    assert.equal(session.windows[0].tabs.length, 1);
    assert.equal(session.windows[0].tabs[0].url, 'https://sessionsync.app/');
    assert.equal(session.windows[1].title, 'Visited 2026-12-14');
    assert.equal(session.windows[1].tabs[0].url, 'https://github.com/cwmoriarty/sessionsync');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Firefox places.sqlite fallback parser extracts visited URLs grouped by date and caps large results', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sessionsync-ff-places-'));
  const dbPath = path.join(tmpDir, 'places.sqlite');
  try {
    const dec16Micros = Date.UTC(2026, 11, 16, 10, 0, 0) * 1000;
    const dec15Micros = Date.UTC(2026, 11, 15, 10, 0, 0) * 1000;

    const sql = `
      CREATE TABLE moz_places (
        id INTEGER PRIMARY KEY,
        url LONGVARCHAR,
        title LONGVARCHAR,
        visit_count INTEGER DEFAULT 0,
        hidden INTEGER DEFAULT 0 NOT NULL,
        last_visit_date INTEGER
      );
      INSERT INTO moz_places VALUES (1, 'https://sessionsync.app/', 'SessionSync', 3, 0, ${dec16Micros});
      INSERT INTO moz_places VALUES (2, 'https://developer.mozilla.org/', 'MDN Web Docs', 2, 0, ${dec15Micros});
      INSERT INTO moz_places VALUES (3, 'place:sort=8&maxResults=10', 'Smart Bookmark', 0, 0, NULL);
      INSERT INTO moz_places VALUES (4, 'https://hidden.mozilla.org/', 'Hidden', 1, 1, ${dec16Micros});
    `;
    await execFileAsync('sqlite3', [dbPath, sql]);
    const raw = new Uint8Array(await fs.readFile(dbPath));

    const session = parseSessionBuffer(raw, { sourceName: 'places.sqlite' });
    assert.equal(session.format, 'firefox-places');
    assert.equal(session.browserHint, 'Firefox Places');
    assert.equal(session.windows.length, 2);
    assert.equal(session.windows[0].title, 'Visited 2026-12-16');
    assert.equal(session.windows[0].tabs[0].url, 'https://sessionsync.app/');
    assert.equal(session.windows[1].title, 'Visited 2026-12-15');
    assert.equal(session.windows[1].tabs[0].url, 'https://developer.mozilla.org/');

    // Test maxItems capping
    const capped = parseHistoryDatabase(raw, 'places.sqlite', { maxItems: 1 });
    assert.equal(capped.windows.length, 1);
    assert.ok(capped.warnings.some((w) => w.includes('most recently visited')));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('SQLite reader survives corrupted B-tree cell counts without RangeError and JSON group colors are sanitized', () => {
  // Craft a minimal 512-byte SQLite file with leaf pageType 0x0d and bogus cellCount = 60000
  const buf = new Uint8Array(512);
  const magic = new TextEncoder().encode('SQLite format 3\0');
  buf.set(magic, 0);
  const dv = new DataView(buf.buffer);
  dv.setUint16(16, 512, false); // pageSize 512
  buf[100] = 0x0d; // leaf table B-tree
  dv.setUint16(103, 60000, false); // bogus cellCount > page size
  const db = openSqliteReadOnly(buf);
  assert.equal(db.tables.size, 0);

  // Verify untrusted JSON group.color cannot inject space-separated CSS classes
  const maliciousJson = new TextEncoder().encode(
    JSON.stringify({
      windows: [
        {
          title: 'Win',
          tabs: [
            {
              url: 'https://sessionsync.app/',
              title: 'App',
              group: { id: 'g1', title: 'Work', color: 'green status-banner error' },
            },
          ],
        },
      ],
    })
  );
  const parsed = parseSessionBuffer(maliciousJson, { sourceName: 'export.json' });
  assert.equal(parsed.windows[0].tabs[0].group.color, 'grey');
});

test('Safari History.db SQLite fallback parser joins history_items and history_visits grouped by date', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sessionsync-sfhist-'));
  const dbPath = path.join(tmpDir, 'History.db');
  try {
    const sql = `
      CREATE TABLE history_items (id INTEGER PRIMARY KEY, url TEXT NOT NULL, visit_count INTEGER NOT NULL);
      CREATE TABLE history_visits (id INTEGER PRIMARY KEY, history_item INTEGER NOT NULL, visit_time REAL NOT NULL, title TEXT);
      INSERT INTO history_items VALUES (1, 'https://sessionsync.app/', 3);
      INSERT INTO history_items VALUES (2, 'https://milkweed.app/', 1);
      INSERT INTO history_visits VALUES (10, 1, 787500100, 'SessionSync');
      INSERT INTO history_visits VALUES (11, 2, 787500500, 'Milkweed');
    `;
    await execFileAsync('sqlite3', [dbPath, sql]);
    const raw = new Uint8Array(await fs.readFile(dbPath));
    const session = parseSessionBuffer(raw, { sourceName: 'History.db' });
    assert.equal(session.format, 'safari-history');
    assert.equal(session.stats.totalUrls, 2);
    assert.equal(session.windows[0].tabs[0].url, 'https://milkweed.app/');
    assert.equal(session.windows[0].tabs[0].title, 'Milkweed');
    assert.equal(session.windows[0].tabs[1].url, 'https://sessionsync.app/');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
