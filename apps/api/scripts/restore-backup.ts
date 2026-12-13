/**
 * Restore a JARVIS backup into a new database (a new install, or a recovery after losing the old computer).
 *
 *   node --experimental-strip-types apps/api/scripts/restore-backup.ts \
 *     --folder E:\JARVIS-backups --recovery-key xxxxxxxx-xxxxxxxx-... --db jarvis_restored --blobs .\data\blobs
 *
 * Options: --name <file.jbk> (default: the newest in the folder), --user postgres, --container jarvis-postgres-1.
 * It never restores over an existing database. Afterwards, point DATABASE_URL at the new database and
 * set the master key (the recovery key protects the backup file; the app's own master key is separate and
 * is stored in your OS keychain, so secrets such as API keys must be entered again on a new computer).
 */
import { BackupService, backupKeyFrom, parseRecoveryKey } from '@jarvis/backup';
import { restoreBackup } from '../src/backup-wiring.ts';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ''), process.argv[i + 1] ?? '');
const need = (k: string): string => {
  const v = args.get(k);
  if (!v) { console.error(`Missing --${k}. See the comment at the top of this file.`); process.exit(2); }
  return v;
};

const folder = need('folder');
const recoveryKey = need('recovery-key');
let name = args.get('name');
if (!name) {
  const key = backupKeyFrom(parseRecoveryKey(recoveryKey));
  const list = await new BackupService({ dumpDatabase: async () => Buffer.alloc(0), testRestore: async () => ({ tables: 0 }), key: async () => key }).list(folder);
  name = list[0]?.name;
  if (!name) { console.error(`No backups found in ${folder}.`); process.exit(1); }
}

try {
  const r = await restoreBackup({ destination: folder, name, recoveryKey, targetDb: need('db'), blobDir: need('blobs'), user: args.get('user') ?? 'postgres', container: args.get('container') ?? 'jarvis-postgres-1' });
  console.log(`Restored ${name} into database ${r.targetDb}: ${r.tables} tables, ${r.blobs} files copied to ${args.get('blobs')}.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
