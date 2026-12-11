/** Notification endpoints (Module 15). Thin: storage and the quiet-hours rule live in @jarvis/notifications. */
import { validQuiet } from '@jarvis/notifications';
import { HttpError, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerNotifications(app: App, s: Services): void {
  const svc = () => {
    if (!s.notifications) throw new HttpError(503, 'notifications_unavailable', 'Notifications need the database.');
    return s.notifications;
  };

  /** The workspace the owner is in. Required: every list, count and mark-all is for one workspace (its own notices plus the ones that belong to none). */
  const wsId = (v: unknown): string => {
    if (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)) return v;
    throw new HttpError(400, 'bad_request', 'Say which workspace (workspaceId).');
  };

  app.get('/api/v1/notifications', async (ctx) => {
    const uid = await ownerId(s);
    const ws = wsId(ctx.query.get('workspaceId'));
    return { unread: await svc().unreadCount(uid, ws), items: await svc().list(uid, ws), quiet: await s.notificationSettings?.quiet(), calendarChanges: s.calendarWatch ? (await s.calendarWatch.read()).enabled : undefined };
  });
  /** Cheap, for the sidebar badge. */
  app.get('/api/v1/notifications/unread', async (ctx) => ({ unread: await svc().unreadCount(await ownerId(s), wsId(ctx.query.get('workspaceId'))) }));
  app.post('/api/v1/notifications/read', async (ctx) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const ids = b['ids'];
    await svc().markRead(await ownerId(s), ids === 'all' ? 'all' : Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [], wsId(b['workspaceId']));
    return { ok: true };
  });
  app.delete('/api/v1/notifications/:id', async (ctx) => { await svc().remove(await ownerId(s), ctx.params['id']!); });
  /** Tell me when my calendar changes: on or off. */
  app.put('/api/v1/notifications/calendar', async (ctx) => {
    const b = (ctx.body ?? {}) as { enabled?: unknown };
    if (typeof b.enabled !== 'boolean') throw new HttpError(400, 'bad_request', 'Say whether calendar changes should be announced (enabled: true or false).');
    if (!s.calendarWatch) throw new HttpError(503, 'notifications_unavailable', 'Calendar changes are not available.');
    await s.calendarWatch.setEnabled(b.enabled);
    return { enabled: b.enabled };
  });
  app.put('/api/v1/notifications/quiet', async (ctx) => {
    const b = (ctx.body ?? {}) as { enabled?: unknown; start?: unknown; end?: unknown };
    const q = { enabled: b.enabled as boolean, start: String(b.start ?? ''), end: String(b.end ?? '') };
    if (!validQuiet(q)) throw new HttpError(400, 'bad_request', 'Quiet hours need on/off and times like 22:00.');
    if (!s.notificationSettings) throw new HttpError(503, 'notifications_unavailable', 'Settings are not available.');
    return s.notificationSettings.saveQuiet(q);
  });
}
