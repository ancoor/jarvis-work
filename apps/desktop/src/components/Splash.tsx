import { useEffect, useRef, useState } from 'react';
import { HEADLINES, bootCopy, isSlow, slowHint, stageRows, valueText, type BootStage, type FailKindName, type RowState } from '../boot-progress.ts';

/** What the startup screen shows. `boot` is the desktop app's staged start; `connect` is a phone waiting for the PC. */
export type SplashView =
  | { kind: 'boot'; stage: BootStage | 'ready'; pct: number; elapsedMs: number; failed?: { stage: BootStage; failKind: FailKindName; detail: string } }
  | { kind: 'connect'; failed?: string };

const PC_HINT = 'Make sure your PC is on and JARVIS is open.';
const PC_HINT_AFTER_MS = 3_000;

/** The API's unreachable message repeats the headline; say only what to do. */
function pcReason(message: string): string {
  return /^Cannot reach JARVIS/.test(message) ? 'Check that your PC is on and JARVIS is open, and that Tailscale is connected on this phone.' : message;
}

function Glyph({ state }: { state: RowState }) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, className: `splash-glyph ${state}` } as const;
  if (state === 'done') return <svg {...common}><path d="M3.5 8.5l3 3 6-6.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
  if (state === 'failed') return <svg {...common}><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>;
  if (state === 'current') return <svg {...common}><circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity=".28" strokeWidth="2" /><circle className="splash-arc" cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="9 26" /></svg>;
  return <svg {...common}><circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.6" /></svg>;
}

function Failure({ reason, detail, onRetry }: { reason: string; detail?: string; onRetry?: (() => void) | undefined }) {
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => { btn.current?.focus(); }, []);
  return (
    <div className="splash-fail">
      <p className="splash-reason" role="alert">{reason}</p>
      {detail && (
        <details className="splash-details">
          <summary>Details</summary>
          <pre>{detail}</pre>
        </details>
      )}
      {onRetry && <button ref={btn} type="button" className="primary splash-retry" onClick={onRetry}>Retry</button>}
    </div>
  );
}

/** The one startup screen: the desktop app's stages and progress, or a phone connecting to the PC. */
export function Splash({ view, onRetry, leaving }: { view: SplashView; onRetry?: (() => void) | undefined; leaving?: boolean | undefined }) {
  const [late, setLate] = useState(false);
  const connect = view.kind === 'connect';
  useEffect(() => {
    if (!connect) return;
    setLate(false);
    const t = setTimeout(() => setLate(true), PC_HINT_AFTER_MS);
    return () => clearTimeout(t);
  }, [connect]);

  const cls = `splash splash-boot${leaving ? ' leaving' : ''}`;
  if (view.kind === 'connect') {
    return (
      <div className={cls}>
        <div className="brand big">JARVIS</div>
        <div className="splash-card phone">
          <div className="splash-headline" role="status">{view.failed ? "Can't reach your PC" : 'Connecting to your PC'}</div>
          {view.failed ? <Failure reason={pcReason(view.failed)} onRetry={onRetry} /> : late && <p className="splash-hint">{PC_HINT}</p>}
        </div>
      </div>
    );
  }

  const { stage, pct, elapsedMs, failed } = view;
  const headline = failed ? "JARVIS couldn't start" : HEADLINES[stage];
  const hint = !failed && stage !== 'ready' && isSlow(stage, elapsedMs) ? slowHint(stage, elapsedMs) : null;
  const rows = stageRows(stage, failed?.stage ?? null);
  return (
    <div className={cls}>
      <div className="brand big">JARVIS</div>
      <div className="splash-card">
        <div className="splash-head">
          <div className="splash-headline" role="status">{headline}</div>
          {!failed && <div className="splash-pct">{pct}%</div>}
        </div>
        <div className={`splash-bar${failed ? ' failed' : stage === 'ready' ? '' : ' running'}`} role="progressbar" aria-label="Starting JARVIS" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={failed ? headline : valueText(stage, pct)}>
          <div className="splash-fill" style={{ width: `${pct}%` }} />
        </div>
        <ol className="splash-stages">
          {rows.map((r) => (
            <li key={r.id} className={`splash-stage ${r.state}`}>
              <Glyph state={r.state} />
              <span className="splash-label" aria-hidden="true">{r.label}</span>
              <span className="splash-sr">{r.sr}</span>
            </li>
          ))}
        </ol>
        {failed ? <Failure reason={bootCopy(failed.failKind)} detail={failed.detail} onRetry={onRetry} /> : hint && <p className="splash-hint">{hint}</p>}
      </div>
    </div>
  );
}
