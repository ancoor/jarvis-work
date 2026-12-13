-- Smart mode (ADR-0009): a selectable mode that picks free/paid/local per
-- request. Concrete modes stay the vocabulary every guarantee is judged by.
-- (ADD VALUE is not wrapped in BEGIN: it must commit before the value is used.)
ALTER TYPE ai_mode ADD VALUE IF NOT EXISTS 'smart';

-- The model Auto uses on a connection when it fits the request (owner's
-- choice, e.g. a fast instruct model over a slow reasoning one).
ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS preferred_model_id text;
