/** Message scan endpoints (Slack and Gmail): turn the scanner on or off, choose sources, set how often, and scan now. Thin: the work is in @jarvis/inbox. */
import { HttpError, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerInbox(app: App, s: Services): void {
  const need = () => {
    if (!s.slackScan || !s.slackScanner) throw new HttpError(503, 'inbox_unavailable', 'The Slack scan needs the database.');
    return { settings: s.slackScan, scanner: s.slackScanner };
  };

  app.get('/api/v1/inbox/scan', async () => {
    const { settings, scanner } = need();
    const cur = await settings.read();
    return { enabled: cur.enabled, sources: cur.sources, everyMinutes: cur.everyMinutes, filters: cur.filters, lastRun: cur.lastRun ?? null, running: scanner.running };
  });

  app.put('/api/v1/inbox/scan', async (ctx) => {
    const { settings, scanner } = need();
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    try {
      const cur = await settings.configure({
        ...(typeof b['enabled'] === 'boolean' ? { enabled: b['enabled'] } : {}),
        ...(typeof b['everyMinutes'] === 'number' ? { everyMinutes: b['everyMinutes'] } : {}),
        ...(b['filters'] && typeof b['filters'] === 'object' ? { filters: b['filters'] as Record<string, never> } : {}),
        ...(b['sources'] && typeof b['sources'] === 'object' ? { sources: b['sources'] as { slack?: boolean; gmail?: boolean } } : {}),
      });
      return { enabled: cur.enabled, sources: cur.sources, everyMinutes: cur.everyMinutes, filters: cur.filters, lastRun: cur.lastRun ?? null, running: scanner.running };
    } catch (e) {
      throw new HttpError(400, 'bad_request', e instanceof Error ? e.message : String(e));
    }
  });

  /** Start over: the next scan reads the last four days again. Nothing already filed is duplicated. */
  app.post('/api/v1/inbox/scan/reset', async () => {
    await need().settings.reset();
    return { ok: true };
  });

  /** Scan now, even if the schedule is off: the owner asked for it. */
  app.post('/api/v1/inbox/scan/now', async () => {
    const { settings, scanner } = need();
    const result = await scanner.run(await ownerId(s));
    await settings.recordRun(result);
    return result;
  });
}
