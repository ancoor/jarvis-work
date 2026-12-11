-- Migration 0027: each coding task has its own Claude session; compacting and handing over to a new session show as phases.
BEGIN;
ALTER TABLE dev_tasks DROP CONSTRAINT IF EXISTS dev_tasks_phase_check;
ALTER TABLE dev_tasks ADD CONSTRAINT dev_tasks_phase_check
  CHECK (phase IN ('setup', 'agent', 'checks', 'review', 'compacting', 'handoff', 'done'));
COMMIT;
