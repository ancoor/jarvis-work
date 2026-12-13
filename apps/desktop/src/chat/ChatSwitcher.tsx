/** The Chats button in the header and the list it opens: previous chats of this workspace, loaded in pages, a launcher for opening one. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api, ChatListItem } from '../api.ts';
import { Icon } from '../components/Icon.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { PHONE, useMedia } from '../use-media.ts';
import { hasOtherChats, moveCursor, rowView } from './chat-list.ts';
import { Popover } from './Popover.tsx';
import { PopHead } from './Summary.tsx';

type Load = 'loading' | 'idle' | 'more' | 'more_error' | 'error';

function useChatList(api: Api, workspaceId: string, tick: number) {
  const [items, setItems] = useState<ChatListItem[]>([]);
  const [state, setState] = useState<Load>('loading');
  const next = useRef<string | null>(null);
  const tok = useRef(0);
  const first = useCallback(() => {
    const t = ++tok.current;
    setState((s) => (s === 'idle' ? s : 'loading'));
    api.chats(workspaceId, { limit: 30 }).then((p) => { if (t !== tok.current) return; setItems(p.items); next.current = p.nextBefore; setState('idle'); })
      .catch(() => { if (t === tok.current) setState('error'); });
  }, [api, workspaceId]);
  useEffect(() => { first(); return () => { tok.current++; }; }, [first, tick]);
  const more = useCallback(() => {
    if (!next.current) return;
    const t = tok.current;
    setState('more');
    api.chats(workspaceId, { limit: 30, before: next.current }).then((p) => { if (t !== tok.current) return; setItems((h) => [...h, ...p.items.filter((x) => !h.some((y) => y.id === x.id))]); next.current = p.nextBefore; setState('idle'); })
      .catch(() => { if (t === tok.current) setState('more_error'); });
  }, [api, workspaceId]);
  return { items, state, more, first, hasMore: () => next.current !== null };
}

function List({ list, currentId, onPick, listRef }: { list: ReturnType<typeof useChatList>; currentId: string | null; onPick: (id: string, fromKeyboard: boolean) => void; listRef: React.RefObject<HTMLUListElement | null> }) {
  const rows = list.items.map((c) => rowView(c, currentId));
  const [cursor, setCursor] = useState(() => Math.max(0, rows.findIndex((r) => r.current)));
  const end = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState('');
  const hasRows = rows.length > 0;
  useEffect(() => { if (hasRows) listRef.current?.focus(); }, [hasRows, listRef]);
  useEffect(() => { document.getElementById(`cc-row-${rows[cursor]?.id}`)?.scrollIntoView({ block: 'nearest' }); }, [cursor]); // eslint-disable-line react-hooks/exhaustive-deps
  // Near the bottom of the list: the next page.
  useEffect(() => {
    const s = end.current;
    const root = listRef.current;
    if (!s || !root || list.state !== 'idle' || !list.hasMore()) return;
    const io = new IntersectionObserver((h) => { if (h.some((x) => x.isIntersecting)) { list.more(); setNote('Loaded more chats'); } }, { root, rootMargin: '0px 0px 120px 0px' });
    io.observe(s);
    return () => io.disconnect();
  }, [list.state, list.items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (list.state === 'loading' && rows.length === 0) {
    return <div className="cc-chats-skel" role="status"><span className="sr-only">Loading your chats</span>{[0, 1, 2, 3, 4].map((i) => <div key={i} className="cc-sk-row" aria-hidden="true"><i /><i /></div>)}</div>;
  }
  if (list.state === 'error' && rows.length === 0) {
    return <div className="cc-chats-msg" role="alert"><span className="cc-warn"><Icon name="alert" size={18} /></span>Couldn't load your chats.<button type="button" className="ghost small" onClick={list.first}>Try again</button></div>;
  }
  if (rows.length === 0) return <div className="cc-chats-msg">No other chats yet.</div>;
  const key = (e: React.KeyboardEvent) => {
    const n = moveCursor(e.key, cursor, rows.length);
    if (n !== null) { e.preventDefault(); setCursor(n); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const r = rows[cursor]; if (r) onPick(r.id, e.key === 'Enter'); }
  };
  return (
    <>
      <ul ref={listRef} className="cc-chat-list" role="listbox" aria-label="Previous chats" tabIndex={-1} aria-activedescendant={rows[cursor] ? `cc-row-${rows[cursor]!.id}` : undefined} onKeyDown={key}>
        {rows.map((r, i) => (
          <li key={r.id} id={`cc-row-${r.id}`} role="option" aria-selected={r.current} aria-label={r.label} aria-description={r.preview || undefined}
            className={`cc-chat-row${i === cursor ? ' cursor' : ''}${r.current ? ' current' : ''}`} onMouseEnter={() => setCursor(i)} onClick={() => onPick(r.id, false)}>
            <span className="cc-row-top">
              <span className="cc-row-lock" aria-hidden="true">{r.privateChat && <Icon name="lock" size={14} />}</span>
              <span className="cc-row-title">{r.title}</span>
              {r.current && <span className="cc-row-now">Current</span>}
              <span className="cc-row-when">{r.when}</span>
            </span>
            <span className="cc-row-bottom">
              <span className="cc-row-lock" aria-hidden="true" />
              <span className="cc-row-preview">{r.preview}</span>
              <span className="cc-row-counts">{r.counts}</span>
            </span>
          </li>
        ))}
        <li role="presentation" className="cc-list-end"><div ref={end} className="cc-end-sentinel" /></li>
      </ul>
      {list.state === 'more' && <div className="cc-chats-foot" role="status"><span className="spinner" aria-hidden="true" />Loading more chats</div>}
      {list.state === 'more_error' && <div className="cc-chats-foot" role="alert"><span className="cc-warn"><Icon name="alert" size={14} /></span>Couldn't load more chats.<button type="button" className="ghost small" onClick={list.more}>Try again</button></div>}
      <div className="sr-only" role="status" aria-live="polite">{note}</div>
    </>
  );
}

export function ChatSwitcher({ api, workspaceId, currentId, tick, onOpen, composerRef, maybeChats }: {
  /** Show the button while the first page is on its way (a chat exists, so there is probably something to switch to). */
  maybeChats: boolean;
  api: Api; workspaceId: string; currentId: string | null; tick: number; onOpen: (id: string) => void; composerRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const phone = useMedia(PHONE);
  const list = useChatList(api, workspaceId, tick);
  const close = useCallback(() => setOpen(false), []);
  const loadingFirst = list.state === 'loading' && list.items.length === 0;
  if (!open && !(loadingFirst ? maybeChats : hasOtherChats(list.items, currentId)) && list.state !== 'error') return null;
  const pick = (id: string, fromKeyboard: boolean) => {
    setOpen(false);
    if (id !== currentId) onOpen(id);
    // The list is a launcher: focus goes back to the button, or to the composer after Enter.
    setTimeout(() => (fromKeyboard ? composerRef.current : button.current)?.focus(), 0);
  };
  const body = (
    <div className="cc-chats-body">
      <PopHead title="Chats" onClose={phone ? close : undefined} />
      <List list={list} currentId={currentId} onPick={pick} listRef={listRef} />
    </div>
  );
  return (
    <>
      <button ref={button} type="button" className={`ghost cc-chats-btn${open ? ' open' : ''}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="chat" size={16} />Chats
      </button>
      {open && (phone
        ? <Sheet label="Chats" onClose={close} className="cc-sheet cc-chats-sheet" returnTo={button}>{body}</Sheet>
        : <Popover anchor={button} label="Chats" className="cc-chats" width={380} onClose={close} focusRef={listRef}>{body}</Popover>)}
    </>
  );
}
