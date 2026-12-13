/**
 * The shared box for a background task (install, download, check). One bounded object: label and figure, the bar, detail and time left, then the
 * actions. The words and numbers come from ../progress.ts. Classes are prefixed prg- (pb- is already the Build prompt's).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { announcement, ariaNow, figureText, fillPercent, timeLeftText, valueText, type ProgressSnapshot, type ProgressStatus, type ProgressValue } from '../progress.ts';
import { Icon } from './Icon.tsx';

export interface ProgressBoxProps {
  label: string;
  status: ProgressStatus;
  value: ProgressValue;
  /** "92 of 219 MB". */
  detail?: string | undefined;
  etaS?: number | null | undefined;
  onCancel?: (() => void) | undefined;
  onRetry?: (() => void) | undefined;
  retryLabel?: string | undefined;
  error?: string | undefined;
  doneText?: string | undefined;
  /** Shown for a cancelled task, for example "Cancelled. What's downloaded is kept." */
  cancelledText?: string | undefined;
  /** The retry button is the box's one primary action (default). Pass false when something else must be done first. */
  retryPrimary?: boolean | undefined;
  /** Leave the figure slot empty (an unknown wait where a counter would only repeat the line below). */
  hideFigure?: boolean | undefined;
}

export function ProgressBox(p: ProgressBoxProps) {
  const uid = useId();
  const labelId = `${uid}-label`;
  const status = p.status;
  const running = status === 'running';
  const snap: ProgressSnapshot = { status, value: p.value };
  const prev = useRef<ProgressSnapshot | null>(null);
  const [said, setSaid] = useState('');
  useEffect(() => {
    const a = announcement(prev.current, snap, p.label, { doneText: p.doneText, error: p.error });
    prev.current = snap;
    if (a) setSaid(a);
  });

  const unknown = p.value.kind === 'unknown';
  const estimate = p.value.kind === 'estimate';
  const fill = fillPercent(p.value, status);
  const now = ariaNow(p.value, status);
  const timeLeft = timeLeftText(status, p.etaS);
  const message = status === 'error' ? p.error : status === 'cancelled' ? (p.cancelledText ?? "Cancelled. What's already downloaded is kept.") : status === 'done' ? p.doneText : undefined;

  return (
    <div className={`prg prg-${status}`} data-kind={p.value.kind}>
      <div className="prg-top">
        <span className="prg-label" id={labelId}>{p.label}</span>
        {status !== 'error' && !p.hideFigure && <span className="prg-figure">{figureText(p.value, status)}</span>}
      </div>
      <div
        className={`prg-bar${estimate ? ' prg-est' : ''}${unknown && running ? ' prg-unk' : ''}`}
        role="progressbar" aria-labelledby={labelId} aria-valuemin={0} aria-valuemax={100}
        {...(now !== undefined ? { 'aria-valuenow': now } : {})}
        aria-valuetext={valueText({ label: p.label, value: p.value, status, detail: p.detail, etaS: p.etaS })}
      >
        <span className="prg-fill" style={unknown && status !== 'done' ? undefined : { width: `${fill}%` }} />
      </div>
      {(p.detail || timeLeft) && running && (
        <div className="prg-meta"><span className="prg-detail">{p.detail}</span>{timeLeft && <span className="prg-eta">{timeLeft}</span>}</div>
      )}
      {message && (
        <div className={`prg-message ${status}`} {...(status === 'error' ? { role: 'alert' } : {})}>
          <Icon name={status === 'done' ? 'check' : status === 'error' ? 'alert' : 'info'} size={16} />
          <span>{message}</span>
        </div>
      )}
      {((running && p.onCancel) || ((status === 'error' || status === 'cancelled') && p.onRetry)) && (
        <div className="prg-actions">
          {running && p.onCancel && <button type="button" className="ghost prg-cancel" onClick={p.onCancel}>Cancel</button>}
          {(status === 'error' || status === 'cancelled') && p.onRetry && <button type="button" className={`${p.retryPrimary === false ? 'ghost' : 'primary'} prg-retry`} onClick={p.onRetry}>{p.retryLabel ?? 'Try again'}</button>}
        </div>
      )}
      <span className="prg-sr" role="status" aria-live="polite">{said}</span>
    </div>
  );
}
