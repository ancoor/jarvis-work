-- Migration 0048: chat continuity (docs/design/CHAT-CONTINUITY.md).
-- A chat is a chain of segments: when a conversation fills the model's memory a new conversation row is created
-- whose handed_off_from points at the previous one. The new segment starts with a marker row of kind 'handoff'.
BEGIN;

ALTER TABLE conversations
  ADD COLUMN handed_off_from uuid REFERENCES conversations(id) ON DELETE SET NULL,
  ADD COLUMN handoff_reason  text,
  -- When the owner last opened this chat from the chat list; the current chat is the one with the latest activity (updated_at or opened_at).
  ADD COLUMN opened_at       timestamptz;
CREATE INDEX conversations_handoff_idx ON conversations (handed_off_from);

-- kind is text with a CHECK (migration 0030), not an enum: widen the CHECK.
ALTER TABLE conversation_messages DROP CONSTRAINT IF EXISTS conversation_messages_kind_check;
ALTER TABLE conversation_messages
  ADD CONSTRAINT conversation_messages_kind_check CHECK (kind IN ('model_changed', 'summary', 'handoff'));

COMMIT;
