import { parseSessionBuffer, sessionToMarkdown, diffSessions, dedupeTabs } from './parsers/index.js';
import { TARGET_START_PATHS, detectClientOs } from './parsers/paths.js';
import {
  base64ToBytes,
  createFxaOAuthRequest,
  exchangeFxaCodeForSyncCredentials,
  fetchMozillaSyncedTabs,
} from './sync/mozilla-sync.js';

const SAFE_GROUP_COLORS = new Set([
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

const copyTimers = new WeakMap();
let lastCopyMessage = '';
let statusTimer = null;
let searchDebounceTimer = null;

function createCopyButtonIcons(size = 13) {
  const ns = 'http://www.w3.org/2000/svg';
  const makeSvg = (cls, strokeWidth) => {
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', cls);
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', String(strokeWidth));
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    return svg;
  };

  const copySvg = makeSvg('icon-copy', 2);
  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('x', '9');
  rect.setAttribute('y', '9');
  rect.setAttribute('width', '13');
  rect.setAttribute('height', '13');
  rect.setAttribute('rx', '2');
  const pathEl = document.createElementNS(ns, 'path');
  pathEl.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');
  copySvg.append(rect, pathEl);

  const checkSvg = makeSvg('icon-check', 2.2);
  const poly = document.createElementNS(ns, 'polyline');
  poly.setAttribute('points', '20 6 9 17 4 12');
  checkSvg.append(poly);

  return [copySvg, checkSvg];
}

const state = {
  activeSourceId: null,
  activeSession: null,
  diffBaselineKey: '',
  diffResult: null,
  droppedSessions: new Map(), // id -> { label, meta, session }
  loadedSessions: new Map(), // id -> { label, session } (for diff picker)
  localFiles: [],
  liveData: null,
  mozillaSession: null,
  selectedTabs: new Map(), // rowKey -> tab object (preserves pinned + group metadata)
  searchQuery: '',
};

function isRestorableHttpUrl(url) {
  return typeof url === 'string' && /^https?:/i.test(url);
}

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
  copyUrlsBtn: document.getElementById('copy-urls-btn'),
  exportMdBtn: document.getElementById('export-md-btn'),
  exportJsonBtn: document.getElementById('export-json-btn'),
  themeToggleBtn: document.getElementById('theme-toggle-btn'),
  statusBanner: document.getElementById('status-banner'),
  sessionHeader: document.getElementById('session-header'),
  sessionTitle: document.getElementById('session-title'),
  sessionMeta: document.getElementById('session-meta'),
  diffSelect: document.getElementById('diff-select'),
  diffBanner: document.getElementById('diff-banner'),
  selectAllBtn: document.getElementById('select-all-btn'),
  clearSelectionBtn: document.getElementById('clear-selection-btn'),
  warningsBox: document.getElementById('warnings-box'),
  emptyState: document.getElementById('empty-state'),
  windowsContainer: document.getElementById('windows-container'),
  mozillaSyncForm: document.getElementById('mozilla-sync-form'),
  fxaClientId: document.getElementById('fxa-client-id'),
  fxaRedirectUri: document.getElementById('fxa-redirect-uri'),
  fxaOauthBtn: document.getElementById('fxa-oauth-btn'),
  fxaToken: document.getElementById('fxa-token'),
  fxaKeyId: document.getElementById('fxa-key-id'),
  fxaKsync: document.getElementById('fxa-ksync'),
  fxaConnectBtn: document.getElementById('fxa-connect-btn'),
};

function showStatus(text, isError = false) {
  clearTimeout(statusTimer);
  els.statusBanner.textContent = text;
  els.statusBanner.classList.toggle('error', isError);
  els.statusBanner.hidden = false;
  if (!isError) {
    statusTimer = setTimeout(() => {
      els.statusBanner.hidden = true;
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

function getEffectiveTheme() {
  const saved = document.documentElement.dataset.theme;
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function syncThemeToggleButton() {
  if (!els.themeToggleBtn) return;
  const current = getEffectiveTheme();
  const next = current === 'dark' ? 'light' : 'dark';
  const label = `Switch to ${next} mode`;
  els.themeToggleBtn.setAttribute('aria-label', label);
  els.themeToggleBtn.title = label;
}

function initThemeToggle() {
  try {
    const stored = localStorage.getItem('sessionsync-theme');
    if (stored === 'light' || stored === 'dark') {
      document.documentElement.dataset.theme = stored;
    }
  } catch {
    // ignore storage errors
  }
  syncThemeToggleButton();
  els.themeToggleBtn?.addEventListener('click', () => {
    const next = getEffectiveTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('sessionsync-theme', next);
    } catch {
      // ignore storage errors
    }
    syncThemeToggleButton();
  });
}

function syncWindowCheckboxes() {
  for (const details of els.windowsContainer.querySelectorAll(':scope > details.window-card')) {
    const winCb = details.querySelector(':scope > summary .window-check');
    if (!winCb) continue;
    const tabChecks = [...details.querySelectorAll('.tab-check')];
    const checkedCount = tabChecks.filter((c) => c.checked).length;
    winCb.checked = tabChecks.length > 0 && checkedCount === tabChecks.length;
    winCb.indeterminate = checkedCount > 0 && checkedCount < tabChecks.length;
  }
}

function updateSelectionButtons() {
  const count = state.selectedTabs.size;
  els.restoreSelectedBtn.textContent = `Restore Selected (${count})`;
  els.restoreSelectedBtn.disabled = count === 0;
  els.restoreSelectedWinBtn.disabled = count === 0;
  syncWindowCheckboxes();
}

function getDisplaySession() {
  return state.diffResult ? state.diffResult.missingSession : state.activeSession;
}

function refreshDiffSelectOptions() {
  const currentVal = els.diffSelect.value;
  els.diffSelect.textContent = '';

  const optNone = document.createElement('option');
  optNone.value = '';
  optNone.textContent = 'None (show all)';
  const optOpen = document.createElement('option');
  optOpen.value = '__open__';
  optOpen.textContent = 'Currently Open Tabs';
  els.diffSelect.append(optNone, optOpen);

  for (const [id, entry] of state.loadedSessions.entries()) {
    if (id === state.activeSourceId || id === 'live:open-now') continue;
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = entry.label;
    els.diffSelect.append(opt);
  }

  if ([...els.diffSelect.options].some((o) => o.value === currentVal)) {
    els.diffSelect.value = currentVal;
  } else {
    els.diffSelect.value = '';
  }
}

async function applyDiffBaseline(baselineKey) {
  state.diffBaselineKey = baselineKey;
  state.selectedTabs.clear();

  if (!baselineKey || !state.activeSession) {
    state.diffResult = null;
    renderActiveSession();
    return;
  }

  let baselineSession = null;
  if (baselineKey === '__open__') {
    const res = await sendBackground({ type: 'get_open_session' });
    if (res?.ok) baselineSession = res.session;
  } else {
    baselineSession = state.loadedSessions.get(baselineKey)?.session || null;
  }

  if (!baselineSession) {
    state.diffResult = null;
    renderActiveSession();
    return;
  }

  state.diffResult = diffSessions(state.activeSession, baselineSession);
  renderActiveSession();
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

function filterGroupTabsWithKeys(group) {
  const q = state.searchQuery.trim().toLowerCase();
  const entries = [];
  for (const [origIdx, tab] of (group.tabs || []).entries()) {
    if (
      q &&
      !(tab.title || '').toLowerCase().includes(q) &&
      !(tab.url || '').toLowerCase().includes(q)
    ) {
      continue;
    }
    entries.push({
      tab,
      rowKey: `${group.id}:${origIdx}:${tab.id || ''}:${tab.url}`,
    });
  }
  return entries;
}

function formatSessionSummaryParts(session, groups) {
  const openWinCount = (session.windows || []).length;
  const closedWinCount = (session.closedWindows || []).length;
  const openTabCount = (session.windows || []).reduce((s, w) => s + (w.tabs?.length || 0), 0);
  const closedTabCount =
    (session.closedTabs?.length || 0) +
    (session.closedWindows || []).reduce((s, w) => s + (w.tabs?.length || 0), 0);

  const parts = [];
  if (openWinCount > 0) {
    parts.push(`${openWinCount} window${openWinCount === 1 ? '' : 's'}`);
  }
  if (closedWinCount > 0) {
    parts.push(`${closedWinCount} closed window${closedWinCount === 1 ? '' : 's'}`);
  }
  const totalTabs = openTabCount + closedTabCount;
  if (openTabCount > 0 && closedTabCount > 0) {
    parts.push(`${openTabCount} open + ${closedTabCount} closed tabs`);
  } else {
    parts.push(`${totalTabs} tab${totalTabs === 1 ? '' : 's'}`);
  }
  if (groups.length === 0 && totalTabs === 0) {
    return ['0 tabs'];
  }
  if (session.format) parts.push(session.format);
  if (session.timestamp) parts.push(formatDate(session.timestamp));
  return parts;
}

function renderActiveSession() {
  const session = getDisplaySession();
  if (!session) {
    els.emptyState.hidden = false;
    els.sessionHeader.hidden = true;
    els.diffBanner.hidden = true;
    els.warningsBox.hidden = true;
    els.windowsContainer.textContent = '';
    els.copyUrlsBtn.disabled = true;
    els.exportMdBtn.disabled = true;
    els.exportJsonBtn.disabled = true;
    els.toggleAllBtn.hidden = true;
    updateSelectionButtons();
    return;
  }

  els.emptyState.hidden = true;
  els.sessionHeader.hidden = false;
  els.copyUrlsBtn.disabled = false;
  els.exportMdBtn.disabled = false;
  els.exportJsonBtn.disabled = false;

  if (state.diffResult) {
    const d = state.diffResult;
    const dupNote = d.missingDuplicates > 0 ? ` · ${d.missingDuplicates} duplicate(s) removed` : '';
    els.diffBanner.textContent = `Showing ${d.missingTabs.length} missing tab(s) not in "${d.baselineName}" (${d.sharedTabs.length} already open/present${dupNote}).`;
    els.diffBanner.hidden = false;
  } else {
    els.diffBanner.hidden = true;
  }

  els.sessionTitle.textContent = session.sourceName || 'Recovered Session';
  const groups = getAllGroups(session);
  els.sessionMeta.textContent = formatSessionSummaryParts(session, groups).join(' · ');

  if (Array.isArray(session.warnings) && session.warnings.length > 0) {
    els.warningsBox.textContent = session.warnings.join(' ');
    els.warningsBox.hidden = false;
  } else {
    els.warningsBox.hidden = true;
  }

  els.windowsContainer.textContent = '';
  const containerFrag = document.createDocumentFragment();

  let visibleCount = 0;
  for (const group of groups) {
    const filteredEntries = filterGroupTabsWithKeys(group);
    if (filteredEntries.length === 0) continue;
    visibleCount += filteredEntries.length;

    const details = document.createElement('details');
    details.className = 'window-card';
    details.open = true;

    const summary = document.createElement('summary');

    const left = document.createElement('span');
    left.className = 'summary-left';

    const winCb = document.createElement('input');
    winCb.type = 'checkbox';
    winCb.className = 'window-check';
    winCb.setAttribute('aria-label', `Select all tabs in ${group.title}`);
    winCb.addEventListener('click', (e) => e.stopPropagation());
    winCb.addEventListener('change', () => {
      for (const { tab, rowKey } of filteredEntries) {
        if (winCb.checked) {
          if (isRestorableHttpUrl(tab.url)) state.selectedTabs.set(rowKey, tab);
        } else {
          state.selectedTabs.delete(rowKey);
        }
      }
      for (const cb of list.querySelectorAll('.tab-check')) {
        cb.checked = state.selectedTabs.has(cb.dataset.rowKey);
      }
      updateSelectionButtons();
    });

    const titleText = document.createElement('span');
    titleText.textContent = group.title;
    left.append(winCb, titleText);

    const actions = document.createElement('span');
    actions.className = 'summary-actions';

    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = `${filteredEntries.length} tab${filteredEntries.length === 1 ? '' : 's'}`;

    const restoreWinBtn = document.createElement('button');
    restoreWinBtn.type = 'button';
    restoreWinBtn.className = 'btn btn-secondary btn-sm';
    restoreWinBtn.textContent = 'Restore Window';
    restoreWinBtn.setAttribute('aria-label', `Restore Window: ${group.title}`);
    restoreWinBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const { unique } = dedupeTabs(filteredEntries.map((item) => item.tab));
      await restoreItems(unique, true);
    });

    actions.append(badge, restoreWinBtn);
    summary.append(left, actions);

    const list = document.createElement('ul');
    list.className = 'tab-list';
    list.setAttribute('role', 'list');
    const listFrag = document.createDocumentFragment();

    for (const { tab, rowKey } of filteredEntries) {
      const li = document.createElement('li');
      li.className = 'tab-row';
      const restorable = isRestorableHttpUrl(tab.url);

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'tab-check';
      cb.dataset.rowKey = rowKey;
      cb.checked = state.selectedTabs.has(rowKey);
      cb.setAttribute('aria-label', `Select ${tab.title || tab.url}`);
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedTabs.set(rowKey, tab);
        else state.selectedTabs.delete(rowKey);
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
      if (tab.group) {
        const pill = document.createElement('span');
        const safeColor = SAFE_GROUP_COLORS.has(tab.group.color) ? tab.group.color : 'grey';
        pill.className = `group-pill group-color-${safeColor}`;
        pill.textContent = tab.group.title || 'Group';
        titleLine.append(pill);
      }
      let historyStack = null;
      if (Array.isArray(tab.history) && tab.history.length > 1) {
        const histBtn = document.createElement('button');
        histBtn.type = 'button';
        histBtn.className = 'history-toggle';
        histBtn.setAttribute('aria-expanded', 'false');
        histBtn.textContent = `${tab.history.length} pages`;
        histBtn.addEventListener('click', () => {
          const open = histBtn.getAttribute('aria-expanded') === 'true';
          histBtn.setAttribute('aria-expanded', String(!open));
          if (historyStack) historyStack.hidden = open;
        });
        titleLine.append(histBtn);

        historyStack = document.createElement('ul');
        historyStack.className = 'history-stack';
        historyStack.setAttribute('role', 'list');
        historyStack.hidden = true;
        for (const h of tab.history) {
          const hLi = document.createElement('li');
          hLi.className = 'history-item';
          const hLink = document.createElement('a');
          hLink.textContent = h.title && h.title !== h.url ? `${h.title} — ${h.url}` : h.url;
          if (/^(https?|ftp):/i.test(h.url)) {
            hLink.href = h.url;
            hLink.target = '_blank';
            hLink.rel = 'noopener noreferrer';
          }
          hLi.append(hLink);
          historyStack.append(hLi);
        }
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
      if (historyStack) info.append(historyStack);

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-secondary btn-sm';
      openBtn.textContent = 'Open';
      openBtn.disabled = !restorable;
      openBtn.setAttribute('aria-label', `Open ${tab.title || tab.url}`);
      openBtn.addEventListener('click', async () => {
        await restoreItems([tab], false);
      });

      li.append(cb, info, openBtn);
      listFrag.append(li);
    }

    list.append(listFrag);
    details.append(summary, list);
    containerFrag.append(details);
  }
  els.windowsContainer.append(containerFrag);

  if (visibleCount === 0) {
    const emptyMsg = document.createElement('p');
    emptyMsg.className = 'muted';
    emptyMsg.textContent = state.searchQuery
      ? 'No tabs match that filter.'
      : state.diffResult
        ? 'No missing tabs — every tab in this backup is already present in the baseline.'
        : 'This session contains no open or closed tabs.';
    els.windowsContainer.append(emptyMsg);
  }

  syncExpandAllState();
  updateSelectionButtons();
}

async function restoreItems(items, newWindow) {
  const { unique, duplicatesRemoved } = dedupeTabs(items);
  const res = await sendBackground({
    type: 'restore_tabs',
    items: unique.map((t) => ({ url: t.url, pinned: Boolean(t.pinned), group: t.group || null })),
    newWindow,
  });
  if (!res?.ok) {
    showStatus(res?.error || 'Could not restore tabs.', true);
    return;
  }
  const notes = [];
  if (res.groupsRestored > 0) notes.push(`${res.groupsRestored} tab group(s) restored`);
  if (duplicatesRemoved > 0) notes.push(`${duplicatesRemoved} duplicate(s) skipped`);
  if (res.skipped > 0) notes.push(`${res.skipped} internal URL(s) skipped`);
  const suffix = notes.length > 0 ? ` (${notes.join(', ')})` : '';
  showStatus(
    `Opened ${res.count} tab${res.count === 1 ? '' : 's'}${newWindow ? ' in a new window' : ''}${suffix}.`
  );
}

function setActiveSession(sourceId, session) {
  state.activeSourceId = sourceId;
  state.activeSession = session;
  state.diffBaselineKey = '';
  state.diffResult = null;
  state.selectedTabs.clear();
  if (sourceId && session) {
    state.loadedSessions.set(sourceId, { label: session.sourceName || sourceId, session });
  }
  refreshDiffSelectOptions();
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
  els.droppedList.hidden = state.droppedSessions.size === 0;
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
      state.loadedSessions.set(id, { label: file.name, session });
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
    els.hostStatus.className = 'host-status';
    els.hostStatus.textContent = '';

    if (res?.hostUnavailable) {
      const extId = chrome.runtime.id;
      const msg = document.createElement('div');
      msg.textContent = 'Local helper not connected. Install with Homebrew (brew install cwmoriarty/tap/sessionsync) or download sessionsync-host and run once:';
      const pre = document.createElement('pre');
      pre.textContent = `sessionsync install-host --chrome-id ${extId}`;
      els.hostStatus.append(msg, pre);
    } else {
      els.hostStatus.textContent = res?.error || 'Could not scan local browser profiles.';
    }
    els.localList.textContent = '';
    els.localList.hidden = true;
    return;
  }

  state.localFiles = res.files || [];
  els.hostStatus.className = 'host-status connected';
  els.hostStatus.textContent = `Connected (${res.platform}) · ${state.localFiles.length} file${state.localFiles.length === 1 ? '' : 's'} found`;

  els.localList.textContent = '';
  els.localList.hidden = state.localFiles.length === 0;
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
          let session = readRes.session;
          if (!session && readRes.rawBase64) {
            try {
              const rawBytes = base64ToBytes(readRes.rawBase64);
              session = parseSessionBuffer(rawBytes, {
                sourceName: readRes.sourceName || `${file.browser} (${file.profile}) — ${file.name}`,
              });
            } catch (err) {
              showStatus(`Could not parse ${file.name}: ${err.message}`, true);
              return;
            }
          }
          setActiveSession(sourceId, session);
          showStatus(`Loaded ${file.name} (${session.stats?.totalUrls ?? 0} tabs).`);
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
  const openNow = res.data.openNow;
  if (openNow) {
    const openCount = (openNow.windows || []).reduce((sum, w) => sum + (w.tabs?.length || 0), 0);
    state.loadedSessions.set('live:open-now', { label: 'Currently Open Tabs', session: openNow });
    els.liveList.append(
      createSourceButton({
        id: 'live:open-now',
        title: 'Currently Open Tabs',
        leftMeta: 'This browser',
        rightMeta: `${openCount} tab${openCount === 1 ? '' : 's'}`,
        onClick: () => setActiveSession('live:open-now', openNow),
      })
    );
  }

  const recent = res.data.recentlyClosed;
  state.loadedSessions.set('live:recently-closed', { label: 'Recently Closed', session: recent });
  const recentCount =
    (recent.closedTabs?.length || 0) +
    (recent.closedWindows || []).reduce((sum, w) => sum + w.tabs.length, 0);

  els.liveList.append(
    createSourceButton({
      id: 'live:recently-closed',
      title: 'Recently Closed',
      leftMeta: 'This browser',
      rightMeta: `${recentCount} tab${recentCount === 1 ? '' : 's'}`,
      onClick: () => setActiveSession('live:recently-closed', recent),
    })
  );

  for (const [idx, dev] of (res.data.syncedDevices || []).entries()) {
    const count = (dev.session.windows || []).reduce((sum, w) => sum + w.tabs.length, 0);
    const id = `live:device:${idx}`;
    state.loadedSessions.set(id, { label: `${dev.deviceName} (Synced)`, session: dev.session });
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

  if (state.mozillaSession) {
    state.loadedSessions.set('live:mozilla-sync', { label: 'Mozilla Cloud Sync', session: state.mozillaSession });
    els.liveList.append(
      createSourceButton({
        id: 'live:mozilla-sync',
        title: 'Mozilla Cloud Sync',
        leftMeta: 'FxA Sync 1.5',
        rightMeta: `${state.mozillaSession.stats?.totalUrls ?? 0} tabs`,
        onClick: () => setActiveSession('live:mozilla-sync', state.mozillaSession),
      })
    );
  }
  refreshDiffSelectOptions();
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

els.dropZone.addEventListener('click', (e) => {
  if (e.target.closest('button, input, a')) return;
  els.fileInput.click();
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

els.customDirInput.addEventListener('keydown', async (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    await scanLocalProfiles(els.customDirInput.value.trim());
  }
});

els.refreshLiveBtn.addEventListener('click', async () => {
  await loadLiveSessions();
  showStatus('Refreshed live browser sessions.');
});

els.searchInput.addEventListener('input', () => {
  state.searchQuery = els.searchInput.value;
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    renderActiveSession();
  }, 120);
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

els.diffSelect.addEventListener('change', async () => {
  await applyDiffBaseline(els.diffSelect.value);
});

els.selectAllBtn.addEventListener('click', () => {
  const session = getDisplaySession();
  if (!session) return;
  for (const group of getAllGroups(session)) {
    for (const { tab, rowKey } of filterGroupTabsWithKeys(group)) {
      if (!isRestorableHttpUrl(tab.url)) continue;
      state.selectedTabs.set(rowKey, tab);
    }
  }
  for (const cb of els.windowsContainer.querySelectorAll('.tab-check')) {
    cb.checked = state.selectedTabs.has(cb.dataset.rowKey);
  }
  updateSelectionButtons();
});

els.clearSelectionBtn.addEventListener('click', () => {
  state.selectedTabs.clear();
  for (const cb of els.windowsContainer.querySelectorAll('.tab-check')) {
    cb.checked = false;
  }
  updateSelectionButtons();
});

els.restoreSelectedBtn.addEventListener('click', async () => {
  await restoreItems([...state.selectedTabs.values()], false);
});

els.restoreSelectedWinBtn.addEventListener('click', async () => {
  await restoreItems([...state.selectedTabs.values()], true);
});

els.copyUrlsBtn.addEventListener('click', async () => {
  const session = getDisplaySession();
  if (!session) return;
  let tabs = [...state.selectedTabs.values()];
  if (tabs.length === 0) {
    tabs = getAllGroups(session).flatMap((g) => filterGroupTabsWithKeys(g).map((e) => e.tab));
  }
  const { unique } = dedupeTabs(tabs);
  const urls = unique.map((t) => t.url).filter(Boolean);
  if (urls.length === 0) {
    showStatus('No URLs to copy.', true);
    return;
  }
  try {
    await navigator.clipboard.writeText(urls.join('\n'));
    showStatus(`Copied ${urls.length} URL${urls.length === 1 ? '' : 's'} to clipboard.`);
  } catch {
    showStatus('Could not copy URLs to clipboard.', true);
  }
});

els.exportMdBtn.addEventListener('click', () => {
  const session = getDisplaySession();
  if (!session) return;
  const md = sessionToMarkdown(session);
  downloadTextFile('sessionsync-export.md', md, 'text/markdown;charset=utf-8');
});

els.exportJsonBtn.addEventListener('click', () => {
  const session = getDisplaySession();
  if (!session) return;
  const json = JSON.stringify(session, null, 2);
  downloadTextFile('sessionsync-export.json', json, 'application/json;charset=utf-8');
});

if (els.fxaRedirectUri && chrome.identity?.getRedirectURL) {
  try {
    els.fxaRedirectUri.textContent = chrome.identity.getRedirectURL('fxa');
  } catch {
    els.fxaRedirectUri.textContent = 'chrome.identity unavailable';
  }
}

els.fxaOauthBtn?.addEventListener('click', async () => {
  const clientId = els.fxaClientId?.value.trim();
  if (!clientId) {
    showStatus('Enter a Mozilla FxA OAuth Client ID registered with the Extension Redirect URI.', true);
    return;
  }
  if (!chrome.identity?.launchWebAuthFlow) {
    showStatus('chrome.identity.launchWebAuthFlow is unavailable in this browser context.', true);
    return;
  }

  // Request optional host permissions synchronously during the click gesture
  if (chrome.permissions?.request) {
    try {
      const granted = await chrome.permissions.request({
        origins: [
          'https://*.services.mozilla.com/*',
          'https://oauth.accounts.firefox.com/*',
        ],
      });
      if (!granted) {
        showStatus('Permission for Mozilla Sync endpoints was denied.', true);
        return;
      }
    } catch (err) {
      showStatus(`Permission request failed: ${err.message}`, true);
      return;
    }
  }

  els.fxaOauthBtn.disabled = true;
  try {
    const redirectUri = chrome.identity.getRedirectURL('fxa');
    const oauthReq = await createFxaOAuthRequest({ clientId, redirectUri });
    showStatus('Opening Mozilla Account sign-in…');

    const responseUrl = await chrome.identity.launchWebAuthFlow({
      url: oauthReq.authUrl,
      interactive: true,
    });
    if (!responseUrl) {
      throw new Error('Mozilla sign-in returned no redirect URL.');
    }
    const parsed = new URL(responseUrl);
    if (parsed.searchParams.get('state') !== oauthReq.state) {
      throw new Error('OAuth state mismatch; aborted for safety.');
    }
    const code = parsed.searchParams.get('code');
    if (!code) {
      throw new Error(parsed.searchParams.get('error_description') || 'Missing OAuth authorization code.');
    }

    showStatus('Exchanging OAuth code and decrypting scoped keys locally…');
    const creds = await exchangeFxaCodeForSyncCredentials({
      clientId,
      code,
      codeVerifier: oauthReq.codeVerifier,
      redirectUri,
      privateKey: oauthReq.keyPair.privateKey,
    });

    const session = await fetchMozillaSyncedTabs(creds);
    state.mozillaSession = session;
    await loadLiveSessions();
    setActiveSession('live:mozilla-sync', session);
    showStatus(`Decrypted ${session.stats.totalUrls} synced tab(s) from ${session.windows.length} Firefox device(s).`);
  } catch (err) {
    showStatus(`Mozilla sign-in failed: ${err.message}`, true);
  } finally {
    els.fxaOauthBtn.disabled = false;
  }
});

els.mozillaSyncForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const accessToken = els.fxaToken.value.trim();
  const keyId = els.fxaKeyId.value.trim();
  const kSync = els.fxaKsync.value.trim();
  if (!accessToken || !keyId || !kSync) {
    showStatus('Enter FxA Access Token, X-KeyID, and kSync to fetch Mozilla Sync tabs.', true);
    return;
  }

  // Request optional host permission synchronously during the user submit gesture
  if (chrome.permissions?.request) {
    try {
      const granted = await chrome.permissions.request({
        origins: ['https://*.services.mozilla.com/*'],
      });
      if (!granted) {
        showStatus('Permission for *.services.mozilla.com was denied.', true);
        return;
      }
    } catch (err) {
      showStatus(`Permission request failed: ${err.message}`, true);
      return;
    }
  }

  els.fxaConnectBtn.disabled = true;
  try {
    showStatus('Fetching and decrypting Mozilla Cloud Sync tabs locally…');
    const session = await fetchMozillaSyncedTabs({ accessToken, keyId, kSync });
    state.mozillaSession = session;
    await loadLiveSessions();
    setActiveSession('live:mozilla-sync', session);
    showStatus(`Decrypted ${session.stats.totalUrls} synced tab(s) from ${session.windows.length} Firefox device(s).`);
  } catch (err) {
    showStatus(`Mozilla Sync failed: ${err.message}`, true);
  } finally {
    els.fxaConnectBtn.disabled = false;
  }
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
    copyBtn.append(...createCopyButtonIcons(13));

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
document.addEventListener('keydown', (e) => {
  if (
    e.key === '/' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement)
  ) {
    e.preventDefault();
    els.searchInput.focus();
  } else if (e.key === 'Escape' && document.activeElement === els.searchInput && els.searchInput.value) {
    els.searchInput.value = '';
    state.searchQuery = '';
    renderActiveSession();
  }
});

initThemeToggle();
renderStartPaths(detectClientOs());

(async () => {
  await Promise.all([loadLiveSessions(), scanLocalProfiles()]);
})();
