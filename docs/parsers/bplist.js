/**
 * Pure-JS Apple Binary Property List (bplist00) and XML Property List parser.
 * Zero dependencies. Works in browsers and Node.js.
 */

const BPLIST_MAGIC = [0x62, 0x70, 0x6c, 0x69, 0x73, 0x74, 0x30, 0x30]; // "bplist00"
const APPLE_EPOCH_OFFSET_MS = 978307200000; // 2001-01-01T00:00:00Z
const ASCII_DECODER = new TextDecoder('ascii', { fatal: false });
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const UTF16BE_DECODER = new TextDecoder('utf-16be', { fatal: false });

export function isBinaryPlist(bytes) {
  if (!bytes || bytes.length < 40) return false;
  for (let i = 0; i < BPLIST_MAGIC.length; i++) {
    if (bytes[i] !== BPLIST_MAGIC[i]) return false;
  }
  return true;
}

export function isXmlPlist(bytes) {
  if (!bytes || bytes.length < 20) return false;
  const head = UTF8_DECODER.decode(bytes.subarray(0, 256)).trimStart();
  return (head.startsWith('<?xml') && head.includes('<plist')) || head.startsWith('<plist');
}

function readUIntBE(bytes, offset, size) {
  let val = 0;
  for (let i = 0; i < size; i++) {
    val = val * 256 + bytes[offset + i];
  }
  return val;
}

function readBigIntBE(bytes, offset, size, signed = false) {
  let val = 0n;
  for (let i = 0; i < size; i++) {
    val = (val << 8n) | BigInt(bytes[offset + i]);
  }
  if (signed && size > 0 && (bytes[offset] & 0x80) !== 0) {
    val -= 1n << BigInt(size * 8);
  }
  return val;
}

export function parseBinaryPlist(bytes) {
  if (!isBinaryPlist(bytes)) {
    throw new Error('Not a valid bplist00 file.');
  }

  const trailerOffset = bytes.length - 32;
  const offsetIntSize = bytes[trailerOffset + 6];
  const objectRefSize = bytes[trailerOffset + 7];
  const numObjects = Number(readBigIntBE(bytes, trailerOffset + 8, 8));
  const topObject = Number(readBigIntBE(bytes, trailerOffset + 16, 8));
  const offsetTableOffset = Number(readBigIntBE(bytes, trailerOffset + 24, 8));

  const MAX_OBJECT_VISITS = 250000;

  if (
    ![1, 2, 4, 8].includes(offsetIntSize) ||
    ![1, 2, 4, 8].includes(objectRefSize) ||
    numObjects < 1 ||
    numObjects > MAX_OBJECT_VISITS ||
    offsetTableOffset < 8 ||
    offsetTableOffset + numObjects * offsetIntSize > trailerOffset
  ) {
    throw new Error('Corrupt bplist00 trailer.');
  }

  const offsets = new Array(numObjects);
  for (let i = 0; i < numObjects; i++) {
    offsets[i] = readUIntBE(bytes, offsetTableOffset + i * offsetIntSize, offsetIntSize);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const visited = new Set();
  let totalObjectVisits = 0;

  function readLengthAndStart(pos, lowNibble) {
    if (lowNibble !== 0x0f) {
      return { length: lowNibble, dataStart: pos + 1 };
    }
    if (pos + 2 > offsetTableOffset) {
      throw new Error('Truncated bplist00 extended length.');
    }
    const intMarker = bytes[pos + 1];
    if ((intMarker & 0xf0) !== 0x10) {
      throw new Error('Invalid bplist00 extended length marker.');
    }
    const byteCount = 1 << (intMarker & 0x0f);
    if (pos + 2 + byteCount > offsetTableOffset) {
      throw new Error('Truncated bplist00 extended length integer.');
    }
    const length = Number(readBigIntBE(bytes, pos + 2, byteCount));
    return { length, dataStart: pos + 2 + byteCount };
  }

  function parseObject(objIndex) {
    if (++totalObjectVisits > MAX_OBJECT_VISITS) {
      throw new Error('bplist00 exceeded maximum object traversal limit.');
    }
    if (objIndex < 0 || objIndex >= numObjects) {
      throw new Error(`bplist00 object index out of range: ${objIndex}`);
    }
    if (visited.has(objIndex)) return null;
    visited.add(objIndex);

    try {
      const pos = offsets[objIndex];
      if (pos < 8 || pos >= offsetTableOffset) {
        throw new Error(`bplist00 object offset out of bounds: ${pos}`);
      }
      const marker = bytes[pos];
      const type = marker & 0xf0;
      const info = marker & 0x0f;

      if (type === 0x00) {
        if (info === 0x08) return false;
        if (info === 0x09) return true;
        return null;
      }

      if (type === 0x10) {
        if (info > 4) throw new Error('Invalid bplist00 integer size.');
        const byteCount = 1 << info;
        if (pos + 1 + byteCount > offsetTableOffset) throw new Error('Truncated bplist00 integer.');
        // Apple bplist: 8-byte integers are signed, smaller are unsigned
        const big = readBigIntBE(bytes, pos + 1, byteCount, byteCount === 8);
        return Number(big);
      }

      if (type === 0x20) {
        if (info > 3) throw new Error('Invalid bplist00 float size.');
        const byteCount = 1 << info;
        if (pos + 1 + byteCount > offsetTableOffset) throw new Error('Truncated bplist00 float.');
        if (byteCount === 4) return view.getFloat32(pos + 1, false);
        if (byteCount === 8) return view.getFloat64(pos + 1, false);
        return 0;
      }

      if (type === 0x30) {
        if (pos + 9 > offsetTableOffset) throw new Error('Truncated bplist00 date.');
        const secs = view.getFloat64(pos + 1, false);
        return new Date(APPLE_EPOCH_OFFSET_MS + secs * 1000);
      }

      if (type === 0x40) {
        const { length, dataStart } = readLengthAndStart(pos, info);
        if (dataStart + length > offsetTableOffset) throw new Error('Truncated bplist00 data.');
        return bytes.subarray(dataStart, dataStart + length);
      }

      if (type === 0x50) {
        const { length, dataStart } = readLengthAndStart(pos, info);
        if (dataStart + length > offsetTableOffset) throw new Error('Truncated bplist00 ASCII string.');
        return ASCII_DECODER.decode(bytes.subarray(dataStart, dataStart + length));
      }

      if (type === 0x60) {
        const { length, dataStart } = readLengthAndStart(pos, info);
        if (dataStart + length * 2 > offsetTableOffset) throw new Error('Truncated bplist00 UTF-16 string.');
        return UTF16BE_DECODER.decode(bytes.subarray(dataStart, dataStart + length * 2));
      }

      if (type === 0x70) {
        const { length, dataStart } = readLengthAndStart(pos, info);
        if (dataStart + length > offsetTableOffset) throw new Error('Truncated bplist00 UTF-8 string.');
        return UTF8_DECODER.decode(bytes.subarray(dataStart, dataStart + length));
      }

      if (type === 0x80) {
        if (pos + 1 + info + 1 > offsetTableOffset) throw new Error('Truncated bplist00 UID.');
        return readUIntBE(bytes, pos + 1, info + 1);
      }

      if (type === 0xa0 || type === 0xc0) {
        const { length, dataStart } = readLengthAndStart(pos, info);
        if (dataStart + length * objectRefSize > offsetTableOffset) throw new Error('Truncated bplist00 array.');
        const arr = [];
        for (let i = 0; i < length; i++) {
          const ref = readUIntBE(bytes, dataStart + i * objectRefSize, objectRefSize);
          arr.push(parseObject(ref));
        }
        return arr;
      }

      if (type === 0xd0) {
        const { length, dataStart } = readLengthAndStart(pos, info);
        if (dataStart + length * 2 * objectRefSize > offsetTableOffset) throw new Error('Truncated bplist00 dict.');
        const obj = {};
        const valStart = dataStart + length * objectRefSize;
        for (let i = 0; i < length; i++) {
          const keyRef = readUIntBE(bytes, dataStart + i * objectRefSize, objectRefSize);
          const valRef = readUIntBE(bytes, valStart + i * objectRefSize, objectRefSize);
          const key = parseObject(keyRef);
          const val = parseObject(valRef);
          if (key !== null && key !== undefined) {
            obj[String(key)] = val;
          }
        }
        return obj;
      }

      return null;
    } finally {
      visited.delete(objIndex);
    }
  }

  return parseObject(topObject);
}

function decodeXmlEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

export function parseXmlPlist(bytes) {
  const xml = UTF8_DECODER.decode(bytes).replace(/<!--[\s\S]*?-->/g, '');
  const plistStart = xml.indexOf('<plist');
  if (plistStart === -1) throw new Error('Not a valid XML plist.');
  const rootStart = xml.indexOf('>', plistStart) + 1;

  // Tokenize XML tags and text nodes
  const tokenRe = /<(\/?)([a-zA-Z0-9:_-]+)([^>]*)(\/?)>|([^<]+)/g;
  tokenRe.lastIndex = rootStart;

  const tokens = [];
  let m;
  while ((m = tokenRe.exec(xml)) !== null) {
    if (m[2]) {
      const closing = m[1] === '/';
      const tag = m[2].toLowerCase();
      const selfClosing = m[4] === '/' || m[3].trim().endsWith('/');
      if (tag === 'plist' && closing) break;
      tokens.push({ kind: 'tag', tag, closing, selfClosing });
    } else if (m[5]) {
      tokens.push({ kind: 'text', value: m[5] });
    }
  }

  let cursor = 0;

  function skipWhitespace() {
    while (cursor < tokens.length && tokens[cursor].kind === 'text' && !tokens[cursor].value.trim()) {
      cursor++;
    }
  }

  function readTextUntilClose(tagName) {
    let text = '';
    while (cursor < tokens.length) {
      const tok = tokens[cursor++];
      if (tok.kind === 'tag' && tok.closing && tok.tag === tagName) break;
      if (tok.kind === 'text') text += tok.value;
    }
    return decodeXmlEntities(text);
  }

  function parseValue() {
    skipWhitespace();
    if (cursor >= tokens.length) return null;
    const tok = tokens[cursor++];
    if (tok.kind !== 'tag' || tok.closing) return null;

    switch (tok.tag) {
      case 'true':
        return true;
      case 'false':
        return false;
      case 'string':
        return tok.selfClosing ? '' : readTextUntilClose('string');
      case 'integer':
        return tok.selfClosing ? 0 : Number(readTextUntilClose('integer').trim());
      case 'real':
        return tok.selfClosing ? 0 : Number(readTextUntilClose('real').trim());
      case 'date': {
        const s = tok.selfClosing ? '' : readTextUntilClose('date').trim();
        return s ? new Date(s) : null;
      }
      case 'data':
        return tok.selfClosing ? '' : readTextUntilClose('data').trim();
      case 'array': {
        if (tok.selfClosing) return [];
        const arr = [];
        while (cursor < tokens.length) {
          skipWhitespace();
          if (cursor >= tokens.length) break;
          if (tokens[cursor].kind === 'tag' && tokens[cursor].closing && tokens[cursor].tag === 'array') {
            cursor++;
            break;
          }
          arr.push(parseValue());
        }
        return arr;
      }
      case 'dict': {
        if (tok.selfClosing) return {};
        const obj = {};
        while (cursor < tokens.length) {
          skipWhitespace();
          if (cursor >= tokens.length) break;
          const next = tokens[cursor];
          if (next.kind === 'tag' && next.closing && next.tag === 'dict') {
            cursor++;
            break;
          }
          if (next.kind === 'tag' && !next.closing && next.tag === 'key') {
            cursor++;
            const key = next.selfClosing ? '' : readTextUntilClose('key');
            obj[key] = parseValue();
          } else {
            cursor++;
          }
        }
        return obj;
      }
      default:
        return tok.selfClosing ? null : readTextUntilClose(tok.tag);
    }
  }

  return parseValue();
}

export function parsePlist(bytes) {
  if (isBinaryPlist(bytes)) return parseBinaryPlist(bytes);
  if (isXmlPlist(bytes)) return parseXmlPlist(bytes);
  throw new Error('Unrecognized plist format.');
}

/**
 * Minimal bplist00 encoder for unit tests (supports null, boolean, number, Date, string, Array, plain Object).
 */
export function buildBinaryPlist(root) {
  const objects = [];

  function writeIntBytes(val) {
    if (val >= 0 && val <= 0xff) return [0x10, val];
    if (val >= 0 && val <= 0xffff) return [0x11, (val >> 8) & 0xff, val & 0xff];
    const b = new Uint8Array(5);
    b[0] = 0x12;
    new DataView(b.buffer).setUint32(1, val, false);
    return Array.from(b);
  }

  function writeHeader(typeNibble, len) {
    if (len < 15) return [typeNibble | len];
    return [typeNibble | 0x0f, ...writeIntBytes(len)];
  }

  function addObject(val) {
    const idx = objects.length;
    objects.push(null);

    if (val === null || val === undefined) {
      objects[idx] = new Uint8Array([0x00]);
    } else if (typeof val === 'boolean') {
      objects[idx] = new Uint8Array([val ? 0x09 : 0x08]);
    } else if (typeof val === 'number') {
      if (Number.isInteger(val) && val >= 0 && val <= 0xffffffff) {
        objects[idx] = new Uint8Array(writeIntBytes(val));
      } else {
        const b = new Uint8Array(9);
        b[0] = 0x23;
        new DataView(b.buffer).setFloat64(1, val, false);
        objects[idx] = b;
      }
    } else if (val instanceof Date) {
      const b = new Uint8Array(9);
      b[0] = 0x33;
      new DataView(b.buffer).setFloat64(1, (val.getTime() - APPLE_EPOCH_OFFSET_MS) / 1000, false);
      objects[idx] = b;
    } else if (typeof val === 'string') {
      const isAscii = /^[\x00-\x7f]*$/.test(val);
      if (isAscii) {
        const encoded = new TextEncoder().encode(val);
        const hdr = writeHeader(0x50, encoded.length);
        const out = new Uint8Array(hdr.length + encoded.length);
        out.set(hdr, 0);
        out.set(encoded, hdr.length);
        objects[idx] = out;
      } else {
        const hdr = writeHeader(0x60, val.length);
        const out = new Uint8Array(hdr.length + val.length * 2);
        out.set(hdr, 0);
        const dv = new DataView(out.buffer);
        for (let i = 0; i < val.length; i++) {
          dv.setUint16(hdr.length + i * 2, val.charCodeAt(i), false);
        }
        objects[idx] = out;
      }
    } else if (Array.isArray(val)) {
      const refs = val.map((item) => addObject(item));
      objects[idx] = { kind: 'array', refs };
    } else if (typeof val === 'object') {
      const entries = Object.entries(val);
      const keyRefs = entries.map(([k]) => addObject(k));
      const valRefs = entries.map(([, v]) => addObject(v));
      objects[idx] = { kind: 'dict', keyRefs, valRefs };
    }
    return idx;
  }

  addObject(root);

  const refSize = objects.length < 256 ? 1 : 2;
  const encodeRef = (r) => (refSize === 1 ? [r & 0xff] : [(r >> 8) & 0xff, r & 0xff]);

  const encodedObjects = objects.map((o) => {
    if (o instanceof Uint8Array) return o;
    if (o.kind === 'array') {
      const hdr = writeHeader(0xa0, o.refs.length);
      return new Uint8Array([...hdr, ...o.refs.flatMap(encodeRef)]);
    }
    const hdr = writeHeader(0xd0, o.keyRefs.length);
    return new Uint8Array([...hdr, ...o.keyRefs.flatMap(encodeRef), ...o.valRefs.flatMap(encodeRef)]);
  });

  const offsets = [];
  let cursor = 8;
  for (const buf of encodedObjects) {
    offsets.push(cursor);
    cursor += buf.length;
  }

  const offsetTableOffset = cursor;
  const offsetIntSize = offsetTableOffset < 256 ? 1 : offsetTableOffset < 65536 ? 2 : 4;
  const totalSize = offsetTableOffset + offsets.length * offsetIntSize + 32;
  const out = new Uint8Array(totalSize);
  out.set(BPLIST_MAGIC, 0);

  let pos = 8;
  for (const buf of encodedObjects) {
    out.set(buf, pos);
    pos += buf.length;
  }

  const view = new DataView(out.buffer);
  for (const off of offsets) {
    if (offsetIntSize === 1) out[pos++] = off;
    else if (offsetIntSize === 2) {
      view.setUint16(pos, off, false);
      pos += 2;
    } else {
      view.setUint32(pos, off, false);
      pos += 4;
    }
  }

  // 32-byte trailer
  out[pos + 6] = offsetIntSize;
  out[pos + 7] = refSize;
  view.setBigUint64(pos + 8, BigInt(objects.length), false);
  view.setBigUint64(pos + 16, 0n, false);
  view.setBigUint64(pos + 24, BigInt(offsetTableOffset), false);

  return out;
}
