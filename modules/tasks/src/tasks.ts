/**
 * Tasks (Phase 5, P5-09, spec Module 08): create, prioritise, set deadlines, repeat, remind.
 * AI-suggested tasks are kept apart from ones the owner confirmed (`source` + `confirmed`).
 * Persistence is a port so the rules are testable without a database.
 */
export type TaskStatus = 'open' | 'done';
export type TaskPriority = 'low' | 'normal' | 'high';
export type Recurrence = 'none' | 'daily' | 'weekly' | 'monthly';
export type TaskSource = 'user' | 'ai';

export interface Task {
  id: string;
  title: string;
  notes?: string;
  status: TaskStatus;
  priority: TaskPriority;
  /** ISO instant. */
  dueAt?: string;
  recurrence: Recurrence;
  source: TaskSource;
  /** False while an AI-suggested task waits for the owner to accept it. */
  confirmed: boolean;
  workspaceId?: string;
  completedAt?: string;
  /** How it was finished, and an optional note and link (for a built task, the pull request). */
  completedHow?: CompletedHow;
  completedNote?: string;
  completedLink?: string;
  createdAt: string;
  /** Where an extracted task came from, e.g. slack:<conversation>:<ts>. One task per source message. */
  sourceRef?: string;
  /** The id of the coding task this task was sent to be built as. */
  devTaskId?: string;
  /** blocker: someone is waiting on the owner. urgent: a near deadline or flagged urgent. Unset is ordinary. */
  category?: TaskCategory;
  /** The saved repository this task is meant to be built in. */
  repoId?: string;
}

export type TaskCategory = 'blocker' | 'urgent';

/** done_by_me: ticked off; already_done: it was done somewhere else; built_by_jarvis: the coding agents built it; no_longer_needed: closed without doing it. */
export type CompletedHow = 'done_by_me' | 'already_done' | 'built_by_jarvis' | 'no_longer_needed';
export const COMPLETED_HOWS: readonly CompletedHow[] = ['done_by_me', 'already_done', 'built_by_jarvis', 'no_longer_needed'];

export type NewTask = Omit<Task, 'id' | 'createdAt'>;
export type TaskPatch = Partial<Omit<Task, 'id' | 'createdAt' | 'source' | 'dueAt' | 'notes' | 'completedAt' | 'completedHow' | 'completedNote' | 'completedLink' | 'category' | 'repoId'>> & {
  completedHow?: CompletedHow | null;
  completedNote?: string | null;
  completedLink?: string | null;
  dueAt?: string | null;
  notes?: string | null;
  completedAt?: string | null;
  devTaskId?: string | null;
  category?: TaskCategory | null;
  repoId?: string | null;
};

export interface TaskFilter {
  status?: TaskStatus;
  workspaceId?: string;
  /** Only tasks with a deadline at or before this instant. */
  dueBefore?: string;
  /** With `workspaceId`: also include tasks that belong to no workspace (older and hand-made ones), which count as personal. */
  orUnassigned?: boolean;
  confirmed?: boolean;
}

export interface TaskRepo {
  list(userId: string, filter: TaskFilter): Promise<Task[]>;
  get(userId: string, id: string): Promise<Task | undefined>;
  insert(userId: string, task: NewTask): Promise<string>;
  update(userId: string, id: string, patch: TaskPatch): Promise<boolean>;
  remove(userId: string, id: string): Promise<boolean>;
  /** Whether a task already exists for this source message, or the owner rejected a draft made from it. */
  hasSourceRef?(userId: string, ref: string): Promise<boolean>;
  /** Remember that the owner rejected the draft from this source, so a later scan does not suggest it again. */
  dismissSource?(userId: string, ref: string): Promise<void>;
}

function checkHow(v: unknown): CompletedHow | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !(COMPLETED_HOWS as readonly string[]).includes(v)) throw new TaskError(400, 'Say how it was finished: done by me, already done, built, or no longer needed.');
  return v as CompletedHow;
}

function checkCompletionNote(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new TaskError(400, 'The note must be text.');
  const t = v.trim();
  if (t.length > 300) throw new TaskError(400, 'Keep the note under 300 characters.');
  return t || undefined;
}

/** A link must be a web address (https), so a task can never carry something that runs. */
function checkCompletionLink(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new TaskError(400, 'The link must be text.');
  const t = v.trim();
  if (!t) return undefined;
  let url: URL;
  try { url = new URL(t); } catch { throw new TaskError(400, 'That is not a web address.'); }
  if (url.protocol !== 'https:' || t.length > 500) throw new TaskError(400, 'Use an https:// web address of up to 500 characters.');
  return url.toString();
}

export class TaskError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'TaskError';
    this.status = status;
  }
}

const PRIORITIES: readonly TaskPriority[] = ['low', 'normal', 'high'];
const RECURRENCES: readonly Recurrence[] = ['none', 'daily', 'weekly', 'monthly'];
const MAX_TITLE = 200;
const MAX_NOTES = 4000;
const DAY = 86_400_000;

function addMonths(d: Date, n: number): Date {
  const r = new Date(d.getTime());
  const day = r.getUTCDate();
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + n);
  const last = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, last));
  return r;
}

/** The first occurrence of a repeating deadline that is after `now` (UTC arithmetic). */
export function nextDue(due: string, recurrence: Recurrence, now: Date): string {
  if (recurrence === 'none') return due;
  const base = new Date(due);
  let i = 1;
  let next = base;
  while (next.getTime() <= now.getTime()) {
    next = recurrence === 'daily' ? new Date(base.getTime() + i * DAY)
      : recurrence === 'weekly' ? new Date(base.getTime() + i * 7 * DAY)
      : addMonths(base, i);
    i++;
  }
  return next.toISOString();
}

function checkCategory(v: unknown): TaskCategory | undefined {
  if (v === undefined || v === null || v === '' || v === 'normal') return undefined;
  if (v === 'blocker' || v === 'urgent') return v;
  throw new TaskError(400, 'Category must be blocker, urgent or normal.');
}
function checkRepo(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || v.length > 80) throw new TaskError(400, 'That repository is not valid.');
  return v;
}

function checkTitle(v: unknown): string {
  if (typeof v !== 'string' || !v.trim()) throw new TaskError(400, 'Give the task a title.');
  if (v.trim().length > MAX_TITLE) throw new TaskError(400, `The title is too long (max ${MAX_TITLE} characters).`);
  return v.trim();
}
function checkNotes(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || v.length > MAX_NOTES) throw new TaskError(400, `Notes must be text up to ${MAX_NOTES} characters.`);
  return v;
}
function checkDue(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const d = typeof v === 'string' ? new Date(v) : new Date(NaN);
  if (Number.isNaN(d.getTime())) throw new TaskError(400, 'The deadline is not a valid date.');
  return d.toISOString();
}
function checkOne<T extends string>(v: unknown, allowed: readonly T[], fallback: T, what: string): T {
  if (v === undefined) return fallback;
  if (!allowed.includes(v as T)) throw new TaskError(400, `${what} must be one of: ${allowed.join(', ')}.`);
  return v as T;
}

export interface CreateTaskInput {
  title: unknown;
  notes?: unknown;
  priority?: unknown;
  dueAt?: unknown;
  recurrence?: unknown;
  workspaceId?: string;
  /** Set by code that extracted the task from conversation; the owner never sets this. */
  source?: TaskSource;
  sourceRef?: string;
  category?: unknown;
  repoId?: unknown;
}

export class TaskService {
  readonly #repo: TaskRepo;
  readonly #now: () => Date;

  constructor(repo: TaskRepo, now: () => Date = () => new Date()) {
    this.#repo = repo;
    this.#now = now;
  }

  async create(userId: string, input: CreateTaskInput): Promise<Task> {
    const dueAt = checkDue(input.dueAt);
    const recurrence = checkOne(input.recurrence, RECURRENCES, 'none', 'Repeat');
    if (recurrence !== 'none' && !dueAt) throw new TaskError(400, 'A repeating task needs a deadline to repeat from.');
    const notes = checkNotes(input.notes);
    const source = input.source ?? 'user';
    const task: NewTask = {
      title: checkTitle(input.title), status: 'open', priority: checkOne(input.priority, PRIORITIES, 'normal', 'Priority'),
      recurrence, source, confirmed: source === 'user',
      ...(notes ? { notes } : {}), ...(dueAt ? { dueAt } : {}), ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.sourceRef ? { sourceRef: input.sourceRef.slice(0, 200) } : {}),
      ...(checkCategory(input.category) ? { category: checkCategory(input.category)! } : {}),
      ...(checkRepo(input.repoId) ? { repoId: checkRepo(input.repoId)! } : {}),
    };
    const id = await this.#repo.insert(userId, task);
    return { ...task, id, createdAt: this.#now().toISOString() };
  }

  /** A draft made from a message. Nothing is made twice for the same message; the owner must accept it before it counts. */
  async createDraft(userId: string, input: Omit<CreateTaskInput, 'source'> & { sourceRef: string }): Promise<Task | undefined> {
    if (this.#repo.hasSourceRef && (await this.#repo.hasSourceRef(userId, input.sourceRef))) return undefined;
    return this.create(userId, { ...input, source: 'ai' });
  }

  /** Records which coding task an accepted task was sent to be built as. */
  async linkDev(userId: string, id: string, devTaskId: string): Promise<void> {
    if (!(await this.#repo.update(userId, id, { devTaskId }))) throw new TaskError(404, 'No such task.');
  }

  get(userId: string, id: string): Promise<Task | undefined> {
    return this.#repo.get(userId, id);
  }

  list(userId: string, filter: TaskFilter = {}): Promise<Task[]> {
    return this.#repo.list(userId, filter);
  }

  async update(userId: string, id: string, raw: Record<string, unknown>): Promise<void> {
    const current = await this.#repo.get(userId, id);
    if (!current) throw new TaskError(404, 'No such task.');
    const patch: TaskPatch = {};
    if (raw['title'] !== undefined) patch.title = checkTitle(raw['title']);
    if (raw['notes'] !== undefined) patch.notes = checkNotes(raw['notes']) ?? null;
    if (raw['priority'] !== undefined) patch.priority = checkOne(raw['priority'], PRIORITIES, 'normal', 'Priority');
    if (raw['dueAt'] !== undefined) patch.dueAt = checkDue(raw['dueAt']) ?? null;
    if (raw['category'] !== undefined) patch.category = checkCategory(raw['category']) ?? null;
    if (raw['repoId'] !== undefined) patch.repoId = checkRepo(raw['repoId']) ?? null;
    if (raw['recurrence'] !== undefined) patch.recurrence = checkOne(raw['recurrence'], RECURRENCES, 'none', 'Repeat');
    const recurrence = patch.recurrence ?? current.recurrence;
    const due = patch.dueAt === undefined ? current.dueAt : patch.dueAt ?? undefined;
    if (recurrence !== 'none' && !due) throw new TaskError(400, 'A repeating task needs a deadline to repeat from.');
    await this.#repo.update(userId, id, patch);
  }

  /** Accept an AI-suggested task as the owner's own. */
  async confirm(userId: string, id: string): Promise<void> {
    if (!(await this.#repo.update(userId, id, { confirmed: true }))) throw new TaskError(404, 'No such task.');
  }

  /**
   * Finish a task. A repeating one stays open with its deadline moved to the next occurrence
   * after now, so missing a few days does not leave it overdue forever.
   */
  async complete(userId: string, id: string, how: { how?: unknown; note?: unknown; link?: unknown } = {}): Promise<Task> {
    const t = await this.#repo.get(userId, id);
    if (!t) throw new TaskError(404, 'No such task.');
    if (t.status === 'done') return t;
    const now = this.#now();
    // A repeating task moves to its next date when ticked; "no longer needed" is the one way to end it.
    if (t.recurrence !== 'none' && t.dueAt && checkHow(how.how) !== 'no_longer_needed') {
      const dueAt = nextDue(t.dueAt, t.recurrence, now);
      await this.#repo.update(userId, id, { dueAt });
      return { ...t, dueAt };
    }
    // A draft that is already done is accepted and finished in one step; it stays on record, so a later scan does not suggest it again.
    const completedHow = checkHow(how.how) ?? (t.confirmed ? 'done_by_me' : 'already_done');
    const completedNote = checkCompletionNote(how.note);
    const completedLink = checkCompletionLink(how.link);
    const completedAt = now.toISOString();
    await this.#repo.update(userId, id, { status: 'done', completedAt, confirmed: true, completedHow, ...(completedNote ? { completedNote } : {}), ...(completedLink ? { completedLink } : {}) });
    return { ...t, status: 'done', completedAt, confirmed: true, completedHow, ...(completedNote ? { completedNote } : {}), ...(completedLink ? { completedLink } : {}) };
  }

  /** Change how a finished task is recorded, after the fact (the one tap finished it; this says how). */
  async setCompletion(userId: string, id: string, how: { how?: unknown; note?: unknown; link?: unknown }): Promise<Task> {
    const t = await this.#repo.get(userId, id);
    if (!t) throw new TaskError(404, 'No such task.');
    if (t.status !== 'done') throw new TaskError(409, 'Only a finished task has a record of how it was finished.');
    const completedHow = checkHow(how.how);
    const completedNote = how.note === undefined ? undefined : checkCompletionNote(how.note) ?? null;
    const completedLink = how.link === undefined ? undefined : checkCompletionLink(how.link) ?? null;
    await this.#repo.update(userId, id, { ...(completedHow ? { completedHow } : {}), ...(completedNote !== undefined ? { completedNote } : {}), ...(completedLink !== undefined ? { completedLink } : {}) });
    const after = await this.#repo.get(userId, id);
    return after ?? t;
  }

  /** Undo a completion. With `draft` a draft that was marked already done goes back to waiting for a decision. */
  async reopen(userId: string, id: string, opts: { draft?: boolean } = {}): Promise<void> {
    const ok = await this.#repo.update(userId, id, { status: 'open', completedAt: null, completedHow: null, completedNote: null, completedLink: null, ...(opts.draft ? { confirmed: false } : {}) });
    if (!ok) throw new TaskError(404, 'No such task.');
  }

  /** The coding agents opened the pull request for this task: it is built, so it is finished. Nothing happens for a task that is not linked, or already finished. */
  async completeFromBuild(userId: string, devTaskId: string, link: string): Promise<Task | undefined> {
    const linked = (await this.#repo.list(userId, { status: 'open' })).find((t) => t.devTaskId === devTaskId);
    if (!linked) return undefined;
    return this.complete(userId, linked.id, { how: 'built_by_jarvis', link });
  }

  /** Reject a draft: it goes away, and the message it came from is remembered so it is not suggested again. */
  async reject(userId: string, id: string): Promise<void> {
    const t = await this.#repo.get(userId, id);
    if (!t) throw new TaskError(404, 'No such task.');
    if (t.confirmed) throw new TaskError(409, 'Only a draft can be rejected. To remove a task you accepted, delete it.');
    if (t.sourceRef) await this.#repo.dismissSource?.(userId, t.sourceRef);
    await this.#repo.remove(userId, id);
  }

  async remove(userId: string, id: string): Promise<void> {
    if (!(await this.#repo.remove(userId, id))) throw new TaskError(404, 'No such task.');
  }

  /**
   * How many confirmed tasks are overdue or due soon in each workspace, so one workspace can say what is waiting in the others.
   * A personal workspace also counts hand-made tasks that belong to no workspace, as everywhere else.
   */
  async dueCounts(userId: string, workspaces: readonly { id: string; type: string }[], withinMs = DAY): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const w of workspaces) {
      const d = await this.dueSoon(userId, withinMs, { workspaceId: w.id, ...(w.type !== 'company' ? { orUnassigned: true } : {}) });
      out[w.id] = d.overdue.length + d.soon.length;
    }
    return out;
  }

  /**
   * What is waiting in each workspace: approved open tasks, drafts that need a decision, and how many approved ones are overdue or due
   * soon. A personal workspace also counts hand-made tasks that belong to no workspace, as everywhere else.
   */
  async summary(userId: string, workspaces: readonly { id: string; type: string }[], withinMs = DAY): Promise<Record<string, { open: number; drafts: number; due: number }>> {
    const limit = this.#now().getTime() + withinMs;
    const out: Record<string, { open: number; drafts: number; due: number }> = {};
    for (const w of workspaces) {
      const tasks = await this.#repo.list(userId, { status: 'open', workspaceId: w.id, ...(w.type !== 'company' ? { orUnassigned: true } : {}) });
      const approved = tasks.filter((t) => t.confirmed);
      out[w.id] = {
        open: approved.length,
        drafts: tasks.length - approved.length,
        due: approved.filter((t) => t.dueAt !== undefined && new Date(t.dueAt).getTime() <= limit).length,
      };
    }
    return out;
  }

  /** Confirmed open tasks overdue or due within the window: what a reminder or the morning brief shows. */
  async dueSoon(userId: string, withinMs = DAY, scope: { workspaceId?: string; orUnassigned?: boolean } = {}): Promise<{ overdue: Task[]; soon: Task[] }> {
    const now = this.#now();
    const tasks = await this.#repo.list(userId, { status: 'open', confirmed: true, dueBefore: new Date(now.getTime() + withinMs).toISOString(), ...(scope.workspaceId ? { workspaceId: scope.workspaceId, ...(scope.orUnassigned ? { orUnassigned: true } : {}) } : {}) });
    const dated = tasks.filter((t) => t.dueAt).sort((a, b) => a.dueAt!.localeCompare(b.dueAt!));
    return { overdue: dated.filter((t) => new Date(t.dueAt!) <= now), soon: dated.filter((t) => new Date(t.dueAt!) > now) };
  }
}
