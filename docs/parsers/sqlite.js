/**
 * Pure-JS read-only SQLite 3 database reader for extracting browser tables
 * (such as Safari CloudTabs.db) without native bindings.
 * Works identically in browsers and Node.js.
 */

const SQLITE_MAGIC = 'SQLite format 3\0';
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const UTF16LE_DECODER = new TextDecoder('utf-16le', { fatal: false });
const UTF16BE_DECODER = new TextDecoder('utf-16be', { fatal: false });

export function isSqlite(bytes) {
  if (!bytes || bytes.length < 100) return false;
  for (let i = 0; i < SQLITE_MAGIC.length; i++) {
    if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

function readVarint(bytes, offset) {
  let val = 0n;
  for (let i = 0; i < 9; i++) {
    if (offset + i >= bytes.length) return { value: 0n, next: bytes.length };
    const b = bytes[offset + i];
    if (i === 8) {
      val = (val << 8n) | BigInt(b);
      return { value: val, next: offset + 9 };
    }
    val = (val << 7n) | BigInt(b & 0x7f);
    if ((b & 0x80) === 0) {
      return { value: val, next: offset + i + 1 };
    }
  }
  return { value: val, next: offset + 9 };
}

function readSignedIntBE(bytes, offset, size) {
  let val = 0n;
  for (let i = 0; i < size; i++) {
    val = (val << 8n) | BigInt(bytes[offset + i]);
  }
  if (size > 0 && (bytes[offset] & 0x80) !== 0) {
    val -= 1n << BigInt(size * 8);
  }
  return Number(val);
}

function decodeText(bytes, encoding) {
  if (encoding === 2) return UTF16LE_DECODER.decode(bytes);
  if (encoding === 3) return UTF16BE_DECODER.decode(bytes);
  return UTF8_DECODER.decode(bytes);
}

function parseColumnNamesFromCreateSql(sql) {
  if (typeof sql !== 'string') return [];
  const cleaned = sql.replace(/--[^\r\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const open = cleaned.indexOf('(');
  const close = cleaned.lastIndexOf(')');
  if (open === -1 || close <= open) return [];
  const body = cleaned.slice(open + 1, close);

  // Split top-level comma-separated definitions (respecting nested parentheses and quotes)
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      current += ch;
      if ((quote === '[' && ch === ']') || (quote !== '[' && ch === quote)) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`' || ch === '[') {
      quote = ch;
      current += ch;
    } else if (ch === '(') {
      depth++;
      current += ch;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());

  const constraintRe = /^(primary\s+key|foreign\s+key|unique|check|constraint)\b/i;
  const cols = [];
  for (const part of parts) {
    if (!part || constraintRe.test(part)) continue;
    const match = part.match(/^(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_$]*))/);
    if (match) {
      cols.push(match[1] || match[2] || match[3] || match[4]);
    }
  }
  return cols;
}

/**
 * Read tables from a SQLite 3 database buffer.
 * @param {Uint8Array} bytes
 * @returns {{ tables: Map<string, { name: string, rootpage: number, columns: string[], sql: string }>, readTable: (name: string) => Array<Record<string, any>> }}
 */
export function openSqliteReadOnly(bytes) {
  if (!isSqlite(bytes)) {
    throw new Error('Not a valid SQLite 3 database file.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawPageSize = view.getUint16(16, false);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  const reservedSpace = bytes[20];
  const usableSize = pageSize - reservedSpace;
  if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0 || usableSize < 64) {
    throw new Error(`Invalid SQLite page size (${pageSize}) or usable size (${usableSize}).`);
  }
  const textEncoding = view.getUint32(56, false) || 1;
  const walMode = bytes[18] === 2 || bytes[19] === 2;
  const totalPages = Math.floor(bytes.length / pageSize);

  function pageSlice(pageNumber) {
    const start = (pageNumber - 1) * pageSize;
    if (pageNumber < 1 || start + pageSize > bytes.length) return null;
    return bytes.subarray(start, start + pageSize);
  }

  function assemblePayload(page, localOffset, totalPayloadSize) {
    if (totalPayloadSize <= 0 || totalPayloadSize > bytes.length || localOffset < 0 || localOffset >= page.length) {
      return new Uint8Array(0);
    }
    const maxLocal = usableSize - 35;
    if (totalPayloadSize <= maxLocal) {
      const end = Math.min(page.length, localOffset + totalPayloadSize);
      return page.subarray(localOffset, end);
    }

    const minLocal = Math.floor(((usableSize - 12) * 32) / 255) - 23;
    const k = minLocal + ((totalPayloadSize - minLocal) % (usableSize - 4));
    const localSize = k <= maxLocal ? k : minLocal;
    if (localSize < 0 || localOffset + localSize + 4 > page.length) {
      return new Uint8Array(0);
    }

    const out = new Uint8Array(totalPayloadSize);
    out.set(page.subarray(localOffset, localOffset + localSize), 0);
    let written = localSize;

    const pageView = new DataView(page.buffer, page.byteOffset, page.byteLength);
    let overflowPage = pageView.getUint32(localOffset + localSize, false);
    let hops = 0;

    while (overflowPage > 0 && written < totalPayloadSize && hops < totalPages + 2) {
      hops++;
      const ov = pageSlice(overflowPage);
      if (!ov) break;
      const ovView = new DataView(ov.buffer, ov.byteOffset, ov.byteLength);
      overflowPage = ovView.getUint32(0, false);
      const copyLen = Math.min(usableSize - 4, totalPayloadSize - written);
      if (4 + copyLen > ov.length) break;
      out.set(ov.subarray(4, 4 + copyLen), written);
      written += copyLen;
    }

    return written === totalPayloadSize ? out : out.subarray(0, written);
  }

  function decodeRecord(payload) {
    if (!payload || payload.length === 0) return [];
    const hdr = readVarint(payload, 0);
    const headerSize = Number(hdr.value);
    if (headerSize < 1 || headerSize > payload.length) return [];
    let pos = hdr.next;
    const serialTypes = [];

    while (pos < headerSize && pos < payload.length) {
      const st = readVarint(payload, pos);
      serialTypes.push(Number(st.value));
      pos = st.next;
    }

    const values = [];
    let bodyPos = headerSize;
    const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

    for (const st of serialTypes) {
      if (st === 0) {
        values.push(null);
      } else if (st === 1) {
        if (bodyPos + 1 > payload.length) break;
        values.push(readSignedIntBE(payload, bodyPos, 1));
        bodyPos += 1;
      } else if (st === 2) {
        if (bodyPos + 2 > payload.length) break;
        values.push(readSignedIntBE(payload, bodyPos, 2));
        bodyPos += 2;
      } else if (st === 3) {
        if (bodyPos + 3 > payload.length) break;
        values.push(readSignedIntBE(payload, bodyPos, 3));
        bodyPos += 3;
      } else if (st === 4) {
        if (bodyPos + 4 > payload.length) break;
        values.push(readSignedIntBE(payload, bodyPos, 4));
        bodyPos += 4;
      } else if (st === 5) {
        if (bodyPos + 6 > payload.length) break;
        values.push(readSignedIntBE(payload, bodyPos, 6));
        bodyPos += 6;
      } else if (st === 6) {
        if (bodyPos + 8 > payload.length) break;
        values.push(readSignedIntBE(payload, bodyPos, 8));
        bodyPos += 8;
      } else if (st === 7) {
        if (bodyPos + 8 > payload.length) break;
        values.push(pv.getFloat64(bodyPos, false));
        bodyPos += 8;
      } else if (st === 8) {
        values.push(0);
      } else if (st === 9) {
        values.push(1);
      } else if (st >= 12 && st % 2 === 0) {
        const len = (st - 12) / 2;
        if (bodyPos + len > payload.length) break;
        values.push(payload.subarray(bodyPos, bodyPos + len));
        bodyPos += len;
      } else if (st >= 13 && st % 2 === 1) {
        const len = (st - 13) / 2;
        if (bodyPos + len > payload.length) break;
        values.push(decodeText(payload.subarray(bodyPos, bodyPos + len), textEncoding));
        bodyPos += len;
      } else {
        values.push(null);
      }
    }

    return values;
  }

  function readTableRowsByRoot(rootPage) {
    const rows = [];
    const visitedPages = new Set();

    function walk(pageNumber) {
      if (visitedPages.has(pageNumber)) return;
      visitedPages.add(pageNumber);

      const page = pageSlice(pageNumber);
      if (!page) return;
      const pv = new DataView(page.buffer, page.byteOffset, page.byteLength);
      const headerOffset = pageNumber === 1 ? 100 : 0;
      const pageType = page[headerOffset];
      const cellCount = pv.getUint16(headerOffset + 3, false);

      if (pageType === 0x05) {
        // Interior table B-tree page
        const rightMostChild = pv.getUint32(headerOffset + 8, false);
        const ptrStart = headerOffset + 12;
        for (let i = 0; i < cellCount; i++) {
          if (ptrStart + i * 2 + 2 > page.length) break;
          const cellOffset = pv.getUint16(ptrStart + i * 2, false);
          if (cellOffset + 4 > page.length) continue;
          const leftChild = pv.getUint32(cellOffset, false);
          walk(leftChild);
        }
        walk(rightMostChild);
      } else if (pageType === 0x0d) {
        // Leaf table B-tree page
        const ptrStart = headerOffset + 8;
        for (let i = 0; i < cellCount; i++) {
          if (ptrStart + i * 2 + 2 > page.length) break;
          const cellOffset = pv.getUint16(ptrStart + i * 2, false);
          if (cellOffset >= page.length) continue;
          const pSize = readVarint(page, cellOffset);
          const rowId = readVarint(page, pSize.next);
          const payload = assemblePayload(page, rowId.next, Number(pSize.value));
          const values = decodeRecord(payload);
          rows.push({ rowId: Number(rowId.value), values });
        }
      }
    }

    walk(rootPage);
    return rows;
  }

  // Parse sqlite_master from page 1
  const tables = new Map();
  const masterRows = readTableRowsByRoot(1);
  for (const { values } of masterRows) {
    const [type, name, , rootpage, sql] = values;
    if (type === 'table' && typeof name === 'string' && typeof rootpage === 'number' && rootpage > 0) {
      tables.set(name.toLowerCase(), {
        name,
        rootpage,
        sql: typeof sql === 'string' ? sql : '',
        columns: parseColumnNamesFromCreateSql(sql),
      });
    }
  }

  function readTable(tableName) {
    const meta = tables.get(tableName.toLowerCase());
    if (!meta) return [];
    const rawRows = readTableRowsByRoot(meta.rootpage);
    return rawRows.map(({ rowId, values }) => {
      const obj = { _rowid: rowId };
      for (let i = 0; i < values.length; i++) {
        const col = meta.columns[i] || `col_${i}`;
        obj[col] = values[i];
      }
      return obj;
    });
  }

  return { tables, walMode, readTable };
}
