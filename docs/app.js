import { parseSessionBuffer, sessionToMarkdown } from './parsers/index.js';
import { TARGET_START_PATHS, detectClientOs } from './parsers/paths.js';

let currentSession = null;
let selectedOs = detectClientOs();
let lastCopyMessage = '';
const copyTimers = new WeakMap();

const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const browseBtn = document.getElementById('browse-btn');
const statusMsg = document.getElementById('status-msg');
const controls = document.getElementById('inspector-controls');
const searchInput = document.getElementById('search-input');
const exportMdBtn = document.getElementById('export-md-btn');
const exportJsonBtn = document.getElementById('export-json-btn');
const results = document.getElementById('results');
const startPathsHint = document.getElementById('start-paths-hint');
const startPathsList = document.getElementById('start-paths-list');
const osButtons = document.querySelectorAll('.os-btn');

const COPY_SVG = '<svg class="icon-copy" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_SVG = '<svg class="icon-check" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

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
    copyBtn.innerHTML = COPY_SVG + CHECK_SVG;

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

function render() {
  results.textContent = '';
  if (!currentSession) return;

  const q = searchInput.value.trim().toLowerCase();
  const groups = getGroups(currentSession);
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

    for (const tab of tabs) {
      const li = document.createElement('li');
      li.className = 'tab-row';

      const title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = tab.title || tab.url;

      const link = document.createElement('a');
      link.className = 'tab-url';
      link.textContent = tab.url;
      if (/^(https?|ftp):/i.test(tab.url)) {
        link.href = tab.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }

      li.append(title, link);
      ul.append(li);
    }

    details.append(summary, ul);
    results.append(details);
  }

  if (shown === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = q ? 'No tabs match your search.' : 'No tabs found in this file.';
    results.append(p);
  }
}

async function loadFile(file) {
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    currentSession = parseSessionBuffer(new Uint8Array(buf), { sourceName: file.name });
    controls.hidden = false;
    searchInput.value = '';
    const warn = currentSession.warnings?.length ? ` Note: ${currentSession.warnings.join(' ')}` : '';
    setStatus(
      `Parsed ${file.name} (${currentSession.format}) — ${currentSession.stats.totalUrls} tab(s) across ${currentSession.stats.windows} window(s).${warn}`
    );
    render();
  } catch (err) {
    currentSession = null;
    controls.hidden = true;
    results.textContent = '';
    setStatus(`Could not parse ${file.name}: ${err.message}`, true);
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

browseBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  fileInput.click();
});
dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  await loadFile(e.dataTransfer?.files?.[0]);
});
fileInput.addEventListener('change', async () => {
  await loadFile(fileInput.files?.[0]);
  fileInput.value = '';
});
searchInput.addEventListener('input', render);
exportMdBtn.addEventListener('click', () => {
  if (!currentSession) return;
  downloadFile('sessionsync-export.md', sessionToMarkdown(currentSession), 'text/markdown;charset=utf-8');
});
exportJsonBtn.addEventListener('click', () => {
  if (!currentSession) return;
  downloadFile('sessionsync-export.json', JSON.stringify(currentSession, null, 2), 'application/json;charset=utf-8');
});
