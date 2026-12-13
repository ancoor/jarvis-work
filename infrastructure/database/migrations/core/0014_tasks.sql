-- Migration 0014: tasks (Phase 5, P5-09, spec Module 08). AI-suggested tasks (source = 'ai')
-- stay unconfirmed until the owner accepts them.

BEGIN;

CREATE TABLE tasks (
  id           uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  notes        text,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  priority     text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  due_at       timestamptz,
  recurrence   text NOT NULL DEFAULT 'none' CHECK (recurrence IN ('none', 'daily', 'weekly', 'monthly')),
  source       text NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'ai')),
  confirmed    boolean NOT NULL DEFAULT true,
  completed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (recurrence = 'none' OR due_at IS NOT NULL)
);
CREATE INDEX tasks_user_status_due_idx ON tasks (user_id, status, due_at);
CREATE TRIGGER tasks_touch BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION jarvis_touch_updated_at();

ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY tasks_owner ON tasks
  USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id());

COMMIT;
