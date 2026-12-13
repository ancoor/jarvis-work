/**
 * What follows finishing a task: one line that says what happened, Undo (Z), and "How?" for the owner who wants to say how it was done.
 * One tap already finished the task; nothing here is required. It waits while the pointer or focus is on it.
 */
import { useEffect, useRef, useState } from 'react';
import { HOW, howChoices, splitNoteOrLink, toastText, type CompletedHow } from '../task-completion.ts';
import type { Completion } from '../use-completion.ts';
import { Icon } from './Icon.tsx';

const linkWords = (url: string): string => (/\/pull\/\d+/.test(url) ? 'View PR' : 'Open link');

export function CompletionToast({ c }: { c: Completion }) {
  const t = c.toast;
  const [note, setNote] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { setNote(''); }, [t?.id]);
  useEffect(() => { if (c.howOpen) input.current?.focus(); }, [c.howOpen]);
  if (!t) return null;
  const choices = howChoices(!!t.built || t.how === 'built_by_jarvis');
  const pick = (how: CompletedHow) => { void c.record(how, splitNoteOrLink(note)); c.setHowOpen(false); };
  return (
    <div className="tk-toast" role="status" aria-live="polite" onMouseEnter={() => c.hold(true)} onMouseLeave={() => c.hold(false)} onFocus={() => c.hold(true)} onBlur={() => c.hold(false)}>
      {c.howOpen && (
        <div className="tk-how" role="menu" aria-label="How was it done?" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); c.setHowOpen(false); } }}>
          {choices.map((h) => (
            <button key={h} type="button" role="menuitemradio" aria-checked={t.how === h} className={t.how === h ? 'tk-how-item on' : 'tk-how-item'} onClick={() => pick(h)}>
              <Icon name={HOW[h].icon} size={16} /> <span>{HOW[h].label}</span>
              {t.how === h && <span className="tk-how-check" aria-hidden="true"><Icon name="check" size={14} /></span>}
            </button>
          ))}
          <input ref={input} className="tk-how-note" value={note} placeholder="Note or link (optional)" maxLength={300} aria-label="Note or link (optional)"
            onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); pick(t.how); } }} />
        </div>
      )}
      <span className="tk-toast-mark" aria-hidden="true"><Icon name={t.how === 'no_longer_needed' ? 'slash' : 'check'} size={16} /></span>
      <span className="tk-toast-text">{toastText(t)}</span>
      {t.link && <a className="tk-toast-link" href={t.link} target="_blank" rel="noreferrer noopener">{linkWords(t.link)} <Icon name="external" size={13} /></a>}
      <button type="button" className="tk-toast-btn" onClick={() => void c.undo()}><Icon name="undo" size={15} /> Undo <kbd aria-hidden="true">Z</kbd></button>
      <button type="button" className="tk-toast-btn quiet" aria-haspopup="menu" aria-expanded={c.howOpen} onClick={() => c.setHowOpen(!c.howOpen)}>How?</button>
    </div>
  );
}
