#!/usr/bin/env bash
# One-shot, idempotent dev setup for JARVIS on macOS (a MacBook as the host). Safe to re-run.
# The Windows equivalent is scripts/setup.ps1.
#
#   bash scripts/setup.sh [--skip-system] [--skip-models] [--skip-desktop] [--voice] [--pocket] [--full-parsing]
#   --pocket  also adds the optional Pocket speaking voice (implies --voice; Piper stays the default).
#             The model itself is downloaded in the app, in Voice settings.
#
# NOT YET RUN ON A MAC: written from the Windows script and the code's macOS paths. If a step fails, the message says which;
# fix it and run the script again.
set -uo pipefail

SKIP_SYSTEM=0; SKIP_MODELS=0; SKIP_DESKTOP=0; VOICE=0; POCKET=0; FULL=0
for a in "$@"; do
  case "$a" in
    --skip-system) SKIP_SYSTEM=1 ;; --skip-models) SKIP_MODELS=1 ;; --skip-desktop) SKIP_DESKTOP=1 ;;
    --voice) VOICE=1 ;; --pocket) POCKET=1; VOICE=1 ;; --full-parsing) FULL=1 ;;
    *) echo "unknown option: $a"; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
SUMMARY=()
step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }
ok()   { printf '    \033[32mok:\033[0m %s\n' "$1"; SUMMARY+=("ok    $1"); }
warn() { printf '    \033[33mwarn:\033[0m %s\n' "$1"; SUMMARY+=("WARN  $1"); }
die()  { printf '\n\033[31mstopped:\033[0m %s\n' "$1"; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
hex()  { openssl rand -hex "$1"; }

[ "$(uname -s)" = "Darwin" ] || die "this script is for macOS. On Windows use scripts/setup.ps1."

# Apple silicon (arm64) and Intel (x86_64) Macs are both supported. Homebrew lives in /opt/homebrew on Apple silicon and /usr/local on Intel.
ARCH="$(uname -m)"
if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then
  die 'this terminal is running under Rosetta (an Intel terminal on an Apple silicon Mac). Open Terminal normally (not "Open using Rosetta"), then run this script again.'
fi
for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
  if ! command -v brew >/dev/null 2>&1 && [ -x "$b" ]; then eval "$("$b" shellenv)"; fi
done
INTEL=0; [ "$ARCH" = "x86_64" ] && INTEL=1
printf 'Mac type: %s
' "$([ "$INTEL" = 1 ] && echo 'Intel (x86_64)' || echo 'Apple silicon (arm64)')"

# ---------------------------------------------------------------- 1. tools
step 'System tools (Homebrew)'
if ! have brew; then
  if [ "$SKIP_SYSTEM" = 1 ]; then warn 'Homebrew missing (skipped: --skip-system)'
  else die 'Homebrew is not installed. Install it from https://brew.sh, open a new terminal, and run this script again.'; fi
fi
brew_install() { # formula-or-cask  command  [--cask]
  local pkg="$1" cmd="$2" kind="${3:-}"
  if have "$cmd"; then ok "$cmd already installed"; return; fi
  if [ "$SKIP_SYSTEM" = 1 ]; then warn "$cmd missing (skipped: --skip-system)"; return; fi
  echo "    installing $pkg via Homebrew..."
  # shellcheck disable=SC2086
  brew install $kind "$pkg" >/dev/null 2>&1 || warn "brew could not install $pkg"
  if have "$cmd"; then ok "$cmd installed"; else warn "$cmd still not found after installing $pkg (open a new terminal and run again)"; fi
}
have brew && {
  brew_install node@24 node
  brew_install git git
  brew_install uv uv
  brew_install rustup rustup
  brew_install --cask docker docker  # Docker Desktop
}
# node@24 is keg-only on some Homebrew setups
if have brew && ! have node && [ -x "$(brew --prefix node@24 2>/dev/null)/bin/node" ]; then export PATH="$(brew --prefix node@24)/bin:$PATH"; fi
have node || die 'Node is not available. Install Node 24 (brew install node@24) and run this script again.'
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 24 ] || die "Node 24 or newer is needed (found $(node -v)). Run: brew install node@24 && brew link --overwrite node@24"
if ! xcode-select -p >/dev/null 2>&1; then warn 'Xcode command line tools are missing (needed to build the desktop app). Run: xcode-select --install'; fi
have docker || die 'Docker is not installed. Install Docker Desktop (https://www.docker.com/products/docker-desktop/), start it once, and run this script again.'
docker info >/dev/null 2>&1 || die 'Docker is installed but not running. Open Docker Desktop, wait until it says it is running, and run this script again.'
ok 'docker is running'

# ---------------------------------------------------------------- 2. node workspace
step 'Node workspace'
corepack enable >/dev/null 2>&1 || warn 'corepack enable failed; use "corepack pnpm" instead of "pnpm"'
PNPM="pnpm"; have pnpm || PNPM="corepack pnpm"
$PNPM install || die 'pnpm install failed'
ok 'pnpm install'
if $PNPM --filter @jarvis/desktop build:vite; then ok 'web app built (apps/desktop/dist): this is what a phone opens'
else warn 'could not build the web app; phone access needs it: pnpm --filter @jarvis/desktop build:vite'; fi

# ---------------------------------------------------------------- 3. .env
step '.env'
if [ ! -f .env ]; then
  APP_PW="$(hex 16)"
  sed -e "s|^JARVIS_DATABASE_URL=.*|JARVIS_DATABASE_URL=postgres://jarvis_app:${APP_PW}@127.0.0.1:5433/jarvis|" \
      -e "s|^JARVIS_API_TOKEN=.*|JARVIS_API_TOKEN=$(hex 24)|" \
      -e "s|^JARVIS_MASTER_KEY_HEX=.*|JARVIS_MASTER_KEY_HEX=$(hex 32)|" \
      -e "s|^JARVIS_SIDECAR_TOKEN=.*|JARVIS_SIDECAR_TOKEN=$(hex 24)|" \
      .env.example > .env
  chmod 600 .env
  ok '.env created with generated secrets (gitignored)'
else ok '.env exists (left unchanged)'; fi
envval() { grep -E "^$1=" .env | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'"; }

# ---------------------------------------------------------------- 4. database
step 'PostgreSQL 16 + pgvector'
COMPOSE=(docker compose --env-file .env -f infrastructure/docker-compose.yml)
"${COMPOSE[@]}" up -d --wait || die 'could not start the database container'
ok 'postgres container healthy'
PSQL=("${COMPOSE[@]}" exec -T postgres psql -U postgres -v ON_ERROR_STOP=1 -tA)
if [ "$("${PSQL[@]}" -d postgres -c "SELECT 1 FROM pg_database WHERE datname = 'jarvis_test'" | tr -d '[:space:]')" != "1" ]; then
  "${PSQL[@]}" -d postgres -c 'CREATE DATABASE jarvis_test' >/dev/null || die 'could not create jarvis_test'
fi
ok 'databases jarvis + jarvis_test'
JARVIS_PG_ADMIN_URL="$(envval JARVIS_PG_ADMIN_URL)" $PNPM --filter @jarvis/database migrate || die 'database migrations failed'
ok 'migrations applied + provider catalog seeded'
# The API connects as jarvis_app (not a superuser, so row-level security applies). Its password is the one in JARVIS_DATABASE_URL.
APP_URL="$(envval JARVIS_DATABASE_URL)"
APP_PW="$(printf '%s' "$APP_URL" | sed -E 's|^[a-z]+://[^:]+:([^@]*)@.*$|\1|')"
"${PSQL[@]}" -d jarvis -c "ALTER ROLE jarvis_app WITH LOGIN PASSWORD '${APP_PW}'" >/dev/null || die 'could not give jarvis_app a login'
ok 'jarvis_app can log in (RLS-bound)'

# Tell an installed JARVIS where this set-up lives, so it can offer to use this database (no secrets in the file).
SRC_DIR="$HOME/Library/Application Support/JARVIS"
SRC_PORT="$(printf '%s' "$APP_URL" | sed -E 's|^.*@[^:/]+:([0-9]+)/.*$|\1|')"
json_escape() { printf '%s' "$1" | sed -e 's|\\|\\\\|g' -e 's|"|\\"|g'; }
if mkdir -p "$SRC_DIR" && printf '{"path":"%s","composeProject":"jarvis","port":%s,"writtenAt":"%s"}\n' "$(json_escape "$ROOT")" "${SRC_PORT:-5433}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$SRC_DIR/source.json"; then ok 'source.json written (an installed JARVIS can find this database)'
else warn 'could not write source.json'; fi

# ---------------------------------------------------------------- 5. python sidecar
step 'Python ML sidecar'
if have uv; then
  UV_ARGS=(sync --project runtimes/ml-sidecar)
  if [ "$VOICE" = 1 ]; then
    have brew && { brew list portaudio >/dev/null 2>&1 || brew install portaudio >/dev/null 2>&1 || warn 'could not install portaudio (needed by the voice stack)'; }
    UV_ARGS+=(--extra voice)
  fi
  if [ "$FULL" = 1 ]; then
    if [ "$INTEL" = 1 ]; then warn '--full-parsing (Docling) needs PyTorch, which no longer publishes Intel Mac builds; it will probably fail here. The default document reader (MarkItDown) is used without it.'; fi
    UV_ARGS+=(--extra full)
  fi
  # `uv sync` is exact: it would remove a Pocket add-on installed from the app. Keep it when present.
  if [ "$POCKET" = 1 ] || ls runtimes/ml-sidecar/.venv/lib/python*/site-packages/pocket_tts >/dev/null 2>&1; then UV_ARGS+=(--inexact); fi
  uv "${UV_ARGS[@]}" && ok 'sidecar venv synced' || warn 'uv sync failed'
  if [ "$VOICE" = 1 ]; then uv run --project runtimes/ml-sidecar python -m jarvis_sidecar.voice_runtime && ok 'voice models downloaded' || warn 'voice models did not download'; fi
  # The same code as the in-app Install button (one implementation); the model is downloaded in the app.
  if [ "$POCKET" = 1 ]; then uv run --project runtimes/ml-sidecar python -m jarvis_sidecar.pocket_install && ok 'Pocket voice add-on installed; finish in Voice settings.' || warn 'Pocket add-on did not install'; fi
else warn 'uv missing; sidecar not installed'; fi

# ---------------------------------------------------------------- 6. local models
step 'Local models (llama.cpp)'
if [ "$SKIP_MODELS" = 1 ]; then warn 'model downloads skipped (--skip-models)'
else
  HOME_DIR="$HOME/Library/Application Support/JARVIS"
  mkdir -p "$HOME_DIR/llama.cpp" "$HOME_DIR/models"
  if [ ! -e "$HOME_DIR/llama.cpp/llama-server" ]; then
    have llama-server || { have brew && brew install llama.cpp >/dev/null 2>&1; }
    if have llama-server; then ln -sf "$(command -v llama-server)" "$HOME_DIR/llama.cpp/llama-server"; ok "llama.cpp linked ($([ "$INTEL" = 1 ] && echo 'CPU on an Intel Mac: local models will be slow, Free or Paid mode is faster' || echo 'Metal, uses the Mac GPU'))"
    else warn 'could not install llama.cpp (brew install llama.cpp); local models will not run until it is there'; fi
  else ok 'llama.cpp present'; fi
  fetch() { # name url
    local dest="$HOME_DIR/models/$1"
    if [ -f "$dest" ]; then ok "model $1 present"; return; fi
    if curl -fL --progress-bar -o "$dest.part" "$2"; then mv "$dest.part" "$dest"; ok "model $1"; else rm -f "$dest.part"; warn "model $1 did not download"; fi
  }
  fetch qwen3-4b-instruct.gguf 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf'
  fetch nomic-embed-text.gguf 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.f16.gguf'
fi

# ---------------------------------------------------------------- 7. desktop
if [ "$SKIP_DESKTOP" = 0 ]; then
  step 'Desktop (Tauri)'
  if have rustup; then
    rustup show active-toolchain >/dev/null 2>&1 || rustup default stable
    ok "rust $(rustc --version 2>/dev/null)"
    # The desktop shell starts the API as a bundled program; build it for this Mac.
    node apps/desktop/scripts/bundle-sidecar.mjs && ok 'API sidecar built for this Mac' || warn 'could not build the API sidecar: node apps/desktop/scripts/bundle-sidecar.mjs'
  else warn 'rustup missing; desktop build unavailable (brew install rustup && rustup default stable)'; fi
fi

step 'Summary'
printf '%s\n' "${SUMMARY[@]}"
printf '\nNext: pnpm desktop:dev   (the first start compiles the desktop shell and takes several minutes)\n'
printf 'For a phone: docs/SETUP.md, Part 2.\n'
