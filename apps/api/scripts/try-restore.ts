/**
 * Manual end-to-end check of the guided restore against the dev database in Docker:
 *   node --experimental-strip-types apps/api/scripts/try-restore.ts
 * Backs up, restores into a new database, refuses a second restore over it, then drops it.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { MemoryMasterKeyProvider } from '@jarvis/secrets';
import { backupKeyFrom, formatRecoveryKey } from '@jarvis/backup';
import { BackupManager, restoreBackup } from '../src/backup-wiring.ts';

const master = randomBytes(32);
const dest = await mkdtemp(join(tmpdir(), 'jarvis-backup-'));
const dataDir = await mkdtemp(join(tmpdir(), 'jarvis-data-'));
const m = new BackupManager({ dataDir, master: new MemoryMasterKeyProvider(master), user: 'postgres', db: 'jarvis', container: 'jarvis-postgres-1' });
await m.save({ destination: dest });
const b = await m.backUp();
const recoveryKey = formatRecoveryKey(backupKeyFrom(master));
const opts = { destination: dest, name: b.name, recoveryKey, targetDb: 'jarvis_restore_try', blobDir: join(dataDir, 'restored-blobs'), user: 'postgres', container: 'jarvis-postgres-1' };
try {
  console.log('restored', await restoreBackup(opts));
  await restoreBackup(opts).then(() => console.log('FAIL: second restore was allowed'), (e: Error) => console.log('second restore refused:', e.message));
  await restoreBackup({ ...opts, targetDb: 'jarvis_restore_try2', recoveryKey: formatRecoveryKey(backupKeyFrom(randomBytes(32))) }).then(() => console.log('FAIL: wrong key accepted'), (e: Error) => console.log('wrong key refused:', e.message));
} finally {
  spawnSync('docker', ['exec', 'jarvis-postgres-1', 'psql', '-U', 'postgres', '-c', 'DROP DATABASE IF EXISTS jarvis_restore_try']);
  spawnSync('docker', ['exec', 'jarvis-postgres-1', 'psql', '-U', 'postgres', '-c', 'DROP DATABASE IF EXISTS jarvis_restore_try2']);
}
