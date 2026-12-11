import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../src/session.ts';
import type { PoolLike, Queryable } from '../src/queryable.ts';

function fakePool() {
  const log: { text: string; params?: readonly unknown[] }[] = [];
  let released = 0;
  const client: Queryable & { release(): void } = {
    async query(text, params) { log.push(params ? { text, params } : { text }); if (text === 'FAIL') throw new Error('boom'); return { rows: [], rowCount: 0 }; },
    release() { released++; },
  };
  const pool: PoolLike = {
    async query(text, params) { log.push(params ? { text, params } : { text }); return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
  };
  return { pool, log, released: () => released };
}

describe('Database.withUser', () => {
  it('binds the user id transaction-locally before any statement and commits', async () => {
    const { pool, log, released } = fakePool();
    const db = new Database(pool);
    const out = await db.withUser({ userId: 'u-1' }, async (tx) => { await tx.query('SELECT 1'); return 42; });
    assert.equal(out, 42);
    assert.deepEqual(log.map((l) => l.text), ['BEGIN', "SELECT set_config('jarvis.current_user_id', $1, true)", 'SELECT 1', 'COMMIT']);
    assert.deepEqual(log[1]!.params, ['u-1']);
    assert.equal(released(), 1);
  });

  it('rolls back and releases on failure', async () => {
    const { pool, log, released } = fakePool();
    const db = new Database(pool);
    await assert.rejects(db.withUser({ userId: 'u-1' }, async (tx) => { await tx.query('FAIL'); }), /boom/);
    assert.equal(log.at(-1)!.text, 'ROLLBACK');
    assert.equal(released(), 1);
  });

  it('withoutUser runs directly on the pool with no session context', async () => {
    const { pool, log } = fakePool();
    const db = new Database(pool);
    await db.withoutUser(async (q) => q.query('SELECT provider_id FROM provider_catalog'));
    assert.deepEqual(log.map((l) => l.text), ['SELECT provider_id FROM provider_catalog']);
  });
});
