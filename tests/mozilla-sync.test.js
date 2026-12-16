import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHawkHeader,
  bytesToBase64,
  bytesToHex,
  decryptSyncPayload,
  deriveSyncRootKeys,
  encryptSyncPayload,
  fetchMozillaSyncedTabs,
} from '../extension/sync/mozilla-sync.js';

test('Mozilla Sync HKDF, AES-256-CBC + HMAC-SHA256 round-trip and tamper detection', async () => {
  const kSync = new Uint8Array(32).fill(0x42);
  const rootKeys = await deriveSyncRootKeys(bytesToHex(kSync));
  assert.equal(rootKeys.encKey.length, 32);
  assert.equal(rootKeys.hmacKey.length, 32);

  const payload = await encryptSyncPayload({ hello: 'sessionsync' }, rootKeys);
  const decrypted = await decryptSyncPayload(payload, rootKeys);
  assert.deepEqual(decrypted, { hello: 'sessionsync' });

  // Tamper with HMAC
  const tampered = JSON.parse(payload);
  tampered.hmac = '00'.repeat(32);
  await assert.rejects(() => decryptSyncPayload(tampered, rootKeys), /HMAC verification failed/);
});

test('buildHawkHeader produces valid Hawk Authorization header', async () => {
  const header = await buildHawkHeader({
    method: 'GET',
    url: 'https://sync-123.sync.services.mozilla.com/1.5/999/storage/tabs?full=1',
    id: 'hawk-id-1',
    key: 'secret-hawk-key',
    ts: 1734200000,
    nonce: 'abcdef',
  });
  assert.match(header, /^Hawk id="hawk-id-1", ts="1734200000", nonce="abcdef", mac="[A-Za-z0-9+/=]+"$/);
});

test('fetchMozillaSyncedTabs fetches Token Server, decrypts crypto/keys and storage/tabs end-to-end', async () => {
  const kSync = new Uint8Array(32).fill(0xab);
  const rootKeys = await deriveSyncRootKeys(kSync);
  const tabEnc = new Uint8Array(32).fill(0x11);
  const tabHmac = new Uint8Array(32).fill(0x22);
  const tabKeys = { encKey: tabEnc, hmacKey: tabHmac };

  const encryptedCryptoKeys = await encryptSyncPayload(
    {
      default: [bytesToBase64(tabEnc), bytesToBase64(tabHmac)],
      collections: {},
    },
    rootKeys
  );

  const encryptedClient1 = await encryptSyncPayload(
    {
      id: 'desktop-mac',
      clientName: 'Firefox on MacBook',
      tabs: [
        {
          title: 'SessionSync Docs',
          urlHistory: ['https://sessionsync.app/', 'https://example.com/prev'],
          lastUsed: 1734200500,
        },
        {
          title: 'Mozilla Sync Spec',
          urlHistory: ['https://mozilla-services.readthedocs.io/'],
          lastUsed: 1734200100,
        },
      ],
    },
    tabKeys
  );

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, auth: init?.headers?.Authorization });
    if (url.includes('/1.0/sync/1.5')) {
      return {
        ok: true,
        json: async () => ({
          id: 'hawk-user-1',
          key: 'hawk-secret-key',
          api_endpoint: 'https://sync-1.services.mozilla.com/1.5/42',
        }),
      };
    }
    if (url.endsWith('/storage/crypto/keys')) {
      return { ok: true, json: async () => ({ id: 'keys', payload: encryptedCryptoKeys }) };
    }
    if (url.endsWith('/storage/tabs?full=1')) {
      return { ok: true, json: async () => [{ id: 'desktop-mac', payload: encryptedClient1 }] };
    }
    return { ok: false, status: 404 };
  };

  const session = await fetchMozillaSyncedTabs({
    accessToken: 'fxa-bearer-token',
    keyId: '1734200000-keyhash',
    kSync: bytesToHex(kSync),
    fetchImpl: mockFetch,
  });

  assert.equal(calls.length, 3);
  assert.equal(calls[0].auth, 'Bearer fxa-bearer-token');
  assert.match(calls[1].auth, /^Hawk id="hawk-user-1"/);
  assert.match(calls[2].auth, /^Hawk id="hawk-user-1"/);

  assert.equal(session.format, 'mozilla-sync');
  assert.equal(session.windows.length, 1);
  assert.equal(session.windows[0].title, 'Firefox on MacBook');
  assert.equal(session.windows[0].tabs.length, 2);
  assert.equal(session.windows[0].tabs[0].url, 'https://sessionsync.app/');
  assert.equal(session.windows[0].tabs[0].historyCount, 2);
});
