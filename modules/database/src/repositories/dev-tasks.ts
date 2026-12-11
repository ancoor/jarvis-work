/** Postgres adapter for the dev-workforce DevRepo port (Module 09). RLS-scoped per call. */
import type { DevRepo, DevTask } from '@jarvis/dev-workforce';
import type { Database } from '../session.ts';

interface Row {
  id: string; number: number; repo_path: string; title: string; instructions: string; status: DevTask['status']; phase: DevTask['phase'];
  branch: string; base_ref: string; base_branch: string; worktree_path: string; check_commands: string[]; result: DevTask['result'];
  error: string | null; created_at: Date; updated_at: Date;
}

const COLS = 'id, number, repo_path, title, instructions, status, phase, branch, base_ref, base_branch, worktree_path, check_commands, result, error, created_at, updated_at';

const toTask = (r: Row): DevTask => ({
  id: r.id, number: r.number, repoPath: r.repo_path, title: r.title, instructions: r.instructions, status: r.status, phase: r.phase, branch: r.branch, baseRef: r.base_ref,
  baseBranch: r.base_branch, worktreePath: r.worktree_path, checkCommands: r.check_commands, result: r.result, ...(r.error ? { error: r.error } : {}),
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});

export function scopedDevRepo(db: Database): DevRepo {
  return {
    create: (u, t) => db.withUser({ userId: u }, async (tx) => {
      // One owner's numbers are handed out one at a time, so two jobs created together never get the same number.
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`dev_tasks:${u}`]);
      const r = await tx.query<Row>(
        `INSERT INTO dev_tasks (user_id, number, repo_path, title, instructions, status, phase, branch, base_ref, base_branch, worktree_path, check_commands, result)
         VALUES ($1, (SELECT COALESCE(MAX(number), 0) + 1 FROM dev_tasks WHERE user_id = $1), $2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING ${COLS}`,
        [u, t.repoPath, t.title, t.instructions, t.status, t.phase, t.branch, t.baseRef, t.baseBranch, t.worktreePath, JSON.stringify(t.checkCommands), JSON.stringify(t.result)]);
      return toTask(r.rows[0]!);
    }),
    get: (u, id) => db.withUser({ userId: u }, async (tx) => {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
      const r = await tx.query<Row>(`SELECT ${COLS} FROM dev_tasks WHERE user_id = $1 AND id = $2`, [u, id]);
      return r.rows[0] ? toTask(r.rows[0]) : undefined;
    }),
    list: (u) => db.withUser({ userId: u }, async (tx) => {
      const r = await tx.query<Row>(`SELECT ${COLS} FROM dev_tasks WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`, [u]);
      return r.rows.map(toTask);
    }),
    byNumber: (u, n) => db.withUser({ userId: u }, async (tx) => {
      const r = await tx.query<Row>(`SELECT ${COLS} FROM dev_tasks WHERE user_id = $1 AND number = $2`, [u, n]);
      return r.rows[0] ? toTask(r.rows[0]) : undefined;
    }),
    update: (u, id, p) => db.withUser({ userId: u }, async (tx) => {
      const sets: string[] = [];
      const params: unknown[] = [u, id];
      const add = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
      if (p.status !== undefined) add('status', p.status);
      if (p.phase !== undefined) add('phase', p.phase);
      if (p.result !== undefined) add('result', JSON.stringify(p.result));
      if (p.error !== undefined) add('error', p.error);
      if (sets.length === 0) return;
      await tx.query(`UPDATE dev_tasks SET ${sets.join(', ')} WHERE user_id = $1 AND id = $2`, params);
    }),
  };
}
