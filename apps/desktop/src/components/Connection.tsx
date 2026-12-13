/** The shared pieces of a connection card: the card with its header, the one status chip, an on/off switch, and an account row. */
import type { ReactNode } from 'react';
import type { Tone } from '../connection-state.ts';
import { Icon } from './Icon.tsx';

type IconName = Parameters<typeof Icon>[0]['name'];

/** One status, in words with an icon, so colour is never the only signal. */
export function StatusChip({ tone, icon, children, live = false }: { tone: Tone; icon: IconName; children: ReactNode; live?: boolean }) {
  return <span className={`cx-chip ${tone}`} {...(live ? { role: 'status' } : {})}><Icon name={icon} size={14} />{children}</span>;
}

/** An on/off switch. When it cannot be used it stays in place, dimmed, and says why. */
export function Switch({ checked, onChange, label, disabled = false, hint }: { checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean; hint?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} {...(disabled ? { 'aria-disabled': true, title: hint ?? label } : { title: label })}
      className={`cx-switch${checked ? ' on' : ''}${disabled ? ' off-limits' : ''}`} onClick={() => { if (!disabled) onChange(!checked); }}>
      <span className="cx-knob" aria-hidden="true" />
    </button>
  );
}

export function ConnectionCard({ mark, title, value, chip, menu, children, label }: { mark: ReactNode; title: string; value: string; chip: ReactNode; menu?: ReactNode; children: ReactNode; label: string }) {
  return (
    <section className="cx-card" aria-label={label}>
      <header className="cx-head">
        <span className="cx-mark" aria-hidden="true">{mark}</span>
        <span className="cx-head-text">
          <span className="cx-title">{title}</span>
          <span className="cx-value">{value}</span>
        </span>
        <span className="cx-head-end">{chip}{menu}</span>
      </header>
      {children}
    </section>
  );
}

export function AccountRow({ initials, ring, primary, state, meta, action, controls, panel, dim = false }: {
  initials: string; ring: 'work' | 'personal' | 'other'; primary: string; state: ReactNode; meta: string;
  /** The one filled button, only when it unblocks the owner. */
  action?: ReactNode;
  /** The switch and the menu. */
  controls: ReactNode; panel?: ReactNode; dim?: boolean;
}) {
  return (
    <li className={`cx-acct${dim ? ' dim' : ''}`}>
      <span className={`cx-avatar ${ring}`} aria-hidden="true">{initials}</span>
      <span className="cx-acct-text">
        <span className="cx-acct-line"><span className="cx-acct-name">{primary}</span>{state}</span>
        <span className="cx-acct-meta">{meta}</span>
      </span>
      <span className="cx-acct-actions">{action}<span className="cx-controls">{controls}</span></span>
      {panel && <div className="cx-acct-panel">{panel}</div>}
    </li>
  );
}
