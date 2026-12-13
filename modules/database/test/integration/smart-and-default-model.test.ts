/**
 * Migration 0007: 'smart' is a selectable mode (ADR-0009), and a connection
 * can name the default model Auto uses on it. Real PostgreSQL.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { applyMigrations } from '../../src/migrate.ts';
import { AiSettingsRepository, UserRepository } from '../../src/repositories/core.ts';
import { ProviderConnectionRepository } from '../../src/repositories/provider-connections.ts';
import { MIGRATION_SETS } from '../../src/migration-sets.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const dir = MIGRATION_SETS;

describe('migration 0007: smart mode + per-connection default model', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let pg: typeof import('pg');
  let admin: InstanceType<typeof import('pg').Client>;
  let owner: string;

  before(async () => {
    pg = await import('pg');
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await applyMigrations(admin, dir);
    await admin.query(`INSERT INTO provider_catalog (provider_id, display_name, adapter) VALUES ('llamacpp', 'Ollama', 'llamacpp')`);
    owner = await new UserRepository().createOwner(admin, { displayName: 'Owner' });
  });

  after(async () => { await admin?.end(); });

  it('stores smart as the global mode', async () => {
    const settings = new AiSettingsRepository();
    await settings.update(admin, owner, { globalMode: 'smart' });
    assert.equal((await settings.get(admin, owner)).globalMode, 'smart');
  });

  it('a connection carries its default model to routing', async () => {
    const conns = new ProviderConnectionRepository();
    const id = (await admin.query(
      `INSERT INTO provider_connections (user_id, provider_id, label, connection_type, locality, billing) VALUES ($1, 'llamacpp', 'Local', 'local_endpoint', 'local_machine', 'self_hosted') RETURNING id`, [owner],
    )).rows[0].id as string;
    assert.equal((await conns.listForRouting(admin))[0]!.preferredModelId, undefined);
    await conns.setPreferredModel(admin, id, 'qwen3:4b-instruct');
    assert.equal((await conns.listForRouting(admin))[0]!.preferredModelId, 'qwen3:4b-instruct');
    await conns.setPreferredModel(admin, id, null);
    assert.equal((await conns.listForRouting(admin))[0]!.preferredModelId, undefined);
  });
});
