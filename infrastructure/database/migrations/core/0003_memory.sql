-- Migration 0003: memory (spec Module 05) with hybrid retrieval.
-- Vector search (pgvector/HNSW) + full-text (tsvector/GIN), fused in the app
-- with reciprocal rank fusion. Workspace-scoped and RLS-protected.
--
-- The embedding dimension is fixed per install by the chosen local model. We
-- default to 768 (bge-m3 / nomic / embeddinggemma class). If a user picks a
-- model with a different dimension, the memory service re-embeds and a follow-up
-- migration alters the column; the model id is stored on every row so a mismatch
-- is detected rather than silently compared.

BEGIN;

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TYPE memory_category AS ENUM (
  'personal_fact', 'preference', 'professional_context', 'project_context',
  'decision', 'conversation', 'task', 'correction', 'note'
);
CREATE TYPE memory_provenance AS ENUM ('confirmed', 'inferred');

CREATE TABLE memories (
  id             uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  category       memory_category NOT NULL,
  provenance     memory_provenance NOT NULL DEFAULT 'inferred',
  -- The memory itself, and an optional subject key for dedup/upsert of facts.
  content        text NOT NULL,
  subject        text,
  -- Scoring inputs (see @jarvis/memory importance).
  importance     real NOT NULL DEFAULT 0.5,
  recurrence     integer NOT NULL DEFAULT 1,
  pinned         boolean NOT NULL DEFAULT false,
  confidence     real NOT NULL DEFAULT 0.5,
  -- Hybrid retrieval.
  embedding      vector(768),
  embedding_model text,
  fts            tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(content, ''))) STORED,
  -- Lifecycle.
  superseded_by  uuid REFERENCES memories(id) ON DELETE SET NULL,
  expires_at     timestamptz,
  last_accessed_at timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX memories_ws_idx ON memories (workspace_id) WHERE superseded_by IS NULL;
CREATE INDEX memories_subject_idx ON memories (workspace_id, category, subject) WHERE subject IS NOT NULL AND superseded_by IS NULL;
CREATE INDEX memories_fts_idx ON memories USING gin (fts);
-- Cosine distance HNSW index for nearest-neighbour search.
CREATE INDEX memories_embedding_idx ON memories USING hnsw (embedding vector_cosine_ops);
CREATE INDEX memories_expiry_idx ON memories (expires_at) WHERE expires_at IS NOT NULL;

CREATE TRIGGER memories_touch BEFORE UPDATE ON memories FOR EACH ROW EXECUTE FUNCTION jarvis_touch_updated_at();

-- Provenance: where a memory came from, so the user can return to the source
-- (spec Module 05 "source references", Module 17 untrusted tracking).
CREATE TABLE memory_sources (
  id             uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  memory_id      uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  source_type    text NOT NULL,       -- 'conversation' | 'message' | 'file' | 'manual'
  source_id      text,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  message_id     uuid REFERENCES conversation_messages(id) ON DELETE SET NULL,
  -- Module 17: whether the originating content was untrusted.
  trust          text NOT NULL DEFAULT 'user' CHECK (trust IN ('user', 'system', 'untrusted')),
  excerpt        text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX memory_sources_memory_idx ON memory_sources (memory_id);

-- RLS, matching the foundation migration's pattern.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['memories', 'memory_sources'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I_owner ON %I USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id())', t, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON memories, memory_sources TO jarvis_app;

COMMIT;
