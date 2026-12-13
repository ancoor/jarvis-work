/** The chat transcript as a list of entries: stored history and live turns share one shape. Pure helpers, no React. */
import type { AiMode, ChatHistoryItem, SmartDecision } from '../api.ts';

export interface Entry {
  /** Stable React key. */
  key: string;
  /** The stored message id, once there is one (history rows). Used to drop duplicates. */
  id?: string;
  /** The chat part this entry belongs to. */
  conversationId: string | null;
  /** 'marker' is a quiet line (a change of model); 'handoff' is the seam where the chat continued in a new part. */
  role: 'user' | 'assistant' | 'marker' | 'handoff';
  text: string;
  /** Handoff seams: the summary the new part started from. */
  summary?: string;
  /** Handoff seams: the owner pressed "Compact now" (otherwise JARVIS did it because the chat got long). */
  manual?: boolean;
  routing?: { providerId: string; modelId: string; mode: AiMode; smart?: SmartDecision };
  pending?: boolean;
  notice?: string;
  pause?: { options: string[]; reason: string; why?: { reason: string; detail: string }; ask: string };
  /** The chat is being compacted while this answer waits (shown as the live progress line). */
  compacting?: boolean;
  /** Moved below a new seam: plays the short slide once. */
  moved?: boolean;
}

const textOf = (item: ChatHistoryItem): string => {
  const t = item.content.filter((p) => p.type === 'text' && typeof p.text === 'string').map((p) => p.text as string).join('\n');
  return t || (item.content.length ? '[attachment]' : '');
};

/** A stored message as an entry; null for rows the transcript does not show. */
export function fromHistoryItem(item: ChatHistoryItem): Entry | null {
  const base = { key: item.id, id: item.id, conversationId: item.conversationId };
  if (item.kind === 'handoff') {
    const s = item.meta?.['summary'];
    return { ...base, role: 'handoff', text: '', summary: typeof s === 'string' ? s : '', ...(item.meta?.['reason'] === 'manual' ? { manual: true } : {}) };
  }
  if (item.kind === 'model_changed') return item.role === 'system' ? { ...base, role: 'marker', text: textOf(item) } : null;
  if (item.kind) return null;
  if (item.role !== 'user' && item.role !== 'assistant') return null;
  return { ...base, role: item.role, text: textOf(item) };
}

/** Put an older page above what is held. Rows already held (by message id) are dropped, so a page that overlaps changes nothing. */
export function prependPage(held: Entry[], page: ChatHistoryItem[]): Entry[] {
  const have = new Set(held.map((e) => e.id).filter((x): x is string => !!x));
  const older: Entry[] = [];
  for (const item of page) {
    if (have.has(item.id)) continue;
    have.add(item.id);
    const e = fromHistoryItem(item);
    if (e) older.push(e);
  }
  return older.length ? [...older, ...held] : held;
}

/** The first page of a chat: the same mapping, de-duplicated. */
export const fromPage = (page: ChatHistoryItem[]): Entry[] => prependPage([], page);

/** The answer moved into a new part: the seam goes above the message that triggered it, which now belongs to the new part. */
export function applyHandoff(entries: Entry[], h: { conversationId: string; summary: string }): Entry[] {
  let u = -1;
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i]!.role === 'user') { u = i; break; }
  const at = u === -1 ? entries.length : u;
  const seam: Entry = { key: `handoff-${h.conversationId}`, conversationId: h.conversationId, role: 'handoff', text: '', summary: h.summary };
  const tail = entries.slice(at).map((e) => ({ ...e, conversationId: h.conversationId, ...(e.compacting ? { compacting: false } : {}), ...(e.role === 'user' ? { moved: true } : {}) }));
  return [...entries.slice(0, at), seam, ...tail];
}

/** Show the compaction progress in place of the waiting answer. */
export const markCompacting = (entries: Entry[], on: boolean): Entry[] =>
  entries.map((e, i) => (i === entries.length - 1 && e.role === 'assistant' && (on ? e.pending && !e.text : e.compacting) ? { ...e, compacting: on } : e));

/** Messages the owner can count: yours and JARVIS's. */
export const messageCount = (entries: Entry[]): number => entries.filter((e) => e.role === 'user' || e.role === 'assistant').length;

/** The key of the progress line a manual "Compact now" adds at the end of the transcript. */
export const COMPACT_KEY = 'manual-compact';

/** "Compact now" started: the live line goes at the end (the same line the automatic path shows). */
export const addCompactLine = (entries: Entry[]): Entry[] => [
  ...entries.filter((e) => e.key !== COMPACT_KEY),
  { key: COMPACT_KEY, conversationId: entries.at(-1)?.conversationId ?? null, role: 'assistant', text: '', compacting: true },
];

/** The compaction failed: the line goes and nothing else changed. */
export const dropCompactLine = (entries: Entry[]): Entry[] => entries.filter((e) => e.key !== COMPACT_KEY);

/** The owner's compaction finished: the line becomes the seam, at the end, and the chat goes on in the new part. */
export const applyManualHandoff = (entries: Entry[], h: { conversationId: string; summary: string }): Entry[] => [
  ...dropCompactLine(entries),
  { key: `handoff-${h.conversationId}`, conversationId: h.conversationId, role: 'handoff', text: '', summary: h.summary, manual: true },
];
