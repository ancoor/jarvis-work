BEGIN;
DROP INDEX IF EXISTS provider_models_pricing_idx;
ALTER TABLE provider_models DROP COLUMN IF EXISTS verified_capabilities, DROP COLUMN IF EXISTS last_error;
ALTER TABLE provider_models ALTER COLUMN status SET DEFAULT 'active';
COMMIT;
