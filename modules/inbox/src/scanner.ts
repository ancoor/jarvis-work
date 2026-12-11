/**
 * The inbox scanner: every so often, read what is new in the connected Slack accounts, ask a model which messages
 * are asking the owner to do something, and file those as DRAFT tasks (never confirmed, never acted on). The owner
 * accepts or deletes each draft, and only an accepted task can be sent on to be built.
 */
import { extractionPrompt, parseDrafts, type InboxItem, type TaskDraft } from './extract.ts';
import { redact } from './redact.ts';
import { notATaskReason } from './task-tone.ts';

export interface ScanState {
  since: Record<string, string>;
  offset: number;
}

/** What the owner chose to leave out or to stress. */
export interface ScanFilters {
  /** Channel or conversation names to skip (without #, any case). An @mention of the owner still gets through. */
  skipChannels: string[];
  /** Names or addresses (parts are enough) whose requests are never ranked below urgent. */
  vipSenders: string[];
  /** Days of the week not to scan on, 0 = Sunday to 6 = Saturday. */
  quietDays: number[];
}

export const NO_FILTERS: ScanFilters = { skipChannels: [], vipSenders: [], quietDays: [] };

const norm = (s: string): string => s.trim().replace(/^#/, '').toLowerCase();

export function isMuted(item: Pick<InboxItem, 'conversation' | 'mentionsMe'>, f: ScanFilters): boolean {
  if (item.mentionsMe) return false;
  const where = norm(item.conversation);
  return f.skipChannels.some((c) => { const n = norm(c); return n.length > 0 && where.includes(n); });
}

export function isVip(item: Pick<InboxItem, 'from'>, f: ScanFilters): boolean {
  const from = item.from.toLowerCase();
  return f.vipSenders.some((v) => { const n = v.trim().toLowerCase(); return n.length > 1 && from.includes(n); });
}

/** Day of the week (0 = Sunday) of a YYYY-MM-DD date in the owner's own time zone. */
export const weekdayOf = (date: string): number => new Date(date + 'T12:00:00Z').getUTCDay();

export interface ScanAccount {
  id: string;
  label: string;
  /** Where the messages come from: slack or gmail. */
  app: string;
  /** The workspace whose data policy and AI mode apply to this account's messages. */
  workspaceId: string;
}

export interface FetchedBatch {
  items: InboxItem[];
  state: ScanState;
  self: { id: string; name: string };
  conversationsChecked: number;
  conversationsTotal: number;
  /** Problems the source found on the way, shown with the scan result. */
  problems?: string[];
}

export interface ScanDeps {
  accounts(userId: string): Promise<ScanAccount[]>;
  fetchNew(userId: string, account: ScanAccount, state: ScanState | undefined): Promise<FetchedBatch>;
  /** Ask the model, in the account's workspace. Undefined when no model could answer. */
  draft(userId: string, workspaceId: string, prompt: string): Promise<string | undefined>;
  /** Stores a draft task. False when a task for the same message already exists. */
  createDraft(userId: string, workspaceId: string, d: TaskDraft): Promise<boolean>;
  loadState(accountId: string): Promise<ScanState | undefined>;
  saveState(accountId: string, state: ScanState): Promise<void>;
  today(userId: string): Promise<{ date: string; weekday: string; ownerName: string }>;
  filters?(userId: string): Promise<ScanFilters>;
  /** Before each scan: reject drafts made earlier that are clearly not tasks (a ping to join a meeting). Returns how many. */
  tidy?(userId: string): Promise<number>;
  batchSize?: number;
}

/** What happened to one message that was read, so nothing disappears without a trace. */
export interface SeenEntry {
  app: string;
  from: string;
  where: string;
  /** The start of the message (secrets hidden), enough to recognise it. */
  text: string;
  outcome: 'draft' | 'not a task' | 'already a task' | 'skipped';
  /** For a message left out before any model read it: why it is clearly not a task. */
  reason?: string;
  title?: string;
  category?: string;
}

export interface ScanResult {
  accounts: number;
  messages: number;
  drafts: number;
  duplicates: number;
  /** Messages left out because their channel is muted. */
  skipped: number;
  /** Older drafts that were clearly not tasks (such as a ping to join a meeting) and were rejected before this scan. */
  tidied: number;
  /** True when at least one account had never been scanned, so it was read from the start of the look-back window. */
  fresh: boolean;
  /** Every message read in this scan and what became of it (at most 80). */
  seen: SeenEntry[];
  /** Plain-words problems; a problem with one account does not stop the others. */
  problems: string[];
}

export class InboxScanner {
  readonly #d: ScanDeps;
  #running = false;

  constructor(deps: ScanDeps) {
    this.#d = deps;
  }

  get running(): boolean {
    return this.#running;
  }

  async run(userId: string): Promise<ScanResult> {
    const res: ScanResult = { accounts: 0, messages: 0, drafts: 0, duplicates: 0, skipped: 0, tidied: 0, fresh: false, seen: [], problems: [] };
    if (this.#running) {
      res.problems.push('A scan is already running.');
      return res;
    }
    this.#running = true;
    try {
      res.tidied = await this.#d.tidy?.(userId).catch(() => 0) ?? 0;
      const today = await this.#d.today(userId);
      const filters = (await this.#d.filters?.(userId)) ?? NO_FILTERS;
      if (filters.quietDays.includes(weekdayOf(today.date))) {
        res.problems.push(`Quiet day: not scanning on ${today.weekday}s. Nothing is lost: the next scan reads everything since the last one.`);
        return res;
      }
      for (const account of await this.#d.accounts(userId)) {
        res.accounts++;
        try {
          const prev = await this.#d.loadState(account.id);
          if (!prev) res.fresh = true;
          const batch = await this.#d.fetchNew(userId, account, prev);
          res.messages += batch.items.length;
          for (const p of batch.problems ?? []) res.problems.push(`${account.label}: ${p}`);
          const wanted: InboxItem[] = [];
          for (const it of batch.items) {
            if (isMuted(it, filters)) {
              res.skipped++;
              if (res.seen.length < 80) res.seen.push({ app: account.app, from: it.from, where: it.conversation, text: redact(it.text).slice(0, 140), outcome: 'skipped' });
            } else {
              // Clearly not a task (a ping to join a meeting, a calendar notice, a bare thank-you): never sent to a model, and said so in the log.
              const reason = notATaskReason(it.text);
              if (reason) {
                if (res.seen.length < 80) res.seen.push({ app: account.app, from: it.from, where: it.conversation, text: redact(it.text).slice(0, 140), outcome: 'not a task', reason });
              } else wanted.push(isVip(it, filters) ? { ...it, vip: true } : it);
            }
          }
          let complete = true;
          const size = this.#d.batchSize ?? 20;
          for (let i = 0; i < wanted.length; i += size) {
            const part = wanted.slice(i, i + size);
            const raw = await this.#d.draft(userId, account.workspaceId, extractionPrompt(part, { today: today.date, weekday: today.weekday, ownerName: today.ownerName || batch.self.name }));
            const drafts = raw ? parseDrafts(raw, part, today.date) : undefined;
            if (!drafts) {
              // No model, or an unreadable answer: do NOT move forward, so these messages are tried again next time.
              complete = false;
              res.problems.push(`${account.label}: ${raw ? 'the model did not return a usable answer' : 'no AI model was available'}; will try again.`);
              break;
            }
            const outcome = new Map<string, 'draft' | 'already a task'>();
            for (const d of drafts) {
              const made = await this.#d.createDraft(userId, account.workspaceId, d);
              outcome.set(d.ref, made ? 'draft' : 'already a task');
              if (made) res.drafts++; else res.duplicates++;
            }
            for (const it of part) {
              const d = drafts.find((x) => x.ref === it.ref);
              if (res.seen.length < 80) res.seen.push({ app: account.app, from: it.from, where: it.conversation, text: redact(it.text).slice(0, 140), outcome: outcome.get(it.ref) ?? 'not a task', ...(d ? { title: d.title, category: d.category } : {}) });
            }
          }
          if (complete) await this.#d.saveState(account.id, batch.state);
        } catch (e) {
          res.problems.push(`${account.label}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } finally {
      this.#running = false;
    }
    return res;
  }
}
