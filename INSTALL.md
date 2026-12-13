# Installing JARVIS

JARVIS runs on one computer (Windows 11 x64, or a Mac with Apple silicon or Intel) for one person. Everything stays on that computer. You get the code, run **one command**, and JARVIS is installed like any other app. The command sets up the tools it needs, builds the app on your machine and installs it.

Contents: [Windows](#windows) / [macOS](#macos) / [Your data](#your-data) / [Share JARVIS without sharing code](#share-jarvis-without-sharing-code)

## Windows

**You need:** Windows 11 (64-bit), [Git](https://git-scm.com/), [Node.js 24](https://nodejs.org/), [Docker Desktop](https://www.docker.com/products/docker-desktop/) (install it and start it once), and about 10 GB free. The script installs the rest (uv, Rust, the Visual Studio C++ build tools, local model files) with winget; Windows may ask for permission once for the build tools.

```powershell
git clone https://github.com/ancoor/jarvis.git jarvis
cd jarvis
powershell -ExecutionPolicy Bypass -File scripts/install.ps1
```

**What it does:** runs `scripts/setup.ps1` (tools, `pnpm install`, a private `.env` with generated secrets, the PostgreSQL database in Docker, the Python helper, local models), builds the API program and the desktop app (the first build takes several minutes), stops JARVIS if it is running, installs it for your Windows user (no administrator rights; Start menu and desktop shortcut) and starts it. Options: `-SkipSetup` (setup already done), `-NoLaunch`.

**Start it:** the JARVIS shortcut on the desktop or in the Start menu.

**Upgrade:** `git pull`, then run the same command again. It replaces the app in place; your data and saved keys are kept.

**Uninstall:** Settings > Apps > Installed apps > JARVIS > Uninstall. By default this **keeps your data** (database, saved keys, settings), so a later reinstall picks up where you left off. To remove everything, tick **Delete the application data** on the uninstall screen (it is unticked by default). That also removes JARVIS's own database (Docker needs to be running; if it is not, what remains is listed in `%TEMP%jarvis-purge.log`), its keychain entries, its settings folder and downloaded models. A silent uninstall (`/S`) always keeps your data. Local models are kept if a source setup also uses them. See [Your data](#your-data).

**Troubleshooting**

| Problem | What to try |
|---|---|
| Stops at Docker | Start Docker Desktop, wait until it says it is running, run the command again |
| `pnpm` is not found | Run `corepack enable` once in an administrator terminal, or open a new terminal |
| C++ build tools missing after setup | Reboot once (or accept the Windows permission prompt), then run the command again |
| The build fails | Run with the setup step skipped to see only the build: `scripts/install.ps1 -SkipSetup` |
| JARVIS says it cannot reach its database | Make sure Docker Desktop is running; JARVIS starts the database itself |

## macOS

**You need:** macOS 13 or newer (Apple silicon or Intel), [Homebrew](https://brew.sh), [Docker Desktop](https://www.docker.com/products/docker-desktop/) (install it and start it once), the Xcode command line tools (`xcode-select --install`), and about 10 GB free. The script installs Node 24, git, uv and Rust with Homebrew. Use a normal Terminal window (not "Open using Rosetta").

```bash
git clone https://github.com/ancoor/jarvis.git jarvis
cd jarvis
bash scripts/install.sh
```

**What it does:** runs `scripts/setup.sh` (the same steps as on Windows), builds the API program and `JARVIS.app` for your Mac, stops JARVIS if it is running, copies it to `/Applications` (or `~/Applications` if that is not writable) and starts it. Options: `--skip-setup`, `--no-launch`; anything else (`--skip-models`, `--voice`) goes to `setup.sh`. Not yet run on a real Mac: if a step fails, the message names it.

**Start it:** Launchpad, Spotlight (Cmd+Space, "JARVIS") or the Applications folder. Quick-add hotkey: Cmd+Shift+J.

**Upgrade:** `git pull`, then run the same command again.

**Uninstall:** drag `JARVIS.app` to the Bin. This keeps your data. To remove it too, by hand: delete `~/Library/Application Support/ai.jarvis.desktop` (and `~/Library/Application Support/JARVIS` for models, unless a source setup uses them); with Docker running, `docker rm -f jarvis-app-postgres-1` and `docker volume rm jarvis-app_jarvis-pg`; and delete the Keychain items with service `jarvis` (accounts `db-admin-password`, `db-app-password`, and `master-key` only if nothing else of yours uses it), for example `security delete-generic-password -s jarvis -a db-app-password`. See [Your data](#your-data).

**Intel Macs:** local models run on the CPU and are slow; use Free or Paid mode day to day, and skip `--full-parsing`.

**Troubleshooting**

| Problem | What to try |
|---|---|
| Stops at Docker | Open Docker Desktop, wait until it says it is running, run the command again |
| `pnpm` is not found | `corepack enable`, then open a new terminal |
| `node` older than 24 | `brew install node@24 && brew link --overwrite node@24` |
| The build fails | `xcode-select --install`, `rustup default stable`, run again |
| Keychain asks for permission | Choose Always Allow; JARVIS keeps its secret key there |

## Your data

- **Where it lives.** The installed app keeps its database in its own Docker project, `jarvis-app` (volume `jarvis-app_jarvis-pg`, port 5434 or the next free one), logins in the OS keychain (service `jarvis`), settings in `%LOCALAPPDATA%ai.jarvis.desktop` (macOS: `~/Library/Application Support/ai.jarvis.desktop`) and models in `%LOCALAPPDATA%JARVIS`.
- **Reinstalling.** Because uninstall keeps all of that, installing again finds it and goes straight to starting the database. Nothing is set up twice.
- **Using a developer setup's data.** If you ran `scripts/setup.ps1` / `setup.sh` from a clone, the first start offers to use that database instead (project `jarvis`, port 5433, its own logins copied from the clone's `.env`). That data is never modified or deleted by JARVIS, and the uninstall option above refuses to delete it (nothing is removed; the log says why). Choosing "Start fresh" later makes a separate database and leaves the old one alone. The master key is the same keychain entry for both, so settings saved by the desktop app open in either. Data written by running the API directly with the `.env` key (`pnpm --filter @jarvis/api dev`) was encrypted with that key and does not open with the keychain one.
- **Moving to a new computer.** **Settings > Backup** writes encrypted backups to a folder you choose and shows a recovery key, and can verify them, but there is no one-click restore in the app yet. By hand (not tested end to end): on the old computer `docker exec jarvis-app-postgres-1 pg_dump -U postgres -Fc jarvis > jarvis.dump`; on the new one install JARVIS, finish first start, then `docker exec -i jarvis-app-postgres-1 pg_restore -U postgres -d jarvis --clean --if-exists < jarvis.dump`. The master key stays in the old computer's keychain, so saved API keys and other encrypted settings must be entered again.

## After installing

Enter your name, then in **Settings**: **Models** (Free, Paid with your Claude or other API key, or Local), **Connections** (all optional: Slack, Google, GitHub) and **Backup** (a folder for encrypted backups). Slack and Google scopes, and opening JARVIS from a phone browser, are in [`docs/SETUP.md`](docs/SETUP.md).

Developing instead of just using it? `pnpm desktop:dev` runs from source after the setup script; see [`docs/SETUP.md`](docs/SETUP.md).

## Share JARVIS without sharing code

`pnpm package` builds an installer file you can send to someone, without giving them the repository.

```bash
pnpm install
pnpm package            # or on Apple silicon, for Intel Macs too: pnpm package --arch x64
```

(Run the setup script first on a fresh machine so the build tools exist.) The result is in `installers/`: `JARVIS-<version>-windows-x64.exe` on Windows, `JARVIS-<version>-macos-arm64.dmg` or `-macos-x64.dmg` on a Mac, plus `SHA256SUMS.txt` so the receiver can check the download.

- **Each installer must be built on its own OS.** Tauri cannot build a macOS app from Windows or the reverse. The Intel `.dmg` on an Apple silicon Mac needs `rustup target add x86_64-apple-darwin` and `JARVIS_SEA_NODE` pointing at an official x64 Node binary.
- **The Windows installer is unsigned.** SmartScreen warns on first run: click **More info**, then **Run anyway**.
- **The macOS app is ad-hoc signed, not notarized.** After dragging JARVIS to Applications, the first open is blocked: go to System Settings > Privacy & Security and click **Open Anyway**.
- **The receiver still needs Docker Desktop** (JARVIS guides them through it on first start; see [`docs/design/INSTALLER-DOCKER-FLOW.md`](docs/design/INSTALLER-DOCKER-FLOW.md)). Voice and rich document parsing are not part of the installed app. Background: [`docs/design/INSTALLER.md`](docs/design/INSTALLER.md).
- **Honest note on protecting the code.** The API is a JavaScript program bundled inside the executable. It is minified and has no source maps, so it is not plainly readable, but anyone determined can extract and read it. Treat this as "not casually visible", not as protection. Keep secrets out of the build; they are never in it (keys are generated on the receiver's computer and kept in their keychain).
