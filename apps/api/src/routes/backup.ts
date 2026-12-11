/**
 * Backup endpoints (spec Module 21). Thin: the work is in @jarvis/backup and BackupManager.
 * The recovery key is only returned from its own endpoint, on request, never in the status.
 */
import { BackupError, formatRecoveryKey } from '@jarvis/backup';
import { HttpError, type App } from '../http.ts';
import type { Services } from '../services.ts';

export function registerBackup(app: App, s: Services): void {
  const mgr = () => {
    if (!s.backup) throw new HttpError(503, 'backup_unavailable', 'Backup needs the database and its key.');
    return s.backup;
  };
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e instanceof BackupError) throw new HttpError(400, 'backup_error', e.message);
      throw new HttpError(500, 'backup_failed', e instanceof Error ? e.message : String(e));
    }
  };

  app.get('/api/v1/backup', async () => guard(async () => {
    const settings = await mgr().settings();
    return { settings, backups: settings.destination ? await mgr().service.list(settings.destination) : [] };
  }));

  app.put('/api/v1/backup/settings', async (ctx) => guard(async () => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const patch: { destination?: string; automatic?: boolean } = {};
    if (typeof b['destination'] === 'string') {
      const d = b['destination'].trim();
      if (!d) throw new HttpError(400, 'bad_request', 'Choose a folder for your backups.');
      patch.destination = d;
    }
    if (typeof b['automatic'] === 'boolean') patch.automatic = b['automatic'];
    return mgr().save(patch);
  }));

  app.post('/api/v1/backup/run', async () => guard(async () => mgr().backUp()));
  app.post('/api/v1/backup/verify', async (ctx) => guard(async () => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    return mgr().verifyNewest(typeof b['name'] === 'string' ? b['name'] : undefined);
  }));
  app.get('/api/v1/backup/recovery-key', async () => guard(async () => ({ key: formatRecoveryKey(await mgr().recoveryKey()) })));

  app.post('/api/v1/backup/export', async () => guard(async () => {
    if (!s.exportSource) throw new HttpError(503, 'backup_unavailable', 'Export needs the database.');
    return mgr().exportAll(await s.exportSource());
  }));
}
