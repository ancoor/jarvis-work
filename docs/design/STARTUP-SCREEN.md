# Startup screen (Splash) design spec

Status: design spec, not built. Applies to `Splash` in `apps/desktop/src/App.tsx`, `.splash` in `styles.css`, `remote.css` (phone). Follows `DESIGN-STANDARD.md`.

## Critique of the current render

Rendered the current splash (840x500, error state) and read it. Findings:

- Three bare items on a flat field: wordmark, one line of text, a button. No sense of progress, nothing says what JARVIS is waiting for. Fails "honest states" and "ambient awareness".
- "Starting JARVIS..." is a single dead state for 30 s, then `Could not start: backend did not become ready` in raw `--bad` text. Jargon ("backend"), no reason, no hint of what the owner can do.
- The error is permanent and the loading state has its own 30 s clock, so a cold Docker (1-3 min, shell allows 180 s) is reported as a failure while the shell is still working. The UI must never time out on its own: only the shell's verdict ends a stage.
- Button label "Try again" on a ghost button is fine, but it is the only affordance and sits 30 px below red text with no container.

## Layout (desktop, content centred in the window; design width 840, works to any size)

One centred column, `width: min(420px, 100% - 32px)`, vertically centred (keep `.splash` flex centring), `gap: var(--sp-6)`.

1. Wordmark `JARVIS` (`.brand.big`, unchanged).
2. Progress block (one `.splash-card`, `surface-primary`, 1px `--border-subtle`, `--radius-lg`, padding `--sp-5`, `--shadow-2`; the only glow on screen is on the bar fill):
   - Row A: headline (current stage copy, `--fs-body-lg`, `--text-primary`, 500) left, percentage right (`--fs-body`, `--text-secondary`, tabular-nums, e.g. `42%`).
   - Row B (`margin-top: var(--sp-3)`): bar track 6 px high, `--radius-sm`, fill `--surface-tertiary`; fill `--brand-primary` with `--glow`-style shadow `0 0 12px rgba(37,188,232,.35)` only while running. Full width of the card.
   - Row C (`margin-top: var(--sp-4)`): stage list, 4 rows of 28 px (see below). Hidden on phone.
   - Row D: hint line (only when slow), `--fs-small`, `--text-muted`, `margin-top: var(--sp-3)`.
3. Nothing else. No second button, no skip, no spinner next to the bar (the bar is the activity indicator).

### Stage list rows

Each row: 16 px status glyph, label `--fs-small`, optional right-aligned elapsed `--fs-label` `--text-muted` tabular-nums.

- Done: check icon `--status-success`, label `--text-secondary`.
- Current: small ring `--brand-primary` (static 2 px ring with a 90deg arc; arc rotates only when motion allowed), label `--text-primary`.
- Waiting: hollow circle `--text-disabled`, label `--text-muted`.
- Failed: x icon `--status-danger`, label `--text-primary`.
Colour is never alone: the glyph shape differs for every state and the current row also has weight 500.

## Stages, copy and honest percentage

Only stages that are actually needed are shown. If Docker is already running, the "Docker" row shows as Done immediately (it does not vanish, so the list keeps its shape), and the bar starts at the completed stages' share.

| # | Stage id | Row label | Headline while current | Real "done" signal (confirmed, never guessed) | Weight |
|---|----------|-----------|------------------------|-----------------------------------------------|--------|
| 1 | `docker` | Docker | Waiting for Docker to start | `docker info` succeeds (`docker_ready`) | 55 |
| 2 | `database` | Database | Starting the database | DB port accepts connections (`port_open`) | 20 |
| 3 | `engine` | Engine | Starting the JARVIS engine | `Api.connect()` + `health()` return OK | 25 |
| 4 | `ready` | Ready | Ready | all above confirmed | - |

Weights are time-share estimates from the owner's cold-start experience (Docker boot dominates), not claims about work done. They are constants in one place.

### How the percentage is computed

`pct = 100 * (sum(weight of confirmed stages) + weight(current) * within) / sum(weight of stages needed this run)`

- Confirmed stages contribute their full weight, only when their signal above is true. This is the only way the bar passes a stage boundary.
- `within` for the current stage is time-eased and capped: `within = 0.92 * (1 - exp(-elapsedInStage / tau))`, with tau = 40 s (docker), 5 s (database), 6 s (engine). It can approach but never reach 1. So the bar slows down as it nears the end of a stage and waits for confirmation instead of lying that it finished. Docker therefore sits at about 45-50% when slow, not at 54.9%.
- The shown value is monotonic (never moves backwards) and rounded down to an integer. 100% is shown only at `ready`.
- On a stage confirmation the fill animates to the new value at `--dur` (200 ms); between confirmations it advances smoothly with the eased value, updated at most 4 times a second.
- Re-renormalise when a stage turns out to be unneeded (Docker already up): the bar jumps to its new share in one 200 ms step. This is honest because those stages really are done.
- The bar is determinate-looking but the copy never promises a time. No "about 2 minutes left".

### Signal contract (for the engineer)

Shell: `resources::ensure` reports the current stage and its start time (event `startup://stage` or a polled `startup_status` command): `{stage, stageStartedAtMs, failed?: {stage, reason}}`. The webview polls every 1 s and, in parallel, tries `Api.connect()` with back-off; there is no UI-side deadline. A stage is `failed` only when the shell says so (Docker not installed, `docker compose up` failed, Docker 180 s timeout, DB 90 s timeout) or the engine stage exceeds 60 s after the DB is confirmed. The phone has no shell: it polls the PC's health and shows the single headline from the PC's last reported stage, or "Waiting for your PC" (below).

## States

1. Starting (default). As laid out. `role=status` headline updates as stages change.
2. Slow (total elapsed > 60 s, or current stage over 2x its tau, and still no failure). Hint line appears (fade 200 ms), copy depends on stage: docker: `Docker is taking longer than usual. This can take a few minutes the first time. Still waiting (1:15).`; database/engine: `This is taking longer than usual. Still working (1:15).` Elapsed `m:ss` ticks every second in the hint only, not announced. No new button: waiting is fine.
3. Failed. Bar fill turns `--status-danger` and freezes at its value (no glow). Failed row shows the x. Card shows, replacing the hint line, a reason block and one Retry action:
   - Reason (plain, `--fs-body`, `--text-primary`), one sentence of cause and one of what to do, by cause:
     - Docker missing: `Docker isn't installed, so the database can't start. Install Docker Desktop, then retry.`
     - Docker timeout: `Docker didn't finish starting after 3 minutes. Open Docker Desktop to see what it says, then retry.`
     - Database: `The database didn't start. Docker is running, so try again; if it keeps happening, restart Docker.`
     - Engine: `JARVIS's engine didn't start. Try again.`
     - Unknown: `Something went wrong while starting. Try again.`
   - Technical detail, if any, in a collapsed `Details` disclosure (`--fs-label`, `--font-mono`, `--text-muted`): the raw message. Not shown by default, not jargon in the headline.
   - One button: `Retry` (`.primary`, 44 px min height). It is the only action; it restarts from the failed stage (Docker is not relaunched if it is up) and returns to state 1 with the bar kept at its confirmed share. Replaces the current `Try again` ghost button (one label, one place). Receives focus when the failure appears so Enter retries.
4. Success. Last stage confirmed: bar fills to 100% in 200 ms (`--ease`), headline `Ready`, all rows Done; hold 250 ms, then the card and wordmark fade out (200 ms) as the app shell mounts. No celebration. If the owner needs first-run setup, the same transition leads into Setup.
5. Auto-continue: no click in any success path; no refresh needed. If the shell recovers after a failure (for example Docker finished late), the screen leaves the failed state on its own.

## Motion

- Fill width: `transition: width var(--dur) var(--ease)`. Hint fade and stage glyph change: `--dur-fast`.
- Active ring arc rotation 1.2 s linear is the only looping animation; it is on the current row only.
- `prefers-reduced-motion: reduce`: no width transition (jumps), no rotating arc (static ring), no fades (instant). The percentage text, stage list and elapsed hint still update, so nothing depends on motion.

## Accessibility

- Bar: `<div role="progressbar" aria-label="Starting JARVIS" aria-valuemin="0" aria-valuemax="100" aria-valuenow={pct} aria-valuetext="Starting the database, 62 percent">`.
- Headline element is `role="status"` (polite live region): announced only when the stage changes, not every percent tick, and when the slow hint first appears. The failure reason block is `role="alert"` once.
- Stage list is a real `<ol>`; each row has the state in text for screen readers (`Docker, done`, `Database, in progress`) via visually-hidden text; glyphs are `aria-hidden`.
- Retry is a real `<button>`, focus-visible `--ring`, reachable first in tab order after the failure moves focus to it. Details is a `<details>`.
- Contrast: all text on `--surface-primary` uses `--text-primary/secondary/muted`; `--text-muted` on `--surface-primary` must be checked at 4.5:1 in both themes; the bar track against the card must be 3:1 (use `--border-strong` for the track if `--surface-tertiary` fails).

## Phone width (remote web app, `remote.css`)

Same `Splash` component. At <= 479 px: card loses its border and shadow and becomes full width inside the 16 px gutters (keep `env(safe-area-inset-*)` padding already in `remote.css`); the stage list is omitted (the phone only waits for the PC); the headline and `%` row, the bar and the hint remain. Phone copy when it cannot reach the PC: headline `Waiting for your PC`, hint `Make sure your PC is on and JARVIS is open.`; when connected but the PC reports a stage, show that stage's headline and percent. The failure state shows the reason plus `Retry` at 44 px, full width. Wordmark stays at `.brand.big`, scaled to `--fs-display` below 360 px.

## Tokens (dark first; light mirrors by redefining the tokens, no hard-coded colours)

Surfaces `--surface-primary`, `--background-primary`; border `--border-subtle`; text `--text-primary/secondary/muted/disabled`; fill `--brand-primary` (cyan = progress/selection only), success tick `--status-success`, failed `--status-danger`, slow hint is neutral `--text-muted` (not warning amber: slow is not a problem); radii `--radius-lg` card and `--radius-sm` bar; spacing `--sp-*`; motion `--dur`, `--dur-fast`, `--ease`; focus `--ring`. New tokens (add to `tokens.css` first): `--progress-h: 6px`, `--progress-track: var(--surface-tertiary)`. The repo has no light theme in `tokens.css` yet; when added, define both values of these two tokens there. Class names prefixed `splash-` (`.splash-card`, `.splash-bar`, `.splash-stage`) to avoid collisions.

## Verification (per standard)

Add a preview route `?screen=splash&stage=docker|database|engine|slow|failed-docker|ready` to `preview.tsx` (the splash is not previewable today), screenshot each at 1280, 840 and 390 px in dark and light, run the independent critic on the render, and add `ui-check.mjs` checks: Retry visible and focusable, no horizontal overflow at 390, bar `aria-valuenow` monotonic across a simulated run, reduced-motion emulation produces no transition. Anything not seen on a real cold Docker start goes in `docs/roadmap/PENDING-VERIFICATION.md`.

---

## ARCHITECT

Reviewed against `lib.rs`, `resources.rs`, `sidecar.rs`, `ml_sidecar.rs`, `App.tsx`, `api.ts`, `apps/api/src/routes/health.ts`, `server.ts`. Where this section and the sections above disagree, this section wins.

### Facts from the code that shape the decisions

- `/api/v1/health` is a public route of the API sidecar (`{ok, version, setup}`). It exists only once the API is running, which is after Docker and the database. During stages 1 and 2 nothing the phone can reach knows the stage.
- In remote mode the page itself is served by the API (`webDir`, `location.origin`), so a phone that loaded the page already proves the API was up a moment ago. `#connectRemote` only waits 8 s for `/health`, then checks `/ui/workspace` for 401.
- Today `setup` runs one thread: `resources::ensure` (errors only logged), then `ml_sidecar::start`, then `sidecar::start`. The API is started even when `ensure` failed. The sidecar `Terminated` event is only logged; `SidecarState.child` is never cleared.
- `ApiInfo` (port, token) is managed at once, so the webview can call `api_info` immediately.

### 1. Boot state (Rust owns it; the UI polls it)

New file `apps/desktop/src-tauri/src/boot.rs`:

```rust
pub enum Stage { Docker, Database, Engine }   // "ready" is not a Rust stage (see below)
pub enum FailKind { DockerMissing, DockerTimeout, ComposeFailed, DatabaseTimeout, NoRepoRoot, EngineSpawn, EngineExited, Internal }
pub struct Failure { stage: Stage, kind: FailKind, detail: String }   // detail = raw message for "Details"
pub struct BootState(Mutex<Inner>);   // Inner { stage, stage_since: Instant, running: bool, failed: Option<Failure> }
```

- `boot_status` returns `{ stage, stageElapsedMs, running, failed: {stage, kind, detail}? }`. Elapsed is computed in Rust from `Instant` at read time, so the UI never compares clocks.
- Poll, not events. Reason: the webview loads after the boot thread starts, so an event can be emitted before anyone listens; a poll is reload-safe, retry-safe, and is the same code path in the preview mock. One command, one mechanism. The UI polls every 500 ms while the splash is up (cheap in-process invoke) and interpolates elapsed locally between polls. No `startup://stage` event.
- `FailKind` is a closed enum; the UI picks copy from the kind and never parses message text. The raw string only feeds `Details`.
- "Ready" is owned by the UI: true when `health().ok` returns. Rust's last stage is `Engine` (API spawned, waiting to answer). One source of truth for engine readiness: the real `/health`.
- `resources::ensure` keeps its idempotent behaviour and gains a reporter: `ensure(db_port, report: &mut dyn FnMut(Stage)) -> Result<(), (FailKind, String)>`. Order: if `port_open` -> nothing to report (the UI treats a first poll at `Engine` as Docker and Database both done). Else if `!docker_ready` -> `report(Docker)`, launch, wait. Then `report(Database)`, compose up, wait for the port. Docker is not reported when already up, so a warm start does not flash. Replace the `String` errors with `FailKind` + detail (same messages as today go in `detail`).
- Extract one pure `first_stage(port_open, docker_ready) -> Stage` (Engine / Database / Docker) so the branching is unit-testable without Docker.
- 180 s Docker wait: keep as is; it is a shell verdict (`DockerTimeout`). Retry covers Docker finishing at 190 s.
- `docker compose up -d` has no timeout today (first run pulls the image; it can hang on a broken Docker). Run it with `spawn` + a `try_wait` loop and kill at 300 s -> `ComposeFailed`. This is the only new timeout and it lives in the shell.
- The ML sidecar is NOT a stage and has no row. It is a process spawn with no wait, its failure is already non-fatal by design, and it runs inside the Engine stage just before the API spawn. It does not enter the percentage.

### 2. Retry

- One function `run_boot(app, plan)` does the whole sequence: ensure -> ML start (skipped if `MlState.child` is `Some`) -> API start (skipped if `SidecarState.child` is `Some`) -> stage stays `Engine`. Startup in `setup` and `retry_boot` both call it. There is no "resume from stage X" code: `ensure` is idempotent, so re-running from the top skips everything already up in milliseconds. "Re-runs only from the failed stage" is a consequence, not a feature. `retry_boot` takes no parameters.
- `BootPlan { database_url, master_key_hex, token, time_zone, port, ml_port, ml_token }` goes into Tauri managed state (not `Serialize`, never leaves Rust) so retry reuses the same ports and token the webview already holds from `api_info`. The master key is already in this process's memory; no new exposure.
- Double-run guard: `BootState::try_begin() -> bool` sets `running = true` under the mutex and clears `failed`; false if already running. `retry_boot` is a no-op (`Ok(())`) when `try_begin` is false. A `RunGuard` drop guard clears `running` when the thread ends and, if the run ended with no failure and without reaching Engine (a panic), records `Failure{Internal}`. The UI shows Retry only when `!running && failed`.
- API sidecar already running on retry: leave it. `run_boot` skips the spawn when `SidecarState.child.is_some()`. To keep that check true, change the `Terminated` arm in `sidecar::start` to clear `SidecarState.child` and, unless the app is quitting, record `Failure{Engine, EngineExited, "exited with code N"}`. This replaces the spec's UI-side 60 s engine deadline with a real signal. Also: if `ensure` fails, `run_boot` must NOT start the API (today it does).

### 3. Removing the 30 s timeout without hanging forever

- `#awaitHealthy(timeoutMs, signal?)` accepts `Infinity` and an `AbortSignal`; `Api.connect({timeoutMs, signal})` passes them through. Remote mode keeps 8 s and no signal. The default stays 30 s for other callers (`preview.tsx` live mode).
- A `useBoot()` hook (new `apps/desktop/src/boot.ts`) polls `boot_status` every 500 ms and owns one `AbortController`. It calls `Api.connect({timeoutMs: Infinity, signal})` only once `stage === 'Engine'` (earlier, health fetches are just refused connections). When the shell reports `failed`, it aborts the signal and shows Failed. When `/health` is OK it reports Ready. On Retry it calls `retry_boot`, makes a new controller, keeps polling.
- Watchdog, two layers, neither a deadline on slowness:
  1. Rust: `RunGuard` turns a panicked or dead boot thread into `Failure{Internal}`.
  2. UI: 5 consecutive `boot_status` invoke rejections (about 2.5 s) means the shell is gone or broken: show Failed with the `Internal` copy. A boot that is merely slow is allowed to be slow: the slow hint with the elapsed timer is the correct UI. The only timeouts are in the shell: Docker 180 s, DB port 90 s, compose 300 s.
- Cut the spec's "engine stage exceeds 60 s" deadline and "tries Api.connect with back-off in parallel".

### 4. Phone mode

- What the phone honestly knows: `/health` reachable or not, then 401 or not. It cannot know Docker, the database or any stage, and the API cannot report them because it is not running during those stages. Do not add a boot-stage field to `/health`: it would read `ready` whenever it is reachable (useless) and widen a public route.
- Simplest honest option: the phone splash is a headline plus the hint; no bar, no percent, no stage list (nothing measurable). Headline `Connecting to your PC`. Keep the existing 8 s attempt; on failure show the existing message with Retry (44 px, full width). Hint after 3 s: `Make sure your PC is on and JARVIS is open.` Drop "Waiting for your PC" and "show the stage from the PC's last reported stage".

### 5. Progress model verdict and cuts

Sound enough; a pure function is the right shape. Changes:

- Constant denominator of 100 (55 + 20 + 25). Skipped stages count as confirmed. Cut "sum of stages needed this run" and the re-normalise paragraph: a warm start simply begins at 55 or 75 %, no special case, equally honest (the weights are time shares of a cold start).
- Cap at 99 until Ready; the UI shows 100 on `health().ok`. Floor to integer. Monotonic via `Math.max(prev, raw)` in the hook (a ref), keeping the pure function stateless. Cut "updated at most 4 times a second": one 250 ms interval drives elapsed; nothing to throttle.
- Pure function in `apps/desktop/src/boot-progress.ts`: `bootProgress(stage: 'docker'|'database'|'engine', elapsedMs): number`, with `WEIGHTS = {docker:55, database:20, engine:25}` and `TAU_MS = {docker:40000, database:5000, engine:6000}`. Stages are strictly ordered, so confirmed = the stages before the current one; no set input. `raw = confirmedWeight + weight * 0.92 * (1 - exp(-elapsed/tau))`. Also pure and tested: `stageRows(stage, failed)` (the four row states) and `bootCopy(kind)` (reason sentences).
- Dishonest or over-built, cut or fix:
  - State 5 "if the shell recovers after a failure on its own": cannot happen, the boot thread ends after a failure. Cut. Retry is the only way out of Failed.
  - "Retry restarts from the failed stage": true only by idempotency; reword per section 2.
  - Slow rule: keep one, `stageElapsed > 2 * tau[stage]`. Drop "total elapsed > 60 s".
  - Phone stage list and phone percent: cut (section 4).
  - Keep: Details disclosure (one string), neutral slow hint, the capped time-ease (it never claims a stage is done).

### 6. Test plan

- Rust (`cargo test` in `apps/desktop/src-tauri`): `first_stage` truth table (4 combos); `try_begin` true, then false while running, true after the guard drops; `fail()` records stage and kind and clears `running`; a stage change resets elapsed; `RunGuard` dropped with no outcome records `Internal`; `FailKind` serialises to stable camelCase strings (the TS copy table depends on them).
- TS unit tests (`boot-progress.test.ts`): `bootProgress` at 0 ms equals the confirmed share (0, 55, 75); strictly increasing in elapsed; never reaches the next boundary (docker at 10 min stays under 55); docker at 60 s is about 39; `stageRows` for each stage and for failure; `bootCopy` covers every kind plus unknown. Hook test with a fake `boot_status`: shown value never decreases; 5 rejected polls yield `Internal` failed; failed aborts the health wait.
- ui-check (real browser; preview route `?screen=splash&stage=docker|database|engine|slow|failed-docker|ready`): Retry visible, focused on failure, Enter triggers `retry_boot`; no horizontal overflow at 390; `aria-valuenow` monotonic across a simulated run; reduced-motion emulation gives no width transition; at phone width no bar or stage list and the `Connecting to your PC` headline. Screenshots at 1280, 840, 390 (dark, light when tokens exist), then the independent critic on the render.
- Real run (mocks have hidden bugs before, so this is required): rebuild the desktop shell, then (a) quit Docker Desktop fully and `docker compose down`, start the app: Docker row current, bar slow, never passes 55 before `docker info` works, then Database, Engine, Ready with no click; (b) warm start: bar starts at 75, goes straight to Ready; (c) force `DatabaseTimeout` (wrong DB port in `.env`), fix it, press Retry, confirm recovery and no second Docker launch; (d) kill `jarvis-api` during Engine to see `EngineExited`, Retry respawns; (e) phone: stop the API, load the cached page, see failure and Retry. Docker-not-installed cannot be run here: log it in `docs/roadmap/PENDING-VERIFICATION.md` with anything else not seen.

### Numbered changes to the spec above

1. Replace the "Signal contract" paragraph with section 1 (polled `boot_status`, closed `FailKind`, Rust stages Docker/Database/Engine, Ready owned by the UI health check).
2. Constant denominator of 100; skipped stages count as confirmed; delete the re-normalisation and the 4 Hz throttle text.
3. Delete the UI-side engine 60 s deadline; engine failure comes from the shell (`EngineExited`, `EngineSpawn`).
4. Slow rule is only `stageElapsed > 2 * tau`.
5. Delete state 5's second sentence (self-recovery); Retry is the only exit from Failed.
6. Retry wording: re-runs the whole idempotent sequence; the bar keeps its confirmed share through the hook's monotonic `prev`.
7. Phone: headline `Connecting to your PC`, no bar/percent/stage list, 8 s attempt then failure + Retry; no boot field on `/health`. Delete "stage from the PC's last reported stage" and the `Waiting for your PC` headline.
8. Add the shell-side compose timeout (300 s, `ComposeFailed`); state that the ML sidecar is not a stage.
9. A failed `ensure` must stop the API from starting (today it starts anyway).

### Final build plan (files)

Rust (`apps/desktop/src-tauri/src/`):
- `boot.rs` (new): `Stage`, `FailKind`, `Failure`, `BootState`, `BootPlan`, `RunGuard`, `run_boot`, commands `boot_status` and `retry_boot`, unit tests.
- `resources.rs`: `ensure` takes the reporter and returns `(FailKind, String)`; add `first_stage`; compose timeout; tests.
- `sidecar.rs`: clear `SidecarState.child` on `Terminated` and record `EngineExited` unless quitting.
- `lib.rs`: `mod boot`; manage `BootState` and `BootPlan`; register `boot_status`, `retry_boot`; `setup` thread calls `boot::run_boot` instead of the inline sequence.
- `ml_sidecar.rs`: no change.

Webview (`apps/desktop/src/`):
- `boot-progress.ts` (new, pure) + `boot-progress.test.ts`.
- `boot.ts` (new): `useBoot()` (poll, watchdog, abort, retry).
- `api.ts`: `connect({timeoutMs, signal})`; `#awaitHealthy` with `Infinity` and `AbortSignal`; remote keeps 8 s.
- `App.tsx`: replace the `loading`/`error` phases with `useBoot()` in desktop mode; new `Splash`; phone variant (headline + hint only).
- `styles.css`, `remote.css`, `tokens.css` (`--progress-h`, `--progress-track`): `.splash-*`.
- `preview.tsx` / `preview-fixtures.ts`: `?screen=splash&stage=...` with a fake `boot_status`.
- `ui-check.mjs` cases above; `docs/roadmap/PENDING-VERIFICATION.md` entries.
