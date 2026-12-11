-- Migration 0028: screenshots (images) the owner attaches to a task or to a coding task's brief.
-- A row with a task_id belongs to that task and goes when the task goes. A row with no task_id is a staged upload for a coding task
-- that does not come from a task (the Develop screen); it is used once and cleaned up after a day.
BEGIN;

CREATE TABLE attachments (
  id          uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id     uuid REFERENCES tasks(id) ON DELETE CASCADE,
  name        text NOT NULL,
  mime        text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  size_bytes  integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  data        bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attachments_task_idx ON attachments (user_id, task_id, created_at);

ALTER TABLE attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE attachments FORCE ROW LEVEL SECURITY;
CREATE POLICY attachments_owner ON attachments
  USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id());

COMMIT;
