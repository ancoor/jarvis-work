BEGIN;
UPDATE dev_tasks SET status = 'failed' WHERE status = 'needs_input';
ALTER TABLE dev_tasks DROP CONSTRAINT IF EXISTS dev_tasks_status_check;
ALTER TABLE dev_tasks ADD CONSTRAINT dev_tasks_status_check
  CHECK (status IN ('working', 'ready', 'needs_work', 'failed', 'cancelled', 'discarded', 'pr_opened'));
COMMIT;
