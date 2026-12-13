<#
.SYNOPSIS
  One-shot, idempotent dev setup for JARVIS on Windows. Safe to re-run.

.DESCRIPTION
  1. System tools via winget (skipped if present): uv, Rust (rustup),
     MSVC C++ build tools (for Tauri). Docker Desktop must already be installed.
  2. Node workspace: pnpm (via corepack) + `pnpm install`.
  3. .env at the repo root with freshly generated secrets (only if missing).
  4. PostgreSQL 16 + pgvector in Docker, migrations + catalog seed, and a
     login for the RLS-bound `jarvis_app` role.
  5. Python ML sidecar: `uv sync` (+ the voice stack with -Voice, + the optional Pocket speaking
     voice add-on with -Pocket, which implies -Voice; the model itself is downloaded in the app,
     in Voice settings, so you can see the progress).
  6. Local models: llama.cpp (CUDA build when an NVIDIA GPU is present) and two model files in
     %LOCALAPPDATA%\JARVIS. Nothing is loaded until JARVIS first needs it.
  7. Desktop: stable Rust toolchain and placeholder app icons if missing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/setup.ps1
  powershell -ExecutionPolicy Bypass -File scripts/setup.ps1 -Voice
  powershell -ExecutionPolicy Bypass -File scripts/setup.ps1 -Voice -Pocket
#>
param(
  [switch]$SkipSystem,      # don't winget-install anything
  [switch]$SkipDesktop,     # no Rust / MSVC / icons
  [switch]$SkipModels,      # don't download llama.cpp and the model files
  [switch]$Voice,           # also install the local voice stack (large)
  [switch]$Pocket,          # also add the optional Pocket speaking voice (implies -Voice; Piper stays the default)
  [switch]$FullParsing      # also install Docling (pulls PyTorch; large)
)

# 'Continue', not 'Stop': in Windows PowerShell 5.1 'Stop' turns any native
# command's stderr (docker, uv progress) into a terminating error.
# Native failures are checked explicitly via $LASTEXITCODE (Invoke-Native).
$ErrorActionPreference = 'Continue'
if ($Pocket) { $Voice = $true }  # Pocket sits on top of the voice stack
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$Summary = New-Object System.Collections.Generic.List[string]

function Write-Step([string]$m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Write-Ok([string]$m) { Write-Host "    ok: $m" -ForegroundColor Green; $Summary.Add("ok    $m") }
function Write-Warn2([string]$m) { Write-Host "    warn: $m" -ForegroundColor Yellow; $Summary.Add("WARN  $m") }

function Test-Cmd([string]$name) { return [bool](Get-Command $name -ErrorAction SilentlyContinue) }

function Update-SessionPath {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $extra = @("$env:USERPROFILE\.cargo\bin", "$env:USERPROFILE\.local\bin")
  $env:Path = (@($machine, $user) + $extra) -join ';'
}

# Run a native command and fail loudly on a non-zero exit code.
function Invoke-Native {
  param([Parameter(Mandatory)][string]$Exe, [string[]]$Arguments = @())
  & $Exe @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Exe $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
}

function Install-WithWinget([string]$Id, [string]$Cmd, [string[]]$Extra = @()) {
  if (Test-Cmd $Cmd) { Write-Ok "$Cmd already installed"; return }
  if ($SkipSystem) { Write-Warn2 "$Cmd missing (skipped: -SkipSystem)"; return }
  Write-Host "    installing $Id via winget..."
  $wingetArgs = @('install', '--id', $Id, '-e', '--silent', '--accept-source-agreements', '--accept-package-agreements') + $Extra
  & winget @wingetArgs
  # winget returns non-zero for "already installed"/"no upgrade"; trust the PATH check instead.
  Update-SessionPath
  if (Test-Cmd $Cmd) { Write-Ok "$Cmd installed" } else { Write-Warn2 "$Cmd still not on PATH after installing $Id (open a new terminal and re-run)" }
}

function New-HexSecret([int]$bytes) {
  $b = New-Object byte[] $bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return -join ($b | ForEach-Object { $_.ToString('x2') })
}

function Read-DotEnv([string]$path) {
  $h = @{}
  foreach ($line in Get-Content $path) {
    if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$') { $h[$Matches[1]] = $Matches[2] }
  }
  return $h
}

function Invoke-Pnpm([string[]]$Arguments) {
  if (Test-Cmd 'pnpm') { Invoke-Native 'pnpm' $Arguments } else { Invoke-Native 'corepack' (@('pnpm') + $Arguments) }
}

Update-SessionPath

# ---------------------------------------------------------------- 1. tools
Write-Step 'System tools'
$nodeMajor = [int]((node --version).TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 24) { throw "Node 24+ is required (found $(node --version)). Install Node 24 LTS first." }
Write-Ok "node $(node --version)"

Install-WithWinget 'astral-sh.uv' 'uv'
if (-not $SkipDesktop) {
  Install-WithWinget 'Rustlang.Rustup' 'rustup'
  $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  $hasVc = (Test-Path $vswhere) -and [bool](& $vswhere -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath)
  if ($hasVc) { Write-Ok 'MSVC C++ build tools present' }
  elseif ($SkipSystem) { Write-Warn2 'MSVC C++ build tools missing (needed for the Tauri desktop build)' }
  else {
    $existing = if (Test-Path $vswhere) { & $vswhere -products 'Microsoft.VisualStudio.Product.BuildTools' -property installationPath | Select-Object -First 1 } else { $null }
    if ($existing) {
      # Build Tools present without the C++ workload: add it (needs elevation -> UAC prompt).
      Write-Host '    adding the C++ workload to the existing VS Build Tools (UAC prompt, several GB)...'
      $installer = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\setup.exe"
      $p = Start-Process $installer -Verb RunAs -Wait -PassThru -ArgumentList @('modify', '--installPath', "`"$existing`"", '--add', 'Microsoft.VisualStudio.Workload.VCTools', '--includeRecommended', '--quiet', '--norestart')
      if ($p.ExitCode -notin 0, 3010) { Write-Warn2 "VS installer exited with $($p.ExitCode)" }
    } else {
      Write-Host '    installing Visual Studio 2022 Build Tools (C++ workload, several GB)...'
      & winget install --id Microsoft.VisualStudio.2022.BuildTools -e --silent --accept-source-agreements --accept-package-agreements `
        --override '--wait --quiet --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended'
    }
    $hasVc = (Test-Path $vswhere) -and [bool](& $vswhere -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath)
    if ($hasVc) { Write-Ok 'MSVC C++ build tools installed' } else { Write-Warn2 'MSVC build tools install did not complete (may need a reboot or admin rights)' }
  }
}

if (-not (Test-Cmd 'docker')) { throw 'Docker Desktop is required for PostgreSQL. Install it (winget install Docker.DockerDesktop) and re-run.' }
& docker info *> $null
if ($LASTEXITCODE -ne 0) {
  $dd = "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe"
  if (Test-Path $dd) { Write-Host '    starting Docker Desktop...'; Start-Process $dd }
  $deadline = (Get-Date).AddMinutes(3)
  do { Start-Sleep -Seconds 3; & docker info *> $null } while ($LASTEXITCODE -ne 0 -and (Get-Date) -lt $deadline)
  if ($LASTEXITCODE -ne 0) { throw 'Docker daemon is not running. Start Docker Desktop and re-run.' }
}
Write-Ok 'docker daemon running'

# ---------------------------------------------------------------- 2. node
Write-Step 'Node workspace'
& corepack enable *> $null
if ($LASTEXITCODE -ne 0) {
  # The default shim dir (next to node.exe) needs admin; use npm's per-user bin dir, which is on PATH.
  $userBin = Join-Path $env:APPDATA 'npm'
  New-Item -ItemType Directory -Force $userBin | Out-Null
  & corepack enable pnpm --install-directory $userBin *> $null
  if ($LASTEXITCODE -eq 0) { Write-Ok "pnpm shim installed to $userBin" } else { Write-Warn2 'could not install a pnpm shim; use `corepack pnpm`' }
}
Update-SessionPath
Invoke-Pnpm @('install')
Write-Ok 'pnpm install'

# The web build of the app is what a phone opens (Settings > Phone & devices). Cheap, and harmless when phone access stays off.
try { Invoke-Pnpm @('--filter', '@jarvis/desktop', 'build:vite'); Write-Ok 'web app built (apps/desktop/dist)' } catch { Write-Warn2 'could not build the web app; phone access needs it: pnpm --filter @jarvis/desktop build:vite' }

# ---------------------------------------------------------------- 3. .env
Write-Step '.env'
$envFile = Join-Path $Root '.env'
if (-not (Test-Path $envFile)) {
  $pgAppPw = New-HexSecret 16
  (Get-Content (Join-Path $Root '.env.example')) `
    -replace '^JARVIS_DATABASE_URL=.*', "JARVIS_DATABASE_URL=postgres://jarvis_app:$pgAppPw@127.0.0.1:5433/jarvis" `
    -replace '^JARVIS_API_TOKEN=.*', "JARVIS_API_TOKEN=$(New-HexSecret 24)" `
    -replace '^JARVIS_MASTER_KEY_HEX=.*', "JARVIS_MASTER_KEY_HEX=$(New-HexSecret 32)" `
    -replace '^JARVIS_SIDECAR_TOKEN=.*', "JARVIS_SIDECAR_TOKEN=$(New-HexSecret 24)" |
    Set-Content -Encoding ascii $envFile
  Write-Ok '.env created with generated secrets (gitignored)'
} else { Write-Ok '.env exists (left unchanged)' }
$dotenv = Read-DotEnv $envFile

# ---------------------------------------------------------------- 4. database
Write-Step 'PostgreSQL 16 + pgvector'
$compose = @('compose', '-f', (Join-Path $Root 'infrastructure\docker-compose.yml'))
Invoke-Native 'docker' ($compose + @('up', '-d', '--wait'))
Write-Ok 'postgres container healthy'

$psql = $compose + @('exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tA')
$hasTestDb = (& docker @psql -d postgres -c "SELECT 1 FROM pg_database WHERE datname = 'jarvis_test'")
if ("$hasTestDb".Trim() -ne '1') { Invoke-Native 'docker' ($psql + @('-d', 'postgres', '-c', 'CREATE DATABASE jarvis_test')) }
Write-Ok 'databases jarvis + jarvis_test'

$env:JARVIS_PG_ADMIN_URL = $dotenv['JARVIS_PG_ADMIN_URL']
Invoke-Pnpm @('--filter', '@jarvis/database', 'migrate')
Remove-Item Env:JARVIS_PG_ADMIN_URL
Write-Ok 'migrations applied + provider catalog seeded'

# The API connects as jarvis_app (non-superuser, so forced RLS applies).
$appUrl = [Uri]($dotenv['JARVIS_DATABASE_URL'])
$appPw = [Uri]::UnescapeDataString($appUrl.UserInfo.Split(':', 2)[1])
Invoke-Native 'docker' ($psql + @('-d', 'jarvis', '-c', "ALTER ROLE jarvis_app WITH LOGIN PASSWORD '$appPw'"))
Write-Ok 'jarvis_app can log in (RLS-bound)'

# Tell an installed JARVIS where this set-up lives, so it can offer to use this database (no secrets in the file).
try {
  $jarvisHome = Join-Path $env:LOCALAPPDATA 'JARVIS'
  New-Item -ItemType Directory -Force $jarvisHome | Out-Null
  $src = [ordered]@{ path = $Root; composeProject = 'jarvis'; port = $appUrl.Port; writtenAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
  [IO.File]::WriteAllText((Join-Path $jarvisHome 'source.json'), ($src | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
  Write-Ok 'source.json written (an installed JARVIS can find this database)'
} catch { Write-Warn2 "could not write source.json: $_" }

# ---------------------------------------------------------------- 5. sidecar
Write-Step 'Python ML sidecar'
if (Test-Cmd 'uv') {
  $uvArgs = @('sync', '--project', (Join-Path $Root 'runtimes\ml-sidecar'))
  if ($Voice) {
    $uvArgs += @('--extra', 'voice')
    # NVIDIA GPU: Whisper is ~7x faster there (213 ms vs 1.5 s for a sentence on
    # an RTX 3050); the CPU path alone misses the 1.2 s voice budget.
    if (Test-Cmd 'nvidia-smi') { $uvArgs += @('--extra', 'gpu') }
  }
  if ($FullParsing) { $uvArgs += @('--extra', 'full') }
  # `uv sync` is exact: it would remove a Pocket add-on installed from the app. Keep it when present.
  $pocketPresent = Test-Path (Join-Path $Root 'runtimes\ml-sidecar\.venv\Lib\site-packages\pocket_tts')
  if ($Pocket -or $pocketPresent) { $uvArgs += '--inexact' }
  Invoke-Native 'uv' $uvArgs
  if ($Voice) {
    # Download Whisper + Piper now so voice also works offline later.
    Invoke-Native 'uv' @('run', '--project', (Join-Path $Root 'runtimes\ml-sidecar'), 'python', '-m', 'jarvis_sidecar.voice_runtime')
    Write-Ok 'voice models downloaded (Whisper small, Piper en_US-amy-medium)'
  }
  if ($Pocket) {
    # The same code as the in-app Install button (one implementation); the model is downloaded in the app.
    Invoke-Native 'uv' @('run', '--project', (Join-Path $Root 'runtimes\ml-sidecar'), 'python', '-m', 'jarvis_sidecar.pocket_install')
    Write-Ok 'Pocket voice add-on installed; finish in Voice settings.'
  }
  Write-Ok ("sidecar venv synced" + $(if ($Voice) { ' (+voice)' } else { '' }) + $(if ($FullParsing) { ' (+docling)' } else { '' }))
} else { Write-Warn2 'uv missing; sidecar not installed' }

# ---------------------------------------------------------------- 6. models
Write-Step 'Local models (llama.cpp)'
if ($SkipModels) { Write-Warn2 'model downloads skipped (-SkipModels)' }
else {
  $home2 = Join-Path $env:LOCALAPPDATA 'JARVIS'
  $llamaDir = Join-Path $home2 'llama.cpp'
  $modelDir = Join-Path $home2 'models'
  New-Item -ItemType Directory -Force $llamaDir, $modelDir | Out-Null
  $ProgressPreference = 'SilentlyContinue'
  $rel = 'https://github.com/ggml-org/llama.cpp/releases/download/b12602'
  if (-not (Test-Path (Join-Path $llamaDir 'llama-server.exe'))) {
    $hasNvidia = [bool](Get-Command nvidia-smi -ErrorAction SilentlyContinue)
    # CUDA 12.4 build + its runtime DLLs for NVIDIA cards, otherwise the Vulkan build (works on AMD/Intel).
    $zips = if ($hasNvidia) { @('llama-b12602-bin-win-cuda-12.4-x64.zip', 'cudart-llama-bin-win-cuda-12.4-x64.zip') } else { @('llama-b12602-bin-win-vulkan-x64.zip') }
    foreach ($z in $zips) {
      $tmp = Join-Path $env:TEMP $z
      Invoke-WebRequest "$rel/$z" -OutFile $tmp
      Expand-Archive $tmp -DestinationPath $llamaDir -Force
      Remove-Item $tmp
    }
    Write-Ok "llama.cpp installed ($(if ($hasNvidia) { 'CUDA' } else { 'Vulkan' }))"
  } else { Write-Ok 'llama.cpp present' }
  # A non-reasoning chat model (a reasoning one took minutes for a one-line answer) and the embedding model.
  $files = @(
    @{ name = 'qwen3-4b-instruct.gguf'; url = 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf' },
    @{ name = 'nomic-embed-text.gguf'; url = 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.f16.gguf' }
  )
  foreach ($f in $files) {
    $dest = Join-Path $modelDir $f.name
    if (Test-Path $dest) { Write-Ok "model $($f.name) present"; continue }
    Invoke-WebRequest $f.url -OutFile "$dest.part"
    Move-Item "$dest.part" $dest
    Write-Ok "model $($f.name)"
  }
}

# ---------------------------------------------------------------- 7. desktop
if (-not $SkipDesktop) {
  Write-Step 'Desktop (Tauri)'
  if (Test-Cmd 'rustup') {
    Invoke-Native 'rustup' @('default', 'stable')
    Write-Ok "rust $(rustc --version)"
  } else { Write-Warn2 'rustup missing; desktop build unavailable' }

  $icons = Join-Path $Root 'apps\desktop\src-tauri\icons'
  if (-not (Test-Path (Join-Path $icons 'icon.ico'))) {
    Add-Type -AssemblyName System.Drawing
    $src = Join-Path $env:TEMP 'jarvis-icon-source.png'
    $bmp = New-Object System.Drawing.Bitmap 1024, 1024
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAlias'
    $g.Clear([System.Drawing.Color]::FromArgb(255, 16, 24, 40))
    $font = New-Object System.Drawing.Font 'Segoe UI', 560, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $fmt = New-Object System.Drawing.StringFormat; $fmt.Alignment = 'Center'; $fmt.LineAlignment = 'Center'
    $g.DrawString('J', $font, [System.Drawing.Brushes]::DeepSkyBlue, (New-Object System.Drawing.RectangleF 0, 0, 1024, 1024), $fmt)
    $bmp.Save($src, [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()
    Invoke-Pnpm @('--filter', '@jarvis/desktop', 'tauri', 'icon', $src)
    Write-Ok 'placeholder app icons generated (replace with: pnpm --filter @jarvis/desktop tauri icon <logo.png>)'
  } else { Write-Ok 'app icons present' }
}

# ---------------------------------------------------------------- done
Write-Step 'Summary'
$Summary | ForEach-Object { Write-Host "  $_" }
Write-Host @"

Next:
  pnpm test                          # all TS tests (or: corepack pnpm test)
  pnpm --filter @jarvis/api dev      # backend on 127.0.0.1:4817, reads .env
  pnpm sidecar:dev                   # ML sidecar on 127.0.0.1:8900
  pnpm --filter @jarvis/desktop dev  # desktop app (after bundle-sidecar, see apps/desktop/README.md)
"@
