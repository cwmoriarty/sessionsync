/**
 * SessionSync MV3 Service Worker.
 * Stateless by design: handles action click, native messaging bridge, and live session APIs.
 */

const HOST_NAME = 'com.sessionsync.host';

chrome.action.onClicked.addListener(async () => {
  try {
    const viewerUrl = chrome.runtime.getURL('viewer.html');
    const existing = await chrome.tabs.query({ url: viewerUrl });
    if (existing.length > 0 && existing[0].id !== undefined) {
      await chrome.tabs.update(existing[0].id, { active: true });
      if (existing[0].windowId !== undefined) {
        await chrome.windows.update(existing[0].windowId, { focused: true });
      }
      return;
    }
    await chrome.tabs.create({ url: viewerUrl });
  } catch (err) {
    console.error('Failed to open SessionSync viewer:', err);
  }
});

/**
 * Send one request to the Native Messaging host using a scoped port,
 * reassembling chunked responses when a parsed session exceeds 1 MB.
 */
function callNativeHost(payload) {
  return new Promise((resolve) => {
    let settled = false;
    let port;
    const chunks = [];
    let expectedChunks = 0;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      try {
        port?.disconnect();
      } catch {
        // ignore disconnect errors
      }
      resolve(result);
    };

    try {
      port = chrome.runtime.connectNative(HOST_NAME);
    } catch (err) {
      finish({ ok: false, hostUnavailable: true, error: err?.message || String(err) });
      return;
    }

    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') {
        finish({ ok: false, error: 'Malformed response from native helper.' });
        return;
      }

      if (msg.chunked) {
        expectedChunks = msg.totalChunks;
        chunks[msg.chunkIndex] = msg.data;
        const received = chunks.filter((c) => typeof c === 'string').length;
        if (received === expectedChunks) {
          try {
            const session = JSON.parse(chunks.join(''));
            finish({ ok: true, session });
          } catch (err) {
            finish({ ok: false, error: `Failed to assemble chunked session: ${err.message}` });
          }
        }
        return;
      }

      finish(msg);
    });

    port.onDisconnect.addListener(() => {
      const lastError = chrome.runtime.lastError?.message || 'Native helper disconnected.';
      finish({ ok: false, hostUnavailable: true, error: lastError });
    });

    try {
      port.postMessage({ id: crypto.randomUUID(), ...payload });
    } catch (err) {
      finish({ ok: false, hostUnavailable: true, error: err?.message || String(err) });
    }
  });
}

function isRestorableUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  return /^(https?|ftp|file):/i.test(url);
}

async function getLiveSessions() {
  const result = {
    recentlyClosed: {
      sourceName: 'Recently Closed (This Browser)',
      format: 'live-sessions',
      browserHint: 'Live Browser',
      timestamp: Date.now(),
      windows: [],
      closedWindows: [],
      closedTabs: [],
      warnings: [],
    },
    syncedDevices: [],
  };

  if (chrome.sessions?.getRecentlyClosed) {
    try {
      const items = await chrome.sessions.getRecentlyClosed({ maxResults: 25 });
      for (const item of items) {
        const closedAt = item.lastModified ? item.lastModified * 1000 : null;
        if (item.tab && item.tab.url) {
          result.recentlyClosed.closedTabs.push({
            id: `live-tab-${item.tab.sessionId || crypto.randomUUID()}`,
            title: item.tab.title || item.tab.url,
            url: item.tab.url,
            pinned: Boolean(item.tab.pinned),
            lastAccessed: closedAt,
            closedAt,
          });
        } else if (item.window && Array.isArray(item.window.tabs)) {
          const tabs = item.window.tabs
            .filter((t) => t.url)
            .map((t, idx) => ({
              id: `live-wtab-${t.sessionId || idx}`,
              title: t.title || t.url,
              url: t.url,
              pinned: Boolean(t.pinned),
              lastAccessed: closedAt,
            }));
          if (tabs.length > 0) {
            result.recentlyClosed.closedWindows.push({
              id: `live-cwin-${item.window.sessionId || crypto.randomUUID()}`,
              title: `Closed Window (${tabs.length} tabs)`,
              closedAt,
              tabs,
            });
          }
        }
      }
    } catch (err) {
      result.recentlyClosed.warnings.push(`Could not read recently closed sessions: ${err.message}`);
    }
  }

  if (chrome.sessions?.getDevices) {
    try {
      const devices = await chrome.sessions.getDevices({ maxResults: 25 });
      for (const device of devices) {
        const windows = [];
        for (const [sIdx, session] of (device.sessions || []).entries()) {
          const tabs = (session.window?.tabs || [])
            .filter((t) => t.url)
            .map((t, tIdx) => ({
              id: `dev-${device.deviceName}-${sIdx}-${tIdx}`,
              title: t.title || t.url,
              url: t.url,
              pinned: Boolean(t.pinned),
              lastAccessed: session.lastModified ? session.lastModified * 1000 : null,
            }));
          if (tabs.length > 0) {
            windows.push({
              id: `dev-win-${sIdx + 1}`,
              title: `Window ${sIdx + 1}`,
              tabs,
            });
          }
        }
        result.syncedDevices.push({
          deviceName: device.deviceName || 'Synced Device',
          session: {
            sourceName: `${device.deviceName || 'Synced Device'} (Synced)`,
            format: 'browser-sync',
            browserHint: 'Synced Device',
            timestamp: Date.now(),
            windows,
            closedWindows: [],
            closedTabs: [],
            warnings: [],
          },
        });
      }
    } catch (err) {
      result.recentlyClosed.warnings.push(`Could not read synced devices: ${err.message}`);
    }
  }

  return result;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      if (message?.type === 'native_request') {
        const response = await callNativeHost(message.payload);
        sendResponse(response);
        return;
      }

      if (message?.type === 'get_live_sessions') {
        const data = await getLiveSessions();
        sendResponse({ ok: true, data });
        return;
      }

      if (message?.type === 'restore_tabs') {
        const rawUrls = Array.isArray(message.urls) ? message.urls : [];
        const urls = rawUrls.filter(isRestorableUrl);
        if (urls.length === 0) {
          sendResponse({ ok: false, error: 'No restorable http(s) URLs in selection.' });
          return;
        }

        if (message.newWindow) {
          await chrome.windows.create({ url: urls });
        } else {
          for (const url of urls) {
            await chrome.tabs.create({ url, active: urls.length === 1 });
          }
        }
        sendResponse({ ok: true, count: urls.length, skipped: rawUrls.length - urls.length });
        return;
      }

      sendResponse({ ok: false, error: `Unknown message type: ${String(message?.type)}` });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});
