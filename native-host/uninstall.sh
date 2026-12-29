#!/usr/bin/env bash
set -euo pipefail

HOST_NAME="com.sessionsync.host"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OS="$(uname -s)"

remove_if_exists() {
  local f="$1"
  if [[ -f "$f" ]]; then
    rm -f "$f"
    echo "  Removed: $f"
  fi
}

echo "Removing SessionSync Native Messaging manifests ($OS)..."

if [[ "$OS" == "Darwin" ]]; then
  APP_SUPPORT="$HOME/Library/Application Support"
  remove_if_exists "$APP_SUPPORT/Google/Chrome/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$APP_SUPPORT/Google/Chrome Beta/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$APP_SUPPORT/Google/Chrome Canary/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$APP_SUPPORT/Chromium/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$APP_SUPPORT/BraveSoftware/Brave-Browser/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$APP_SUPPORT/Microsoft Edge/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$APP_SUPPORT/Arc/User Data/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$APP_SUPPORT/Vivaldi/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$APP_SUPPORT/Mozilla/NativeMessagingHosts/$HOST_NAME.json"
elif [[ "$OS" == "Linux" ]]; then
  CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"
  remove_if_exists "$CONFIG_DIR/google-chrome/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$CONFIG_DIR/google-chrome-beta/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$CONFIG_DIR/chromium/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$CONFIG_DIR/BraveSoftware/Brave-Browser/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$CONFIG_DIR/microsoft-edge/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$CONFIG_DIR/vivaldi/NativeMessagingHosts/$HOST_NAME.json"
  remove_if_exists "$HOME/.mozilla/native-messaging-hosts/$HOST_NAME.json"
fi

remove_if_exists "$SCRIPT_DIR/run-host.sh"
echo "Done."
