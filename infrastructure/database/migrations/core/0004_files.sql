-- Migration 0004: files (spec Module 16) with chunk-level hybrid retrieval.
-- Originals are stored by content hash in the blob store (filesystem); only the
-- hash and metadata live here. Chunks carry embeddings for vector search and a
-- generated tsvector for full-text, fused in the app with RRF.

BEGIN;

CREATE TABLE files (
  id            uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  filename      text NOT NULL,
  media_type    text NOT NULL,
  blob_hash     text NOT NULL,
  byte_size     bigint NOT NULL,
  page_count    integer,
  title         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_ws_idx ON files (workspace_id, created_at DESC);
CREATE INDEX files_blob_idx ON files (blob_hash);

CREATE TABLE file_chunks (
  id             uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  file_id        uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  idx            integer NOT NULL,
  content        text NOT NULL,
  char_start     integer NOT NULL DEFAULT 0,
  tokens         integer NOT NULL DEFAULT 0,
  embedding      vector(768),
  embedding_model text,
  fts            tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(content, ''))) STORED,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id, idx)
);
CREATE INDEX file_chunks_ws_idx ON file_chunks (workspace_id);
CREATE INDEX file_chunks_fts_idx ON file_chunks USING gin (fts);
CREATE INDEX file_chunks_embedding_idx ON file_chunks USING hnsw (embedding vector_cosine_ops);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['files', 'file_chunks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I_owner ON %I USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id())', t, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON files, file_chunks TO jarvis_app;

COMMIT;
