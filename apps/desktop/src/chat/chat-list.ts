/** What a row of the Chats list says, and how the keyboard cursor moves. Pure, so it can be tested. */
import type { ChatListItem } from '../api.ts';
import { formatWhen, messagesLine } from './dates.ts';

export interface ChatRowView { id: string; title: string; preview: string; when: string; counts: string; privateChat: boolean; current: boolean; label: string }

export function rowView(c: ChatListItem, currentId: string | null, now: Date = new Date()): ChatRowView {
  const title = c.title.trim() || 'Untitled chat';
  const when = formatWhen(c.lastActivityAt, now);
  const counts = messagesLine(c.messages);
  const current = c.id === currentId;
  const label = [`${title}.`, `${when}.`, `${counts}.`, c.privateChat ? 'Private.' : '', current ? 'Current.' : ''].filter(Boolean).join(' ');
  return { id: c.id, title, preview: c.preview.trim(), when, counts, privateChat: c.privateChat, current, label };
}

/** Is there any chat to switch to? The current chat alone does not count. */
export const hasOtherChats = (items: ChatListItem[], currentId: string | null): boolean => items.some((c) => c.id !== currentId);

/** Move the cursor for a key; null when the key is not one the list handles. */
export function moveCursor(key: string, at: number, count: number): number | null {
  if (count === 0) return null;
  const clamp = (n: number) => Math.max(0, Math.min(count - 1, n));
  switch (key) {
    case 'ArrowDown': return clamp(at + 1);
    case 'ArrowUp': return clamp(at - 1);
    case 'PageDown': return clamp(at + 5);
    case 'PageUp': return clamp(at - 5);
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}
