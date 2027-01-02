/**
 * Safari session & iCloud Tabs parser.
 * Supports:
 *   - LastSession.plist (binary or XML plist)
 *   - RecentlyClosedTabs.plist (binary or XML plist)
 *   - CloudTabs.db (SQLite 3 database of iCloud synced tabs across Apple devices)
 */

import { isBinaryPlist, isXmlPlist, parsePlist } from './bplist.js';
import { isSqlite, openSqliteReadOnly } from './sqlite.js';

const APPLE_EPOCH_OFFSET_MS = 978307200000;

function toUnixMs(val) {
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    // Apple Core Data timestamps are seconds since 2001-01-01 (~7e8..9e8)
    if (val > 1e8 && val < 2e9) {
      return Math.round(APPLE_EPOCH_OFFSET_MS + val * 1000);
    }
    if (val > 1e12) return Math.round(val);
    return Math.round(val * 1000);
  }
  return null;
}

function normalizeSafariTab(raw, fallbackId) {
  const url = raw?.TabURL || raw?.URL || raw?.url;
  if (typeof url !== 'string' || url.length === 0) return null;
  const title = raw?.TabTitle || raw?.Title || raw?.title || url;
  return {
    id: `safari-tab-${fallbackId}`,
    title,
    url,
    pinned: Boolean(raw?.IsPinned || raw?.TabIsPinned || raw?.is_pinned),
    hidden: false,
    lastAccessed: toUnixMs(raw?.LastVisitTime || raw?.DateClosed || raw?.last_viewed_time),
    closedAt: toUnixMs(raw?.DateClosed),
  };
}

export function isSafariPlist(bytes) {
  return isBinaryPlist(bytes) || isXmlPlist(bytes);
}

export function parseSafariPlist(bytes, sourceName = 'LastSession.plist') {
  const data = parsePlist(bytes);
  if (!data || typeof data !== 'object') {
    throw new Error('Plist root is not a dictionary.');
  }

  const windows = [];
  const closedWindows = [];
  const closedTabs = [];
  let latestTimestamp = null;

  const noteTime = (ms) => {
    if (ms && (!latestTimestamp || ms > latestTimestamp)) latestTimestamp = ms;
  };

  // LastSession.plist -> SessionWindows[]
  if (Array.isArray(data.SessionWindows)) {
    data.SessionWindows.forEach((win, wIdx) => {
      const tabStates = Array.isArray(win?.TabStates) ? win.TabStates : [];
      const tabs = [];
      tabStates.forEach((t, tIdx) => {
        const norm = normalizeSafariTab(t, `win-${wIdx}-${tIdx}`);
        if (norm) {
          noteTime(norm.lastAccessed);
          tabs.push(norm);
        }
      });
      if (tabs.length > 0) {
        windows.push({
          id: `safari-win-${wIdx + 1}`,
          title: win?.TabGroupTitle || `Window ${wIdx + 1}`,
          selectedTabIndex: typeof win?.SelectedTabIndex === 'number' ? win.SelectedTabIndex : 0,
          tabs,
        });
      }
    });
  }

  // RecentlyClosedTabs.plist -> ClosedStates[] (older Safari) or ClosedTabOrWindowPersistentStates[] (modern macOS Safari)
  const rawClosedEntries = [];
  if (Array.isArray(data.ClosedStates)) {
    rawClosedEntries.push(...data.ClosedStates);
  }
  if (Array.isArray(data.ClosedTabOrWindowPersistentStates)) {
    for (const item of data.ClosedTabOrWindowPersistentStates) {
      if (item && typeof item.PersistentState === 'object' && item.PersistentState !== null) {
        rawClosedEntries.push(item.PersistentState);
      }
    }
  }

  rawClosedEntries.forEach((entry, idx) => {
    if (Array.isArray(entry?.TabStates)) {
      const tabs = [];
      entry.TabStates.forEach((t, tIdx) => {
        const norm = normalizeSafariTab(t, `cwin-${idx}-${tIdx}`);
        if (norm) {
          noteTime(norm.closedAt || norm.lastAccessed);
          tabs.push(norm);
        }
      });
      if (tabs.length > 0) {
        closedWindows.push({
          id: `safari-cwin-${idx + 1}`,
          title: entry?.TabTitle || `Closed Window ${idx + 1}`,
          closedAt: toUnixMs(entry?.DateClosed),
          tabs,
        });
      }
    } else {
      const norm = normalizeSafariTab(entry, `closed-${idx}`);
      if (norm) {
        noteTime(norm.closedAt || norm.lastAccessed);
        closedTabs.push(norm);
      }
    }
  });

  if (windows.length === 0 && closedWindows.length === 0 && closedTabs.length === 0) {
    throw new Error('Plist does not contain recognizable Safari SessionWindows or ClosedStates.');
  }

  return {
    format: 'safari-plist',
    browserHint: 'Safari',
    sourceName,
    timestamp: latestTimestamp,
    windows,
    closedWindows,
    closedTabs,
    warnings: [],
  };
}

export function isSafariCloudTabs(bytes) {
  if (!isSqlite(bytes)) return false;
  try {
    const db = openSqliteReadOnly(bytes);
    return db.tables.has('cloud_tabs');
  } catch {
    return false;
  }
}

export function parseSafariCloudTabs(bytes, sourceName = 'CloudTabs.db', options = {}) {
  const db = options.db || openSqliteReadOnly(bytes);
  if (!db.tables.has('cloud_tabs')) {
    throw new Error('SQLite database does not contain a Safari cloud_tabs table.');
  }

  const deviceRows = db.readTable('cloud_tab_devices');
  const tabRows = db.readTable('cloud_tabs');

  const deviceNames = new Map();
  let latestTimestamp = null;

  for (const d of deviceRows) {
    const uuid = d.device_uuid;
    if (uuid) {
      deviceNames.set(uuid, d.device_name || 'Apple Device');
      const ms = toUnixMs(d.last_modified);
      if (ms && (!latestTimestamp || ms > latestTimestamp)) latestTimestamp = ms;
    }
  }

  const tabsByDevice = new Map();
  for (const row of tabRows) {
    const url = row.url;
    if (typeof url !== 'string' || url.length === 0) continue;
    const deviceKey = row.device_uuid || 'unknown-device';
    if (!tabsByDevice.has(deviceKey)) {
      tabsByDevice.set(deviceKey, []);
    }
    tabsByDevice.get(deviceKey).push({
      id: `icloud-tab-${row.tab_uuid || row._rowid}`,
      title: row.title || url,
      url,
      pinned: Boolean(row.is_pinned),
      hidden: false,
      lastAccessed: toUnixMs(row.last_viewed_time),
      _pos: typeof row.position === 'number' ? row.position : row._rowid,
    });
  }

  const windows = [];
  let winIdx = 1;
  for (const [deviceKey, list] of tabsByDevice.entries()) {
    list.sort((a, b) => a._pos - b._pos);
    const tabs = list.map(({ _pos, ...rest }) => rest);
    windows.push({
      id: `safari-device-${winIdx++}`,
      title: deviceNames.get(deviceKey) || `iCloud Device ${winIdx - 1}`,
      tabs,
    });
  }

  const warnings = [];
  if (windows.length === 0 && db.walMode) {
    warnings.push(
      'CloudTabs.db uses SQLite Write-Ahead Logging (WAL); uncheckpointed tabs remain in CloudTabs.db-wal until Safari checkpoints.'
    );
  }

  return {
    format: 'safari-cloudtabs',
    browserHint: 'Safari (iCloud Tabs)',
    sourceName,
    timestamp: latestTimestamp,
    windows,
    closedWindows: [],
    closedTabs: [],
    warnings,
  };
}

export function isSafariTabsDb(bytes) {
  if (!isSqlite(bytes)) return false;
  try {
    const db = openSqliteReadOnly(bytes);
    return db.tables.has('bookmarks') && db.tables.has('windows');
  } catch {
    return false;
  }
}

/**
 * Parse modern macOS Safari `SafariTabs.db` (open windows, Safari Tab Groups, and closed tabs).
 */
export function parseSafariTabsDb(bytes, sourceName = 'SafariTabs.db', options = {}) {
  const db = options.db || openSqliteReadOnly(bytes);
  if (!db.tables.has('bookmarks')) {
    throw new Error('SQLite database does not contain a Safari bookmarks/tabs table.');
  }

  const rows = db.readTable('bookmarks');
  const groupsById = new Map();
  const openByParent = new Map();
  const closedTabs = [];
  let latestTimestamp = null;

  const noteTime = (ms) => {
    if (ms && (!latestTimestamp || ms > latestTimestamp)) latestTimestamp = ms;
  };

  for (const row of rows) {
    if (row.deleted === 1 || row.hidden === 1) continue;
    const rowId = row.id ?? row._rowid;
    if (row.type === 1 && rowId != null) {
      groupsById.set(rowId, {
        id: rowId,
        title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : '',
        orderIndex: typeof row.order_index === 'number' ? row.order_index : row._rowid,
      });
    }
  }

  for (const row of rows) {
    if (row.deleted === 1 || row.hidden === 1) continue;
    if (row.type !== 0) continue;
    const url = row.url;
    if (typeof url !== 'string' || url.length === 0) continue;

    const closedAt = toUnixMs(row.date_closed);
    const lastAccessed = toUnixMs(row.last_modified) || closedAt;
    noteTime(lastAccessed);

    const parentMeta = groupsById.get(row.parent);
    const tab = {
      id: `safari-tabdb-${row.external_uuid || row.id || row._rowid}`,
      title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : url,
      url,
      pinned: false,
      hidden: false,
      lastAccessed,
      closedAt,
      _pos: typeof row.order_index === 'number' ? row.order_index : row._rowid,
    };

    if (closedAt) {
      const { _pos, ...clean } = tab;
      closedTabs.push(clean);
    } else {
      const parentKey = row.parent ?? 'default';
      if (!openByParent.has(parentKey)) {
        openByParent.set(parentKey, {
          title: parentMeta?.title || '',
          order: parentMeta?.orderIndex ?? 0,
          tabs: [],
        });
      }
      openByParent.get(parentKey).tabs.push(tab);
    }
  }

  const sortedGroups = [...openByParent.entries()].sort((a, b) => a[1].order - b[1].order);
  const windows = sortedGroups.map(([parentKey, entry], idx) => {
    entry.tabs.sort((a, b) => a._pos - b._pos);
    return {
      id: `safari-group-${parentKey}`,
      title: entry.title || `Safari Window ${idx + 1}`,
      tabs: entry.tabs.map(({ _pos, ...rest }) => rest),
    };
  });

  const warnings = [];
  if (windows.length === 0 && closedTabs.length === 0 && db.walMode) {
    warnings.push(
      'SafariTabs.db uses SQLite Write-Ahead Logging (WAL); uncheckpointed tabs remain in SafariTabs.db-wal until Safari checkpoints.'
    );
  }

  return {
    format: 'safari-tabsdb',
    browserHint: 'Safari',
    sourceName,
    timestamp: latestTimestamp,
    windows,
    closedWindows: [],
    closedTabs,
    warnings,
  };
}
