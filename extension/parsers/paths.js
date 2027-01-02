/**
 * Target start paths users can copy and paste into a browser Open File dialog
 * to jump straight to local browser session files on macOS, Windows, or Linux.
 */

export const TARGET_START_PATHS = {
  darwin: {
    label: 'macOS',
    shortcut: 'In the file picker, press ⌘⇧G and paste a folder path.',
    paths: [
      {
        id: 'mac-chrome-default',
        browser: 'Google Chrome',
        note: 'Default profile',
        path: '~/Library/Application Support/Google/Chrome/Default/Sessions',
      },
      {
        id: 'mac-chrome-all',
        browser: 'Google Chrome',
        note: 'All profiles',
        path: '~/Library/Application Support/Google/Chrome',
      },
      {
        id: 'mac-safari-tabs',
        browser: 'Safari',
        note: 'SafariTabs.db and CloudTabs.db',
        path: '~/Library/Containers/com.apple.Safari/Data/Library/Safari',
      },
      {
        id: 'mac-safari',
        browser: 'Safari',
        note: 'RecentlyClosedTabs.plist and History.db',
        path: '~/Library/Safari',
      },
      {
        id: 'mac-firefox',
        browser: 'Firefox',
        note: 'Profiles (open sessionstore-backups/)',
        path: '~/Library/Application Support/Firefox/Profiles',
      },
      {
        id: 'mac-brave',
        browser: 'Brave',
        note: 'Default profile',
        path: '~/Library/Application Support/BraveSoftware/Brave-Browser/Default/Sessions',
      },
      {
        id: 'mac-edge',
        browser: 'Microsoft Edge',
        note: 'Default profile',
        path: '~/Library/Application Support/Microsoft Edge/Default/Sessions',
      },
      {
        id: 'mac-arc',
        browser: 'Arc',
        note: 'Default profile',
        path: '~/Library/Application Support/Arc/User Data/Default/Sessions',
      },
      {
        id: 'mac-vivaldi',
        browser: 'Vivaldi',
        note: 'Default profile',
        path: '~/Library/Application Support/Vivaldi/Default/Sessions',
      },
      {
        id: 'mac-chromium',
        browser: 'Chromium',
        note: 'Default profile',
        path: '~/Library/Application Support/Chromium/Default/Sessions',
      },
      {
        id: 'mac-zen',
        browser: 'Zen Browser',
        note: 'Profiles',
        path: '~/Library/Application Support/zen/Profiles',
      },
    ],
  },
  win32: {
    label: 'Windows',
    shortcut: 'In the Open dialog, paste a path into the File name or address bar and press Enter.',
    paths: [
      {
        id: 'win-chrome-default',
        browser: 'Google Chrome',
        note: 'Default profile',
        path: '%LOCALAPPDATA%\\Google\\Chrome\\User Data\\Default\\Sessions',
      },
      {
        id: 'win-chrome-all',
        browser: 'Google Chrome',
        note: 'All profiles',
        path: '%LOCALAPPDATA%\\Google\\Chrome\\User Data',
      },
      {
        id: 'win-firefox',
        browser: 'Firefox',
        note: 'Profiles (open sessionstore-backups\\)',
        path: '%APPDATA%\\Mozilla\\Firefox\\Profiles',
      },
      {
        id: 'win-edge',
        browser: 'Microsoft Edge',
        note: 'Default profile',
        path: '%LOCALAPPDATA%\\Microsoft\\Edge\\User Data\\Default\\Sessions',
      },
      {
        id: 'win-brave',
        browser: 'Brave',
        note: 'Default profile',
        path: '%LOCALAPPDATA%\\BraveSoftware\\Brave-Browser\\User Data\\Default\\Sessions',
      },
      {
        id: 'win-vivaldi',
        browser: 'Vivaldi',
        note: 'Default profile',
        path: '%LOCALAPPDATA%\\Vivaldi\\User Data\\Default\\Sessions',
      },
      {
        id: 'win-chromium',
        browser: 'Chromium',
        note: 'Default profile',
        path: '%LOCALAPPDATA%\\Chromium\\User Data\\Default\\Sessions',
      },
    ],
  },
  linux: {
    label: 'Linux',
    shortcut: 'In the Open dialog, press Ctrl+L and paste a folder path.',
    paths: [
      {
        id: 'lin-chrome-default',
        browser: 'Google Chrome',
        note: 'Default profile',
        path: '~/.config/google-chrome/Default/Sessions',
      },
      {
        id: 'lin-chrome-all',
        browser: 'Google Chrome',
        note: 'All profiles',
        path: '~/.config/google-chrome',
      },
      {
        id: 'lin-firefox',
        browser: 'Firefox',
        note: 'Profiles (open sessionstore-backups/)',
        path: '~/.mozilla/firefox',
      },
      {
        id: 'lin-firefox-snap',
        browser: 'Firefox (Snap)',
        note: 'Profiles',
        path: '~/snap/firefox/common/.mozilla/firefox',
      },
      {
        id: 'lin-firefox-flatpak',
        browser: 'Firefox (Flatpak)',
        note: 'Profiles',
        path: '~/.var/app/org.mozilla.firefox/.mozilla/firefox',
      },
      {
        id: 'lin-chromium',
        browser: 'Chromium',
        note: 'Default profile',
        path: '~/.config/chromium/Default/Sessions',
      },
      {
        id: 'lin-brave',
        browser: 'Brave',
        note: 'Default profile',
        path: '~/.config/BraveSoftware/Brave-Browser/Default/Sessions',
      },
      {
        id: 'lin-edge',
        browser: 'Microsoft Edge',
        note: 'Default profile',
        path: '~/.config/microsoft-edge/Default/Sessions',
      },
      {
        id: 'lin-vivaldi',
        browser: 'Vivaldi',
        note: 'Default profile',
        path: '~/.config/vivaldi/Default/Sessions',
      },
    ],
  },
};

export function detectClientOs(nav = typeof navigator !== 'undefined' ? navigator : null) {
  const raw = (
    nav?.userAgentData?.platform ||
    nav?.platform ||
    nav?.userAgent ||
    ''
  ).toLowerCase();
  if (raw.includes('win')) return 'win32';
  if (raw.includes('mac') || raw.includes('darwin')) return 'darwin';
  return 'linux';
}
