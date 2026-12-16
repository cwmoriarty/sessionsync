# SessionSync

Local-only browser extension and cross-platform helper to inspect and recover tabs, windows, and sessions from browser profiles, system backups, and live browser sync.

Website & local backup inspector: **[sessionsync.app](https://sessionsync.app)**

## Features

- **Auto-scan local browser profiles** across macOS, Linux, and Windows via a read-only Native Messaging helper (`Chrome`, `Chromium`, `Brave`, `Edge`, `Arc`, `Vivaldi`, `Firefox`, `Safari`, `Zen`, `LibreWolf`).
- **Inspect copied backup files** via drag-and-drop in the extension or on `sessionsync.app` (with copyable OS-specific Target Start Paths for the file picker).
- **Session Diff & Deduplicated Recovery:** Compare any backup file against your currently open browser tabs—or another backup—to show only missing tabs and restore them without duplicates.
- **Chrome Tab Groups:** Decodes Chrome SNSS tab group metadata (`commands 25/27`) and recreates tab group names and colors when restoring windows.
- **View live & cloud-synced sessions:** Uses `chrome.sessions` (recently closed + synced devices) and includes optional local-decryption **Mozilla Cloud Sync** (FxA Sync 1.5).
- **Supported formats:**
  - Firefox `sessionstore.jsonlz4`, `recovery.jsonlz4`, `recovery.baklz4`, `previous.jsonlz4`, `upgrade.jsonlz4-*`, and `sessionstore.js`
  - Chrome / Chromium `Sessions/Session_*` and `Sessions/Tabs_*` (SNSS v1 and v3, including Tab Groups)
  - Safari `LastSession.plist`, `RecentlyClosedTabs.plist` (binary/XML plist), and `CloudTabs.db` (iCloud Tabs SQLite)
  - Plain JSON session exports
- **Direct recovery & export:** Open single tabs, open selected tabs, restore full windows with tab groups, or export to Markdown / JSON.

## Project Layout

- `extension/` — Manifest V3 browser extension (`manifest.json`, `background.js`, `viewer.*`, pure-JS `parsers/`, `sync/mozilla-sync.js`, PNG `icons/`)
- `native-host/` — Node.js Native Messaging host (`host.js`, `scanner.js`) and installers (`install.sh`, `install.ps1`, `uninstall.sh`)
- `bin/sessionsync.js` — Cross-platform CLI (`scan`, `dump`, `diff`, `install-host`, `uninstall-host`, `extension-path`)
- `docs/` — Static site for `sessionsync.app` (includes client-side backup inspector, diff tool, Target Start Paths, and privacy policy)
- `scripts/` — Zero-dependency PNG icon generator (`generate-icons.mjs`) and Chrome ZIP / Firefox XPI packager (`build-extensions.mjs`)
- `CHROMEWEBSTORE.md` — Store listing metadata, permission justifications, and submission checklist
- `tests/` — Unit tests for `mozLz40`, Chrome SNSS + Tab Groups, Safari plist/SQLite, session diffing, Mozilla Sync crypto, profile scanner, CLI, and Native Messaging framing

## Setup

### Homebrew (macOS and Linux)

```bash
brew install cwmoriarty/tap/sessionsync
```

> If Homebrew says `Refusing to load formula ... from untrusted tap`, trust the tap once, then install again:
> ```bash
> brew trust cwmoriarty/tap
> ```

1. Open the installed extension directory:
   ```bash
   open "$(sessionsync extension-path)"   # macOS
   sessionsync extension-path             # Linux
   ```
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and pick that `extension/` folder.
3. Copy the extension ID and register the local profile scanner:
   ```bash
   sessionsync install-host --chrome-id <your-extension-id>
   ```

You can also use the CLI directly:
```bash
sessionsync scan
sessionsync dump <session-file> --markdown
```

### From Source / Windows

Requires Node.js 18+.

1. Open `chrome://extensions` (or Edge/Brave/Arc extensions page), enable **Developer mode**, click **Load unpacked**, and select `extension/`.
2. Copy the extension ID and register the local helper:

**macOS / Linux:**
```bash
./native-host/install.sh --chrome-id <your-extension-id>
```

**Windows (PowerShell):**
```powershell
.\native-host\install.ps1 -ChromeId <your-extension-id>
```

To remove the native messaging registration on macOS/Linux:
```bash
sessionsync uninstall-host
# or: ./native-host/uninstall.sh
```

## Development & Tests

```bash
npm test              # Run all unit tests
npm run build         # Build Chrome ZIP and Firefox XPI into dist/
npm run build:icons   # Regenerate PNG icons
npm run sync:parsers  # Sync extension/parsers -> docs/parsers
```

## Privacy

SessionSync makes zero network requests. Profile scanning is strictly read-only and all parsing happens locally. See [docs/privacy.html](docs/privacy.html).
