import { parseSessionBuffer, sessionToMarkdown, diffSessions, dedupeTabs } from './parsers/index.js';
import { TARGET_START_PATHS, detectClientOs } from './parsers/paths.js';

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

let currentSession = null;
let diffResult = null;
let selectedOs = detectClientOs();
let lastCopyMessage = '';
let searchDebounceTimer = null;
const copyTimers = new WeakMap();

const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const browseBtn = document.getElementById('browse-btn');
const statusMsg = document.getElementById('status-msg');
const controls = document.getElementById('inspector-controls');
const searchInput = document.getElementById('search-input');
const diffFileInput = document.getElementById('diff-file-input');
const diffFileBtn = document.getElementById('diff-file-btn');
const clearDiffBtn = document.getElementById('clear-diff-btn');
const copyUrlsBtn = document.getElementById('copy-urls-btn');
const exportMdBtn = document.getElementById('export-md-btn');
const exportJsonBtn = document.getElementById('export-json-btn');
const themeToggleBtn = document.getElementById('theme-toggle-btn');
const results = document.getElementById('results');
const startPathsHint = document.getElementById('start-paths-hint');
const startPathsList = document.getElementById('start-paths-list');
const osButtons = document.querySelectorAll('.os-btn');

function createCopyButtonIcons(size = 15) {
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

function legacyCopy(text) {
  const previousFocus = document.activeElement;
  const field = Object.assign(document.createElement('textarea'), { value: text });
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

async function copyTargetText(button, target) {
  const text = target.matches('input, textarea') ? target.value : target.innerText.trim();
  if (!text) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else if (!legacyCopy(text)) {
      throw new Error('Copy failed');
    }
    reportCopy(button, true);
  } catch {
    const ok = legacyCopy(text);
    reportCopy(button, ok);
  }
}

// Register exactly one copy path: native Invoker Commands when supported, click fallback otherwise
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
  selectedOs = TARGET_START_PATHS[osKey] ? osKey : 'darwin';
  const spec = TARGET_START_PATHS[selectedOs];

  for (const btn of osButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.os === selectedOs));
  }

  startPathsHint.textContent = spec.shortcut;
  startPathsList.textContent = '';

  for (const item of spec.paths) {
    const li = document.createElement('li');
    li.className = 'path-row';

    const browserCol = document.createElement('div');
    browserCol.className = 'path-browser';
    const strong = document.createElement('strong');
    strong.textContent = item.browser;
    const note = document.createElement('span');
    note.textContent = item.note;
    browserCol.append(strong, note);

    const code = document.createElement('code');
    code.className = 'path-value';
    code.id = `start-path-${item.id}`;
    code.textContent = item.path;

    const copyWrap = document.createElement('span');
    copyWrap.className = 'copy';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'copy-button';
    copyBtn.setAttribute('command', '--copy');
    copyBtn.setAttribute('commandfor', code.id);
    copyBtn.setAttribute('aria-label', `Copy ${item.browser} (${item.note}) path`);
    copyBtn.append(...createCopyButtonIcons(15));

    const tip = document.createElement('span');
    tip.className = 'copy-tip';
    tip.setAttribute('role', 'status');

    copyWrap.append(copyBtn, tip);
    li.append(browserCol, code, copyWrap);
    startPathsList.append(li);
  }
}

for (const btn of osButtons) {
  btn.addEventListener('click', () => renderStartPaths(btn.dataset.os));
}
renderStartPaths(selectedOs);

function setStatus(text, isError = false) {
  statusMsg.textContent = text;
  statusMsg.classList.toggle('error', isError);
  statusMsg.hidden = false;
}

function getGroups(session) {
  const groups = [];
  for (const win of session.windows || []) {
    groups.push({ title: win.title, tabs: win.tabs || [] });
  }
  for (const win of session.closedWindows || []) {
    groups.push({ title: win.title, tabs: win.tabs || [] });
  }
  if ((session.closedTabs || []).length > 0) {
    groups.push({ title: 'Recently Closed Tabs', tabs: session.closedTabs });
  }
  return groups;
}

function getDisplaySession() {
  return diffResult ? diffResult.missingSession : currentSession;
}

function render() {
  results.textContent = '';
  const active = getDisplaySession();
  if (!active) return;

  const q = searchInput.value.trim().toLowerCase();
  const groups = getGroups(active);
  const frag = document.createDocumentFragment();
  let shown = 0;

  for (const group of groups) {
    const tabs = q
      ? group.tabs.filter(
          (t) =>
            (t.title || '').toLowerCase().includes(q) ||
            (t.url || '').toLowerCase().includes(q)
        )
      : group.tabs;
    if (tabs.length === 0) continue;
    shown += tabs.length;

    const details = document.createElement('details');
    details.className = 'window-card';
    details.open = true;

    const summary = document.createElement('summary');
    const label = document.createElement('span');
    label.className = 'summary-label';
    label.textContent = group.title;

    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = `${tabs.length} tab${tabs.length === 1 ? '' : 's'}`;

    summary.append(label, badge);

    const ul = document.createElement('ul');
    ul.className = 'tab-list';
    ul.setAttribute('role', 'list');
    const ulFrag = document.createDocumentFragment();

    for (const tab of tabs) {
      const li = document.createElement('li');
      li.className = 'tab-row';

      const title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = tab.title || tab.url;
      if (tab.pinned) {
        const pin = document.createElement('span');
        pin.className = 'pin-tag';
        pin.textContent = 'Pinned';
        title.append(pin);
      }
      if (tab.group) {
        const pill = document.createElement('span');
        const safeColor = SAFE_GROUP_COLORS.has(tab.group.color) ? tab.group.color : 'grey';
        pill.className = `group-pill group-color-${safeColor}`;
        pill.textContent = tab.group.title || 'Group';
        title.append(pill);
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
        title.append(histBtn);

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

      const link = document.createElement('a');
      link.className = 'tab-url';
      link.textContent = tab.url;
      if (/^(https?|ftp):/i.test(tab.url)) {
        link.href = tab.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }

      li.append(title, link);
      if (historyStack) li.append(historyStack);
      ulFrag.append(li);
    }

    ul.append(ulFrag);
    details.append(summary, ul);
    frag.append(details);
  }
  results.append(frag);

  if (shown === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = q
      ? 'No tabs match your search.'
      : diffResult
        ? 'No missing tabs — every tab in this file is already in the comparison file.'
        : 'No tabs found in this file.';
    results.append(p);
  }
}

async function loadFile(file) {
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    currentSession = parseSessionBuffer(new Uint8Array(buf), { sourceName: file.name });
    diffResult = null;
    clearDiffBtn.hidden = true;
    controls.hidden = false;
    searchInput.value = '';
    const warn = currentSession.warnings?.length ? ` Note: ${currentSession.warnings.join(' ')}` : '';
    setStatus(
      `Parsed ${file.name} (${currentSession.format}) — ${currentSession.stats.totalUrls} tab(s) across ${currentSession.stats.windows} window(s).${warn}`
    );
    render();
  } catch (err) {
    currentSession = null;
    diffResult = null;
    clearDiffBtn.hidden = true;
    controls.hidden = true;
    results.textContent = '';
    setStatus(`Could not parse ${file.name}: ${err.message}`, true);
  }
}

async function loadDiffBaselineFile(file) {
  if (!file || !currentSession) return;
  try {
    const buf = await file.arrayBuffer();
    const baseline = parseSessionBuffer(new Uint8Array(buf), { sourceName: file.name });
    diffResult = diffSessions(currentSession, baseline);
    clearDiffBtn.hidden = false;
    const dupNote = diffResult.missingDuplicates > 0 ? `, ${diffResult.missingDuplicates} duplicate(s) removed` : '';
    setStatus(
      `Diff complete: ${diffResult.missingTabs.length} missing tab(s) from ${currentSession.sourceName} not in ${baseline.sourceName} (${diffResult.sharedTabs.length} shared${dupNote}).`
    );
    render();
  } catch (err) {
    setStatus(`Could not parse comparison file ${file.name}: ${err.message}`, true);
  }
}

function downloadFile(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function handleSelectedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  await loadFile(files[0]);
  if (files.length >= 2 && currentSession) {
    await loadDiffBaselineFile(files[1]);
  }
}

browseBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  fileInput.click();
});
dropZone.addEventListener('click', (e) => {
  if (e.target.closest('button, input, a')) return;
  fileInput.click();
});
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  await handleSelectedFiles(e.dataTransfer?.files);
});
fileInput.addEventListener('change', async () => {
  await handleSelectedFiles(fileInput.files);
  fileInput.value = '';
});
searchInput.addEventListener('input', () => {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(render, 120);
});
diffFileBtn.addEventListener('click', () => diffFileInput.click());
diffFileInput.addEventListener('change', async () => {
  await loadDiffBaselineFile(diffFileInput.files?.[0]);
  diffFileInput.value = '';
});
clearDiffBtn.addEventListener('click', () => {
  diffResult = null;
  clearDiffBtn.hidden = true;
  if (currentSession) {
    setStatus(
      `Showing all ${currentSession.stats.totalUrls} tab(s) from ${currentSession.sourceName}.`
    );
  }
  render();
});
copyUrlsBtn?.addEventListener('click', async () => {
  const active = getDisplaySession();
  if (!active) return;
  const q = searchInput.value.trim().toLowerCase();
  const visibleTabs = getGroups(active).flatMap((g) =>
    q
      ? g.tabs.filter(
          (t) =>
            (t.title || '').toLowerCase().includes(q) ||
            (t.url || '').toLowerCase().includes(q)
        )
      : g.tabs
  );
  const { unique } = dedupeTabs(visibleTabs);
  const urls = unique.map((t) => t.url).filter(Boolean);
  if (urls.length === 0) {
    setStatus('No visible URLs to copy.', true);
    return;
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(urls.join('\n'));
    } else if (!legacyCopy(urls.join('\n'))) {
      throw new Error('Copy failed');
    }
    setStatus(`Copied ${urls.length} URL${urls.length === 1 ? '' : 's'} to clipboard.`);
  } catch {
    setStatus('Could not copy URLs to clipboard.', true);
  }
});

exportMdBtn.addEventListener('click', () => {
  const active = getDisplaySession();
  if (!active) return;
  downloadFile('sessionsync-export.md', sessionToMarkdown(active), 'text/markdown;charset=utf-8');
});
exportJsonBtn.addEventListener('click', () => {
  const active = getDisplaySession();
  if (!active) return;
  downloadFile('sessionsync-export.json', JSON.stringify(active, null, 2), 'application/json;charset=utf-8');
});

function getEffectiveTheme() {
  const saved = document.documentElement.dataset.theme;
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function syncThemeToggleButton() {
  if (!themeToggleBtn) return;
  const next = getEffectiveTheme() === 'dark' ? 'light' : 'dark';
  const label = `Switch to ${next} mode`;
  themeToggleBtn.setAttribute('aria-label', label);
  themeToggleBtn.title = label;
}

try {
  const stored = localStorage.getItem('sessionsync-theme');
  if (stored === 'light' || stored === 'dark') {
    document.documentElement.dataset.theme = stored;
  }
} catch {
  // ignore storage errors
}
syncThemeToggleButton();
themeToggleBtn?.addEventListener('click', () => {
  const next = getEffectiveTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('sessionsync-theme', next);
  } catch {
    // ignore storage errors
  }
  syncThemeToggleButton();
});

document.addEventListener('keydown', (e) => {
  if (
    e.key === '/' &&
    !controls.hidden &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
  ) {
    e.preventDefault();
    searchInput.focus();
  } else if (e.key === 'Escape' && document.activeElement === searchInput && searchInput.value) {
    searchInput.value = '';
    render();
  }
});
