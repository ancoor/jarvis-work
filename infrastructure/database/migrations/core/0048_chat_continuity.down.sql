BEGIN;
DELETE FROM conversation_messages WHERE kind = 'handoff';
ALTER TABLE conversation_messages DROP CONSTRAINT IF EXISTS conversation_messages_kind_check;
ALTER TABLE conversation_messages
  ADD CONSTRAINT conversation_messages_kind_check CHECK (kind IN ('model_changed', 'summary'));
DROP INDEX IF EXISTS conversations_handoff_idx;
ALTER TABLE conversations DROP COLUMN IF EXISTS opened_at, DROP COLUMN IF EXISTS handoff_reason, DROP COLUMN IF EXISTS handed_off_from;
COMMIT;
