import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compressMozLz4,
  decompressMozLz4,
  isMozLz4,
  parseSessionBuffer,
} from '../extension/parsers/index.js';

test('mozLz4 round-trip compression and decompression handles repeated data and overlapping matches', () => {
  const sample = JSON.stringify({
    session: { lastUpdate: 1734200000000 },
    windows: [
      {
        selected: 2,
        tabs: [
          {
            pinned: true,
            lastAccessed: 1734199000000,
            index: 2,
            entries: [
              { url: 'https://example.com/start', title: 'Start' },
              { url: 'https://sessionsync.app/', title: 'SessionSync' },
            ],
          },
          {
            pinned: false,
            lastAccessed: 1734199500000,
            index: 1,
            entries: [
              { url: 'https://github.com/cwmoriarty/sessionsync', title: 'cwmoriarty/sessionsync' },
            ],
          },
        ],
        _closedTabs: [
          {
            closedAt: 1734198000000,
            title: 'Closed Article',
            state: {
              index: 1,
              entries: [{ url: 'https://news.ycombinator.com/', title: 'Hacker News' }],
            },
          },
        ],
      },
    ],
    _closedWindows: [
      {
        closedAt: 1734197000000,
        tabs: [
          {
            index: 1,
            entries: [{ url: 'https://developer.mozilla.org/', title: 'MDN Web Docs' }],
          },
        ],
      },
    ],
  });

  const compressed = compressMozLz4(sample);
  assert.equal(isMozLz4(compressed), true);

  const raw = decompressMozLz4(compressed);
  assert.equal(new TextDecoder().decode(raw), sample);

  const session = parseSessionBuffer(compressed, { sourceName: 'recovery.jsonlz4' });
  assert.equal(session.format, 'mozlz4');
  assert.equal(session.browserHint, 'Firefox');
  assert.equal(session.windows.length, 1);
  assert.equal(session.windows[0].tabs.length, 2);
  assert.equal(session.windows[0].tabs[0].url, 'https://sessionsync.app/');
  assert.equal(session.windows[0].tabs[0].pinned, true);
  assert.equal(session.windows[0].tabs[0].historyCount, 2);
  assert.equal(session.windows[0].tabs[0].history.length, 2);
  assert.equal(session.windows[0].tabs[0].history[1].url, 'https://example.com/start');
  assert.equal(session.closedTabs.length, 1);
  assert.equal(session.closedTabs[0].url, 'https://news.ycombinator.com/');
  assert.equal(session.closedWindows.length, 1);
  assert.equal(session.closedWindows[0].tabs[0].url, 'https://developer.mozilla.org/');
  assert.equal(session.stats.totalUrls, 4);
});

test('mozLz4 decompresses RLE overlapping match (offset < matchLength)', () => {
  // Craft an LZ4 block with literal "A" followed by match offset=1, length=20 -> "AAAAAAAAAAAAAAAAAAAAA" (21 A's)
  const expected = 'A'.repeat(21);
  const header = new Uint8Array([0x6d, 0x6f, 0x7a, 0x4c, 0x7a, 0x34, 0x30, 0x00, 21, 0, 0, 0]);
  // Token: 1 literal (0x10), matchLen-4 = 16 -> token low nibble 15 (0x0f), extra matchLen byte = 1
  const block = new Uint8Array([0x1f, 0x41, 0x01, 0x00, 0x01]);
  const full = new Uint8Array(header.length + block.length);
  full.set(header, 0);
  full.set(block, header.length);

  const out = new TextDecoder().decode(decompressMozLz4(full));
  assert.equal(out, expected);
});

test('Firefox session parser decodes native Firefox 137+ tab groups across open and closed windows', () => {
  const payload = compressMozLz4(
    JSON.stringify({
      savedGroups: [{ id: 'grp-saved', name: 'Archive', color: 'green', collapsed: true }],
      windows: [
        {
          groups: [
            { id: 'grp-1', name: 'Docs', color: 'blue', collapsed: false },
          ],
          tabs: [
            {
              index: 1,
              groupId: 'grp-1',
              entries: [{ url: 'https://developer.mozilla.org/', title: 'MDN' }],
            },
          ],
          _closedTabs: [
            {
              closedAt: 1734198000000,
              state: {
                index: 1,
                groupId: 'grp-1',
                entries: [{ url: 'https://sessionsync.app/', title: 'SessionSync' }],
              },
            },
          ],
        },
      ],
      _closedWindows: [
        {
          closedAt: 1734197000000,
          tabs: [
            {
              index: 1,
              groupId: 'grp-saved',
              entries: [{ url: 'https://github.com/cwmoriarty/sessionsync', title: 'Repo' }],
            },
          ],
        },
      ],
    })
  );
  const session = parseSessionBuffer(payload, { sourceName: 'recovery.jsonlz4' });
  const tab = session.windows[0].tabs[0];
  assert.ok(tab.group);
  assert.equal(tab.group.title, 'Docs');
  assert.equal(tab.group.color, 'blue');
  assert.equal(session.closedTabs[0].group?.title, 'Docs');
  assert.equal(session.closedWindows[0].tabs[0].group?.title, 'Archive');
  assert.equal(session.closedWindows[0].tabs[0].group?.color, 'green');
});
