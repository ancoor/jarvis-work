/**
 * Screenshots: upload one image at a time (so a request stays small), list a task's, fetch one back to show it, and remove one.
 * With a task id an image belongs to that task; without one it is staged for a coding task started from the Develop screen.
 */
import { AttachmentError } from '@jarvis/tasks';
import { HttpError, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerAttachments(app: App, s: Services): void {
  const svc = () => {
    if (!s.attachments) throw new HttpError(503, 'attachments_unavailable', 'Screenshots need the database.');
    return s.attachments;
  };
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AttachmentError) throw new HttpError(e.status, 'attachment_error', e.message);
      throw e;
    }
  };

  app.post('/api/v1/attachments', async (ctx, res) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const meta = await guard(async () => svc().add(await ownerId(s), { name: b['name'], dataBase64: b['dataBase64'], taskId: b['taskId'] }));
    res.status(201);
    return meta;
  });
  app.get('/api/v1/attachments', async (ctx) => guard(async () => svc().list(await ownerId(s), ctx.query.get('taskId') ?? undefined)));
  /** One image, as a data address the screen can show directly. */
  app.get('/api/v1/attachments/:id', async (ctx) => guard(async () => {
    const a = await svc().get(await ownerId(s), ctx.params['id']!);
    return { id: a.id, name: a.name, mime: a.mime, size: a.size, dataUrl: `data:${a.mime};base64,${Buffer.from(a.data).toString('base64')}` };
  }));
  app.delete('/api/v1/attachments/:id', async (ctx) => { await guard(async () => svc().remove(await ownerId(s), ctx.params['id']!)); return { ok: true }; });
}
