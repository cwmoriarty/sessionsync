/**
 * Fallback recovery parsers for browser SQLite history databases:
 *   - Chrome / Chromium / Brave / Edge / Arc / Vivaldi `History` (`urls` table)
 *   - Firefox / Zen / LibreWolf `places.sqlite` (`moz_places` table)
 *
 * Uses the pure-JS read-only SQLite 3 reader so it works in both browsers and Node.js.
 */

import { isSqlite, openSqliteReadOnly } from './sqlite.js';

const WINDOWS_EPOCH_OFFSET_MS = 11644473600000;
const APPLE_EPOCH_OFFSET_MS = 978307200000;
const DEFAULT_MAX_ITEMS = 500;

function safariSecondsToUnixMs(val) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return null;
  const ms = Math.round(APPLE_EPOCH_OFFSET_MS + val * 1000);
  if (ms < 946684800000 || ms > 4102444800000) return null;
  return ms;
}

function chromeMicrosToUnixMs(val) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return null;
  const ms = Math.floor(val / 1000) - WINDOWS_EPOCH_OFFSET_MS;
  if (ms < 946684800000 || ms > 4102444800000) return null;
  return ms;
}

function firefoxMicrosToUnixMs(val) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return null;
  const ms = Math.floor(val / 1000);
  if (ms < 946684800000 || ms > 4102444800000) return null;
  return ms;
}

function dayBucketLabel(ms) {
  if (!ms) return 'Undated Visits';
  const d = new Date(ms);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function groupByVisitDay(entries, idPrefix) {
  const buckets = new Map();
  for (const entry of entries) {
    const label = dayBucketLabel(entry.lastAccessed);
    if (!buckets.has(label)) buckets.set(label, []);
    buckets.get(label).push(entry);
  }

  let idx = 1;
  return [...buckets.entries()].map(([day, tabs]) => ({
    id: `${idPrefix}-day-${idx++}`,
    title: day === 'Undated Visits' ? day : `Visited ${day}`,
    tabs,
  }));
}

export function isHistoryDatabase(bytes) {
  if (!isSqlite(bytes)) return false;
  try {
    const db = openSqliteReadOnly(bytes);
    return db.tables.has('urls') || db.tables.has('moz_places') || db.tables.has('history_items');
  } catch {
    return false;
  }
}

/**
 * Parse a Chrome `History`, Firefox `places.sqlite`, or Safari `History.db` buffer into SessionSync's normalized format.
 * @param {Uint8Array} bytes
 * @param {string} [sourceName]
 * @param {{ maxItems?: number, db?: ReturnType<typeof openSqliteReadOnly> }} [options]
 */
export function parseHistoryDatabase(bytes, sourceName = 'History', options = {}) {
  const maxItems = options.maxItems || DEFAULT_MAX_ITEMS;
  const db = options.db || openSqliteReadOnly(bytes);

  if (db.tables.has('moz_places')) {
    return parseFirefoxPlaces(db, sourceName, maxItems);
  }
  if (db.tables.has('urls')) {
    return parseChromeHistory(db, sourceName, maxItems);
  }
  if (db.tables.has('history_items')) {
    return parseSafariHistory(db, sourceName, maxItems);
  }

  throw new Error('SQLite database is not a recognized Chrome History, Firefox places.sqlite, or Safari History.db file.');
}

function parseChromeHistory(db, sourceName, maxItems) {
  const rows = db.readTable('urls');
  const entries = [];

  for (const row of rows) {
    const url = row.url;
    if (typeof url !== 'string' || !/^https?:/i.test(url)) continue;
    if (row.hidden === 1) continue;

    const lastAccessed = chromeMicrosToUnixMs(row.last_visit_time);
    entries.push({
      id: `ch-hist-${row.id ?? row._rowid}`,
      title: (typeof row.title === 'string' && row.title.trim()) ? row.title.trim() : url,
      url,
      pinned: false,
      hidden: false,
      lastAccessed,
      visitCount: typeof row.visit_count === 'number' ? row.visit_count : 1,
    });
  }

  entries.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const totalCount = entries.length;
  const capped = entries.slice(0, maxItems);
  const warnings = [];
  if (totalCount > maxItems) {
    warnings.push(`Showing the ${maxItems} most recently visited pages out of ${totalCount} total history entries.`);
  }
  warnings.push('Fallback history recovery: groups recent visits by date (window layouts are not stored in History).');

  return {
    format: 'chrome-history',
    browserHint: 'Chromium History',
    sourceName,
    timestamp: capped[0]?.lastAccessed || null,
    windows: groupByVisitDay(capped, 'ch-hist'),
    closedWindows: [],
    closedTabs: [],
    warnings,
  };
}

function parseFirefoxPlaces(db, sourceName, maxItems) {
  const rows = db.readTable('moz_places');
  const entries = [];

  for (const row of rows) {
    const url = row.url;
    if (typeof url !== 'string' || !/^https?:/i.test(url)) continue;
    if (row.hidden === 1) continue;

    const lastAccessed = firefoxMicrosToUnixMs(row.last_visit_date);
    if (!lastAccessed && (!row.visit_count || row.visit_count <= 0)) continue;

    entries.push({
      id: `ff-place-${row.id ?? row._rowid}`,
      title: (typeof row.title === 'string' && row.title.trim()) ? row.title.trim() : url,
      url,
      pinned: false,
      hidden: false,
      lastAccessed,
      visitCount: typeof row.visit_count === 'number' ? row.visit_count : 1,
    });
  }

  entries.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const totalCount = entries.length;
  const capped = entries.slice(0, maxItems);
  const warnings = [];
  if (totalCount > maxItems) {
    warnings.push(`Showing the ${maxItems} most recently visited pages out of ${totalCount} total places entries.`);
  }
  warnings.push('Fallback history recovery: groups recent visits by date (window layouts are not stored in places.sqlite).');

  return {
    format: 'firefox-places',
    browserHint: 'Firefox Places',
    sourceName,
    timestamp: capped[0]?.lastAccessed || null,
    windows: groupByVisitDay(capped, 'ff-place'),
    closedWindows: [],
    closedTabs: [],
    warnings,
  };
}

function parseSafariHistory(db, sourceName, maxItems) {
  const itemRows = db.readTable('history_items');
  const visitRows = db.tables.has('history_visits') ? db.readTable('history_visits') : [];

  const latestVisitByItem = new Map();
  for (const v of visitRows) {
    const itemId = v.history_item;
    if (itemId == null) continue;
    const ms = safariSecondsToUnixMs(v.visit_time);
    const title = typeof v.title === 'string' && v.title.trim() ? v.title.trim() : '';
    const prev = latestVisitByItem.get(itemId);
    if (!prev || (ms || 0) >= (prev.ms || 0)) {
      latestVisitByItem.set(itemId, { ms: ms || prev?.ms || null, title: title || prev?.title || '' });
    } else if (!prev.title && title) {
      prev.title = title;
    }
  }

  const entries = [];
  for (const row of itemRows) {
    const url = row.url;
    if (typeof url !== 'string' || !/^https?:/i.test(url)) continue;
    const visit = latestVisitByItem.get(row.id ?? row._rowid);
    entries.push({
      id: `sf-hist-${row.id ?? row._rowid}`,
      title: visit?.title || url,
      url,
      pinned: false,
      hidden: false,
      lastAccessed: visit?.ms || null,
      visitCount: typeof row.visit_count === 'number' ? row.visit_count : 1,
    });
  }

  entries.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const totalCount = entries.length;
  const capped = entries.slice(0, maxItems);
  const warnings = [];
  if (totalCount > maxItems) {
    warnings.push(`Showing the ${maxItems} most recently visited pages out of ${totalCount} total Safari history entries.`);
  }
  warnings.push('Fallback history recovery: groups recent visits by date (window layouts are not stored in History.db).');

  return {
    format: 'safari-history',
    browserHint: 'Safari History',
    sourceName,
    timestamp: capped[0]?.lastAccessed || null,
    windows: groupByVisitDay(capped, 'sf-hist'),
    closedWindows: [],
    closedTabs: [],
    warnings,
  };
}
