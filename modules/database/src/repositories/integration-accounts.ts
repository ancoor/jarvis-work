/**
 * Postgres adapter for the tool-gateway AccountRepo port (Phase 5). RLS-scoped:
 * `scopedAccountRepo` runs each call in a transaction bound to the user.
 */
import type { AccountPatch, AccountRepo, IntegrationAccount } from '@jarvis/tool-gateway';
import type { Database } from '../session.ts';
import type { Queryable } from '../queryable.ts';

interface Row {
  id: string; app: string; label: string; kind: 'work' | 'personal'; enabled: boolean;
  status: 'needs_sign_in' | 'connected' | 'error'; workspace_ids: string[] | null; external_account: string | null;
}
const map = (r: Row): IntegrationAccount => ({
  id: r.id, app: r.app, label: r.label, kind: r.kind, enabled: r.enabled, status: r.status,
  ...(r.workspace_ids ? { workspaceIds: r.workspace_ids } : {}),
  ...(r.external_account ? { externalAccount: r.external_account } : {}),
});

export class IntegrationAccountRepository {
  readonly #q: Queryable;
  constructor(q: Queryable) {
    this.#q = q;
  }

  async list(userId: string): Promise<IntegrationAccount[]> {
    const r = await this.#q.query<Row>('SELECT id, app, label, kind, enabled, status, workspace_ids, external_account FROM integration_accounts WHERE user_id = $1 ORDER BY app, lower(label)', [userId]);
    return r.rows.map(map);
  }

  async insert(userId: string, a: Omit<IntegrationAccount, 'id'>): Promise<string> {
    const r = await this.#q.query<{ id: string }>(
      'INSERT INTO integration_accounts (user_id, app, label, kind, enabled, status, workspace_ids) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [userId, a.app, a.label, a.kind, a.enabled, a.status ?? 'needs_sign_in', a.workspaceIds ?? null],
    );
    return r.rows[0]!.id;
  }

  async update(userId: string, id: string, p: AccountPatch): Promise<boolean> {
    const sets: string[] = [];
    const vals: unknown[] = [userId, id];
    const add = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (p.label !== undefined) add('label', p.label);
    if (p.enabled !== undefined) add('enabled', p.enabled);
    if (p.kind !== undefined) add('kind', p.kind);
    if (p.status !== undefined) add('status', p.status);
    if (p.workspaceIds !== undefined) add('workspace_ids', p.workspaceIds);
    if (p.externalAccount !== undefined) add('external_account', p.externalAccount);
    if (sets.length === 0) {
      const r = await this.#q.query('SELECT 1 FROM integration_accounts WHERE user_id = $1 AND id = $2', [userId, id]);
      return r.rows.length > 0;
    }
    const r = await this.#q.query(`UPDATE integration_accounts SET ${sets.join(', ')} WHERE user_id = $1 AND id = $2 RETURNING id`, vals);
    return r.rows.length > 0;
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const r = await this.#q.query('DELETE FROM integration_accounts WHERE user_id = $1 AND id = $2 RETURNING id', [userId, id]);
    return r.rows.length > 0;
  }
}

export function scopedAccountRepo(db: Database): AccountRepo {
  return {
    list: (userId) => db.withUser({ userId }, (tx) => new IntegrationAccountRepository(tx).list(userId)),
    insert: (userId, a) => db.withUser({ userId }, (tx) => new IntegrationAccountRepository(tx).insert(userId, a)),
    update: (userId, id, patch) => db.withUser({ userId }, (tx) => new IntegrationAccountRepository(tx).update(userId, id, patch)),
    remove: (userId, id) => db.withUser({ userId }, (tx) => new IntegrationAccountRepository(tx).remove(userId, id)),
  };
}
