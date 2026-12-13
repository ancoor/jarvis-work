#!/usr/bin/env bash
# Install JARVIS as a real macOS app (Apple silicon or Intel) from this source checkout.
# Safe to re-run: it upgrades in place; your data and keychain entries are kept.
#
#   bash scripts/install.sh [--skip-setup] [--no-launch]
#   Other options (--skip-models, --voice, ...) are passed on to scripts/setup.sh.
#
# NOT YET RUN ON A MAC: if a step fails, the message says which; fix it and run again.
set -uo pipefail

SKIP_SETUP=0; LAUNCH=1; SETUP_ARGS=()
for a in "$@"; do
  case "$a" in
    --skip-setup) SKIP_SETUP=1 ;;
    --no-launch) LAUNCH=0 ;;
    *) SETUP_ARGS+=("$a") ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }
die()  { printf '\n\033[31mstopped:\033[0m %s\n' "$1"; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

[ "$(uname -s)" = "Darwin" ] || die 'this script is for macOS. On Windows use scripts/install.ps1.'
if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then
  die 'this terminal runs under Rosetta. Open Terminal normally (not "Open using Rosetta") and run this again.'
fi
for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
  if ! have brew && [ -x "$b" ]; then eval "$("$b" shellenv)"; fi
done
export PATH="$HOME/.cargo/bin:$PATH"

# 1. setup
if [ "$SKIP_SETUP" = 1 ]; then echo 'Skipping setup (--skip-setup).'
else
  step 'Setup (scripts/setup.sh)'
  bash "$ROOT/scripts/setup.sh" ${SETUP_ARGS[@]+"${SETUP_ARGS[@]}"} || die 'setup.sh failed. Fix what it reported, then run this script again.'
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if ! have brew && [ -x "$b" ]; then eval "$("$b" shellenv)"; fi
  done
  export PATH="$HOME/.cargo/bin:$PATH"
fi
have node  || die 'node was not found. Run without --skip-setup, or open a new terminal and try again.'
have rustc || die 'rust was not found (brew install rustup && rustup default stable). Run without --skip-setup, or open a new terminal.'

# 2. build
step 'Building the API program'
node apps/desktop/scripts/bundle-sidecar.mjs || die 'could not build the API program.'

step 'Building the desktop app (the first build takes several minutes)'
BUNDLE_DIR="$ROOT/apps/desktop/src-tauri/target/release/bundle/macos"
rm -rf "$BUNDLE_DIR"
PNPM="pnpm"; have pnpm || PNPM="corepack pnpm"
$PNPM --filter @jarvis/desktop exec tauri build --bundles app || die 'the desktop build failed.'
APP_SRC="$BUNDLE_DIR/JARVIS.app"
[ -d "$APP_SRC" ] || die "the build finished but $APP_SRC was not found."

# 3. install
step 'Installing'
if pgrep -x jarvis-desktop >/dev/null 2>&1 || pgrep -x jarvis-api >/dev/null 2>&1; then
  echo '    stopping the running JARVIS...'
  osascript -e 'tell application "JARVIS" to quit' >/dev/null 2>&1 || true
  sleep 3
  pkill -x jarvis-desktop 2>/dev/null || true
  pkill -x jarvis-api 2>/dev/null || true
  sleep 1
fi
DEST_DIR="/Applications"
if [ ! -w "$DEST_DIR" ]; then DEST_DIR="$HOME/Applications"; mkdir -p "$DEST_DIR"; fi
rm -rf "$DEST_DIR/JARVIS.app"
cp -R "$APP_SRC" "$DEST_DIR/JARVIS.app" || die "could not copy the app to $DEST_DIR."
# Built here, so it is not quarantined; clear the flag anyway in case the checkout came from a download.
xattr -dr com.apple.quarantine "$DEST_DIR/JARVIS.app" 2>/dev/null || true

step 'Done'
echo "JARVIS is installed at $DEST_DIR/JARVIS.app"
echo '  - Start it from Launchpad, Spotlight (Cmd+Space, "JARVIS") or the Applications folder.'
echo '  - Your data and the Keychain entry were kept. To upgrade later: git pull, then run this script again.'
echo '  - Uninstall: drag JARVIS.app to the Bin. See INSTALL.md for data locations.'
if [ "$LAUNCH" = 1 ]; then echo 'Starting JARVIS...'; open "$DEST_DIR/JARVIS.app"; else echo 'Not started (--no-launch).'; fi
