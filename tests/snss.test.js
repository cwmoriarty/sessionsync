import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNavigationPickle,
  buildSetTabGroupPayload,
  buildSnssBuffer,
  buildTabGroupMetadata2Pickle,
  isSnss,
  parseSessionBuffer,
} from '../extension/parsers/index.js';

function i32Pair(a, b) {
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  view.setInt32(0, a, true);
  view.setInt32(4, b, true);
  return buf;
}

function tabPinnedPayload(tabId, pinned) {
  const buf = new Uint8Array(5);
  new DataView(buf.buffer).setInt32(0, tabId, true);
  buf[4] = pinned ? 1 : 0;
  return buf;
}

function closedPayload(id, unixMs) {
  const buf = new Uint8Array(16);
  const view = new DataView(buf.buffer);
  view.setInt32(0, id, true);
  const chromeMicros = BigInt(unixMs + 11644473600000) * 1000n;
  view.setBigInt64(8, chromeMicros, true);
  return buf;
}

test('SNSS Session_* parser reconstructs windows, tab order, pinned state, and closed tabs', () => {
  const commands = [
    // Window 100, Tab 10 (pinned, index 0)
    { id: 0, payload: i32Pair(100, 10) },
    { id: 2, payload: i32Pair(10, 0) },
    { id: 12, payload: tabPinnedPayload(10, true) },
    {
      id: 6,
      payload: buildNavigationPickle({
        tabId: 10,
        navIndex: 0,
        url: 'https://old.example.com/',
        title: 'Old Page',
      }),
    },
    {
      id: 6,
      payload: buildNavigationPickle({
        tabId: 10,
        navIndex: 1,
        url: 'https://sessionsync.app/',
        title: 'SessionSync App',
      }),
    },
    { id: 7, payload: i32Pair(10, 1) },

    // Window 100, Tab 11 (index 1)
    { id: 0, payload: i32Pair(100, 11) },
    { id: 2, payload: i32Pair(11, 1) },
    {
      id: 6,
      payload: buildNavigationPickle({
        tabId: 11,
        navIndex: 0,
        url: 'https://github.com/cwmoriarty/sessionsync',
        title: 'SessionSync Repo',
      }),
    },

    // Closed tab 12 in Window 100
    { id: 0, payload: i32Pair(100, 12) },
    {
      id: 6,
      payload: buildNavigationPickle({
        tabId: 12,
        navIndex: 0,
        url: 'https://example.org/closed',
        title: 'Closed Tab',
      }),
    },
    { id: 14, payload: closedPayload(12, 1734200000000) },
  ];

  const snss = buildSnssBuffer(commands, 3);
  assert.equal(isSnss(snss), true);

  const session = parseSessionBuffer(snss, { sourceName: 'Session_13378900000000000' });
  assert.equal(session.format, 'snss-session');
  assert.equal(session.windows.length, 1);
  assert.equal(session.windows[0].tabs.length, 2);
  assert.equal(session.windows[0].tabs[0].url, 'https://sessionsync.app/');
  assert.equal(session.windows[0].tabs[0].title, 'SessionSync App');
  assert.equal(session.windows[0].tabs[0].pinned, true);
  assert.equal(session.windows[0].tabs[1].url, 'https://github.com/cwmoriarty/sessionsync');
  assert.equal(session.closedTabs.length, 1);
  assert.equal(session.closedTabs[0].url, 'https://example.org/closed');
  assert.equal(session.closedTabs[0].closedAt, 1734200000000);
});

test('SNSS Tabs_* parser extracts restorable tabs even without filename hint', () => {
  const commands = [
    {
      id: 1,
      payload: buildNavigationPickle({
        tabId: 42,
        navIndex: 0,
        url: 'https://milkweed.app/',
        title: 'Milkweed',
      }),
    },
    { id: 5, payload: tabPinnedPayload(42, false) },
  ];

  const snss = buildSnssBuffer(commands, 1);
  const session = parseSessionBuffer(snss, { sourceName: 'copied-backup.bin' });
  assert.equal(session.format, 'snss-tabs');
  assert.equal(session.closedTabs.length, 1);
  assert.equal(session.closedTabs[0].url, 'https://milkweed.app/');
  assert.equal(session.closedTabs[0].title, 'Milkweed');
});

test('SNSS parser handles truncated trailing crash record gracefully', () => {
  const valid = buildSnssBuffer([
    { id: 0, payload: i32Pair(1, 5) },
    {
      id: 6,
      payload: buildNavigationPickle({
        tabId: 5,
        navIndex: 0,
        url: 'https://example.com/ok',
        title: 'Survived Crash',
      }),
    },
  ]);

  // Append a truncated header claiming 500 bytes when only 3 remain
  const truncated = new Uint8Array(valid.length + 5);
  truncated.set(valid, 0);
  new DataView(truncated.buffer).setUint16(valid.length, 500, true);

  const session = parseSessionBuffer(truncated, { sourceName: 'Session_123' });
  assert.equal(session.windows[0].tabs[0].url, 'https://example.com/ok');
  assert.ok(session.warnings.length > 0);
});

test('SNSS parser decodes Chrome Tab Groups (commands 25 and 27)', () => {
  const high = 0x1122334455667788n;
  const low = 0x99aabbccddeeff00n;
  const snss = buildSnssBuffer([
    { id: 0, payload: i32Pair(10, 1) },
    { id: 2, payload: i32Pair(1, 0) },
    {
      id: 6,
      payload: buildNavigationPickle({
        tabId: 1,
        navIndex: 0,
        url: 'https://sessionsync.app/',
        title: 'SessionSync',
      }),
    },
    { id: 25, payload: buildSetTabGroupPayload({ tabId: 1, high, low, hasGroup: true }) },
    {
      id: 27,
      payload: buildTabGroupMetadata2Pickle({
        high,
        low,
        title: 'Research',
        color: 4, // green
        collapsed: false,
      }),
    },
  ]);

  const session = parseSessionBuffer(snss, { sourceName: 'Session_999' });
  assert.equal(session.windows.length, 1);
  const tab = session.windows[0].tabs[0];
  assert.ok(tab.group);
  assert.equal(tab.group.title, 'Research');
  assert.equal(tab.group.color, 'green');
  assert.equal(tab.group.collapsed, false);
});

test('SNSS SetTabGroup decodes cleanly even when 64-bit struct padding bytes are non-zero', () => {
  const high = 0xaaaa111122223333n;
  const low = 0xbbbb444455556666n;
  const groupPayload = buildSetTabGroupPayload({ tabId: 7, high, low, hasGroup: true });
  // Simulate non-zero C++ stack padding at bytes 4..7
  groupPayload[4] = 0xde;
  groupPayload[5] = 0xad;
  groupPayload[6] = 0xbe;
  groupPayload[7] = 0xef;

  const snss = buildSnssBuffer([
    { id: 0, payload: i32Pair(1, 7) },
    { id: 6, payload: buildNavigationPickle({ tabId: 7, navIndex: 0, url: 'https://sessionsync.app/', title: 'App' }) },
    { id: 25, payload: groupPayload },
    { id: 27, payload: buildTabGroupMetadata2Pickle({ high, low, title: 'Padded', color: 6, collapsed: true }) },
  ]);
  const session = parseSessionBuffer(snss, { sourceName: 'Session_777' });
  assert.equal(session.windows[0].tabs[0].group?.title, 'Padded');
  assert.equal(session.windows[0].tabs[0].group?.color, 'purple');
  assert.equal(session.windows[0].tabs[0].group?.collapsed, true);
});

test('SNSS parser handles navigation pruning (cmd 16/17) and exposes back/forward tab.history', () => {
  const snss = buildSnssBuffer([
    { id: 0, payload: i32Pair(1, 20) },
    { id: 6, payload: buildNavigationPickle({ tabId: 20, navIndex: 0, url: 'https://pruned-front.example/', title: 'Front' }) },
    { id: 6, payload: buildNavigationPickle({ tabId: 20, navIndex: 1, url: 'https://page1.example/', title: 'Page 1' }) },
    { id: 6, payload: buildNavigationPickle({ tabId: 20, navIndex: 2, url: 'https://page2.example/', title: 'Page 2' }) },
    { id: 6, payload: buildNavigationPickle({ tabId: 20, navIndex: 3, url: 'https://pruned-back.example/', title: 'Back' }) },
    { id: 16, payload: i32Pair(20, 3) }, // prune navIndex >= 3
    { id: 17, payload: i32Pair(20, 1) }, // prune 1 entry from front (shifts 1->0, 2->1)
  ]);

  const session = parseSessionBuffer(snss, { sourceName: 'Session_888' });
  const tab = session.windows[0].tabs[0];
  assert.equal(tab.url, 'https://page2.example/');
  assert.equal(tab.historyCount, 2);
  assert.equal(tab.history.length, 2);
  assert.equal(tab.history[0].url, 'https://page2.example/');
  assert.equal(tab.history[1].url, 'https://page1.example/');
});
