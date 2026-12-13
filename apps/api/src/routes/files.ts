/**
 * File endpoints (spec Module 16). Upload accepts base64 bytes in JSON (fine for
 * a localhost single-user app); the original is preserved and the text is parsed,
 * chunked, embedded and indexed for hybrid search. All routes are owner-scoped
 * and workspace-checked. Absent when no parse sidecar / local embedder is wired.
 */
import { HttpError, requireString, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerFiles(app: App, s: Services): void {
  const files = () => {
    if (!s.files) throw new HttpError(503, 'files_unavailable', 'File support needs a local parser and embedder, which are not configured.');
    return s.files;
  };

  // Upload: { filename, mediaType, dataBase64 }
  app.post('/api/v1/workspaces/:wsId/files', async (ctx, res) => {
    const uid = await ownerId(s);
    const workspaceId = ctx.params['wsId']!;
    if (!(await s.store.workspace(uid, workspaceId))) throw new HttpError(404, 'workspace_not_found');
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const filename = requireString(b['filename'], 'filename');
    const mediaType = requireString(b['mediaType'], 'mediaType');
    const dataBase64 = requireString(b['dataBase64'], 'dataBase64');
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(Buffer.from(dataBase64, 'base64'));
    } catch {
      throw new HttpError(400, 'invalid_base64');
    }
    if (bytes.byteLength === 0) throw new HttpError(400, 'empty_file');
    const result = await files().ingest({ userId: uid, workspaceId, filename, mediaType, bytes });
    res.status(201);
    return result;
  });

  app.get('/api/v1/workspaces/:wsId/files', async (ctx) => {
    const uid = await ownerId(s);
    return files().listFiles(uid, ctx.params['wsId']!);
  });

  app.get('/api/v1/workspaces/:wsId/files/search', async (ctx) => {
    const uid = await ownerId(s);
    const query = requireString(ctx.query.get('q') ?? undefined, 'q');
    const limitRaw = ctx.query.get('limit');
    const limit = limitRaw ? Math.min(50, Math.max(1, Number(limitRaw))) : undefined;
    return files().search({ userId: uid, workspaceId: ctx.params['wsId']!, query, ...(limit ? { limit } : {}) });
  });

  // Download the preserved original as base64 (the webview decodes it).
  app.get('/api/v1/files/:id/content', async (ctx) => {
    const uid = await ownerId(s);
    const bytes = await files().getOriginal(uid, ctx.params['id']!);
    if (!bytes) throw new HttpError(404, 'not_found');
    return { dataBase64: Buffer.from(bytes).toString('base64') };
  });

  app.delete('/api/v1/files/:id', async (ctx) => {
    const uid = await ownerId(s);
    await files().delete(uid, ctx.params['id']!);
    return { ok: true };
  });
}
