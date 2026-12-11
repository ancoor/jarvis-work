BEGIN;
ALTER TABLE conversation_messages DROP COLUMN IF EXISTS meta, DROP COLUMN IF EXISTS connection_id, DROP COLUMN IF EXISTS model_id, DROP COLUMN IF EXISTS kind;
ALTER TABLE conversations DROP COLUMN IF EXISTS local_only;
ALTER TABLE ai_settings DROP COLUMN IF EXISTS active_rev, DROP COLUMN IF EXISTS active_model_id, DROP COLUMN IF EXISTS active_connection_id;
COMMIT;
