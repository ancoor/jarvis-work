/**
 * Migration 0006: models discovered before the OpenAI-compatible adapter
 * learned to recognise non-chat families (speech, transcription, embeddings,
 * images, moderation, realtime, codex) were stored with full chat
 * capabilities, so routing could pick `tts-1` for a chat. The migration strips
 * them, for OpenAI-compatible connections only. Real PostgreSQL.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { applyMigrations } from '../../src/migrate.ts';
import { UserRepository } from '../../src/repositories/core.ts';
import { MIGRATION_SETS } from '../../src/migration-sets.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const dir = MIGRATION_SETS;
const coreDir = join(dir[0]!);

describe('migration 0006: non-chat models lose chat capabilities', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let pg: typeof import('pg');
  let admin: InstanceType<typeof import('pg').Client>;

  before(async () => {
    pg = await import('pg');
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await applyMigrations(admin, dir);
  });

  after(async () => { await admin?.end(); });

  it('strips chat capabilities from stale non-chat rows, keeps embeddings, leaves other adapters alone', async () => {
    await admin.query(`INSERT INTO provider_catalog (provider_id, display_name, adapter) VALUES ('openai', 'OpenAI', 'openai_compatible'), ('llamacpp', 'Ollama', 'llamacpp') ON CONFLICT DO NOTHING`);
    const owner = await new UserRepository().createOwner(admin, { displayName: 'Owner' });
    const conn = async (providerId: string) => (await admin.query(
      `INSERT INTO provider_connections (user_id, provider_id, label, connection_type, locality, billing) VALUES ($1, $2, $2, 'api', 'cloud_provider', 'free') RETURNING id`, [owner, providerId],
    )).rows[0].id as string;
    const openai = await conn('openai');
    const ollama = await conn('llamacpp');
    const full = ['text', 'streaming', 'tool_calling', 'structured_output', 'vision', 'reasoning'];
    const add = (c: string, modelId: string) => admin.query(
      `INSERT INTO provider_models (user_id, connection_id, model_id, capabilities, verified_capabilities, context_window, status) VALUES ($1, $2, $3, $4, $4, 128000, 'unverified')`, [owner, c, modelId, full],
    );
    for (const m of ['gpt-5-mini', 'tts-1', 'gpt-4o-mini-tts', 'whisper-1', 'gpt-4o-transcribe', 'text-embedding-3-small', 'gpt-image-2', 'omni-moderation-latest', 'gpt-realtime', 'gpt-5.3-codex']) await add(openai, m);
    await add(ollama, 'whisper-1'); // a local model happening to share a name: not ours to judge

    await admin.query(readFileSync(join(coreDir, '0006_non_chat_models.sql'), 'utf8'));
    await admin.query(readFileSync(join(coreDir, '0006_non_chat_models.sql'), 'utf8')); // idempotent

    const caps = async (c: string, modelId: string) =>
      (await admin.query('SELECT capabilities, verified_capabilities FROM provider_models WHERE connection_id = $1 AND model_id = $2', [c, modelId])).rows[0];
    assert.deepEqual((await caps(openai, 'gpt-5-mini')).capabilities, full, 'chat models untouched');
    for (const m of ['tts-1', 'gpt-4o-mini-tts', 'whisper-1', 'gpt-4o-transcribe', 'gpt-image-2', 'omni-moderation-latest', 'gpt-realtime', 'gpt-5.3-codex']) {
      const row = await caps(openai, m);
      assert.deepEqual([row.capabilities, row.verified_capabilities], [[], []], m);
    }
    assert.deepEqual((await caps(openai, 'text-embedding-3-small')).capabilities, ['embeddings']);
    assert.deepEqual((await caps(ollama, 'whisper-1')).capabilities, full, 'non-OpenAI-compatible adapters untouched');
  });
});
