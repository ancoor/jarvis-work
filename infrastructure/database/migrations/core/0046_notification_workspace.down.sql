BEGIN;
DROP INDEX IF EXISTS notifications_workspace_idx;
ALTER TABLE notifications DROP COLUMN IF EXISTS workspace_id;
COMMIT;
