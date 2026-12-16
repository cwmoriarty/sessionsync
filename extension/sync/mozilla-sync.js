/**
 * Mozilla Firefox Sync 1.5 client (WebCrypto, zero external dependencies).
 * Implements:
 *   - HKDF-SHA256 Sync 1.5 root key derivation from kSync
 *   - Hawk HMAC-SHA256 request signing for Mozilla Sync Storage 1.5
 *   - BSO AES-256-CBC + HMAC-SHA256 verification & decryption (crypto/keys + storage/tabs)
 *   - Normalization of synced Firefox client tabs into SessionSync format
 *
 * Works in Chrome/Firefox MV3 extensions and Node.js 18+.
 */

import { computeSessionStats } from '../parsers/index.js';

export const MOZILLA_TOKEN_SERVER = 'https://token.services.mozilla.com/1.0/sync/1.5';
export const MOZILLA_OLDSYNC_SCOPE = 'https://identity.mozilla.com/apps/oldsync';
const OLDSYNC_HKDF_INFO = 'identity.mozilla.com/picl/v1/oldsync';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

export function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(normalized + pad, 'base64'));
  }
  const bin = atob(normalized + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function hexToBytes(hex) {
  const clean = hex.trim().replace(/^0x/i, '');
  if (clean.length % 2 !== 0) throw new Error('Invalid hex string length.');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/**
 * Parse a kSync value supplied as 64-char hex or base64/base64url into a 32-byte Uint8Array.
 */
export function parseSyncKeyInput(input) {
  if (input instanceof Uint8Array) return input;
  const trimmed = String(input || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return hexToBytes(trimmed);
  }
  const bytes = base64ToBytes(trimmed);
  if (bytes.length !== 32 && bytes.length !== 64) {
    throw new Error(`Expected 32-byte kSync (or 64-byte key bundle), got ${bytes.length} bytes.`);
  }
  return bytes;
}

/**
 * Derive Sync 1.5 root AES-256-CBC + HMAC-SHA256 keys (32 bytes each) from 32-byte kSync.
 */
export async function deriveSyncRootKeys(kSyncInput) {
  const kSyncBytes = parseSyncKeyInput(kSyncInput);
  if (kSyncBytes.length === 64) {
    return { encKey: kSyncBytes.subarray(0, 32), hmacKey: kSyncBytes.subarray(32, 64) };
  }

  const baseKey = await crypto.subtle.importKey('raw', kSyncBytes, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: encoder.encode(OLDSYNC_HKDF_INFO),
    },
    baseKey,
    64 * 8
  );
  const derived = new Uint8Array(bits);
  return {
    encKey: derived.subarray(0, 32),
    hmacKey: derived.subarray(32, 64),
  };
}

/**
 * Compute Mozilla Sync 1.5 Hawk Authorization header for a request URL.
 */
export async function buildHawkHeader({
  method = 'GET',
  url,
  id,
  key,
  ts = Math.floor(Date.now() / 1000),
  nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(6))),
}) {
  const parsed = new URL(url);
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const resource = `${parsed.pathname}${parsed.search}`;
  const normalized = [
    'hawk.1.header',
    String(ts),
    nonce,
    method.toUpperCase(),
    resource,
    parsed.hostname.toLowerCase(),
    port,
    '', // hash (empty for GET)
    '', // ext
    '', // trailing newline
  ].join('\n');

  const hmacKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, encoder.encode(normalized)));
  const mac = bytesToBase64(sig);
  return `Hawk id="${id}", ts="${ts}", nonce="${nonce}", mac="${mac}"`;
}

/**
 * Verify HMAC-SHA256 (over base64 ciphertext string) and decrypt an AES-256-CBC Sync 1.5 payload.
 */
export async function decryptSyncPayload(payloadOrString, keys) {
  const envelope = typeof payloadOrString === 'string' ? JSON.parse(payloadOrString) : payloadOrString;
  const { ciphertext, IV, hmac } = envelope || {};
  if (!ciphertext || !IV || !hmac) {
    throw new Error('Sync record payload is missing ciphertext, IV, or hmac.');
  }

  const hmacKey = await crypto.subtle.importKey(
    'raw',
    keys.hmacKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  // Per Mozilla Sync 1.5 spec, HMAC is computed over the ASCII/UTF-8 base64 ciphertext string
  const expectedMac = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, encoder.encode(ciphertext)));
  const actualMac = hexToBytes(hmac);
  if (!timingSafeEqual(expectedMac, actualMac)) {
    throw new Error('Sync record HMAC verification failed (wrong key or tampered data).');
  }

  const aesKey = await crypto.subtle.importKey(
    'raw',
    keys.encKey,
    { name: 'AES-CBC' },
    false,
    ['decrypt']
  );
  const plaintextBuf = await crypto.subtle.decrypt(
    { name: 'AES-CBC', iv: base64ToBytes(IV) },
    aesKey,
    base64ToBytes(ciphertext)
  );
  return JSON.parse(decoder.decode(new Uint8Array(plaintextBuf)));
}

/**
 * Encrypt a Sync 1.5 record (used for round-trip tests).
 */
export async function encryptSyncPayload(obj, keys, ivBytes = crypto.getRandomValues(new Uint8Array(16))) {
  const aesKey = await crypto.subtle.importKey(
    'raw',
    keys.encKey,
    { name: 'AES-CBC' },
    false,
    ['encrypt']
  );
  const ciphertextBytes = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv: ivBytes }, aesKey, encoder.encode(JSON.stringify(obj)))
  );
  const ciphertext = bytesToBase64(ciphertextBytes);
  const IV = bytesToBase64(ivBytes);

  const hmacKey = await crypto.subtle.importKey(
    'raw',
    keys.hmacKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, encoder.encode(ciphertext)));

  return JSON.stringify({ ciphertext, IV, hmac: bytesToHex(mac) });
}

/**
 * Exchange an FxA OAuth access token + X-KeyID at Mozilla's Token Server for a Sync 1.5 Hawk credential.
 */
export async function fetchSyncToken({
  accessToken,
  keyId,
  tokenServerUrl = MOZILLA_TOKEN_SERVER,
  fetchImpl = globalThis.fetch,
}) {
  const res = await fetchImpl(tokenServerUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-KeyID': keyId,
    },
  });
  if (!res.ok) {
    throw new Error(`Mozilla Token Server returned HTTP ${res.status}.`);
  }
  return await res.json();
}

async function hawkGetJson({ url, id, key, fetchImpl = globalThis.fetch }) {
  const auth = await buildHawkHeader({ method: 'GET', url, id, key });
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { Authorization: auth, Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Mozilla Sync Storage returned HTTP ${res.status} for ${new URL(url).pathname}.`);
  }
  return await res.json();
}

/**
 * Normalize decrypted Mozilla Sync `tabs` collection records into SessionSync's format.
 */
export function normalizeMozillaSyncedTabs(clientRecords, sourceName = 'Mozilla Cloud Sync') {
  const windows = [];
  let latestTimestamp = null;

  for (const [idx, client] of (clientRecords || []).entries()) {
    const rawTabs = Array.isArray(client?.tabs) ? client.tabs : [];
    const tabs = [];
    for (const [tIdx, t] of rawTabs.entries()) {
      const history = Array.isArray(t?.urlHistory) ? t.urlHistory : [];
      const url = history[0] || t?.url;
      if (!url) continue;
      const lastAccessed =
        typeof t?.lastUsed === 'number' && t.lastUsed > 0
          ? t.lastUsed > 1e12
            ? t.lastUsed
            : t.lastUsed * 1000
          : null;
      if (lastAccessed && (!latestTimestamp || lastAccessed > latestTimestamp)) {
        latestTimestamp = lastAccessed;
      }
      tabs.push({
        id: `fxa-${client.id || idx}-${tIdx}`,
        title: t?.title || url,
        url,
        pinned: Boolean(t?.pinned),
        hidden: false,
        lastAccessed,
        historyCount: history.length || 1,
      });
    }

    tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));

    if (tabs.length > 0) {
      windows.push({
        id: `fxa-client-${client.id || idx + 1}`,
        title: client?.clientName || `Firefox Device ${idx + 1}`,
        tabs,
      });
    }
  }

  const session = {
    format: 'mozilla-sync',
    browserHint: 'Mozilla Cloud Sync',
    sourceName,
    timestamp: latestTimestamp || Date.now(),
    windows,
    closedWindows: [],
    closedTabs: [],
    warnings: [],
  };

  return {
    ...session,
    stats: computeSessionStats(session),
  };
}

/**
 * Fetch and locally decrypt synced Firefox tabs from Mozilla Sync Storage 1.5.
 * Accepts either:
 *   - { accessToken, keyId, kSync, tokenServerUrl? } (exchanges via Token Server), OR
 *   - { apiEndpoint, hawkId, hawkKey, kSync } (direct Storage 1.5 Hawk credentials)
 */
export async function fetchMozillaSyncedTabs(config) {
  const fetchImpl = config.fetchImpl || globalThis.fetch;
  if (!config?.kSync) {
    throw new Error('Missing kSync key needed to decrypt Mozilla Sync records locally.');
  }

  let apiEndpoint = config.apiEndpoint;
  let hawkId = config.hawkId;
  let hawkKey = config.hawkKey;

  if (!apiEndpoint || !hawkId || !hawkKey) {
    if (!config.accessToken || !config.keyId) {
      throw new Error('Provide either (accessToken + keyId) or (apiEndpoint + hawkId + hawkKey).');
    }
    const token = await fetchSyncToken({
      accessToken: config.accessToken,
      keyId: config.keyId,
      tokenServerUrl: config.tokenServerUrl || MOZILLA_TOKEN_SERVER,
      fetchImpl,
    });
    apiEndpoint = token.api_endpoint;
    hawkId = token.id;
    hawkKey = token.key;
  }

  const base = apiEndpoint.replace(/\/+$/, '');
  const rootKeys = await deriveSyncRootKeys(config.kSync);

  // 1. Fetch & decrypt crypto/keys
  const cryptoKeysBso = await hawkGetJson({
    url: `${base}/storage/crypto/keys`,
    id: hawkId,
    key: hawkKey,
    fetchImpl,
  });
  const keyBundle = await decryptSyncPayload(cryptoKeysBso.payload, rootKeys);
  const tabKeyPair = keyBundle?.collections?.tabs || keyBundle?.default;
  if (!Array.isArray(tabKeyPair) || tabKeyPair.length < 2) {
    throw new Error('Decrypted crypto/keys bundle did not contain collection keys.');
  }

  const tabKeys = {
    encKey: base64ToBytes(tabKeyPair[0]),
    hmacKey: base64ToBytes(tabKeyPair[1]),
  };

  // 2. Fetch & decrypt storage/tabs?full=1
  const tabBsos = await hawkGetJson({
    url: `${base}/storage/tabs?full=1`,
    id: hawkId,
    key: hawkKey,
    fetchImpl,
  });

  const clients = [];
  for (const bso of Array.isArray(tabBsos) ? tabBsos : []) {
    if (!bso?.payload) continue;
    const decrypted = await decryptSyncPayload(bso.payload, tabKeys);
    clients.push(decrypted);
  }

  return normalizeMozillaSyncedTabs(clients);
}
