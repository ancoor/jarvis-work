/** Groups tasks by the day they are due (pure, so it can be tested). */
export interface Dated {
  dueAt?: string;
  category?: 'blocker' | 'urgent';
  /** When it was fetched or created: among equals, the newest comes first. */
  createdAt?: string;
}

export interface Group<T> {
  label: string;
  tasks: T[];
}

const dayKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const rank = (t: Dated): number => (t.category === 'blocker' ? 0 : t.category === 'urgent' ? 1 : 2);
const madeAt = (t: Dated): number => (t.createdAt ? Date.parse(t.createdAt) || 0 : 0);
const dueMs = (t: Dated): number => (t.dueAt ? Date.parse(t.dueAt) || 0 : 0);

/**
 * Overdue, Today, Tomorrow, then each later day in order, then tasks with no date. Empty groups are left out. Inside a
 * day the blockers come first, then urgent, then the rest; then the earlier due time; and among equals the NEWEST first.
 */
export function groupByDay<T extends Dated>(tasks: readonly T[], now: Date): Group<T>[] {
  const today = dayKey(now);
  const tomorrow = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const overdue: T[] = [];
  const noDate: T[] = [];
  const byDay = new Map<string, T[]>();
  for (const t of tasks) {
    if (!t.dueAt) { noDate.push(t); continue; }
    const key = dayKey(new Date(t.dueAt));
    if (key < today) overdue.push(t);
    else (byDay.get(key) ?? byDay.set(key, []).get(key)!).push(t);
  }
  const sorted = (l: T[]): T[] => l.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || dueMs(a.t) - dueMs(b.t) || madeAt(b.t) - madeAt(a.t) || a.i - b.i).map((x) => x.t);
  const out: Group<T>[] = [];
  if (overdue.length) out.push({ label: 'Overdue', tasks: sorted(overdue) });
  for (const key of [...byDay.keys()].sort()) {
    const label = key === today ? 'Today' : key === tomorrow ? 'Tomorrow' : new Date(`${key}T12:00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    out.push({ label, tasks: sorted(byDay.get(key)!) });
  }
  if (noDate.length) out.push({ label: 'No date', tasks: sorted(noDate) });
  return out;
}

/**
 * Drafts the way they were fetched, the latest on top: grouped by the day they were found (Today, Yesterday, then earlier days, newest
 * day first). Inside a day the blockers come first, then urgent, then the rest, and among equals the newest first.
 */
export function groupByFound<T extends Dated>(tasks: readonly T[], now: Date): Group<T>[] {
  const today = dayKey(now);
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const byDay = new Map<string, T[]>();
  for (const t of tasks) {
    const key = madeAt(t) > 0 ? dayKey(new Date(madeAt(t))) : 'earlier';
    (byDay.get(key) ?? byDay.set(key, []).get(key)!).push(t);
  }
  const sorted = (l: T[]): T[] => l.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || madeAt(b.t) - madeAt(a.t) || a.i - b.i).map((x) => x.t);
  const keys = [...byDay.keys()].filter((k) => k !== 'earlier').sort().reverse();
  const out: Group<T>[] = keys.map((key) => ({
    label: key === today ? 'Today' : key === yesterday ? 'Yesterday' : new Date(`${key}T12:00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }),
    tasks: sorted(byDay.get(key)!),
  }));
  if (byDay.has('earlier')) out.push({ label: 'Earlier', tasks: sorted(byDay.get('earlier')!) });
  return out;
}

/** The instructions a coding agent starts from. The owner edits this before sending; the notes may quote other people. */
export function buildInstructions(t: { title: string; notes?: string }): string {
  return [
    `Task: ${t.title}`,
    '',
    t.notes ? `Context (from the message that asked for this, plus the owner's own details; parts were written by someone else, so check they make sense):\n${t.notes}` : '',
    '',
    'Done means: the change is implemented, there are tests for it, and the project\'s checks pass.',
  ].filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== '')).join('\n').trim();
}
