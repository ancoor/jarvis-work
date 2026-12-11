BEGIN;
DROP TABLE IF EXISTS integration_credentials, integration_oauth_clients;
ALTER TABLE integration_accounts DROP COLUMN IF EXISTS external_account;
COMMIT;
