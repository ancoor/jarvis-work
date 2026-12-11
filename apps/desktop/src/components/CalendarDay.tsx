/**
 * Your day as a card. The header says what the day is doing in one sentence ("Next: Dev Sync in 25 min"); the body draws only the hours
 * that have meetings, with free time as a slim line; the footer says when it was last updated and offers the whole day. Today owns the
 * page header (which day, timeline or agenda, refresh) and passes it in, so there is one set of controls on the screen.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Api } from '../api.ts';
import { ApiError } from '../api.ts';
import { GAP_PX, PX_PER_MIN, axisMarks, blockPx, buildAxis, dayProgress, dayStatus, eventState, gapLabel, liveFraction, minutesText, nextEvent, nowMark, toPx } from '../calendar-axis.ts';
import { conflictIds, dayBounds, findConflicts, hourMarks, initialScrollMinutes, keyOf, layoutDay, nowOffset, rangeText, splitDay, timeText, type CalEvent, type DayEvent } from '../calendar-layout.ts';
import { friendlyError } from '../errors.ts';
import { Icon } from './Icon.tsx';

const COLORS = 5;

export interface CalendarDayData {
  connected: boolean;
  accounts: { id: string; label: string; kind: string; events: Omit<CalEvent, 'accountId' | 'accountLabel'>[]; error?: string }[];
}

const RESPONSE: Record<string, string> = { accepted: 'You accepted', tentative: 'You said maybe', declined: 'You declined', needsAction: 'You have not answered yet' };

/** "2:10" for the marker in the gutter (the period is on the hour lines). */
const clock = (d: Date): string => timeText(d).replace(/\s*(am|pm)$/i, '');

export function CalendarDay({ api, workspaceId, day, view, fullDay, onFullDay, refreshTick, onLoading, onConnect, now: nowProp }: {
  api: Api; workspaceId?: string; day: Date; view: 'timeline' | 'agenda'; fullDay: boolean; onFullDay: (v: boolean) => void;
  /** Changes whenever the owner asks for a refresh. */
  refreshTick: number; onLoading?: (loading: boolean) => void; onConnect: () => void; now?: Date;
}) {
  const [data, setData] = useState<CalendarDayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [showConflicts, setShowConflicts] = useState(false);
  const [now, setNow] = useState(() => nowProp ?? new Date());
  const scroller = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  const { from, to } = useMemo(() => dayBounds(day), [day]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    onLoading?.(true);
    setError(null);
    try {
      const d = (await api.calendarDay(from, to, workspaceId || undefined)) as CalendarDayData;
      if (mine === seq.current) { setData(d); setUpdatedAt(new Date()); }
    } catch (e) {
      if (mine === seq.current) setError(e instanceof ApiError ? friendlyError(e.message) : e instanceof Error ? e.message : String(e));
    } finally {
      if (mine === seq.current) { setLoading(false); onLoading?.(false); }
    }
  }, [api, from, to, workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setSelected(null); setShowConflicts(false); void load(); }, [load, refreshTick]);
  useEffect(() => {
    if (nowProp) return;
    const tick = setInterval(() => setNow(new Date()), 60_000);
    const refresh = setInterval(() => void load(), 5 * 60_000);
    return () => { clearInterval(tick); clearInterval(refresh); };
  }, [load, nowProp]);

  const colorOf = useMemo(() => {
    const ids = (data?.accounts ?? []).map((a) => a.id);
    return (id: string): number => Math.max(0, ids.indexOf(id)) % COLORS;
  }, [data]);

  const events: CalEvent[] = useMemo(() => (data?.accounts ?? []).flatMap((a) => a.events.map((e) => ({ ...e, accountId: a.id, accountLabel: a.label }))), [data]);
  const { allDay, timed } = useMemo(() => splitDay(events, from, to), [events, from, to]);
  const placed = useMemo(() => layoutDay(timed, from, to), [timed, from, to]);
  const conflicts = useMemo(() => findConflicts(timed), [timed]);
  const inConflict = useMemo(() => conflictIds(conflicts), [conflicts]);
  const marks = useMemo(() => hourMarks(from, to), [from, to]);
  const dayMinutes = (to.getTime() - from.getTime()) / 60_000;
  const axis = useMemo(() => (placed.length === 0 ? undefined : buildAxis(placed, dayMinutes, { full: fullDay })), [placed, dayMinutes, fullDay]);
  const nowMin = nowOffset(now, from, to);
  const isToday = nowMin !== undefined;
  const nowAt = axis && nowMin !== undefined ? nowMark(axis, nowMin) : undefined;
  const status = dayStatus(timed, isToday ? now : undefined);
  const progress = isToday ? dayProgress(timed, now) : undefined;
  const upNext = isToday ? nextEvent(timed, now) : undefined;
  const sel = [...allDay, ...timed].find((e) => keyOf(e) === selected);
  const accounts = data?.accounts ?? [];

  // The whole-day view is long, so start it scrolled to where the day is: an hour before now, or before the first meeting.
  useEffect(() => {
    if (view !== 'timeline' || !scroller.current || !data || !fullDay) return;
    scroller.current.scrollTop = initialScrollMinutes(placed, now, from, to) * PX_PER_MIN;
  }, [view, data, from, fullDay]); // eslint-disable-line react-hooks/exhaustive-deps

  const overlapNames = (ev: DayEvent): string => {
    const c = conflicts.find((x) => x.events.some((e) => keyOf(e) === keyOf(ev)));
    return c ? c.events.filter((e) => keyOf(e) !== keyOf(ev)).map((e) => e.title).join(', ') : '';
  };
  const label = (ev: DayEvent): string => `${ev.title}, ${rangeText(ev)}, ${ev.accountLabel}${ev.location ? `, at ${ev.location}` : ''}${inConflict.has(keyOf(ev)) ? `, overlaps with ${overlapNames(ev)}` : ''}${ev.response === 'declined' ? ', declined' : ''}`;

  const connected = !!data?.connected;
  const showHeader = connected && (status.tone !== 'none' || conflicts.length > 0 || accounts.length >= 2);

  return (
    <div className={`cal-card${loading ? ' is-loading' : ''}`}>
      {progress !== undefined && <div className="cal-progress" aria-hidden="true" title="How far through today's meetings you are"><span style={{ width: `${Math.round(progress * 1000) / 10}%` }} /></div>}

      {showHeader && (
        <header className="cal-head">
          {status.tone !== 'none' && <span className={`cal-status ${status.tone}`} title={status.text}><span className="cal-status-dot" aria-hidden="true" />{status.text}</span>}
          {status.detail && <span className="cal-count">{status.detail}</span>}
          <span className="cal-head-right">
            {conflicts.length > 0 && (
              <button type="button" className="cal-conf-chip" aria-expanded={showConflicts} onClick={() => setShowConflicts(!showConflicts)}>
                <Icon name="alert" size={14} /> {conflicts.length === 1 ? '1 overlap' : `${conflicts.length} overlaps`}
              </button>
            )}
            {accounts.length >= 2 && (
              <ul className="cal-legend" aria-label="Calendars">
                {accounts.map((a) => <li key={a.id}><span className={`cal-dot cal-c${colorOf(a.id)}`} aria-hidden="true" /> {a.label}</li>)}
              </ul>
            )}
          </span>
        </header>
      )}

      {showConflicts && conflicts.length > 0 && (
        <ul className="cal-conflicts" aria-label="Overlapping meetings">
          {conflicts.map((c, i) => <li key={i}><span className="cal-when">{timeText(c.from)} – {timeText(c.to)}</span> {c.events.map((e) => e.title).join(' · ')}</li>)}
        </ul>
      )}

      {error && (
        <div className="cal-strip" role="alert">
          <Icon name="alert" size={16} /> <span>{error}{data && updatedAt ? ` Showing what was loaded at ${timeText(updatedAt)}.` : ''}</span>
          <button type="button" className="ghost small" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {data && !data.connected && (
        <div className="cal-empty"><Icon name="info" size={18} /> <span>No Google Calendar is connected for this workspace.</span> <button className="ghost small" onClick={onConnect}>Connect one</button></div>
      )}

      {!data && !error && (
        <div className="cal-skel" aria-hidden="true"><span className="sk-chip" /><span className="sk-bar" /><span className="sk-bar short" /><span className="sk-bar" /></div>
      )}
      {!data && !error && <span className="sr-only" role="status">Loading your calendar</span>}

      {connected && sel && (
        <div className={`cal-detail cal-c${colorOf(sel.accountId)}`} role="group" aria-label="Event details">
          <div className="cal-detail-head"><strong>{sel.title}</strong><button className="ghost small" onClick={() => setSelected(null)}>Close</button></div>
          <div>{sel.allDay ? '' : `${sel.s.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, `}{rangeText(sel)}</div>
          <div className="muted small"><span className={`cal-dot cal-c${colorOf(sel.accountId)}`} aria-hidden="true" /> {sel.accountLabel}</div>
          {sel.location && <div className="small">At {sel.location}</div>}
          {sel.attendees > 1 && <div className="small">{sel.attendees} people invited</div>}
          {sel.response && <div className="small">{RESPONSE[sel.response]}</div>}
          {inConflict.has(keyOf(sel)) && <div className="small cal-warn">Overlaps with {overlapNames(sel)}</div>}
          <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8 }}>
            {sel.meetUrl && <a className="button primary small" href={sel.meetUrl} target="_blank" rel="noreferrer noopener">Join meeting</a>}
            {sel.openUrl && <a className="button ghost small" href={sel.openUrl} target="_blank" rel="noreferrer noopener">Open in Google Calendar</a>}
          </div>
        </div>
      )}

      {connected && allDay.length > 0 && (
        <ul className="cal-allday" aria-label="All-day events">
          {allDay.map((e) => (
            <li key={keyOf(e)}><button className={`cal-chip cal-c${colorOf(e.accountId)}`} aria-label={label(e)} onClick={() => setSelected(keyOf(e))}>{e.title}</button></li>
          ))}
        </ul>
      )}

      {connected && events.length === 0 && !loading && (
        <div className="cal-empty"><Icon name="sun" size={18} /> <span>Nothing scheduled. The day is yours.</span></div>
      )}

      {connected && view === 'timeline' && axis && (
        <div className={fullDay ? 'cal-scroll full' : 'cal-scroll'} ref={scroller} tabIndex={fullDay ? 0 : -1} aria-label="Day timeline">
          <div className="cal-grid" style={{ height: axis.totalPx }}>
            {axisMarks(axis, marks, nowAt?.px).map((m) => <div key={m.px} className="cal-hour" style={{ top: m.px }}><span>{m.label}</span></div>)}
            {axis.segments.filter((s) => s.kind === 'gap').map((s) => (
              <div key={s.startMin} className="cal-gap" style={{ top: s.offsetPx, height: GAP_PX }}><span>{gapLabel(s, from, isToday ? nowMin : undefined)}</span></div>
            ))}
            <div className="cal-lane">
              {placed.map((p) => {
                const k = keyOf(p.ev);
                const h = blockPx(axis, p.top, p.top + p.height) - 2;
                const st = isToday ? eventState(p.ev, now) : 'future';
                const isNext = !!upNext && keyOf(upNext) === k;
                return (
                  <button key={k} type="button"
                    className={`cal-event cal-c${colorOf(p.ev.accountId)} ${st}${isNext ? ' next' : ''}${inConflict.has(k) ? ' conflict' : ''}${p.ev.response === 'declined' ? ' declined' : ''}${p.ev.response === 'tentative' ? ' maybe' : ''}${h < 44 ? ' compact' : ''}${k === selected ? ' selected' : ''}${p.continuesBefore ? ' cont-up' : ''}${p.continuesAfter ? ' cont-down' : ''}`}
                    style={{ top: toPx(axis, p.top), height: h, left: `${(p.col / p.cols) * 100}%`, width: `calc(${(p.span / p.cols) * 100}% - 3px)` }}
                    aria-label={label(p.ev)} aria-pressed={k === selected} onClick={() => setSelected(k === selected ? null : k)}>
                    <span className="cal-event-head">
                      <span className="cal-event-title">{p.ev.title}</span>
                      {h < 44 && <span className="cal-event-time inline">{timeText(p.ev.s)}</span>}
                      {st === 'live' && <span className="cal-tag live">Live</span>}
                      {p.ev.response === 'declined' && <span className="cal-tag">Declined</span>}
                      {p.ev.response === 'tentative' && <span className="cal-tag">Maybe</span>}
                      {isNext && <span className="cal-next-pill">in {minutesText((p.ev.s.getTime() - now.getTime()) / 60_000)}</span>}
                    </span>
                    {h >= 44 && <span className="cal-event-time">{rangeText(p.ev)}</span>}
                    {h >= 66 && p.ev.location && <span className="cal-event-where">{p.ev.location}</span>}
                    {st === 'live' && <span className="cal-live-bar" style={{ width: `${Math.round(liveFraction(p.ev, now) * 100)}%` }} aria-hidden="true" />}
                  </button>
                );
              })}
              {nowAt && <div className="cal-now" style={{ top: nowAt.px }} aria-hidden="true"><span className="cal-now-pill">{clock(now)}</span></div>}
            </div>
          </div>
        </div>
      )}

      {connected && view === 'timeline' && !axis && timed.length === 0 && events.length > 0 && <div className="cal-empty"><Icon name="info" size={18} /> <span>Only all-day events today.</span></div>}

      {connected && view === 'agenda' && (
        <ul className="cal-agenda" aria-label="Agenda">
          {[...allDay, ...timed].map((e) => (
            <li key={keyOf(e)}>
              <button className={`cal-row cal-c${colorOf(e.accountId)}${e.response === 'declined' ? ' declined' : ''}`} aria-label={label(e)} onClick={() => setSelected(keyOf(e) === selected ? null : keyOf(e))}>
                <span className="cal-when">{e.allDay ? 'All day' : `${timeText(e.s)} – ${timeText(e.e)}`}</span>
                <span className="cal-row-title">{e.title}</span>
                <span className="muted small">{e.accountLabel}{e.location ? ` · ${e.location}` : ''}</span>
                {inConflict.has(keyOf(e)) && <span className="cal-flag">Overlaps</span>}
              </button>
            </li>
          ))}
        </ul>
      )}

      {connected && events.length > 0 && (
        <footer className="cal-foot">
          <span className="cal-updated">{updatedAt ? `Updated ${timeText(updatedAt)}` : ''}</span>
          {view === 'timeline' && axis && (
            <button type="button" className="ghost small cal-whole" aria-pressed={fullDay} onClick={() => onFullDay(!fullDay)}>
              {fullDay ? 'Only meeting hours' : 'Show whole day'} <span className={fullDay ? 'cal-chev up' : 'cal-chev'} aria-hidden="true"><Icon name="chevron" size={14} /></span> <kbd aria-hidden="true">W</kbd>
            </button>
          )}
        </footer>
      )}
    </div>
  );
}
