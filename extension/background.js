/**
 * SessionSync MV3 Service Worker.
 * Stateless by design: handles action click, native messaging bridge, live sessions,
 * open window snapshots (for diffing), and tab/window/tabGroup restoration.
 */

const HOST_NAME = 'com.sessionsync.host';
const VALID_GROUP_COLORS = new Set([
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
]);

chrome.action.onClicked.addListener(async () => {
  try {
    const viewerUrl = chrome.runtime.getURL('viewer.html');
    const existing = await chrome.tabs.query({ url: `${viewerUrl}*` });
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
function callNativeHost(payload, timeoutMs = 30000) {
  return new Promise((resolve) => {
    let settled = false;
    let port;
    const chunks = [];
    let receivedChunks = 0;
    let expectedChunks = 0;
    let timer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      try {
        port?.disconnect();
      } catch {
        // ignore disconnect errors
      }
      resolve(result);
    };

    timer = setTimeout(() => {
      finish({ ok: false, error: 'Local helper timed out waiting for a response.' });
    }, timeoutMs);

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
        if (
          !Number.isInteger(msg.totalChunks) ||
          msg.totalChunks <= 0 ||
          !Number.isInteger(msg.chunkIndex) ||
          msg.chunkIndex < 0 ||
          msg.chunkIndex >= msg.totalChunks ||
          typeof msg.data !== 'string'
        ) {
          finish({ ok: false, error: 'Malformed chunk metadata from native helper.' });
          return;
        }
        expectedChunks = msg.totalChunks;
        if (chunks[msg.chunkIndex] === undefined) {
          receivedChunks++;
        }
        chunks[msg.chunkIndex] = msg.data;
        if (receivedChunks === expectedChunks) {
          if (msg.rawChunk) {
            finish({ ok: true, rawBase64: chunks.join(''), sourceName: msg.sourceName });
            return;
          }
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
  return /^https?:/i.test(url);
}

async function getOpenSession() {
  const viewerUrl = chrome.runtime.getURL('viewer.html');
  const allWindows = await chrome.windows.getAll({ populate: true });
  const liveGroups = new Map();
  if (chrome.tabGroups?.query) {
    try {
      const queried = await chrome.tabGroups.query({});
      for (const g of queried || []) {
        if (g && typeof g.id === 'number' && g.id >= 0) {
          liveGroups.set(g.id, {
            id: String(g.id),
            title: g.title || '',
            color: VALID_GROUP_COLORS.has(g.color) ? g.color : 'grey',
            collapsed: Boolean(g.collapsed),
          });
        }
      }
    } catch {
      // Ignore on browsers where tabGroups.query is unsupported
    }
  }

  const windows = [];

  for (const [idx, win] of allWindows.entries()) {
    const tabs = (win.tabs || [])
      .filter((t) => t.url && !t.url.startsWith(viewerUrl))
      .map((t, tIdx) => ({
        id: `open-${win.id}-${t.id ?? tIdx}`,
        title: t.title || t.url,
        url: t.url,
        pinned: Boolean(t.pinned),
        lastAccessed: t.lastAccessed || null,
        group: typeof t.groupId === 'number' && t.groupId >= 0 ? liveGroups.get(t.groupId) || null : null,
      }));
    if (tabs.length > 0) {
      windows.push({
        id: `open-win-${win.id ?? idx + 1}`,
        title: `Open Window ${idx + 1}`,
        tabs,
      });
    }
  }

  return {
    sourceName: 'Currently Open Tabs',
    format: 'live-open',
    browserHint: 'Live Browser',
    timestamp: Date.now(),
    windows,
    closedWindows: [],
    closedTabs: [],
    warnings: [],
  };
}

async function getLiveSessions() {
  const result = {
    openNow: await getOpenSession(),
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

async function restoreTabsWithGroups(rawItems, newWindow) {
  const normalizedItems = rawItems
    .map((item) => (typeof item === 'string' ? { url: item } : item))
    .filter((item) => item && isRestorableUrl(item.url));

  const skipped = rawItems.length - normalizedItems.length;
  if (normalizedItems.length === 0) {
    return { ok: false, error: 'No restorable http(s) URLs in selection.' };
  }

  let createdTabs = [];

  if (newWindow) {
    const win = await chrome.windows.create({ url: normalizedItems.map((i) => i.url) });
    createdTabs = win?.tabs || [];
  } else {
    for (const item of normalizedItems) {
      const tab = await chrome.tabs.create({
        url: item.url,
        active: normalizedItems.length === 1,
        pinned: Boolean(item.pinned),
      });
      createdTabs.push(tab);
    }
  }

  // Apply pinned state for new window tabs
  if (newWindow) {
    for (let i = 0; i < Math.min(createdTabs.length, normalizedItems.length); i++) {
      if (normalizedItems[i].pinned && createdTabs[i]?.id !== undefined) {
        try {
          await chrome.tabs.update(createdTabs[i].id, { pinned: true });
        } catch {
          // ignore pin failures
        }
      }
    }
  }

  // Recreate Tab Groups when supported, keeping groups scoped to their target window
  let groupsRestored = 0;
  if (chrome.tabs?.group && chrome.tabGroups?.update) {
    const groupBuckets = new Map(); // `${winId}:${groupKey}` -> { meta, windowId, tabIds: [] }
    for (let i = 0; i < Math.min(createdTabs.length, normalizedItems.length); i++) {
      const group = normalizedItems[i].group;
      const tabId = createdTabs[i]?.id;
      const windowId = createdTabs[i]?.windowId;
      if (!group || tabId === undefined || normalizedItems[i].pinned) continue;
      const baseKey = group.id || `${group.title}:${group.color}`;
      const key = `${windowId ?? 'default'}:${baseKey}`;
      if (!groupBuckets.has(key)) {
        groupBuckets.set(key, { meta: group, windowId, tabIds: [] });
      }
      groupBuckets.get(key).tabIds.push(tabId);
    }

    for (const { meta, windowId, tabIds } of groupBuckets.values()) {
      if (tabIds.length === 0) continue;
      try {
        let groupId;
        if (windowId !== undefined) {
          try {
            groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
          } catch {
            groupId = await chrome.tabs.group({ tabIds });
          }
        } else {
          groupId = await chrome.tabs.group({ tabIds });
        }
        const updateProps = {};
        if (meta.title) updateProps.title = meta.title;
        if (VALID_GROUP_COLORS.has(meta.color)) updateProps.color = meta.color;
        if (typeof meta.collapsed === 'boolean') updateProps.collapsed = meta.collapsed;
        if (Object.keys(updateProps).length > 0) {
          await chrome.tabGroups.update(groupId, updateProps);
        }
        groupsRestored++;
      } catch {
        // Ignore tab group errors on browsers without full tabGroups support
      }
    }
  }

  return { ok: true, count: normalizedItems.length, skipped, groupsRestored };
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

      if (message?.type === 'get_open_session') {
        const session = await getOpenSession();
        sendResponse({ ok: true, session });
        return;
      }

      if (message?.type === 'restore_tabs') {
        const rawItems = Array.isArray(message.items)
          ? message.items
          : Array.isArray(message.urls)
            ? message.urls
            : [];
        const res = await restoreTabsWithGroups(rawItems, Boolean(message.newWindow));
        sendResponse(res);
        return;
      }

      sendResponse({ ok: false, error: `Unknown message type: ${String(message?.type)}` });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});
