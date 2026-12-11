-- Migration 0025: a task can be a blocker or urgent (someone is waiting on the owner, or it has a near deadline), and can be
-- attached to one of the owner's saved repositories at approval time, ready to be built.
BEGIN;
ALTER TABLE tasks ADD COLUMN category text CHECK (category IN ('blocker', 'urgent'));
ALTER TABLE tasks ADD COLUMN repo_id text;
COMMIT;
