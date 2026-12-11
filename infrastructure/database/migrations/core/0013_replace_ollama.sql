-- Ollama is no longer a supported provider: local models run through llama.cpp, started on demand.
-- Existing Ollama connections become llama.cpp connections (same settings, assignments and priority);
-- their discovered models are dropped and found again from the llama.cpp setup.
BEGIN;
UPDATE provider_connections
   SET provider_id = 'llamacpp', base_url = NULL, preferred_model_id = NULL
 WHERE provider_id = 'ollama';
DELETE FROM provider_models
 WHERE connection_id IN (SELECT id FROM provider_connections WHERE provider_id = 'llamacpp');
DELETE FROM provider_catalog WHERE provider_id = 'ollama';
COMMIT;
