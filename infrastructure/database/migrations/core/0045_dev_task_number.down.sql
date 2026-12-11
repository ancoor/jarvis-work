BEGIN;
DROP INDEX IF EXISTS dev_tasks_user_number_idx;
ALTER TABLE dev_tasks DROP COLUMN IF EXISTS number;
COMMIT;
