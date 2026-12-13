/** How the owner left the app: which workspace was open, so the next start opens there. */
import { HttpError, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerUi(app: App, s: Services): void {
  app.get('/api/v1/ui/workspace', async () => {
    const id = await s.uiState?.activeWorkspace();
    if (!id) return { id: null };
    // Only a workspace that still exists counts.
    const ws = await s.store.workspace(await ownerId(s), id);
    return { id: ws ? id : null };
  });

  app.put('/api/v1/ui/workspace', async (ctx) => {
    if (!s.uiState) throw new HttpError(503, 'ui_unavailable', 'Not available.');
    const id = String(((ctx.body ?? {}) as Record<string, unknown>)['id'] ?? '');
    if (!(await s.store.workspace(await ownerId(s), id))) throw new HttpError(404, 'not_found', 'No such workspace.');
    await s.uiState.setActiveWorkspace(id);
    return { id };
  });
}
