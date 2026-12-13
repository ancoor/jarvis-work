import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../components/Icon.tsx';
import { Chevron, SUMMARY_CAPTION, SummaryBox } from './Summary.tsx';

export const SEAM_SUB = 'This chat got long, so JARVIS carried it over with a summary.';
export const SEAM_SUB_MANUAL = 'You compacted this chat.';
export const COMPACT_SUB = 'Older messages stay above. JARVIS will carry the chat over with a summary.';
export const COMPACT_SLOW = 'Still working. You can keep this window open.';

/** Seconds a compaction has been running, as the line shows it. */
export const elapsedLabel = (ms: number): string => `${Math.max(0, Math.floor(ms / 1000))}s`;

/** Where a chat continued in a new part. The pill opens the summary the new part started from. */
export function HandoffSeam({ summary, manual = false }: { summary: string; manual?: boolean }) {
  const [open, setOpen] = useState(false);
  const sid = useId();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) root.current?.scrollIntoView({ block: 'nearest' }); }, [open]);
  return (
    <div ref={root} className="cc-seam" data-open={open}>
      <div className="cc-seam-line">
        <button type="button" className="cc-pill interactive" aria-expanded={open} aria-controls={sid}
          aria-label={`Chat compacted. ${open ? 'Hide' : 'Show'} summary`} onClick={() => setOpen((o) => !o)}>
          <span className="cc-pill-icon info" aria-hidden="true"><Icon name="repeat" size={14} /></span>
          <span className="cc-pill-label"><strong>Chat compacted</strong></span>
          <Chevron open={open} />
        </button>
      </div>
      <div className="cc-seam-sub">{manual ? SEAM_SUB_MANUAL : SEAM_SUB}</div>
      {open && <SummaryBox id={sid} caption={SUMMARY_CAPTION} text={summary} className="cc-seam-card" />}
    </div>
  );
}

/** The live line while a chat is being compacted: spinner, a seconds counter so it is clearly alive, and a calm sub line. */
export function CompactLine() {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const id = setInterval(() => setMs(Date.now() - t0), 500);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="cc-seam cc-compact" role="status">
      <div className="cc-seam-line">
        <div className="cc-pill">
          <span className="cc-pill-icon" aria-hidden="true"><span className="spinner" /></span>
          <span className="cc-pill-label">Compacting this chat…</span>
          <span className="cc-elapsed" aria-hidden="true">{elapsedLabel(ms)}</span>
        </div>
      </div>
      <div className="cc-seam-sub">{ms >= 10_000 ? COMPACT_SLOW : COMPACT_SUB}</div>
    </div>
  );
}
