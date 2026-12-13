/**
 * Creating a handoff (docs/design/CHAT-CONTINUITY.md), one way for both the automatic one (the send route) and the manual
 * one (POST /conversations/:id/handoff): summary from the model with the deterministic digest as fallback, the new segment
 * (private stays private), the marker row. Also the per-chat in-process lock that keeps a send and a handoff apart.
 */
import type { StoredMessage } from '@jarvis/database';
import type { AiCaller } from './ai-call.ts';
import {
  SUMMARY_MAX_TOKENS, SUMMARY_SYSTEM, carriedTail, handoffRow, summaryOrDigest, summaryRequestText, type HandoffReason,
} from './handoff.ts';
import type { Services } from './services.ts';

const held = new Set<string>();

/** Takes the lock of one chat (its newest segment id); undefined when it is already held. The returned function releases it. */
export function tryLockChat(id: string): (() => void) | undefined {
  if (held.has(id)) return undefined;
  held.add(id);
  return () => { held.delete(id); };
}

export interface HandoffCreated { conversationId: string; summary: string; reason: HandoffReason; at: string; tail: StoredMessage[] }

/**
 * Hands `fromId` off to a new segment. `prior` are its own rows, `carried` the rows carried into it from the segment before
 * (when it is itself a handed-off one), `previousSummary` its own opening summary. Throws if the segment cannot be created;
 * a failing summary call never throws (the digest is used).
 */
export async function createHandoff(s: Services, ai: AiCaller, a: {
  userId: string; workspaceId: string; fromId: string; prior: readonly StoredMessage[]; carried: readonly StoredMessage[];
  previousSummary: string; windowTokens: number; privateChat: boolean; reason: HandoffReason; signal?: AbortSignal | undefined;
}): Promise<HandoffCreated> {
  const rows = [...a.carried, ...a.prior];
  const asked = summaryRequestText(rows, a.previousSummary, Math.max(500, a.windowTokens - SUMMARY_MAX_TOKENS - 1500));
  let modelText: string | undefined;
  try {
    const r = await ai.generateFor('summary', { userId: a.userId, workspaceId: a.workspaceId }, { system: SUMMARY_SYSTEM, messages: [{ role: 'user', content: asked }], maxOutputTokens: SUMMARY_MAX_TOKENS, ...(a.signal ? { signal: a.signal } : {}) }, { privateChat: a.privateChat });
    if (r.kind === 'ok') modelText = r.response.text;
  } catch { modelText = undefined; }
  const { summary } = summaryOrDigest(modelText, rows, a.previousSummary);
  const tail = carriedTail(a.prior);
  const newId = await s.store.createHandoffSegment(a.userId, a.fromId, a.reason);
  const markerId = await s.store.appendMessage(a.userId, { conversationId: newId, ...handoffRow({ summary, fromConversationId: a.fromId, reason: a.reason, carryFromMessageId: tail[0]?.id }) });
  const at = (await s.store.messages(a.userId, newId)).find((m) => m.id === markerId)?.createdAt ?? new Date().toISOString();
  return { conversationId: newId, summary, reason: a.reason, at, tail };
}
