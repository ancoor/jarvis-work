/**
 * What Today's "Done" section lists for a chosen day: the tasks finished on that local day (from any screen), plus the repeating tasks ticked
 * off in this session (a repeating task is not "done", it moves to its next date, so only this session knows it was ticked and can restore
 * its date). Pure functions of the data, so every rule is tested without a screen.
 */
import type { CompletedHow, ToastData } from './task-completion.ts';
import { HOW } from './task-completion.ts';

/** The fields of a task this module needs. */
export interface DoneTask {
  id: string;
  title: string;
  status: string;
  completedAt?: string | undefined;
  completedHow?: CompletedHow | undefined;
  completedLink?: string | undefined;
}

export interface DoneEntry {
  id: string;
  title: string;
  /** ISO time it was finished. */
  at: string;
  how: CompletedHow;
  /** A repeating task that moved to its next date: the button restores the old date. */
  recurring: boolean;
  nextDue?: string;
  /** It was a suggestion marked already done this session: reopening returns it to the drafts. */
  draft: boolean;
  link?: string;
}

const dayKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** A finished task or a session log entry, newest first, for the local day `day`. A session entry replaces the same task's server row. */
export function doneForDay(tasks: readonly DoneTask[], log: readonly ToastData[], day: Date, sessionAt: Readonly<Record<string, string>>): DoneEntry[] {
  const key = dayKey(day);
  const out: DoneEntry[] = [];
  const logged = new Map(log.map((l) => [l.id, l]));
  for (const t of tasks) {
    if (t.status !== 'done' || !t.completedAt || dayKey(new Date(t.completedAt)) !== key) continue;
    const l = logged.get(t.id);
    out.push({ id: t.id, title: t.title, at: t.completedAt, how: t.completedHow ?? 'done_by_me', recurring: false, draft: !!l?.wasDraft, ...(t.completedLink ? { link: t.completedLink } : {}) });
  }
  for (const l of log) {
    const at = sessionAt[l.id];
    if (!l.recurring || !at || dayKey(new Date(at)) !== key) continue;
    out.push({ id: l.id, title: l.title, at, how: l.how, recurring: true, draft: false, ...(l.nextDue ? { nextDue: l.nextDue } : {}) });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** "Done today" or "Done Thu 26 Nov". */
export function doneTitle(day: Date, now: Date): string {
  return dayKey(day) === dayKey(now) ? 'Done today' : `Done ${day.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}`;
}

const clock = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const shortDay = (iso: string): string => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' });

/** The line under a done row: "Done 4:12 pm", "Closed 4:12 pm", with how it was done and what reopening does. */
export function doneMeta(e: DoneEntry): string[] {
  const out = [`${HOW[e.how].verb} ${clock(e.at)}`];
  if (e.recurring) out.push(e.nextDue ? `Repeats · next ${shortDay(e.nextDue)}` : 'Repeats');
  else if (e.draft) out.push('Draft · returns to Drafts');
  else if (e.how !== 'done_by_me') out.push(HOW[e.how].label);
  return out;
}

/** The button on a done row: a repeating task gets its old date back, anything else is reopened. */
export const reopenLabel = (e: DoneEntry): string => (e.recurring ? 'Restore date' : 'Reopen');

/** How many open rows to show: every overdue one, and always a few that are not, up to a cap. */
export function rowCap(overdue: number, shown: number, floor = 3): number {
  return Math.max(shown, overdue + floor);
}
