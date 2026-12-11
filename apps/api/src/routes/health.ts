import type { App } from '../http.ts';
import type { Services } from '../services.ts';

export function registerHealth(app: App, s: Services): void {
  app.get('/api/v1/health', async () => ({ ok: true, version: '0.1.0', setup: (await s.store.owner()) !== undefined }));
}
