/**
 * How a task is shown: the due chip (overdue, today, tomorrow, later) and the order tasks come in. Pure functions of the task and the
 * time, shared by the Today and Tasks screens so a task looks the same in both. Days are local calendar days, not 24-hour blocks, so a
 * change of clocks cannot turn "tomorrow" into "today".
 */
export interface DueTask {
  id?: string;
  title?: string;
  status?: 'open' | 'done';
  dueAt?: string | undefined;
  category?: 'blocker' | 'urgent' | null | undefined;
  priority?: 'low' | 'normal' | 'high' | undefined;
  /** When it was fetched or created. */
  createdAt?: string | undefined;
}

export type DueKind = 'overdue' | 'today' | 'tomorrow' | 'later';

export interface DueChipData {
  kind: DueKind;
  /** The words on the chip. Overdue says how long ago; today and tomorrow say the time. */
  label: string;
  /** A fuller sentence for a tooltip or a screen reader. */
  full: string;
}

const dayNumber = (d: Date): number => Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86_400_000);
const clock = (d: Date): string => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function ago(due: Date, now: Date): string {
  const mins = Math.max(1, Math.round((now.getTime() - due.getTime()) / 60_000));
  if (mins < 60) return `${mins} min ago`;
  const days = dayNumber(now) - dayNumber(due);
  if (days < 1) return `${Math.round(mins / 60)} h ago`;
  return `${days} d ago`;
}

/** The chip for a task's due time, or undefined when it has none or is already done. */
export function dueChip(t: DueTask, now: Date): DueChipData | undefined {
  if (!t.dueAt || t.status === 'done') return undefined;
  const due = new Date(t.dueAt);
  if (Number.isNaN(due.getTime())) return undefined;
  const full = due.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  if (due.getTime() <= now.getTime()) return { kind: 'overdue', label: `Overdue · ${ago(due, now)}`, full: `Overdue, was due ${full}` };
  const days = dayNumber(due) - dayNumber(now);
  if (days === 0) return { kind: 'today', label: clock(due), full: `Due today at ${clock(due)}` };
  if (days === 1) return { kind: 'tomorrow', label: `Tomorrow ${clock(due)}`, full: `Due tomorrow at ${clock(due)}` };
  return { kind: 'later', label: `${due.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${clock(due)}`, full: `Due ${full}` };
}

const CATEGORY_RANK = { blocker: 0, urgent: 1 } as const;
const madeMs = (t: DueTask): number => (t.createdAt ? Date.parse(t.createdAt) || 0 : 0);
const PRIORITY_RANK = { high: 0, normal: 1, low: 2 } as const;

/**
 * Overdue first (the longest overdue at the top), then by due time; when two are due together a blocker comes before an urgent one,
 * then high priority, then the NEWEST first, then the title. Tasks with no due time go last.
 */
export function taskOrder<T extends DueTask>(tasks: readonly T[], now: Date): T[] {
  const key = (t: T) => {
    const due = t.dueAt ? new Date(t.dueAt).getTime() : Number.POSITIVE_INFINITY;
    return { group: due <= now.getTime() ? 0 : 1, due: Number.isNaN(due) ? Number.POSITIVE_INFINITY : due, cat: t.category ? CATEGORY_RANK[t.category] : 2, pri: PRIORITY_RANK[t.priority ?? 'normal'] };
  };
  return [...tasks].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    return x.group - y.group || x.due - y.due || x.cat - y.cat || x.pri - y.pri || madeMs(b) - madeMs(a) || (a.title ?? '').localeCompare(b.title ?? '');
  });
}

/** How many of the tasks are overdue now. */
export const overdueCount = (tasks: readonly DueTask[], now: Date): number => tasks.filter((t) => dueChip(t, now)?.kind === 'overdue').length;

const dayOf = (ms: number): number => (ms > 0 ? Math.round(new Date(new Date(ms).getFullYear(), new Date(ms).getMonth(), new Date(ms).getDate()).getTime() / 86_400_000) : 0);

/**
 * Drafts the way they were fetched, the latest on top: the day they were found (newest day first), then blockers and urgent ones, then
 * the newest. A draft with no fetch time goes last.
 */
export function draftOrder<T extends DueTask>(tasks: readonly T[]): T[] {
  return [...tasks].sort((a, b) => dayOf(madeMs(b)) - dayOf(madeMs(a)) || (a.category ? CATEGORY_RANK[a.category] : 2) - (b.category ? CATEGORY_RANK[b.category] : 2) || madeMs(b) - madeMs(a) || (a.title ?? '').localeCompare(b.title ?? ''));
}
