/**
 * Putting a day of calendar events on a timeline, the way Google Calendar does: events that overlap in time sit side by side in
 * columns, an event takes the free columns beside it, all-day events go in a strip, and anything that overlaps is reported so it can be
 * flagged. Pure functions of the events and the day, so they can be tested without a screen.
 */
export interface CalEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  attendees: number;
  response?: 'accepted' | 'tentative' | 'declined' | 'needsAction';
  meetUrl?: string;
  openUrl?: string;
  /** Which calendar it came from. */
  accountId: string;
  accountLabel: string;
}

export interface DayEvent extends CalEvent {
  s: Date;
  e: Date;
}

export interface Placed {
  ev: DayEvent;
  /** Minutes from the start of the day to where the block starts. */
  top: number;
  /** Minutes the block is tall (never less than MIN_BLOCK, so a 5-minute event can still be read and clicked). */
  height: number;
  col: number;
  cols: number;
  /** How many columns the block takes, so it can use free space beside it. */
  span: number;
  /** The event began before this day, or goes on after it. */
  continuesBefore: boolean;
  continuesAfter: boolean;
}

export const MIN_BLOCK = 28;

export const dayStartOf = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
export const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 0, 0, 0, 0);

/** The start and end (exclusive) of the local day containing `d`. */
export function dayBounds(d: Date): { from: Date; to: Date } {
  const from = dayStartOf(d);
  return { from, to: addDays(from, 1) };
}

/** A plain date (YYYY-MM-DD) as local midnight, which is how an all-day event is meant: a day, not an instant. */
const localDate = (ymd: string): Date => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0) : new Date(ymd);
};

export function toDayEvent(ev: CalEvent): DayEvent | undefined {
  const s = ev.allDay ? localDate(ev.start) : new Date(ev.start);
  let e = ev.allDay ? localDate(ev.end) : new Date(ev.end);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return undefined;
  if (e <= s) e = ev.allDay ? addDays(s, 1) : new Date(s.getTime());
  return { ...ev, s, e };
}

/** Events that touch the day, split into the all-day strip and the timed ones. An event that is zero minutes long still counts if it starts inside the day. */
export function splitDay(events: readonly CalEvent[], from: Date, to: Date): { allDay: DayEvent[]; timed: DayEvent[] } {
  const all: DayEvent[] = [];
  const timed: DayEvent[] = [];
  for (const raw of events) {
    const ev = toDayEvent(raw);
    if (!ev) continue;
    const touches = ev.e > from && ev.s < to || (ev.e.getTime() === ev.s.getTime() && ev.s >= from && ev.s < to);
    if (!touches) continue;
    (ev.allDay ? all : timed).push(ev);
  }
  const byStart = (a: DayEvent, b: DayEvent) => a.s.getTime() - b.s.getTime() || b.e.getTime() - a.e.getTime() || a.title.localeCompare(b.title);
  return { allDay: all.sort(byStart), timed: timed.sort(byStart) };
}

const minutes = (a: Date, b: Date): number => (b.getTime() - a.getTime()) / 60_000;

/** Where each timed event goes. Overlapping events share the width; the minimum block height is counted when deciding whether two events collide on screen. */
export function layoutDay(timed: readonly DayEvent[], from: Date, to: Date): Placed[] {
  const items = timed.map((ev) => {
    const s = ev.s < from ? from : ev.s;
    const e = ev.e > to ? to : ev.e;
    const top = minutes(from, s);
    const height = Math.max(minutes(s, e), MIN_BLOCK);
    return { ev, top, height, bottom: top + height, continuesBefore: ev.s < from, continuesAfter: ev.e > to, col: 0, cols: 1, span: 1 };
  }).sort((a, b) => a.top - b.top || b.height - a.height || a.ev.title.localeCompare(b.ev.title));

  // A cluster is a run of events that are connected by overlaps; columns are assigned within it.
  let i = 0;
  while (i < items.length) {
    let j = i;
    let reach = items[i]!.bottom;
    while (j + 1 < items.length && items[j + 1]!.top < reach) { j++; reach = Math.max(reach, items[j]!.bottom); }
    const cluster = items.slice(i, j + 1);
    const colEnds: number[] = [];
    for (const it of cluster) {
      let c = colEnds.findIndex((end) => end <= it.top);
      if (c < 0) { c = colEnds.length; colEnds.push(0); }
      colEnds[c] = it.bottom;
      it.col = c;
    }
    for (const it of cluster) {
      it.cols = colEnds.length;
      let span = 1;
      // Grow into the columns to the right while nothing there overlaps this event.
      while (it.col + span < colEnds.length && !cluster.some((o) => o !== it && o.col === it.col + span && o.top < it.bottom && it.top < o.bottom)) span++;
      it.span = span;
    }
    i = j + 1;
  }
  return items.map(({ ev, top, height, col, cols, span, continuesBefore, continuesAfter }) => ({ ev, top, height, col, cols, span, continuesBefore, continuesAfter }));
}

export interface Conflict {
  from: Date;
  to: Date;
  events: DayEvent[];
}

/**
 * Groups of events that really overlap in time (by their own start and end; back-to-back is not an overlap). Declined events do not count:
 * the owner is not going to them.
 */
export function findConflicts(timed: readonly DayEvent[]): Conflict[] {
  const live = timed.filter((e) => e.response !== 'declined' && e.e > e.s).sort((a, b) => a.s.getTime() - b.s.getTime() || a.e.getTime() - b.e.getTime());
  const out: Conflict[] = [];
  let group: DayEvent[] = [];
  let reach = 0;
  const flush = () => {
    if (group.length > 1) out.push({ from: new Date(Math.min(...group.map((g) => g.s.getTime()))), to: new Date(reach), events: group });
    group = [];
  };
  for (const ev of live) {
    if (group.length > 0 && ev.s.getTime() >= reach) flush();
    group.push(ev);
    reach = Math.max(reach, ev.e.getTime());
  }
  flush();
  return out;
}

/** Ids of every event that is part of a conflict, for marking their blocks. */
export const conflictIds = (conflicts: readonly Conflict[]): Set<string> => new Set(conflicts.flatMap((c) => c.events.map((e) => `${e.accountId}/${e.id}`)));
export const keyOf = (e: Pick<CalEvent, 'accountId' | 'id'>): string => `${e.accountId}/${e.id}`;

/** The hours to label down the side of the grid: each whole local hour of the day, with its distance from the start in minutes. */
export function hourMarks(from: Date, to: Date): { label: string; top: number }[] {
  const out: { label: string; top: number }[] = [];
  for (let h = 0; h < 25; h++) {
    const t = new Date(from.getFullYear(), from.getMonth(), from.getDate(), h, 0, 0, 0);
    if (t >= to) break;
    out.push({ label: t.toLocaleTimeString([], { hour: 'numeric' }), top: minutes(from, t) });
  }
  return out;
}

/** Minutes from the start of the day to now, or undefined when `now` is not within the day. */
export function nowOffset(now: Date, from: Date, to: Date): number | undefined {
  return now >= from && now < to ? minutes(from, now) : undefined;
}

/** Where the view should start scrolled: an hour before now when looking at today, else a little before the first event, else the working day. */
export function initialScrollMinutes(placed: readonly Placed[], now: Date, from: Date, to: Date): number {
  const n = nowOffset(now, from, to);
  const first = placed.length ? Math.min(...placed.map((p) => p.top)) : undefined;
  const target = n !== undefined ? Math.min(n, first ?? n) : first ?? 8 * 60;
  return Math.max(0, Math.floor((target - 60) / 30) * 30);
}

export const timeText = (d: Date): string => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** "10:00 – 10:30", "All day", or for an event that crosses midnight, the part it spends on other days. */
export function rangeText(ev: DayEvent): string {
  if (ev.allDay) {
    const days = Math.round(minutes(ev.s, ev.e) / 1440);
    return days > 1 ? `All day, ${days} days` : 'All day';
  }
  const sameDay = ev.s.toDateString() === ev.e.toDateString();
  return sameDay ? `${timeText(ev.s)} – ${timeText(ev.e)}` : `${ev.s.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${timeText(ev.s)} – ${ev.e.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${timeText(ev.e)}`;
}
