/**
 * The migration directory list. Core only.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/** An installed copy has no source tree: the shell ships the migrations as resources and points here. */
export const MIGRATIONS_ROOT = process.env['JARVIS_MIGRATIONS_ROOT'] ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'infrastructure', 'database', 'migrations');
export const CORE_MIGRATIONS_DIR = join(MIGRATIONS_ROOT, 'core');

/** Directories applied by the migrate script and the tests. */
export const MIGRATION_SETS: readonly string[] = [CORE_MIGRATIONS_DIR];
