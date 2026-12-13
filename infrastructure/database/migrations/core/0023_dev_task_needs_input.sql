-- Migration 0023: a development task can wait for the owner to answer a question from its agent.
BEGIN;
ALTER TABLE dev_tasks DROP CONSTRAINT IF EXISTS dev_tasks_status_check;
ALTER TABLE dev_tasks ADD CONSTRAINT dev_tasks_status_check
  CHECK (status IN ('working', 'needs_input', 'ready', 'needs_work', 'failed', 'cancelled', 'discarded', 'pr_opened'));
COMMIT;
