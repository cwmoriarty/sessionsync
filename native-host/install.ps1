# SessionSync Native Messaging Host Installer (Windows)
# Usage: .\install.ps1 [-ChromeId <extension-id>] [-FirefoxId sessionsync@sessionsync.app]

param(
  [string]$ChromeId = $env:SESSIONSYNC_CHROME_ID,
  [string]$FirefoxId = "sessionsync@sessionsync.app"
)

$ErrorActionPreference = "Stop"

if ($ChromeId -and ($ChromeId -notmatch '^[a-p]{32}$')) {
  Write-Error "Invalid -ChromeId '$ChromeId' (expected 32 lowercase letters a-p from chrome://extensions)."
  exit 1
}

$HostName = "com.sessionsync.host"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$HostJs = Join-Path $ScriptDir "host.js"
$Launcher = Join-Path $ScriptDir "run-host.cmd"

$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  Write-Error "Node.js (>= 18) is required. Install Node.js and re-run this script."
  exit 1
}

$NodePath = $NodeCmd.Source
"@echo off`r`n`"$NodePath`" `"$HostJs`" %*" | Set-Content -Path $Launcher -Encoding ASCII

$OriginId = if ($ChromeId) { $ChromeId } else { "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
if (-not $ChromeId) {
  Write-Warning "No -ChromeId supplied. Re-run with: .\install.ps1 -ChromeId <extension-id> from chrome://extensions"
}

$ChromiumManifestPath = Join-Path $ScriptDir "$HostName.chromium.json"
$ChromiumManifest = @{
  name = $HostName
  description = "SessionSync local browser profile scanner (read-only)"
  path = $Launcher
  type = "stdio"
  allowed_origins = @("chrome-extension://$OriginId/")
} | ConvertTo-Json -Depth 4
Set-Content -Path $ChromiumManifestPath -Value $ChromiumManifest -Encoding UTF8

$FirefoxManifestPath = Join-Path $ScriptDir "$HostName.firefox.json"
$FirefoxManifest = @{
  name = $HostName
  description = "SessionSync local browser profile scanner (read-only)"
  path = $Launcher
  type = "stdio"
  allowed_extensions = @($FirefoxId)
} | ConvertTo-Json -Depth 4
Set-Content -Path $FirefoxManifestPath -Value $FirefoxManifest -Encoding UTF8

$ChromiumKeys = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Chromium\NativeMessagingHosts\$HostName",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Vivaldi\NativeMessagingHosts\$HostName"
)

foreach ($key in $ChromiumKeys) {
  New-Item -Path $key -Force | Out-Null
  Set-ItemProperty -Path $key -Name "(Default)" -Value $ChromiumManifestPath
  Write-Host "  Registered $key"
}

$FirefoxKey = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
New-Item -Path $FirefoxKey -Force | Out-Null
Set-ItemProperty -Path $FirefoxKey -Name "(Default)" -Value $FirefoxManifestPath
Write-Host "  Registered $FirefoxKey"

Write-Host "Done. Reload SessionSync in your browser to scan local profiles."
