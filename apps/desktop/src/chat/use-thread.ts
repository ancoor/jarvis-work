/**
 * The chat the owner is looking at: which chat it is, its rows (stored history plus the turns of this session), the first-load phase
 * and the lazy older pages. One request token guards every async step, so a late answer from another workspace or an earlier open
 * can never land in the wrong chat.
 */
import { useCallback, useEffect, useReducer, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { Api, ChatCurrent } from '../api.ts';
import { fromPage, prependPage, type Entry } from './entries.ts';
import { initialPhase, phaseReducer, type ChatPhase } from './phase.ts';

export interface Thread {
  phase: ChatPhase;
  entries: Entry[];
  setEntries: Dispatch<SetStateAction<Entry[]>>;
  conversationId: string | null;
  /** Always the newest id (a send can move the chat to a new part). */
  idRef: { current: string | null };
  setConversationId: (id: string | null) => void;
  current: ChatCurrent | null;
  chatStartedAt: string | null;
  /** Bumped when a first page is applied (scroll to the bottom) and when an older page is (restore the anchor). */
  loadTick: number;
  prependTick: number;
  /** Called right before an older page is put in, so the view can remember where it is. */
  beforePrepend: { current: (() => void) | null };
  loadOlder: () => void;
  /** Try the first load again. Resolves true when the chat loaded. */
  reload: () => Promise<boolean>;
  openChat: (id: string) => void;
  /** New chat: a fresh view. False when it already was one (nothing to do). */
  startFresh: () => boolean;
  /** The chat that was open before New chat, until a first message is sent. */
  previousChat: string | null;
  backToPrevious: () => void;
  /** A first message went out in a fresh view. */
  firstMessageSent: () => void;
  refreshCurrent: () => void;
  /** Bumps after anything that can change the Chats list (a send, an open). */
  listTick: number;
}

export function useChatThread(api: Api, workspaceId: string): Thread {
  const [phase, dispatch] = useReducer(phaseReducer, initialPhase);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [conversationId, setConvState] = useState<string | null>(null);
  const [current, setCurrent] = useState<ChatCurrent | null>(null);
  const [chatStartedAt, setChatStartedAt] = useState<string | null>(null);
  const [loadTick, setLoadTick] = useState(0);
  const [prependTick, setPrependTick] = useState(0);
  const [previousChat, setPrevious] = useState<string | null>(null);
  const [listTick, setListTick] = useState(0);
  const idRef = useRef<string | null>(null);
  const tok = useRef(0);
  const next = useRef<string | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const wsRef = useRef(workspaceId);
  wsRef.current = workspaceId;
  const target = useRef<string | null>(null);
  const beforePrepend = useRef<(() => void) | null>(null);

  const setConversationId = useCallback((id: string | null) => { idRef.current = id; setConvState(id); }, []);

  const load = useCallback(async (open: string | null): Promise<boolean> => {
    const ws = wsRef.current;
    const t = ++tok.current;
    const stale = () => t !== tok.current;
    target.current = open;
    dispatch({ type: 'start' });
    setEntries([]);
    setCurrent(null);
    setChatStartedAt(null);
    next.current = null;
    setConversationId(open);
    try {
      // Opening from the list: the history request starts first, the "open" mark follows in the background.
      const marked = open ? api.openChat(open).then(() => api.chatCurrent(ws)).catch(() => null) : null;
      let cur: ChatCurrent | null = null;
      let id = open;
      if (!open) {
        cur = await api.chatCurrent(ws);
        if (stale()) return false;
        id = cur.conversationId;
      }
      if (!id) {
        setConversationId(null);
        setCurrent(cur);
        dispatch({ type: 'loaded', hasChat: false, more: false });
        return true;
      }
      const page = await api.chatHistory(id, { limit: 30 });
      if (stale()) return false;
      setConversationId(id);
      setEntries(fromPage(page.items));
      next.current = page.nextBefore;
      setChatStartedAt(page.chatStartedAt ?? null);
      if (cur) setCurrent(cur);
      dispatch({ type: 'loaded', hasChat: true, more: !!page.nextBefore });
      setLoadTick((n) => n + 1);
      if (marked) void marked.then((c) => { if (!stale() && c) setCurrent(c); });
      setListTick((n) => n + 1);
      return true;
    } catch {
      if (!stale()) dispatch({ type: 'failed' });
      return false;
    }
  }, [api, setConversationId]);

  // A chat belongs to one workspace: opening the screen and switching workspace both resume that workspace's current chat.
  useEffect(() => {
    setPrevious(null);
    void load(null);
    return () => { tok.current++; };
  }, [workspaceId, load]);

  const loadOlder = useCallback(() => {
    const p = phaseRef.current;
    const id = idRef.current;
    if (p.phase !== 'ready' || (p.older !== 'idle' && p.older !== 'error') || !next.current || !id) return;
    const t = tok.current;
    const before = next.current;
    dispatch({ type: 'older_start' });
    api.chatHistory(id, { limit: 30, before }).then((page) => {
      if (t !== tok.current) return;
      beforePrepend.current?.();
      setEntries((held) => prependPage(held, page.items));
      next.current = page.nextBefore;
      if (page.chatStartedAt) setChatStartedAt(page.chatStartedAt);
      setPrependTick((n) => n + 1);
      dispatch({ type: 'older_done', more: !!page.nextBefore });
    }).catch(() => { if (t === tok.current) dispatch({ type: 'older_failed' }); });
  }, [api]);

  const refreshCurrent = useCallback(() => {
    const ws = wsRef.current;
    const t = tok.current;
    api.chatCurrent(ws).then((c) => { if (t === tok.current && wsRef.current === ws) setCurrent(c); }).catch(() => {});
    setListTick((n) => n + 1);
  }, [api]);

  const startFresh = useCallback((): boolean => {
    if (!idRef.current) return false;
    tok.current++;
    setPrevious(idRef.current);
    setConversationId(null);
    setEntries([]);
    setCurrent(null);
    setChatStartedAt(null);
    next.current = null;
    dispatch({ type: 'fresh' });
    return true;
  }, [setConversationId]);

  const openChat = useCallback((id: string) => {
    if (id === idRef.current && phaseRef.current.phase === 'ready') return;
    setPrevious(null);
    void load(id);
  }, [load]);

  return {
    phase, entries, setEntries, conversationId, idRef, setConversationId, current, chatStartedAt, loadTick, prependTick, beforePrepend,
    loadOlder, reload: () => load(target.current), openChat, startFresh, previousChat,
    backToPrevious: () => { if (previousChat) openChat(previousChat); },
    firstMessageSent: () => { setPrevious(null); dispatch({ type: 'first_message' }); setListTick((n) => n + 1); },
    refreshCurrent, listTick,
  };
}
