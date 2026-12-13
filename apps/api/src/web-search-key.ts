/**
 * The owner's web search key, used by research and other web lookups: one per owner, stored encrypted like the other keys (the secrets table, linked
 * from web_search_settings). JARVIS_BRAVE_API_KEY keeps working as a fallback when no key was saved in Settings. The key is only
 * ever read to build one search request; no route returns it.
 */
import { EnvelopeSecretStore, type MasterKeyProvider } from '@jarvis/secrets';
import { PgSecretRepository, type Database } from '@jarvis/database';
import { HttpError } from './http.ts';

export interface WebSearchStatus {
  configured: boolean;
  /** Where the key in use comes from: saved in Settings, the environment fallback, or nowhere. */
  source: 'setting' | 'env' | 'none';
  provider: 'brave';
  setAt?: string;
}

export class WebSearchKey {
  readonly #db: Database;
  readonly #master: MasterKeyProvider;
  readonly #envKey: string | undefined;

  constructor(opts: { db: Database; master: MasterKeyProvider; envKey?: string | undefined }) {
    this.#db = opts.db;
    this.#master = opts.master;
    this.#envKey = opts.envKey?.trim() || undefined;
  }

  #store(tx: Parameters<Parameters<Database['withUser']>[1]>[0]): EnvelopeSecretStore {
    return new EnvelopeSecretStore({ masterKey: this.#master, repository: new PgSecretRepository(tx) });
  }

  async status(userId: string): Promise<WebSearchStatus> {
    const r = await this.#db.withUser({ userId }, (tx) => tx.query<{ set_at: Date }>('SELECT set_at FROM web_search_settings WHERE user_id = $1', [userId]));
    if (r.rows[0]) return { configured: true, source: 'setting', provider: 'brave', setAt: r.rows[0].set_at.toISOString() };
    return this.#envKey ? { configured: true, source: 'env', provider: 'brave' } : { configured: false, source: 'none', provider: 'brave' };
  }

  async set(userId: string, key: unknown): Promise<WebSearchStatus> {
    if (typeof key !== 'string') throw new HttpError(400, 'bad_key', 'Paste the search key.');
    const k = key.trim();
    if (k.length < 8 || k.length > 200 || /\s/.test(k) || /[\u0000-\u001f]/.test(k)) throw new HttpError(400, 'bad_key', 'That does not look like a search key.');
    await this.#db.withUser({ userId }, async (tx) => {
      const old = await tx.query<{ secret_id: string }>('SELECT secret_id FROM web_search_settings WHERE user_id = $1', [userId]);
      const store = this.#store(tx);
      const secretId = await store.put({ userId, kind: 'other', label: 'Web search key' }, k);
      await tx.query(
        "INSERT INTO web_search_settings (user_id, provider, secret_id) VALUES ($1,'brave',$2) ON CONFLICT (user_id) DO UPDATE SET secret_id = EXCLUDED.secret_id, set_at = now()",
        [userId, secretId],
      );
      if (old.rows[0]) await store.delete(old.rows[0].secret_id);
    });
    return this.status(userId);
  }

  async remove(userId: string): Promise<WebSearchStatus> {
    await this.#db.withUser({ userId }, async (tx) => {
      const old = await tx.query<{ secret_id: string }>('DELETE FROM web_search_settings WHERE user_id = $1 RETURNING secret_id', [userId]);
      if (old.rows[0]) await this.#store(tx).delete(old.rows[0].secret_id);
    });
    return this.status(userId);
  }

  /** The key to search with: the saved one, else the environment fallback, else undefined. */
  async key(userId: string): Promise<string | undefined> {
    const saved = await this.#db.withUser({ userId }, async (tx) => {
      const r = await tx.query<{ secret_id: string }>('SELECT secret_id FROM web_search_settings WHERE user_id = $1', [userId]);
      return r.rows[0] ? this.#store(tx).get(r.rows[0].secret_id, { userId }) : undefined;
    });
    return saved ?? this.#envKey;
  }
}
