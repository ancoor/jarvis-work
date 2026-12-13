/**
 * Keeping a long conversation inside the model's memory (spec Module 19). The full transcript always stays in
 * the database; what is sent to the model is the newest part that fits. Windows are deliberately conservative
 * because the model is only chosen after the request is built. Rolling summaries are not built yet: older
 * messages are left out, and the model is told so rather than left to guess.
 */
import type { ChatMessage } from '@jarvis/contracts';

/** What a picture or document costs the model, roughly. */
const ATTACHMENT_TOKENS = 800;

export const messageTokens = (m: ChatMessage): number => {
  if (typeof m.content === 'string') return Math.ceil(m.content.length / 4) + 4;
  return m.content.reduce((n, p) => n + (p.type === 'text' ? Math.ceil(p.text.length / 4) : ATTACHMENT_TOKENS), 4);
};

export interface WindowInput {
  mode: 'smart' | 'free' | 'paid' | 'local';
  online: boolean;
  /** At least one enabled, healthy connection that is not on this computer or LAN. */
  hasCloudConnection: boolean;
}

/** The smallest context window the answering model could have, so a chat never overflows it. */
export function windowFor(i: WindowInput): number {
  if (i.mode === 'local' || !i.hasCloudConnection || (i.mode === 'smart' && !i.online)) return 4096;
  return i.mode === 'free' ? 16_000 : 32_000;
}

export interface Fitted {
  messages: ChatMessage[];
  /** How many of the oldest messages were left out. */
  omitted: number;
}

/**
 * Newest messages that fit in `budgetTokens`. The newest message is always kept, even alone over budget (the
 * model or provider will report that honestly). The kept list starts with a user message, as providers require.
 */
export function fitHistory(messages: ChatMessage[], budgetTokens: number): Fitted {
  const kept: ChatMessage[] = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const t = messageTokens(messages[i]!);
    if (kept.length > 0 && used + t > budgetTokens) break;
    kept.unshift(messages[i]!);
    used += t;
  }
  while (kept.length > 1 && kept[0]!.role !== 'user') kept.shift();
  return { messages: kept, omitted: messages.length - kept.length };
}

export const OMITTED_NOTE = 'Note: the oldest messages of this conversation were left out to fit your model\'s memory. If something earlier matters, ask the user to repeat it.';
