// `pnpm db:up` / `pnpm db:down`: docker compose with the repo's .env (so
// JARVIS_PG_PORT applies) when it exists. Plain node so it runs the same in
// cmd.exe, PowerShell and sh; a shell `$(...)` in package.json breaks on Windows.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const action = process.argv[2];
const tail = { up: ['up', '-d', '--wait'], down: ['down'] }[action];
if (!tail) {
  console.error('usage: node scripts/db.mjs up|down');
  process.exit(2);
}
const envFile = join(root, '.env');
const args = ['compose', ...(existsSync(envFile) ? ['--env-file', envFile] : []), '-f', join(root, 'infrastructure', 'docker-compose.yml'), ...tail];
process.exit(spawnSync('docker', args, { stdio: 'inherit' }).status ?? 1);
