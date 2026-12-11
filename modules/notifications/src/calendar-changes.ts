/**
 * Calendar change detection: compares what a calendar looked like at the last check with what it looks like now, and says what changed
 * in the future: a new event, one moved or renamed, a new place or guest list, one cancelled. Pure, so it is easy to test; the watcher
 * that fetches the events and raises the notifications is in the API app.
 */

export interface WatchedEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string | undefined;
  attendees: number;
}

/** What one account's calendar looked like, over the window that was asked for. */
export interface CalendarSnapshot {
  /** The window that was asked for (ISO instants). */
  from: string;
  to: string;
  /** True when the list was cut off by the size limit, so a missing event may only be beyond the cut. */
  truncated: boolean;
  events: Record<string, WatchedEvent>;
}

export type ChangeKind = 'added' | 'cancelled' | 'moved' | 'renamed' | 'place' | 'guests';

export interface EventChange {
  /** Everything that changed about this one event. */
  kinds: ChangeKind[];
  event: WatchedEvent;
  /** What it was, for anything but a new event. */
  before?: WatchedEvent;
}

const ms = (iso: string): number => Date.parse(iso);

/** Two instants are the same moment (the text may differ in the offset it is written with). */
const sameMoment = (a: string, b: string): boolean => (Number.isFinite(ms(a)) && Number.isFinite(ms(b)) ? ms(a) === ms(b) : a === b);

export function snapshotOf(from: Date, to: Date, events: readonly WatchedEvent[], truncated: boolean): CalendarSnapshot {
  const map: Record<string, WatchedEvent> = {};
  for (const e of events) map[e.id] = e;
  return { from: from.toISOString(), to: to.toISOString(), truncated, events: map };
}

/**
 * What changed between two checks. The first check (no earlier snapshot) only sets the baseline, so connecting a calendar never floods
 * the owner. Only events that have not finished yet count, and an event is "new" or "cancelled" only inside the stretch both checks looked at.
 */
export function diffCalendar(prev: CalendarSnapshot | undefined, next: CalendarSnapshot, now: Date): EventChange[] {
  if (!prev) return [];
  const t = now.getTime();
  const overlapEnd = Math.min(ms(prev.to), ms(next.to));
  const out: EventChange[] = [];

  for (const e of Object.values(next.events)) {
    if (ms(e.end) <= t) continue;
    const before = prev.events[e.id];
    if (!before) {
      // A new event, not one that only came into view because the window moved forward.
      if (ms(e.start) < overlapEnd) out.push({ kinds: ['added'], event: e });
      continue;
    }
    const kinds: ChangeKind[] = [];
    if (!sameMoment(before.start, e.start) || !sameMoment(before.end, e.end)) kinds.push('moved');
    if (before.title !== e.title) kinds.push('renamed');
    if ((before.location ?? '') !== (e.location ?? '')) kinds.push('place');
    if (before.attendees !== e.attendees) kinds.push('guests');
    if (kinds.length > 0) out.push({ kinds, event: e, before });
  }

  // Gone from the list: cancelled (or removed). Not when the list was cut off, and not when it only ended or left the window.
  if (!next.truncated) {
    for (const before of Object.values(prev.events)) {
      if (next.events[before.id]) continue;
      if (ms(before.end) <= t) continue;
      if (ms(before.start) >= overlapEnd) continue;
      out.push({ kinds: ['cancelled'], event: before, before });
    }
  }
  return out;
}

export interface Described { title: string; body: string }

const fmt = (iso: string, allDay: boolean, timeZone: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  // An all-day date is a plain date: show it as that day, whatever the zone.
  if (allDay) return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(d);
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone }).format(d);
};

/** The notification for one changed event, in plain words. */
export function describeChange(c: EventChange, calendarLabel: string, timeZone: string): Described {
  const e = c.event;
  const when = fmt(e.start, e.allDay, timeZone);
  const where = calendarLabel ? ` (${calendarLabel})` : '';
  if (c.kinds[0] === 'added') return { title: `New in your calendar: ${e.title}`, body: `${when}${e.location ? ` at ${e.location}` : ''}${where}` };
  if (c.kinds[0] === 'cancelled') return { title: `Cancelled: ${e.title}`, body: `It was ${fmt(e.start, e.allDay, timeZone)}${where}.` };
  const b = c.before!;
  const lines: string[] = [];
  if (c.kinds.includes('moved')) lines.push(`Now ${when}; it was ${fmt(b.start, b.allDay, timeZone)}.`);
  if (c.kinds.includes('renamed')) lines.push(`It was called "${b.title}".`);
  if (c.kinds.includes('place')) lines.push(e.location ? `Place: ${e.location}${b.location ? ` (was ${b.location})` : ''}.` : 'The place was removed.');
  if (c.kinds.includes('guests')) lines.push(`Guests: ${e.attendees} (was ${b.attendees}).`);
  const head = c.kinds.includes('moved') ? 'Moved' : c.kinds.includes('renamed') ? 'Renamed' : c.kinds.includes('place') ? 'New place' : 'Guest list changed';
  return { title: `${head}: ${e.title}`, body: `${lines.join(' ')}${where}`.trim() };
}

/** A short fingerprint of what the event looks like now, so the same change is announced once however often it is seen. */
export function changeKey(accountId: string, c: EventChange): string {
  const e = c.event;
  const sig = `${c.kinds.join('+')}|${e.title}|${e.start}|${e.end}|${e.location ?? ''}|${e.attendees}`;
  let h = 0;
  for (let i = 0; i < sig.length; i++) h = (h * 31 + sig.charCodeAt(i)) | 0;
  return `cal:${accountId}:${e.id}:${(h >>> 0).toString(36)}`;
}
