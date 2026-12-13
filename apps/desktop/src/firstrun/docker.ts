/**
 * The Docker step. `dockerScreen` is the pure rule: from what the shell says (docker_status, docker_install_status) and what the person has chosen,
 * which screen shows. `createDockerController` polls the shell and holds the choices; every shell call goes through injected deps.
 */
import type { DockerFailKind, DockerStatus, InstallStatus } from './types.ts';
import type { FirstRunDeps } from './deps.ts';

export type DockerScreen =
  | { kind: 'detecting' }
  | { kind: 'skip' }
  | { kind: 'consent' }
  | { kind: 'downloading'; receivedBytes: number; totalBytes: number | null; etaS: number | null }
  | { kind: 'installing' }
  | { kind: 'restart'; later: boolean; secondsLeft: number | null }
  | { kind: 'waiting'; installedOnly: boolean }
  | { kind: 'selfInstall' }
  | { kind: 'fail'; failKind: DockerFailKind; detail: string | null };

/** What the person (or a failed shell call) has set on this screen. */
export interface DockerLocal {
  /** Install Docker Desktop was pressed and the shell has not reported a phase yet. */
  starting: boolean;
  selfInstall: boolean;
  restartLater: boolean;
  /** When Restart now was pressed (ms), for the 15 second countdown. */
  restartAt: number | null;
  /** A failure the shell still reports is hidden until this time (ms): a retry was just sent. */
  hideFailUntil: number;
  fail: { kind: DockerFailKind; detail: string } | null;
}

export const initialLocal = (): DockerLocal => ({ starting: false, selfInstall: false, restartLater: false, restartAt: null, hideFailUntil: 0, fail: null });
export const RESTART_SECONDS = 15;
export const RETRY_GRACE_MS = 3_000;

export function restartSecondsLeft(restartAt: number | null, now: number): number | null {
  if (restartAt === null) return null;
  return Math.max(0, RESTART_SECONDS - Math.floor((now - restartAt) / 1000));
}

export function dockerScreen(status: DockerStatus | null, install: InstallStatus | null, local: DockerLocal, now: number): DockerScreen {
  if (status?.state === 'running' || install?.phase === 'done') return { kind: 'skip' };
  if (local.selfInstall) return { kind: 'selfInstall' };
  if (local.fail) return { kind: 'fail', failKind: local.fail.kind, detail: local.fail.detail };
  if (install?.phase === 'failed' && now >= local.hideFailUntil) return { kind: 'fail', failKind: install.failKind ?? 'installerFailed', detail: install.detail };
  const restart = (): DockerScreen => ({ kind: 'restart', later: local.restartLater && local.restartAt === null, secondsLeft: restartSecondsLeft(local.restartAt, now) });
  switch (install?.phase) {
    case 'downloading': return { kind: 'downloading', receivedBytes: install.receivedBytes, totalBytes: install.totalBytes, etaS: install.etaS };
    case 'installing': return { kind: 'installing' };
    case 'restartNeeded': return restart();
    case 'waiting': return { kind: 'waiting', installedOnly: false };
    default: break;
  }
  if (local.starting) return { kind: 'downloading', receivedBytes: 0, totalBytes: null, etaS: null };
  if (!status) return { kind: 'detecting' };
  switch (status.state) {
    case 'needsRestart': return restart();
    case 'installedNotRunning': return { kind: 'waiting', installedOnly: true };
    default: return { kind: 'consent' };
  }
}

/** The mini timeline's three dots for a screen, or null when no install has started. */
export function timelineFor(screen: DockerScreen): ('done' | 'cur' | 'later')[] | null {
  switch (screen.kind) {
    case 'downloading': return ['cur', 'later', 'later'];
    case 'installing': case 'restart': return ['done', 'cur', 'later'];
    case 'waiting': return ['done', 'done', 'cur'];
    default: return null;
  }
}

/** Screen-reader text for a screen change (the one status region). Progress milestones are announced by the progress box itself. */
export function screenAnnouncement(screen: DockerScreen): string {
  switch (screen.kind) {
    case 'detecting': return 'Looking for Docker Desktop';
    case 'consent': return 'JARVIS needs Docker Desktop';
    case 'downloading': return 'Downloading Docker Desktop';
    case 'installing': return 'Installing Docker Desktop. Windows will ask for permission.';
    case 'restart': return screen.later ? "Restart when you're ready" : 'Restart needed';
    case 'waiting': return 'Starting Docker Desktop';
    case 'selfInstall': return 'Install Docker Desktop, then come back';
    default: return '';
  }
}

export interface DockerView {
  screen: DockerScreen;
  /** The shell has answered at least once. */
  known: boolean;
  platform: DockerStatus['platform'];
  /** The installer size, once the shell knows it (never guessed). */
  totalBytes: number | null;
  /** Seconds in the current screen (for "Still working (1:15)"). */
  inScreenS: number;
  /** Detection has taken long enough (400 ms) to be worth a screen; before that the card stays empty. */
  detectingShown: boolean;
}

export interface DockerController {
  get(): DockerView;
  subscribe(fn: () => void): () => void;
  start(): void;
  stop(): void;
  install(): void;
  cancel(): void;
  chooseSelfInstall(): void;
  useAutomatic(): void;
  openPage(): void;
  restartNow(): void;
  later(): void;
  tryAgain(): void;
  closeApp(): void;
}

export interface Timers { setInterval(fn: () => void, ms: number): unknown; clearInterval(id: unknown): void }
const realTimers: Timers = { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>) };

export interface DockerOpts { timers?: Timers; pollMs?: number; statusEveryMs?: number; onDone?: () => void; initial?: Partial<DockerLocal>; detectingAfterMs?: number }

export function createDockerController(deps: FirstRunDeps, opts: DockerOpts = {}): DockerController {
  const pollMs = opts.pollMs ?? 1000;
  const statusEveryMs = opts.statusEveryMs ?? 2000;
  const detectingAfter = opts.detectingAfterMs ?? 400;
  const local: DockerLocal = { ...initialLocal(), ...opts.initial };
  let status: DockerStatus | null = null;
  let install: InstallStatus | null = null;
  const timers = opts.timers ?? realTimers;
  let timer: unknown;
  let stopped = true;
  let statusBusy = false;
  let lastStatusAt = -Infinity;
  let startedDocker = false;
  let doneFired = false;
  const t0 = deps.now();
  let screenKey = '';
  let screenSince = t0;
  const subs = new Set<() => void>();
  const emit = () => subs.forEach((f) => f());
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

  const compute = (): DockerView => {
    const now = deps.now();
    const screen = dockerScreen(status, install, local, now);
    if (screen.kind !== screenKey) { screenKey = screen.kind; screenSince = now; }
    return { screen, known: status !== null, platform: status?.platform ?? 'windows', totalBytes: install?.totalBytes ?? null, inScreenS: Math.max(0, Math.floor((now - screenSince) / 1000)), detectingShown: now - t0 >= detectingAfter };
  };
  let view = compute();
  const refresh = () => {
    if (stopped) return;
    view = compute();
    if (view.screen.kind === 'skip' && !doneFired && !stopped) { doneFired = true; opts.onDone?.(); }
    emit();
  };

  const pollInstall = async () => {
    try { install = await deps.installStatus(); } catch { /* keep the last answer; the shell may be busy */ }
  };
  const pollStatus = async () => {
    if (statusBusy || stopped) return;
    statusBusy = true;
    lastStatusAt = deps.now();
    try {
      status = await deps.dockerStatus();
      if (install && ['downloading', 'installing', 'restartNeeded', 'waiting', 'done'].includes(install.phase)) local.starting = false;
      // Installed but not running (including the first launch after a restart): start it once, here.
      if (!stopped && status.state === 'installedNotRunning' && (install?.phase ?? 'idle') === 'idle' && !startedDocker && !local.selfInstall) {
        startedDocker = true;
        deps.dockerStart().catch((e: unknown) => { local.fail = { kind: 'installerFailed', detail: msg(e) }; refresh(); });
      }
    } catch { /* keep the last answer */ } finally { statusBusy = false; }
  };
  const tick = async () => {
    if (stopped) return;
    await pollInstall();
    if (deps.now() - lastStatusAt >= statusEveryMs) void pollStatus().then(() => { if (!stopped) refresh(); });
    if (!stopped) refresh();
  };

  const fire = (p: Promise<unknown>, kind: DockerFailKind) => p.catch((e: unknown) => { local.fail = { kind, detail: msg(e) }; local.starting = false; refresh(); });

  return {
    get: () => view,
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    start() {
      stopped = false;
      void Promise.all([pollInstall(), pollStatus()]).then(() => { if (!stopped) refresh(); });
      timer = timers.setInterval(() => void tick(), pollMs);
    },
    stop() { stopped = true; if (timer !== undefined) timers.clearInterval(timer); timer = undefined; },
    install() {
      local.starting = true; local.fail = null; local.hideFailUntil = deps.now() + RETRY_GRACE_MS;
      refresh();
      fire(deps.installStart(), 'downloadFailed');
    },
    cancel() {
      local.starting = false;
      refresh();
      void deps.installCancel().catch(() => {}).then(() => tick());
    },
    chooseSelfInstall() { local.selfInstall = true; local.fail = null; refresh(); void deps.openDownloadPage().catch(() => {}); },
    useAutomatic() { local.selfInstall = false; refresh(); },
    openPage() { void deps.openDownloadPage().catch(() => {}); },
    restartNow() {
      local.restartAt = deps.now(); local.restartLater = false; local.fail = null; local.hideFailUntil = deps.now() + 5_000;
      refresh();
      void deps.restartComputer().catch(() => {});
    },
    later() { local.restartLater = true; refresh(); },
    tryAgain() {
      // A failure that came from Docker not starting is retried by starting it; any other by running the install again.
      local.fail = null; local.hideFailUntil = deps.now() + RETRY_GRACE_MS; local.starting = true;
      startedDocker = false;
      refresh();
      fire(status?.state === 'installedNotRunning' ? deps.dockerStart() : deps.installStart(), 'installerFailed');
    },
    closeApp() { void deps.closeApp().catch(() => {}); },
  };
}
