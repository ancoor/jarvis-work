/** Postgres adapter for the notifications NoticeRepo port (Module 15). RLS-scoped per call. */
import type { Notice, NoticeRepo } from '@jarvis/notifications';
import type { Database } from '../session.ts';

interface Row { id: string; kind: Notice['kind']; title: string; body: string | null; screen: string | null; silent: boolean; created_at: Date; read_at: Date | null; workspace_id: string | null }
const COLS = 'id, kind, title, body, screen, silent, created_at, read_at, workspace_id';
const toNotice = (r: Row): Notice => ({
  id: r.id, kind: r.kind, title: r.title, silent: r.silent, createdAt: r.created_at.toISOString(),
  ...(r.body ? { body: r.body } : {}), ...(r.screen ? { screen: r.screen } : {}), ...(r.workspace_id ? { workspaceId: r.workspace_id } : {}), ...(r.read_at ? { readAt: r.read_at.toISOString() } : {}),
});
/** What a workspace shows ($2 is its id): its own notices and the ones that belong to no workspace. */
const VISIBLE = '(workspace_id = $2::uuid OR workspace_id IS NULL)';
const isId = (s: string): boolean => /^[0-9a-f-]{36}$/i.test(s);

export function scopedNoticeRepo(db: Database): NoticeRepo {
  return {
    insert: (u, n) => db.withUser({ userId: u }, async (tx) => {
      const r = await tx.query<Row>(
        `INSERT INTO notifications (user_id, kind, title, body, screen, dedupe_key, silent, workspace_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING ${COLS}`,
        [u, n.kind, n.title, n.body ?? null, n.screen ?? null, n.dedupeKey, !!n.silent, n.workspaceId && isId(n.workspaceId) ? n.workspaceId : null]);
      return r.rows[0] ? toNotice(r.rows[0]) : undefined;
    }),
    list: (u, ws, limit) => db.withUser({ userId: u }, async (tx) => (await tx.query<Row>(`SELECT ${COLS} FROM notifications WHERE user_id = $1 AND ${VISIBLE} ORDER BY created_at DESC, id DESC LIMIT $3`, [u, ws, limit])).rows.map(toNotice)),
    unreadCount: (u, ws) => db.withUser({ userId: u }, async (tx) => Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM notifications WHERE user_id = $1 AND ${VISIBLE} AND read_at IS NULL`, [u, ws])).rows[0]!.n)),
    markRead: (u, ids, ws) => db.withUser({ userId: u }, async (tx) => {
      if (ids === 'all') await tx.query(`UPDATE notifications SET read_at = now() WHERE user_id = $1 AND ${VISIBLE} AND read_at IS NULL`, [u, ws]);
      else await tx.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND id = ANY($2::uuid[])', [u, ids.filter(isId)]);
    }),
    remove: (u, id) => db.withUser({ userId: u }, async (tx) => { if (isId(id)) await tx.query('DELETE FROM notifications WHERE user_id = $1 AND id = $2', [u, id]); }),
    prune: (u, olderThan) => db.withUser({ userId: u }, async (tx) => (await tx.query('DELETE FROM notifications WHERE user_id = $1 AND read_at IS NOT NULL AND created_at < $2', [u, olderThan])).rowCount ?? 0),
  };
}
