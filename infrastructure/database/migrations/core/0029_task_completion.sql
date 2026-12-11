-- Migration 0029: how a task was finished, and remembering drafts the owner rejected.
-- completed_how: done by the owner, already done somewhere else, built by JARVIS (with the pull request link), or no longer needed.
-- task_dismissed: the source of a draft the owner rejected, so the next scan does not suggest it again.
BEGIN;

ALTER TABLE tasks
  ADD COLUMN completed_how  text CHECK (completed_how IN ('done_by_me', 'already_done', 'built_by_jarvis', 'no_longer_needed')),
  ADD COLUMN completed_note text,
  ADD COLUMN completed_link text;

CREATE TABLE task_dismissed (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_ref   text NOT NULL,
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, source_ref)
);
ALTER TABLE task_dismissed ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_dismissed FORCE ROW LEVEL SECURITY;
CREATE POLICY task_dismissed_owner ON task_dismissed
  USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id());

COMMIT;
