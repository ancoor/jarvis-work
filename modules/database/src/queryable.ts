/**
 * The smallest database interface the repositories need. `pg.Pool`,
 * `pg.PoolClient` and `pg.Client` all satisfy it structurally, and tests
 * can supply a fake. No ORM: SQL is explicit, reviewable and RLS-aware.
 */
export interface QueryResultLike<R> {
  rows: R[];
  rowCount: number | null;
}

export interface Queryable {
  query<R = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<QueryResultLike<R>>;
}

export interface PoolLike extends Queryable {
  connect(): Promise<Queryable & { release(err?: unknown): void }>;
}
