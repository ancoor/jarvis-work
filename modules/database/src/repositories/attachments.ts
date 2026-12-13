/** Postgres adapter for the @jarvis/tasks AttachmentRepo port. RLS-scoped per call. */
import type { AttachmentMeta, AttachmentRepo, StoredAttachment } from '@jarvis/tasks';
import type { Database } from '../session.ts';

interface Row { id: string; task_id: string | null; name: string; mime: string; size_bytes: number; created_at: Date }
interface DataRow extends Row { data: Buffer }

const META = 'id, task_id, name, mime, size_bytes, created_at';
const UUID = /^[0-9a-f-]{36}$/i;

const toMeta = (r: Row): AttachmentMeta => ({
  id: r.id, name: r.name, mime: r.mime, size: r.size_bytes, ...(r.task_id ? { taskId: r.task_id } : {}), createdAt: r.created_at.toISOString(),
});

export function scopedAttachmentRepo(db: Database): AttachmentRepo {
  return {
    add: (u, a) => db.withUser({ userId: u }, async (tx) => {
      if (a.taskId && !UUID.test(a.taskId)) throw new Error('No such task.');
      const r = await tx.query<Row>(
        `INSERT INTO attachments (user_id, task_id, name, mime, size_bytes, data) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${META}`,
        [u, a.taskId ?? null, a.name, a.mime, a.data.byteLength, Buffer.from(a.data)]);
      return toMeta(r.rows[0]!);
    }),
    list: (u, taskId) => db.withUser({ userId: u }, async (tx) => {
      if (taskId && !UUID.test(taskId)) return [];
      const r = taskId
        ? await tx.query<Row>(`SELECT ${META} FROM attachments WHERE user_id = $1 AND task_id = $2 ORDER BY created_at, id`, [u, taskId])
        : await tx.query<Row>(`SELECT ${META} FROM attachments WHERE user_id = $1 AND task_id IS NULL ORDER BY created_at, id`, [u]);
      return r.rows.map(toMeta);
    }),
    get: (u, id): Promise<StoredAttachment | undefined> => db.withUser({ userId: u }, async (tx) => {
      if (!UUID.test(id)) return undefined;
      const r = await tx.query<DataRow>(`SELECT ${META}, data FROM attachments WHERE user_id = $1 AND id = $2`, [u, id]);
      const row = r.rows[0];
      return row ? { ...toMeta(row), data: new Uint8Array(row.data) } : undefined;
    }),
    remove: (u, id) => db.withUser({ userId: u }, async (tx) => {
      if (!UUID.test(id)) return false;
      const r = await tx.query(`DELETE FROM attachments WHERE user_id = $1 AND id = $2`, [u, id]);
      return (r.rowCount ?? 0) > 0;
    }),
    purgeStaged: (u, olderThan) => db.withUser({ userId: u }, async (tx) => {
      await tx.query(`DELETE FROM attachments WHERE user_id = $1 AND task_id IS NULL AND created_at < $2`, [u, olderThan]);
    }),
  };
}
