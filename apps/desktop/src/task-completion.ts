/**
 * Finishing a task, as the screens show it: how a task was finished (with its icon and words), the toast that follows, the Completed list
 * grouped by day, and where a task that was sent to the coding agents is in its life (approved, building, needs you, ready, PR open...).
 * Pure functions of the data, so every wording and every rule is tested without a screen.
 */
import type { IconName } from './components/Icon.tsx';

export type CompletedHow = 'done_by_me' | 'already_done' | 'built_by_jarvis' | 'no_longer_needed';

export interface HowMeta { label: string; icon: IconName; verb: 'Done' | 'Closed'; hint: string }

/** Every "how" has words and an icon, never colour alone. */
export const HOW: Record<CompletedHow, HowMeta> = {
  done_by_me: { label: 'Done by me', icon: 'check', verb: 'Done', hint: 'You did it.' },
  already_done: { label: 'Already done elsewhere', icon: 'arrowOut', verb: 'Done', hint: 'It was finished somewhere else.' },
  built_by_jarvis: { label: 'Built by JARVIS', icon: 'sparkle', verb: 'Done', hint: 'The coding agents built it.' },
  no_longer_needed: { label: 'No longer needed', icon: 'slash', verb: 'Closed', hint: 'Closed without doing it.' },
};

export const HOW_ORDER: CompletedHow[] = ['done_by_me', 'already_done', 'built_by_jarvis', 'no_longer_needed'];

/** The choices offered after finishing: "Built by JARVIS" only makes sense for a task that was sent to the coding agents. */
export const howChoices = (built: boolean): CompletedHow[] => HOW_ORDER.filter((h) => h !== 'built_by_jarvis' || built);

export interface ToastData {
  id: string;
  title: string;
  how: CompletedHow;
  /** A repeating task is not finished: it moved to its next date. */
  recurring: boolean;
  nextDue?: string;
  /** Where it was before, so Undo can put it back exactly. */
  oldDueAt?: string;
  /** It was a draft, so Undo returns it to waiting for a decision. */
  wasDraft: boolean;
  link?: string;
  /** It was sent to the coding agents, so "Built by JARVIS" is one of the choices. */
  built?: boolean;
}

const dayText = (iso: string): string => new Date(iso).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });

/** "Done: Send the report", "Closed: Old idea", "Done. Next on Mon 1 Dec." */
export function toastText(t: Pick<ToastData, 'title' | 'how' | 'recurring' | 'nextDue' | 'wasDraft'>): string {
  if (t.recurring) return t.nextDue ? `Done. Next on ${dayText(t.nextDue)}.` : 'Done.';
  if (t.how === 'built_by_jarvis') return `Built by JARVIS: ${t.title}`;
  if (t.wasDraft && t.how === 'already_done') return `Marked done: ${t.title}. JARVIS will not suggest it again.`;
  return `${HOW[t.how].verb}: ${t.title}`;
}

export interface Finished {
  id?: string;
  completedAt?: string | undefined;
  completedHow?: CompletedHow | undefined;
}

export interface DoneGroup<T> { label: string; tasks: T[] }

const dayKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Finished tasks, the latest first, grouped by the day they were finished: Today, Yesterday, then the date. */
export function groupCompleted<T extends Finished>(tasks: readonly T[], now: Date): DoneGroup<T>[] {
  const today = dayKey(now);
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const at = (t: T): number => (t.completedAt ? Date.parse(t.completedAt) || 0 : 0);
  const sorted = [...tasks].sort((a, b) => at(b) - at(a));
  const out: DoneGroup<T>[] = [];
  for (const t of sorted) {
    const ms = at(t);
    const key = ms > 0 ? dayKey(new Date(ms)) : 'earlier';
    const label = key === today ? 'Today' : key === yesterday ? 'Yesterday' : ms > 0 ? new Date(ms).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) : 'Earlier';
    const last = out[out.length - 1];
    if (last && last.label === label) last.tasks.push(t);
    else out.push({ label, tasks: [t] });
  }
  return out;
}

/** How many of these were finished today. */
export const doneToday = (tasks: readonly Finished[], now: Date): number => tasks.filter((t) => t.completedAt && dayKey(new Date(t.completedAt)) === dayKey(now)).length;

/** "How" for a finished task; one that predates the record counts as done by the owner. */
export const howOf = (t: Finished): CompletedHow => t.completedHow ?? 'done_by_me';

// ---- the life of a task that was sent to the coding agents ----

export type Stage = 'approved' | 'building' | 'needs_you' | 'ready' | 'pr_open' | 'needs_work' | 'failed' | 'stopped' | 'done';

export interface StageInfo {
  stage: Stage;
  /** The words on the capsule. */
  label: string;
  icon: IconName;
  /** One quiet line about what is happening. */
  line?: string;
  /** Where the task is in its life, 0 to 4 (approved, building, review, pull request, done). */
  step: number;
  /** What the owner can do about it from the row. */
  primary?: 'answer' | 'review' | 'view_pr' | 'open_develop';
  prUrl?: string;
  /** The owner has to act: the capsule is loud and the row has an edge. */
  needsOwner: boolean;
  /** The coding job's number (#128), when its coding job is known. */
  job?: number;
}

export interface DevLike {
  number?: number;
  status: 'working' | 'needs_input' | 'ready' | 'needs_work' | 'failed' | 'cancelled' | 'discarded' | 'pr_opened';
  phase?: string;
  error?: string;
  result?: { question?: string; pr?: { url: string } | undefined; reasons?: string[] | undefined; rtk?: { saved: number; commands: number } | undefined };
}

/** What the token saver (RTK) saved on a build, in words; undefined unless it was measured and something was saved. */
export function rtkLine(t: { saved: number; commands: number } | undefined): string | undefined {
  if (!t || t.saved <= 0) return undefined;
  const tokens = t.saved >= 1000 ? `${Math.round(t.saved / 100) / 10}k` : String(t.saved);
  return `Token saver: saved about ${tokens} token${t.saved === 1 ? '' : 's'} across ${t.commands} command${t.commands === 1 ? '' : 's'}`;
}

const firstLine = (s: string | undefined, n = 90): string | undefined => {
  const l = (s ?? '').split('\n').find((x) => x.trim())?.trim();
  return l ? (l.length > n ? `${l.slice(0, n)}…` : l) : undefined;
};

const PHASE_LINE: Record<string, string> = { setup: 'Installing packages', agent: 'The agent is writing the change', checks: 'Running the checks', review: 'Two reviews are reading the change', compacting: 'Tidying its memory', handoff: 'Moving to a fresh session' };

/** The stage of a task that was sent to be built, from its coding task (undefined when it was not sent, or the coding task cannot be found). */
export function buildStage(devTaskId: string | undefined, dev: DevLike | undefined): StageInfo | undefined {
  const found = buildStageBase(devTaskId, dev);
  const base = found && dev?.number ? { ...found, job: dev.number } : found;
  const saved = rtkLine(dev?.result?.rtk);
  return base && saved && (base.stage === 'ready' || base.stage === 'pr_open') ? { ...base, line: `${base.line ?? ''} ${saved}.`.trim() } : base;
}

function buildStageBase(devTaskId: string | undefined, dev: DevLike | undefined): StageInfo | undefined {
  if (!devTaskId) return undefined;
  if (!dev) return { stage: 'building', label: 'Building', icon: 'refresh', step: 1, needsOwner: false };
  switch (dev.status) {
    case 'working': return { stage: 'building', label: 'Building', icon: 'refresh', ...(PHASE_LINE[dev.phase ?? ''] ? { line: PHASE_LINE[dev.phase ?? '']! } : {}), step: dev.phase === 'checks' || dev.phase === 'review' ? 2 : 1, needsOwner: false };
    case 'needs_input': { const q = firstLine(dev.result?.question); return { stage: 'needs_you', label: 'Needs you', icon: 'chat', ...(q ? { line: `Asked: ${q}` } : {}), step: 1, primary: 'answer', needsOwner: true }; }
    case 'ready': return { stage: 'ready', label: 'Ready', icon: 'approvals', line: 'Checks passed and both reviews approved.', step: 2, primary: 'review', needsOwner: true };
    case 'pr_opened': return { stage: 'pr_open', label: 'PR open', icon: 'develop', line: 'A pull request is open.', step: 3, primary: 'view_pr', ...(dev.result?.pr?.url ? { prUrl: dev.result.pr.url } : {}), needsOwner: false };
    case 'needs_work': { const r = firstLine(dev.result?.reasons?.[0]); return { stage: 'needs_work', label: 'Needs work', icon: 'alert', ...(r ? { line: r } : {}), step: 2, primary: 'open_develop', needsOwner: true }; }
    case 'failed': { const e = firstLine(dev.error); return { stage: 'failed', label: 'Failed', icon: 'alert', ...(e ? { line: e } : {}), step: 1, primary: 'open_develop', needsOwner: true }; }
    default: return { stage: 'stopped', label: 'Stopped', icon: 'slash', line: 'The build was cancelled or discarded.', step: 1, primary: 'open_develop', needsOwner: false };
  }
}

/** The five steps of the progress track. */
export const STEPS = ['Approved', 'Building', 'Review', 'PR open', 'Done'] as const;

/** One field for "Note or link (optional)": a web address becomes the link, anything else is the note. */
export function splitNoteOrLink(text: string): { note?: string; link?: string } {
  const t = text.trim();
  if (!t) return {};
  return /^https:\/\/\S+$/i.test(t) ? { link: t } : { note: t.slice(0, 300) };
}

/** What the agent read of the repository's own guidance, in words (the rules and architecture it must follow). */
export function orientationLine(o: { found: string[]; read: string[] } | undefined): string | undefined {
  if (!o) return undefined;
  if (o.found.length === 0) return 'This repository has no guidance files, so the agent studied its code.';
  return `Read ${o.read.length} of ${o.found.length} guidance files${o.read.length ? ': ' + o.read.slice(0, 3).join(', ') + (o.read.length > 3 ? '…' : '') : ''}.`;
}
