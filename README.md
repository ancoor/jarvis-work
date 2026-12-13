# JARVIS

A personal AI operating system: single user, Windows-first desktop app, with user-selected **Free**, **Paid** (Claude first-class) or **Local** AI modes.

This repository is a read-only mirror of the work part of JARVIS (tasks, inbox, develop, chat, today, research, connections, settings). It is overwritten on every sync from the private source.

## Status

Phase 1 complete: chat works end to end in Free, Paid (Claude) and Local modes. Phase 2 (memory, workspaces, files) next.

| Area | State |
|---|---|
| Monorepo (pnpm + Turborepo + strict TypeScript) | Done |
| `@jarvis/contracts`: AI provider contracts | Done |
| `@jarvis/ai-provider-manager`: mode policy engine (mode resolution, eligibility, fallback) | Done |
| Anthropic adapter (streaming, tools, structured output, vision, prompt caching, token counting, error classification) | Done |
| Gemini adapter (Interactions API: streaming, tools, structured output, vision, thinking level, error classification) | Done |
| OpenAI-compatible adapter (OpenAI, Groq, OpenRouter, Mistral, LM Studio, llama.cpp, vLLM...) | Done |
| Ollama adapter (capability + context discovery, keep_alive, loaded-model/VRAM view) | Done |
| Router execution: select, budget gate, execute, retry/fallback/pause, session lock, routing records | Done |
| Budgets: daily/monthly/provider/workspace/project/workflow/agent limits, cost estimates, confirmation threshold | Done |
| `@jarvis/secrets`: envelope encryption (AES-256-GCM), master-key rotation, keychain/passphrase providers | Done |
| `@jarvis/database`: SQL migrations with forced RLS + UUIDv7, scoped sessions, repositories, isolation test | Done |
| `@jarvis/api`: headless backend with token auth, provider management, SSE chat through the router | Done |

## Setup

JARVIS runs on one computer, a **MacBook** or a **Windows PC**, for one person. Everything stays on that computer. (The same steps, with more detail and troubleshooting, are in [`docs/SETUP.md`](docs/SETUP.md).)

### MacBook (macOS)

> Works for Apple silicon and Intel Macs (the script detects which). Not yet run on a real Mac: if a step fails, note which one. On an Intel Mac, local models run on the CPU and are slow, so use Free or Paid mode day to day; skip `--full-parsing` there.

You need: macOS 13+, [Homebrew](https://brew.sh), [Docker Desktop](https://www.docker.com/products/docker-desktop/) (installed and started once), and the Xcode command line tools (`xcode-select --install`).

```bash
git clone https://github.com/ancoor/jarvis.git jarvis
cd jarvis
bash scripts/setup.sh      # safe to re-run; options: --skip-models --skip-system --skip-desktop --voice --full-parsing
pnpm desktop:dev           # first start compiles the desktop shell (several minutes)
```

`setup.sh` installs Node 24, uv and Rust with Homebrew, runs `pnpm install`, writes a gitignored `.env` with generated secrets, starts PostgreSQL in Docker, applies the migrations, prepares the Python helper, installs llama.cpp and the two small local models, and builds the API program for your Mac. Data lives in `~/Library/Application Support/JARVIS`; the secret key is in the macOS Keychain.

### Windows

You need: Windows 11, [Docker Desktop](https://www.docker.com/products/docker-desktop/) (installed and started once), [Node.js 24](https://nodejs.org/) and Git.

```powershell
git clone https://github.com/ancoor/jarvis.git jarvis
cd jarvis
powershell -ExecutionPolicy Bypass -File scripts/setup.ps1   # safe to re-run; options: -SkipModels -SkipSystem -SkipDesktop -Voice -FullParsing
pnpm desktop:dev
```

### Then, inside the app

Enter your name, then in **Settings**: **Models** (Free, Paid with your Claude or other API key, or Local), **Connections** (all optional: Slack, Google, GitHub), and **Backup** (a folder for encrypted backups).

Slack scopes: `channels:read`, `channels:history`, `groups:read`, `groups:history`, `im:read`, `im:history`, `mpim:read`, `mpim:history`, `users:read`, `chat:write`. Google: `gmail.readonly`, `calendar.readonly`, `userinfo.email`.

### Optional: a phone's browser

There is no iOS app. If you want, Settings > Phone & devices lets a phone open JARVIS in its browser over Tailscale (a private network), paired with a one-time code. See section C of [`docs/SETUP.md`](docs/SETUP.md). On a MacBook, keep it plugged in and stop it sleeping, or the phone cannot reach it.

### Everyday commands

```bash
pnpm test                          # all TS tests (no build step: native type stripping)
pnpm typecheck
pnpm --filter @jarvis/database test:integration   # RLS isolation against the local DB
pnpm api:dev                       # backend on 127.0.0.1:4817 (reads .env)
pnpm sidecar:dev                   # ML sidecar on 127.0.0.1:8900
pnpm db:up / pnpm db:down          # start/stop Postgres
```

If `pnpm` isn't on your PATH, run `corepack enable` once (as administrator on Windows), or prefix commands with `corepack` (`corepack pnpm test`). For the desktop app, see [`apps/desktop/README.md`](apps/desktop/README.md).

## Repository layout

```text
apps/        desktop (Tauri) and api (Fastify)  - coming in Phase 1
modules/     domain modules of the modular monolith
packages/    shared contracts and SDKs
runtimes/    ML sidecar, workers                 - later phases
docs/        setup, design standard, agent notes
```

## Working rules

Development agents must follow [`AGENTS.md`](AGENTS.md).
