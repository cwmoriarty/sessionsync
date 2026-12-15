/**
 * Chrome / Chromium / Brave / Edge / Arc SNSS binary session & tab restore parser.
 * Supports Session_* (SessionService) and Tabs_* (TabRestoreService) SNSS v1 and v3 files.
 * Pure JS, zero dependencies. Works in browsers and Node.js.
 */

const SNSS_MAGIC = 0x53534e53; // "SNSS" in little-endian
const WINDOWS_EPOCH_OFFSET_MS = 11644473600000;

export function isSnss(bytes) {
  if (!bytes || bytes.length < 8) return false;
  return (
    bytes[0] === 0x53 && // S
    bytes[1] === 0x4e && // N
    bytes[2] === 0x53 && // S
    bytes[3] === 0x53 // S
  );
}

function align4(n) {
  return (n + 3) & ~3;
}

function chromeTimeToUnixMs(micros) {
  if (!micros || micros <= 0) return null;
  const ms = Math.floor(Number(micros) / 1000) - WINDOWS_EPOCH_OFFSET_MS;
  // Sanity check: between year 2000 and year 2100
  if (ms < 946684800000 || ms > 4102444800000) return null;
  return ms;
}

/**
 * Lightweight reader for Chromium base::Pickle payloads.
 */
class PickleReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 4) {
      this.valid = false;
      this.offset = 0;
      this.end = 0;
      return;
    }
    const payloadSize = this.view.getUint32(0, true);
    this.offset = 4;
    this.end = Math.min(bytes.length, 4 + payloadSize);
    this.valid = payloadSize > 0 && payloadSize <= bytes.length - 4 + 4;
  }

  remaining() {
    return this.end - this.offset;
  }

  readInt32() {
    if (this.offset + 4 > this.end) return null;
    const val = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return val;
  }

  readUint32() {
    if (this.offset + 4 > this.end) return null;
    const val = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return val;
  }

  readString() {
    const len = this.readUint32();
    if (len === null || len > this.remaining()) return null;
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += align4(len);
    return new TextDecoder('utf-8', { fatal: false }).decode(slice);
  }

  readString16() {
    const charLen = this.readUint32();
    if (charLen === null) return null;
    const byteLen = charLen * 2;
    if (byteLen > this.remaining()) return null;
    const slice = this.bytes.subarray(this.offset, this.offset + byteLen);
    this.offset += align4(byteLen);
    return new TextDecoder('utf-16le', { fatal: false }).decode(slice);
  }
}

function parseNavigationPickle(payload) {
  const reader = new PickleReader(payload);
  if (!reader.valid) return null;

  const tabId = reader.readInt32();
  const navIndex = reader.readInt32();
  const url = reader.readString();
  const title = reader.readString16();

  if (tabId === null || navIndex === null || typeof url !== 'string' || url.length === 0) {
    return null;
  }

  // Basic URL sanity check to distinguish TabNavigation pickles from unrelated pickles
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
    return null;
  }

  return {
    tabId,
    navIndex,
    url,
    title: title || url,
  };
}

/**
 * Determine if a command stream is a TabRestoreService (Tabs_*) file or SessionService (Session_*) file.
 */
function detectSnssKind(commands, sourceName = '') {
  const lower = String(sourceName).toLowerCase();
  if (/(^|[\\/])tabs_\d+/.test(lower) || lower.startsWith('tabs_')) {
    return 'tabs';
  }
  if (/(^|[\\/])session_\d+/.test(lower) || lower.startsWith('session_')) {
    return 'session';
  }

  // Structural heuristic: count valid navigation pickles on command 1 (Tabs) vs command 6 (Session)
  let cmd1Navs = 0;
  let cmd6Navs = 0;
  for (const cmd of commands) {
    if (cmd.id === 1 && parseNavigationPickle(cmd.payload)) cmd1Navs++;
    if (cmd.id === 6 && parseNavigationPickle(cmd.payload)) cmd6Navs++;
  }
  return cmd1Navs > cmd6Navs ? 'tabs' : 'session';
}

function readInt32LE(bytes, offset) {
  if (offset + 4 > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getInt32(offset, true);
}

function readBigInt64LE(bytes, offset) {
  if (offset + 8 > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getBigInt64(offset, true);
}

/**
 * Parse a Chrome/Chromium SNSS binary buffer.
 * @param {Uint8Array} bytes
 * @param {string} [sourceName]
 */
export function parseSnss(bytes, sourceName = 'Session') {
  if (!isSnss(bytes)) {
    throw new Error('Not a valid SNSS file (missing SNSS magic header).');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== SNSS_MAGIC) {
    throw new Error('Invalid SNSS magic.');
  }

  const version = view.getUint32(4, true);
  const warnings = [];
  if (version === 2 || version === 4) {
    warnings.push(`SNSS file reports encrypted version ${version}; unreadable records will be skipped.`);
  } else if (version !== 1 && version !== 3) {
    warnings.push(`Unexpected SNSS version ${version}; attempting best-effort parse.`);
  }

  // Read command stream
  const commands = [];
  let offset = 8;
  while (offset + 2 <= bytes.length) {
    const size = view.getUint16(offset, true);
    offset += 2;
    if (size === 0) break;
    if (offset + size > bytes.length) {
      warnings.push('File ended mid-record (common after browser crash); parsed all preceding records.');
      break;
    }
    const id = bytes[offset];
    const payload = bytes.subarray(offset + 1, offset + size);
    commands.push({ id, payload });
    offset += size;
  }

  const kind = detectSnssKind(commands, sourceName);
  const navCommandId = kind === 'tabs' ? 1 : 6;

  // Track tabs and windows
  const tabsById = new Map(); // tabId -> { id, windowId, index, pinned, closed, closedAt, lastActive, selectedNavIndex, navigations: Map<idx, {url,title}> }
  const windowsById = new Map(); // windowId -> { id, closed, closedAt, selectedTabIndex }
  let latestTimestamp = null;

  const ensureTab = (tabId) => {
    let tab = tabsById.get(tabId);
    if (!tab) {
      tab = {
        id: tabId,
        windowId: 0,
        index: Number.MAX_SAFE_INTEGER,
        pinned: false,
        closed: false,
        closedAt: null,
        lastActive: null,
        selectedNavIndex: null,
        navigations: new Map(),
      };
      tabsById.set(tabId, tab);
    }
    return tab;
  };

  const ensureWindow = (windowId) => {
    let win = windowsById.get(windowId);
    if (!win) {
      win = {
        id: windowId,
        closed: false,
        closedAt: null,
        selectedTabIndex: 0,
      };
      windowsById.set(windowId, win);
    }
    return win;
  };

  const noteTime = (ms) => {
    if (ms && (!latestTimestamp || ms > latestTimestamp)) {
      latestTimestamp = ms;
    }
  };

  for (const { id, payload } of commands) {
    if (id === navCommandId) {
      const nav = parseNavigationPickle(payload);
      if (nav) {
        const tab = ensureTab(nav.tabId);
        tab.navigations.set(nav.navIndex, { url: nav.url, title: nav.title });
      }
      continue;
    }

    if (kind === 'session') {
      switch (id) {
        case 0: {
          // kCommandSetTabWindow: window_id (int32), tab_id (int32)
          const windowId = readInt32LE(payload, 0);
          const tabId = readInt32LE(payload, 4);
          if (windowId !== null && tabId !== null) {
            ensureWindow(windowId);
            const tab = ensureTab(tabId);
            tab.windowId = windowId;
          }
          break;
        }
        case 2: {
          // kCommandSetTabIndexInWindow: tab_id (int32), index (int32)
          const tabId = readInt32LE(payload, 0);
          const index = readInt32LE(payload, 4);
          if (tabId !== null && index !== null) {
            ensureTab(tabId).index = index;
          }
          break;
        }
        case 7: {
          // kCommandSetSelectedNavigationIndex: tab_id (int32), index (int32)
          const tabId = readInt32LE(payload, 0);
          const index = readInt32LE(payload, 4);
          if (tabId !== null && index !== null) {
            ensureTab(tabId).selectedNavIndex = index;
          }
          break;
        }
        case 8: {
          // kCommandSetSelectedTabInIndex: window_id (int32), index (int32)
          const windowId = readInt32LE(payload, 0);
          const index = readInt32LE(payload, 4);
          if (windowId !== null && index !== null) {
            ensureWindow(windowId).selectedTabIndex = index;
          }
          break;
        }
        case 12: {
          // kCommandSetPinnedState: tab_id (int32), pinned (uint8/bool)
          const tabId = readInt32LE(payload, 0);
          if (tabId !== null && payload.length >= 5) {
            ensureTab(tabId).pinned = payload[4] !== 0;
          }
          break;
        }
        case 14: {
          // kCommandTabClosed: tab_id (int32), close_time (int64)
          const tabId = readInt32LE(payload, 0);
          const closeTime = readBigInt64LE(payload, 8) ?? readBigInt64LE(payload, 4);
          if (tabId !== null) {
            const tab = ensureTab(tabId);
            tab.closed = true;
            tab.closedAt = chromeTimeToUnixMs(closeTime);
            noteTime(tab.closedAt);
          }
          break;
        }
        case 15: {
          // kCommandWindowClosed: window_id (int32), close_time (int64)
          const windowId = readInt32LE(payload, 0);
          const closeTime = readBigInt64LE(payload, 8) ?? readBigInt64LE(payload, 4);
          if (windowId !== null) {
            const win = ensureWindow(windowId);
            win.closed = true;
            win.closedAt = chromeTimeToUnixMs(closeTime);
            noteTime(win.closedAt);
          }
          break;
        }
        case 23: {
          // kCommandLastActiveTime: tab_id (int32), time (int64)
          const tabId = readInt32LE(payload, 0);
          const activeTime = readBigInt64LE(payload, 8) ?? readBigInt64LE(payload, 4);
          if (tabId !== null) {
            const ms = chromeTimeToUnixMs(activeTime);
            ensureTab(tabId).lastActive = ms;
            noteTime(ms);
          }
          break;
        }
        default:
          break;
      }
    } else {
      // TabRestoreService (Tabs_*) commands
      switch (id) {
        case 2: {
          // kCommandRestoredEntry: entry_id (int32)
          const entryId = readInt32LE(payload, 0);
          if (entryId !== null && tabsById.has(entryId)) {
            tabsById.get(entryId).closed = true;
          }
          break;
        }
        case 4: {
          // kCommandSelectedNavigationInTab: tab_id (int32), index (int32), timestamp (int64)
          const tabId = readInt32LE(payload, 0);
          const index = readInt32LE(payload, 4);
          const ts = readBigInt64LE(payload, 8);
          if (tabId !== null) {
            const tab = ensureTab(tabId);
            if (index !== null) tab.selectedNavIndex = index;
            const ms = chromeTimeToUnixMs(ts);
            if (ms) {
              tab.lastActive = ms;
              noteTime(ms);
            }
          }
          break;
        }
        case 5: {
          // kCommandPinnedState: tab_id (int32), pinned (uint8)
          const tabId = readInt32LE(payload, 0);
          if (tabId !== null && payload.length >= 5) {
            ensureTab(tabId).pinned = payload[4] !== 0;
          }
          break;
        }
        default:
          break;
      }
    }
  }

  // Convert accumulated tabs into normalized windows / closedWindows / closedTabs
  const openWindowsMap = new Map();
  const closedWindowsMap = new Map();
  const closedTabs = [];

  for (const tab of tabsById.values()) {
    if (tab.navigations.size === 0) continue;

    // Pick selected navigation or highest index navigation
    let activeNav = null;
    if (tab.selectedNavIndex !== null && tab.navigations.has(tab.selectedNavIndex)) {
      activeNav = tab.navigations.get(tab.selectedNavIndex);
    } else {
      const sortedKeys = [...tab.navigations.keys()].sort((a, b) => a - b);
      activeNav = tab.navigations.get(sortedKeys[sortedKeys.length - 1]);
    }
    if (!activeNav || !activeNav.url) continue;

    const normalizedTab = {
      id: `snss-tab-${tab.id}`,
      title: activeNav.title || activeNav.url,
      url: activeNav.url,
      pinned: tab.pinned,
      hidden: false,
      lastAccessed: tab.lastActive,
      closedAt: tab.closedAt,
      historyCount: tab.navigations.size,
      _sortIndex: tab.index,
      _rawId: tab.id,
    };

    const winMeta = windowsById.get(tab.windowId);
    if (kind === 'tabs') {
      // Tabs_* files represent recently closed tabs/restorable entries
      closedTabs.push(normalizedTab);
    } else if (winMeta?.closed) {
      if (!closedWindowsMap.has(tab.windowId)) {
        closedWindowsMap.set(tab.windowId, {
          id: `snss-cwin-${tab.windowId}`,
          title: `Closed Window ${tab.windowId}`,
          closedAt: winMeta.closedAt,
          tabs: [],
        });
      }
      closedWindowsMap.get(tab.windowId).tabs.push(normalizedTab);
    } else if (tab.closed) {
      closedTabs.push(normalizedTab);
    } else {
      const winKey = tab.windowId || 0;
      if (!openWindowsMap.has(winKey)) {
        openWindowsMap.set(winKey, {
          id: `snss-win-${winKey}`,
          title: winKey === 0 ? 'Recovered Tabs' : `Window ${openWindowsMap.size + 1}`,
          selectedTabIndex: winMeta?.selectedTabIndex ?? 0,
          tabs: [],
        });
      }
      openWindowsMap.get(winKey).tabs.push(normalizedTab);
    }
  }

  const sortAndCleanTabs = (list) =>
    list
      .sort((a, b) => a._sortIndex - b._sortIndex || a._rawId - b._rawId)
      .map(({ _sortIndex, _rawId, ...rest }) => rest);

  const windows = [...openWindowsMap.values()].map((w, idx) => ({
    ...w,
    title: w.id === 'snss-win-0' && openWindowsMap.size === 1 ? 'Window 1' : w.title || `Window ${idx + 1}`,
    tabs: sortAndCleanTabs(w.tabs),
  }));

  const closedWindows = [...closedWindowsMap.values()].map((w, idx) => ({
    ...w,
    title: `Closed Window ${idx + 1}`,
    tabs: sortAndCleanTabs(w.tabs),
  }));

  const cleanedClosedTabs = sortAndCleanTabs(closedTabs);

  return {
    format: kind === 'tabs' ? 'snss-tabs' : 'snss-session',
    browserHint: 'Chromium',
    sourceName,
    timestamp: latestTimestamp,
    windows,
    closedWindows,
    closedTabs: cleanedClosedTabs,
    warnings,
  };
}

/**
 * Helper to build an SNSS binary buffer from commands (for unit testing).
 */
export function buildSnssBuffer(commands, version = 3) {
  let totalSize = 8;
  for (const cmd of commands) {
    totalSize += 2 + 1 + cmd.payload.length;
  }
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  out[0] = 0x53;
  out[1] = 0x4e;
  out[2] = 0x53;
  out[3] = 0x53;
  view.setUint32(4, version, true);

  let offset = 8;
  for (const cmd of commands) {
    const size = 1 + cmd.payload.length;
    view.setUint16(offset, size, true);
    offset += 2;
    out[offset++] = cmd.id;
    out.set(cmd.payload, offset);
    offset += cmd.payload.length;
  }
  return out;
}

/**
 * Helper to build a Chromium Pickle payload for UpdateTabNavigation (for unit testing).
 */
export function buildNavigationPickle({ tabId, navIndex = 0, url, title = '' }) {
  const urlBytes = new TextEncoder().encode(url);
  const titleChars = title.length;
  const titleBytes = new Uint8Array(titleChars * 2);
  const titleView = new DataView(titleBytes.buffer);
  for (let i = 0; i < titleChars; i++) {
    titleView.setUint16(i * 2, title.charCodeAt(i), true);
  }

  const payloadSize = 4 + 4 + 4 + align4(urlBytes.length) + 4 + align4(titleBytes.length);
  const buf = new Uint8Array(4 + payloadSize);
  const view = new DataView(buf.buffer);
  let pos = 0;
  view.setUint32(pos, payloadSize, true);
  pos += 4;
  view.setInt32(pos, tabId, true);
  pos += 4;
  view.setInt32(pos, navIndex, true);
  pos += 4;
  view.setUint32(pos, urlBytes.length, true);
  pos += 4;
  buf.set(urlBytes, pos);
  pos += align4(urlBytes.length);
  view.setUint32(pos, titleChars, true);
  pos += 4;
  buf.set(titleBytes, pos);
  return buf;
}
