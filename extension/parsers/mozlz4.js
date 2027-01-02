/**
 * Firefox mozLz40 (.jsonlz4 / .baklz4) decompressor and sessionstore normalizer.
 * Pure JS, zero dependencies. Works in browsers and Node.js.
 */

const MOZLZ4_MAGIC = new Uint8Array([0x6d, 0x6f, 0x7a, 0x4c, 0x7a, 0x34, 0x30, 0x00]); // "mozLz40\0"
const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024; // 256 MB safety cap

export function isMozLz4(bytes) {
  if (!bytes || bytes.length < 12) return false;
  for (let i = 0; i < MOZLZ4_MAGIC.length; i++) {
    if (bytes[i] !== MOZLZ4_MAGIC[i]) return false;
  }
  return true;
}

/**
 * Decompress a Firefox mozLz40 buffer into raw UTF-8 bytes.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function decompressMozLz4(bytes) {
  if (!isMozLz4(bytes)) {
    throw new Error('Not a valid mozLz40 file (missing mozLz40 header).');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uncompressedSize = view.getUint32(8, true);

  if (uncompressedSize > MAX_UNCOMPRESSED_BYTES) {
    throw new Error(`Uncompressed size ${uncompressedSize} exceeds safety limit.`);
  }

  const out = new Uint8Array(uncompressedSize);
  let src = 12;
  let dst = 0;
  const srcEnd = bytes.length;

  while (src < srcEnd) {
    const token = bytes[src++];

    // 1. Copy literals
    let literalLength = token >>> 4;
    if (literalLength === 15) {
      let extra;
      do {
        if (src >= srcEnd) throw new Error('Truncated LZ4 literal length.');
        extra = bytes[src++];
        literalLength += extra;
      } while (extra === 255);
    }

    if (src + literalLength > srcEnd) {
      throw new Error('Truncated LZ4 literal payload.');
    }
    if (dst + literalLength > uncompressedSize) {
      throw new Error('LZ4 literal output exceeds declared uncompressed size.');
    }

    out.set(bytes.subarray(src, src + literalLength), dst);
    src += literalLength;
    dst += literalLength;

    // End of block check (last sequence has no match)
    if (src >= srcEnd) break;

    // 2. Copy match
    if (src + 2 > srcEnd) {
      throw new Error('Truncated LZ4 match offset.');
    }
    const offset = bytes[src] | (bytes[src + 1] << 8);
    src += 2;

    if (offset === 0 || offset > dst) {
      throw new Error(`Invalid LZ4 match offset ${offset} at output position ${dst}.`);
    }

    let matchLength = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let extra;
      do {
        if (src >= srcEnd) throw new Error('Truncated LZ4 match length.');
        extra = bytes[src++];
        matchLength += extra;
      } while (extra === 255);
    }

    if (dst + matchLength > uncompressedSize) {
      throw new Error('LZ4 match output exceeds declared uncompressed size.');
    }

    // Byte-by-byte copy handles overlapping matches (e.g. RLE where offset < matchLength)
    let matchPos = dst - offset;
    for (let i = 0; i < matchLength; i++) {
      out[dst++] = out[matchPos++];
    }
  }

  return dst === uncompressedSize ? out : out.subarray(0, dst);
}

/**
 * Compress bytes into a valid mozLz40 container (simple literal-only or basic LZ4 block).
 * Useful for tests and round-trip verification.
 * @param {Uint8Array|string} input
 * @returns {Uint8Array}
 */
export function compressMozLz4(input) {
  const raw = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const chunks = [];

  // Header: 8-byte magic + 4-byte uncompressed size
  const header = new Uint8Array(12);
  header.set(MOZLZ4_MAGIC, 0);
  new DataView(header.buffer).setUint32(8, raw.length, true);
  chunks.push(header);

  // Simple LZ4 block with hash-based back-reference matching for realistic compression
  const hashTable = new Int32Array(1 << 14).fill(-1);
  const block = [];
  let pos = 0;
  let anchor = 0;
  const end = raw.length;
  const matchLimit = end - 12;

  const writeLengthBytes = (len) => {
    let rem = len;
    while (rem >= 255) {
      block.push(255);
      rem -= 255;
    }
    block.push(rem);
  };

  while (pos < matchLimit) {
    const h =
      (((raw[pos] | (raw[pos + 1] << 8) | (raw[pos + 2] << 16) | (raw[pos + 3] << 24)) * 2654435761) >>> 18) &
      0x3fff;
    const candidate = hashTable[h];
    hashTable[h] = pos;

    if (
      candidate >= 0 &&
      pos - candidate <= 65535 &&
      raw[candidate] === raw[pos] &&
      raw[candidate + 1] === raw[pos + 1] &&
      raw[candidate + 2] === raw[pos + 2] &&
      raw[candidate + 3] === raw[pos + 3]
    ) {
      // Found a match of at least 4 bytes
      let matchLen = 4;
      while (pos + matchLen < end - 5 && raw[candidate + matchLen] === raw[pos + matchLen]) {
        matchLen++;
      }

      const litLen = pos - anchor;
      const offset = pos - candidate;
      const tokenLit = Math.min(litLen, 15);
      const tokenMatch = Math.min(matchLen - 4, 15);
      block.push((tokenLit << 4) | tokenMatch);

      if (litLen >= 15) writeLengthBytes(litLen - 15);
      for (let i = anchor; i < pos; i++) block.push(raw[i]);

      block.push(offset & 0xff, (offset >>> 8) & 0xff);
      if (matchLen - 4 >= 15) writeLengthBytes(matchLen - 4 - 15);

      pos += matchLen;
      anchor = pos;
    } else {
      pos++;
    }
  }

  // Final literals
  const finalLit = end - anchor;
  if (finalLit > 0 || end === 0) {
    const tokenLit = Math.min(finalLit, 15);
    block.push(tokenLit << 4);
    if (finalLit >= 15) writeLengthBytes(finalLit - 15);
    for (let i = anchor; i < end; i++) block.push(raw[i]);
  }

  chunks.push(new Uint8Array(block));
  const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const result = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    result.set(c, offset);
    offset += c.length;
  }
  return result;
}

const VALID_FIREFOX_GROUP_COLORS = new Set([
  'blue',
  'purple',
  'cyan',
  'orange',
  'yellow',
  'pink',
  'green',
  'grey',
  'red',
]);

function normalizeFirefoxTab(rawTab, fallbackIndex, groupsById = null) {
  const entries = Array.isArray(rawTab?.entries) ? rawTab.entries : [];
  if (entries.length === 0) return null;

  const rawIndex = typeof rawTab.index === 'number' ? rawTab.index : entries.length;
  const clampedIdx = Math.max(1, Math.min(rawIndex, entries.length)) - 1;
  const activeEntry = entries[clampedIdx] || entries[entries.length - 1];
  const url = activeEntry?.url || '';
  if (!url) return null;

  const group = rawTab.groupId && groupsById?.has(rawTab.groupId) ? groupsById.get(rawTab.groupId) : null;

  const history = [];
  if (entries.length > 1) {
    const seenHist = new Set();
    for (let i = entries.length - 1; i >= 0 && history.length < 25; i--) {
      const e = entries[i];
      if (!e?.url || seenHist.has(e.url)) continue;
      seenHist.add(e.url);
      history.push({ url: e.url, title: e.title || e.url });
    }
  }

  return {
    id: `ff-tab-${fallbackIndex}`,
    title: activeEntry?.title || url,
    url,
    pinned: Boolean(rawTab.pinned),
    hidden: Boolean(rawTab.hidden),
    lastAccessed: typeof rawTab.lastAccessed === 'number' ? rawTab.lastAccessed : null,
    historyCount: entries.length,
    ...(history.length > 1 ? { history } : {}),
    group,
  };
}

function buildFirefoxGroupsMap(rawGroups) {
  const map = new Map();
  if (!Array.isArray(rawGroups)) return map;
  for (const g of rawGroups) {
    if (!g || !g.id) continue;
    const rawColor = String(g.color || 'grey').toLowerCase();
    const color = rawColor === 'gray' ? 'grey' : VALID_FIREFOX_GROUP_COLORS.has(rawColor) ? rawColor : 'grey';
    map.set(g.id, {
      id: String(g.id),
      title: typeof g.name === 'string' && g.name.trim() ? g.name.trim() : 'Tab Group',
      color,
      collapsed: Boolean(g.collapsed),
    });
  }
  return map;
}

/**
 * Normalize a parsed Firefox sessionstore JSON object into SessionSync's common format.
 * @param {object} data
 * @param {string} [sourceName]
 */
export function normalizeFirefoxSession(data, sourceName = 'Firefox Session') {
  const windows = [];
  const closedWindows = [];
  const closedTabs = [];

  const savedGroups = Array.isArray(data?.savedGroups) ? data.savedGroups : [];
  const rawWindows = Array.isArray(data?.windows) ? data.windows : [];
  rawWindows.forEach((win, winIdx) => {
    const groupsById = buildFirefoxGroupsMap([...(Array.isArray(win?.groups) ? win.groups : []), ...savedGroups]);
    const tabs = [];
    const rawTabs = Array.isArray(win?.tabs) ? win.tabs : [];
    rawTabs.forEach((t, tabIdx) => {
      const normalized = normalizeFirefoxTab(t, `${winIdx}-${tabIdx}`, groupsById);
      if (normalized) tabs.push(normalized);
    });

    if (tabs.length > 0) {
      windows.push({
        id: `ff-win-${winIdx + 1}`,
        title: win?.title || `Window ${winIdx + 1}`,
        selectedTabIndex: typeof win?.selected === 'number' ? win.selected - 1 : 0,
        tabs,
      });
    }

    const winClosedTabs = Array.isArray(win?._closedTabs) ? win._closedTabs : [];
    winClosedTabs.forEach((ct, ctIdx) => {
      const tabState = ct?.state || ct;
      const normalized = normalizeFirefoxTab(tabState, `closed-${winIdx}-${ctIdx}`, groupsById);
      if (normalized) {
        normalized.closedAt = typeof ct?.closedAt === 'number' ? ct.closedAt : null;
        if (ct?.title && (!normalized.title || normalized.title === normalized.url)) {
          normalized.title = ct.title;
        }
        closedTabs.push(normalized);
      }
    });
  });

  const rawClosedWindows = Array.isArray(data?._closedWindows) ? data._closedWindows : [];
  rawClosedWindows.forEach((win, winIdx) => {
    const groupsById = buildFirefoxGroupsMap([...(Array.isArray(win?.groups) ? win.groups : []), ...savedGroups]);
    const tabs = [];
    const rawTabs = Array.isArray(win?.tabs) ? win.tabs : [];
    rawTabs.forEach((t, tabIdx) => {
      const normalized = normalizeFirefoxTab(t, `cwin-${winIdx}-${tabIdx}`, groupsById);
      if (normalized) tabs.push(normalized);
    });
    if (tabs.length > 0) {
      closedWindows.push({
        id: `ff-cwin-${winIdx + 1}`,
        title: win?.title || `Closed Window ${winIdx + 1}`,
        closedAt: typeof win?.closedAt === 'number' ? win.closedAt : null,
        tabs,
      });
    }
  });

  const timestamp =
    typeof data?.session?.lastUpdate === 'number'
      ? data.session.lastUpdate
      : typeof data?.session?.startTime === 'number'
        ? data.session.startTime
        : null;

  return {
    format: 'mozlz4',
    browserHint: 'Firefox',
    sourceName,
    timestamp,
    windows,
    closedWindows,
    closedTabs,
    warnings: [],
  };
}

/**
 * Parse a raw Firefox .jsonlz4 buffer into a normalized SessionSync object.
 * @param {Uint8Array} bytes
 * @param {string} [sourceName]
 */
export function parseMozLz4(bytes, sourceName = 'sessionstore.jsonlz4') {
  const decompressed = decompressMozLz4(bytes);
  const text = new TextDecoder('utf-8').decode(decompressed);
  const data = JSON.parse(text);
  return normalizeFirefoxSession(data, sourceName);
}
