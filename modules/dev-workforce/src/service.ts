/**
 * DevTaskService (spec Module 09): the owner describes a task; JARVIS makes a worktree, lets Claude Code do the
 * work there, then commits, runs the checks itself, has two separate model runs review the diff, and waits.
 * Nothing leaves the computer until the owner clicks "Open pull request" on a task that is ready.
 */
import { excludeLocally, saveAttachments, type AttachmentFile, type SavedAttachment } from './attachments.ts';
import { cleanBrief, composeBrief, type BriefSections } from './brief.ts';
import { Git, DevError, shortId, slugOf } from './git.ts';
import type { Exec } from './exec.ts';
import { randomUUID } from 'node:crypto';
import type { Compactor, Developer } from './developer.ts';
import { developerPrompt, extractQuestion, followUpPrompt } from './developer.ts';
import { buildReviewPrompt, parseReview, type Review, type ReviewKind } from './review.ts';
import { DEFAULT_LIMITS, afterCompaction, buildHandoffNote, compactFocus, newSession, nextAction, type SessionInfo, type SessionLimits } from './session.ts';
import { allPassed, defaultChecks, defaultSetup, runChecks, runCommand, type CheckResult } from './verify.ts';
import { addTotals, type RtkTotals } from './rtk.ts';
import { findGuidance, guidanceExcerpt, orientationReport, type Orientation } from './orientation.ts';
import { readFile } from 'node:fs/promises';

export type DevStatus = 'working' | 'needs_input' | 'ready' | 'needs_work' | 'failed' | 'cancelled' | 'discarded' | 'pr_opened';
export type DevPhase = 'setup' | 'agent' | 'checks' | 'review' | 'compacting' | 'handoff' | 'done';

export interface DevResult {
  setup?: CheckResult[];
  agent?: { summary: string; turns?: number };
  changedFiles?: string[];
  diffStat?: string;
  checks?: CheckResult[];
  reviews?: Review[];
  /** Why a task that did not pass is not ready, in plain words. */
  reasons?: string[];
  pr?: { url: string };
  /** This task's own conversation: what the owner asked and what the agent answered, oldest first. */
  chat?: ChatTurn[];
  /** What the agent is waiting to be told, while the task is in the needs-input state. */
  question?: string;
  /** The structured brief the task was started with (or last changed to), and the text the agent gets. */
  brief?: { sections: BriefSections; text: string };
  /** Screenshots the owner attached, saved in the worktree. */
  attachments?: SavedAttachment[];
  /** The task started with a grilling phase: the owner's answers are settled decisions. */
  grill?: boolean;
  /** This task's Claude session: its id (for `claude --resume`), how big it is, and how it has been kept lean. */
  session?: SessionInfo;
  /** Which of the repository's own guidance files existed, and which of them the agent opened. */
  orientation?: Orientation;
  /** What RTK (the token saver) saved while the agent worked, added up over its runs. Absent when it was off or could not be measured. */
  rtk?: RtkTotals;
}

export interface ChatTurn {
  /** `system` lines are JARVIS's own notes, such as "compacted this task's memory". */
  role: 'owner' | 'agent' | 'system';
  text: string;
  at: string;
}

export interface DevTask {
  id: string;
  /** The running number you say aloud (#128): one count per owner, in the order jobs were created. */
  number: number;
  repoPath: string;
  title: string;
  instructions: string;
  status: DevStatus;
  phase: DevPhase;
  branch: string;
  baseRef: string;
  baseBranch: string;
  worktreePath: string;
  checkCommands: string[];
  result: DevResult;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DevRepo {
  create(userId: string, t: Omit<DevTask, 'id' | 'number' | 'createdAt' | 'updatedAt'>): Promise<DevTask>;
  get(userId: string, id: string): Promise<DevTask | undefined>;
  list(userId: string): Promise<DevTask[]>;
  /** One job by its number, however old (list only returns the latest hundred). */
  byNumber?(userId: string, n: number): Promise<DevTask | undefined>;
  update(userId: string, id: string, patch: { status?: DevStatus; phase?: DevPhase; result?: DevResult; error?: string | null }): Promise<void>;
}

export type Reviewer = (kind: ReviewKind, prompt: string, ctx: { userId: string }) => Promise<string | undefined>;

export interface DevDeps {
  repo: DevRepo;
  exec: Exec;
  developer: Developer;
  reviewer: Reviewer;
  /** The AI mode in force. Claude Code is a paid cloud tool, so Free and Local refuse (spec 5.9). */
  mode: (userId: string) => Promise<string>;
  agentTimeoutMs?: number;
  /** Shrinks a long session (Claude's /compact). Without it, an oversized session is handed over instead. */
  compactor?: Compactor;
  sessionLimits?: Partial<SessionLimits>;
  /** For tests. */
  newSessionId?: () => string;
  /** How many tasks may work at once, each in its own worktree. Default 4. */
  maxRunning?: number;
  /** GitHub through the owner's connected account: credentials for the push, and the pull request itself via the GitHub API. */
  github?: {
    pushEnv?: (task: DevTask) => Promise<Record<string, string> | undefined>;
    openPullRequest?: (task: DevTask, pr: { title: string; body: string }) => Promise<{ url: string } | undefined>;
  };
  /** Called once when a task stops working (ready, needs work or failed), for notifications. */
  onSettled?: (userId: string, task: DevTask) => void;
  /** Called when the pull request has been opened, so the task this was built for can be finished. Failures here never undo the pull request. */
  onPullRequest?: (userId: string, task: DevTask, pr: { url: string }) => void | Promise<void>;
}

const MODES_OK = new Set(['smart', 'paid']);

export class DevTaskService {
  readonly #d: DevDeps;
  readonly #git: Git;
  readonly #running = new Map<string, AbortController>();
  readonly #done = new Map<string, Promise<void>>();

  constructor(deps: DevDeps) {
    this.#d = deps;
    this.#git = new Git(deps.exec);
  }

  async create(userId: string, input: { repoPath: string; title: string; instructions?: string; brief?: BriefSections; checks?: string[]; grill?: boolean; attachments?: AttachmentFile[]; /** The branch the working branch and worktree are cut from; without one, the repository's current branch (as before). */ sourceBranch?: string; /** The repository is one JARVIS cloned: fetch the branch from its remote first. */ preferRemote?: boolean }): Promise<DevTask> {
    const title = input.title.trim();
    let brief: { sections: BriefSections; text: string } | undefined;
    if (input.brief) {
      try { const sections = cleanBrief(input.brief); brief = { sections, text: composeBrief(sections) }; } catch (e) { throw new DevError(e instanceof Error ? e.message : String(e)); }
    }
    const instructions = (brief?.text ?? input.instructions ?? '').trim();
    if (title.length < 3 || title.length > 120) throw new DevError('Give the task a title of 3 to 120 characters.');
    if (instructions.length < 20 || instructions.length > 8000) throw new DevError('Describe what to build in 20 to 8000 characters, including how you will know it works.');
    const checks = (input.checks ?? []).map((c) => c.trim()).filter(Boolean);
    if (checks.length > 6 || checks.some((c) => c.length > 200)) throw new DevError('Use at most 6 check commands of up to 200 characters.');
    const mode = await this.#d.mode(userId);
    if (!MODES_OK.has(mode)) throw new DevError(`Claude Code is a paid cloud tool, so it cannot be used in ${mode} mode. Switch to Paid or Smart under AI Providers.`, 409);
    this.#roomToRun();

    const repo = await this.#git.repoRoot(input.repoPath);
    const baseBranch = input.sourceBranch ?? (await this.#git.currentBranch(repo));
    const uid = Math.random().toString(36).slice(2, 8);
    const wt = await this.#git.createWorktree(repo, slugOf(title), uid, input.sourceBranch ? { branch: input.sourceBranch, preferRemote: input.preferRemote === true } : undefined);
    const saved = await this.#saveFiles(wt.path, input.attachments ?? [], []);
    const guidance = findGuidance(await this.#git.listFiles(wt.path));
    const task = await this.#d.repo.create(userId, {
      repoPath: repo, title, instructions, status: 'working', phase: 'setup', branch: wt.branch, baseRef: wt.baseRef, baseBranch,
      worktreePath: wt.path, checkCommands: checks, result: { orientation: { found: guidance.map((g) => g.path), read: [] }, chat: [{ role: 'owner', text: instructions, at: new Date().toISOString() }], session: newSession(this.#sid(), new Date(), this.#limits()), ...(brief ? { brief } : {}), ...(saved.length ? { attachments: saved } : {}), ...(input.grill ? { grill: true } : {}) },
    });
    this.#start(userId, task, { prompt: developerPrompt({ title: task.title, instructions: task.instructions, screenshots: saved.map((a) => a.path), grill: input.grill === true, guidance }), setup: true, kind: 'start' });
    return task;
  }

  /** Copies screenshots into the worktree (outside git) and returns every saved attachment of the task so far. */
  async #saveFiles(worktree: string, files: readonly AttachmentFile[], existing: readonly SavedAttachment[]): Promise<SavedAttachment[]> {
    if (files.length === 0) return [...existing];
    await excludeLocally(await this.#git.excludeFile(worktree));
    return [...existing, ...(await saveAttachments(worktree, files, existing.length + 1))];
  }

  #sid(): string {
    return (this.#d.newSessionId ?? randomUUID)();
  }

  #limits(): SessionLimits {
    return { ...DEFAULT_LIMITS, ...this.#d.sessionLimits };
  }

  #roomToRun(): void {
    const max = this.#d.maxRunning ?? 4;
    if (this.#running.size >= max) throw new DevError(`${max} tasks are already running. Wait for one to finish or cancel it.`, 429);
  }

  #start(userId: string, task: DevTask, run: { prompt: string; setup: boolean; kind: 'start' | 'followup' }): void {
    const ac = new AbortController();
    this.#running.set(task.id, ac);
    this.#done.set(task.id, this.#execute(userId, task, ac.signal, run).finally(() => { this.#running.delete(task.id); }).then(async () => {
      const t = await this.#d.repo.get(userId, task.id);
      if (t && t.status !== 'cancelled') this.#d.onSettled?.(userId, t);
    }).catch(() => {}));
  }

  /**
   * Talk to a task: send the agent a follow-up in the same worktree. With no message it is asked to fix the
   * problems JARVIS found. The checks and both reviews then run again from scratch.
   */
  async followUp(userId: string, id: string, message: string, extra: { attachments?: AttachmentFile[]; brief?: BriefSections; said?: string } = {}): Promise<DevTask> {
    const t = await this.get(userId, id);
    if (this.#running.has(t.id) || t.status === 'working') throw new DevError('This task is still working. Wait for it, or cancel it first.', 409);
    if (t.status === 'discarded' || t.status === 'pr_opened') throw new DevError(t.status === 'discarded' ? 'This task was discarded.' : 'A pull request is already open for this task. Start a new task for further changes.', 409);
    const mode = await this.#d.mode(userId);
    if (!MODES_OK.has(mode)) throw new DevError(`Claude Code is a paid cloud tool, so it cannot be used in ${mode} mode. Switch to Paid or Smart under AI Providers.`, 409);
    this.#roomToRun();
    const text = message.trim();
    if (text.length > 4000) throw new DevError('Keep the message under 4000 characters.');
    const asked = t.status === 'needs_input' && t.result.question ? [`You asked the owner: ${t.result.question}`] : [];
    const problems = [...asked, ...(t.result.reasons ?? []), ...(t.error ? [t.error] : [])];
    const failedTails = (t.result.checks ?? []).filter((c) => !c.passed).map((c) => `${c.command} output ended with: ${c.tail.slice(-600)}`);
    if (!text && problems.length === 0 && !extra.attachments?.length && !extra.brief) throw new DevError('Say what you want changed.');
    let brief = t.result.brief;
    if (extra.brief) {
      try { const sections = cleanBrief(extra.brief); brief = { sections, text: composeBrief(sections) }; } catch (e) { throw new DevError(e instanceof Error ? e.message : String(e)); }
    }
    const before = t.result.attachments ?? [];
    const all = await this.#saveFiles(t.worktreePath, extra.attachments ?? [], before);
    const fresh = all.slice(before.length);
    const said = text || (extra.attachments?.length ? 'Please look at the new screenshots.' : 'Please fix the problems listed above.');
    const turns: ChatTurn[] = [...(t.result.chat ?? []), { role: 'owner' as const, text: extra.said ?? said, at: new Date().toISOString() }].slice(-60);
    const result: DevResult = { chat: turns, ...(t.result.orientation ? { orientation: t.result.orientation } : {}), ...(t.result.rtk ? { rtk: t.result.rtk } : {}), ...(t.result.session ? { session: t.result.session } : {}), ...(brief ? { brief } : {}), ...(all.length ? { attachments: all } : {}), ...(t.result.grill ? { grill: true } : {}) };
    await this.#d.repo.update(userId, t.id, { status: 'working', phase: 'agent', result, error: null });
    const running = { ...t, status: 'working' as const, phase: 'agent' as const, result };
    delete (running as { error?: string }).error;
    this.#start(userId, running, { prompt: followUpPrompt({ title: t.title, instructions: brief?.text ?? t.instructions, newScreenshots: fresh.map((a) => a.path), previousSummary: t.result.agent?.summary ?? '', problems: [...problems, ...failedTails], message: said }), setup: false, kind: 'followup' });
    return running;
  }

  /** For tests and shutdown: resolves when a task's run has finished. */
  finished(id: string): Promise<void> {
    return this.#done.get(id) ?? Promise.resolve();
  }

  async #execute(userId: string, task: DevTask, signal: AbortSignal, run: { prompt: string; setup: boolean; kind: 'start' | 'followup' }): Promise<void> {
    const save = (patch: Parameters<DevRepo['update']>[2]) => this.#d.repo.update(userId, task.id, patch);
    const limits = this.#limits();
    const result: DevResult = { ...(task.result.orientation ? { orientation: task.result.orientation } : {}), ...(task.result.rtk ? { rtk: task.result.rtk } : {}), ...(task.result.chat ? { chat: task.result.chat } : {}), ...(task.result.brief ? { brief: task.result.brief } : {}), ...(task.result.attachments ? { attachments: task.result.attachments } : {}), ...(task.result.grill ? { grill: true } : {}) };
    const say = (text: string, role: 'agent' | 'system' = 'agent') => { result.chat = [...(result.chat ?? []), { role, text: text.slice(0, 4000), at: new Date().toISOString() }].slice(-60); };
    // The task's Claude session. A task from before sessions existed gets one now, starting from a summary of its history.
    let session: SessionInfo = task.result.session ? structuredClone(task.result.session) : newSession(this.#sid(), new Date(), limits, undefined, 'handoff', (task.result.chat?.length ?? 0) > 1 ? buildHandoffNote(task) : undefined);
    session.limits = limits;
    result.session = session;
    const handOver = (because: 'handoff' | 'lost' = 'handoff'): void => {
      session = newSession(this.#sid(), new Date(), limits, session, because, buildHandoffNote({ ...task, result: { ...task.result, ...result } }));
      result.session = session;
      say(because === 'lost' ? 'The earlier Claude session could not be found, so I started a new one from a summary of this task.' : 'This task\'s session had grown large, so I moved to a fresh one with a summary. Nothing is lost: the work is in the files.', 'system');
    };
    try {
      // 1. Install packages in the fresh worktree.
      const setup: CheckResult[] = [];
      for (const cmd of run.setup ? await defaultSetup(task.worktreePath) : []) {
        const r = await runCommand(task.worktreePath, cmd, this.#d.exec, 900_000);
        setup.push(r);
        if (!r.passed) {
          result.setup = setup;
          await save({ status: 'failed', phase: 'done', result, error: `Setting up the worktree failed: ${cmd}` });
          return;
        }
      }
      result.setup = setup;

      // 1b. Before reusing a session, keep it lean: compact it, or hand over to a fresh one if it is still too big.
      if (run.kind === 'followup') {
        let action = nextAction(session, limits);
        if (action === 'compact') {
          if (this.#d.compactor) {
            await save({ phase: 'compacting', result });
            const before = session.contextTokens;
            const c = await this.#d.compactor({ worktree: task.worktreePath, sessionId: session.id, focus: compactFocus(task.title), timeoutMs: 180_000, signal });
            if (signal.aborted) { await save({ status: 'cancelled', phase: 'done', result, error: 'Cancelled.' }); return; }
            if (c.ok) {
              const after = afterCompaction(c.postTokens, limits);
              session.compactions += 1;
              session.lastCompaction = { at: new Date().toISOString(), ...(c.preTokens !== undefined ? { preTokens: c.preTokens } : {}), ...(c.postTokens !== undefined ? { postTokens: c.postTokens } : {}) };
              session.contextTokens = after.contextTokens;
              say(`Compacted this task's memory: about ${Math.round((c.preTokens ?? before) / 1000)}k tokens down to about ${Math.round(after.contextTokens / 1000)}k.`, 'system');
              action = after.action === 'handoff' ? 'handoff' : 'none';
            } else {
              action = before >= (limits.compactAt + limits.handoffAt) / 2 ? 'handoff' : 'none';
            }
          } else {
            action = 'handoff';
          }
        }
        if (action === 'handoff') {
          await save({ phase: 'handoff', result });
          handOver();
        }
      }

      // 2. The agent works, in the task's own session.
      await save({ phase: 'agent', result });
      const attempt = (): ReturnType<Developer> => this.#d.developer({ worktree: task.worktreePath, prompt: `${session.fresh && session.handoffNote ? `${session.handoffNote}\n\n` : ''}${run.prompt}`, timeoutMs: this.#d.agentTimeoutMs ?? 20 * 60_000, signal, sessionId: session.id, resume: !session.fresh });
      let agent = await attempt();
      if (!agent.ok && !session.fresh && !signal.aborted && /no conversation found|session.*(not found|missing)|could not (find|resume)/i.test(agent.error ?? '')) {
        handOver('lost');
        await save({ phase: 'handoff', result });
        agent = await attempt();
      }
      if (agent.ok) {
        session.fresh = false;
        delete session.handoffNote;
        session.runs += 1;
        if (agent.contextTokens !== undefined) session.contextTokens = agent.contextTokens;
      }
      result.agent = { summary: agent.summary, ...(agent.turns ? { turns: agent.turns } : {}) };
      if (agent.rtk) result.rtk = addTotals(result.rtk, agent.rtk)!;
      if (agent.reads && result.orientation) {
        const o = orientationReport(result.orientation.found.map((path) => ({ path })), [...result.orientation.read, ...agent.reads], task.worktreePath);
        result.orientation = o;
        if (o.warning) say(o.warning, 'system');
      }
      say(agent.ok ? (agent.summary || 'Done.') : `I could not finish: ${agent.error ?? 'the agent stopped.'}`);
      if (signal.aborted) {
        await save({ status: 'cancelled', phase: 'done', result, error: 'Cancelled.' });
        return;
      }
      if (!agent.ok) {
        await save({ status: 'failed', phase: 'done', result, error: agent.error ?? 'The agent did not finish.' });
        return;
      }

      // 2b. The agent is blocked and asked the owner something: keep its work so far and wait.
      const question = extractQuestion(agent.summary);
      if (question) {
        await this.#git.commitAll(task.worktreePath, `JARVIS: ${task.title} (work in progress)`).catch(() => false);
        result.question = question;
        await save({ status: 'needs_input', phase: 'done', result });
        return;
      }

      // 3. JARVIS commits what changed.
      const changed = await this.#git.commitAll(task.worktreePath, `JARVIS: ${task.title}`);
      if (!changed) {
        await save({ status: 'failed', phase: 'done', result, error: 'The agent finished without changing any files.' });
        return;
      }
      result.changedFiles = await this.#git.changedFiles(task.worktreePath, task.baseRef);
      result.diffStat = await this.#git.diffStat(task.worktreePath, task.baseRef);

      // 4. Independent checks, run by JARVIS.
      await save({ phase: 'checks', result });
      const commands = task.checkCommands.length ? task.checkCommands : await defaultChecks(task.worktreePath);
      result.checks = await runChecks(task.worktreePath, commands, this.#d.exec);
      const reasons: string[] = [];
      if (commands.length === 0) reasons.push('No checks were configured, so nothing independent shows this works.');
      for (const c of result.checks) if (!c.passed) reasons.push(`${c.command} ${c.timedOut ? 'timed out' : `failed (exit ${c.exitCode})`}.`);

      // 5. Two separate reviews of the diff.
      await save({ phase: 'review', result });
      const { text, truncated } = await this.#git.diff(task.worktreePath, task.baseRef, 60_000);
      const reviews: Review[] = [];
      const ruleFiles = findGuidance(await this.#git.listFiles(task.worktreePath)).filter((g) => g.kind === 'rules' || g.kind === 'architecture').slice(0, 4);
      const guidanceText = guidanceExcerpt((await Promise.all(ruleFiles.map(async (g) => ({ path: g.path, text: await readFile(`${task.worktreePath}/${g.path}`, 'utf8').catch(() => '') })))).filter((f) => f.text));
      for (const kind of ['code', 'security'] as const) {
        const raw = await this.#d.reviewer(kind, buildReviewPrompt(kind, { title: task.title, instructions: task.instructions, diff: text, truncated, checks: result.checks, ...(guidanceText ? { guidance: guidanceText } : {}) }), { userId });
        const review = raw ? parseReview(kind, raw) : undefined;
        if (!review) reasons.push(`The ${kind} review could not be completed.`);
        else {
          reviews.push(review);
          if (review.verdict !== 'approve') reasons.push(`The ${kind} review asks for changes: ${review.summary}`);
        }
      }
      result.reviews = reviews;
      result.reasons = reasons;
      const ready = reasons.length === 0 && allPassed(result.checks) && reviews.length === 2;
      await save({ status: ready ? 'ready' : 'needs_work', phase: 'done', result });
    } catch (e) {
      await save({ status: 'failed', phase: 'done', result, error: e instanceof Error ? e.message : String(e) }).catch(() => {});
    }
  }

  async list(userId: string): Promise<DevTask[]> {
    const all = await this.#d.repo.list(userId);
    // A task still marked working that nothing is running was cut off when JARVIS closed.
    for (const t of all) {
      if (t.status === 'working' && !this.#running.has(t.id)) {
        t.status = 'failed';
        t.phase = 'done';
        t.error = 'JARVIS was closed while this task was running.';
        await this.#d.repo.update(userId, t.id, { status: 'failed', phase: 'done', error: t.error });
      }
    }
    return all;
  }

  /** Finds a job by its number (128, #128, "task 128", "job 128"), its full id, or the old six-character code (a3f9c2, #a3f9c2, T-a3f9c2). */
  async find(userId: string, ref: string): Promise<DevTask> {
    const r = ref.trim().toLowerCase().replace(/^(?:(?:coding\s+)?(?:task|job)\s*)?(t-|#)?\s*/, '');
    const all = await this.list(userId);
    if (/^\d{1,7}$/.test(r)) {
      const byNumber = (await this.#d.repo.byNumber?.(userId, Number(r))) ?? all.find((t) => t.number === Number(r));
      if (byNumber) return byNumber;
      // A six-digit code such as 123456 is a number only when a job has that number; otherwise it may be an old code.
      if (r.length < 4) throw new DevError(`There is no coding job #${Number(r)}.`, 404);
    }
    if (r.length < 4) throw new DevError('Give the job number (for example 128) or its code (for example a3f9c2).');
    const hits = all.filter((t) => t.id.toLowerCase() === r || shortId(t.id) === r || shortId(t.id).startsWith(r));
    if (hits.length === 0) throw new DevError(`There is no coding job ${ref}.`, 404);
    if (hits.length > 1) throw new DevError(`${ref} matches more than one task. Use more of the id.`, 409);
    return hits[0]!;
  }

  async get(userId: string, id: string): Promise<DevTask> {
    const t = (await this.list(userId)).find((x) => x.id === id);
    if (!t) throw new DevError('No such task.', 404);
    return t;
  }

  async diff(userId: string, id: string): Promise<{ text: string; truncated: boolean }> {
    const t = await this.get(userId, id);
    if (t.status === 'discarded') throw new DevError('This task was discarded.', 410);
    return this.#git.diff(t.worktreePath, t.baseRef);
  }

  async cancel(userId: string, id: string): Promise<void> {
    const t = await this.get(userId, id);
    const ac = this.#running.get(t.id);
    if (!ac) throw new DevError('This task is not running.', 409);
    ac.abort();
  }

  async discard(userId: string, id: string): Promise<void> {
    const t = await this.get(userId, id);
    if (this.#running.has(t.id)) throw new DevError('Cancel the task before discarding it.', 409);
    if (t.status === 'discarded') return;
    await this.#git.remove(t.repoPath, t.worktreePath, t.branch);
    await this.#d.repo.update(userId, t.id, { status: 'discarded', phase: 'done' });
  }

  /** Pushes the branch and opens a pull request. Only for a task that passed every check and both reviews. */
  async openPullRequest(userId: string, id: string): Promise<{ url: string }> {
    const t = await this.get(userId, id);
    if (t.status === 'pr_opened' && t.result.pr) return t.result.pr;
    if (t.status !== 'ready') throw new DevError('Only a task that passed its checks and both reviews can be opened as a pull request.', 409);
    await this.#git.push(t.worktreePath, t.branch, await this.#d.github?.pushEnv?.(t));
    const body = [
      t.instructions,
      '',
      '---',
      `Opened by JARVIS after the owner approved it. Checks run by JARVIS: ${(t.result.checks ?? []).map((c) => `${c.command} ${c.passed ? 'passed' : 'FAILED'}`).join('; ')}.`,
      ...(t.result.reviews ?? []).map((r) => `${r.kind} review (${r.verdict}): ${r.summary}`),
      '',
      t.result.diffStat ? `\`\`\`\n${t.result.diffStat}\n\`\`\`` : '',
    ].join('\n');
    const viaApi = await this.#d.github?.openPullRequest?.(t, { title: `JARVIS: ${t.title}`, body });
    if (viaApi) {
      await this.#d.repo.update(userId, t.id, { status: 'pr_opened', result: { ...t.result, pr: { url: viaApi.url } } });
      await Promise.resolve(this.#d.onPullRequest?.(userId, t, { url: viaApi.url })).catch(() => {});
      return { url: viaApi.url };
    }
    const args = ['pr', 'create', '--title', `JARVIS: ${t.title}`, '--body', body, '--head', t.branch, ...(t.baseBranch && t.baseBranch !== 'HEAD' ? ['--base', t.baseBranch] : [])];
    const r = await this.#d.exec('gh', args, { cwd: t.worktreePath, timeoutMs: 120_000 });
    const url = /https?:\/\/\S+/.exec(r.stdout)?.[0];
    if (r.code !== 0 || !url) throw new DevError(`The branch was pushed, but opening the pull request failed: ${(r.stderr || r.stdout).trim().slice(0, 300) || 'is the GitHub CLI (gh) installed and signed in?'}`, 502);
    await this.#d.repo.update(userId, t.id, { status: 'pr_opened', result: { ...t.result, pr: { url } } });
    await Promise.resolve(this.#d.onPullRequest?.(userId, t, { url })).catch(() => {});
    return { url };
  }
}
