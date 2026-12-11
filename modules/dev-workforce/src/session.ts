/**
 * A coding task's Claude session. Every task has its own, so a later fix can continue the same conversation with `claude --resume <id>`
 * run in the task's folder. Long sessions cost more and think worse, so before a follow-up JARVIS keeps them lean:
 *   - past `compactAt` tokens the session is compacted (same id, long history summarised);
 *   - if it is still too big afterwards, or already past `handoffAt`, work moves to a fresh session seeded with a summary
 *     built from JARVIS's own records (no extra model call), and the task's session id is updated.
 * Numbers are tokens of context. About 15k of every dev session is Claude Code's own fixed instructions, so thresholds sit above that.
 */
export interface SessionLimits {
  compactAt: number;
  handoffAt: number;
  /** After compacting, a session estimated at or above this is handed over instead. */
  handoffAfterCompact: number;
  /** The fixed part of every session, added to what a compaction reports as left. */
  baseline: number;
}

export const DEFAULT_LIMITS: SessionLimits = { compactAt: 60_000, handoffAt: 120_000, handoffAfterCompact: 90_000, baseline: 15_000 };

export interface SessionInfo {
  id: string;
  /** True until the first run has really started it; a fresh session is created, not resumed. */
  fresh: boolean;
  contextTokens: number;
  runs: number;
  compactions: number;
  handoffs: number;
  startedAt: string;
  limits: SessionLimits;
  /** Earlier sessions of this task, oldest first, with why each ended. */
  history: { id: string; startedAt: string; endedAt: string; endedBecause: 'handoff' | 'lost' }[];
  lastCompaction?: { at: string; preTokens?: number; postTokens?: number };
  /** The summary a fresh session starts from after a handoff. Cleared once the session has started. */
  handoffNote?: string;
}

export function newSession(id: string, now: Date, limits: SessionLimits, prev?: SessionInfo, because: 'handoff' | 'lost' = 'handoff', note?: string): SessionInfo {
  return {
    id, fresh: true, contextTokens: 0, runs: 0, compactions: prev?.compactions ?? 0, handoffs: (prev?.handoffs ?? 0) + (prev ? 1 : 0),
    startedAt: now.toISOString(), limits,
    history: prev ? [...prev.history, { id: prev.id, startedAt: prev.startedAt, endedAt: now.toISOString(), endedBecause: because }].slice(-20) : [],
    ...(note ? { handoffNote: note } : {}),
  };
}

export type SessionAction = 'none' | 'compact' | 'handoff';

/** What to do with a session before it is used again. */
export function nextAction(s: Pick<SessionInfo, 'fresh' | 'contextTokens'>, l: SessionLimits): SessionAction {
  if (s.fresh) return 'none';
  if (s.contextTokens >= l.handoffAt) return 'handoff';
  if (s.contextTokens >= l.compactAt) return 'compact';
  return 'none';
}

/** After a compaction: how big the session is now (an estimate), and whether it is still too big to keep. */
export function afterCompaction(postTokens: number | undefined, l: SessionLimits): { contextTokens: number; action: 'keep' | 'handoff' } {
  // If Claude did not say how much is left, assume a typical result rather than the old size, so a successful compaction is not repeated forever.
  const est = (postTokens ?? 15_000) + l.baseline;
  return { contextTokens: est, action: est >= l.handoffAfterCompact ? 'handoff' : 'keep' };
}

export const compactFocus = (title: string): string =>
  `Keep: the goal of this task ("${title.slice(0, 120)}"), which files were changed and why, decisions the owner made, any open question or failing check, and what is left to do. Drop old tool output and dead ends.`;

interface NoteTask {
  title: string;
  instructions: string;
  result: {
    chat?: { role: string; text: string }[];
    grill?: boolean;
    attachments?: { path: string }[];
    changedFiles?: string[];
    diffStat?: string;
    checks?: { command: string; passed: boolean; tail: string }[];
    reasons?: string[];
    question?: string;
    agent?: { summary: string };
  };
}

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The summary a fresh session starts from, written from what JARVIS recorded (no model call). The code itself is in the folder. */
export function buildHandoffNote(t: NoteTask): string {
  const r = t.result;
  const talk = (r.chat ?? []).filter((c) => c.role !== 'system').slice(-12).map((c) => `${c.role === 'owner' ? 'Owner' : 'You'}: ${cut(c.text.replace(/\s+/g, ' '), 600)}`);
  const failing = (r.checks ?? []).filter((c) => !c.passed).map((c) => `- ${c.command} failed. Output ended with: ${cut(c.tail.replace(/\s+/g, ' ').slice(-500), 500)}`);
  return cut([
    'HANDOFF. You are continuing a task that an earlier session of you worked on. That session was getting long, so you start fresh from this summary. The files in this folder already contain all the work done so far: read them before changing anything.',
    '',
    `Task: ${t.title}`,
    t.instructions.trim(),
    '',
    talk.length ? `The conversation so far (most recent last):\n${talk.join('\n')}` : '',
    r.changedFiles?.length ? `Files changed so far: ${r.changedFiles.slice(0, 40).join(', ')}${r.diffStat ? `\n${r.diffStat}` : ''}` : '',
    failing.length ? `Checks that were failing at last look:\n${failing.join('\n')}` : '',
    r.reasons?.length ? `Why it was not ready at last look:\n${r.reasons.map((x) => `- ${x}`).join('\n')}` : '',
    r.grill ? 'This task began with a grilling phase: the owner\'s answers in the conversation above are settled decisions, so do not ask them again.' : '',
    r.attachments?.length ? `Screenshots the owner attached (open them with the Read tool): ${r.attachments.map((a) => a.path).join(', ')}` : '',
    r.question ? `You had asked the owner: ${r.question}` : '',
  ].filter((l) => l !== '').join('\n'), 7000);
}

export type StatusState = 'in_progress' | 'waiting_for_you' | 'done' | 'needs_attention' | 'stopped';

const PHASE_TEXT: Record<string, string> = {
  setup: 'installing packages',
  agent: 'Claude is working on it',
  checks: 'JARVIS is running the checks',
  review: 'the change is being reviewed',
  compacting: 'compacting its memory so later changes stay fast and cheap',
  handoff: 'handing over to a fresh Claude session (the old one got long); nothing is lost',
};

/** One line the owner (or the chat) can understand: is this task done, in progress, or waiting for something. */
export function plainStatus(t: { status: string; phase: string; result: { question?: string } }): { state: StatusState; text: string } {
  switch (t.status) {
    case 'working': return { state: 'in_progress', text: `in progress: ${PHASE_TEXT[t.phase] ?? 'working'}` };
    case 'needs_input': return { state: 'waiting_for_you', text: `waiting for you${t.result.question ? `: ${t.result.question}` : ''}` };
    case 'ready': return { state: 'done', text: 'done and verified: the checks passed and both reviews approved; ready for you to open a pull request' };
    case 'pr_opened': return { state: 'done', text: 'done: a pull request is open' };
    case 'needs_work': return { state: 'needs_attention', text: 'finished, but not ready: a check failed or a review asked for changes' };
    case 'failed': return { state: 'stopped', text: 'stopped with a problem' };
    case 'cancelled': return { state: 'stopped', text: 'cancelled' };
    case 'discarded': return { state: 'stopped', text: 'discarded' };
    default: return { state: 'in_progress', text: t.status };
  }
}

/** "about 45k tokens", "about 1.2M tokens". */
export const tokensText = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
