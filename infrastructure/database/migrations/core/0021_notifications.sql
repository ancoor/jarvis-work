-- Migration 0021: in-app notifications (Module 15). `dedupe_key` makes a repeating check harmless: the same
-- key is stored once. `silent` marks notices that arrived in quiet hours (shown in the app, no desktop pop-up).

BEGIN;

CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  title      text NOT NULL,
  body       text,
  screen     text,
  dedupe_key text NOT NULL,
  silent     boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz,
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY notifications_owner ON notifications
  USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id());

COMMIT;
