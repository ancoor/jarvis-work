/** The first-run state machine, as pure functions: which step is showing, how it moves, what is written to the shell's marker. No timers, no React. */
import { JOURNEY } from './copy.ts';
import type { DataChoice, ExistingData, FirstRunStatus, StepName } from './types.ts';

/** `found` is a question inside the Check phase, not a sixth journey segment. */
export type FlowStep = 'welcome' | 'check' | 'found' | 'docker' | 'database' | 'ready';
export type FlowEvent = 'start' | 'checkPassed' | 'dataChosen' | 'dockerDone' | 'bootReady';

export const STEP_ORDER: readonly FlowStep[] = ['welcome', 'check', 'docker', 'database', 'ready'];

/** The first-run flow is for an installed desktop app only: never a source checkout (the shell says `needed: false`), a browser, or a phone. */
export function shouldShowFlow(status: FirstRunStatus | null, inDesktop: boolean): boolean {
  return inDesktop && status !== null && status.needed;
}

/** Where a launch opens: the marker's step. A finished marker never reaches here (`needed` is false). */
export function initialStep(status: Pick<FirstRunStatus, 'step'>): FlowStep {
  switch (status.step) {
    case 'check': return 'check';
    case 'docker': return 'docker';
    case 'database': return 'database';
    case 'done': return 'ready';
    default: return 'welcome';
  }
}

/** Ask "Found your JARVIS data" only for a developer set-up on this PC, and only when no answer is stored (so a resume never asks twice). */
export function shouldAskData(existing: Pick<ExistingData, 'kind'> | null | undefined, data: DataChoice | null | undefined): boolean {
  return existing?.kind === 'sourceSetup' && !data;
}

export function advance(step: FlowStep, event: FlowEvent, ctx: { askData?: boolean } = {}): FlowStep {
  if (event === 'start' && step === 'welcome') return 'check';
  if (event === 'checkPassed' && step === 'check') return ctx.askData ? 'found' : 'docker';
  if (event === 'dataChosen' && step === 'found') return 'docker';
  if (event === 'dockerDone' && step === 'docker') return 'database';
  if (event === 'bootReady' && step === 'database') return 'ready';
  return step;
}

/** What to tell the shell when a step is entered: the marker step, or completion. Welcome is never written (the marker starts there). */
export function persistFor(step: FlowStep): { kind: 'step'; step: StepName } | { kind: 'complete' } | null {
  switch (step) {
    case 'check': case 'docker': case 'database': return { kind: 'step', step };
    // `found` leaves the marker on Check; the answer itself is stored by first_run_choose_data.
    case 'ready': return { kind: 'complete' };
    default: return null;
  }
}

export interface JourneyItem { label: string; state: 'done' | 'current' | 'failed' | 'later'; current: boolean }

/** The five segments. The failed step is red. Welcome is not part of the journey line (it is not shown there), but it is its first segment. */
export function segmentOf(step: FlowStep): number {
  return STEP_ORDER.indexOf(step === 'found' ? 'check' : step);
}

export function journey(step: FlowStep, failed: boolean): JourneyItem[] {
  const at = segmentOf(step);
  return JOURNEY.map((label, i) => ({
    label,
    current: i === at,
    state: i < at ? 'done' : i === at ? (failed ? 'failed' : step === 'ready' ? 'done' : 'current') : 'later',
  }));
}

/** "Step 3 of 5 · Docker", for narrow windows. */
export function stepNote(step: FlowStep): string {
  const at = segmentOf(step);
  return `Step ${at + 1} of ${JOURNEY.length} · ${JOURNEY[at]}`;
}

/** After the last step the card holds for 250 ms and fades for 200 ms. */
export const READY_HOLD_MS = 250;
export const READY_FADE_MS = 200;
/** All checks ok: continue on its own after this long. */
export const CHECK_CONTINUE_MS = 400;

/** A press this soon after Welcome appears is not a decision: it is the launcher's Enter (an installer's Finish page, a shortcut) landing on the focused primary. */
export const WELCOME_ARM_MS = 600;

/** Whether a click on Welcome's primary may start set-up: the screen has been up long enough, the activation came from a person (not a script), and it is not a held-key repeat. */
export function acceptStart(a: { mountedAt: number; now: number; trusted: boolean; repeat?: boolean }): boolean {
  return a.trusted && !a.repeat && a.now - a.mountedAt >= WELCOME_ARM_MS;
}
