/**
 * Session diffing and deduplication utilities.
 * Compares a source snapshot (e.g. older backup) against a baseline (e.g. current live tabs
 * or newer backup) to find lost/missing tabs without restoring duplicates.
 */

export function normalizeUrlKey(rawUrl, { ignoreHash = true, ignoreTrailingSlash = true } = {}) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (ignoreHash) u.hash = '';
    if (ignoreTrailingSlash && u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.toString();
  } catch {
    return trimmed;
  }
}

export function flattenSessionTabs(session, { includeClosed = true } = {}) {
  const tabs = [];
  if (!session) return tabs;

  for (const [wIdx, win] of (session.windows || []).entries()) {
    const winKey = win.id || `open-win-${wIdx}`;
    for (const tab of win.tabs || []) {
      if (tab?.url) tabs.push({ ...tab, _windowKey: winKey, _windowTitle: win.title, _section: 'open' });
    }
  }
  if (includeClosed) {
    for (const [wIdx, win] of (session.closedWindows || []).entries()) {
      const winKey = win.id || `closed-win-${wIdx}`;
      for (const tab of win.tabs || []) {
        if (tab?.url) tabs.push({ ...tab, _windowKey: winKey, _windowTitle: win.title, _section: 'closedWindow' });
      }
    }
    for (const tab of session.closedTabs || []) {
      if (tab?.url) {
        tabs.push({
          ...tab,
          _windowKey: 'recently-closed-tabs',
          _windowTitle: 'Recently Closed Tabs',
          _section: 'closedTab',
        });
      }
    }
  }
  return tabs;
}

/**
 * Deduplicate an array of tab objects by normalized URL while preserving first occurrence order.
 */
export function dedupeTabs(tabs, options = {}) {
  const seen = new Set();
  const unique = [];
  let duplicatesRemoved = 0;

  for (const tab of tabs || []) {
    const key = normalizeUrlKey(tab?.url, options);
    if (!key) continue;
    if (seen.has(key)) {
      duplicatesRemoved++;
      continue;
    }
    seen.add(key);
    unique.push(tab);
  }

  return { unique, duplicatesRemoved };
}

/**
 * Compare a source session (e.g., backup) against a baseline session (e.g., current open tabs).
 * Returns missingTabs (in source, absent from baseline), addedTabs (in baseline, absent from source),
 * sharedTabs (in both), and a normalized SessionSync object representing only the missing tabs
 * grouped by their original windows.
 */
export function diffSessions(sourceSession, baselineSession, options = {}) {
  const { includeClosedInSource = true, includeClosedInBaseline = false, ignoreHash = true, ignoreTrailingSlash = true } = options;
  const normOpts = { ignoreHash, ignoreTrailingSlash };

  const sourceTabs = flattenSessionTabs(sourceSession, { includeClosed: includeClosedInSource });
  const baselineTabs = flattenSessionTabs(baselineSession, { includeClosed: includeClosedInBaseline });

  const baselineKeys = new Set(baselineTabs.map((t) => normalizeUrlKey(t.url, normOpts)).filter(Boolean));
  const sourceKeys = new Set(sourceTabs.map((t) => normalizeUrlKey(t.url, normOpts)).filter(Boolean));

  const missingRaw = [];
  const sharedRaw = [];
  for (const tab of sourceTabs) {
    const key = normalizeUrlKey(tab.url, normOpts);
    if (!key) continue;
    if (baselineKeys.has(key)) {
      sharedRaw.push(tab);
    } else {
      missingRaw.push(tab);
    }
  }

  const addedRaw = [];
  for (const tab of baselineTabs) {
    const key = normalizeUrlKey(tab.url, normOpts);
    if (!key) continue;
    if (!sourceKeys.has(key)) {
      addedRaw.push(tab);
    }
  }

  const { unique: missingTabs, duplicatesRemoved: missingDuplicates } = dedupeTabs(missingRaw, normOpts);
  const { unique: addedTabs } = dedupeTabs(addedRaw, normOpts);
  const { unique: sharedTabs } = dedupeTabs(sharedRaw, normOpts);

  // Build a grouped window view of only the missing tabs (preserving distinct original windows even if titles match)
  const windowsByKey = new Map();
  for (const tab of missingTabs) {
    const winTitle = tab._windowTitle || 'Recovered Tabs';
    const winKey = tab._windowKey || winTitle;
    if (!windowsByKey.has(winKey)) {
      windowsByKey.set(winKey, { title: winTitle, tabs: [] });
    }
    const { _windowKey, _windowTitle, _section, ...cleanTab } = tab;
    windowsByKey.get(winKey).tabs.push(cleanTab);
  }

  const missingWindows = [...windowsByKey.values()].map(({ title, tabs }, idx) => ({
    id: `diff-win-${idx + 1}`,
    title,
    tabs,
  }));

  return {
    sourceName: sourceSession?.sourceName || 'Source',
    baselineName: baselineSession?.sourceName || 'Baseline',
    missingTabs,
    addedTabs,
    sharedTabs,
    missingDuplicates,
    missingSession: {
      format: 'diff',
      browserHint: 'Diff',
      sourceName: `Missing from ${baselineSession?.sourceName || 'Baseline'} (in ${sourceSession?.sourceName || 'Backup'})`,
      timestamp: Date.now(),
      windows: missingWindows,
      closedWindows: [],
      closedTabs: [],
      warnings: [],
      stats: {
        windows: missingWindows.length,
        tabs: missingTabs.length,
        closedWindows: 0,
        closedTabs: 0,
        totalUrls: missingTabs.length,
      },
    },
  };
}
