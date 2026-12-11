/**
 * The owner's saved web search key (Settings > Models): status, save, remove. Research and the other web lookups use it;
 * the key itself is never returned (see web-search-key.ts).
 */
import { HttpError, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerWebSearch(app: App, s: Services): void {
  const key = () => {
    if (!s.webSearchKey) throw new HttpError(503, 'web_search_unavailable', 'The web search key needs the database.');
    return s.webSearchKey;
  };
  const body = (ctx: { body?: unknown }): Record<string, unknown> => (ctx.body ?? {}) as Record<string, unknown>;
  app.get('/api/v1/settings/web-search', async () => key().status(await ownerId(s)));
  app.put('/api/v1/settings/web-search', async (ctx) => key().set(await ownerId(s), body(ctx)['key']));
  app.delete('/api/v1/settings/web-search', async () => key().remove(await ownerId(s)));
}
