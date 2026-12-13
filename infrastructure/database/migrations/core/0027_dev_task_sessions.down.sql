BEGIN;
UPDATE dev_tasks SET phase = 'agent' WHERE phase IN ('compacting', 'handoff');
ALTER TABLE dev_tasks DROP CONSTRAINT IF EXISTS dev_tasks_phase_check;
ALTER TABLE dev_tasks ADD CONSTRAINT dev_tasks_phase_check
  CHECK (phase IN ('setup', 'agent', 'checks', 'review', 'done'));
COMMIT;
