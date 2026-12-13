/**
 * The scrolling transcript: one scroll that always ends at "now". Shows the first-load states (blank, skeleton, empty, error), loads older
 * pages as the owner nears the top without moving what they are reading, follows new content only while they are at the bottom, and
 * offers a jump pill when they are not.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Icon } from '../components/Icon.tsx';
import { formatStarted } from './dates.ts';
import type { Entry } from './entries.ts';
import type { ChatPhase } from './phase.ts';
import { anchorOf, distanceFromBottom, isAway, isStuck, topAfterPrepend } from './scroll.ts';

export function Transcript({ phase, entries, chatStartedAt, loadTick, prependTick, sendTick, streaming, beforePrepend, scrollRef, onLoadOlder, onRetry, renderEntry, empty }: {
  phase: ChatPhase; entries: Entry[]; chatStartedAt: string | null; loadTick: number; prependTick: number; sendTick: number; streaming: boolean;
  beforePrepend: { current: (() => void) | null }; scrollRef: RefObject<HTMLDivElement | null>;
  onLoadOlder: () => void; onRetry: () => void; renderEntry: (e: Entry, i: number) => ReactNode; empty: ReactNode;
}) {
  const sentinel = useRef<HTMLDivElement>(null);
  const anchor = useRef<number | null>(null);
  const stuck = useRef(true);
  const size = useRef({ h: 0, c: 0 });
  const lastPrepend = useRef(prependTick);
  const lastLoad = useRef(loadTick);
  const lastSend = useRef(sendTick);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const [loadedNote, setLoadedNote] = useState('');

  // The skeleton appears only after 150 ms: most loads finish sooner and a flashing placeholder is worse than a blank beat.
  useEffect(() => {
    if (phase.phase !== 'loading') { setShowSkeleton(false); return; }
    const t = setTimeout(() => setShowSkeleton(true), 150);
    return () => clearTimeout(t);
  }, [phase.phase]);

  // Only the owner's own scrolling decides whether new content is followed; growth or shrinkage of the box never does.
  const measure = useCallback((fromScroll = false) => {
    const el = scrollRef.current;
    if (!el) return;
    const d = distanceFromBottom(el.scrollHeight, el.scrollTop, el.clientHeight);
    // A scroll event that comes with a change of size is the browser adjusting, not the owner scrolling.
    const resized = size.current.h !== el.scrollHeight || size.current.c !== el.clientHeight;
    size.current = { h: el.scrollHeight, c: el.clientHeight };
    if (fromScroll && !resized) stuck.current = isStuck(d);
    setAway(isAway(d));
    if (isStuck(d)) setUnseen(false);
  }, [scrollRef]);

  beforePrepend.current = () => { const el = scrollRef.current; anchor.current = el ? anchorOf(el.scrollHeight, el.scrollTop) : null; };

  // Before paint: restore the place after an older page, or go to the bottom for a new chat, a send, or growth while following.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prependTick !== lastPrepend.current) {
      lastPrepend.current = prependTick;
      if (anchor.current !== null) el.scrollTop = topAfterPrepend(anchor.current, el.scrollHeight);
      anchor.current = null;
      setLoadedNote(prependTick % 2 ? 'Loaded earlier messages' : 'Loaded earlier messages\u200b');
      measure();
      return;
    }
    const loaded = loadTick !== lastLoad.current;
    const sent = sendTick !== lastSend.current;
    lastLoad.current = loadTick; lastSend.current = sendTick;
    if (loaded || sent) stuck.current = true;
    if (stuck.current) { el.scrollTop = el.scrollHeight; setUnseen(false); }
    else if (entries.length) setUnseen(true);
    measure();
  }, [entries, loadTick, prependTick, sendTick, phase.phase, scrollRef, measure]);

  // When the transcript changes size (a banner appears under it, the window changes) the bottom stays in view if the owner was there.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => { if (stuck.current) el.scrollTop = el.scrollHeight; });
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollRef]);

  // Ask for the next older page when the top sentinel comes within 600 px of view. Re-observed after every state change so a page that
  // still leaves the sentinel near the top asks for the one after it.
  useEffect(() => {
    const el = scrollRef.current;
    const s = sentinel.current;
    if (!el || !s || phase.phase !== 'ready' || phase.older !== 'idle') return;
    const io = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting)) onLoadOlder(); }, { root: el, rootMargin: '600px 0px 0px 0px' });
    io.observe(s);
    return () => io.disconnect();
  }, [phase.phase, phase.older, prependTick, loadTick, onLoadOlder, scrollRef]);

  const toBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ top: el.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
    setUnseen(false);
  };

  const showPill = away && (streaming || unseen) && phase.phase === 'ready';
  const started = chatStartedAt ? formatStarted(chatStartedAt) : '';
  return (
    <div className="cc-stage">
      <div className="messages" ref={scrollRef} onScroll={() => measure(true)} tabIndex={0} role="log" aria-label="Chat messages" aria-live="off">
        {phase.phase === 'ready' && (
          <div className={`cc-top${phase.older === 'end' ? ' start' : ''}${phase.older === 'error' ? ' error' : ''}`}>
            {phase.older !== 'end' && <div className="cc-sentinel" ref={sentinel} aria-hidden="true" />}
            {phase.older === 'loading' && <div className="cc-top-row" role="status"><span className="spinner" aria-hidden="true" />Loading earlier messages</div>}
            {phase.older === 'error' && (
              <div className="cc-top-row" role="alert"><span className="cc-warn"><Icon name="alert" size={14} /></span>Couldn't load earlier messages.
                <button type="button" className="ghost small" onClick={onLoadOlder}>Try again</button></div>
            )}
            {phase.older === 'end' && (
              <div className="cc-start"><div className="cc-start-main">This is where the chat begins</div>{started && <div className="cc-start-sub">Started {started}</div>}</div>
            )}
          </div>
        )}
        {phase.phase === 'loading' && showSkeleton && (
          <div className="cc-loading" role="status">
            <span className="sr-only">Loading your chat</span>
            <div className="cc-sk a" style={{ width: '60%', height: 64 }} aria-hidden="true" />
            <div className="cc-sk u" style={{ width: '40%', height: 40 }} aria-hidden="true" />
            <div className="cc-sk a" style={{ width: '70%', height: 88 }} aria-hidden="true" />
          </div>
        )}
        {phase.phase === 'error' && (
          <div className="cc-error" role="alert">
            <span className="cc-warn"><Icon name="alert" size={24} /></span>
            <h2>Couldn't load your chat</h2>
            <p>Check your connection. Your messages are safe.</p>
            <button type="button" className="ghost" onClick={onRetry}>Try again</button>
          </div>
        )}
        {phase.phase === 'empty' && empty}
        {phase.phase !== 'loading' && phase.phase !== 'error' && entries.map(renderEntry)}
      </div>
      <div className="sr-only" role="status" aria-live="polite">{loadedNote}</div>
      {showPill && (
        <button type="button" className="cc-jump" onClick={toBottom}>
          <Icon name="chevron" size={14} />{streaming ? 'JARVIS is replying' : 'New messages'}
        </button>
      )}
    </div>
  );
}
