/** A "..." button that opens a small menu (rare actions of one row). Placed with the same rules as the other lists, in a portal so no card can clip it. */
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { moveActive, placePopover } from '../repo-select.ts';
import { Icon } from './Icon.tsx';

export interface MenuItem { id: string; label: string; danger?: boolean; /** A thin line above this item. */ divider?: boolean; onSelect: () => void }

export function RowMenu({ items, label }: { items: readonly MenuItem[]; label: string }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<ReturnType<typeof placePopover> | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();

  const place = (): boolean => {
    const r = trigger.current?.getBoundingClientRect();
    if (!r || r.bottom < 0 || r.top > window.innerHeight) return false;
    const p = placePopover(r, { w: window.innerWidth, h: window.innerHeight }, items.length * 44 + 12, { minWidth: 220 });
    // The menu hangs from its own button's right edge (inside the card), not from its left.
    setPos({ ...p, left: Math.max(8, Math.min(r.right - p.width, window.innerWidth - p.width - 8)) });
    return true;
  };
  useLayoutEffect(() => { if (open) place(); }, [open, items.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open && pos) rows.current[active]?.focus(); }, [open, pos !== null, active]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { const t = e.target as Node; if (!pop.current?.contains(t) && !trigger.current?.contains(t)) setOpen(false); };
    const follow = (e?: Event) => { if (e && pop.current?.contains(e.target as Node)) return; if (!place()) setOpen(false); };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('scroll', follow, true); window.removeEventListener('resize', follow); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = (refocus: boolean) => { setOpen(false); if (refocus) trigger.current?.focus(); };
  const choose = (i: number) => { const it = items[i]; close(true); it?.onSelect(); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') { e.preventDefault(); setActive((a) => moveActive(a, e.key as 'ArrowDown', items.length)); }
    else if (e.key === 'Tab') close(false);
  };

  return (
    <>
      <button ref={trigger} type="button" className="ghost cx-more" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? `${id}-menu` : undefined} aria-label={label} title={label}
        onClick={() => { if (open) close(false); else { setActive(0); setOpen(true); } }}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setActive(0); setOpen(true); } }}>
        <Icon name="more" size={18} />
      </button>
      {open && pos && createPortal(
        <div ref={pop} id={`${id}-menu`} role="menu" aria-label={label} className={`rp-pop cx-menu${pos.flip ? ' flip' : ''}`} onKeyDown={onKey}
          style={{ left: pos.left, width: pos.width, ...(pos.top !== undefined ? { top: pos.top } : {}), ...(pos.bottom !== undefined ? { bottom: pos.bottom } : {}), maxHeight: pos.maxHeight }}>
          {items.map((it, i) => (
            <Fragment key={it.id}>
            {it.divider && <div role="separator" className="cx-menu-sep" />}
            <button ref={(el) => { rows.current[i] = el; }} type="button" role="menuitem" tabIndex={i === active ? 0 : -1}
              className={`cx-menu-item${it.danger ? ' danger' : ''}${i === active ? ' active' : ''}`} onMouseMove={() => setActive(i)} onClick={() => choose(i)}>{it.label}</button>
            </Fragment>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
