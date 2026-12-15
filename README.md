# SessionSync

Local-only browser extension and cross-platform helper to inspect and recover tabs, windows, and sessions from browser profiles, system backups, and live browser sync.

Website & local backup inspector: **[sessionsync.app](https://sessionsync.app)**

## Features

- **Auto-scan local browser profiles** across macOS, Linux, and Windows via a read-only Native Messaging helper (`Chrome`, `Chromium`, `Brave`, `Edge`, `Arc`, `Vivaldi`, `Firefox`, `Zen`, `LibreWolf`).
- **Inspect copied backup files** via drag-and-drop in the extension or on `sessionsync.app` (works without installing the local helper).
- **View live and synced browser sessions** using `chrome.sessions` (recently closed tabs/windows and synced devices).
- **Supported formats:**
  - Firefox `sessionstore.jsonlz4`, `recovery.jsonlz4`, `recovery.baklz4`, `previous.jsonlz4`, `upgrade.jsonlz4-*`, and `sessionstore.js`
  - Chrome / Chromium `Sessions/Session_*` and `Sessions/Tabs_*` (SNSS v1 and v3)
  - Plain JSON session exports
- **Direct recovery & export:** Open single tabs, open selected tabs, restore a full window, or export to Markdown / JSON.

## Project Layout

- `extension/` — Manifest V3 browser extension (`manifest.json`, `background.js`, `viewer.*`, pure-JS `parsers/`, PNG `icons/`)
- `native-host/` — Node.js Native Messaging host (`host.js`, `scanner.js`) and installers (`install.sh`, `install.ps1`, `uninstall.sh`)
- `docs/` — Static site for `sessionsync.app` (includes client-side backup inspector and privacy policy)
- `tests/` — Unit tests for `mozLz40`, Chrome SNSS, profile scanner, and Native Messaging framing

## Setup

### 1. Load the Extension

1. Open `chrome://extensions` (or Edge/Brave/Arc extensions page).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` directory.
4. Copy the generated extension ID.

### 2. Install the Local Profile Scanner (Optional)

Requires Node.js 18+.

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
./native-host/uninstall.sh
```

## Development & Tests

```bash
npm test          # Run parser, scanner, and native host unit tests
npm run build:icons   # Regenerate PNG icons
npm run sync:parsers  # Sync extension/parsers -> docs/parsers
```

## Privacy

SessionSync makes zero network requests. Profile scanning is strictly read-only and all parsing happens locally. See [docs/privacy.html](docs/privacy.html).
