/**
 * Google Calendar read tool (Phase 5, P5-10 groundwork): list upcoming events on the primary
 * calendar. Read-only (`calendar.readonly`), per chosen account, through the gateway. Output is
 * plain text for the caller to wrap as untrusted (event titles and notes come from other people).
 */
import type { IntegrationAccount, ToolDef } from './gateway.ts';
import type { ToolHost, ToolResult } from './execute.ts';

export const CALENDAR_TOOLS: ToolDef[] = [
  { id: 'calendar.list_events', app: 'google-calendar', name: 'List calendar events', level: 'read', external: true },
];

const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const DAY = 86_400_000;

interface CalEvent {
  id?: string; summary?: string; location?: string; description?: string; status?: string; eventType?: string; htmlLink?: string; hangoutLink?: string;
  start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string };
  attendees?: { email?: string; displayName?: string; self?: boolean; responseStatus?: string }[];
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
}

/** One event as a screen needs it. Times are ISO instants; an all-day event has plain dates (its end is the day after it finishes). */
export interface CalendarEventData {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  /** How many people were invited, counting the owner. */
  attendees: number;
  /** The owner's answer, when the event has guests. */
  response?: 'accepted' | 'tentative' | 'declined' | 'needsAction';
  /** Where to join an online meeting, and where to open the event in Google Calendar. Only https addresses. */
  meetUrl?: string;
  openUrl?: string;
}

const clean = (s: string | undefined, max: number): string => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function formatEvent(e: CalEvent): string {
  const start = e.start?.dateTime ?? e.start?.date ?? '?';
  const end = e.end?.dateTime ?? e.end?.date ?? '';
  const who = (e.attendees ?? []).slice(0, 5).map((a) => a.displayName ?? a.email ?? '').filter(Boolean).join(', ');
  return [
    `${start}${end ? ` to ${end}` : ''} | ${clean(e.summary, 120) || '(no title)'}`,
    e.location ? ` | at ${clean(e.location, 80)}` : '',
    who ? ` | with ${who}` : '',
    e.description ? ` | notes: ${clean(e.description, 200)}` : '',
  ].join('');
}

const https = (u: string | undefined): string | undefined => {
  if (!u) return undefined;
  try { const x = new URL(u); return x.protocol === 'https:' ? x.toString().slice(0, 500) : undefined; } catch { return undefined; }
};

/** The event for a screen, or undefined for one that should not be drawn (cancelled, or Google's all-day "working location" notes). */
export function toEventData(e: CalEvent): CalendarEventData | undefined {
  if (e.status === 'cancelled' || e.eventType === 'workingLocation') return undefined;
  const allDay = !e.start?.dateTime && !!e.start?.date;
  const start = e.start?.dateTime ?? e.start?.date;
  const end = e.end?.dateTime ?? e.end?.date ?? start;
  if (!start || !end) return undefined;
  const me = (e.attendees ?? []).find((a) => a.self);
  const response = me?.responseStatus;
  const video = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri;
  const meetUrl = https(e.hangoutLink) ?? https(video);
  const openUrl = https(e.htmlLink);
  return {
    id: String(e.id ?? `${start}-${clean(e.summary, 20)}`).slice(0, 200),
    title: clean(e.summary, 120) || '(no title)', start, end, allDay,
    ...(e.location ? { location: clean(e.location, 120) } : {}),
    attendees: (e.attendees ?? []).length,
    ...(response === 'accepted' || response === 'tentative' || response === 'declined' || response === 'needsAction' ? { response } : {}),
    ...(meetUrl ? { meetUrl } : {}), ...(openUrl ? { openUrl } : {}),
  };
}

/** An ISO instant from model-supplied text, or the fallback when it is missing or not a date. */
function instant(v: unknown, fallback: Date): string {
  if (typeof v === 'string') {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return fallback.toISOString();
}

export interface CalendarHostOptions {
  accessToken: (accountId: string) => Promise<string>;
  fetch?: typeof fetch;
  now?: () => Date;
}

export class CalendarHost implements ToolHost {
  readonly #o: CalendarHostOptions;

  constructor(options: CalendarHostOptions) {
    this.#o = options;
  }

  async call(tool: ToolDef, account: IntegrationAccount | undefined, args: Record<string, unknown>): Promise<ToolResult> {
    if (!account) return { content: 'Choose a Google Calendar account first.', isError: true };
    if (tool.id !== 'calendar.list_events') return { content: `Unknown calendar tool ${tool.id}.`, isError: true };
    try {
      const now = (this.#o.now ?? (() => new Date()))();
      const from = instant(args['from'], now);
      const to = instant(args['to'], new Date(new Date(from).getTime() + 7 * DAY));
      const max = Math.min(Math.max(Number(args['maxResults'] ?? 15) || 15, 1), 80);
      const q = new URLSearchParams({ timeMin: from, timeMax: to, maxResults: String(max), singleEvents: 'true', orderBy: 'startTime' });
      const token = await this.#o.accessToken(account.id);
      const res = await (this.#o.fetch ?? fetch)(`${API}?${q}`, { headers: { authorization: `Bearer ${token}` } });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; status?: string } };
        const why = [body.error?.status, body.error?.message].filter(Boolean).join(': ').slice(0, 300);
        const hint = res.status === 401 ? ' Sign in again from Connections.' : res.status === 403 ? ' Check that the Google Calendar API is enabled for your Google project and that you allowed read access when signing in.' : '';
        return { content: `Google Calendar refused the request (${res.status}${why ? `, ${why}` : ''}).${hint}`, isError: true };
      }
      const data = (await res.json()) as { items?: CalEvent[] };
      const events = (data.items ?? []).filter((e) => e.status !== 'cancelled');
      const structured = events.map(toEventData).filter((x): x is CalendarEventData => x !== undefined);
      return { content: events.length === 0 ? 'No events in that time range.' : events.map(formatEvent).join('\n'), data: { events: structured } };
    } catch (e) {
      return { content: e instanceof Error ? e.message : String(e), isError: true };
    }
  }
}
