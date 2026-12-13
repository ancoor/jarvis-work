-- Models discovered from OpenAI-compatible /v1/models before the adapter
-- recognised non-chat families were stored with full chat capabilities, so
-- routing could pick e.g. tts-1 or whisper-1 for a chat. Mirror the adapter's
-- rule (modules/ai-provider-manager openai-compatible.ts capabilitiesFor):
-- embeddings keep only 'embeddings'; speech, transcription, images,
-- moderation, realtime/audio and Responses-only codex models get none.
-- Only OpenAI-compatible connections; idempotent.
BEGIN;

UPDATE provider_models m
SET capabilities = ARRAY['embeddings']::text[], verified_capabilities = ARRAY[]::text[]
FROM provider_connections c JOIN provider_catalog pc ON pc.provider_id = c.provider_id
WHERE m.connection_id = c.id AND pc.adapter = 'openai_compatible'
  AND m.model_id ~ '((^|-)embedding(-|$)|^text-embedding)';

UPDATE provider_models m
SET capabilities = ARRAY[]::text[], verified_capabilities = ARRAY[]::text[]
FROM provider_connections c JOIN provider_catalog pc ON pc.provider_id = c.provider_id
WHERE m.connection_id = c.id AND pc.adapter = 'openai_compatible'
  AND m.model_id !~ '((^|-)embedding(-|$)|^text-embedding)'
  AND m.model_id ~ '(^(tts-|whisper|dall-e|gpt-image|chatgpt-image|omni-moderation|text-moderation|gpt-realtime|gpt-audio|gpt-live|babbage|davinci|computer-use)|(-tts|-transcribe|transcribe-|-codex)(-|$)|^gpt-transcribe)';

COMMIT;
