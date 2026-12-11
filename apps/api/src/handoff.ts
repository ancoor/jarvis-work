/**
 * Chat continuity (docs/design/CHAT-CONTINUITY.md): when a conversation fills the model's memory it is handed off to a new
 * segment that carries a summary and the last few messages. Pure rules, tested apart from the route: when to hand off, the
 * deterministic digest used when the model cannot write a summary, what the model sees in a handed-off segment, and the
 * opaque paging cursor.
 */
import type { ChatMessage, ContentPart } from '@jarvis/contracts';
import type { HistoryCursor, StoredMessage } from '@jarvis/database';
import { messageTokens } from './context-fit.ts';

/** Hand off at or above this share of the usable input budget. */
export const HANDOFF_THRESHOLD = 0.75;
/** The last user and assistant messages of the old segment that are carried over word for word. */
export const CARRY_MESSAGES = 4;
/** What a summary is allowed to cost in the new segment (also its output limit). */
export const SUMMARY_MAX_TOKENS = 600;
/** After a handoff the new segment (summary + carried messages + the new message) must use at most this share of the budget, or a handoff would not help. */
export const AFTER_HANDOFF_MAX = 0.5;
/** 'context_full' = the automatic handoff at the threshold; 'manual' = the owner asked for it. */
export type HandoffReason = 'context_full' | 'manual';
export const HANDOFF_REASON = 'context_full' as const satisfies HandoffReason;
export const MANUAL_HANDOFF_REASON = 'manual' as const satisfies HandoffReason;
export const HANDOFF_DIVIDER_TEXT = 'Continued in a new chat segment. Summary carried over.';

const approxTokens = (text: string): number => Math.ceil(text.length / 4);

export const partsText = (content: ContentPart[] | string): string =>
  typeof content === 'string' ? content : content.map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join(' ');

const clip = (text: string, max: number): string => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
};

/** Rows that go to the model: user and assistant turns, never markers. */
export const isTurn = (m: StoredMessage): boolean => (m.role === 'user' || m.role === 'assistant') && !m.kind;
const toChat = (m: StoredMessage): ChatMessage => ({ role: m.role as 'user' | 'assistant', content: m.content });

/** What the model may use of an input window once the system prompt and the room for the answer are taken out (same arithmetic as fitHistory's budget in the route). */
export function usableInputBudget(windowTokens: number, outputTokens: number, systemTokens: number): number {
  return Math.max(0, windowTokens - outputTokens - systemTokens - 200);
}

export interface HandoffInput {
  /** Model-facing messages of the current segment, summary excluded: carried messages, own messages, and the message being answered. */
  messages: readonly ChatMessage[];
  /** The message about to be answered (already included in `messages`). */
  newMessage?: ChatMessage;
  /** User and assistant turns this segment stored itself, before the message being answered (what would be carried over). */
  ownTurns: readonly ChatMessage[];
  /** Tokens of the summary already at the top of this segment (a handed-off segment), 0 otherwise. */
  summaryTokens?: number;
  budgetTokens: number;
}

export interface HandoffDecision { handoff: boolean; used: number; budget: number; ratio: number; why: 'below_threshold' | 'would_not_help' | 'nothing_to_summarize' | 'context_full' }

export function decideHandoff(i: HandoffInput): HandoffDecision {
  const used = i.messages.reduce((n, m) => n + messageTokens(m), 0) + (i.summaryTokens ?? 0);
  const budget = i.budgetTokens;
  const ratio = budget > 0 ? used / budget : Infinity;
  const base = { used, budget, ratio };
  if (ratio < HANDOFF_THRESHOLD) return { ...base, handoff: false, why: 'below_threshold' };
  const older = i.ownTurns;
  if (older.length < 2) return { ...base, handoff: false, why: 'nothing_to_summarize' };
  const tail = older.slice(-CARRY_MESSAGES);
  const after = tail.reduce((n, m) => n + messageTokens(m), 0) + SUMMARY_MAX_TOKENS + (i.newMessage ? messageTokens(i.newMessage) : 0);
  if (after > AFTER_HANDOFF_MAX * budget) return { ...base, handoff: false, why: 'would_not_help' };
  return { ...base, handoff: true, why: 'context_full' };
}

/** The last user and assistant rows of a segment that are carried over, and the first one's id (meta.carryFromMessageId). */
export function carriedTail(rows: readonly StoredMessage[]): StoredMessage[] {
  return rows.filter(isTurn).slice(-CARRY_MESSAGES);
}

/** The summary a handed-off segment starts with, from its marker row. */
export function handoffMarker(rows: readonly StoredMessage[]): StoredMessage | undefined {
  return rows.find((m) => m.kind === 'handoff');
}
export const markerSummary = (m: StoredMessage | undefined): string => (typeof m?.meta?.['summary'] === 'string' ? (m.meta['summary'] as string) : '');

/** The marker row that opens a new segment. */
export function handoffRow(args: { summary: string; fromConversationId: string; carryFromMessageId?: string | undefined; reason?: HandoffReason }) {
  return {
    role: 'system' as const,
    kind: 'handoff' as const,
    trust: 'system' as const,
    content: [{ type: 'text' as const, text: HANDOFF_DIVIDER_TEXT }],
    meta: { reason: args.reason ?? HANDOFF_REASON, summary: args.summary, fromConversationId: args.fromConversationId, ...(args.carryFromMessageId ? { carryFromMessageId: args.carryFromMessageId } : {}) },
  };
}

/**
 * Deterministic fallback summary: the opening request, then the latest exchanges, each trimmed. Used whenever the model
 * cannot write a summary, so a handoff never blocks a reply.
 */
export function buildDigest(rows: readonly StoredMessage[], previousSummary = ''): string {
  const turns = rows.filter(isTurn);
  const line = (m: StoredMessage, max: number) => `${m.role === 'user' ? 'User' : 'JARVIS'}: ${clip(partsText(m.content), max)}`;
  const out: string[] = ['(Automatic digest of the earlier conversation.)'];
  if (previousSummary) out.push(`Before that: ${clip(previousSummary, 800)}`);
  const first = turns.find((m) => m.role === 'user');
  if (first) out.push(`It began with:\n${line(first, 400)}`);
  const recent = turns.filter((m) => m !== first).slice(-6);
  if (recent.length > 0) out.push(`Most recent exchanges:\n${recent.map((m) => line(m, 300)).join('\n')}`);
  return out.join('\n\n');
}

export const SUMMARY_SYSTEM = 'You write a handoff summary of a conversation between a user and the assistant JARVIS, so the conversation can continue in a fresh context. Write plain text, at most 250 words. Keep: what the user is trying to do, decisions made, facts and names the user gave, open questions and next steps, and the user\'s preferences. Leave out small talk. Do not address the user.';

/** The text sent to the model to be summarized: the earlier summary (if any), then the newest turns that fit, each trimmed. */
export function summaryRequestText(rows: readonly StoredMessage[], previousSummary: string, maxTokens: number): string {
  const lines: string[] = [];
  let used = previousSummary ? approxTokens(previousSummary) : 0;
  const turns = rows.filter(isTurn);
  for (let i = turns.length - 1; i >= 0; i--) {
    const m = turns[i]!;
    const l = `${m.role === 'user' ? 'User' : 'JARVIS'}: ${clip(partsText(m.content), 2000)}`;
    const t = approxTokens(l);
    if (lines.length > 0 && used + t > maxTokens) break;
    lines.unshift(l);
    used += t;
  }
  const head = previousSummary ? `Summary of an even earlier part:\n${previousSummary}\n\n` : '';
  return `${head}Conversation to summarize:\n${lines.join('\n')}\n\nWrite the handoff summary now.`;
}

/** The summary text from a model answer, or the digest when the answer is empty. */
export function summaryOrDigest(text: string | undefined, rows: readonly StoredMessage[], previousSummary = ''): { summary: string; fallback: boolean } {
  const t = (text ?? '').trim();
  return t ? { summary: t, fallback: false } : { summary: buildDigest(rows, previousSummary), fallback: true };
}

export const SUMMARY_SECTION_TITLE = 'Summary of the earlier conversation';
/** The system prompt of a handed-off segment gets the summary as its own section. */
export function withSummarySection(system: string, summary: string): string {
  return summary ? `${system}\n\n${SUMMARY_SECTION_TITLE}:\n${summary}` : system;
}

export interface SegmentContext {
  /** The summary the segment starts with ('' for a fresh segment). */
  summary: string;
  /** Carried messages first, then this segment's own turns. Markers are never included. */
  messages: ChatMessage[];
}

/**
 * What the model sees of a segment besides the system prompt: the summary, the carried tail (from the previous segment,
 * given by the caller already cut to the right messages) and this segment's own turns.
 */
export function buildSegmentContext(ownRows: readonly StoredMessage[], carried: readonly StoredMessage[]): SegmentContext {
  const marker = handoffMarker(ownRows);
  return {
    summary: markerSummary(marker),
    messages: [...(marker ? carried.filter(isTurn) : []).map(toChat), ...ownRows.filter(isTurn).map(toChat)],
  };
}

/** Which of the previous segment's rows a marker carried: from `carryFromMessageId` on (at most CARRY_MESSAGES turns). */
export function carriedFrom(marker: StoredMessage | undefined, previousRows: readonly StoredMessage[]): StoredMessage[] {
  const from = marker?.meta?.['carryFromMessageId'];
  if (typeof from !== 'string') return [];
  const i = previousRows.findIndex((m) => m.id === from);
  return i < 0 ? [] : previousRows.slice(i).filter(isTurn).slice(0, CARRY_MESSAGES);
}

// --- paging cursor -------------------------------------------------------------------------------------------------

export const encodeCursor = (c: HistoryCursor): string => Buffer.from(`${c.ts}|${c.id}`, 'utf8').toString('base64url');

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** undefined for anything that is not a cursor this module made (the route answers 400). */
export function decodeCursor(raw: string): HistoryCursor | undefined {
  try {
    const [ts, id, ...rest] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
    if (rest.length > 0 || !ts || !id || !TS.test(ts) || !UUID.test(id)) return undefined;
    return { ts, id };
  } catch { return undefined; }
}
