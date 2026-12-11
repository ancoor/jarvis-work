/** Research endpoints (Module 11). Thin: fetching, citation checking and the report format live in @jarvis/research. */
import { ResearchError } from '@jarvis/research';
import { HttpError, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerResearch(app: App, s: Services): void {
  const research = () => {
    if (!s.research) throw new HttpError(503, 'research_unavailable', 'Research needs the database.');
    return s.research;
  };
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ResearchError) throw new HttpError(e.status, 'research_error', e.message);
      throw e;
    }
  };

  app.get('/api/v1/research', async () => guard(async () => ({ canSearch: await research().canSearchFor(await ownerId(s)), reports: await research().list(await ownerId(s)) })));
  app.post('/api/v1/research', async (ctx) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    if (typeof b['question'] !== 'string') throw new HttpError(400, 'bad_request', 'question is required.');
    const urls = Array.isArray(b['urls']) ? b['urls'].filter((u): u is string => typeof u === 'string') : [];
    return guard(async () => research().run(await ownerId(s), { question: b['question'] as string, urls }));
  });
  app.get('/api/v1/research/:id', async (ctx) => guard(async () => research().get(await ownerId(s), ctx.params['id']!)));
  app.delete('/api/v1/research/:id', async (ctx) => guard(async () => { await research().remove(await ownerId(s), ctx.params['id']!); }));
}
