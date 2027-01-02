/**
 * Unified session parser entry point.
 * Auto-detects Firefox mozLz40 (.jsonlz4), Chrome/Chromium SNSS (Session_* and Tabs_*),
 * and plain JSON session files (Firefox sessionstore.js, SessionSync exports, or tab arrays).
 */

import { isMozLz4, parseMozLz4, normalizeFirefoxSession } from './mozlz4.js';
import { isSnss, parseSnss } from './snss.js';
import {
  isSafariPlist,
  parseSafariPlist,
  isSafariCloudTabs,
  parseSafariCloudTabs,
  isSafariTabsDb,
  parseSafariTabsDb,
} from './safari.js';
import { isHistoryDatabase, parseHistoryDatabase } from './history.js';
import { isSqlite, openSqliteReadOnly } from './sqlite.js';

export { isMozLz4, decompressMozLz4, compressMozLz4, parseMozLz4, normalizeFirefoxSession } from './mozlz4.js';
export {
  isSnss,
  parseSnss,
  buildSnssBuffer,
  buildNavigationPickle,
  buildSetTabGroupPayload,
  buildTabGroupMetadata2Pickle,
  CHROME_GROUP_COLORS,
} from './snss.js';
export { isBinaryPlist, isXmlPlist, parsePlist, buildBinaryPlist } from './bplist.js';
export { isSqlite, openSqliteReadOnly } from './sqlite.js';
export {
  isSafariPlist,
  parseSafariPlist,
  isSafariCloudTabs,
  parseSafariCloudTabs,
  isSafariTabsDb,
  parseSafariTabsDb,
} from './safari.js';
export { isHistoryDatabase, parseHistoryDatabase } from './history.js';
export { normalizeUrlKey, flattenSessionTabs, dedupeTabs, diffSessions } from './diff.js';

export function computeSessionStats(session) {
  const windows = session.windows || [];
  const closedWindows = session.closedWindows || [];
  const closedTabs = session.closedTabs || [];
  const openTabs = windows.reduce((sum, w) => sum + (w.tabs?.length || 0), 0);
  const closedWindowTabs = closedWindows.reduce((sum, w) => sum + (w.tabs?.length || 0), 0);

  return {
    windows: windows.length,
    tabs: openTabs,
    closedWindows: closedWindows.length,
    closedTabs: closedTabs.length + closedWindowTabs,
    totalUrls: openTabs + closedTabs.length + closedWindowTabs,
  };
}

function normalizeGenericJson(data, sourceName) {
  // Already in SessionSync format?
  if (data && Array.isArray(data.windows) && data.windows.every((w) => Array.isArray(w.tabs))) {
    const looksLikeFirefox = data.windows.some((w) =>
      w.tabs.some((t) => Array.isArray(t?.entries))
    );
    if (looksLikeFirefox || Array.isArray(data._closedWindows)) {
      const normalized = normalizeFirefoxSession(data, sourceName);
      normalized.format = 'firefox-json';
      return normalized;
    }

    const validColors = new Set([
      'grey',
      'blue',
      'red',
      'yellow',
      'green',
      'pink',
      'purple',
      'cyan',
      'orange',
    ]);

    const sanitizeGroup = (g) => {
      if (!g || typeof g !== 'object') return null;
      const rawColor = String(g.color || 'grey').toLowerCase();
      const color = rawColor === 'gray' ? 'grey' : validColors.has(rawColor) ? rawColor : 'grey';
      return {
        id: g.id ? String(g.id) : undefined,
        title: typeof g.title === 'string' && g.title.trim() ? g.title.trim() : 'Group',
        color,
        collapsed: Boolean(g.collapsed),
      };
    };

    const sanitizeTabs = (list, prefix) =>
      (Array.isArray(list) ? list : [])
        .filter((t) => t && typeof t.url === 'string' && t.url.length > 0)
        .map((t, tIdx) => ({
          id: t.id || `${prefix}-${tIdx}`,
          title: t.title || t.url,
          url: t.url,
          pinned: Boolean(t.pinned),
          hidden: Boolean(t.hidden),
          lastAccessed: t.lastAccessed || null,
          group: sanitizeGroup(t.group),
        }));

    return {
      format: 'json',
      browserHint: data.browserHint || 'Exported Session',
      sourceName: data.sourceName || sourceName,
      timestamp: data.timestamp || null,
      windows: data.windows
        .filter((w) => w && Array.isArray(w.tabs))
        .map((w, idx) => ({
          id: w.id || `json-win-${idx + 1}`,
          title: w.title || `Window ${idx + 1}`,
          tabs: sanitizeTabs(w.tabs, `json-tab-${idx}`),
        }))
        .filter((w) => w.tabs.length > 0),
      closedWindows: (Array.isArray(data.closedWindows) ? data.closedWindows : [])
        .filter((w) => w && Array.isArray(w.tabs))
        .map((w, idx) => ({
          id: w.id || `json-cwin-${idx + 1}`,
          title: w.title || `Closed Window ${idx + 1}`,
          closedAt: w.closedAt || null,
          tabs: sanitizeTabs(w.tabs, `json-ctab-${idx}`),
        }))
        .filter((w) => w.tabs.length > 0),
      closedTabs: sanitizeTabs(data.closedTabs, 'json-closed'),
      warnings: [],
    };
  }

  // Flat array of tabs [{ url, title }]
  if (Array.isArray(data)) {
    const tabs = data
      .filter((item) => item && typeof item.url === 'string' && item.url.length > 0)
      .map((item, idx) => ({
        id: `json-tab-${idx}`,
        title: item.title || item.url,
        url: item.url,
        pinned: Boolean(item.pinned),
        hidden: false,
        lastAccessed: item.lastAccessed || null,
      }));

    return {
      format: 'json',
      browserHint: 'JSON Tabs',
      sourceName,
      timestamp: null,
      windows: tabs.length > 0 ? [{ id: 'json-win-1', title: 'Window 1', tabs }] : [],
      closedWindows: [],
      closedTabs: [],
      warnings: [],
    };
  }

  throw new Error('JSON file does not match a recognized browser session structure.');
}

/**
 * Parse any supported session file buffer into a normalized SessionSync object.
 * @param {Uint8Array|ArrayBuffer} input
 * @param {{ sourceName?: string }} [options]
 */
export function parseSessionBuffer(input, options = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const sourceName = options.sourceName || 'Session File';

  let parsed;
  if (isMozLz4(bytes)) {
    parsed = parseMozLz4(bytes, sourceName);
  } else if (isSnss(bytes)) {
    parsed = parseSnss(bytes, sourceName);
  } else if (isSqlite(bytes)) {
    const db = openSqliteReadOnly(bytes);
    if (db.tables.has('cloud_tabs')) {
      parsed = parseSafariCloudTabs(bytes, sourceName, { db });
    } else if (db.tables.has('bookmarks') && db.tables.has('windows')) {
      parsed = parseSafariTabsDb(bytes, sourceName, { db });
    } else if (db.tables.has('urls') || db.tables.has('moz_places') || db.tables.has('history_items')) {
      parsed = parseHistoryDatabase(bytes, sourceName, { db });
    } else if (db.tables.size === 0 && db.walMode) {
      throw new Error(
        'SQLite database schema is still in its companion -wal file. Close the browser (or copy after checkpointing) and try again.'
      );
    } else {
      throw new Error(
        'Unrecognized SQLite database. Expected Safari CloudTabs.db / SafariTabs.db / History.db, Chrome History, or Firefox places.sqlite.'
      );
    }
  } else if (isSafariPlist(bytes)) {
    parsed = parseSafariPlist(bytes, sourceName);
  } else {
    // Try UTF-8 JSON
    const text = new TextDecoder('utf-8').decode(bytes).trim();
    if (text.startsWith('{') || text.startsWith('[')) {
      let data;
      try {
        data = JSON.parse(text);
      } catch (err) {
        throw new Error(`Invalid JSON session file: ${err.message}`);
      }
      parsed = normalizeGenericJson(data, sourceName);
    } else {
      throw new Error(
        'Unrecognized session file format. Expected Firefox (.jsonlz4 / .baklz4 / places.sqlite), Chrome/Chromium (Session_* / Tabs_* / History), Safari (LastSession.plist / CloudTabs.db), or JSON.'
      );
    }
  }

  return {
    ...parsed,
    stats: computeSessionStats(parsed),
  };
}

function escapeMdTitle(str) {
  return String(str || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

/**
 * Format a normalized session as Markdown for easy sharing/archiving.
 */
export function sessionToMarkdown(session) {
  const lines = [`# ${session.sourceName || 'Recovered Session'}`];
  if (session.timestamp) {
    lines.push(`Updated: ${new Date(session.timestamp).toISOString()}`);
  }
  lines.push('');

  for (const win of session.windows || []) {
    lines.push(`## ${win.title} (${win.tabs.length} tabs)`);
    for (const tab of win.tabs) {
      const pin = tab.pinned ? ' [pinned]' : '';
      const groupTag = tab.group?.title ? ` [group: ${tab.group.title}]` : '';
      lines.push(`- [${escapeMdTitle(tab.title || tab.url)}](${tab.url})${pin}${groupTag}`);
    }
    lines.push('');
  }

  if ((session.closedWindows || []).length > 0) {
    lines.push('## Closed Windows');
    for (const win of session.closedWindows) {
      lines.push(`### ${win.title} (${win.tabs.length} tabs)`);
      for (const tab of win.tabs) {
        lines.push(`- [${escapeMdTitle(tab.title || tab.url)}](${tab.url})`);
      }
      lines.push('');
    }
  }

  if ((session.closedTabs || []).length > 0) {
    lines.push(`## Recently Closed Tabs (${session.closedTabs.length})`);
    for (const tab of session.closedTabs) {
      lines.push(`- [${escapeMdTitle(tab.title || tab.url)}](${tab.url})`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
