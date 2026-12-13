/**
 * The one control for choosing the model everything uses (docs/architecture/active-model.md section 5). Two renderings of the same
 * state: a chip in the app shell (opens a popover, or a bottom sheet on a phone) and an inline card in Settings > Models. Chats have
 * no model picker of their own any more.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ActiveModelView, PickerModel } from '../api.ts';
import { AUTO_CHOICES, CHIP_HELP, FOOTER, PANEL_LEAD, THIS_COMPUTER, shortName, LEAVE_LOCAL_NOTE, assignmentLines, chipView, groupModels, isCurrent, needsLeaveLocalNote, rowProblem, rowTags, type Choice } from '../active-model.ts';
import type { ActiveModelStore } from '../use-active-model.ts';
import { PHONE, useMedia } from '../use-media.ts';
import { ConnectionCard, StatusChip } from './Connection.tsx';
import { ConfirmInline } from './ConfirmInline.tsx';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';

interface Option { key: string; choice: Choice; title: string; hint: string; recommended?: boolean; tags: string[]; problem: string | null; blocked: boolean; group: string }

/** Every row the list can show, in order, so the keyboard and the mouse walk the same list. */
function optionsFor(view: ActiveModelView | null, models: PickerModel[], query: string): { options: Option[]; groups: { id: string; title: string; first: number; section?: string }[] } {
  const q = query.trim().toLowerCase();
  const options: Option[] = [];
  const groups: { id: string; title: string; first: number; section?: string }[] = [];
  const autos = AUTO_CHOICES.filter((a) => !q || `${a.title} ${a.hint}`.toLowerCase().includes(q));
  if (autos.length > 0) {
    groups.push({ id: 'auto', title: 'Let JARVIS choose', first: options.length });
    for (const a of autos) options.push({ key: `auto-${a.mode}`, choice: { mode: a.mode, pin: null }, title: a.title, hint: a.hint, ...(a.recommended ? { recommended: true } : {}), tags: [], problem: null, blocked: false, group: 'auto' });
  }
  const g = groupModels(models, query);
  for (let i = 0; i < g.length; i++) {
    groups.push({ id: g[i]!.id, title: g[i]!.title, first: options.length, ...(i === 0 ? { section: 'Or pick one model' } : {}) });
    for (const m of g[i]!.rows) {
      const problem = rowProblem(m);
      options.push({
        key: `m-${m.connectionId}-${m.modelId}`, choice: { mode: m.mode, pin: { connectionId: m.connectionId, modelId: m.modelId } },
        title: m.displayName ?? m.modelId, hint: m.mode === 'local' ? 'Runs on this computer' : m.label, tags: rowTags(m), problem, blocked: m.allowedHere?.ok === false, group: g[i]!.id,
      });
    }
  }
  void view;
  return { options, groups };
}

/** The list, the footer line and the one sentence asked when leaving Private. Used by the popover, the sheet and the Settings card. */
export function ActiveModelPanel({ store, onDone, autoFocus = true }: { store: ActiveModelStore; onDone?: () => void; autoFocus?: boolean }) {
  const { view, models } = store;
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [leaving, setLeaving] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const phone = useMedia(PHONE);
  const list = useRef<HTMLUListElement>(null);
  const { options, groups } = useMemo(() => optionsFor(view, models, query), [view, models, query]);
  const searchable = !phone && models.length > 5;

  useEffect(() => {
    const i = options.findIndex((o) => view && isCurrent(view, o.choice));
    setCursor(Math.max(0, i));
  }, [view?.rev, models.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setCursor((c) => Math.min(c, Math.max(0, options.length - 1))); }, [options.length]);
  useEffect(() => { if (autoFocus && !searchable) list.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function pick(o: Option) {
    if (o.blocked || busy) return;
    if (view && isCurrent(view, o.choice)) { onDone?.(); return; }
    if (needsLeaveLocalNote(view, o.choice)) { setLeaving(o.choice); return; }
    await apply(o.choice);
  }
  async function apply(c: Choice) {
    setBusy(true);
    setLeaving(null);
    const ok = await store.choose(c);
    setBusy(false);
    if (ok) onDone?.();
  }

  function key(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => (c + 1) % Math.max(1, options.length)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => (c - 1 + options.length) % Math.max(1, options.length)); }
    else if (e.key === 'Home') { e.preventDefault(); setCursor(0); }
    else if (e.key === 'End') { e.preventDefault(); setCursor(Math.max(0, options.length - 1)); }
    else if (e.key === 'Enter' && options[cursor]) { e.preventDefault(); void pick(options[cursor]!); }
    else if (searchable && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.target === list.current) {
      // Typing anywhere in the list filters it.
      e.preventDefault();
      setQuery((q) => q + e.key);
      requestAnimationFrame(() => (document.getElementById('am-search') as HTMLInputElement | null)?.focus());
    }
  }

  const groupAt = (i: number) => groups.find((g) => g.first === i);
  const activeId = options[cursor] ? `am-opt-${options[cursor]!.key}` : undefined;
  return (
    <div className="am-panel" onKeyDown={key}>
      <p className="am-lead">{PANEL_LEAD}</p>
      {searchable && (
        <div className="am-search">
          <input id="am-search" type="text" role="combobox" aria-expanded="true" aria-controls="am-list" aria-activedescendant={activeId} aria-label="Find a model" placeholder="Find a model" autoComplete="off" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      )}
      <ul id="am-list" ref={list} role="listbox" aria-label="Choose the model JARVIS uses" aria-activedescendant={activeId} tabIndex={-1} className="am-list">
        {options.map((o, i) => {
          const current = !!view && isCurrent(view, o.choice);
          const head = groupAt(i);
          return (
            <li key={o.key} role="presentation" className="am-li">
              {head?.section && <div className="am-section" role="presentation">{head.section}</div>}
              {head && <div className={head.id === 'auto' ? 'am-section' : 'am-group'} role="presentation">{head.title}</div>}
              <div id={`am-opt-${o.key}`} role="option" aria-selected={current} {...(o.blocked ? { 'aria-disabled': true } : {})}
                className={`am-opt${i === cursor ? ' cursor' : ''}${current ? ' current' : ''}${o.blocked ? ' off' : ''}`}
                title={o.problem ?? undefined} onMouseEnter={() => setCursor(i)} onClick={() => void pick(o)}>
                <span className="am-mark" aria-hidden="true">{current ? <Icon name="check" size={16} /> : null}</span>
                <span className="am-opt-text">
                  <span className="am-opt-name">{o.title}{o.recommended && <span className="am-rec">Recommended</span>}</span>
                  {(o.problem ?? o.hint) && <span className="am-opt-hint">{o.problem ?? o.hint}</span>}
                </span>
                {o.tags.length > 0 && <span className="am-tags">{o.tags.map((t) => <span key={t} className="am-tag">{t}</span>)}</span>}
              </div>
            </li>
          );
        })}
        {options.length === 0 && <li role="presentation" className="am-empty">{models.length === 0 ? 'No models yet. Add a connection in Settings.' : 'Nothing matches that.'}</li>}
      </ul>
      {leaving && (
        <ConfirmInline label="Leave private" tone="primary" confirmLabel="Switch" message={LEAVE_LOCAL_NOTE} onCancel={() => setLeaving(null)} onConfirm={() => void apply(leaving)} busy={busy} />
      )}
      {store.error && <div className="am-error" role="alert">{store.error}</div>}
      <p className="am-foot">{FOOTER}</p>
    </div>
  );
}

/** The chip in the app shell: the model that really answers here, on every screen. */
export function ActiveModelChip({ store, openSignal }: { store: ActiveModelStore; openSignal?: number }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, right: 8 });
  const button = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const phone = useMedia(PHONE);
  const chip = chipView(store.view);

  const place = () => { const r = button.current?.getBoundingClientRect(); if (r) setPos({ top: Math.round(r.bottom + 6), right: Math.max(8, Math.round(window.innerWidth - r.right)) }); };
  const close = (refocus = true) => { setOpen(false); if (refocus) button.current?.focus(); };
  useEffect(() => { if (openSignal) { place(); setOpen(true); } }, [openSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open || phone) return;
    const away = (e: MouseEvent) => { const t = e.target as Node; if (!root.current?.contains(t) && !pop.current?.contains(t)) close(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open, phone]); // eslint-disable-line react-hooks/exhaustive-deps

  const panel = <ActiveModelPanel store={store} onDone={() => close(true)} />;
  return (
    <div className="am-chip-wrap" ref={root} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); close(true); } }}>
      <button ref={button} type="button" className={`am-chip${chip.warn ? ' warn' : ''}${chip.lock ? ' locked' : ''}`} aria-haspopup="listbox" aria-expanded={open}
        aria-label={`${CHIP_HELP} ${chip.full}. Change`} title={`${CHIP_HELP} ${chip.full} (Ctrl+Shift+M)`}
        onClick={() => { place(); setOpen((o) => !o); }}>
        <Icon name={chip.lock || chip.text.endsWith(THIS_COMPUTER) ? 'lock' : 'providers'} size={16} />
        <span className="am-chip-noun">Model ·</span>
        <span className="am-chip-text">{shortName(chip.text)}{chip.text.endsWith(THIS_COMPUTER) && <span className="am-suffix">{THIS_COMPUTER}</span>}</span>
        {chip.warn && <span className="am-dot" role="img" aria-label={chip.warn} title={chip.warn} />}
        <span className="am-chev" aria-hidden="true"><Icon name="chevron" size={14} /></span>
      </button>
      <span className="sr-only" role="status" aria-live="polite">{store.announce}</span>
      {open && (phone
        ? <Sheet label="AI model" onClose={() => close(true)} className="am-sheet" returnTo={button}><div className="sheet-grip" aria-hidden="true" />{chip.warn && <div className="am-warn-line" role="status"><Icon name="alert" size={14} />{chip.warn}</div>}{panel}</Sheet>
        : createPortal(
          <div ref={pop} className="am-pop" role="dialog" aria-label="AI model" style={{ top: pos.top, right: pos.right }}>
            {chip.warn && <div className="am-warn-line" role="status"><Icon name="alert" size={14} />{chip.warn}</div>}
            {panel}
          </div>, document.body))}
    </div>
  );
}

/** The same control, open, as the first card of Settings > Models. */
export function ActiveModelCard({ store }: { store: ActiveModelStore }) {
  const chip = chipView(store.view);
  const v = store.view;
  const tone = !v ? 'neutral' : v.state === 'ok' ? 'success' : v.state === 'none' ? 'neutral' : 'warning';
  const word = !v ? 'Loading' : v.state === 'ok' ? 'Working' : v.state === 'unhealthy' ? 'Not responding' : v.state === 'budget_paused' ? 'Paid paused' : v.state === 'missing' ? 'Choose again' : 'Nothing set up';
  const lines = assignmentLines(v);
  return (
    <ConnectionCard label="Active model" mark={<Icon name="sparkle" size={20} />} title="Active model" value={v ? `Everything uses ${chip.text}` : 'Which model JARVIS uses for everything.'}
      chip={<StatusChip tone={tone} icon={tone === 'success' ? 'check' : tone === 'neutral' ? 'plus' : 'alert'} live>{word}</StatusChip>}>
      <div className="am-card">
        {v?.notice && <div className="am-warn-line" role="status"><Icon name="info" size={14} />{v.notice}</div>}
        {chip.lock && <div className="am-warn-line" role="status"><Icon name="lock" size={14} />{v?.effective?.note ?? 'Using your local model here'}</div>}
        <ActiveModelPanel store={store} autoFocus={false} />
        {lines.length > 0 && (
          <div className="am-assigned" aria-label="Work set aside for other connections">
            <div className="am-assigned-title">Set aside for other connections</div>
            <ul>{lines.map((l) => <li key={l}>{l}</li>)}</ul>
            <p className="muted small">A connection you assign to a kind of work keeps being used for it, whatever is chosen here.</p>
          </div>
        )}
      </div>
    </ConnectionCard>
  );
}
