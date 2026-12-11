/** The info icon in the chat header and what it opens: when the chat started, whether this part is fresh or handed off, the counts. */
import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../components/Icon.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { PHONE, useMedia } from '../use-media.ts';
import type { InfoView } from './info.ts';
import { Popover } from './Popover.tsx';
import { Chevron, PopHead, SUMMARY_CAPTION, SummaryBox } from './Summary.tsx';

function InfoBody({ view, onClose }: { view: InfoView; onClose?: (() => void) | undefined }) {
  const [show, setShow] = useState(false);
  const sid = useId();
  const root = useRef<HTMLDivElement>(null);
  // On the phone the body sits in a sheet: focus goes in so Escape and Tab work from the first key press.
  useEffect(() => { if (onClose) root.current?.focus(); }, [onClose]);
  return (
    <div className="cc-info-body" ref={root} tabIndex={-1}>
      <PopHead title="About this chat" onClose={onClose} />
      <div className="cc-sheet-body">
        <dl className="cc-info-rows">
          <dt>Started</dt><dd title={view.started.iso}>{view.started.text}</dd>
          {view.continued && <><dt>Continued</dt><dd title={view.continued.iso}>{view.continued.text}</dd></>}
          <dt>Status</dt>
          <dd>{view.status === 'continued'
            ? <span className="cc-chip handoff"><Icon name="repeat" size={12} />Continued from earlier</span>
            : <span className="cc-chip fresh"><Icon name="sparkle" size={12} />Fresh start</span>}</dd>
          <dt>Length</dt><dd>{view.messages}</dd>
        </dl>
        {view.privateChat && <p className="cc-private"><Icon name="lock" size={14} />Private. Stays on this computer.</p>}
        {view.carried && (
          <div className="cc-info-handoff">
            <p>{view.carried.sentence}</p>
            <button type="button" className="link cc-link" aria-expanded={show} aria-controls={sid} onClick={() => setShow((s) => !s)}>
              <Chevron open={show} />{show ? 'Hide summary' : 'Show summary'}
            </button>
            {show && <SummaryBox id={sid} caption={SUMMARY_CAPTION} text={view.carried.summary} />}
          </div>
        )}
      </div>
    </div>
  );
}

export function ChatInfo({ view }: { view: InfoView }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const phone = useMedia(PHONE);
  return (
    <>
      <button ref={button} type="button" className={`ghost cc-icon-btn${open ? ' open' : ''}`} aria-label="About this chat" aria-haspopup="dialog" aria-expanded={open}
        {...(open ? {} : { title: 'About this chat' })} onClick={() => setOpen((o) => !o)}>
        <Icon name="info" size={18} />
      </button>
      {open && (phone
        ? <Sheet label="About this chat" onClose={() => setOpen(false)} className="cc-sheet" returnTo={button}><InfoBody view={view} onClose={() => setOpen(false)} /></Sheet>
        : <Popover anchor={button} label="About this chat" className="cc-info" width={320} onClose={() => setOpen(false)}><InfoBody view={view} /></Popover>)}
    </>
  );
}
