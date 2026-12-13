/**
 * The one place that works out how much of the model's memory a chat may use: the window of the model that would answer,
 * the room kept for its answer, the system prompt, and how full the current segment is. The send route and
 * GET /conversations/:id/context both call this, so the meter and the automatic handoff can never disagree.
 */
import { LOCAL_LOCALITIES, type ChatMessage } from '@jarvis/contracts';
import { buildContext, type RetrievedItem } from '@jarvis/memory';
import { windowFor } from './context-fit.ts';
import { chatWindow } from './continuity.ts';
import { friendlyModelName } from './model-label.ts';
import { messageTokens } from './context-fit.ts';
import { usableInputBudget, withSummarySection } from './handoff.ts';
import type { AiCaller } from './ai-call.ts';
import type { RecalledMemory, Services } from './services.ts';

export const SYSTEM_PROMPT = 'You are JARVIS, a personal AI assistant. Be concise, accurate and direct.';
export const OUTPUT_RESERVATION = 1024;
export const approxTokens = (text: string): number => Math.ceil(text.length / 4);

/** Assemble the system prompt + recalled memory into a budgeted context. */
export function buildSystem(memories: RecalledMemory[], messages: ChatMessage[], windowTokens: number): string {
  if (memories.length === 0) return SYSTEM_PROMPT;
  const items: RetrievedItem[] = memories.map((m) => ({ id: m.id, text: m.text, score: m.score }));
  const window = messages.map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join(' ') }));
  const built = buildContext(
    { system: SYSTEM_PROMPT, memories: items, messages: window, contextWindow: windowTokens, outputReservation: Math.min(OUTPUT_RESERVATION, Math.floor(windowTokens / 4)) },
    { countTokens: approxTokens, memoryBudgetTokens: Math.min(1500, Math.floor(windowTokens * 0.2)) },
  );
  const memSection = built.sections.find((sec) => sec.kind === 'memories');
  return memSection ? `${SYSTEM_PROMPT}\n\n${memSection.text}` : SYSTEM_PROMPT;
}

/** The room kept for the answer: a quarter of the window, at most 4096 tokens. */
export const outputTokensFor = (windowTokens: number): number => Math.min(4096, Math.floor(windowTokens / 4));

type Preview = Awaited<ReturnType<AiCaller['previewFor']>>;
export interface ChatWindow { preview: Preview; windowTokens: number; outputTokens: number }

/** What would answer the next message of this chat, and how big its memory is (the floor logic is the send path's). */
export async function resolveChatWindow(
  s: Services, ai: AiCaller, who: { userId: string; workspaceId: string },
  opts: { privateChat: boolean; ignorePin?: boolean; images?: boolean; text?: string },
  known?: Preview,
): Promise<ChatWindow> {
  const { text, ...rest } = opts;
  const preview = known ?? await ai.previewFor('chat', who, { privateChat: rest.privateChat, ignorePin: rest.ignorePin === true, ...(rest.images ? { images: true } : {}), ...(text !== undefined ? { text } : {}) });
  const selected = preview.selected;
  const online = s.environment?.online ?? true;
  const hasCloudConnection = (await s.store.connections(who.userId)).some((c) => c.enabled && c.healthy && !LOCAL_LOCALITIES.includes(c.locality));
  const floor = windowFor({ mode: preview.effectiveMode, online, hasCloudConnection });
  const windowTokens = chatWindow({ pinned: preview.pinned, contextWindow: selected?.contextWindow, minContextWindow: preview.minContextWindow, floor });
  return { preview, windowTokens, outputTokens: outputTokensFor(windowTokens) };
}

export interface ContextUsage {
  windowTokens: number;
  /** Room for the system prompt, the summary and the history: the window minus the room kept for the answer (and a small margin). */
  usableTokens: number;
  /** System prompt + summary section + carried and own messages. */
  usedTokens: number;
  systemTokens: number;
  ratio: number;
}

/** How full a segment is. `messages` are what the model would see of it (carried first, own turns after), summary excluded. */
export function contextUsage(a: { windowTokens: number; outputTokens: number; system: string; messages: readonly ChatMessage[] }): ContextUsage {
  const usableTokens = usableInputBudget(a.windowTokens, a.outputTokens, 0);
  const systemTokens = approxTokens(a.system);
  const usedTokens = systemTokens + a.messages.reduce((n, m) => n + messageTokens(m), 0);
  return { windowTokens: a.windowTokens, usableTokens, usedTokens, systemTokens, ratio: usableTokens > 0 ? usedTokens / usableTokens : Infinity };
}

export { friendlyModelName, withSummarySection };
