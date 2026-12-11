-- Migration 0045: a short running number for each coding job (#1, #2, ...), per owner, so it is easy to say aloud in chat
-- ("what is the status of task 128?"). The long id stays the key; the old six-character code keeps working.

BEGIN;

ALTER TABLE dev_tasks ADD COLUMN number integer;

UPDATE dev_tasks d SET number = n.rn
FROM (SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY created_at, id) AS rn FROM dev_tasks) n
WHERE d.id = n.id;

ALTER TABLE dev_tasks ALTER COLUMN number SET NOT NULL;
CREATE UNIQUE INDEX dev_tasks_user_number_idx ON dev_tasks (user_id, number);

COMMIT;
