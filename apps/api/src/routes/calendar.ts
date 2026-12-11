/**
 * Calendar day view: the events of each Google Calendar the active workspace may use, between two instants, as structured data for the
 * Today screen. Asked through the tool gateway like any calendar read, so it is audited and the workspace rules apply.
 */
import { eligibleAccounts, type CalendarEventData } from '@jarvis/tool-gateway';
import { HttpError, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

const MAX_SPAN_MS = 4 * 86_400_000;

export function registerCalendar(app: App, s: Services): void {
  app.get('/api/v1/calendar/day', async (ctx) => {
    const from = new Date(ctx.query.get('from') ?? '');
    const to = new Date(ctx.query.get('to') ?? '');
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) throw new HttpError(400, 'bad_request', 'Give a start and an end (from, to), the end after the start.');
    if (to.getTime() - from.getTime() > MAX_SPAN_MS) throw new HttpError(400, 'bad_request', 'Ask for at most four days at a time.');
    if (!s.gateway || !s.accounts) throw new HttpError(503, 'calendar_unavailable', 'The calendar is not set up.');

    const uid = await ownerId(s);
    const wsId = ctx.query.get('workspaceId') ?? undefined;
    const ws = wsId ? await s.store.workspace(uid, wsId) : (await s.store.workspaces(uid))[0];
    if (!ws) throw new HttpError(404, 'not_found', 'No such workspace.');
    const workspace = { id: ws.id, type: ws.type, localOnly: ws.localOnly };
    const connected = eligibleAccounts(await s.accounts.list(uid), 'google-calendar', workspace);

    const accounts: { id: string; label: string; kind: string; events: CalendarEventData[]; error?: string }[] = [];
    for (const a of connected) {
      const r = await s.gateway.execute({ toolId: 'calendar.list_events', workspace, accountId: a.id, args: { from: from.toISOString(), to: to.toISOString(), maxResults: 80 }, untrustedSources: [] });
      if (r.kind === 'ok') {
        const events = (r.data as { events?: CalendarEventData[] } | undefined)?.events ?? [];
        accounts.push({ id: a.id, label: a.label, kind: a.kind, events });
      } else {
        const error = r.kind === 'error' ? r.message : r.kind === 'denied' ? r.reason : 'Not available right now.';
        accounts.push({ id: a.id, label: a.label, kind: a.kind, events: [], error });
      }
    }
    return { connected: connected.length > 0, from: from.toISOString(), to: to.toISOString(), accounts };
  });
}
