/**
 * First-run database setup for an installed copy (docs/design/INSTALLER.md).
 *
 * The desktop shell starts the database container, then starts this API with JARVIS_PROVISION_ADMIN_URL
 * (the container's admin login) and JARVIS_APP_PASSWORD. Before serving, the API applies the migrations,
 * seeds the provider catalog and gives the RLS-bound `jarvis_app` role its login. Every step is
 * idempotent, so it runs on every start and a half-finished first run simply finishes next time.
 * The admin URL is used here only and never reaches the request-serving pool.
 */
import { join } from 'node:path';
import pg from 'pg';
import { applyMigrations, seedCatalogFromFile } from '@jarvis/database';
import { MIGRATION_SETS, MIGRATIONS_ROOT } from '@jarvis/database/migration-sets';
import { seedFeatures } from '@jarvis/database/seeds';

/** The password goes into a SQL literal (ALTER ROLE takes no parameters), so only plain hex is accepted. */
export function validAppPassword(p: string | undefined): p is string {
  return typeof p === 'string' && /^[0-9a-f]{16,128}$/.test(p);
}

export function alterRoleSql(password: string): string {
  if (!validAppPassword(password)) throw new Error('JARVIS_APP_PASSWORD must be 16-128 lowercase hex characters');
  return `ALTER ROLE jarvis_app WITH LOGIN PASSWORD '${password}'`;
}

export interface Provision { adminUrl: string; appPassword: string }

export function provisionFromEnv(env: NodeJS.ProcessEnv): Provision | undefined {
  const adminUrl = env['JARVIS_PROVISION_ADMIN_URL'];
  if (!adminUrl) return undefined;
  const appPassword = env['JARVIS_APP_PASSWORD'];
  if (!validAppPassword(appPassword)) throw new Error('JARVIS_APP_PASSWORD must be 16-128 lowercase hex characters');
  return { adminUrl, appPassword };
}

export async function provision(p: Provision, log: (m: string) => void = () => {}): Promise<void> {
  const client = new pg.Client({ connectionString: p.adminUrl });
  await client.connect();
  try {
    const done = await applyMigrations(client, MIGRATION_SETS, log);
    log(done.length ? `migrations applied: ${done.join(', ')}` : 'migrations up to date');
    await seedCatalogFromFile(client, join(MIGRATIONS_ROOT, '..', 'seed', 'provider-catalog.json'));
    await seedFeatures(client);
    await client.query(alterRoleSql(p.appPassword));
  } finally {
    await client.end();
  }
}
