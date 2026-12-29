#!/usr/bin/env bash
set -euo pipefail

# SessionSync Native Messaging Host Installer (macOS & Linux)
# Registers com.sessionsync.host for Chrome, Chromium, Brave, Edge, Arc, Vivaldi, and Firefox.

HOST_NAME="com.sessionsync.host"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_JS="$SCRIPT_DIR/host.js"
LAUNCHER="$SCRIPT_DIR/run-host.sh"
CHROME_ID="${SESSIONSYNC_CHROME_ID:-}"
FIREFOX_ID="sessionsync@sessionsync.app"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --chrome-id)
      CHROME_ID="${2:-}"
      shift 2
      ;;
    --firefox-id)
      FIREFOX_ID="${2:-}"
      shift 2
      ;;
    -h|--help)
      echo "Usage: ./install.sh [--chrome-id <extension-id>] [--firefox-id <gecko-id>]"
      echo ""
      echo "Registers the SessionSync local profile scanner for Chrome/Chromium browsers and Firefox."
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -n "$CHROME_ID" && ! "$CHROME_ID" =~ ^[a-p]{32}$ ]]; then
  echo "Error: Invalid --chrome-id '$CHROME_ID' (expected 32 lowercase letters a-p from chrome://extensions)." >&2
  exit 1
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "Error: Node.js (>= 18) is required. Install Node.js and re-run this script." >&2
  exit 1
fi

# Create an executable launcher with the resolved Node.js path so GUI browsers find node.
cat > "$LAUNCHER" <<EOF
#!/usr/bin/env bash
exec "$NODE_BIN" "$HOST_JS" "\$@"
EOF
chmod +x "$LAUNCHER" "$HOST_JS"

write_chromium_manifest() {
  local target_dir="$1"
  mkdir -p "$target_dir"
  local manifest_file="$target_dir/$HOST_NAME.json"

  local origins_json=""
  if [[ -n "$CHROME_ID" ]]; then
    origins_json="\"chrome-extension://$CHROME_ID/\""
  else
    echo "  Note: No --chrome-id supplied; using placeholder extension ID in $manifest_file."
    echo "        Re-run with: ./install.sh --chrome-id <your-extension-id> from chrome://extensions"
    origins_json="\"chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/\""
  fi

  cat > "$manifest_file" <<EOF
{
  "name": "$HOST_NAME",
  "description": "SessionSync local browser profile scanner (read-only)",
  "path": "$LAUNCHER",
  "type": "stdio",
  "allowed_origins": [
    $origins_json
  ]
}
EOF
  echo "  Installed Chromium manifest: $manifest_file"
}

write_firefox_manifest() {
  local target_dir="$1"
  mkdir -p "$target_dir"
  local manifest_file="$target_dir/$HOST_NAME.json"

  cat > "$manifest_file" <<EOF
{
  "name": "$HOST_NAME",
  "description": "SessionSync local browser profile scanner (read-only)",
  "path": "$LAUNCHER",
  "type": "stdio",
  "allowed_extensions": [
    "$FIREFOX_ID"
  ]
}
EOF
  echo "  Installed Firefox manifest: $manifest_file"
}

OS="$(uname -s)"
echo "Installing SessionSync Native Messaging host ($OS)..."

INSTALLED_COUNT=0

install_if_present() {
  local base_dir="$1"
  local manifest_dir="$2"
  if [[ -d "$base_dir" ]]; then
    write_chromium_manifest "$manifest_dir"
    INSTALLED_COUNT=$((INSTALLED_COUNT + 1))
  fi
}

if [[ "$OS" == "Darwin" ]]; then
  APP_SUPPORT="$HOME/Library/Application Support"
  install_if_present "$APP_SUPPORT/Google/Chrome" "$APP_SUPPORT/Google/Chrome/NativeMessagingHosts"
  install_if_present "$APP_SUPPORT/Google/Chrome Beta" "$APP_SUPPORT/Google/Chrome Beta/NativeMessagingHosts"
  install_if_present "$APP_SUPPORT/Google/Chrome Canary" "$APP_SUPPORT/Google/Chrome Canary/NativeMessagingHosts"
  install_if_present "$APP_SUPPORT/Chromium" "$APP_SUPPORT/Chromium/NativeMessagingHosts"
  install_if_present "$APP_SUPPORT/BraveSoftware/Brave-Browser" "$APP_SUPPORT/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  install_if_present "$APP_SUPPORT/Microsoft Edge" "$APP_SUPPORT/Microsoft Edge/NativeMessagingHosts"
  install_if_present "$APP_SUPPORT/Arc/User Data" "$APP_SUPPORT/Arc/User Data/NativeMessagingHosts"
  install_if_present "$APP_SUPPORT/Vivaldi" "$APP_SUPPORT/Vivaldi/NativeMessagingHosts"
  if [[ "$INSTALLED_COUNT" -eq 0 ]]; then
    write_chromium_manifest "$APP_SUPPORT/Google/Chrome/NativeMessagingHosts"
  fi
  if [[ -d "$APP_SUPPORT/Firefox" || -d "$APP_SUPPORT/Mozilla" || "$INSTALLED_COUNT" -eq 0 ]]; then
    write_firefox_manifest "$APP_SUPPORT/Mozilla/NativeMessagingHosts"
  fi
elif [[ "$OS" == "Linux" ]]; then
  CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"
  install_if_present "$CONFIG_DIR/google-chrome" "$CONFIG_DIR/google-chrome/NativeMessagingHosts"
  install_if_present "$CONFIG_DIR/google-chrome-beta" "$CONFIG_DIR/google-chrome-beta/NativeMessagingHosts"
  install_if_present "$CONFIG_DIR/chromium" "$CONFIG_DIR/chromium/NativeMessagingHosts"
  install_if_present "$CONFIG_DIR/BraveSoftware/Brave-Browser" "$CONFIG_DIR/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  install_if_present "$CONFIG_DIR/microsoft-edge" "$CONFIG_DIR/microsoft-edge/NativeMessagingHosts"
  install_if_present "$CONFIG_DIR/vivaldi" "$CONFIG_DIR/vivaldi/NativeMessagingHosts"
  if [[ "$INSTALLED_COUNT" -eq 0 ]]; then
    write_chromium_manifest "$CONFIG_DIR/google-chrome/NativeMessagingHosts"
  fi
  if [[ -d "$HOME/.mozilla" || "$INSTALLED_COUNT" -eq 0 ]]; then
    write_firefox_manifest "$HOME/.mozilla/native-messaging-hosts"
  fi
else
  echo "Unsupported OS for install.sh: $OS. Use install.ps1 on Windows." >&2
  exit 1
fi

echo "Done. Reload SessionSync in your browser to scan local profiles."
