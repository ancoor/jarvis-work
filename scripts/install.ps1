<#
.SYNOPSIS
  Install JARVIS as a real Windows app from this source checkout. Safe to re-run (upgrades in place).

.DESCRIPTION
  1. Runs scripts/setup.ps1 (tools, workspace, .env, database, helper), unless -SkipSetup.
  2. Builds the API program and the desktop app, producing the per-user installer.
  3. Stops a running JARVIS, then runs the installer silently (Start menu and desktop shortcut).
     Your data and keychain entries are kept.
  4. Starts JARVIS unless -NoLaunch.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/install.ps1
  powershell -ExecutionPolicy Bypass -File scripts/install.ps1 -SkipSetup -NoLaunch
#>
param(
  [switch]$SkipSetup,   # setup.ps1 was already run; just build and install
  [switch]$NoLaunch     # do not start JARVIS at the end
)

$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Write-Step([string]$m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Stop-Here([string]$m) { Write-Host "`nstopped: $m" -ForegroundColor Red; exit 1 }
function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($machine, $user) + @("$env:USERPROFILE\.cargo\bin", "$env:USERPROFILE\.local\bin")) -join ';'
}
function Invoke-Pnpm([string[]]$a) {
  if (Get-Command pnpm -ErrorAction SilentlyContinue) { & pnpm @a } else { & corepack pnpm @a }
  if ($LASTEXITCODE -ne 0) { Stop-Here "pnpm $($a -join ' ') failed (exit $LASTEXITCODE)" }
}

if ($env:OS -ne 'Windows_NT') { Stop-Here 'this script is for Windows. On a Mac use scripts/install.sh.' }
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { Stop-Here 'JARVIS for Windows is built for 64-bit Intel/AMD (x64) machines only.' }

Refresh-Path

# 1. setup (a child process, so its own errors do not close this window)
if ($SkipSetup) { Write-Host 'Skipping setup (-SkipSetup).' }
else {
  Write-Step 'Setup (scripts/setup.ps1)'
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'setup.ps1')
  if ($LASTEXITCODE -ne 0) { Stop-Here 'setup.ps1 failed. Fix what it reported, then run this script again.' }
  Refresh-Path
}
foreach ($c in 'node', 'rustc') {
  if (-not (Get-Command $c -ErrorAction SilentlyContinue)) { Stop-Here "$c was not found. Run without -SkipSetup, or open a new terminal and try again." }
}

# 2. build
Write-Step 'Building the API program'
& node apps/desktop/scripts/bundle-sidecar.mjs
if ($LASTEXITCODE -ne 0) { Stop-Here 'could not build the API program.' }

Write-Step 'Building the desktop app and installer (the first build takes several minutes)'
$bundleDir = Join-Path $Root 'apps\desktop\src-tauri\target\release\bundle\nsis'
if (Test-Path $bundleDir) { Remove-Item $bundleDir -Recurse -Force }
Invoke-Pnpm @('--filter', '@jarvis/desktop', 'exec', 'tauri', 'build', '--bundles', 'nsis')
$setupExe = Get-ChildItem $bundleDir -Filter '*.exe' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $setupExe) { Stop-Here "the build finished but no installer was found in $bundleDir" }

# 3. install (stop a running copy first; the installer also checks)
Write-Step 'Installing'
foreach ($n in 'jarvis-desktop', 'jarvis-api') {
  $p = Get-Process -Name $n -ErrorAction SilentlyContinue
  if ($p) { Write-Host "    stopping $n..."; $p | Stop-Process -Force; Start-Sleep -Milliseconds 800 }
}
$proc = Start-Process -FilePath $setupExe.FullName -ArgumentList '/S' -Wait -PassThru
if ($proc.ExitCode -ne 0) { Stop-Here "the installer exited with code $($proc.ExitCode). Run $($setupExe.FullName) by hand to see why." }

$installDir = Join-Path $env:LOCALAPPDATA 'JARVIS'
$appExe = Get-ChildItem $installDir -Filter 'jarvis-desktop.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $appExe) { $appExe = Get-ChildItem $installDir -Filter 'JARVIS.exe' -ErrorAction SilentlyContinue | Select-Object -First 1 }

Write-Step 'Done'
Write-Host 'JARVIS is installed for your Windows user (no administrator rights used).'
Write-Host '  - Start menu: JARVIS     - Desktop: JARVIS shortcut'
if ($appExe) { Write-Host "  - Program: $($appExe.FullName)" }
Write-Host '  - Your data and saved keys were kept. To upgrade later: git pull, then run this script again.'
Write-Host '  - Uninstall: Settings > Apps > Installed apps > JARVIS. See INSTALL.md for data locations.'
if (-not $NoLaunch) {
  if ($appExe) { Write-Host 'Starting JARVIS...'; Start-Process $appExe.FullName }
  else { Write-Host 'Start JARVIS from the Start menu.' }
} else { Write-Host 'Not started (-NoLaunch). Open JARVIS from the Start menu.' }
