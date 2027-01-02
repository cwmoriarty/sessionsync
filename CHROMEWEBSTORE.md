# Chrome Web Store Listing — SessionSync

> Last Updated: 2027-01-01

## Store Listing

**Extension Name**
SessionSync

**Short Description**
Inspect and recover lost tabs, windows, and tab groups from local browser profiles, backup files, and synced devices.

**Detailed Description**
SessionSync helps you view, search, compare, and recover lost browser tabs, windows, and tab groups after crashes, profile resets, or device migrations.

Key features:
Drop copied session and backup files from Chrome, Brave, Edge, Arc, Vivaldi, Firefox, or Safari directly into the viewer to browse every open and closed window—including fallback recovery from Chrome History and Firefox places.sqlite databases if session files were rotated away.
Compare any backup against your currently open browser tabs—or another backup file—to show only the tabs that went missing and restore them without creating duplicates.
Restore single tabs, selected tabs, or full windows while preserving pinned tabs and Chrome tab group names and colors.
Browse recently closed tabs, closed windows, and synced devices from your current browser.
Connect the optional read-only local profile scanner on macOS, Linux, or Windows (available as a zero-Node standalone binary or via Homebrew) to automatically discover session files across installed browsers.
Optionally sign in with Mozilla Account OAuth to fetch and decrypt synced Firefox tabs locally on your device.
Export any recovered session or diff list to Markdown or JSON.

How to use it:
1. Click the SessionSync toolbar icon to open the full-page recovery viewer.
2. Drop a backup file (Firefox sessionstore.jsonlz4 or places.sqlite, Chrome Session_* / Tabs_* or History, Safari LastSession.plist / RecentlyClosedTabs.plist / CloudTabs.db), pick a live/synced session, or install the optional local helper to scan browser profiles on your computer.
3. Search, compare against your currently open tabs, and click Restore Window or Restore Selected to reopen what you need.

Privacy:
SessionSync runs locally on your computer. It has no analytics, no tracking, and no third-party servers. Optional Mozilla Sync access is requested only if you choose to fetch synced Firefox tabs, and all decryption happens directly in your browser.

Support and source code:
https://github.com/cwmoriarty/sessionsync

**Category**
Productivity

**Single Purpose**
Inspect, compare, and recover browser tabs, windows, and tab groups from local profiles, backup files, and synced sessions.

**Primary Language**
English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `extension/icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-1-viewer.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-2-diff.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-3-paths.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 PNG | ✅ Ready | `store-assets/promo-tile-440x280.png` |

### Screenshot Notes
All screenshots were captured directly from the extension viewer using clean public sample URLs (`sessionsync.app`, `github.com`, `developer.mozilla.org`, `milkweed.app`, `sqlite.org`). Regenerate anytime with `npm run build:store-assets`.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `tabs` | permissions | Reads currently open tab titles and URLs so users can compare a backup against open tabs to find missing tabs, and opens restored tabs when the user clicks Open or Restore. |
| `tabGroups` | permissions | Recreates Chrome tab group names, colors, and collapsed states when restoring a Chrome session window that contained grouped tabs. |
| `sessions` | permissions | Displays recently closed tabs, closed windows, and synced device tabs inside the viewer so users can search and restore them. |
| `nativeMessaging` | permissions | Communicates locally over standard I/O with the optional read-only SessionSync helper installed by the user to discover local browser profile files on macOS, Linux, and Windows. |
| `identity` | permissions | Launches the optional Mozilla Account OAuth sign-in flow (`launchWebAuthFlow`) only when the user clicks "Sign in with Mozilla" to fetch their synced Firefox tabs. |
| `https://*.services.mozilla.com/*` | optional_host_permissions | Requested only when the user explicitly triggers Mozilla Cloud Sync to fetch their encrypted Firefox Sync tabs directly from Mozilla's servers for local decryption. |
| `https://oauth.accounts.firefox.com/*` | optional_host_permissions | Requested only when the user clicks "Sign in with Mozilla" to complete the PKCE OAuth token exchange directly with Mozilla. |

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

SessionSync processes all session files, open tabs, and optional Mozilla Sync data strictly locally on the user's device. No data is collected by or transmitted to the developer or any third party.

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL**
https://sessionsync.app/privacy.html

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name**: cwmoriarty
**Contact Email**: cwm@cwmoriarty.com
**Support URL**: https://github.com/cwmoriarty/sessionsync/issues
**Homepage URL**: https://sessionsync.app

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 0.4.0 | 2027-01-01 | Added modern macOS Safari SafariTabs.db (open windows and Tab Groups), Safari container CloudTabs.db discovery, Safari History.db fallback recovery, Chrome SNSS navigation pruning (cmd 16/17), expandable back/forward tab history stacks, per-window tri-state checkboxes, one-click Copy URLs, keyboard search shortcuts, and upper-right light/dark theme toggle. | Ready for upload |
| 0.3.3 | 2026-12-26 | Added live open-tab inspection and export with Tab Groups, evergreen Homebrew opt paths across upgrades, browser-aware native host registration without creating folders for uninstalled browsers, tilde/env path expansion in custom scans, multi-file drop diffing on sessionsync.app, and WCAG keyboard/focus/rem accessibility hardening. | Superseded |
| 0.3.2 | 2026-12-20 | Fixed Linux CI XDG_CONFIG_HOME isolation, enforced file magic validation in Go native host, added Node/Go sessionsync-host CLI parity, hardened SQLite cell bounds and JSON group color sanitization, and fixed multi-file drop diff registration. | Superseded |
| 0.3.1 | 2026-12-19 | Security & quality audit: strict Native Messaging file/symlink allowlist, parser bounds hardening, Firefox 137+ native Tab Groups, zero-innerHTML AMO compliance, resilient Mozilla Sync decryption, and mobile sidebar layout fix. | Superseded |
| 0.3.0 | 2026-12-19 | Added Chrome History & Firefox places.sqlite fallback parsers, modern macOS Safari RecentlyClosedTabs.plist support, Mozilla Account OAuth PKCE flow, zero-Node Go standalone helper binaries, and store screenshots/promo tile. | Superseded |
| 0.2.0 | 2026-12-16 | Added Safari (LastSession.plist, CloudTabs.db) parsing, Chrome Tab Groups recovery, session diff & deduplication, optional Mozilla Cloud Sync, and dual Chrome/Firefox packaging. | Superseded |
| 0.1.0 | 2026-12-14 | Initial release with Firefox mozLz4, Chrome SNSS, live sessions, and cross-platform local profile scanner. | Superseded |

## Review Notes

### Submission Steps
1. Build packages with `npm run build` (outputs `dist/sessionsync-chrome-v0.4.0.zip` and `dist/sessionsync-firefox-v0.4.0.xpi`).
2. Upload `dist/sessionsync-chrome-v0.4.0.zip` plus `store-assets/*.png` to the Chrome Web Store Developer Dashboard using the copy and justifications above.
3. Upload `dist/sessionsync-firefox-v0.4.0.xpi` to Firefox AMO (`addons.mozilla.org`).
4. After CWS publishes the extension, copy the permanent store-assigned extension ID into `DEFAULT_CHROME_ID` in `bin/sessionsync.js`, `cmd/sessionsync-host/main.go`, `native-host/install.sh`, and `native-host/install.ps1` so users do not need to pass `--chrome-id`.
