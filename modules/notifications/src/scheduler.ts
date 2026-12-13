/**
 * The nudge scheduler (Modules 14, 15, 18): once a minute it looks at what already exists (tasks, approvals,
 * backups, and whatever feature plug-ins add) and raises notifications. It has no model and takes no actions. Each notice has a key
 * that includes the day, so a task overdue for three days is mentioned once per day, not once per minute.
 */
import type { NewNotice, NotificationService } from './notifications.ts';

/** A check a feature plug-in adds: it looks at its own data and returns the notices to raise now (the scheduler de-duplicates by key). */
export interface NudgeSource {
  id: string;
  check(userId: string, o: { day: string }): Promise<NewNotice[]>;
}

export interface NudgeSources {
  /** Each task carries the workspace it belongs to, so its reminder shows only there. */
  dueTasks(userId: string): Promise<{ overdue: { id: string; title: string; workspaceId?: string }[]; soon: { id: string; title: string; workspaceId?: string }[] }>;
  /** How many approvals wait in each workspace (an approval belongs to the workspace it was asked in). */
  pendingApprovals(userId: string): Promise<{ workspaceId: string; count: number }[]>;
  /** A plain-words problem with backups, or undefined when there is none. */
  backupProblem(): Promise<string | undefined>;
  /** Checks added by feature plug-ins. */
  extra?: readonly NudgeSource[];
}

const dayKey = (d: Date, tz: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);

export class NudgeScheduler {
  readonly #n: NotificationService;
  readonly #src: NudgeSources;
  readonly #tz: (userId: string) => Promise<string>;
  readonly #now: () => Date;

  constructor(o: { notifications: NotificationService; sources: NudgeSources; timeZone: (userId: string) => Promise<string>; now?: () => Date }) {
    this.#n = o.notifications;
    this.#src = o.sources;
    this.#tz = o.timeZone;
    this.#now = o.now ?? (() => new Date());
  }

  /** Runs every check. A failing source is skipped, never fatal. Returns how many new notices were made. */
  async tick(userId: string): Promise<number> {
    const day = dayKey(this.#now(), await this.#tz(userId));
    let made = 0;
    const put = async (n: Parameters<NotificationService['notify']>[1]) => { if (await this.#n.notify(userId, n)) made++; };
    const ws = (id: string | undefined) => (id ? { workspaceId: id } : {});
    const guard = async (fn: () => Promise<void>) => { try { await fn(); } catch { /* one source being down must not stop the others */ } };

    await guard(async () => {
      const t = await this.#src.dueTasks(userId);
      for (const x of t.overdue) await put({ kind: 'task_overdue', title: `Overdue: ${x.title}`, screen: 'tasks', ...ws(x.workspaceId), dedupeKey: `task-overdue:${x.id}:${day}` });
      for (const x of t.soon) await put({ kind: 'task_due', title: `Due soon: ${x.title}`, screen: 'tasks', ...ws(x.workspaceId), dedupeKey: `task-due:${x.id}:${day}` });
    });
    for (const source of this.#src.extra ?? []) {
      await guard(async () => { for (const n of await source.check(userId, { day })) await put(n); });
    }
    await guard(async () => {
      // One per workspace, keyed by its count: a new approval is a new notice, the same waiting ones are not repeated.
      for (const { workspaceId, count: n } of await this.#src.pendingApprovals(userId)) {
        if (n > 0) await put({ kind: 'approval_waiting', title: n === 1 ? 'An action is waiting for your approval' : `${n} actions are waiting for your approval`, body: 'Nothing happens until you answer.', screen: 'approvals', workspaceId, dedupeKey: `approvals:${day}:${workspaceId}:${n}` });
      }
    });
    await guard(async () => {
      const p = await this.#src.backupProblem();
      if (p) await put({ kind: 'backup_problem', title: 'Backup problem', body: p, screen: 'backup', dedupeKey: `backup:${day}` });
    });
    return made;
  }
}
