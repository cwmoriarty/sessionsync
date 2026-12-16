# Chrome Web Store Listing — SessionSync

> Last Updated: 2026-12-16

## Store Listing

**Extension Name**
SessionSync

**Short Description**
Inspect and recover lost tabs, windows, and tab groups from local browser profiles, backup files, and synced devices.

**Detailed Description**
SessionSync helps you view, search, compare, and recover lost browser tabs, windows, and tab groups after crashes, profile resets, or device migrations.

Key features:
Drop copied session and backup files from Chrome, Brave, Edge, Arc, Vivaldi, Firefox, or Safari directly into the viewer to browse every open and closed window.
Compare any backup against your currently open browser tabs—or another backup file—to show only the tabs that went missing and restore them without creating duplicates.
Restore single tabs, selected tabs, or full windows while preserving pinned tabs and Chrome tab group names and colors.
Browse recently closed tabs, closed windows, and synced devices from your current browser.
Connect the optional read-only local profile scanner on macOS, Linux, or Windows to automatically discover session files across installed browsers.
Optionally connect Mozilla Sync to view and decrypt synced Firefox tabs locally on your device.
Export any recovered session or diff list to Markdown or JSON.

How to use it:
1. Click the SessionSync toolbar icon to open the full-page recovery viewer.
2. Drop a backup file (such as Firefox sessionstore.jsonlz4, Chrome Session_* / Tabs_*, or Safari LastSession.plist / CloudTabs.db), pick a live/synced session, or install the optional local helper to scan browser profiles on your computer.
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
| Screenshot 1 [REQUIRED] | 1280×800 | ⬜ Not created | Full-page viewer showing recovered windows, tab group pills, and search filter |
| Screenshot 2 [RECOMMENDED] | 1280×800 | ⬜ Not created | Diff mode comparing a backup file against currently open tabs |
| Screenshot 3 [RECOMMENDED] | 1280×800 | ⬜ Not created | Local Profiles sidebar with Target Start Paths drawer expanded |
| Small Promo Tile [RECOMMENDED] | 440×280 | ⬜ Not created | Clean dark/light card with SessionSync icon and tagline |

### Screenshot Notes
Capture screenshots with sample public URLs (e.g. sessionsync.app, github.com, developer.mozilla.org) so no personal browsing history appears in store assets.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `tabs` | permissions | Reads currently open tab titles and URLs so users can compare a backup against open tabs to find missing tabs, and opens restored tabs when the user clicks Open or Restore. |
| `tabGroups` | permissions | Recreates Chrome tab group names, colors, and collapsed states when restoring a Chrome session window that contained grouped tabs. |
| `sessions` | permissions | Displays recently closed tabs, closed windows, and synced device tabs inside the viewer so users can search and restore them. |
| `nativeMessaging` | permissions | Communicates locally over standard I/O with the optional read-only SessionSync helper installed by the user to discover local browser profile files on macOS, Linux, and Windows. |
| `https://*.services.mozilla.com/*` | optional_host_permissions | Requested only when the user explicitly submits the optional Mozilla Cloud Sync form to fetch their encrypted Firefox Sync tabs directly from Mozilla's servers for local decryption. |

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
| 0.2.0 | 2026-12-16 | Added Safari (LastSession.plist, CloudTabs.db) parsing, Chrome Tab Groups recovery, session diff & deduplication, optional Mozilla Cloud Sync, and dual Chrome/Firefox packaging. | Draft |
| 0.1.0 | 2026-12-14 | Initial release with Firefox mozLz4, Chrome SNSS, live sessions, and cross-platform local profile scanner. | Draft |

## Review Notes

### Known Issues / Limitations
- After publishing to the Chrome Web Store, copy the store-assigned extension ID into `DEFAULT_CHROME_ID` in `bin/sessionsync.js`, `native-host/install.sh`, and `native-host/install.ps1` so users do not need to pass `--chrome-id`.
- Build store ZIP with `npm run build` (outputs `dist/sessionsync-chrome-v0.2.0.zip`, excluding `.git/`, `tests/`, `docs/`, `native-host/`, and `CHROMEWEBSTORE.md`).
- For Firefox AMO submission, upload `dist/sessionsync-firefox-v0.2.0.xpi` (generated by `npm run build` with `background.scripts` and `data_collection_permissions: { required: ["none"] }`).
