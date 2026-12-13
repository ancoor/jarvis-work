/**
 * The Developer Agent (spec Module 09, ADR-0010): JARVIS does not write its own code-editing agent. It starts
 * the owner's own, signed-in Claude Code in the task's worktree with a bounded task and a short list of
 * allowed tools. Whatever the agent says about its own work is only a note; the checks are run by JARVIS.
 */
import { attachmentSection } from './attachments.ts';
import { spawn } from 'node:child_process';
import { minimalEnv } from './exec.ts';
import { orientationSection, type GuidanceFile } from './orientation.ts';
import { RTK_ALLOWED_TOOLS, RTK_DENIED_TOOLS, readTotals, rtkSettingsFile, savedBetween, type Rtk, type RtkTotals } from './rtk.ts';

export interface DeveloperRequest {
  worktree: string;
  prompt: string;
  signal?: AbortSignal;
  timeoutMs: number;
  /** The task's Claude session. A new one is created with this id; with `resume` the existing one is continued, keeping its memory. */
  sessionId?: string;
  resume?: boolean;
}

export interface DeveloperResult {
  ok: boolean;
  /** The agent's own summary. Not evidence. */
  summary: string;
  turns?: number;
  error?: string;
  /** The session the run used (so a later `claude --resume <id>` continues it). */
  sessionId?: string;
  /** How big the session's context was at the end of the run, in tokens. */
  contextTokens?: number;
  /** The files the agent opened with its own Read calls (paths as it gave them). */
  reads?: string[];
  /** What RTK saved during this run, when it was on and could be measured. */
  rtk?: RtkTotals;
}

export type Developer = (req: DeveloperRequest) => Promise<DeveloperResult>;

/** Tools the agent may use without asking. Everything else is denied (there is nobody to ask in headless mode). */
export const ALLOWED_TOOLS = [
  'Read', 'Glob', 'Grep', 'Edit', 'Write',
  'Bash(pnpm:*)', 'Bash(npm:*)', 'Bash(npx:*)', 'Bash(node:*)',
  'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)',
];
export const DENIED_TOOLS = ['WebFetch', 'WebSearch', 'Bash(git push:*)', 'Bash(git remote:*)', 'Bash(curl:*)', 'Bash(rm:*)', 'Bash(del:*)', 'Bash(rmdir:*)'];

/** With `rtk`, every shell command the agent runs goes through RTK's hook, and the rtk forms of the allowed commands are allowed too. */
export function buildDeveloperArgs(model = 'sonnet', session?: { id: string; resume: boolean }, rtk?: Pick<Rtk, 'path'>): string[] {
  return [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    // With a session the conversation is kept on disk so a follow-up can continue it; without one nothing is saved.
    ...(session ? [session.resume ? '--resume' : '--session-id', session.id] : ['--no-session-persistence']),
    '--model', model,
    '--permission-mode', 'dontAsk',
    '--setting-sources', '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    ...(rtk ? ['--settings', rtkSettingsFile(rtk)] : []),
    '--allowedTools', ...ALLOWED_TOOLS, ...(rtk ? RTK_ALLOWED_TOOLS : []),
    '--disallowedTools', ...DENIED_TOOLS, ...(rtk ? RTK_DENIED_TOOLS(DENIED_TOOLS) : []),
  ];
}

const NEEDS_INPUT_RULE = '- If you cannot continue without an answer from the owner (a missing detail, a choice only they can make), stop and end your reply with one line: NEEDS_INPUT: <your question>. Do not guess.';

/** The question an agent asked the owner, if its reply ends by asking for input. Everything after the marker counts: a round of questions spans lines. */
export function extractQuestion(summary: string): string | undefined {
  const m = /^[ \t]*NEEDS_INPUT:[ \t]*([\s\S]+)$/im.exec(summary);
  const q = m?.[1]?.trim();
  return q ? q.slice(0, 4000) : undefined;
}

/**
 * The first phase of a task started with grilling: the agent asks the owner questions in rounds until nothing is left unsettled, and only
 * then builds. Each round ends the agent's turn with NEEDS_INPUT, so it reaches the owner as a question and the answer resumes the same session.
 */
export const GRILL_RULES = [
  'FIRST, GRILL THE OWNER. Do not create, edit or delete any file until the owner has confirmed they agree with your plan.',
  '- Explore the repository yourself first (read the code, the docs, AGENTS.md). Facts you can look up are your job: never ask the owner for them.',
  '- Ask only decisions that are the owner\'s. Work through them in rounds. In one round, ask every question whose answer does not depend on another question still open; questions that depend on those wait for the next round.',
  '- Format each question like this, and word it so that "yes" accepts your recommended answer:',
  '  Q1 - <short title>: <the question, with the choices if there are any>',
  '  Recommended: <your answer>',
  '- End your reply with a line `NEEDS_INPUT:` and then the round of questions after it. Say nothing after the questions.',
  '- Each answer may settle some questions and open others. Keep going until there are none left, with nothing silently assumed.',
  '- Then write "Shared understanding:" with short bullets (what you will build, which files it touches, how it will be checked), and end with `NEEDS_INPUT: Shall I start building?`.',
  '- Only after the owner says yes, build. If the task is truly trivial and nothing is open, still write the shared understanding and ask.',
].join('\n');

export function developerPrompt(o: { title: string; instructions: string; screenshots?: readonly string[]; grill?: boolean; guidance?: readonly GuidanceFile[] }): string {
  return [
    `You are the developer on one task, working in this git worktree (your current directory). Other people's work is elsewhere; change only files here.`,
    '',
    `Task: ${o.title}`,
    '',
    o.instructions.trim(),
    '',
    o.screenshots?.length ? attachmentSection(o.screenshots) : '',
    o.screenshots?.length ? '' : '',
    orientationSection(o.guidance ?? []),
    '',
    o.grill ? GRILL_RULES : '',
    o.grill ? '' : '',
    'Rules:',
    '- Make the smallest change that fully does the task, and add or update tests for it.',
    '- Run the project\'s own tests and type checks as you go. Do not say something passes unless you ran it and saw it pass.',
    '- Do not run git commit, git push or anything that contacts the network. JARVIS will commit and check your work itself.',
    '- Never write secrets, tokens or keys into files.',
    NEEDS_INPUT_RULE,
    '- When finished, reply with a short summary: what you changed, and what you ran with its result.',
  ].filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== '')).join('\n');
}

/** A follow-up in the same worktree: what was asked, what the agent said it did, what JARVIS found, and the owner's message. */
export function followUpPrompt(o: { title: string; instructions: string; previousSummary: string; problems: string[]; message: string; newScreenshots?: readonly string[] }): string {
  return [
    `You are continuing work on one task in this git worktree (your current directory). The earlier changes are already here.`,
    "",
    `Task: ${o.title}`,
    o.instructions.trim(),
    "",
    o.previousSummary ? `What you said you did last time: ${o.previousSummary}` : "",
    o.problems.length ? `JARVIS then ran its own checks and reviews and found these problems:\n${o.problems.map((p) => `- ${p}`).join("\n")}` : "",
    "",
    o.newScreenshots?.length ? attachmentSection(o.newScreenshots) : '',
    `The owner now says: ${o.message}`,
    "",
    "Rules: keep following the repository's own architecture, conventions and lifecycle (re-read its guidance files such as AGENTS.md or CLAUDE.md if unsure); change only files here; if you cannot continue without an answer from the owner, stop and end your reply with one line `NEEDS_INPUT: <your question>` instead of guessing; run the project's own tests and type checks and only say something passes if you saw it pass; do not run git commit or git push; never write secrets into files. When finished, reply with a short summary of what you changed and what you ran.",
  ].filter((l) => l !== "").join("\n");
}

interface Wire { type?: string; subtype?: string; is_error?: boolean; result?: string; num_turns?: number; session_id?: string; message?: { usage?: Record<string, number>; content?: { type?: string; name?: string; input?: { file_path?: unknown } }[] }; compact_metadata?: { pre_tokens?: number; post_tokens?: number }; compact_result?: string }

/** What a run printed: its final result, the session it used, and the size of the context at its last turn. */
export function parseDeveloperOutput(stdout: string): { final?: Wire; sessionId?: string; contextTokens?: number; compact?: { ok: boolean; preTokens?: number; postTokens?: number }; reads: string[] } {
  const reads: string[] = [];
  let final: Wire | undefined;
  let sessionId: string | undefined;
  let contextTokens: number | undefined;
  let compact: { ok: boolean; preTokens?: number; postTokens?: number } | undefined;
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const j = JSON.parse(t) as Wire;
      if (j.session_id) sessionId = j.session_id;
      if (j.type === 'result') final = j;
      // The files the agent opened itself, from its own Read calls: this is how JARVIS knows whether it read the repository's guidance.
      if (j.type === 'assistant') for (const b of j.message?.content ?? []) if (b.type === 'tool_use' && b.name === 'Read' && typeof b.input?.file_path === 'string' && reads.length < 400 && !reads.includes(b.input.file_path)) reads.push(b.input.file_path);
      if (j.type === 'assistant' && j.message?.usage) {
        const u = j.message.usage;
        contextTokens = (u['input_tokens'] ?? 0) + (u['cache_creation_input_tokens'] ?? 0) + (u['cache_read_input_tokens'] ?? 0);
      }
      if (j.type === 'system' && j.subtype === 'compact_boundary' && j.compact_metadata) compact = { ok: true, ...(j.compact_metadata.pre_tokens !== undefined ? { preTokens: j.compact_metadata.pre_tokens } : {}), ...(j.compact_metadata.post_tokens !== undefined ? { postTokens: j.compact_metadata.post_tokens } : {}) };
      if (j.type === 'system' && j.subtype === 'status' && j.compact_result === 'success' && !compact) compact = { ok: true };
    } catch { /* partial line */ }
  }
  return { reads, ...(final ? { final } : {}), ...(sessionId ? { sessionId } : {}), ...(contextTokens !== undefined ? { contextTokens } : {}), ...(compact ? { compact } : {}) };
}
let activeRuns = 0;
let startedRuns = 0;

/** The real runner. `binary` comes from resolveClaudeBinary(). */
export function claudeDeveloper(binary: string, model?: string, rtk?: Rtk): Developer {
  return async (req) => {
    // RTK keeps its own running total; what this run saved is the difference between a reading before and after it.
    // RTK's counter is shared by everything on the machine, so a figure is only trusted when no other run overlapped this one.
    const mine = ++startedRuns;
    const alone = activeRuns === 0;
    activeRuns += 1;
    const before = rtk ? await readTotals(rtk) : undefined;
    let result: DeveloperResult;
    try { result = await runDeveloper(binary, model, req, rtk); } finally { activeRuns -= 1; }
    if (!rtk || !before) return result;
    const saved = savedBetween(before, await readTotals(rtk));
    return alone && startedRuns === mine && saved && saved.commands > 0 ? { ...result, rtk: saved } : result;
  };
}

function runDeveloper(binary: string, model: string | undefined, req: DeveloperRequest, rtk?: Rtk): Promise<DeveloperResult> {
  return (
    new Promise((resolve) => {
      let out = '';
      let err = '';
      let timedOut = false;
      const child = spawn(binary, buildDeveloperArgs(model, req.sessionId ? { id: req.sessionId, resume: !!req.resume } : undefined, rtk), { cwd: req.worktree, env: minimalEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const kill = () => {
        if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
        else child.kill('SIGKILL');
      };
      const timer = setTimeout(() => { timedOut = true; kill(); }, req.timeoutMs);
      req.signal?.addEventListener('abort', kill, { once: true });
      child.stdout.on('data', (d: Buffer) => { if (out.length < 4_000_000) out += d.toString('utf8'); });
      child.stderr.on('data', (d: Buffer) => { if (err.length < 20_000) err += d.toString('utf8'); });
      child.stdin.on('error', () => {});
      child.stdin.end(req.prompt);
      child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, summary: '', error: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'Claude Code is not installed or not on PATH.' : e.message }); });
      child.on('close', (code) => {
        clearTimeout(timer);
        const { final, sessionId, contextTokens, reads } = parseDeveloperOutput(out);
        if (timedOut) return resolve({ ok: false, summary: final?.result ?? '', error: `The agent ran out of time (${Math.round(req.timeoutMs / 60000)} minutes) and was stopped.` });
        if (req.signal?.aborted) return resolve({ ok: false, summary: final?.result ?? '', error: 'Cancelled.' });
        if (!final || final.is_error || code !== 0) return resolve({ ok: false, summary: final?.result ?? '', error: (final?.result || err || `claude exited with code ${code}`).toString().trim().slice(0, 400) });
        resolve({ ok: true, summary: (final.result ?? '').trim(), ...(final.num_turns ? { turns: final.num_turns } : {}), ...(sessionId ?? req.sessionId ? { sessionId: (sessionId ?? req.sessionId)! } : {}), ...(contextTokens !== undefined ? { contextTokens } : {}), reads });
      });
    })
  );
}

/**
 * Shrinks a task's session (Claude Code's own /compact, which works headless when sent on stdin). The session keeps its id and its
 * memory of the work; only the long history is summarised. `focus` says what must survive.
 */
export type Compactor = (req: { worktree: string; sessionId: string; focus: string; timeoutMs: number; signal?: AbortSignal }) => Promise<{ ok: boolean; preTokens?: number; postTokens?: number; error?: string }>;

export function buildCompactArgs(model: string, sessionId: string): string[] {
  // No tools and no --disable-slash-commands: the slash command is the whole point of this call.
  return ['-p', '--output-format', 'stream-json', '--verbose', '--resume', sessionId, '--model', model, '--permission-mode', 'dontAsk', '--setting-sources', '', '--strict-mcp-config'];
}

export function claudeCompactor(binary: string, model = 'sonnet'): Compactor {
  return (req) =>
    new Promise((resolve) => {
      let out = '';
      let err = '';
      let timedOut = false;
      const child = spawn(binary, buildCompactArgs(model, req.sessionId), { cwd: req.worktree, env: minimalEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const kill = () => {
        if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
        else child.kill('SIGKILL');
      };
      const timer = setTimeout(() => { timedOut = true; kill(); }, req.timeoutMs);
      req.signal?.addEventListener('abort', kill, { once: true });
      child.stdout.on('data', (d: Buffer) => { if (out.length < 2_000_000) out += d.toString('utf8'); });
      child.stderr.on('data', (d: Buffer) => { if (err.length < 20_000) err += d.toString('utf8'); });
      child.stdin.on('error', () => {});
      child.stdin.end(`/compact ${req.focus.replace(/[\r\n]+/g, ' ').slice(0, 600)}`);
      child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
      child.on('close', () => {
        clearTimeout(timer);
        const { compact } = parseDeveloperOutput(out);
        if (timedOut) return resolve({ ok: false, error: 'Compacting took too long.' });
        if (!compact?.ok) return resolve({ ok: false, error: (err || 'Claude did not report a compaction.').trim().slice(0, 300) });
        resolve({ ok: true, ...(compact.preTokens !== undefined ? { preTokens: compact.preTokens } : {}), ...(compact.postTokens !== undefined ? { postTokens: compact.postTokens } : {}) });
      });
    });
}
