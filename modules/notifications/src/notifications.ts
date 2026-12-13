/**
 * Notifications (spec Module 15, with the reminders of Modules 08, 12 and 18). In-app notifications are stored,
 * de-duplicated, and marked read or dismissed by the owner. Whether one should also pop up on the desktop is
 * decided here: not during quiet hours. Notifications only inform; they never approve anything, and silence
 * is never approval (an approval request stays in Approvals until the owner answers it).
 */
export type CoreNoticeKind = 'task_due' | 'task_overdue' | 'task_drafts' | 'approval_waiting' | 'backup_problem' | 'dev_task' | 'security' | 'calendar_change' | 'ai_notice';
/** The core kinds, plus any kind a feature plug-in raises (the stored kind is free text). */
export type NoticeKind = CoreNoticeKind | (string & {});

export interface NewNotice {
  kind: NoticeKind;
  title: string;
  body?: string;
  /** The screen to open when the notice is clicked. */
  screen?: string;
  /** Creating the same key twice does nothing, so a repeating check cannot spam. */
  dedupeKey: string;
  /** Shown in the app but never as a desktop pop-up (quiet hours). */
  silent?: boolean;
  /** The workspace this belongs to. Left out, it applies in every workspace (a backup problem, a security alert, an AI notice). */
  workspaceId?: string;
}

export interface Notice extends Omit<NewNotice, 'dedupeKey' | 'silent'> {
  id: string;
  silent: boolean;
  createdAt: string;
  readAt?: string;
}

export interface NoticeRepo {
  /** Returns the new notice, or undefined if the dedupe key already exists. */
  insert(userId: string, n: NewNotice): Promise<Notice | undefined>;
  /** What a workspace shows: its own notices and the ones that belong to no workspace. */
  list(userId: string, workspaceId: string, limit: number): Promise<Notice[]>;
  unreadCount(userId: string, workspaceId: string): Promise<number>;
  /** 'all' marks only what that workspace shows. */
  markRead(userId: string, ids: string[] | 'all', workspaceId: string): Promise<void>;
  remove(userId: string, id: string): Promise<void>;
  /** Forget old read notices so the table does not grow forever. */
  prune(userId: string, olderThan: Date): Promise<number>;
}

export interface QuietHours {
  enabled: boolean;
  /** 'HH:MM' on the owner's clock. The window may cross midnight (22:00 to 07:00). */
  start: string;
  end: string;
}

export const DEFAULT_QUIET: QuietHours = { enabled: true, start: '22:00', end: '07:00' };

const minutes = (hhmm: string): number => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
};

export function validQuiet(q: QuietHours): boolean {
  return typeof q.enabled === 'boolean' && [q.start, q.end].every((t) => {
    const v = minutes(t);
    return Number.isFinite(v) && v >= 0 && v < 1440;
  });
}

/** The owner's local minutes since midnight at `now` in the time zone `tz`. */
export function localMinutes(now: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  return Number(parts.find((p) => p.type === 'hour')!.value) * 60 + Number(parts.find((p) => p.type === 'minute')!.value);
}

export function isQuiet(q: QuietHours, now: Date, tz: string): boolean {
  if (!q.enabled) return false;
  const [s, e, n] = [minutes(q.start), minutes(q.end), localMinutes(now, tz)];
  if (s === e) return false;
  return s < e ? n >= s && n < e : n >= s || n < e;
}

export class NotificationService {
  readonly #repo: NoticeRepo;
  readonly #quiet: () => Promise<QuietHours>;
  readonly #tz: (userId: string) => Promise<string>;
  readonly #now: () => Date;

  constructor(o: { repo: NoticeRepo; quiet: () => Promise<QuietHours>; timeZone: (userId: string) => Promise<string>; now?: () => Date }) {
    this.#repo = o.repo;
    this.#quiet = o.quiet;
    this.#tz = o.timeZone;
    this.#now = o.now ?? (() => new Date());
  }

  /** Stores the notice (once per dedupe key). It is silent when it arrives during quiet hours. */
  async notify(userId: string, n: Omit<NewNotice, 'silent'>): Promise<Notice | undefined> {
    const silent = isQuiet(await this.#quiet(), this.#now(), await this.#tz(userId));
    return this.#repo.insert(userId, { ...n, title: n.title.slice(0, 160), ...(n.body ? { body: n.body.slice(0, 500) } : {}), silent });
  }

  list(userId: string, workspaceId: string, limit = 100): Promise<Notice[]> {
    return this.#repo.list(userId, workspaceId, Math.min(Math.max(limit, 1), 200));
  }
  unreadCount(userId: string, workspaceId: string): Promise<number> {
    return this.#repo.unreadCount(userId, workspaceId);
  }
  markRead(userId: string, ids: string[] | 'all', workspaceId: string): Promise<void> {
    return this.#repo.markRead(userId, ids, workspaceId);
  }
  remove(userId: string, id: string): Promise<void> {
    return this.#repo.remove(userId, id);
  }
  prune(userId: string, days = 30): Promise<number> {
    return this.#repo.prune(userId, new Date(this.#now().getTime() - days * 86_400_000));
  }
}
