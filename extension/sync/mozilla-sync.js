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
export const MOZILLA_FXA_AUTH_ENDPOINT = 'https://accounts.firefox.com/authorization';
export const MOZILLA_FXA_TOKEN_ENDPOINT = 'https://oauth.accounts.firefox.com/v1/token';
const OLDSYNC_HKDF_INFO = 'identity.mozilla.com/picl/v1/oldsync';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

export function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  const CHUNK = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(''));
}

export function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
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

function timeoutSignal(ms = 20000) {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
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
    signal: timeoutSignal(),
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
    signal: timeoutSignal(),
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

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const a of arrays) {
    out.set(a, pos);
    pos += a.length;
  }
  return out;
}

function uint32BE(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, false);
  return b;
}

/**
 * RFC 7518 Section 4.6.2 Concat KDF for JWE ECDH-ES + A256GCM (256-bit CEK).
 */
async function concatKdfSha256(sharedSecret, algId = 'A256GCM', keyBits = 256) {
  const algBytes = encoder.encode(algId);
  const otherInfo = concatBytes(
    uint32BE(algBytes.length),
    algBytes,
    uint32BE(0), // PartyUInfo (empty)
    uint32BE(0), // PartyVInfo (empty)
    uint32BE(keyBits)
  );
  const roundInput = concatBytes(uint32BE(1), sharedSecret, otherInfo);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', roundInput));
  return hash.subarray(0, keyBits / 8);
}

/**
 * Create an FxA OAuth 2.0 PKCE + Scoped Keys authorization request.
 * Returns { authUrl, state, codeVerifier, keyPair, publicJwk }.
 */
export async function createFxaOAuthRequest({
  clientId,
  redirectUri,
  authEndpoint = MOZILLA_FXA_AUTH_ENDPOINT,
  scope = `profile ${MOZILLA_OLDSYNC_SCOPE}`,
}) {
  if (!clientId || !redirectUri) {
    throw new Error('FxA OAuth requires both clientId and redirectUri.');
  }

  const codeVerifier = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challengeDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(codeVerifier)));
  const codeChallenge = bytesToBase64Url(challengeDigest);
  const state = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));

  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const rawPub = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const publicJwk = { kty: rawPub.kty, crv: rawPub.crv, x: rawPub.x, y: rawPub.y };
  const keysJwk = bytesToBase64Url(encoder.encode(JSON.stringify(publicJwk)));

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    state,
    response_type: 'code',
    access_type: 'online',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    keys_jwk: keysJwk,
  });

  return {
    authUrl: `${authEndpoint}?${params.toString()}`,
    state,
    codeVerifier,
    keyPair,
    publicJwk,
  };
}

/**
 * Decrypt an FxA OAuth `keys_jwe` (JWE Compact Serialization: ECDH-ES + A256GCM).
 */
export async function decryptFxaKeysJwe(jweCompact, privateKey) {
  const parts = String(jweCompact || '').split('.');
  if (parts.length !== 5) {
    throw new Error('Invalid keys_jwe compact serialization (expected 5 segments).');
  }
  const [headerB64, , ivB64, ciphertextB64, tagB64] = parts;
  const header = JSON.parse(decoder.decode(base64ToBytes(headerB64)));
  if (header.alg !== 'ECDH-ES' || header.enc !== 'A256GCM' || !header.epk) {
    throw new Error(`Unsupported keys_jwe algorithm: alg=${header.alg}, enc=${header.enc}.`);
  }

  const epk = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: header.epk.x, y: header.epk.y },
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedBits = await crypto.subtle.deriveBits({ name: 'ECDH', public: epk }, privateKey, 256);
  const cek = await concatKdfSha256(new Uint8Array(sharedBits), 'A256GCM', 256);
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);

  const combined = concatBytes(base64ToBytes(ciphertextB64), base64ToBytes(tagB64));
  const plainBuf = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: base64ToBytes(ivB64),
      additionalData: encoder.encode(headerB64),
      tagLength: 128,
    },
    aesKey,
    combined
  );
  return JSON.parse(decoder.decode(new Uint8Array(plainBuf)));
}

/**
 * Encrypt a scoped key bundle into FxA-compatible `keys_jwe` (ECDH-ES + A256GCM) for tests.
 */
export async function encryptFxaKeysJwe(bundleObj, recipientPublicJwk) {
  const ephem = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const ephemPubRaw = await crypto.subtle.exportKey('jwk', ephem.publicKey);
  const epk = { kty: 'EC', crv: 'P-256', x: ephemPubRaw.x, y: ephemPubRaw.y };
  const recipientKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: recipientPublicJwk.x, y: recipientPublicJwk.y },
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedBits = await crypto.subtle.deriveBits({ name: 'ECDH', public: recipientKey }, ephem.privateKey, 256);
  const cek = await concatKdfSha256(new Uint8Array(sharedBits), 'A256GCM', 256);
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);

  const headerB64 = bytesToBase64Url(
    encoder.encode(JSON.stringify({ alg: 'ECDH-ES', enc: 'A256GCM', epk }))
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(headerB64), tagLength: 128 },
      aesKey,
      encoder.encode(JSON.stringify(bundleObj))
    )
  );
  const ciphertext = encrypted.subarray(0, encrypted.length - 16);
  const tag = encrypted.subarray(encrypted.length - 16);
  return `${headerB64}..${bytesToBase64Url(iv)}.${bytesToBase64Url(ciphertext)}.${bytesToBase64Url(tag)}`;
}

/**
 * Exchange an FxA OAuth authorization code + PKCE verifier for access_token and decrypted oldsync kSync/kid.
 */
export async function exchangeFxaCodeForSyncCredentials({
  clientId,
  code,
  codeVerifier,
  redirectUri,
  privateKey,
  tokenEndpoint = MOZILLA_FXA_TOKEN_ENDPOINT,
  fetchImpl = globalThis.fetch,
}) {
  const res = await fetchImpl(tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      code,
      code_verifier: codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }),
    signal: timeoutSignal(),
  });
  if (!res.ok) {
    throw new Error(`Mozilla OAuth token exchange returned HTTP ${res.status}.`);
  }
  const tokenJson = await res.json();
  if (!tokenJson.access_token || !tokenJson.keys_jwe) {
    throw new Error('Mozilla OAuth response did not include access_token and keys_jwe.');
  }

  const scopedKeys = await decryptFxaKeysJwe(tokenJson.keys_jwe, privateKey);
  const oldsync = scopedKeys?.[MOZILLA_OLDSYNC_SCOPE];
  if (!oldsync?.k || !oldsync?.kid) {
    throw new Error('Decrypted keys_jwe did not contain oldsync scoped key.');
  }

  return {
    accessToken: tokenJson.access_token,
    keyId: oldsync.kid,
    kSync: oldsync.k,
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
  const decryptWarnings = [];
  for (const bso of Array.isArray(tabBsos) ? tabBsos : []) {
    if (!bso?.payload) continue;
    try {
      const decrypted = await decryptSyncPayload(bso.payload, tabKeys);
      clients.push(decrypted);
    } catch (err) {
      decryptWarnings.push(`Skipped unreadable device record (${bso.id || 'unknown'}): ${err.message}`);
    }
  }

  const normalized = normalizeMozillaSyncedTabs(clients);
  if (decryptWarnings.length > 0) {
    normalized.warnings.push(...decryptWarnings);
  }
  return normalized;
}
