/**
 * The vertical axis of the day view, compressed: only the hours that have events are drawn, and a long empty stretch between
 * meetings becomes a slim "Free 11 am – 6 pm" marker. Inside a drawn stretch time is proportional (so overlaps still look right).
 * Pure functions of the placed events, so the screen only has to ask "where is this minute?".
 */
import { timeText, type DayEvent, type Placed } from './calendar-layout.ts';

export const PX_PER_HOUR = 56;
export const PX_PER_MIN = PX_PER_HOUR / 60;
/** Height of the "Free …" marker that stands in for a long empty stretch. */
export const GAP_PX = 28;
/** An empty stretch of at least this many minutes is collapsed; shorter ones stay as drawn hours so the day keeps its rhythm. */
export const COLLAPSE_AT_MIN = 120;
export const MIN_EVENT_PX = 28;
const GAP_LINE_INSET = 3;
/** How close (in pixels) an hour label may be to the current-time pill before it is left out. */
export const LABEL_CLEARANCE_PX = 14;

export interface AxisSegment {
  kind: 'busy' | 'gap';
  startMin: number;
  endMin: number;
  offsetPx: number;
  px: number;
}

export interface Axis {
  segments: AxisSegment[];
  totalPx: number;
}

/**
 * Segments of the day. Each event's range is widened to whole hours (never padded beyond that); ranges that overlap, touch, or are
 * less than two hours apart become one drawn stretch; what lies between stretches is a collapsed gap. With `full` the whole day is one
 * drawn stretch. Undefined when there is nothing to draw.
 */
export function buildAxis(placed: readonly Placed[], dayMinutes: number, opts: { full?: boolean } = {}): Axis | undefined {
  if (opts.full) return { segments: [{ kind: 'busy', startMin: 0, endMin: dayMinutes, offsetPx: 0, px: dayMinutes * PX_PER_MIN }], totalPx: dayMinutes * PX_PER_MIN };
  if (placed.length === 0) return undefined;

  const ranges = placed
    .map((p) => {
      const start = Math.max(0, Math.floor(p.top / 60) * 60);
      const end = Math.min(dayMinutes, Math.max(start + 60, Math.ceil((p.top + p.height) / 60) * 60));
      return { start, end };
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: { start: number; end: number }[] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < COLLAPSE_AT_MIN) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }

  const segments: AxisSegment[] = [];
  let offset = 0;
  merged.forEach((m, i) => {
    const prev = merged[i - 1];
    if (prev) {
      segments.push({ kind: 'gap', startMin: prev.end, endMin: m.start, offsetPx: offset, px: GAP_PX });
      offset += GAP_PX;
    }
    const px = (m.end - m.start) * PX_PER_MIN;
    segments.push({ kind: 'busy', startMin: m.start, endMin: m.end, offsetPx: offset, px });
    offset += px;
  });
  return { segments, totalPx: offset };
}

/** Where a minute of the day is on the axis. Inside a collapsed gap it is spread across the marker; outside the axis it is clamped to the ends. */
export function toPx(axis: Axis, minute: number): number {
  const first = axis.segments[0]!;
  if (minute <= first.startMin) return 0;
  for (const s of axis.segments) {
    if (minute < s.endMin) {
      const frac = (minute - s.startMin) / (s.endMin - s.startMin);
      return s.offsetPx + frac * s.px;
    }
  }
  return axis.totalPx;
}

/** The pixel height of an event block: its real span, never less than the minimum that can be read and clicked. */
export const blockPx = (axis: Axis, top: number, bottom: number): number => Math.max(toPx(axis, bottom) - toPx(axis, top), MIN_EVENT_PX);

/** Hour lines to draw: only those inside a drawn stretch, with where they fall. */
export function axisMarks(axis: Axis, marks: readonly { label: string; top: number }[], avoidPx?: number): { label: string; px: number }[] {
  return marks
    .filter((m) => axis.segments.some((s) => s.kind === 'busy' && m.top >= s.startMin && m.top < s.endMin))
    .map((m) => ({ label: m.label, px: toPx(axis, m.top) }))
    // The hour label that would sit under the current-time pill is left out, so the pill reads on its own.
    .filter((m) => avoidPx === undefined || Math.abs(m.px - avoidPx) >= LABEL_CLEARANCE_PX);
}

export interface NowMark {
  px: number;
  /** Set when now falls in a collapsed gap: the line crosses the "Free" marker. */
  inGap: AxisSegment | undefined;
}

/** The current-time line, or undefined when now is before the first drawn hour or after the last (nothing to point at). */
export function nowMark(axis: Axis, nowMin: number): NowMark | undefined {
  const first = axis.segments[0]!;
  const last = axis.segments[axis.segments.length - 1]!;
  if (nowMin < first.startMin || nowMin > last.endMin) return undefined;
  const seg = axis.segments.find((s) => nowMin >= s.startMin && nowMin < s.endMin);
  if (seg?.kind === 'gap') {
    // The marker's text sits in the middle, so the line rides its upper or lower edge, whichever now is nearer.
    const upper = (nowMin - seg.startMin) / (seg.endMin - seg.startMin) < 0.5;
    return { px: seg.offsetPx + (upper ? GAP_LINE_INSET : GAP_PX - GAP_LINE_INSET), inGap: seg };
  }
  return { px: toPx(axis, nowMin), inGap: undefined };
}

const hourText = (d: Date): string => (d.getMinutes() === 0 ? d.toLocaleTimeString([], { hour: 'numeric' }) : timeText(d));

/** "Free until 6 pm · 7 h": how long the empty stretch is and when it ends. */
export function gapLabel(seg: Pick<AxisSegment, 'startMin' | 'endMin'>, dayStart: Date, nowMin?: number): string {
  const end = new Date(dayStart.getTime() + seg.endMin * 60_000);
  // While now is inside the gap it says how much of it is left, which is what matters.
  if (nowMin !== undefined && nowMin >= seg.startMin && nowMin < seg.endMin) return `Free until ${hourText(end)} · ${minutesText(seg.endMin - nowMin)} left`;
  const hours = (seg.endMin - seg.startMin) / 60;
  return `Free until ${hourText(end)} · ${Number.isInteger(hours) ? hours : hours.toFixed(1)} h`;
}

/** "25 min", "3 h", "3 h 50 min". */
export function minutesText(m: number): string {
  const total = Math.max(1, Math.round(m));
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60);
  const r = total % 60;
  return r === 0 ? `${h} h` : `${h} h ${r} min`;
}

const attended = (timed: readonly DayEvent[]): DayEvent[] => timed.filter((e) => e.response !== 'declined' && e.e > e.s).sort((a, b) => a.s.getTime() - b.s.getTime());

/** How long the day is booked, counting overlapping meetings once. */
export function bookedMinutes(timed: readonly DayEvent[]): number {
  let total = 0;
  let reach = 0;
  for (const e of attended(timed)) {
    const s = Math.max(e.s.getTime(), reach);
    if (e.e.getTime() > s) total += (e.e.getTime() - s) / 60_000;
    reach = Math.max(reach, e.e.getTime());
  }
  return Math.round(total);
}

export interface DayStatus {
  /** now: a meeting is on; next: one is coming; done: none left today; plain: another day; none: nothing scheduled. */
  tone: 'now' | 'next' | 'done' | 'plain' | 'none';
  /** The one sentence for the status chip. */
  text: string;
  /** "3 meetings · 3 h booked". */
  detail: string;
}

/**
 * What the day is doing, in one sentence and one count. Declined events are not meetings the owner attends. Pass `now` only when looking
 * at today; for another day the chip is just the count and what is booked.
 */
export function dayStatus(timed: readonly DayEvent[], now: Date | undefined): DayStatus {
  const mine = attended(timed);
  if (mine.length === 0) return { tone: 'none', text: '', detail: '' };
  const detail = `${mine.length} meeting${mine.length === 1 ? '' : 's'} · ${minutesText(bookedMinutes(timed))} booked`;
  if (!now) return { tone: 'plain', text: detail, detail: '' };
  const current = mine.find((e) => e.s <= now && now < e.e);
  if (current) return { tone: 'now', text: `Now: ${current.title}, ${minutesText((current.e.getTime() - now.getTime()) / 60_000)} left`, detail };
  const next = mine.find((e) => e.s > now);
  if (!next) return { tone: 'done', text: 'All done for today', detail };
  return { tone: 'next', text: `Next: ${next.title} in ${minutesText((next.s.getTime() - now.getTime()) / 60_000)}`, detail };
}

export type EventState = 'past' | 'live' | 'future';

/** Whether a meeting is over, on now, or still to come. */
export const eventState = (e: Pick<DayEvent, 's' | 'e'>, now: Date): EventState => (e.e <= now ? 'past' : e.s <= now ? 'live' : 'future');

/** The next meeting still to start today (the one to point at), if any. */
export function nextEvent(timed: readonly DayEvent[], now: Date): DayEvent | undefined {
  return attended(timed).find((e) => e.s > now);
}

/** How far through the booked part of the day we are, 0 to 1: from the first meeting's start to the last one's end. Undefined with no meetings. */
export function dayProgress(timed: readonly DayEvent[], now: Date): number | undefined {
  const mine = attended(timed);
  if (mine.length === 0) return undefined;
  const start = mine[0]!.s.getTime();
  const end = Math.max(...mine.map((e) => e.e.getTime()));
  if (end <= start) return undefined;
  return Math.min(1, Math.max(0, (now.getTime() - start) / (end - start)));
}

/** How far through a meeting that is on now, 0 to 1. */
export const liveFraction = (e: Pick<DayEvent, 's' | 'e'>, now: Date): number => Math.min(1, Math.max(0, (now.getTime() - e.s.getTime()) / (e.e.getTime() - e.s.getTime() || 1)));

/** How many meetings are still to come or on right now today: not finished, not declined, not all-day. */
export function meetingsLeft(timed: readonly DayEvent[], now: Date): number {
  return attended(timed).filter((e) => e.e > now).length;
}
