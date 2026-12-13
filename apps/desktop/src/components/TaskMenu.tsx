/** A small "…" menu for the less common things on a row (Delete, Mark done anyway), so a row keeps one primary action. */
import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './Icon.tsx';

export interface MenuItem { label: string; icon?: IconName; danger?: boolean; onClick: () => void }

export function TaskMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); root.current?.querySelector('button')?.focus(); } };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (items.length === 0) return null;
  return (
    <span className="tk-menu" ref={root}>
      <button type="button" className="tk-menu-btn" aria-label={label} aria-haspopup="menu" aria-expanded={open} title="More" onClick={() => setOpen(!open)}><Icon name="more" size={18} /></button>
      {open && (
        <span className="tk-menu-list" role="menu">
          {items.map((it) => (
            <button key={it.label} type="button" role="menuitem" className={it.danger ? 'tk-menu-item danger' : 'tk-menu-item'} onClick={() => { setOpen(false); it.onClick(); }}>
              {it.icon && <Icon name={it.icon} size={15} />} {it.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
