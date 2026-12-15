import { parseSessionBuffer, sessionToMarkdown } from './parsers/index.js';
import { TARGET_START_PATHS, detectClientOs } from './parsers/paths.js';

const COPY_SVG = '<svg class="icon-copy" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_SVG = '<svg class="icon-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
const copyTimers = new WeakMap();
let lastCopyMessage = '';

const state = {
  activeSourceId: null,
  activeSession: null,
  droppedSessions: new Map(), // id -> { label, meta, session }
  localFiles: [],
  liveData: null,
  selectedUrls: new Set(),
  searchQuery: '',
};

const els = {
  dropZone: document.getElementById('drop-zone'),
  fileInput: document.getElementById('file-input'),
  browseBtn: document.getElementById('browse-btn'),
  droppedList: document.getElementById('dropped-list'),
  localList: document.getElementById('local-list'),
  liveList: document.getElementById('live-list'),
  hostStatus: document.getElementById('host-status'),
  rescanBtn: document.getElementById('rescan-btn'),
  customDirInput: document.getElementById('custom-dir-input'),
  scanDirBtn: document.getElementById('scan-dir-btn'),
  refreshLiveBtn: document.getElementById('refresh-live-btn'),
  searchInput: document.getElementById('search-input'),
  toggleAllBtn: document.getElementById('toggle-all-btn'),
  restoreSelectedBtn: document.getElementById('restore-selected-btn'),
  restoreSelectedWinBtn: document.getElementById('restore-selected-win-btn'),
  exportMdBtn: document.getElementById('export-md-btn'),
  exportJsonBtn: document.getElementById('export-json-btn'),
  statusBanner: document.getElementById('status-banner'),
  sessionHeader: document.getElementById('session-header'),
  sessionTitle: document.getElementById('session-title'),
  sessionMeta: document.getElementById('session-meta'),
  selectAllBtn: document.getElementById('select-all-btn'),
  clearSelectionBtn: document.getElementById('clear-selection-btn'),
  warningsBox: document.getElementById('warnings-box'),
  emptyState: document.getElementById('empty-state'),
  windowsContainer: document.getElementById('windows-container'),
};

function showStatus(text, isError = false) {
  els.statusBanner.textContent = text;
  els.statusBanner.classList.toggle('error', isError);
  els.statusBanner.hidden = false;
  if (!isError) {
    setTimeout(() => {
      if (els.statusBanner.textContent === text) {
        els.statusBanner.hidden = true;
      }
    }, 4500);
  }
}

function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(ms) {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

async function sendBackground(message) {
  return await chrome.runtime.sendMessage(message);
}

function updateSelectionButtons() {
  const count = state.selectedUrls.size;
  els.restoreSelectedBtn.textContent = `Restore Selected (${count})`;
  els.restoreSelectedBtn.disabled = count === 0;
  els.restoreSelectedWinBtn.disabled = count === 0;
}

function syncExpandAllState() {
  const cards = els.windowsContainer.querySelectorAll(':scope > details');
  if (cards.length === 0) {
    els.toggleAllBtn.hidden = true;
    return;
  }
  els.toggleAllBtn.hidden = false;
  const allOpen = Array.prototype.every.call(cards, (d) => d.open);
  els.toggleAllBtn.setAttribute('aria-expanded', String(allOpen));
}

function getAllGroups(session) {
  const groups = [];
  for (const win of session.windows || []) {
    groups.push({ id: win.id, title: win.title, kind: 'Window', tabs: win.tabs || [] });
  }
  for (const win of session.closedWindows || []) {
    groups.push({ id: win.id, title: win.title, kind: 'Closed Window', tabs: win.tabs || [] });
  }
  if ((session.closedTabs || []).length > 0) {
    groups.push({
      id: 'closed-tabs',
      title: 'Recently Closed Tabs',
      kind: 'Closed Tabs',
      tabs: session.closedTabs,
    });
  }
  return groups;
}

function filterTabs(tabs) {
  const q = state.searchQuery.trim().toLowerCase();
  if (!q) return tabs;
  return tabs.filter(
    (t) =>
      (t.title || '').toLowerCase().includes(q) ||
      (t.url || '').toLowerCase().includes(q)
  );
}

function renderActiveSession() {
  const session = state.activeSession;
  if (!session) {
    els.emptyState.hidden = false;
    els.sessionHeader.hidden = true;
    els.warningsBox.hidden = true;
    els.windowsContainer.textContent = '';
    els.exportMdBtn.disabled = true;
    els.exportJsonBtn.disabled = true;
    els.toggleAllBtn.hidden = true;
    updateSelectionButtons();
    return;
  }

  els.emptyState.hidden = true;
  els.sessionHeader.hidden = false;
  els.exportMdBtn.disabled = false;
  els.exportJsonBtn.disabled = false;

  els.sessionTitle.textContent = session.sourceName || 'Recovered Session';
  const groups = getAllGroups(session);
  const totalTabs = groups.reduce((sum, g) => sum + g.tabs.length, 0);
  const parts = [`${groups.length} group${groups.length === 1 ? '' : 's'}`, `${totalTabs} tab${totalTabs === 1 ? '' : 's'}`];
  if (session.format) parts.push(session.format);
  if (session.timestamp) parts.push(formatDate(session.timestamp));
  els.sessionMeta.textContent = parts.join(' · ');

  if (Array.isArray(session.warnings) && session.warnings.length > 0) {
    els.warningsBox.textContent = session.warnings.join(' ');
    els.warningsBox.hidden = false;
  } else {
    els.warningsBox.hidden = true;
  }

  els.windowsContainer.textContent = '';

  let visibleCount = 0;
  for (const group of groups) {
    const filtered = filterTabs(group.tabs);
    if (filtered.length === 0) continue;
    visibleCount += filtered.length;

    const details = document.createElement('details');
    details.className = 'window-card';
    details.open = true;

    const summary = document.createElement('summary');

    const left = document.createElement('span');
    left.className = 'summary-left';
    left.textContent = group.title;

    const actions = document.createElement('span');
    actions.className = 'summary-actions';

    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = `${filtered.length} tab${filtered.length === 1 ? '' : 's'}`;

    const restoreWinBtn = document.createElement('button');
    restoreWinBtn.type = 'button';
    restoreWinBtn.className = 'btn btn-secondary btn-sm';
    restoreWinBtn.textContent = 'Restore Window';
    restoreWinBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const urls = filtered.map((t) => t.url);
      await restoreUrls(urls, true);
    });

    actions.append(badge, restoreWinBtn);
    summary.append(left, actions);

    const list = document.createElement('ul');
    list.className = 'tab-list';

    for (const tab of filtered) {
      const li = document.createElement('li');
      li.className = 'tab-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'tab-check';
      cb.checked = state.selectedUrls.has(tab.url);
      cb.setAttribute('aria-label', `Select ${tab.title || tab.url}`);
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedUrls.add(tab.url);
        else state.selectedUrls.delete(tab.url);
        updateSelectionButtons();
      });

      const info = document.createElement('div');
      info.className = 'tab-info';

      const titleLine = document.createElement('div');
      titleLine.className = 'tab-title';
      titleLine.textContent = tab.title || tab.url;
      if (tab.pinned) {
        const pin = document.createElement('span');
        pin.className = 'pin-tag';
        pin.textContent = 'Pinned';
        titleLine.append(pin);
      }

      const urlLink = document.createElement('a');
      urlLink.className = 'tab-url';
      urlLink.textContent = tab.url;
      if (/^(https?|ftp):/i.test(tab.url)) {
        urlLink.href = tab.url;
        urlLink.target = '_blank';
        urlLink.rel = 'noopener noreferrer';
      }

      info.append(titleLine, urlLink);

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-secondary btn-sm';
      openBtn.textContent = 'Open';
      openBtn.addEventListener('click', async () => {
        await restoreUrls([tab.url], false);
      });

      li.append(cb, info, openBtn);
      list.append(li);
    }

    details.append(summary, list);
    els.windowsContainer.append(details);
  }

  if (visibleCount === 0) {
    const emptyMsg = document.createElement('p');
    emptyMsg.className = 'muted';
    emptyMsg.textContent = state.searchQuery
      ? 'No tabs match that filter.'
      : 'This session contains no open or closed tabs.';
    els.windowsContainer.append(emptyMsg);
  }

  syncExpandAllState();
  updateSelectionButtons();
}

async function restoreUrls(urls, newWindow) {
  const res = await sendBackground({ type: 'restore_tabs', urls, newWindow });
  if (!res?.ok) {
    showStatus(res?.error || 'Could not restore tabs.', true);
    return;
  }
  const skippedNote = res.skipped > 0 ? ` (${res.skipped} internal browser URLs skipped)` : '';
  showStatus(
    `Opened ${res.count} tab${res.count === 1 ? '' : 's'}${newWindow ? ' in a new window' : ''}${skippedNote}.`
  );
}

function setActiveSession(sourceId, session) {
  state.activeSourceId = sourceId;
  state.activeSession = session;
  state.selectedUrls.clear();
  highlightActiveSource();
  renderActiveSession();
}

function highlightActiveSource() {
  for (const btn of document.querySelectorAll('.source-item')) {
    btn.classList.toggle('active', btn.dataset.sourceId === state.activeSourceId);
  }
}

function createSourceButton({ id, title, leftMeta, rightMeta, onClick }) {
  const li = document.createElement('li');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'source-item';
  btn.dataset.sourceId = id;
  if (id === state.activeSourceId) btn.classList.add('active');

  const titleEl = document.createElement('span');
  titleEl.className = 'source-item-title';
  titleEl.textContent = title;

  const metaEl = document.createElement('span');
  metaEl.className = 'source-item-meta';
  const leftEl = document.createElement('span');
  leftEl.textContent = leftMeta;
  const rightEl = document.createElement('span');
  rightEl.textContent = rightMeta;
  metaEl.append(leftEl, rightEl);

  btn.append(titleEl, metaEl);
  btn.addEventListener('click', onClick);
  li.append(btn);
  return li;
}

function renderDroppedList() {
  els.droppedList.textContent = '';
  for (const [id, entry] of state.droppedSessions.entries()) {
    els.droppedList.append(
      createSourceButton({
        id,
        title: entry.label,
        leftMeta: entry.meta,
        rightMeta: `${entry.session.stats?.totalUrls ?? 0} tabs`,
        onClick: () => setActiveSession(id, entry.session),
      })
    );
  }
}

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  let lastId = null;
  let lastSession = null;

  for (const file of files) {
    try {
      const buf = await file.arrayBuffer();
      const session = parseSessionBuffer(new Uint8Array(buf), { sourceName: file.name });
      const id = `dropped:${file.name}:${file.lastModified}:${file.size}`;
      state.droppedSessions.set(id, {
        label: file.name,
        meta: `${session.format} · ${formatBytes(file.size)}`,
        session,
      });
      lastId = id;
      lastSession = session;
    } catch (err) {
      showStatus(`Could not parse ${file.name}: ${err.message}`, true);
    }
  }

  renderDroppedList();
  if (lastId && lastSession) {
    setActiveSession(lastId, lastSession);
    showStatus(`Loaded ${lastSession.sourceName} (${lastSession.stats.totalUrls} tabs).`);
  }
}

async function scanLocalProfiles(customDir = '') {
  els.hostStatus.className = 'host-status';
  els.hostStatus.textContent = 'Scanning local browser profiles…';

  const res = await sendBackground({
    type: 'native_request',
    payload: { type: 'scan', customDir: customDir || undefined },
  });

  if (!res?.ok) {
    const extId = chrome.runtime.id;
    els.hostStatus.className = 'host-status';
    els.hostStatus.textContent = '';

    const msg = document.createElement('div');
    msg.textContent = 'Local helper not connected. Install with Homebrew (brew install cwmoriarty/tap/sessionsync) and run once:';
    const pre = document.createElement('pre');
    pre.textContent = `sessionsync install-host --chrome-id ${extId}`;
    els.hostStatus.append(msg, pre);
    els.localList.textContent = '';
    return;
  }

  state.localFiles = res.files || [];
  els.hostStatus.className = 'host-status connected';
  els.hostStatus.textContent = `Connected (${res.platform}) · ${state.localFiles.length} file${state.localFiles.length === 1 ? '' : 's'} found`;

  els.localList.textContent = '';
  for (const file of state.localFiles) {
    const sourceId = `local:${file.path}`;
    els.localList.append(
      createSourceButton({
        id: sourceId,
        title: `${file.browser} — ${file.name}`,
        leftMeta: `${file.profile} · ${formatBytes(file.size)}`,
        rightMeta: formatDate(file.mtime),
        onClick: async () => {
          showStatus(`Reading ${file.name}…`);
          const readRes = await sendBackground({
            type: 'native_request',
            payload: {
              type: 'read_file',
              path: file.path,
              sourceName: `${file.browser} (${file.profile}) — ${file.name}`,
            },
          });
          if (!readRes?.ok) {
            showStatus(readRes?.error || `Failed to read ${file.name}`, true);
            return;
          }
          setActiveSession(sourceId, readRes.session);
          showStatus(`Loaded ${file.name} (${readRes.session.stats?.totalUrls ?? 0} tabs).`);
        },
      })
    );
  }
}

async function loadLiveSessions() {
  const res = await sendBackground({ type: 'get_live_sessions' });
  els.liveList.textContent = '';
  if (!res?.ok) return;

  state.liveData = res.data;
  const recent = res.data.recentlyClosed;
  const recentCount =
    (recent.closedTabs?.length || 0) +
    (recent.closedWindows || []).reduce((sum, w) => sum + w.tabs.length, 0);

  els.liveList.append(
    createSourceButton({
      id: 'live:recently-closed',
      title: 'Recently Closed',
      leftMeta: 'This browser',
      rightMeta: `${recentCount} tabs`,
      onClick: () => setActiveSession('live:recently-closed', recent),
    })
  );

  for (const [idx, dev] of (res.data.syncedDevices || []).entries()) {
    const count = (dev.session.windows || []).reduce((sum, w) => sum + w.tabs.length, 0);
    const id = `live:device:${idx}`;
    els.liveList.append(
      createSourceButton({
        id,
        title: dev.deviceName,
        leftMeta: 'Synced device',
        rightMeta: `${count} tabs`,
        onClick: () => setActiveSession(id, dev.session),
      })
    );
  }
}

function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Event wiring
els.browseBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  els.fileInput.click();
});

els.dropZone.addEventListener('click', () => els.fileInput.click());
els.dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    els.fileInput.click();
  }
});

els.dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropZone.classList.add('drag-over');
});

els.dropZone.addEventListener('dragleave', () => {
  els.dropZone.classList.remove('drag-over');
});

els.dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  els.dropZone.classList.remove('drag-over');
  await handleFiles(e.dataTransfer?.files);
});

els.fileInput.addEventListener('change', async () => {
  await handleFiles(els.fileInput.files);
  els.fileInput.value = '';
});

els.rescanBtn.addEventListener('click', async () => {
  await scanLocalProfiles(els.customDirInput.value.trim());
});

els.scanDirBtn.addEventListener('click', async () => {
  await scanLocalProfiles(els.customDirInput.value.trim());
});

els.refreshLiveBtn.addEventListener('click', async () => {
  await loadLiveSessions();
  showStatus('Refreshed live browser sessions.');
});

els.searchInput.addEventListener('input', () => {
  state.searchQuery = els.searchInput.value;
  renderActiveSession();
});

els.toggleAllBtn.addEventListener('click', () => {
  const expand = els.toggleAllBtn.getAttribute('aria-expanded') !== 'true';
  for (const details of els.windowsContainer.querySelectorAll(':scope > details')) {
    details.open = expand;
  }
  syncExpandAllState();
});

els.windowsContainer.addEventListener(
  'toggle',
  (event) => {
    if (event.target instanceof HTMLDetailsElement) {
      syncExpandAllState();
    }
  },
  { capture: true }
);

els.selectAllBtn.addEventListener('click', () => {
  if (!state.activeSession) return;
  for (const group of getAllGroups(state.activeSession)) {
    for (const tab of filterTabs(group.tabs)) {
      state.selectedUrls.add(tab.url);
    }
  }
  renderActiveSession();
});

els.clearSelectionBtn.addEventListener('click', () => {
  state.selectedUrls.clear();
  renderActiveSession();
});

els.restoreSelectedBtn.addEventListener('click', async () => {
  await restoreUrls([...state.selectedUrls], false);
});

els.restoreSelectedWinBtn.addEventListener('click', async () => {
  await restoreUrls([...state.selectedUrls], true);
});

els.exportMdBtn.addEventListener('click', () => {
  if (!state.activeSession) return;
  const md = sessionToMarkdown(state.activeSession);
  downloadTextFile('sessionsync-export.md', md, 'text/markdown;charset=utf-8');
});

els.exportJsonBtn.addEventListener('click', () => {
  if (!state.activeSession) return;
  const json = JSON.stringify(state.activeSession, null, 2);
  downloadTextFile('sessionsync-export.json', json, 'application/json;charset=utf-8');
});

// Initialize on load
function reportCopy(button, ok) {
  const tip = button.nextElementSibling;
  clearTimeout(copyTimers.get(button));
  button.removeAttribute('data-copied');
  button.removeAttribute('data-failed');

  let message = ok ? 'Copied' : 'Copy failed';
  if (message === lastCopyMessage) message += '\u00A0';
  lastCopyMessage = message;

  if (tip) tip.textContent = '';
  void button.offsetWidth;
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
  if (tip) {
    requestAnimationFrame(() => {
      tip.textContent = message;
    });
  }

  copyTimers.set(
    button,
    setTimeout(() => {
      button.removeAttribute('data-copied');
      button.removeAttribute('data-failed');
      if (tip) tip.textContent = '';
    }, 1800)
  );
}

async function copyTargetText(button, target) {
  const text = target.innerText.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    reportCopy(button, true);
  } catch {
    reportCopy(button, false);
  }
}

if ('CommandEvent' in window) {
  document.addEventListener(
    'command',
    (event) => {
      if (event.command === '--copy' && event.source && event.target) {
        copyTargetText(event.source, event.target);
      }
    },
    true
  );
} else {
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented) return;
    const button = event.target.closest('button[command="--copy"]');
    if (!button) return;
    const target = document.getElementById(button.getAttribute('commandfor'));
    if (target) copyTargetText(button, target);
  });
}

function renderStartPaths(osKey) {
  const key = TARGET_START_PATHS[osKey] ? osKey : 'darwin';
  const spec = TARGET_START_PATHS[key];
  const hint = document.getElementById('start-paths-hint');
  const list = document.getElementById('start-paths-list');
  const osBtns = document.querySelectorAll('.os-btn');
  for (const btn of osBtns) {
    btn.setAttribute('aria-pressed', String(btn.dataset.os === key));
  }
  if (hint) hint.textContent = spec.shortcut;
  if (!list) return;
  list.textContent = '';
  for (const item of spec.paths) {
    const li = document.createElement('li');
    li.className = 'path-mini-row';

    const top = document.createElement('div');
    top.className = 'path-mini-top';
    const label = document.createElement('strong');
    label.textContent = `${item.browser} (${item.note})`;

    const code = document.createElement('code');
    code.className = 'path-mini-code';
    code.id = `ext-path-${item.id}`;
    code.textContent = item.path;

    const copyWrap = document.createElement('span');
    copyWrap.className = 'copy';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'copy-button';
    copyBtn.setAttribute('command', '--copy');
    copyBtn.setAttribute('commandfor', code.id);
    copyBtn.setAttribute('aria-label', `Copy ${item.browser} (${item.note}) path`);
    copyBtn.innerHTML = COPY_SVG + CHECK_SVG;

    const tip = document.createElement('span');
    tip.className = 'copy-tip';
    tip.setAttribute('role', 'status');
    copyWrap.append(copyBtn, tip);

    top.append(label, copyWrap);
    li.append(top, code);
    list.append(li);
  }
}

for (const btn of document.querySelectorAll('.os-btn')) {
  btn.addEventListener('click', () => renderStartPaths(btn.dataset.os));
}
renderStartPaths(detectClientOs());

(async () => {
  await Promise.all([loadLiveSessions(), scanLocalProfiles()]);
})();
