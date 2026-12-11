/**
 * Today (Phase 5, spec Module 18): your day at a glance. One header row (which day, timeline or agenda, one refresh), the calendar card
 * with only the hours that have meetings, and the tasks that are overdue or due in the next day as real rows you can tick off, with an
 * Undo. Tasks and calendar are those of the workspace you are in. Built from your own data without asking a model, so it is instant and
 * cannot be steered by an email or event title. Keys: ← → day, T today, R refresh, V view, W whole day, N add a task, ? this list.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Api, type Brief, type TaskItem } from '../api.ts';
import { CalendarDay } from '../components/CalendarDay.tsx';
import { Icon } from '../components/Icon.tsx';
import { TaskRow } from '../components/TaskRow.tsx';
import { TaskMenu } from '../components/TaskMenu.tsx';
import { ConfirmInline } from '../components/ConfirmInline.tsx';
import { DoneToday } from '../components/DoneToday.tsx';
import { doneForDay, doneTitle, rowCap, type DoneEntry } from '../today-done.ts';
import { CompletionToast } from '../components/CompletionToast.tsx';
import { COLLAPSE_MS, useCompletion } from '../use-completion.ts';
import { addDays, dayBounds } from '../calendar-layout.ts';
import { friendlyError } from '../errors.ts';
import { draftOrder, overdueCount, taskOrder } from '../task-view.ts';
import { todayPills } from '../features.ts';

const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));

/** How many task rows Today shows before pointing at the Tasks screen. */
const SHOWN = 6;
/** How many drafts Today shows before pointing at the Tasks screen. */
const DRAFTS_SHOWN = 4;
const REFRESH_ON_FOCUS_AFTER_MS = 60_000;

const SHORTCUTS: [string, string][] = [['← →', 'Previous or next day'], ['T', 'Back to today'], ['R', 'Refresh'], ['V', 'Timeline or agenda'], ['W', 'Whole day or only meeting hours'], ['N', 'Add a task'], ['D', 'Show or hide what was finished that day'], ['?', 'Show or hide this list']];

const DRAFTS_KEY = 'jarvis.today.drafts';
const savedDrafts = (): boolean => { try { return localStorage.getItem(DRAFTS_KEY) === '1'; } catch { return false; } };
const saveDrafts = (on: boolean): void => { try { localStorage.setItem(DRAFTS_KEY, on ? '1' : '0'); } catch { /* it just will not be remembered */ } };

const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
};

export function Today({ api, go, workspaceId, elsewhere = [], onSwitch, onTasksChanged, isWork = false, onQuickAdd }: {
  /** Add a task of any kind from here (opens the quick add). */
  onQuickAdd?: () => void;
  /** True in a Work workspace, which does not offer what a feature marks `hideInWork`. */
  isWork?: boolean;
  api: Api; go: (screen: string) => void; workspaceId?: string;
  /** Other workspaces that have tasks due, so what is waiting there is not out of sight. */
  elsewhere?: { id: string; name: string; count: number }[]; onSwitch?: (id: string) => void;
  /** Called after a task is ticked off, approved or rejected here, so the counts in the navigation catch up at once. */
  onTasksChanged?: () => void;
}) {
  const [day, setDay] = useState(() => dayBounds(new Date()).from);
  const [view, setView] = useState<'timeline' | 'agenda'>('timeline');
  const [fullDay, setFullDay] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [calLoading, setCalLoading] = useState(false);
  const [help, setHelp] = useState(false);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [allTasks, setAllTasks] = useState<TaskItem[] | null>(null);
  const [tasksError, setTasksError] = useState<string | null>(null);
  // Today lists approved tasks. Drafts (suggestions nobody has approved) only appear when the Drafts filter is on.
  const [showDrafts, setShowDrafts] = useState(savedDrafts);
  const [error, setError] = useState<string | null>(null);
  // Tasks finished here slide away and stay hidden (the list is only refreshed on request); the toast offers Undo.
  // After a change the list is read again (once the row has slid away), so Done and the open rows always match the server.
  const reloadTasks = useCallback(() => { api.tasks(workspaceId || undefined).then((t) => { setAllTasks(t); comp.clearHidden(); }).catch(() => {}); }, [api, workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps
  const comp = useCompletion(api, { onChanged: () => { onTasksChanged?.(); setTimeout(reloadTasks, COLLAPSE_MS + 40); }, onError: setError });
  const { hidden, leaving } = comp;
  const busy = useRef(new Set<string>());
  // Done: open or shut by the owner (null = the default for the day), a short flash open after ticking something, and the delete being asked about.
  const [doneOpen, setDoneOpen] = useState<boolean | null>(null);
  const [flash, setFlash] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const doneHead = useRef<HTMLButtonElement>(null);
  const toggleDone = useRef<() => void>(() => {});
  const lastRefresh = useRef(Date.now());
  const now = new Date();
  const todayStart = dayBounds(now).from;
  const isToday = day.getTime() === todayStart.getTime();

  const loadBrief = useCallback(() => {
    setError(null);
    setTasksError(null);
    api.brief(workspaceId || undefined).then(setBrief).catch((e) => setError(errText(e)));
    // Every open task of this workspace: the approved ones, and the drafts that are still waiting for a decision.
    api.tasks(workspaceId || undefined).then((t) => { setAllTasks(t); comp.clearHidden(); }).catch((e) => setTasksError(errText(e)));
  }, [api, workspaceId]);

  const refresh = useCallback(() => {
    lastRefresh.current = Date.now();
    setRefreshTick((t) => t + 1);
    loadBrief();
  }, [loadBrief]);

  useEffect(() => { setDoneOpen(null); setAsking(null); }, [day]);
  useEffect(() => {
    if (!comp.toast) return;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 10_000);
    return () => clearTimeout(t);
  }, [comp.toast?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setBrief(null); setAllTasks(null); comp.clearHidden(); comp.dismiss(); loadBrief(); }, [workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Coming back to the app refreshes it, so it is never stale; nothing refreshes while an Undo is on offer.
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible' && !comp.toast && Date.now() - lastRefresh.current > REFRESH_ON_FOCUS_AFTER_MS) refresh(); };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, [refresh, comp.toast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      const k = e.key;
      if (k === 'ArrowLeft') setDay((d) => addDays(d, -1));
      else if (k === 'ArrowRight') setDay((d) => addDays(d, 1));
      else if (k === 't' || k === 'T') setDay(dayBounds(new Date()).from);
      else if (k === 'r' || k === 'R') refresh();
      else if (k === 'v' || k === 'V') setView((v) => (v === 'timeline' ? 'agenda' : 'timeline'));
      else if (k === 'w' || k === 'W') setFullDay((f) => !f);
      else if (k === 'd' || k === 'D') toggleDone.current();
      else if (k === 'n' || k === 'N') { if (onQuickAdd) onQuickAdd(); else go('tasks'); }
      else if (k === '?') setHelp((h) => !h);
      else if (k === 'Escape') setHelp(false);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [refresh, go]);

  const toggleDrafts = () => setShowDrafts((on) => { saveDrafts(!on); return !on; });

  /** Approve a draft as it is (to change its title, details or repository first, use the Tasks screen), or reject it. */
  async function decide(t: TaskItem, approve: boolean) {
    if (busy.current.has(t.id)) return;
    busy.current.add(t.id);
    setAllTasks((list) => (list ?? []).flatMap((x) => (x.id !== t.id ? [x] : approve ? [{ ...x, confirmed: true }] : [])));
    try {
      if (approve) await api.confirmTask(t.id);
      else await api.rejectTask(t.id);
      onTasksChanged?.();
    } catch (e) {
      setError(errText(e));
      loadBrief();
    } finally {
      busy.current.delete(t.id);
    }
  }

  const approvals = brief?.approvals;
  const open = (allTasks ?? []).filter((t) => t.status === 'open' && !hidden.has(t.id));
  const drafts = draftOrder(open.filter((t) => !t.confirmed));
  const rows = taskOrder(open.filter((t) => t.confirmed), now);
  const stillOpen = rows.filter((t) => !leaving.has(t.id));
  const late = overdueCount(stillOpen, now);
  const entries = doneForDay(allTasks ?? [], comp.log, day, comp.sessionAt);
  const showDone = entries.length > 0 || !isToday;
  const doneIsOpen = doneOpen ?? (!isToday || flash || (stillOpen.length === 0 && entries.length > 0));
  toggleDone.current = () => { if (showDone) setDoneOpen(!doneIsOpen); };
  const cap = rowCap(late, SHOWN);
  const shownRows = rows.slice(0, cap);
  const lateRows = shownRows.filter((t) => overdueCount([t], now) > 0);
  const laterRows = shownRows.filter((t) => overdueCount([t], now) === 0);

  const remove = async (id: string) => {
    setAsking(null);
    setAllTasks((l) => (l ?? []).filter((x) => x.id !== id));
    comp.forget(id);
    try { await api.deleteTask(id); onTasksChanged?.(); } catch (e) { setError(errText(e)); loadBrief(); }
  };
  const reopenEntry = async (e: DoneEntry) => {
    if (await comp.reopen(e.id)) { setAnnounce(`Reopened: ${e.title}`); if (entries.length <= 1) doneHead.current?.focus(); }
  };
  const rowMenu = (t: TaskItem) => <TaskMenu label={`More for ${t.title}`} items={[
    { label: 'No longer needed', icon: 'slash', onClick: () => void comp.complete(t, 'no_longer_needed') },
    { label: 'Delete', icon: 'alert', danger: true, onClick: () => setAsking(t.id) },
  ]} />;
  const ask = (t: TaskItem) => asking === t.id ? <ConfirmInline label={`Delete ${t.title}`} message="Delete this task for good? It cannot be brought back." confirmLabel="Delete" onCancel={() => setAsking(null)} onConfirm={() => void remove(t.id)} /> : null;
  const taskRow = (t: TaskItem) => <TaskRow key={t.id} task={t} now={now} compact leaving={leaving.has(t.id)} onToggle={(x) => void comp.complete(x)} actions={rowMenu(t)}>{ask(t)}</TaskRow>;
  const approvalCount = approvals?.status === 'ok' ? approvals.data : 0;
  /** What features have waiting for you (their blocks of the brief). */
  const pills = todayPills(brief).filter((p) => !(isWork && p.hideInWork));

  const title = isToday ? 'Today' : day.toLocaleDateString([], { weekday: 'long' });
  const dateText = day.toLocaleDateString([], isToday ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'long', year: day.getFullYear() === now.getFullYear() ? undefined : 'numeric' });

  return (
    <div className="today">
      <header className="today-bar">
        <h1 className="today-title">{title}<span className="today-date">{dateText}</span>{entries.length > 0 && <span className="dn-total">{entries.length} done</span>}</h1>
        <div className="today-tools">
          <div className="today-seg" role="group" aria-label="Choose the day">
            <button type="button" className="today-seg-btn icon" aria-label="Previous day" title="Previous day · ←" onClick={() => setDay(addDays(day, -1))}><span className="today-rot-l"><Icon name="chevron" size={16} /></span></button>
            <button type="button" className={isToday ? 'today-seg-btn wide on' : 'today-seg-btn wide'} aria-current={isToday ? 'date' : undefined} title="Back to today · T" onClick={() => setDay(todayStart)}>Today</button>
            <button type="button" className="today-seg-btn icon" aria-label="Next day" title="Next day · →" onClick={() => setDay(addDays(day, 1))}><span className="today-rot-r"><Icon name="chevron" size={16} /></span></button>
          </div>
          <div className="today-seg" role="group" aria-label="View">
            <button type="button" className={view === 'timeline' ? 'today-seg-btn on' : 'today-seg-btn'} aria-pressed={view === 'timeline'} title="Timeline · V" onClick={() => setView('timeline')}>Timeline</button>
            <button type="button" className={view === 'agenda' ? 'today-seg-btn on' : 'today-seg-btn'} aria-pressed={view === 'agenda'} title="Agenda · V" onClick={() => setView('agenda')}>Agenda</button>
          </div>
          <button type="button" className={calLoading ? 'today-tool spin' : 'today-tool'} aria-label="Refresh calendar and tasks" title="Refresh · R" onClick={refresh}><Icon name="refresh" size={16} /></button>
        </div>
      </header>

      {error && <div className="error" role="alert">{error}</div>}
      {help && (
        <div className="today-help" role="dialog" aria-label="Keyboard shortcuts">
          <ul>{SHORTCUTS.map(([k, d]) => <li key={k}><kbd>{k}</kbd> {d}</li>)}</ul>
          <button type="button" className="ghost small" onClick={() => setHelp(false)}>Close</button>
        </div>
      )}

      <div className="today-layout">
        <section className="today-cal" aria-label="Calendar">
          <CalendarDay api={api} {...(workspaceId ? { workspaceId } : {})} day={day} view={view} fullDay={fullDay} onFullDay={setFullDay} refreshTick={refreshTick} onLoading={setCalLoading} onConnect={() => go('connections')} />
        </section>

        <div className="today-side">
          <section className="today-card today-tasks" aria-label="Tasks">
            <header className="today-card-head">
              <h2>Tasks</h2>
              {allTasks && <span className="today-chip" title="Approved tasks that are open">{stillOpen.length} open</span>}
              {late > 0 && <span className="today-chip danger"><Icon name="alert" size={13} /> {late} overdue</span>}
              {drafts.length > 0 && (
                <button type="button" className={showDrafts ? 'today-chip draft on' : 'today-chip draft'} aria-pressed={showDrafts} title="Show or hide the drafts waiting for your decision" onClick={toggleDrafts}>
                  Drafts {drafts.length}
                </button>
              )}
              <button type="button" className="ghost small today-card-head-right" onClick={() => go('tasks')}>See all</button>
            </header>
            {!allTasks && !tasksError ? (
              <ul className="trows flush skel" aria-hidden="true">{[0, 1, 2].map((i) => <li key={i} className="trow"><span className="sk-box" /><span className="sk-line" /><span className="sk-chip" /></li>)}</ul>
            ) : tasksError ? <div className="cal-strip" role="alert"><Icon name="alert" size={16} /> <span>{tasksError}</span> <button type="button" className="ghost small" onClick={loadBrief}>Try again</button></div>
              : rows.length === 0 && !(showDrafts && drafts.length > 0) ? (
                <div className="cal-empty">
                  <Icon name="check" size={18} /> <span>All clear.</span>
                  {drafts.length > 0 && <button type="button" className="link small" onClick={toggleDrafts}>Show {drafts.length} draft{drafts.length === 1 ? '' : 's'}</button>}
                </div>
              ) : (
                <>
                  {rows.length > 0 && (
                    <>
                      {showDrafts && drafts.length > 0 && <div className="today-sub">Your tasks</div>}
                      {lateRows.length > 0 && laterRows.length > 0 && <div className="today-sub">Overdue</div>}
                      {lateRows.length > 0 && <ul className="trows flush">{lateRows.map(taskRow)}</ul>}
                      {lateRows.length > 0 && laterRows.length > 0 && <div className="today-sub">Coming up</div>}
                      {laterRows.length > 0 && <ul className="trows flush">{laterRows.map(taskRow)}</ul>}
                      {rows.length > cap && <button type="button" className="link small today-more" onClick={() => go('tasks')}>{rows.length - cap} more on the Tasks screen</button>}
                    </>
                  )}
                  {showDrafts && drafts.length > 0 && (
                    <>
                      <div className="today-sub">Drafts · need your decision</div>
                      <ul className="trows flush">
                        {drafts.slice(0, DRAFTS_SHOWN).map((t) => (
                          <TaskRow key={t.id} task={t} now={now} compact draft onToggle={() => {}}
                            actions={<>
                              <button type="button" className="primary small" onClick={() => void decide(t, true)}>Approve</button>
                              <TaskMenu label={`More for ${t.title}`} items={[
                                { label: 'Already done', icon: 'check', onClick: () => void comp.complete(t) },
                                { label: 'Reject', icon: 'alert', danger: true, onClick: () => void decide(t, false) },
                              ]} />
                            </>} />
                        ))}
                      </ul>
                      {drafts.length > DRAFTS_SHOWN && <button type="button" className="link small today-more" onClick={() => go('tasks')}>{drafts.length - DRAFTS_SHOWN} more drafts on the Tasks screen</button>}
                    </>
                  )}
                </>
              )}
            {showDone && <DoneToday ref={doneHead} title={doneTitle(day, now)} entries={entries} open={doneIsOpen} capped={isToday} onToggle={() => setDoneOpen(!doneIsOpen)} onReopen={(e) => void reopenEntry(e)} onDelete={(e) => void remove(e.id)} onAll={() => go('tasks')} />}
            <p className="today-sr" role="status" aria-live="polite">{announce}</p>
            <CompletionToast c={comp} />
            <footer className="today-card-foot">
              <button type="button" className="ghost small" onClick={() => (onQuickAdd ? onQuickAdd() : go('tasks'))}><Icon name="plus" size={14} /> Add a task <kbd aria-hidden="true">N</kbd></button>
            </footer>
          </section>

          {elsewhere.map((w) => (
            <p key={w.id} className="today-note" role="status">
              <Icon name="info" size={15} /> <span>{w.count} task{w.count === 1 ? '' : 's'} due in {w.name}.</span> <button type="button" className="link small" onClick={() => onSwitch?.(w.id)}>Switch</button>
            </p>
          ))}

          {approvalCount + pills.length > 0 && (
            <div className="today-pills" aria-label="Waiting for you">
              {approvalCount > 0 && <button type="button" className="today-pill" onClick={() => go('approvals')}>Approvals <b>{approvalCount}</b><span className="today-pill-go" aria-hidden="true"><Icon name="chevron" size={14} /></span></button>}
              {pills.map((p) => <button key={p.key} type="button" className="today-pill" onClick={() => go(p.screen)}>{p.label} <b>{p.value}</b><span className="today-pill-go" aria-hidden="true"><Icon name="chevron" size={14} /></span></button>)}
            </div>
          )}
        </div>
      </div>
      <p className="today-hint">Press <kbd>?</kbd> for keyboard shortcuts</p>
    </div>
  );
}
