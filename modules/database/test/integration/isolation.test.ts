/**
 * Part 18 seam 7: two synthetic users; a query that leaks across them fails.
 * Needs a real PostgreSQL. Skipped unless JARVIS_TEST_DATABASE_URL is set.
 *
 *   createdb jarvis_test
 *   JARVIS_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/jarvis_test pnpm --filter @jarvis/database test:integration
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { EnvelopeSecretStore, MemoryMasterKeyProvider } from '@jarvis/secrets';
import { Database } from '../../src/session.ts';
import { applyMigrations } from '../../src/migrate.ts';
import { UserRepository, WorkspaceRepository, ConversationRepository } from '../../src/repositories/core.ts';
import { ProviderConnectionRepository } from '../../src/repositories/provider-connections.ts';
import { PgSecretRepository } from '../../src/repositories/secrets.ts';
import { MIGRATION_SETS } from '../../src/migration-sets.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];

describe('user isolation (integration)', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let pg: typeof import('pg');
  let admin: InstanceType<typeof import('pg').Client>;
  let appPool: InstanceType<typeof import('pg').Pool>;
  let db: Database;
  let alice: string;
  let bob: string;

  before(async () => {
    pg = await import('pg');
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    const dir = MIGRATION_SETS;
    await applyMigrations(admin, dir);
    await admin.query("INSERT INTO provider_catalog (provider_id, display_name, adapter) VALUES ('google-gemini', 'Gemini', 'gemini')");

    // The app connects as a role subject to RLS. Create a login role for the test.
    await admin.query("DROP ROLE IF EXISTS jarvis_test_app; CREATE ROLE jarvis_test_app LOGIN PASSWORD 'test' IN ROLE jarvis_app;");
    const u = new URL(url!);
    u.username = 'jarvis_test_app';
    u.password = 'test';
    appPool = new pg.Pool({ connectionString: u.toString() });
    db = new Database(appPool);

    const users = new UserRepository();
    alice = await users.createOwner(admin, { displayName: 'Alice' });
    bob = await users.createOwner(admin, { displayName: 'Bob' });
  });

  after(async () => {
    await appPool?.end();
    await admin?.end();
  });

  it('each user sees only their own workspaces, connections, conversations and secrets', async () => {
    const ws = new WorkspaceRepository();
    const conns = new ProviderConnectionRepository();
    const convs = new ConversationRepository();

    const aWs = await db.withUser({ userId: alice }, (tx) => ws.create(tx, alice, { name: 'Personal', type: 'personal' }));
    const bWs = await db.withUser({ userId: bob }, (tx) => ws.create(tx, bob, { name: 'Personal', type: 'personal' }));
    await db.withUser({ userId: alice }, (tx) => conns.create(tx, alice, { providerId: 'google-gemini', label: 'A', connectionType: 'api', locality: 'cloud_provider', billing: 'free' }));
    await db.withUser({ userId: alice }, (tx) => convs.create(tx, alice, { workspaceId: aWs, title: 'secret plans' }));

    const bobSeesWs = await db.withUser({ userId: bob }, (tx) => ws.list(tx));
    assert.deepEqual(bobSeesWs.map((w) => w.id), [bWs]);
    const bobSeesConns = await db.withUser({ userId: bob }, (tx) => conns.listForRouting(tx));
    assert.deepEqual(bobSeesConns, []);
    const bobSeesConvs = await db.withUser({ userId: bob }, (tx) => convs.list(tx, aWs));
    assert.deepEqual(bobSeesConvs, []);
    const bobDirect = await db.withUser({ userId: bob }, (tx) => tx.query('SELECT id FROM conversations'));
    assert.equal(bobDirect.rows.length, 0);
  });

  it('a user cannot insert rows for another user even with the id in hand', async () => {
    const ws = new WorkspaceRepository();
    await assert.rejects(
      db.withUser({ userId: bob }, (tx) => ws.create(tx, alice, { name: 'Forged' })),
      /row-level security/i,
    );
  });

  it('RLS applies with no session context at all (nothing visible)', async () => {
    const r = await appPool.query('SELECT count(*)::int AS n FROM workspaces');
    assert.equal(r.rows[0].n, 0);
  });

  it('first-run bootstrap works for the RLS-bound app role (find + create owner)', async () => {
    // The API never connects as a superuser, so setup must work through RLS.
    const users = new UserRepository();
    const owner = await db.withoutUser((q) => users.findOwner(q));
    assert.equal(owner?.id, alice, 'the first user is the owner, visible before any session scope');

    const carol = await db.withoutUser((q) => users.createOwner(q, { displayName: 'Carol', timeZone: 'Asia/Kolkata' }));
    const settings = await db.withUser({ userId: carol }, (tx) => tx.query<{ user_id: string }>('SELECT user_id FROM ai_settings'));
    assert.deepEqual(settings.rows.map((r) => r.user_id), [carol], 'owner gets default AI settings');
    // Still isolated: the bootstrap path does not open the users table to sessions.
    const seenByBob = await db.withUser({ userId: bob }, (tx) => tx.query<{ id: string }>('SELECT id FROM users'));
    assert.deepEqual(seenByBob.rows.map((r) => r.id), [bob]);
  });

  it('secrets stay isolated and encrypted at rest', async () => {
    const master = new MemoryMasterKeyProvider(randomBytes(32));
    const id = await db.withUser({ userId: alice }, async (tx) => {
      const store = new EnvelopeSecretStore({ masterKey: master, repository: new PgSecretRepository(tx) });
      return store.put({ userId: alice, kind: 'provider_api_key', label: 'Gemini A' }, 'AIza-PLAINTEXT');
    });
    const raw = await admin.query('SELECT ciphertext, wrapped_key FROM secrets WHERE id = $1', [id]);
    assert.ok(!JSON.stringify(raw.rows[0]).includes('PLAINTEXT'));
    const bobSees = await db.withUser({ userId: bob }, (tx) => new PgSecretRepository(tx).get(id));
    assert.equal(bobSees, undefined);
    const back = await db.withUser({ userId: alice }, async (tx) => new EnvelopeSecretStore({ masterKey: master, repository: new PgSecretRepository(tx) }).get(id));
    assert.equal(back, 'AIza-PLAINTEXT');
  });
});
