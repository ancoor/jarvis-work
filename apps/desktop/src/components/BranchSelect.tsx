/**
 * Choose the branch work starts from: a themed list (same look and keyboard as the repository list) with a search box. The list itself is short:
 * the default branch, the chosen one and the owner's own branches; every other branch is found by typing.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { branchRows } from '../branch-list.ts';
import { moveActive, placePopover, scrollTopFor } from '../repo-select.ts';
import { Icon } from './Icon.tsx';

export function BranchSelect({ branches, value, defaultBranch, mine, loadingMine = false, onChange, label = 'Source branch', disabled = false }: {
  branches: readonly string[]; value: string; defaultBranch?: string | undefined; mine?: readonly string[] | undefined; loadingMine?: boolean;
  onChange: (b: string) => void; label?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const { rows, hidden, cut } = branchRows(branches, { value, defaultBranch, mine, query });
  const names = rows.map((r) => r.name);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<ReturnType<typeof placePopover> | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const id = useId();
  const optId = (i: number): string => `${id}-b${i}`;

  const openList = () => { setQuery(''); setActive(Math.max(0, branchRows(branches, { value, defaultBranch, mine, query: '' }).rows.findIndex((r) => r.name === value))); setOpen(true); };
  /** Place the list by its field. When the page moves or resizes the list follows its field, and closes only when the field is out of view. */
  const place = (): boolean => {
    const r = trigger.current?.getBoundingClientRect();
    if (!r || r.bottom < 0 || r.top > window.innerHeight) return false;
    setPos(placePopover(r, { w: window.innerWidth, h: window.innerHeight }, rows.length * 40 + 12 + 52 + 34, { minWidth: 280 }));
    return true;
  };
  useLayoutEffect(() => { if (open) place(); }, [open, rows.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // The search box takes the cursor when the list opens; typing narrows the list and the first match becomes active.
  useEffect(() => { if (open && pos) search.current?.focus(); }, [open, pos !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { const t = e.target as Node; if (!pop.current?.contains(t) && !trigger.current?.contains(t)) setOpen(false); };
    const follow = (e?: Event) => { if (e && pop.current?.contains(e.target as Node)) return; if (!place()) setOpen(false); };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('scroll', follow, true); window.removeEventListener('resize', follow); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keep the active row in view by scrolling the list's own box. (scrollIntoView would scroll the page too, which closes the list.)
  useEffect(() => {
    const row = open && active >= 0 ? document.getElementById(optId(active)) : null;
    const box = row?.closest('.rp-pop-scroll') as HTMLElement | null;
    if (row && box) box.scrollTop = scrollTopFor(box, row);
  }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (i: number) => { const b = names[i]; setOpen(false); if (b !== undefined) onChange(b); trigger.current?.focus(); };
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openList(); } return; }
    if (e.key === ' ' && e.target === search.current) return; // a space in the search box is text, not a choice
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') { e.preventDefault(); setActive((a) => moveActive(a, e.key as 'ArrowDown', names.length)); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (names.length) choose(active); } // portal events bubble to the panel: Enter must only choose here
    else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <>
      <button ref={trigger} type="button" disabled={disabled} className={`rp-trigger rp-branch${open ? ' open' : ''}`} aria-haspopup="listbox" aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined} aria-label={`${label}: ${value || 'none chosen'}`}
        onClick={() => (open ? setOpen(false) : openList())} onKeyDown={onKey}>
        <span className="rp-t-ico" aria-hidden="true"><Icon name="develop" size={16} /></span>
        <span className="rp-t-text"><span className="rp-t-main rp-mono">{value || 'Choose a branch'}</span>{value && value === defaultBranch && <span className="rp-chip">default</span>}</span>
        <span className="rp-chev" aria-hidden="true"><Icon name="chevron" size={16} /></span>
      </button>
      {open && pos && createPortal(
        <div ref={pop} className={`rp-pop${pos.flip ? ' flip' : ''}`}
          style={{ left: pos.left, width: pos.width, ...(pos.top !== undefined ? { top: pos.top } : {}), ...(pos.bottom !== undefined ? { bottom: pos.bottom } : {}), maxHeight: pos.maxHeight }}
          onMouseDown={(e) => { if (e.target !== search.current) e.preventDefault(); }} onKeyDown={onKey}>
          <div className="rp-bsearch">
            <Icon name="research" size={15} />
            <input ref={search} type="text" role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={active >= 0 && names.length ? optId(active) : undefined}
              aria-label="Search branches" placeholder="Search branches" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
          <div className="rp-pop-scroll" id={`${id}-list`} role="listbox" aria-label={label}>
            {rows.map((r, i) => (
              <div key={r.name} id={optId(i)} role="option" aria-selected={r.name === value} className={`rp-opt rp-opt-branch${i === active ? ' active' : ''}${r.name === value ? ' sel' : ''}`} onMouseMove={() => setActive(i)} onClick={() => choose(i)}>
                <span className="rp-opt-text"><span className="rp-opt-name rp-mono">{r.name}</span></span>
                {r.tags.includes('default') && <span className="rp-chip">default</span>}
                {r.tags.includes('yours') && <span className="rp-chip rp-chip-quiet">yours</span>}
                {r.name === value && <span className="rp-opt-check" aria-hidden="true"><Icon name="check" size={16} /></span>}
              </div>
            ))}
            {rows.length === 0 && query.trim() && <div className="rp-bempty" role="status">No branch matches "{query.trim()}".</div>}
          </div>
          <div className="rp-pop-foot rp-bfoot" aria-live="polite">
            {query.trim()
              ? (cut > 0 ? `Showing the first ${rows.length}. Keep typing to narrow it down.` : `${rows.length} ${rows.length === 1 ? 'match' : 'matches'}`)
              : loadingMine ? 'Finding your branches…' : hidden > 0 ? `${hidden} other ${hidden === 1 ? 'branch' : 'branches'}. Type to search.` : ''}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
