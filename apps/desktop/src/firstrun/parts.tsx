/** The pieces every first-run screen is made of: stage, journey line, card, identity tile, failure block, notice, facts, timeline. Class prefix fr-. */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ACTION_LABEL, NO_DETAIL, type FailAction, type FailCopy } from './copy.ts';
import { journey, stepNote, type FlowStep } from './flow.ts';

const ICONS = {
  check: ['M4 10.5l4 4 8-9'],
  x: ['M5.5 5.5l9 9M14.5 5.5l-9 9'],
  stack: ['M10 3l7 3.5-7 3.5-7-3.5z', 'M3 10l7 3.5 7-3.5', 'M3 13.5L10 17l7-3.5'],
  db: ['M4 5.5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5-2.7-2.5-6-2.5-6 1.1-6 2.5z', 'M4 5.5v9c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-9', 'M4 10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5'],
  monitor: ['M5 4h10a2 2 0 012 2v5.5a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z', 'M7 16.5h6M10 13.5v3'],
  shield: ['M10 2.5l6 2.2v4.6c0 3.8-2.5 6.6-6 8.2-3.5-1.6-6-4.4-6-8.2V4.7z', 'M7.4 9.8l1.9 1.9 3.3-3.6'],
  power: ['M10 2.8v6.4', 'M5.6 5.4a6.2 6.2 0 108.8 0'],
  lock: ['M4.5 9h11a1 1 0 011 1v6a1 1 0 01-1 1h-11a1 1 0 01-1-1v-6a1 1 0 011-1z', 'M7 9V6.5a3 3 0 016 0V9'],
  user: ['M10 10a3 3 0 100-6 3 3 0 000 6z', 'M4 16.5c.8-3 3.2-4.5 6-4.5s5.2 1.5 6 4.5'],
  clock: ['M10 17a7 7 0 100-14 7 7 0 000 14z', 'M10 6v4.2l2.8 1.6'],
  warn: ['M10 3l7.5 13h-15z', 'M10 8.5v3.6M10 14.4v.1'],
  chevron: ['M6 8l4 4 4-4'],
  ring: ['M10 16.2a6.2 6.2 0 100-12.4 6.2 6.2 0 000 12.4z'],
  folder: ['M2.8 6.2c0-.9.7-1.5 1.5-1.5h3.2l1.7 2h6.5c.8 0 1.5.7 1.5 1.5v6.1c0 .8-.7 1.5-1.5 1.5H4.3c-.8 0-1.5-.7-1.5-1.5z'],
  plus: ['M10 4v12M4 10h12'],
  copy: ['M8.5 6.5h6a1 1 0 011 1v7a1 1 0 01-1 1h-6a1 1 0 01-1-1v-7a1 1 0 011-1z', 'M4.5 12.5V5.5a1 1 0 011-1h7'],
} as const;
export type IconName = keyof typeof ICONS;

export function Ic({ n, size = 18, className }: { n: IconName; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...(className ? { className } : {})}>
      {ICONS[n].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

/** The stage: aura, dot grid, the journey line, then the screen. One `role=status` region announces stage changes. */
export function Shell({ step, failed, announce, leaving, children }: { step: FlowStep; failed: boolean; announce: string; leaving?: boolean; children: ReactNode }) {
  return (
    <div className={`fr${leaving ? ' leaving' : ''}`} data-step={step}>
      {step !== 'welcome' && <Journey step={step} failed={failed} />}
      <div className="fr-sr" role="status" aria-live="polite">{announce}</div>
      {children}
    </div>
  );
}

export function Journey({ step, failed }: { step: FlowStep; failed: boolean }) {
  const items = journey(step, failed);
  return (
    <nav className="fr-journey" aria-label="Setup progress">
      <ol className="fr-segs">
        {items.map((it) => (
          <li key={it.label} className={`fr-seg${it.state === 'done' ? ' done' : ''}${it.current && it.state !== 'done' ? ' cur' : ''}${it.state === 'failed' ? ' bad' : ''}`} {...(it.current ? { 'aria-current': 'step' as const } : {})}>
            <i />
            <span>{it.label}</span>
          </li>
        ))}
      </ol>
      <div className="fr-segnote">{stepNote(step)}</div>
    </nav>
  );
}

/** One card, one question, one primary. Focus goes to the primary when the screen changes; Enter anywhere in the card presses it. */
export function Card({ screenKey, quiet, foot, cls, children }: { screenKey: string; quiet?: boolean; foot?: ReactNode; cls?: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[data-primary]:not(:disabled)')?.focus({ preventScroll: true });
  }, [screenKey]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.defaultPrevented) return;
    const t = e.target as HTMLElement;
    if (t.closest('button, a, summary, input, textarea')) return;
    const primary = ref.current?.querySelector<HTMLElement>('[data-primary]:not(:disabled)');
    if (primary) { e.preventDefault(); primary.click(); }
  };
  return (
    <main className="fr-main top">
      <section ref={ref} className={`fr-card${quiet ? ' quiet' : ''}${cls ? ` ${cls}` : ''}`} onKeyDown={onKey} aria-labelledby="fr-title">
        {children}
      </section>
      {foot && <p className="fr-foot">{foot}</p>}
    </main>
  );
}

export function Tile({ icon, tone }: { icon: IconName; tone?: 'ok' | 'danger' }) {
  return <div className={`fr-tile${tone ? ` ${tone}` : ''}`}><Ic n={icon} size={26} /></div>;
}

export function Head({ icon, tone, title, lead }: { icon: IconName; tone?: 'ok' | 'danger'; title: string; lead?: string | undefined }) {
  return (
    <div className="fr-head">
      <Tile icon={icon} {...(tone ? { tone } : {})} />
      <h1 className="fr-title" id="fr-title">{title}</h1>
      {lead && <p className="fr-lead">{lead}</p>}
    </div>
  );
}

export function Actions({ primary, quiet }: { primary?: { label: string; onClick: () => void; disabled?: boolean; id?: string } | undefined; quiet?: { label: string; onClick: () => void; id?: string } | undefined }) {
  if (!primary && !quiet) return null;
  return (
    <div className="fr-actions">
      {primary && <button type="button" className="fr-btn fr-primary" data-primary="" disabled={primary.disabled ?? false} onClick={primary.onClick} {...(primary.id ? { 'data-id': primary.id } : {})}>{primary.label}</button>}
      {quiet && <button type="button" className="fr-btn fr-quiet" onClick={quiet.onClick} {...(quiet.id ? { 'data-id': quiet.id } : {})}>{quiet.label}</button>}
    </div>
  );
}

export function Timeline({ states, steps }: { states: ('done' | 'cur' | 'later')[]; steps: readonly string[] }) {
  return (
    <div className="fr-mini" role="group" aria-label="Docker setup steps">
      {steps.map((s, i) => (
        <span key={s} style={{ display: 'contents' }}>
          {i > 0 && <span className="l" aria-hidden="true" />}
          <span className={`p ${states[i] ?? 'later'}`}>{s}{states[i] === 'done' && <span className="fr-sr"> done</span>}{states[i] === 'cur' && <span className="fr-sr"> in progress</span>}</span>
        </span>
      ))}
    </div>
  );
}

export function Notice({ head, body }: { head: string; body: string }) {
  return (
    <div className="fr-note" role="status">
      <span className="g"><Ic n="shield" size={20} /></span>
      <span><b>{head}</b>{body}</span>
    </div>
  );
}

export function Fact({ icon, info, head, body, mono }: { icon: IconName; info?: boolean; head: string; body: string; /** The body is a path or other literal: shown in the mono face, wrapping anywhere, never truncated. */ mono?: boolean }) {
  return (
    <li className="fr-fact">
      <span className={`g${info ? ' info' : ''}`}><Ic n={icon} /></span>
      <span><b>{head}</b>{mono ? <code className="fr-path">{body}</code> : body}</span>
    </li>
  );
}

/** A row of the stage list (system check and database setup). */
export function StageRow({ state, label, value, sr }: { state: 'done' | 'cur' | 'later' | 'failed'; label: string; value?: string | undefined; sr: string }) {
  return (
    <li className={`fr-st ${state === 'failed' ? 'bad' : state}`}>
      {state === 'done' ? <Ic n="check" /> : state === 'failed' ? <Ic n="warn" /> : <Ic n="ring" />}
      <span aria-hidden="true">{label}</span>
      <span className="v" aria-hidden="true">{value ?? ''}</span>
      <span className="fr-sr">{sr}</span>
    </li>
  );
}

/**
 * The one failure component. Tile, title, the cause and what to do (announced once), one primary, at most one quiet,
 * then Details (the raw message and any plain steps) and Copy details. Focus moves to the primary when it appears.
 */
export function FailureBlock({ copy, detail, report, onAction, onCopy, extra, canSelfInstall = true }: {
  copy: FailCopy;
  detail: string | null | undefined;
  report: string;
  onAction: (a: FailAction) => void;
  onCopy: (text: string) => Promise<void>;
  extra?: ReactNode;
  canSelfInstall?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const quiet = copy.quiet && (copy.quiet !== 'selfInstall' || canSelfInstall) ? copy.quiet : undefined;
  return (
    <>
      <div className="fr-head">
        <Tile icon="warn" tone="danger" />
        <h1 className="fr-title" id="fr-title">{copy.title}</h1>
      </div>
      <div className="fr-why" role="alert">
        <p className="what">{copy.cause}</p>
        <p className="do">{copy.todo}</p>
      </div>
      {extra}
      <Actions
        primary={{ label: ACTION_LABEL[copy.primary], onClick: () => onAction(copy.primary), id: copy.primary }}
        quiet={quiet ? { label: ACTION_LABEL[quiet], onClick: () => onAction(quiet), id: quiet } : undefined}
      />
      <div className="fr-details">
        <button type="button" className="fr-link" aria-expanded={open} aria-controls="fr-detail-body" onClick={() => setOpen((o) => !o)}>Details <Ic n="chevron" size={14} className="fr-chev" /></button>
        <button type="button" className="fr-link" onClick={() => { void onCopy(report).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 2000); }}><Ic n="copy" size={14} /> {copied ? 'Copied' : 'Copy details'}</button>
      </div>
      {open && (
        <div className="fr-detail-body" id="fr-detail-body">
          {copy.steps && <ol>{copy.steps.map((s) => <li key={s}>{s}</li>)}</ol>}
          <pre>{detail?.trim() || NO_DETAIL}</pre>
        </div>
      )}
    </>
  );
}
