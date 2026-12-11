-- Migration 0002: model registry state (spec 5.5) and pricing.
BEGIN;
ALTER TABLE provider_models
  ADD COLUMN IF NOT EXISTS verified_capabilities text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS last_error text;
-- status already exists ('active' default); registry statuses: active | unverified | degraded | missing
ALTER TABLE provider_models ALTER COLUMN status SET DEFAULT 'unverified';
CREATE INDEX IF NOT EXISTS provider_models_pricing_idx ON provider_models (model_id) WHERE pricing IS NOT NULL;
COMMIT;
