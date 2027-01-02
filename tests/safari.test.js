import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  buildBinaryPlist,
  isSafariCloudTabs,
  isSafariTabsDb,
  parseSessionBuffer,
} from '../extension/parsers/index.js';

const execFileAsync = promisify(execFile);

test('Safari binary LastSession.plist parses windows, pinned tabs, and titles', () => {
  const plistBytes = buildBinaryPlist({
    SessionVersion: '1.0',
    SessionWindows: [
      {
        SelectedTabIndex: 1,
        TabStates: [
          {
            TabURL: 'https://sessionsync.app/',
            TabTitle: 'SessionSync',
            TabIsPinned: true,
            LastVisitTime: 787500000,
          },
          {
            TabURL: 'https://github.com/cwmoriarty/sessionsync',
            TabTitle: 'SessionSync Repo',
            TabIsPinned: false,
            LastVisitTime: 787500120,
          },
        ],
      },
    ],
  });

  const session = parseSessionBuffer(plistBytes, { sourceName: 'LastSession.plist' });
  assert.equal(session.format, 'safari-plist');
  assert.equal(session.browserHint, 'Safari');
  assert.equal(session.windows.length, 1);
  assert.equal(session.windows[0].tabs.length, 2);
  assert.equal(session.windows[0].tabs[0].url, 'https://sessionsync.app/');
  assert.equal(session.windows[0].tabs[0].pinned, true);
  assert.equal(session.windows[0].tabs[1].title, 'SessionSync Repo');
});

test('Safari XML RecentlyClosedTabs.plist parses closed tabs and closed windows', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>ClosedStates</key>
  <array>
    <dict>
      <key>TabURL</key>
      <string>https://milkweed.app/?a=1&amp;b=2</string>
      <key>TabTitle</key>
      <string>Milkweed &amp; Receipts</string>
      <key>DateClosed</key>
      <date>2026-12-15T12:00:00Z</date>
    </dict>
    <dict>
      <key>TabTitle</key>
      <string>Research Window</string>
      <key>TabStates</key>
      <array>
        <dict>
          <key>TabURL</key>
          <string>https://developer.apple.com/</string>
          <key>TabTitle</key>
          <string>Apple Developer</string>
        </dict>
      </array>
    </dict>
  </array>
</dict>
</plist>`;

  const session = parseSessionBuffer(new TextEncoder().encode(xml), {
    sourceName: 'RecentlyClosedTabs.plist',
  });
  assert.equal(session.format, 'safari-plist');
  assert.equal(session.closedTabs.length, 1);
  assert.equal(session.closedTabs[0].url, 'https://milkweed.app/?a=1&b=2');
  assert.equal(session.closedTabs[0].title, 'Milkweed & Receipts');
  assert.equal(session.closedWindows.length, 1);
  assert.equal(session.closedWindows[0].tabs[0].url, 'https://developer.apple.com/');
});

test('Safari modern RecentlyClosedTabs.plist (ClosedTabOrWindowPersistentStates) parses closed tabs and windows', () => {
  const plistBytes = buildBinaryPlist({
    ClosedTabOrWindowPersistentStatesVersion: '1',
    ClosedTabOrWindowPersistentStates: [
      {
        PersistentStateType: 0,
        PersistentState: {
          TabURL: 'https://sessionsync.app/',
          TabTitle: 'SessionSync',
          DateClosed: new Date('2026-12-16T10:00:00Z'),
        },
      },
      {
        PersistentStateType: 1,
        PersistentState: {
          DateClosed: new Date('2026-12-16T09:00:00Z'),
          TabStates: [
            { TabURL: 'https://github.com/cwmoriarty/sessionsync', TabTitle: 'Repo' },
          ],
        },
      },
    ],
  });

  const session = parseSessionBuffer(plistBytes, { sourceName: 'RecentlyClosedTabs.plist' });
  assert.equal(session.format, 'safari-plist');
  assert.equal(session.closedTabs.length, 1);
  assert.equal(session.closedTabs[0].url, 'https://sessionsync.app/');
  assert.equal(session.closedWindows.length, 1);
  assert.equal(session.closedWindows[0].tabs[0].url, 'https://github.com/cwmoriarty/sessionsync');
});

test('Safari CloudTabs.db SQLite reader parses synced Apple devices and tabs', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sessionsync-sqlite-'));
  const dbPath = path.join(tmpDir, 'CloudTabs.db');
  try {
    const sql = `
      CREATE TABLE cloud_tab_devices (
        device_uuid TEXT PRIMARY KEY,
        device_name TEXT,
        last_modified REAL
      );
      CREATE TABLE cloud_tabs (
        tab_uuid TEXT PRIMARY KEY,
        device_uuid TEXT,
        title TEXT,
        url TEXT,
        position INTEGER,
        is_pinned INTEGER,
        last_viewed_time REAL
      );
      INSERT INTO cloud_tab_devices VALUES ('dev-1', 'iPhone 17 Pro', 787500500);
      INSERT INTO cloud_tab_devices VALUES ('dev-2', 'MacBook Pro', 787500600);
      INSERT INTO cloud_tabs VALUES ('t1', 'dev-1', 'SessionSync Mobile', 'https://sessionsync.app/', 2, 0, 787500500);
      INSERT INTO cloud_tabs VALUES ('t2', 'dev-1', 'Pinned Tab', 'https://cwmoriarty.com/', 1, 1, 787500400);
      INSERT INTO cloud_tabs VALUES ('t3', 'dev-2', 'GitHub Repo', 'https://github.com/cwmoriarty/sessionsync', 1, 0, 787500600);
    `;
    await execFileAsync('sqlite3', [dbPath, sql]);
    const raw = await fs.readFile(dbPath);
    assert.equal(isSafariCloudTabs(new Uint8Array(raw)), true);

    // Non-Safari SQLite database must not report true for isSafariCloudTabs
    const otherPath = path.join(tmpDir, 'History');
    await execFileAsync('sqlite3', [otherPath, 'CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT);']);
    assert.equal(isSafariCloudTabs(new Uint8Array(await fs.readFile(otherPath))), false);

    const session = parseSessionBuffer(new Uint8Array(raw), { sourceName: 'CloudTabs.db' });
    assert.equal(session.format, 'safari-cloudtabs');
    assert.equal(session.browserHint, 'Safari (iCloud Tabs)');
    assert.equal(session.windows.length, 2);

    const iphone = session.windows.find((w) => w.title === 'iPhone 17 Pro');
    assert.ok(iphone);
    assert.equal(iphone.tabs.length, 2);
    // Ordered by position (1 before 2)
    assert.equal(iphone.tabs[0].url, 'https://cwmoriarty.com/');
    assert.equal(iphone.tabs[0].pinned, true);
    assert.equal(iphone.tabs[1].url, 'https://sessionsync.app/');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('XML plist parser ignores XML comments and malformed bplist00 throws cleanly', () => {
  const xmlWithComments = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<!-- leading comment -->
<dict>
  <key>SessionWindows</key>
  <array>
    <dict>
      <!-- inner comment -->
      <key>TabStates</key>
      <array>
        <dict>
          <key>TabURL</key><string>https://sessionsync.app/</string>
          <key>TabTitle</key><string>Comment Safe</string>
        </dict>
      </array>
    </dict>
  </array>
</dict>
</plist>`;
  const parsed = parseSessionBuffer(new TextEncoder().encode(xmlWithComments), { sourceName: 'LastSession.plist' });
  assert.equal(parsed.windows[0].tabs[0].title, 'Comment Safe');

  // Corrupt bplist00 with invalid trailer offsets
  const corrupt = new Uint8Array(64);
  corrupt.set([0x62, 0x70, 0x6c, 0x69, 0x73, 0x74, 0x30, 0x30], 0);
  assert.throws(() => parseSessionBuffer(corrupt, { sourceName: 'bad.plist' }), /Corrupt bplist00 trailer/);
});

test('SafariTabs.db SQLite reader parses modern Safari open windows, Tab Groups, and closed tabs', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sessionsync-safaritabs-'));
  const dbPath = path.join(tmpDir, 'SafariTabs.db');
  try {
    const sql = `
      CREATE TABLE windows (id INTEGER PRIMARY KEY, uuid TEXT NOT NULL);
      CREATE TABLE bookmarks (
        id INTEGER PRIMARY KEY,
        parent INTEGER,
        type INTEGER,
        title TEXT,
        url TEXT,
        hidden INTEGER DEFAULT 0,
        deleted INTEGER DEFAULT 0,
        order_index INTEGER NOT NULL,
        external_uuid TEXT,
        last_modified REAL,
        date_closed REAL
      );
      INSERT INTO bookmarks VALUES (10, 0, 1, 'Work Research', NULL, 0, 0, 1, 'grp-1', 787500100, NULL);
      INSERT INTO bookmarks VALUES (11, 10, 0, 'SessionSync', 'https://sessionsync.app/', 0, 0, 2, 'tab-2', 787500200, NULL);
      INSERT INTO bookmarks VALUES (12, 10, 0, 'GitHub', 'https://github.com/cwmoriarty/sessionsync', 0, 0, 1, 'tab-1', 787500150, NULL);
      INSERT INTO bookmarks VALUES (13, 10, 0, 'Deleted Tab', 'https://deleted.example/', 0, 1, 3, 'tab-3', 787500300, NULL);
      INSERT INTO bookmarks VALUES (14, 10, 0, 'Closed Tab', 'https://closed.example/', 0, 0, 4, 'tab-4', 787500400, 787500400);
    `;
    await execFileAsync('sqlite3', [dbPath, sql]);
    const raw = new Uint8Array(await fs.readFile(dbPath));
    assert.equal(isSafariTabsDb(raw), true);

    const session = parseSessionBuffer(raw, { sourceName: 'SafariTabs.db' });
    assert.equal(session.format, 'safari-tabsdb');
    assert.equal(session.windows.length, 1);
    assert.equal(session.windows[0].title, 'Work Research');
    assert.equal(session.windows[0].tabs.length, 2);
    // Ordered by order_index (1 before 2)
    assert.equal(session.windows[0].tabs[0].url, 'https://github.com/cwmoriarty/sessionsync');
    assert.equal(session.windows[0].tabs[1].url, 'https://sessionsync.app/');
    assert.equal(session.closedTabs.length, 1);
    assert.equal(session.closedTabs[0].url, 'https://closed.example/');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
