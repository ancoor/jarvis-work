/**
 * The chat's memory numbers for the footer meter. One request token guards every fetch, so a late answer for another chat never lands.
 * It keeps the last numbers while it refetches (no flash), shows a skeleton only if the first load takes longer than 300 ms, and shows
 * "unknown" only when there is nothing earlier to keep. It never blocks sending.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api, ChatContext } from '../api.ts';
import { hasWindow } from './memory.ts';

export type MemState =
  | { status: 'none' }
  | { status: 'pending' }
  | { status: 'skeleton' }
  | { status: 'error' }
  | { status: 'ready'; ctx: ChatContext; /** a refetch is running */ refreshing: boolean };

export const SKELETON_AFTER_MS = 300;

/**
 * `refetchKey` changes whenever the numbers may have changed (an answer finished, the model changed, a part was opened).
 * `paused` holds fetching while a compaction runs; the held change is fetched when it ends.
 */
export function useChatMemory(api: Api, conversationId: string | null, refetchKey: string, paused: boolean): { state: MemState; refetch: () => void } {
  const [ctx, setCtx] = useState<ChatContext | null>(null);
  const [failed, setFailed] = useState(false);
  const [late, setLate] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [manual, setManual] = useState(0);
  const tok = useRef(0);
  const forId = useRef<string | null>(null);
  const held = useRef<ChatContext | null>(null);
  held.current = ctx;

  useEffect(() => {
    if (!conversationId) { tok.current++; forId.current = null; setCtx(null); setFailed(false); setLate(false); setRefreshing(false); return; }
    // Another chat: its numbers are not this chat's.
    const sameChat = forId.current === conversationId;
    if (!sameChat) { forId.current = conversationId; setCtx(null); setFailed(false); setLate(false); }
    if (paused) return;
    const t = ++tok.current;
    const had = sameChat && held.current !== null;
    setRefreshing(true);
    const timer = had ? undefined : setTimeout(() => { if (t === tok.current) setLate(true); }, SKELETON_AFTER_MS);
    api.chatContext(conversationId).then((c) => {
      if (t !== tok.current) return;
      if (!hasWindow(c)) throw new Error('no window');
      setCtx(c); setFailed(false);
    }).catch(() => {
      if (t === tok.current) setFailed(true);
    }).finally(() => {
      if (timer) clearTimeout(timer);
      if (t === tok.current) { setRefreshing(false); setLate(false); }
    });
    return () => { if (timer) clearTimeout(timer); };
  }, [api, conversationId, refetchKey, paused, manual]);

  // A failed first load stays "unknown" while it is tried again: the panel with its Try again button does not flicker away.
  const refetch = useCallback(() => { setManual((n) => n + 1); }, []);

  let state: MemState;
  if (!conversationId) state = { status: 'none' };
  else if (ctx) state = { status: 'ready', ctx, refreshing };
  else if (failed) state = { status: 'error' };
  else state = { status: late ? 'skeleton' : 'pending' };
  return { state, refetch };
}
