-- Migration 0046: a notification can belong to one workspace, so Personal's Inbox no longer shows Work's updates (and the other
-- way round). NULL means "applies in every workspace" (a backup problem, a security alert, an AI notice, anything not tied to one).
-- Old rows are tagged where the workspace can be worked out from the row itself: a due or overdue task (its id is in the dedupe key;
-- a task with no workspace counts as the first non-company workspace, as everywhere else). Coding-job, Slack-draft and calendar
-- notices of the past cannot be traced back (the repository list lives in a file, the draft count is all the key holds), so they stay NULL
-- and keep showing everywhere until they are read and pruned; new ones are tagged when they are made.

BEGIN;

ALTER TABLE notifications ADD COLUMN workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE;
CREATE INDEX notifications_workspace_idx ON notifications (user_id, workspace_id, created_at DESC);

UPDATE notifications n
SET workspace_id = COALESCE(
  t.workspace_id,
  (SELECT w.id FROM workspaces w WHERE w.user_id = n.user_id AND w.type <> 'company' ORDER BY w.created_at, w.id LIMIT 1))
FROM tasks t
WHERE n.kind IN ('task_due', 'task_overdue')
  AND n.dedupe_key ~ '^task-(due|overdue):[0-9a-f-]{36}:'
  AND t.id = split_part(n.dedupe_key, ':', 2)::uuid
  AND t.user_id = n.user_id;

COMMIT;
