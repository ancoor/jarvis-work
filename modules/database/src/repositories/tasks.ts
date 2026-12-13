/** Postgres adapter for the @jarvis/tasks TaskRepo port (Phase 5, P5-09). RLS-scoped per call. */
import type { NewTask, Task, TaskFilter, TaskPatch, TaskRepo } from '@jarvis/tasks';
import type { Database } from '../session.ts';
import type { Queryable } from '../queryable.ts';

interface Row {
  id: string; title: string; notes: string | null; status: Task['status']; priority: Task['priority'];
  due_at: Date | null; recurrence: Task['recurrence']; source: Task['source']; confirmed: boolean;
  workspace_id: string | null; completed_at: Date | null; created_at: Date;
  source_ref: string | null; dev_task_id: string | null; category: Task['category'] | null; repo_id: string | null;
  completed_how: Task['completedHow'] | null; completed_note: string | null; completed_link: string | null;
}
const COLS = 'id, title, notes, status, priority, due_at, recurrence, source, confirmed, workspace_id, completed_at, created_at, source_ref, dev_task_id, category, repo_id, completed_how, completed_note, completed_link';
const map = (r: Row): Task => ({
  id: r.id, title: r.title, status: r.status, priority: r.priority, recurrence: r.recurrence, source: r.source,
  confirmed: r.confirmed, createdAt: r.created_at.toISOString(),
  ...(r.notes ? { notes: r.notes } : {}),
  ...(r.due_at ? { dueAt: r.due_at.toISOString() } : {}),
  ...(r.workspace_id ? { workspaceId: r.workspace_id } : {}),
  ...(r.completed_at ? { completedAt: r.completed_at.toISOString() } : {}),
  ...(r.source_ref ? { sourceRef: r.source_ref } : {}),
  ...(r.dev_task_id ? { devTaskId: r.dev_task_id } : {}),
  ...(r.category ? { category: r.category } : {}),
  ...(r.repo_id ? { repoId: r.repo_id } : {}),
  ...(r.completed_how ? { completedHow: r.completed_how } : {}),
  ...(r.completed_note ? { completedNote: r.completed_note } : {}),
  ...(r.completed_link ? { completedLink: r.completed_link } : {}),
});

const COLUMN: Record<string, string> = {
  title: 'title', notes: 'notes', status: 'status', priority: 'priority', dueAt: 'due_at',
  recurrence: 'recurrence', confirmed: 'confirmed', workspaceId: 'workspace_id', completedAt: 'completed_at', devTaskId: 'dev_task_id', category: 'category', repoId: 'repo_id',
  completedHow: 'completed_how', completedNote: 'completed_note', completedLink: 'completed_link',
};

export class TaskRepository {
  readonly #q: Queryable;
  constructor(q: Queryable) {
    this.#q = q;
  }

  async list(userId: string, f: TaskFilter): Promise<Task[]> {
    const where = ['user_id = $1'];
    const vals: unknown[] = [userId];
    const add = (sql: string, v: unknown) => { vals.push(v); where.push(sql.replace('?', `$${vals.length}`)); };
    if (f.status) add('status = ?', f.status);
    if (f.workspaceId) { if (f.orUnassigned) { vals.push(f.workspaceId); where.push(`(workspace_id = $${vals.length} OR workspace_id IS NULL)`); } else add('workspace_id = ?', f.workspaceId); }
    if (f.dueBefore) add('due_at <= ?', f.dueBefore);
    if (f.confirmed !== undefined) add('confirmed = ?', f.confirmed);
    const r = await this.#q.query<Row>(
      `SELECT ${COLS} FROM tasks WHERE ${where.join(' AND ')} ORDER BY status DESC, due_at NULLS LAST, created_at`, vals);
    return r.rows.map(map);
  }

  async get(userId: string, id: string): Promise<Task | undefined> {
    const r = await this.#q.query<Row>(`SELECT ${COLS} FROM tasks WHERE user_id = $1 AND id = $2`, [userId, id]);
    return r.rows[0] ? map(r.rows[0]) : undefined;
  }

  async insert(userId: string, t: NewTask): Promise<string> {
    const r = await this.#q.query<{ id: string }>(
      'INSERT INTO tasks (user_id, workspace_id, title, notes, status, priority, due_at, recurrence, source, confirmed, source_ref, category, repo_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id',
      [userId, t.workspaceId ?? null, t.title, t.notes ?? null, t.status, t.priority, t.dueAt ?? null, t.recurrence, t.source, t.confirmed, t.sourceRef ?? null, t.category ?? null, t.repoId ?? null]);
    return r.rows[0]!.id;
  }

  async update(userId: string, id: string, p: TaskPatch): Promise<boolean> {
    const sets: string[] = [];
    const vals: unknown[] = [userId, id];
    for (const [k, v] of Object.entries(p)) {
      const col = COLUMN[k];
      if (!col || v === undefined) continue;
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    }
    if (sets.length === 0) return (await this.get(userId, id)) !== undefined;
    const r = await this.#q.query(`UPDATE tasks SET ${sets.join(', ')} WHERE user_id = $1 AND id = $2 RETURNING id`, vals);
    return r.rows.length > 0;
  }

  async hasSourceRef(userId: string, ref: string): Promise<boolean> {
    const r = await this.#q.query('SELECT 1 FROM tasks WHERE user_id = $1 AND source_ref = $2 UNION ALL SELECT 1 FROM task_dismissed WHERE user_id = $1 AND source_ref = $2', [userId, ref]);
    return r.rows.length > 0;
  }

  async dismissSource(userId: string, ref: string): Promise<void> {
    await this.#q.query('INSERT INTO task_dismissed (user_id, source_ref) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, ref]);
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const r = await this.#q.query('DELETE FROM tasks WHERE user_id = $1 AND id = $2 RETURNING id', [userId, id]);
    return r.rows.length > 0;
  }
}

export function scopedTaskRepo(db: Database): TaskRepo {
  return {
    list: (u, f) => db.withUser({ userId: u }, (tx) => new TaskRepository(tx).list(u, f)),
    get: (u, id) => db.withUser({ userId: u }, (tx) => new TaskRepository(tx).get(u, id)),
    insert: (u, t) => db.withUser({ userId: u }, (tx) => new TaskRepository(tx).insert(u, t)),
    update: (u, id, p) => db.withUser({ userId: u }, (tx) => new TaskRepository(tx).update(u, id, p)),
    remove: (u, id) => db.withUser({ userId: u }, (tx) => new TaskRepository(tx).remove(u, id)),
    hasSourceRef: (u, ref) => db.withUser({ userId: u }, (tx) => new TaskRepository(tx).hasSourceRef(u, ref)),
    dismissSource: (u, ref) => db.withUser({ userId: u }, (tx) => new TaskRepository(tx).dismissSource(u, ref)),
  };
}
