import { parseSessionBuffer, sessionToMarkdown } from './parsers/index.js';

let currentSession = null;

const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const browseBtn = document.getElementById('browse-btn');
const statusMsg = document.getElementById('status-msg');
const controls = document.getElementById('inspector-controls');
const searchInput = document.getElementById('search-input');
const exportMdBtn = document.getElementById('export-md-btn');
const exportJsonBtn = document.getElementById('export-json-btn');
const results = document.getElementById('results');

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
