-- 'smart' can't be removed from an enum safely; drop only the column.
ALTER TABLE provider_connections DROP COLUMN IF EXISTS preferred_model_id;
