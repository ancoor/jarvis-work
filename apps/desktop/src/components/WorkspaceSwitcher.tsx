/**
 * Workspace switcher: sits at the top of the navigation on every screen. Full sidebar: a wide button; icon rail: a square with the
 * initial; bottom bar: a compact chip (the list opens as a sheet). Work and Personal differ by glyph and label, not only colour.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Workspace } from '../api.ts';
import { isWorkType } from '../workspace.ts';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';
import { PHONE, useMedia } from '../use-media.ts';

export function WorkspaceSwitcher({ list, activeId, onSelect, onCreate, openSignal, due = {} }: {
  list: Workspace[]; activeId: string; onSelect: (id: string) => void; onCreate: (name: string, kind: 'personal' | 'work') => Promise<void>; openSignal?: number;
  /** Tasks overdue or due soon, by workspace id. */
  due?: Record<string, number>;
}) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'personal' | 'work'>('personal');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const place = () => { const r = button.current?.getBoundingClientRect(); if (r) setPos({ top: Math.round(r.bottom + 6), left: Math.round(r.left) }); };
  const root = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const phone = useMedia(PHONE);
  const button = useRef<HTMLButtonElement>(null);
  const active = list.find((w) => w.id === activeId);

  const close = (refocus = true) => { setOpen(false); setAdding(false); setError(null); if (refocus) button.current?.focus(); };
  useEffect(() => { if (openSignal) { setCursor(Math.max(0, list.findIndex((w) => w.id === activeId))); place(); setOpen(true); } }, [openSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    // The list is drawn in a portal, so "inside" means the button or the list.
    const away = (e: MouseEvent) => { const t = e.target as Node; if (!root.current?.contains(t) && !pop.current?.contains(t)) close(true); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  function key(e: React.KeyboardEvent) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (adding) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => (c + 1) % list.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => (c - 1 + list.length) % list.length); }
    else if (e.key === 'Enter' && list[cursor]) { e.preventDefault(); onSelect(list[cursor]!.id); close(); }
  }

  async function create() {
    if (name.trim().length < 2 || busy) return;
    setBusy(true);
    setError(null);
    try { await onCreate(name, kind); setName(''); setKind('personal'); close(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not create the workspace.'); }
    finally { setBusy(false); }
  }

  const work = isWorkType(active?.type);
  const elsewhere = list.filter((w) => w.id !== activeId).reduce((n, w) => n + (due[w.id] ?? 0), 0);
  const glyph = (w: Workspace | undefined) => <Icon name={isWorkType(w?.type) ? 'briefcase' : 'person'} size={18} />;

  // Phone: a sheet with a backdrop. Wider screens: a popover. Both leave the sidebar's own layer, so nothing on the page can paint over them.
  const wrap = (node: React.ReactNode) => (phone
    ? <Sheet label="Workspaces" onClose={() => close(false)} className="ws-sheet" returnTo={button}>{node}</Sheet>
    : createPortal(node, document.body));

  return (
    <div className={`ws-switch${work ? ' is-work' : ''}`} ref={root} onKeyDown={key}>
      <button ref={button} type="button" className="ws-button" aria-haspopup="listbox" aria-expanded={open}
        aria-label={`Workspace: ${active?.name ?? 'none'}${work ? ' (Work)' : ''}. Change workspace`} title={`${active?.name ?? 'Workspace'} · Ctrl+Alt+W`}
        onClick={() => { setCursor(Math.max(0, list.findIndex((w) => w.id === activeId))); place(); setOpen((o) => !o); setAdding(false); }}>
        {glyph(active)}
        <span className="ws-initial" aria-hidden="true">{(active?.name ?? '?').trim().charAt(0).toUpperCase()}</span>
        <span className="ws-name">{active?.name ?? 'Workspace'}</span>
        {work && <span className="ws-tag">WORK</span>}
        {elsewhere > 0 && <span className="ws-dot" role="img" title={`${elsewhere} due in your other workspaces`} aria-label={`${elsewhere} tasks due in your other workspaces`} />}
        <span className="ws-chevron" aria-hidden="true"><Icon name="chevron" size={16} /></span>
      </button>
      {open && wrap(
        <div ref={pop} className="ws-pop" role="presentation" style={{ '--ws-top': `${pos.top}px`, '--ws-left': `${pos.left}px` } as React.CSSProperties}>
          <ul role="listbox" aria-label="Workspaces" aria-activedescendant={list[cursor] ? `ws-opt-${list[cursor]!.id}` : undefined} tabIndex={-1} ref={(el) => { if (el && !adding) el.focus(); }}>
            {list.map((w, i) => (
              <li key={w.id} id={`ws-opt-${w.id}`} role="option" aria-selected={w.id === activeId} className={i === cursor ? 'ws-opt cursor' : 'ws-opt'}
                onMouseEnter={() => setCursor(i)} onClick={() => { onSelect(w.id); close(); }}>
                {glyph(w)}
                <span className="ws-opt-name">{w.name}</span>
                <span className="ws-opt-type">{isWorkType(w.type) ? 'Work' : 'Personal'}</span>
                {(due[w.id] ?? 0) > 0 && <span className="ws-opt-due" aria-label={`${due[w.id]} due`}>{due[w.id]} due</span>}
                {i < 9 && <kbd aria-hidden="true">Ctrl+{i + 1}</kbd>}
                {w.id === activeId && <span className="ws-check" aria-hidden="true"><Icon name="check" size={16} /></span>}
              </li>
            ))}
          </ul>
          {!adding
            ? <button type="button" className="ws-add" onClick={() => setAdding(true)}><Icon name="plus" size={16} /> New workspace</button>
            : (
              <form className="ws-form" onSubmit={(e) => { e.preventDefault(); void create(); }}>
                <label>Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="For example Acme" /></label>
                <div className="ws-kind" role="radiogroup" aria-label="Type" onKeyDown={(e) => {
                  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
                  e.preventDefault(); e.stopPropagation();
                  setKind((k) => (k === 'work' ? 'personal' : 'work'));
                  const group = e.currentTarget;
                  requestAnimationFrame(() => group.querySelector<HTMLElement>('[role=radio][aria-checked=true]')?.focus());
                }}>
                  {(['personal', 'work'] as const).map((k) => (
                    <button key={k} type="button" role="radio" aria-checked={kind === k} tabIndex={kind === k ? 0 : -1} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
                      <Icon name={k === 'work' ? 'briefcase' : 'person'} size={16} /> {k === 'work' ? 'Work' : 'Personal'}
                    </button>
                  ))}
                </div>
                {kind === 'work' && <div className="muted small">Work keeps your personal screens out of the way and uses your work accounts.</div>}
                {error && <div className="error small" role="alert">{error}</div>}
                <div className="ws-form-actions">
                  <button type="button" className="ghost" onClick={() => { setAdding(false); setError(null); }}>Cancel</button>
                  <button type="submit" className="primary" disabled={busy || name.trim().length < 2}>{busy ? 'Creating…' : 'Create'}</button>
                </div>
              </form>
            )}
        </div>
      )}
    </div>
  );
}
