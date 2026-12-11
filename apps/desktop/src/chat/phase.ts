/**
 * What the chat area shows, as one small state machine: the first load (loading, empty, ready, error) and the lazy older pages.
 * The empty state exists only in 'empty' (the server said there is no chat), never because a list happens to be empty.
 */
export type Phase = 'loading' | 'empty' | 'ready' | 'error';
export type Older = 'idle' | 'loading' | 'error' | 'end';
export interface ChatPhase { phase: Phase; older: Older }

export type PhaseAction =
  | { type: 'start' }
  | { type: 'loaded'; hasChat: boolean; more: boolean }
  | { type: 'failed' }
  | { type: 'fresh' }
  | { type: 'first_message' }
  | { type: 'older_start' }
  | { type: 'older_done'; more: boolean }
  | { type: 'older_failed' };

export const initialPhase: ChatPhase = { phase: 'loading', older: 'idle' };

export function phaseReducer(s: ChatPhase, a: PhaseAction): ChatPhase {
  switch (a.type) {
    case 'start': return initialPhase;
    case 'loaded': return a.hasChat ? { phase: 'ready', older: a.more ? 'idle' : 'end' } : { phase: 'empty', older: 'end' };
    case 'failed': return { phase: 'error', older: 'idle' };
    // New chat: a fresh view with nothing above it.
    case 'fresh': return { phase: 'empty', older: 'end' };
    case 'first_message': return s.phase === 'ready' ? s : { phase: 'ready', older: 'end' };
    case 'older_start': return s.phase === 'ready' && (s.older === 'idle' || s.older === 'error') ? { ...s, older: 'loading' } : s;
    case 'older_done': return s.older === 'loading' ? { ...s, older: a.more ? 'idle' : 'end' } : s;
    case 'older_failed': return s.older === 'loading' ? { ...s, older: 'error' } : s;
  }
}

/** Sending is allowed while the page is ready or empty; typed text is kept either way. */
export const canSend = (s: ChatPhase): boolean => s.phase === 'ready' || s.phase === 'empty' || s.phase === 'error';
