# Setting up JARVIS

Installing JARVIS as an app (Windows and macOS, one command each) is in [`INSTALL.md`](../INSTALL.md). This page holds what comes after, plus running from source for development.

- [Running from source (development)](#running-from-source-development)
- [Slack and Google scopes](#slack-and-google-scopes)
- [Optional: open it from a phone's browser](#c-optional-open-it-from-a-phone-browser)

---

## Running from source (development)

Run the setup script from `INSTALL.md` without installing (`scripts/setup.ps1` on Windows, `bash scripts/setup.sh` on a Mac; options: `-SkipModels -SkipSystem -SkipDesktop -Voice -FullParsing` and the `--skip-models --skip-system --skip-desktop --voice --full-parsing` equivalents), then:

```bash
pnpm desktop:dev    # the first start compiles the desktop shell and takes several minutes
```

Data is in `%LOCALAPPDATA%\JARVIS` (Windows) or `~/Library/Application Support/JARVIS` (macOS); the secret key is in the OS keychain.

## Slack and Google scopes

Slack (create your own Slack app, install it to your workspace, paste its token into the app): `channels:read`, `channels:history`, `groups:read`, `groups:history`, `im:read`, `im:history`, `mpim:read`, `mpim:history`, `users:read`, `chat:write`. Google: `gmail.readonly`, `calendar.readonly`, `userinfo.email`.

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
