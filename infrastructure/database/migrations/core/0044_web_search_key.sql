-- Migration 0044: the owner's web search key (decision 45), one per owner, stored encrypted like other keys (the secrets table).
-- Only the provider name and when it was set are in the clear. The key itself never leaves the secret store except to build the one search request.
BEGIN;

CREATE TABLE web_search_settings (
  user_id   uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider  text NOT NULL DEFAULT 'brave' CHECK (provider IN ('brave')),
  secret_id uuid NOT NULL REFERENCES secrets(id) ON DELETE CASCADE,
  set_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE web_search_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE web_search_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY web_search_settings_owner ON web_search_settings
  USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id());

COMMIT;
