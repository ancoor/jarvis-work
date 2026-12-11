/**
 * The chat memory meter in the composer footer, and the panel it opens (desktop: a popover above it; phone: a sheet).
 * The panel explains the number in one sentence and holds "Compact now", behind an inline two-step confirm.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Icon } from '../components/Icon.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { PHONE, useMedia } from '../use-media.ts';
import { COMPACT_CONFIRM, COMPACT_HELP, MEM_ERROR_PANEL, compactGate, memView, type MemView } from './memory.ts';
import { Popover } from './Popover.tsx';
import { PopHead } from './Summary.tsx';
import type { MemState } from './use-memory.ts';

/** The bar: a meter for screen readers in the panel, decoration in the button (the button's own label says the same words). */
function Bar({ view, hidden }: { view: MemView; hidden: boolean }) {
  return (
    <span className="cc-mem-bar" role="meter" aria-label="Chat memory" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent} aria-valuetext={view.words}
      {...(hidden ? { 'aria-hidden': true } : {})} style={{ '--p': `${view.fill}%`, '--r': `${view.reserveFrom}%`, '--t': `${view.tick}%` } as CSSProperties}>
      <span className="cc-mem-reserve" aria-hidden="true" />
      <span className="cc-mem-fill" />
      <span className="cc-mem-tick" aria-hidden="true" />
    </span>
  );
}

function Panel({ state, answering, compacting, onCompact, onRetry, onClose, sheet, afterConfirm }: {
  state: MemState; answering: boolean; compacting: boolean; onCompact: () => void; onRetry: () => void; onClose: () => void; sheet: boolean; afterConfirm: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  const ready = state.status === 'ready' ? state.ctx : null;
  const view = ready ? memView(ready) : null;
  const gate = ready ? compactGate(ready, { answering, compacting }) : null;
  // On the phone the body sits in a sheet: focus goes in so Escape and Tab work from the first key press.
  useEffect(() => { if (sheet) root.current?.focus(); }, [sheet]);
  // The question opens on its safe answer.
  useEffect(() => { if (confirm) safe.current?.focus(); }, [confirm]);
  // An answer that starts while the question is open takes the question away.
  const blocked = gate ? !gate.ok : true;
  useEffect(() => { if (blocked) setConfirm(false); }, [blocked]);

  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && confirm) { e.preventDefault(); e.stopPropagation(); setConfirm(false); queueMicrotask(() => start.current?.focus()); }
  };
  const cancel = () => { setConfirm(false); queueMicrotask(() => start.current?.focus()); };

  return (
    <div className="cc-mem-body" ref={root} tabIndex={-1} data-level={view?.level ?? 'unknown'} onKeyDown={key}>
      <PopHead title="Chat memory" onClose={sheet ? onClose : undefined} />
      <div className="cc-sheet-body">
        {view && ready && gate ? (
          <>
            <div className="cc-mem-line" aria-hidden="true">{view.words}</div>
            <Bar view={view} hidden={false} />
            <p className="cc-mem-explain">{view.explain}</p>
            <div className="cc-mem-rule" />
            <p className="cc-mem-state">{confirm ? COMPACT_CONFIRM : view.sentence}</p>
            {confirm ? (
              <div className="cc-mem-actions">
                <button type="button" className="primary" onClick={() => { afterConfirm(); onCompact(); onClose(); }}>Compact this chat</button>
                <button type="button" ref={safe} className="ghost" onClick={cancel}>Cancel</button>
              </div>
            ) : (
              <>
                <div className="cc-mem-actions">
                  <button type="button" ref={start} className="ghost cc-mem-compact" aria-disabled={!gate.ok} onClick={() => { if (gate.ok) setConfirm(true); }}>Compact now</button>
                </div>
                <p className="cc-mem-help">{gate.reason ?? COMPACT_HELP}</p>
              </>
            )}
          </>
        ) : (
          <>
            <p className="cc-mem-state">{MEM_ERROR_PANEL}</p>
            <button type="button" className="link cc-mem-retry" onClick={onRetry}>Try again</button>
          </>
        )}
      </div>
    </div>
  );
}

export function ContextMeter({ state, answering, compacting, onCompact, onRetry, composerRef }: {
  state: MemState; answering: boolean; compacting: boolean; onCompact: () => void; onRetry: () => void;
  /** Where focus goes once the owner has confirmed (the message box), instead of back to the meter. */
  composerRef: RefObject<HTMLElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // Where a closing sheet hands focus: the meter, or (after Compact this chat) the message box.
  const toComposer = useRef(false);
  const back = useMemo(() => ({ get current() { return toComposer.current ? composerRef.current : button.current; } }) as RefObject<HTMLElement | null>, [composerRef]);
  const afterConfirm = () => { toComposer.current = true; };
  const phone = useMedia(PHONE);
  const close = () => setOpen(false);
  // The panel belongs to a chat: it goes when the chat does.
  useEffect(() => { if (state.status === 'none') setOpen(false); }, [state.status]);

  if (state.status === 'none') return null;
  if (state.status === 'pending') return <span className="cc-mem-slot" aria-hidden="true" />;
  if (state.status === 'skeleton') {
    return (
      <span className="cc-mem cc-mem-skel" data-level="loading" role="status" aria-busy="true" aria-label="Chat memory, checking">
        <span className="cc-mem-bar cc-sk" aria-hidden="true" /><span className="cc-mem-pill cc-sk" aria-hidden="true" /><span className="sr-only">Checking memory</span>
      </span>
    );
  }
  const ready = state.status === 'ready';
  const view = ready ? memView(state.ctx) : null;
  const level = view?.level ?? 'unknown';
  const panel = open && (phone
    ? <Sheet label="Chat memory" onClose={close} className="cc-sheet cc-mem-sheet" returnTo={back}>
        <Panel state={state} answering={answering} compacting={compacting} onCompact={onCompact} onRetry={onRetry} onClose={close} sheet afterConfirm={afterConfirm} />
      </Sheet>
    : <Popover anchor={button} label="Chat memory" className="cc-mem-pop" width={320} above onClose={close}>
        <Panel state={state} answering={answering} compacting={compacting} onCompact={onCompact} onRetry={onRetry} onClose={close} sheet={false} afterConfirm={afterConfirm} />
      </Popover>);
  return (
    <>
      <button ref={button} type="button" className="cc-mem" data-level={level} data-busy={compacting || undefined} aria-haspopup="dialog" aria-expanded={open}
        aria-label={view ? view.ariaLabel : 'Chat memory unknown. Open details'} onClick={() => { toComposer.current = false; setOpen((o) => !o); }}>
        {view ? (
          <>
            <Bar view={view} hidden />
            <span className="cc-mem-text">
              {view.level === 'full' && <Icon name="alert" size={12} />}
              {view.level === 'info' && <Icon name="clock" size={12} />}
              {phone ? view.short : view.words}
            </span>
          </>
        ) : (
          <span className="cc-mem-text"><Icon name="info" size={12} />Memory unknown</span>
        )}
      </button>
      {panel}
    </>
  );
}
