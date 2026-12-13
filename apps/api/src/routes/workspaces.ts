import type { Workspace } from '@jarvis/database';
import { expect, HttpError, requireString, type App } from '../http.ts';
import { workspaceTypes } from '../features.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

/** The kinds of workspace the owner can create: the core ones, plus any a feature plug-in adds. */
const TYPES = workspaceTypes();

export function registerWorkspaces(app: App, s: Services): void {
  app.get('/api/v1/workspaces', async () => s.store.workspaces(await ownerId(s)));

  app.post('/api/v1/workspaces', async (ctx, res) => {
    const uid = await ownerId(s);
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const name = requireString(b['name'], 'name');
    const type = b['type'] ?? 'custom';
    expect(typeof type === 'string' && (TYPES as readonly string[]).includes(type), `type must be one of ${TYPES.join('|')}`);
    const localOnly = b['localOnly'] === true;
    const id = await s.store.createWorkspace(uid, { name, type: type as Workspace['type'], localOnly });
    res.status(201);
    return { id };
  });

  app.get('/api/v1/workspaces/:id', async (ctx) => {
    const w = await s.store.workspace(await ownerId(s), ctx.params['id']!);
    if (!w) throw new HttpError(404, 'not_found');
    return w;
  });

  app.get('/api/v1/workspaces/:id/conversations', async (ctx) => s.store.conversations(await ownerId(s), ctx.params['id']!));
}
