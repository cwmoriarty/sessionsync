# SessionSync Native Messaging Host Installer (Windows)
# Usage: .\install.ps1 [-ChromeId <extension-id>] [-FirefoxId sessionsync@sessionsync.app] [-Uninstall]

param(
  [string]$ChromeId = $env:SESSIONSYNC_CHROME_ID,
  [string]$FirefoxId = "sessionsync@sessionsync.app",
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$HostName = "com.sessionsync.host"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Launcher = Join-Path $ScriptDir "run-host.cmd"
$ChromiumManifestPath = Join-Path $ScriptDir "$HostName.chromium.json"
$FirefoxManifestPath = Join-Path $ScriptDir "$HostName.firefox.json"

$AllKeys = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Google\Chrome Beta\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Chromium\NativeMessagingHosts\$HostName",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Vivaldi\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
)

if ($Uninstall) {
  foreach ($key in $AllKeys) {
    if (Test-Path $key) {
      Remove-Item -Path $key -Recurse -Force
      Write-Host "  Removed $key"
    }
  }
  foreach ($f in @($Launcher, $ChromiumManifestPath, $FirefoxManifestPath)) {
    if (Test-Path $f) {
      Remove-Item -Path $f -Force
      Write-Host "  Removed $f"
    }
  }
  Write-Host "Done."
  exit 0
}

if ($ChromeId -and ($ChromeId -notmatch '^[a-p]{32}$')) {
  Write-Error "Invalid -ChromeId '$ChromeId' (expected 32 lowercase letters a-p from chrome://extensions)."
  exit 1
}

$HostJs = Join-Path $ScriptDir "host.js"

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

$ChromiumManifest = @{
  name = $HostName
  description = "SessionSync local browser profile scanner (read-only)"
  path = $Launcher
  type = "stdio"
  allowed_origins = @("chrome-extension://$OriginId/")
} | ConvertTo-Json -Depth 4
Set-Content -Path $ChromiumManifestPath -Value $ChromiumManifest -Encoding UTF8

$FirefoxManifest = @{
  name = $HostName
  description = "SessionSync local browser profile scanner (read-only)"
  path = $Launcher
  type = "stdio"
  allowed_extensions = @($FirefoxId)
} | ConvertTo-Json -Depth 4
Set-Content -Path $FirefoxManifestPath -Value $FirefoxManifest -Encoding UTF8

$BrowserSpecs = @(
  @{ Dir = "$env:LOCALAPPDATA\Google\Chrome"; Key = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName" },
  @{ Dir = "$env:LOCALAPPDATA\Google\Chrome Beta"; Key = "HKCU:\Software\Google\Chrome Beta\NativeMessagingHosts\$HostName" },
  @{ Dir = "$env:LOCALAPPDATA\Chromium"; Key = "HKCU:\Software\Chromium\NativeMessagingHosts\$HostName" },
  @{ Dir = "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser"; Key = "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName" },
  @{ Dir = "$env:LOCALAPPDATA\Microsoft\Edge"; Key = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName" },
  @{ Dir = "$env:LOCALAPPDATA\Vivaldi"; Key = "HKCU:\Software\Vivaldi\NativeMessagingHosts\$HostName" }
)

$ActiveSpecs = @($BrowserSpecs | Where-Object { Test-Path $_.Dir })
if ($ActiveSpecs.Count -eq 0) {
  $ActiveSpecs = @($BrowserSpecs[0])
}

foreach ($spec in $ActiveSpecs) {
  New-Item -Path $spec.Key -Force | Out-Null
  Set-ItemProperty -Path $spec.Key -Name "(Default)" -Value $ChromiumManifestPath
  Write-Host "  Registered $($spec.Key)"
}

if ((Test-Path "$env:APPDATA\Mozilla") -or ($ActiveSpecs.Count -eq 0)) {
  $FirefoxKey = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
  New-Item -Path $FirefoxKey -Force | Out-Null
  Set-ItemProperty -Path $FirefoxKey -Name "(Default)" -Value $FirefoxManifestPath
  Write-Host "  Registered $FirefoxKey"
}

Write-Host "Done. Reload SessionSync in your browser to scan local profiles."
