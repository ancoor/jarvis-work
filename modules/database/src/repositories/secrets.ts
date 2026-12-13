import type { SecretRecord, SecretRepository } from '@jarvis/secrets';
import type { Queryable } from '../queryable.ts';

interface Row {
  id: string; user_id: string; kind: SecretRecord['kind']; label: string; version: number; algorithm: 'aes-256-gcm';
  master_key_id: string; wrapped_key: string; ciphertext: string; created_at: Date; updated_at: Date;
}

const toRecord = (r: Row): SecretRecord => ({
  id: r.id, userId: r.user_id, kind: r.kind, label: r.label, version: r.version, algorithm: r.algorithm,
  masterKeyId: r.master_key_id, wrappedKey: r.wrapped_key, ciphertext: r.ciphertext,
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});

const COLS = 'id, user_id, kind, label, version, algorithm, master_key_id, wrapped_key, ciphertext, created_at, updated_at';

/** Postgres-backed SecretRepository; the table holds only envelope-encrypted records. */
export class PgSecretRepository implements SecretRepository {
  readonly #q: Queryable;
  constructor(q: Queryable) { this.#q = q; }

  async insert(r: SecretRecord): Promise<void> {
    await this.#q.query(
      `INSERT INTO secrets (id, user_id, kind, label, version, algorithm, master_key_id, wrapped_key, ciphertext, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [r.id, r.userId, r.kind, r.label, r.version, r.algorithm, r.masterKeyId, r.wrappedKey, r.ciphertext, r.createdAt, r.updatedAt],
    );
  }
  async update(r: SecretRecord): Promise<void> {
    await this.#q.query(
      `UPDATE secrets SET version = $2, master_key_id = $3, wrapped_key = $4, ciphertext = $5, updated_at = $6 WHERE id = $1`,
      [r.id, r.version, r.masterKeyId, r.wrappedKey, r.ciphertext, r.updatedAt],
    );
  }
  async get(id: string): Promise<SecretRecord | undefined> {
    const r = await this.#q.query<Row>(`SELECT ${COLS} FROM secrets WHERE id = $1`, [id]);
    return r.rows[0] ? toRecord(r.rows[0]) : undefined;
  }
  async delete(id: string): Promise<void> {
    await this.#q.query('DELETE FROM secrets WHERE id = $1', [id]);
  }
  async listByUser(userId: string): Promise<SecretRecord[]> {
    return (await this.#q.query<Row>(`SELECT ${COLS} FROM secrets WHERE user_id = $1 ORDER BY created_at`, [userId])).rows.map(toRecord);
  }
  async listAll(): Promise<SecretRecord[]> {
    return (await this.#q.query<Row>(`SELECT ${COLS} FROM secrets ORDER BY created_at`)).rows.map(toRecord);
  }
}
