/**
 * Apply pending migrations.
 *   JARVIS_PG_ADMIN_URL=postgres://... node --experimental-strip-types scripts/migrate.ts
 * Migrations create extensions and roles, so they run as the admin
 * (JARVIS_PG_ADMIN_URL), falling back to JARVIS_DATABASE_URL. The API itself
 * connects as the RLS-bound jarvis_app role.
 */
import { join } from 'node:path';
import pg from 'pg';
import { applyMigrations } from '../src/migrate.ts';
import { MIGRATIONS_ROOT, MIGRATION_SETS } from '../src/migration-sets.ts';
import { seedFeatures } from './seeds.list.ts';
import { seedCatalogFromFile } from '../src/seed-catalog.ts';

const url = process.env['JARVIS_PG_ADMIN_URL'] ?? process.env['JARVIS_DATABASE_URL'];
if (!url) {
  console.error('Set JARVIS_PG_ADMIN_URL (or JARVIS_DATABASE_URL)');
  process.exit(1);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const done = await applyMigrations(client, MIGRATION_SETS, (m) => console.log(m));
  console.log(done.length ? `applied: ${done.join(', ')}` : 'up to date');
  const seeded = await seedCatalogFromFile(client, join(MIGRATIONS_ROOT, '..', 'seed', 'provider-catalog.json'));
  console.log(`catalog: ${seeded} providers`);
  await seedFeatures(client);
} finally {
  await client.end();
}
