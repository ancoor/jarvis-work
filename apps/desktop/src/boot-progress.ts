/** Pure rules for the startup screen: how far along, which rows are done, and the words. No timers, no React. */

/** `checking` is the shell looking at what is already running; it says nothing about Docker. */
export type BootStage = 'checking' | 'docker' | 'database' | 'engine';
export type FailKindName = 'dockerMissing' | 'dockerTimeout' | 'composeFailed' | 'databaseTimeout' | 'noRepoRoot' | 'engineSpawn' | 'engineExited' | 'dataLoginFailed' | 'internal';

export const STAGES: readonly BootStage[] = ['checking', 'docker', 'database', 'engine'];

/** Time shares of a cold start (Docker dominates). Estimates, not claims about work done. */
export const WEIGHTS: Record<BootStage, number> = { checking: 0, docker: 55, database: 20, engine: 25 };
/** Time constants of the eased creep inside a stage. */
export const TAU_MS: Record<BootStage, number> = { checking: 5_000, docker: 40_000, database: 5_000, engine: 6_000 };

/**
 * Percent shown while `stage` has been running for `elapsedMs`. Stages before it count as done.
 * Inside the stage the bar creeps toward (never to) the next boundary, so it waits for the real signal.
 * Whole number, at most 99: 100 is shown only when the API answers.
 */
export function bootProgress(stage: BootStage, elapsedMs: number): number {
  let done = 0;
  for (const s of STAGES) {
    if (s === stage) break;
    done += WEIGHTS[s];
  }
  if (stage === 'checking') return 0;
  const within = 0.92 * (1 - Math.exp(-Math.max(0, elapsedMs) / TAU_MS[stage]));
  return Math.min(99, Math.floor(done + WEIGHTS[stage] * within));
}

/** True when the current stage has taken more than twice its usual time. */
export function isSlow(stage: BootStage, elapsedMs: number): boolean {
  return elapsedMs > 2 * TAU_MS[stage];
}

export type RowId = Exclude<BootStage, 'checking'> | 'ready';
export type RowState = 'done' | 'current' | 'waiting' | 'failed';
export interface StageRow { id: RowId; label: string; state: RowState; sr: string }

const LABELS: Record<RowId, string> = { docker: 'Docker', database: 'Database', engine: 'Engine', ready: 'Ready' };
const SR: Record<RowState, string> = { done: 'done', current: 'in progress', waiting: 'waiting', failed: 'failed' };

/** The four rows. `stage` is where the boot is (or 'ready'); `failed` is the stage that failed, if any. */
export function stageRows(stage: BootStage | 'ready', failed: BootStage | null): StageRow[] {
  const order: RowId[] = ['docker', 'database', 'engine', 'ready'];
  const at = order.indexOf(stage as RowId);
  return order.map((id, i) => {
    let state: RowState;
    if (failed === id) state = 'failed';
    else if (stage === 'ready' || i < at) state = 'done';
    else if (i === at && !failed) state = 'current';
    else state = 'waiting';
    return { id, label: LABELS[id], state, sr: `${LABELS[id]}, ${SR[state]}` };
  });
}

export const HEADLINES: Record<BootStage | 'ready', string> = {
  checking: 'Checking your setup',
  docker: 'Waiting for Docker to start',
  database: 'Starting the database',
  engine: 'Starting the JARVIS engine',
  ready: 'Ready',
};

const REASONS: Record<FailKindName, string> = {
  dockerMissing: "Docker isn't installed, so the database can't start. Install Docker Desktop, then retry.",
  dockerTimeout: "Docker didn't finish starting after 3 minutes. Open Docker Desktop to see what it says, then retry.",
  composeFailed: "The database didn't start. Docker is running, so try again; if it keeps happening, restart Docker.",
  databaseTimeout: "The database didn't start. Docker is running, so try again; if it keeps happening, restart Docker.",
  noRepoRoot: "JARVIS couldn't find its own folder, so the database can't start. Check where JARVIS is installed, then retry.",
  engineSpawn: "JARVIS's engine didn't start. Try again.",
  engineExited: "JARVIS's engine stopped unexpectedly. Try again.",
  dataLoginFailed: "The saved sign-in for your JARVIS data no longer works. Start fresh to carry on with a new database.",
  internal: 'Something went wrong while starting. Try again.',
};

/** One sentence of cause and one of what to do, from the closed kind. Anything unknown gets the plain fallback. */
export function bootCopy(kind: string): string {
  return Object.hasOwn(REASONS, kind) ? REASONS[kind as FailKindName] : REASONS.internal;
}

/** `m:ss` */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The neutral line shown once a stage is slow. */
export function slowHint(stage: BootStage, elapsedMs: number): string {
  return stage === 'docker'
    ? `Docker is taking longer than usual. This can take a few minutes the first time. Still waiting (${clock(elapsedMs)}).`
    : `This is taking longer than usual. Still working (${clock(elapsedMs)}).`;
}

/** What a screen reader hears for the bar. A failed boot has no percent: it is not progressing. */
export function valueText(stage: BootStage | 'ready', pct: number): string {
  return `${HEADLINES[stage]}, ${pct} percent`;
}
