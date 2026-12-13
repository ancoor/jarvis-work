-- Migration 0020: development tasks (Phase 7, Module 09). One row per task the owner gives the development
-- workforce: where it runs (a git worktree and branch), what stage it is in, and what JARVIS found when it
-- ran the checks and the reviews itself.

BEGIN;

CREATE TABLE dev_tasks (
  id             uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repo_path      text NOT NULL,
  title          text NOT NULL,
  instructions   text NOT NULL,
  status         text NOT NULL DEFAULT 'working'
                 CHECK (status IN ('working', 'ready', 'needs_work', 'failed', 'cancelled', 'discarded', 'pr_opened')),
  phase          text NOT NULL DEFAULT 'setup' CHECK (phase IN ('setup', 'agent', 'checks', 'review', 'done')),
  branch         text NOT NULL,
  base_ref       text NOT NULL,
  base_branch    text NOT NULL,
  worktree_path  text NOT NULL,
  check_commands jsonb NOT NULL DEFAULT '[]'::jsonb,
  result         jsonb NOT NULL DEFAULT '{}'::jsonb,
  error          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dev_tasks_user_idx ON dev_tasks (user_id, created_at DESC);
CREATE TRIGGER dev_tasks_touch BEFORE UPDATE ON dev_tasks FOR EACH ROW EXECUTE FUNCTION jarvis_touch_updated_at();

ALTER TABLE dev_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY dev_tasks_owner ON dev_tasks
  USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id());

COMMIT;
