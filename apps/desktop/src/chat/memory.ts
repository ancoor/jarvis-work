/**
 * Chat memory: how much of the model's memory this chat uses, in the owner's words. Pure logic behind the footer meter and its panel
 * (docs/design/CHAT-CONTINUITY.md, revision 3). The owner never sees "token", "context window" or "ratio": they see "About 42K of 128K used".
 */
import type { ChatContext } from '../api.ts';

export type MemLevel = 'calm' | 'info' | 'warn' | 'full';

/** 800, 42K, 128K, 1M, 1.5M: whole thousands up to 999K, then millions with one decimal when it is not whole. */
export function formatSize(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, n) : 0;
  if (v < 1000) return String(Math.round(v));
  const k = Math.round(v / 1000);
  if (k < 1000) return `${k}K`;
  const m = Math.round(v / 100_000) / 10;
  return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
}

/** The share of the usable memory in use, held between 0 and 1 (a smaller model can make a chat "over full"). */
export const clampRatio = (r: number): number => (Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0);

export function levelOf(ratio: number): MemLevel {
  const r = clampRatio(ratio);
  if (r < 0.6) return 'calm';
  if (r < 0.75) return 'info';
  if (r < 0.95) return 'warn';
  return 'full';
}

export const LEVEL_SENTENCE: Record<MemLevel, string> = {
  calm: 'Plenty of room.',
  info: 'Filling up.',
  warn: 'Past the mark. JARVIS will compact this chat on its next message.',
  full: 'Full. JARVIS will compact before it answers.',
};
/** A chat that no longer fits the model's whole memory (a smaller model was picked). */
export const OVER_SENTENCE = 'JARVIS will compact before it answers.';

/** Without a window size there is nothing to show: the meter treats it like an error. */
export const hasWindow = (c: ChatContext | null | undefined): c is ChatContext => !!c && Number.isFinite(c.windowTokens) && c.windowTokens > 0;

export interface MemView {
  level: MemLevel;
  /** The chat no longer fits the model's whole memory. */
  over: boolean;
  /** 0 to 100, rounded: what the bar shows (used against the model's whole memory). aria-valuenow. */
  percent: number;
  /** The bar fill, 0 to 100; at least 2 when anything is used so it can be seen. */
  fill: number;
  /** Where the end kept free for the answer starts, in percent of the bar (100 when nothing is kept). */
  reserveFrom: number;
  /** Where JARVIS compacts on its own, in percent of the bar. */
  tick: number;
  /** "About 42K of 128K used" (or "Too long for Fast (32K)"): the panel's one number line, the desktop button, aria-valuetext. */
  words: string;
  /** "42K of 128K": the phone button. */
  short: string;
  /** "Under 1%" for a non-empty chat that rounds to zero, otherwise "38%". */
  percentText: string;
  ariaLabel: string;
  /** "Smart's memory for this chat. The shaded end ... JARVIS compacts on its own at the mark." */
  explain: string;
  sentence: string;
}

/**
 * The bar is drawn against the model's whole memory, so the words and the picture agree: 88K of 128K is about 69 percent of the bar.
 * Part of the end is kept free for the answer (shaded); JARVIS compacts at a share of the usable part (the mark). The level follows the
 * usable part, which is what decides when JARVIS compacts.
 */
export function memView(c: ChatContext): MemView {
  const ratio = clampRatio(c.ratio);
  const over = c.usedTokens > c.windowTokens;
  const share = clampRatio(c.usedTokens / c.windowTokens);
  const percent = Math.round(share * 100);
  const used = formatSize(c.usedTokens);
  const win = formatSize(c.windowTokens);
  const about = c.estimated ? 'About ' : '';
  const level = levelOf(over ? 1 : ratio);
  const model = c.modelLabel ?? 'this model';
  const words = over ? `Too long for ${model} (${win})` : `${about}${used} of ${win} used`;
  const percentText = c.usedTokens > 0 && percent === 0 ? 'Under 1%' : `${percent}%`;
  const reserveFrom = c.windowTokens > c.usableTokens && c.usableTokens > 0 ? (c.usableTokens / c.windowTokens) * 100 : 100;
  const free = Math.round(100 - reserveFrom);
  const own = c.modelLabel ? `${c.modelLabel}’s memory for this chat.` : 'Memory for this chat.';
  const handoffAt = Number.isFinite(c.handoffAt) && c.handoffAt > 0 && c.handoffAt <= 1 ? c.handoffAt : 0.75;
  return {
    level, over, percent,
    fill: over ? 100 : c.usedTokens > 0 ? Math.max(2, share * 100) : 0,
    reserveFrom, tick: reserveFrom * handoffAt,
    words, short: over ? `Over ${win}` : `${used} of ${win}`, percentText,
    ariaLabel: `Chat memory: ${words.charAt(0).toLowerCase()}${words.slice(1)}. Open details`,
    explain: `${own}${free > 0 ? ` The shaded end (about ${free}%) is kept free for the answer.` : ''} JARVIS compacts on its own at the mark.`,
    sentence: over ? OVER_SENTENCE : LEVEL_SENTENCE[level],
  };
}

export const MEM_ERROR_PANEL = 'JARVIS could not check this chat’s memory just now. You can keep chatting; JARVIS still compacts on its own when needed.';
export const COMPACT_CONFIRM = 'JARVIS will write a summary and carry the chat over to a new part. Your older messages stay above, and Chats lets you go back.';
export const COMPACT_HELP = 'Keeps the chat going in a new part with a summary.';

export interface CompactGate {
  /** The button can act. */
  ok: boolean;
  /** Why not, in plain words; null when it can. */
  reason: string | null;
}

/** Whether "Compact now" can be used: the server's answer, plus what only the screen knows (an answer or a compaction is running). */
export function compactGate(c: ChatContext, o: { answering: boolean; compacting: boolean }): CompactGate {
  if (o.compacting) return { ok: false, reason: 'Already compacting.' };
  if (o.answering) return { ok: false, reason: 'JARVIS is answering. Try again when it finishes.' };
  if (!c.canHandOff) return { ok: false, reason: c.cannotHandOffReason === 'nothing_to_summarize' ? 'Nothing to summarize yet. Send a few messages first.' : 'Not available right now.' };
  return { ok: true, reason: null };
}

export type CompactFailKind = 'nothing_to_summarize' | 'busy' | 'not_current' | 'failed';
export interface CompactFailure { kind: CompactFailKind; text: string; /** Another try can help. */ retry: boolean }

const CODES = ['nothing_to_summarize', 'busy', 'not_current'] as const;
export const BUSY_TEXT = 'JARVIS is still answering. Try again in a moment.';

/** The 409 code of an API error: from the usual envelope { error: { code, message, details } }, or (as a fallback) anywhere in the text. */
export function conflictCode(e: unknown): { code: (typeof CODES)[number]; headId?: string } | null {
  if ((e as { status?: number } | null)?.status !== 409) return null;
  const message = e instanceof Error ? e.message : String(e ?? '');
  try {
    const body = JSON.parse(message) as { error?: { code?: string; details?: { conversationId?: string } } };
    const c = CODES.find((x) => x === body.error?.code);
    if (c) return { code: c, ...(body.error?.details?.conversationId ? { headId: body.error.details.conversationId } : {}) };
  } catch { /* not JSON */ }
  const c = CODES.find((x) => message.includes(x));
  return c ? { code: c } : null;
}

/** A failed compaction in plain words. Anything that is not a known 409 is a plain failure. */
export function compactFailure(e: unknown): CompactFailure {
  const code = conflictCode(e)?.code;
  if (code === 'busy') return { kind: 'busy', text: BUSY_TEXT, retry: true };
  if (code === 'nothing_to_summarize') return { kind: 'nothing_to_summarize', text: 'There is nothing to summarize yet. Send a few messages first.', retry: false };
  if (code === 'not_current') return { kind: 'not_current', text: 'This chat has moved on, so it was not compacted. Nothing was changed.', retry: false };
  return { kind: 'failed', text: 'Could not compact this chat. Nothing was changed.', retry: true };
}

/** A message that could not go out because JARVIS is still answering or compacting this chat (409 busy): the owner keeps their text. */
export const isSendBusy = (e: unknown): boolean => conflictCode(e)?.code === 'busy';

/** What the live region says when a compaction ends. */
export const compactedAnnouncement = (c: ChatContext | null): string =>
  hasWindow(c) ? `Chat compacted. Memory is now ${memView(c).words.replace(/ used$/, '').replace(/^About /, 'about ')}.` : 'Chat compacted.';
