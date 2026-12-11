/**
 * Request-scoped database sessions. Every unit of work runs inside a
 * transaction that first sets `jarvis.current_user_id`, so the row-level
 * security policies in migration 0001 apply to every statement (Part 18 seam 2).
 */
import type { PoolLike, Queryable } from './queryable.ts';

export interface SessionContext {
  userId: string;
}

export class Database {
  readonly #pool: PoolLike;

  constructor(pool: PoolLike) {
    this.#pool = pool;
  }

  /**
   * Run `fn` in a transaction scoped to `ctx.userId`. The user id is bound with
   * set_config(..., true) so it lives only for this transaction and can never
   * leak to another request sharing the pooled connection.
   */
  async withUser<T>(ctx: SessionContext, fn: (tx: Queryable) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('jarvis.current_user_id', $1, true)", [ctx.userId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch { /* connection may be gone */ }
      throw e;
    } finally {
      client.release();
    }
  }

  /** Statements that need no user scope (catalog reads, migrations). */
  async withoutUser<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    return fn(this.#pool);
  }
}
