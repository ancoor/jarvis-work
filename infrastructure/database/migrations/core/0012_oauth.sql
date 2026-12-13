-- Migration 0012: sign-in for integration accounts (Phase 5, P5-03).
-- The owner's own Google OAuth client (id in clear, secret encrypted via the secrets table)
-- and each account's refresh token (encrypted via the secrets table).

BEGIN;

ALTER TABLE integration_accounts ADD COLUMN external_account text;

CREATE TABLE integration_oauth_clients (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider   text NOT NULL,
  client_id  text NOT NULL,
  secret_id  uuid NOT NULL REFERENCES secrets(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, provider)
);

CREATE TABLE integration_credentials (
  account_id uuid NOT NULL REFERENCES integration_accounts(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL,
  secret_id  uuid NOT NULL REFERENCES secrets(id) ON DELETE CASCADE,
  PRIMARY KEY (account_id, role)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['integration_oauth_clients', 'integration_credentials'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I_owner ON %I USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id())', t, t);
  END LOOP;
END $$;

COMMIT;
