/**
 * The repository dropdown. A themed list (a native select's popup is drawn by the operating system and cannot match the design), opened
 * through a portal and placed by the field so no card or scroll area can clip it, flipping upward near the bottom of the window.
 * There is ONE way to add a repository: the last row of the list. With no repository and one required, the field itself is that action.
 * Adding opens a panel right under the field, so nothing typed in the form is lost; the new repository is then selected.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Api, DevRepoEntry } from '../api.ts';
import { ADD_ID, buildRows, moveActive, placePopover, triggerState, scrollTopFor } from '../repo-select.ts';
import { useRepoAdd } from '../use-repo-add.ts';
import { Icon } from './Icon.tsx';
import { RepoAddPanel } from './RepoAddPanel.tsx';

const ROW_H = 48;

export function RepoSelect({ api, repos, value, onChange, onAdded, noneLabel, label = 'Repository', workspaceId }: {
  api: Api; repos: DevRepoEntry[]; value: string; onChange: (id: string) => void; onAdded: (repo: DevRepoEntry) => void;
  /** A repository added from here belongs to this workspace. */
  workspaceId?: string | undefined;
  /** Offer "no repository" (a task that is not code work) with this wording; leave out when a repository is required. */
  noneLabel?: string; label?: string;
}) {
  const allowNone = noneLabel !== undefined;
  const rows = useMemo(() => buildRows(repos, allowNone, noneLabel), [repos, allowNone, noneLabel]);
  const state = triggerState(repos, value, allowNone, noneLabel);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<ReturnType<typeof placePopover> | null>(null);
  const [said, setSaid] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pathInput = useRef<HTMLInputElement>(null);
  const id = useId();
  const optId = (i: number): string => `${id}-o${i}`;

  const add = useRepoAdd(api, (repo) => { onAdded(repo); onChange(repo.id); setSaid(`Added ${repo.name} and selected it.`); setAdding(false); }, workspaceId);
  const closeAdd = () => { add.reset(); setAdding(false); };

  // ---- the list: open, place, close ----
  const openList = () => {
    const sel = rows.findIndex((r) => (r.kind === 'repo' || r.kind === 'none') && r.id === value);
    setActive(sel >= 0 ? sel : 0);
    setOpen(true);
  };
  const closeList = (focus = true) => { setOpen(false); if (focus) trigger.current?.focus(); };

  /** Place the list by its field. When the page moves or resizes the list follows its field, and closes only when the field is out of view. */
  const place = (): boolean => {
    const r = trigger.current?.getBoundingClientRect();
    if (!r || r.bottom < 0 || r.top > window.innerHeight) return false;
    const listH = rows.filter((x) => x.kind !== 'add').length * ROW_H + ROW_H + 14;
    setPos(placePopover(r, { w: window.innerWidth, h: window.innerHeight }, listH));
    return true;
  };
  useLayoutEffect(() => { if (open) place(); }, [open, rows]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // ---- the add panel ----
  useEffect(() => { if (adding) { pathInput.current?.focus(); panel.current?.scrollIntoView?.({ block: 'nearest' }); } }, [adding]);
  useEffect(() => { if (!said) return; const t = setTimeout(() => setSaid(''), 4000); return () => clearTimeout(t); }, [said]);
  const wasAdding = useRef(false);
  useEffect(() => { if (wasAdding.current && !adding) trigger.current?.focus(); wasAdding.current = adding; }, [adding]);

  const choose = (i: number) => {
    const row = rows[i];
    if (!row) return;
    setOpen(false);
    if (row.kind === 'add') { setAdding(true); return; }
    onChange(row.id);
    trigger.current?.focus();
  };

  const onTriggerClick = () => {
    if (state.kind === 'add') { if (adding) closeAdd(); else setAdding(true); return; }
    if (open) setOpen(false); else openList();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (state.kind === 'add') return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openList(); }
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeList(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') { e.preventDefault(); setActive((a) => moveActive(a, e.key as 'ArrowDown', rows.length)); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(active); }
    else if (e.key === 'Tab') setOpen(false);
  };

  const expanded = state.kind === 'add' ? adding : open;
  return (
    <div className="rp-root">
      <button ref={trigger} type="button" className={`rp-trigger${expanded ? ' open' : ''}${state.kind === 'add' ? ' rp-trigger-add' : ''}`}
        aria-haspopup={state.kind === 'add' ? undefined : 'listbox'} aria-expanded={expanded} aria-controls={state.kind === 'add' ? (adding ? `${id}-add` : undefined) : open ? `${id}-list` : undefined}
        aria-label={`${label}: ${state.kind === 'repo' ? state.name : state.kind === 'none' ? state.name : state.kind === 'add' ? 'none, add one' : 'choose one'}`}
        title={state.kind === 'repo' ? state.title : undefined} aria-activedescendant={open && active >= 0 ? optId(active) : undefined}
        onClick={onTriggerClick} onKeyDown={onKey}>
        {state.kind === 'add' ? <><Icon name="plus" size={16} /><span className="rp-t-main">Add a repository…</span></> : (
          <>
            <span className="rp-t-ico" aria-hidden="true"><Icon name={state.kind === 'none' ? 'slash' : 'develop'} size={16} /></span>
            {state.kind === 'choose' ? <span className="rp-t-main rp-muted">Choose a repository</span> : (
              <span className="rp-t-text"><span className="rp-t-main">{state.name}</span>{state.kind === 'repo' && <span className="rp-t-sub">{state.sub}</span>}</span>
            )}
            <span className="rp-chev" aria-hidden="true"><Icon name="chevron" size={16} /></span>
          </>
        )}
      </button>
      <div className="rp-ok" role="status" aria-live="polite">{said && <><Icon name="check" size={14} /> {said}</>}</div>
      {open && pos && createPortal(
        <div ref={pop} id={`${id}-list`} role="listbox" aria-label={label} className={`rp-pop${pos.flip ? ' flip' : ''}`}
          style={{ left: pos.left, width: pos.width, ...(pos.top !== undefined ? { top: pos.top } : {}), ...(pos.bottom !== undefined ? { bottom: pos.bottom } : {}), maxHeight: pos.maxHeight }}
          onMouseDown={(e) => e.preventDefault()}>
          <div className="rp-pop-scroll">
            {rows.filter((r) => r.kind !== 'add').map((r, i) => (
              <div key={r.id || 'none'} id={optId(i)} role="option" aria-selected={r.id === value} className={`rp-opt${i === active ? ' active' : ''}${r.id === value ? ' sel' : ''}`}
                title={r.title} onMouseMove={() => setActive(i)} onClick={() => choose(i)}>
                <span className="rp-opt-ico" aria-hidden="true"><Icon name={r.kind === 'none' ? 'slash' : 'develop'} size={16} /></span>
                <span className="rp-opt-text"><span className="rp-opt-name">{r.name}</span>{r.sub && <span className="rp-opt-sub">{r.sub}</span>}</span>
                {r.id === value && <span className="rp-opt-check" aria-hidden="true"><Icon name="check" size={16} /></span>}
              </div>
            ))}
          </div>
          {(() => {
            const i = rows.length - 1;
            return (
              <div className="rp-pop-foot">
                <div id={optId(i)} role="option" aria-selected={false} data-action="add" className={`rp-opt rp-opt-add${i === active ? ' active' : ''}`} onMouseMove={() => setActive(i)} onClick={() => choose(i)}>
                  <span className="rp-opt-ico" aria-hidden="true"><Icon name="plus" size={16} /></span>
                  <span className="rp-opt-text"><span className="rp-opt-name">{rows[i]!.name}</span></span>
                </div>
              </div>
            );
          })()}
        </div>,
        document.body,
      )}
      {adding && <RepoAddPanel add={add} onClose={closeAdd} panelRef={panel} inputRef={pathInput} />}
    </div>
  );
}

export { ADD_ID };
