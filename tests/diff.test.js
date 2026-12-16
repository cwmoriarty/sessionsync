import test from 'node:test';
import assert from 'node:assert/strict';
import { diffSessions, dedupeTabs, normalizeUrlKey } from '../extension/parsers/index.js';

test('normalizeUrlKey strips hash and trailing slash by default', () => {
  assert.equal(
    normalizeUrlKey('https://sessionsync.app/docs/#setup'),
    normalizeUrlKey('https://sessionsync.app/docs')
  );
  assert.equal(
    normalizeUrlKey('https://example.com/page#top', { ignoreHash: false }),
    'https://example.com/page#top'
  );
});

test('diffSessions identifies missing, shared, and added tabs while deduplicating missing URLs', () => {
  const backup = {
    sourceName: 'Backup Yesterday',
    windows: [
      {
        id: 'w1',
        title: 'Work Window',
        tabs: [
          { title: 'Shared', url: 'https://sessionsync.app/' },
          { title: 'Lost Tab 1', url: 'https://example.com/lost-1/' },
          { title: 'Lost Tab 1 Dup', url: 'https://example.com/lost-1#section' },
          { title: 'Lost Tab 2', url: 'https://example.com/lost-2' },
        ],
      },
    ],
    closedWindows: [],
    closedTabs: [{ title: 'Closed Lost', url: 'https://example.com/closed-lost' }],
  };

  const current = {
    sourceName: 'Live Browser',
    windows: [
      {
        id: 'live-1',
        title: 'Window 1',
        tabs: [
          { title: 'Shared', url: 'https://sessionsync.app' },
          { title: 'New Tab', url: 'https://github.com/cwmoriarty/sessionsync' },
        ],
      },
    ],
    closedWindows: [],
    closedTabs: [],
  };

  const diff = diffSessions(backup, current);
  assert.equal(diff.sharedTabs.length, 1);
  assert.equal(diff.addedTabs.length, 1);
  assert.equal(diff.missingTabs.length, 3);
  assert.equal(diff.missingDuplicates, 1);
  assert.equal(diff.missingSession.windows.length, 2);
  assert.equal(diff.missingSession.stats.totalUrls, 3);
});

test('dedupeTabs removes duplicate normalized URLs preserving first occurrence', () => {
  const res = dedupeTabs([
    { title: 'First', url: 'https://a.com/x/' },
    { title: 'Dup', url: 'https://a.com/x#hash' },
    { title: 'Second', url: 'https://b.com' },
  ]);
  assert.equal(res.unique.length, 2);
  assert.equal(res.unique[0].title, 'First');
  assert.equal(res.duplicatesRemoved, 1);
});
