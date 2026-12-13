-- Migration 0026: some sign-in apps (GitHub's device flow) have a client id but no client secret.
BEGIN;
ALTER TABLE integration_oauth_clients ALTER COLUMN secret_id DROP NOT NULL;
COMMIT;
