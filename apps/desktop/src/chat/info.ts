/** What the "About this chat" popover and sheet say, worked out from `chat/current`. */
import type { ChatCurrent } from '../api.ts';
import { formatWhen, messagesLine } from './dates.ts';

export interface InfoView {
  started: { text: string; iso: string };
  /** When the chat was carried over with a summary; null for a chat that never was. */
  continued: { text: string; iso: string } | null;
  status: 'fresh' | 'continued';
  messages: string;
  /** Carried-over chats: the sentence and the summary behind "Show summary". */
  carried: { sentence: string; summary: string } | null;
  privateChat: boolean;
}

export const CARRIED_SENTENCE = 'This chat got long, so JARVIS carried it over with a summary.';
export const CARRIED_SENTENCE_MANUAL = 'You compacted this chat.';

/** Null when there is no chat to describe (nothing is shown then). */
export function infoView(c: ChatCurrent | null, now: Date = new Date()): InfoView | null {
  if (!c || !c.conversationId || !c.startedAt) return null;
  const carried = c.origin === 'handoff';
  const part = c.segmentStartedAt ?? c.startedAt;
  return {
    started: { text: formatWhen(c.startedAt, now), iso: c.startedAt },
    continued: carried ? { text: formatWhen(part, now), iso: part } : null,
    status: carried ? 'continued' : 'fresh',
    messages: messagesLine(c.messages),
    carried: carried ? { sentence: c.handoff?.reason === 'manual' ? CARRIED_SENTENCE_MANUAL : CARRIED_SENTENCE, summary: c.handoff?.summary ?? '' } : null,
    privateChat: c.privateChat,
  };
}
