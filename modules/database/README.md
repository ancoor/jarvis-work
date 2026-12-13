# @jarvis/database

Plain-SQL data access for JARVIS. No ORM: migrations are reviewable SQL files in
`infrastructure/database/migrations/`, and repositories issue explicit queries
through a tiny `Queryable` interface that `pg` satisfies.

## Isolation by construction

- Every user-scoped table has `user_id`, row-level security enabled **and forced**.
- `Database.withUser({ userId }, fn)` opens a transaction and binds
  `jarvis.current_user_id` with `set_config(..., true)` (transaction-local), so
  every statement inside `fn` is filtered by RLS and nothing leaks across pooled
  connections.
- The backend connects as `jarvis_app` (subject to RLS). Migrations run as the
  database owner.

## Running

```bash
# migrate
JARVIS_DATABASE_URL=postgres://jarvis:...@127.0.0.1:5432/jarvis pnpm --filter @jarvis/database migrate

# unit tests (no database needed)
pnpm --filter @jarvis/database test

# two-user isolation test (needs a scratch database; it drops and recreates the public schema)
createdb jarvis_test
JARVIS_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/jarvis_test pnpm --filter @jarvis/database test:integration
```

IDs are UUIDv7 via `jarvis_uuidv7()` (PostgreSQL 16/17 shim; swap for the
built-in `uuidv7()` on 18+).
