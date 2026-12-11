-- Migration 0011: integration accounts (Phase 5, spec Module 07). Several accounts per
-- app (Gmail, Slack, ...), each tagged work or personal, optionally assigned to specific
-- workspaces. Sign-in credentials (OAuth tokens) are stored separately via the secret
-- store when the OAuth flow lands (P5-03); this table holds no secrets.

BEGIN;

CREATE TABLE integration_accounts (
  id            uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app           text NOT NULL,
  label         text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('work', 'personal')),
  enabled       boolean NOT NULL DEFAULT true,
  status        text NOT NULL DEFAULT 'needs_sign_in' CHECK (status IN ('needs_sign_in', 'connected', 'error')),
  workspace_ids uuid[],
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX integration_accounts_label_idx ON integration_accounts (user_id, app, lower(label));
CREATE TRIGGER integration_accounts_touch BEFORE UPDATE ON integration_accounts FOR EACH ROW EXECUTE FUNCTION jarvis_touch_updated_at();

ALTER TABLE integration_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY integration_accounts_owner ON integration_accounts
  USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id());

COMMIT;
