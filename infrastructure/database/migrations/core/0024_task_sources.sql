-- Migration 0024: where a task came from, and what it was built as.
-- `source_ref` (for example slack:<conversation>:<ts>) is unique per owner, so the same message never makes two tasks.
-- `dev_task_id` links an accepted task to the coding task it was sent to be built as.
BEGIN;
ALTER TABLE tasks ADD COLUMN source_ref text;
ALTER TABLE tasks ADD COLUMN dev_task_id text;
CREATE UNIQUE INDEX tasks_source_ref_idx ON tasks (user_id, source_ref) WHERE source_ref IS NOT NULL;
COMMIT;
