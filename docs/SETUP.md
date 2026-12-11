# Setting up JARVIS

JARVIS runs on one computer: a **MacBook** or a **Windows PC**. It is for one person, and everything (your data, keys and local models) stays on that computer. Pick your system below.

- [MacBook (macOS)](#a-macbook-macos)
- [Windows](#b-windows)
- [Optional: open it from a phone's browser](#c-optional-open-it-from-a-phone-browser)

---

## A. MacBook (macOS)

> **Not yet run on a real Mac.** The Mac script and paths are written from the Windows version and from the code's existing macOS support (Keychain, data folder, API program build, Docker start). Expect a snag or two, and tell me which step fails.

### What you need

| | |
|---|---|
| macOS 13 or newer | **Apple silicon (M1 and later) and Intel Macs both work.** The script detects which you have |
| [Homebrew](https://brew.sh) | the script uses it to install the rest |
| [Docker Desktop for Mac](https://www.docker.com/products/docker-desktop/) | install it and start it once; the script checks it is running |
| Xcode command line tools | `xcode-select --install` (needed to build the desktop app) |
| About 10 GB free | more if you also want the local voice stack |

### Steps

1. **Get the code.**
   ```bash
   git clone <repository address> jarvis
   cd jarvis
   ```
2. **Run the setup script** (safe to run again if it stops half way):
   ```bash
   bash scripts/setup.sh
   ```
   It detects an Apple silicon or Intel Mac, installs Node 24, uv and Rust with Homebrew, runs `pnpm install`, writes a private `.env` with freshly generated secrets, starts PostgreSQL in Docker, applies the database migrations, prepares the Python helper, installs llama.cpp (it uses the Mac's GPU) with the two small local models, and builds the API program for your Mac. Options: `--skip-models`, `--skip-system`, `--skip-desktop`, `--voice`, `--full-parsing`.
3. **Start JARVIS.**
   ```bash
   pnpm desktop:dev
   ```
   The first start compiles the desktop shell and takes several minutes; later starts are quick. JARVIS keeps its secret key in the macOS Keychain (macOS may ask you to allow it) and its data in `~/Library/Application Support/JARVIS`. The quick-add hotkey is **Cmd+Shift+J**.
4. **Finish inside the app.** Enter your name, then in **Settings**:
   - **Models**: choose Free, Paid (add your Claude or other API key) or Local.
   - **Connections** (all optional): Slack, Google (Gmail and Calendar), GitHub for coding jobs.
   - **Backup**: choose a folder for encrypted backups.

### Slack and Google scopes

Slack (create your own Slack app, install it to your workspace, paste its token into the app): `channels:read`, `channels:history`, `groups:read`, `groups:history`, `im:read`, `im:history`, `mpim:read`, `mpim:history`, `users:read`, `chat:write`. Google: `gmail.readonly`, `calendar.readonly`, `userinfo.email`.

### Intel Mac notes

- **Local models are slow** on an Intel Mac (they run on the CPU, not the GPU). Choose **Free** or **Paid** mode in Settings > Models for everyday use, and keep Local for private chats.
- **Docling** (`--full-parsing`) needs PyTorch, which no longer ships Intel Mac builds, so skip that option. The default document reader works without it.
- Homebrew lives in `/usr/local` on an Intel Mac (not `/opt/homebrew`). The script finds it itself; in your own terminal, run `eval "$(/usr/local/bin/brew shellenv)"` if `brew` is not found.
- Use a normal Terminal window. On an Apple silicon Mac, a Terminal set to *Open using Rosetta* is refused by the script, because it would build Intel programs.
- The same code builds for both; the API program and desktop shell are built for whichever Mac you run the script on.

### Mac problems

| Problem | What to try |
|---|---|
| Setup stops at Docker | Open Docker Desktop, wait until it says it is running, run `bash scripts/setup.sh` again |
| `pnpm` is not found | `corepack enable`, then open a new terminal (or use `corepack pnpm`) |
| `node` is older than 24 | `brew install node@24 && brew link --overwrite node@24` |
| The desktop build fails | Run `xcode-select --install`, then `rustup default stable`, then `pnpm desktop:dev` again |
| Local models do not start | `brew install llama.cpp`, then run the script again (it links `llama-server`) |
| macOS blocks an unsigned app | Only for a packaged build; `pnpm desktop:dev` runs from source and is not blocked |

---

## B. Windows

### What you need

| | |
|---|---|
| Windows 11 | |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | install it and start it once; the script does not install it |
| [Node.js 24](https://nodejs.org/) and Git | the script enables pnpm for you |
| About 10 GB free | more if you also want the local voice stack |

### Steps

1. **Get the code.**
   ```powershell
   git clone <repository address> jarvis
   cd jarvis
   ```
2. **Run the setup script** (safe to run again):
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/setup.ps1
   ```
   It installs what is missing (uv, Rust, the Visual Studio C++ build tools, llama.cpp and the small local models), runs `pnpm install`, writes a private `.env`, starts PostgreSQL in Docker, applies the migrations, and prepares the Python helper. Options: `-SkipModels`, `-SkipSystem`, `-SkipDesktop`, `-Voice`, `-FullParsing`.
3. **Start JARVIS.**
   ```powershell
   pnpm desktop:dev
   ```
   The first start compiles the desktop shell and takes several minutes. Data is kept in `%LOCALAPPDATA%\JARVIS`.
4. **Finish inside the app**: the same as step 4 for the Mac (name, Models, Connections, Backup, and the same Slack and Google scopes).

| Problem | What to try |
|---|---|
| Setup stops at Docker | Start Docker Desktop, wait until it says running, run the script again |
| `pnpm` is not found | Run `corepack enable` once in an administrator terminal, or use `corepack pnpm` |

---

## C. Optional: open it from a phone browser

There is **no iOS app**. If you want to reach JARVIS from a phone's browser while it runs on your computer, there is a built-in way. It is optional, and not needed to use JARVIS.

- The computer has to be on and awake. **On a MacBook**, turn on *System Settings → Battery → Options → Prevent automatic sleeping on power adapter when the display is off*, and keep it plugged in. A closed lid sleeps the Mac.
- It goes over **Tailscale**, a private network for your own devices. Nothing is opened to the internet.

Steps, once:

1. Install Tailscale on the computer and on the phone and sign in to the same account. In the Tailscale admin page, under **DNS**, enable **MagicDNS** and **HTTPS Certificates**. On a Mac, `brew install --cask tailscale` works; if the `tailscale` command is not found, use `/Applications/Tailscale.app/Contents/MacOS/Tailscale`.
2. In JARVIS open **Settings → Phone & devices** and switch **Phone access** on.
3. In a terminal on the computer run `tailscale serve --bg 4817`. It prints an address ending in `.ts.net`.
4. In **Phone & devices** press **Make a pairing code** (works once, runs out in 5 minutes). On the phone open the `.ts.net` address in the browser and type the code.

Safety: a paired phone can do everything the app can, so keep a passcode on it, and **Remove** it in Phone & devices if you lose it. With Phone access off nothing listens for a phone. Port 4817 is only on the computer's own loopback address; never forward it on your router. To turn everything off, switch Phone access off and run `tailscale serve reset`. If port 4817 is taken, set `JARVIS_REMOTE_PORT` in `.env`. If the page says the web app is not built, run `pnpm --filter @jarvis/desktop build:vite` and restart JARVIS.

Not working on the phone: voice, and notifications while the app is closed.
