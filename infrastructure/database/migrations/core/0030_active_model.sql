-- Migration 0030: one active model for everything (docs/architecture/active-model.md).
-- ai_settings keeps global_mode as the mode half of the owner's choice and gains the model half (null = Auto in that mode).
-- Chats no longer own a model: a chat can only be marked private (stays on this computer until the owner allows cloud models).
-- Assistant rows remember which model wrote them; marker rows ('model_changed') record a switch inside a chat.
BEGIN;

ALTER TABLE ai_settings
  ADD COLUMN active_connection_id uuid REFERENCES provider_connections(id) ON DELETE SET NULL,
  ADD COLUMN active_model_id      text,
  ADD COLUMN active_rev           integer NOT NULL DEFAULT 0;

ALTER TABLE conversations
  ADD COLUMN local_only boolean NOT NULL DEFAULT false;

ALTER TABLE conversation_messages
  ADD COLUMN kind          text CHECK (kind IN ('model_changed', 'summary')),
  ADD COLUMN model_id      text,
  ADD COLUMN connection_id uuid,
  ADD COLUMN meta          jsonb;

-- Chats that were locked to Local and already have messages become Private chats: they stay on this computer
-- until the owner explicitly allows cloud models for them. Every other old chat simply follows the active model.
UPDATE conversations c SET local_only = true
 WHERE c.locked_session ->> 'mode' = 'local'
   AND EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id);

COMMIT;
