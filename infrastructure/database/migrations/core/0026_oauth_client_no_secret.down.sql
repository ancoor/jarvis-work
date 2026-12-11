BEGIN;
DELETE FROM integration_oauth_clients WHERE secret_id IS NULL;
ALTER TABLE integration_oauth_clients ALTER COLUMN secret_id SET NOT NULL;
COMMIT;
