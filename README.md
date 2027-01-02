# SessionSync

Local-only browser extension and cross-platform helper to inspect and recover tabs, windows, and sessions from browser profiles, system backups, and live browser sync.

Website and local backup inspector: **[sessionsync.app](https://sessionsync.app)**

## Features

- **Auto-scan local browser profiles** across macOS, Linux, and Windows via a read-only Native Messaging helper (`Chrome`, `Chromium`, `Brave`, `Edge`, `Arc`, `Vivaldi`, `Firefox`, `Safari`, `Zen`, `LibreWolf`).
- **Inspect copied backup files** via drag-and-drop in the extension or on `sessionsync.app` (with copyable OS-specific Target Start Paths for the file picker).
- **Session Diff and Deduplicated Recovery:** Compare any backup file against your currently open browser tabs—or another backup—to show only missing tabs and restore them without duplicates.
- **Tab Groups:** Decodes Chrome SNSS tab group metadata (`commands 25/27`) and Firefox 137+ native tab groups, and recreates tab group names and colors when restoring windows.
- **View live and cloud-synced sessions:** Inspects currently open tabs (for one-click session backup), `chrome.sessions` (recently closed tabs and synced devices), and optional **Mozilla Cloud Sync** (FxA OAuth PKCE + local Sync 1.5 decryption).
- **Zero-Node standalone helper:** Cross-compiled Go `sessionsync-host` binaries for macOS (arm64/amd64), Linux (amd64/arm64), and Windows (amd64) on GitHub Releases, plus Homebrew (`brew install cwmoriarty/tap/sessionsync`).
- **Supported formats:**
  - Firefox `sessionstore.jsonlz4`, `recovery.jsonlz4`, `recovery.baklz4`, `previous.jsonlz4`, `upgrade.jsonlz4-*`, `sessionstore.js`, and fallback `places.sqlite`
  - Chrome / Chromium `Sessions/Session_*`, `Sessions/Tabs_*` (SNSS v1/v3 with Tab Groups), and fallback `History`
  - Safari `SafariTabs.db` (open windows and Tab Groups), `CloudTabs.db` (iCloud Tabs), `LastSession.plist`, `RecentlyClosedTabs.plist`, and fallback `History.db`
  - Plain JSON session exports
- **Direct recovery and export:** Open single tabs, open selected tabs (including per-window checkboxes and expandable back/forward tab history stacks), restore full windows with tab groups, copy URLs to clipboard, or export to Markdown / JSON.

## Project Layout

- `extension/` — Manifest V3 browser extension (`manifest.json`, `background.js`, `viewer.*`, pure-JS `parsers/`, `sync/mozilla-sync.js`, PNG `icons/`)
- `cmd/sessionsync-host/` — Zero-Node standalone Go Native Messaging helper and self-installer (`--install`, `--uninstall`, `--scan`)
- `native-host/` — Node.js Native Messaging host (`host.js`, `scanner.js`) and installers (`install.sh`, `install.ps1`, `uninstall.sh`)
- `bin/sessionsync.js` — Cross-platform CLI (`scan`, `dump`, `diff`, `install-host`, `uninstall-host`, `extension-path`)
- `docs/` — Static site for `sessionsync.app` (includes client-side backup inspector, diff tool, Target Start Paths, and privacy policy)
- `scripts/` — Zero-dependency PNG icon generator (`generate-icons.mjs`), Chrome ZIP / Firefox XPI packager (`build-extensions.mjs`), and headless Chrome store asset generator (`generate-store-assets.mjs`)
- `store-assets/` — Ready-to-upload 1280×800 screenshots and 440×280 promo tile for CWS / AMO
- `CHROMEWEBSTORE.md` — Store listing metadata, permission justifications, and submission checklist
- `tests/` — Unit tests for `mozLz40`, Chrome SNSS + Tab Groups, Safari plist/SQLite, Chrome History and Firefox `places.sqlite`, session diffing, Mozilla Sync OAuth/crypto, profile scanner, CLI, and Native Messaging framing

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
   open "$(sessionsync extension-path)"
   ```
   On Linux, print the path with `sessionsync extension-path`.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select that `extension/` folder.
3. Copy the extension ID and register the local profile scanner:
   ```bash
   sessionsync install-host --chrome-id <your-extension-id>
   ```

CLI usage:
```bash
sessionsync scan
sessionsync dump <session-file> --markdown
sessionsync diff <backup-file> <current-file>
```

### GitHub Releases (macOS, Linux, and Windows)

1. Download `sessionsync-chrome-v0.4.0.zip` (or `sessionsync-firefox-v0.4.0.xpi`) and the `sessionsync-host` binary for your OS from [GitHub Releases](https://github.com/cwmoriarty/sessionsync/releases/latest).
2. Unzip the Chrome package and load it unpacked at `chrome://extensions`, then register the standalone helper with your extension ID:

**macOS / Linux:**
```bash
chmod +x ./sessionsync-host-darwin-arm64
./sessionsync-host-darwin-arm64 --install --chrome-id <your-extension-id>
```

**Windows (PowerShell):**
```powershell
.\sessionsync-host-windows-amd64.exe --install --chrome-id <your-extension-id>
```

To remove the native messaging registration:
```bash
sessionsync uninstall-host
# or with the standalone binary:
./sessionsync-host-darwin-arm64 --uninstall
```

## Development and Tests

```bash
npm test              # Run all unit tests
npm run build         # Build Chrome ZIP and Firefox XPI into dist/
npm run build:icons   # Regenerate PNG icons
npm run sync:parsers  # Sync extension/parsers -> docs/parsers
```

## Privacy

SessionSync makes no background or third-party network requests. Profile scanning is strictly read-only and all parsing runs locally; network access is requested only if you explicitly connect optional Mozilla Cloud Sync. See [docs/privacy.html](docs/privacy.html).
