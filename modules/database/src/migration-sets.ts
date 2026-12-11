/**
 * The migration directory list. Core only.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const MIGRATIONS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'infrastructure', 'database', 'migrations');
export const CORE_MIGRATIONS_DIR = join(MIGRATIONS_ROOT, 'core');

/** Directories applied by the migrate script and the tests. */
export const MIGRATION_SETS: readonly string[] = [CORE_MIGRATIONS_DIR];
