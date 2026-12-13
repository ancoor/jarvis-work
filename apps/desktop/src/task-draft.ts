/**
 * Small pure helpers for the Tasks screen: who and where a draft came from (read from the note the scanner wrote), the date shortcuts
 * of the add bar, and what the Task detection chip says. Pure, so they are tested.
 */
import type { SlackScanStatus, TaskItem } from './api.ts';

export interface DraftSource { who: string; where: string; app: 'Email' | 'Slack' | ''; /** When the message was sent (a Date; shown in the owner's own time zone). */ at?: Date }

/** The scanner writes `From <who> in <where> (Email|Slack[ at <ISO time>]):` at the top of a draft's note. Older drafts have no time there: a Slack one still carries it in its source reference. */
export function draftSource(t: Pick<TaskItem, 'notes' | 'sourceRef'>): DraftSource {
  const m = /^From (.+?) in (.+?) \((Email|Slack)(?: at (\S+))?\):/.exec(t.notes ?? '');
  const app = m ? (m[3] as 'Email' | 'Slack') : t.sourceRef?.startsWith('gmail:') ? 'Email' : t.sourceRef?.startsWith('slack:') ? 'Slack' : '';
  const slackTs = /^slack:[^:]+:(\d+)\./.exec(t.sourceRef ?? '')?.[1];
  const parsed = m?.[4] ? new Date(m[4]) : slackTs ? new Date(Number(slackTs) * 1000) : undefined;
  const at = parsed && parsed.getFullYear() >= 2000 ? parsed : undefined;
  if (!m) return { who: '', where: '', app, ...(at ? { at } : {}) };
  // An email's "where" is its subject, which the title already says; keep only a channel or conversation name.
  const where = app === 'Email' ? '' : m[2]!.trim();
  return { who: m[1]!.trim(), where, app, ...(at ? { at } : {}) };
}

/** One plain sentence for where a draft came from: "In #yc-internal, Abhishek Agarwal mentioned you", "Sam messaged you", "Priya emailed you". */
export function draftLine(src: Pick<DraftSource, 'who' | 'where' | 'app'>): string {
  const who = src.who || 'Someone';
  if (src.app === 'Email') return `${who} emailed you`;
  if (src.where.startsWith('#')) return `In ${src.where}, ${who} mentioned you`;
  if (src.where.startsWith('Group DM')) return `In ${src.where}, ${who} wrote`;
  if (src.where.startsWith('DM')) return `${who} messaged you`;
  return src.who ? `${who}${src.where ? ` in ${src.where}` : ''}` : src.where;
}

const dayAt = (now: Date, addDays: number, h: number): Date => { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + addDays, h, 0, 0, 0); return d; };

export type DueShortcut = 'today' | 'tomorrow' | 'next-week';

/** Today is 18:00 (23:00 when it is already late), tomorrow 09:00, next week the coming Monday 09:00. */
export function dueFor(kind: DueShortcut, now: Date): Date {
  if (kind === 'today') return dayAt(now, 0, now.getHours() < 17 ? 18 : 23);
  if (kind === 'tomorrow') return dayAt(now, 1, 9);
  return dayAt(now, ((8 - now.getDay()) % 7) || 7, 9);
}

/** The value a datetime-local input wants. */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Which shortcut a chosen date is, if any (so its chip shows as selected). */
export function shortcutOf(local: string, now: Date): DueShortcut | undefined {
  if (!local) return undefined;
  for (const k of ['today', 'tomorrow', 'next-week'] as const) if (toLocalInput(dueFor(k, now)) === local) return k;
  return undefined;
}

export interface SyncChip { tone: 'ok' | 'warn' | 'off' | 'busy'; text: string }

const clock = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** One line for the header chip: working, needs attention, off, or busy. A problem always wins over "synced". */
export function syncChip(scan: SlackScanStatus | null, scanning: boolean, extraProblem?: string): SyncChip {
  const src = !scan ? 'Task detection' : scan.sources.slack && scan.sources.gmail ? 'Slack + Gmail' : scan.sources.gmail ? 'Gmail' : 'Slack';
  if (scanning || scan?.running) return { tone: 'busy', text: `${src} · scanning…` };
  if (!scan) return { tone: 'off', text: 'Task detection' };
  if (!scan.enabled) return { tone: 'off', text: 'Task detection is off' };
  const problems = [...(extraProblem ? [extraProblem] : []), ...(scan.lastRun?.problems ?? [])];
  if (problems.length) return { tone: 'warn', text: `${src} · needs attention${scan.lastRun ? ` · ${clock(scan.lastRun.at)}` : ''}` };
  if (!scan.lastRun) return { tone: 'ok', text: `${src} · not scanned yet` };
  const n = scan.lastRun.drafts;
  return { tone: 'ok', text: `${src} synced ${clock(scan.lastRun.at)}${n > 0 ? ` · ${n} new` : ''}` };
}
