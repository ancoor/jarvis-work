-- JARVIS schema, migration 0001: foundation (spec Part 9, Part 18 seams).
-- Single user today; every domain table carries user_id and row-level security
-- from the first migration so later multi-user needs no table rewrite.
--
-- Requires PostgreSQL 16+ and the pgvector extension (used from 0002).

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- UUIDv7 (time-ordered) generator. PostgreSQL 18 has uuidv7(); this shim keeps
-- the schema working on 16/17 and is replaced by the built-in when available.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION jarvis_uuidv7() RETURNS uuid
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  unix_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
  rnd bytea := gen_random_bytes(10);
  b bytea;
BEGIN
  -- set_byte takes an int, so each bigint byte is cast explicitly.
  b := set_byte(set_byte(set_byte(set_byte(set_byte(set_byte('\x000000000000'::bytea,
         0, ((unix_ms >> 40) & 255)::int), 1, ((unix_ms >> 32) & 255)::int), 2, ((unix_ms >> 24) & 255)::int),
         3, ((unix_ms >> 16) & 255)::int), 4, ((unix_ms >> 8) & 255)::int), 5, (unix_ms & 255)::int) || rnd;
  -- version 7
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112);
  -- variant 10xx
  b := set_byte(b, 8, (get_byte(b, 8) & 63) | 128);
  RETURN encode(b, 'hex')::uuid;
END $$;

-- Session context: the backend sets these per request; RLS policies read them.
-- current_user_id: owner id for the request. jarvis.bypass_rls = 'on' only for
-- migrations and the isolation test harness.
CREATE OR REPLACE FUNCTION jarvis_current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('jarvis.current_user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION jarvis_touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Identity (Module 01). One owner per installation; the table still keys by id.
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  display_name  text NOT NULL,
  email         text,
  time_zone     text NOT NULL DEFAULT 'UTC',
  preferences   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION jarvis_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Workspaces and projects (Module 02)
-- ---------------------------------------------------------------------------
CREATE TYPE workspace_type AS ENUM ('personal', 'company', 'research', 'custom');
CREATE TYPE ai_mode AS ENUM ('free', 'paid', 'local');

CREATE TABLE workspaces (
  id            uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,
  type          workspace_type NOT NULL DEFAULT 'custom',
  -- Data policy (spec 5.9, 5.8.2): mode override and strict local-only flag.
  mode          ai_mode,
  local_only    boolean NOT NULL DEFAULT false,
  allowed_provider_ids text[],
  settings      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);
CREATE TRIGGER workspaces_touch BEFORE UPDATE ON workspaces FOR EACH ROW EXECUTE FUNCTION jarvis_touch_updated_at();

CREATE TABLE projects (
  id            uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name          text NOT NULL,
  description   text,
  mode          ai_mode,
  local_only    boolean NOT NULL DEFAULT false,
  settings      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);
CREATE INDEX projects_workspace_idx ON projects (workspace_id);
CREATE TRIGGER projects_touch BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION jarvis_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Global AI settings per user (spec 5.9 global default, 5.6/5.8.1 settings)
-- ---------------------------------------------------------------------------
CREATE TABLE ai_settings (
  user_id                   uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  global_mode               ai_mode NOT NULL DEFAULT 'free',
  local_fallback_in_free    boolean NOT NULL DEFAULT false,
  local_escalation          text NOT NULL DEFAULT 'off' CHECK (local_escalation IN ('off', 'ask_per_request')),
  budget_limits             jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at                timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER ai_settings_touch BEFORE UPDATE ON ai_settings FOR EACH ROW EXECUTE FUNCTION jarvis_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Provider manager (spec 9.1)
-- ---------------------------------------------------------------------------
CREATE TYPE connection_type AS ENUM ('api', 'oauth_product', 'developer_tool', 'local_endpoint');
CREATE TYPE locality AS ENUM ('local_machine', 'private_lan', 'user_remote_server', 'third_party_hosted', 'cloud_provider');
CREATE TYPE billing_class AS ENUM ('free', 'paid', 'self_hosted');

-- Static catalog, seeded from provider-catalog.json (P0-03). Not user-scoped.
CREATE TABLE provider_catalog (
  provider_id                     text PRIMARY KEY,
  display_name                    text NOT NULL,
  adapter                         text NOT NULL,            -- 'anthropic' | 'gemini' | 'openai_compatible' | 'ollama'
  default_base_url                text,
  same_provider_account_fallback  text NOT NULL DEFAULT 'prohibited' CHECK (same_provider_account_fallback IN ('prohibited', 'allowed')),
  policy_reference                text,
  metadata                        jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at                      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE provider_connections (
  id              uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id     text NOT NULL REFERENCES provider_catalog(provider_id),
  label           text NOT NULL,
  connection_type connection_type NOT NULL,
  locality        locality NOT NULL,
  billing         billing_class NOT NULL,
  base_url        text,
  enabled         boolean NOT NULL DEFAULT true,
  priority        integer NOT NULL DEFAULT 100,
  -- Health and quota state, refreshed by validation and request outcomes.
  healthy         boolean NOT NULL DEFAULT true,
  quota_exhausted boolean NOT NULL DEFAULT false,
  quota_reset_at  timestamptz,
  last_validated_at timestamptz,
  last_used_at    timestamptz,
  last_error      text,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, label)
);
CREATE INDEX provider_connections_user_idx ON provider_connections (user_id, enabled);
CREATE TRIGGER provider_connections_touch BEFORE UPDATE ON provider_connections FOR EACH ROW EXECUTE FUNCTION jarvis_touch_updated_at();

-- Credentials live in encrypted envelope records (@jarvis/secrets). One row per
-- secret; the connection references it. No plaintext column exists anywhere.
CREATE TABLE secrets (
  id              uuid PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            text NOT NULL,
  label           text NOT NULL,
  version         integer NOT NULL DEFAULT 1,
  algorithm       text NOT NULL,
  master_key_id   text NOT NULL,
  wrapped_key     text NOT NULL,
  ciphertext      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX secrets_user_idx ON secrets (user_id);

CREATE TABLE provider_connection_credentials (
  connection_id   uuid NOT NULL REFERENCES provider_connections(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL DEFAULT 'api_key',    -- 'api_key' | 'refresh_token' | 'access_token' | ...
  secret_id       uuid NOT NULL REFERENCES secrets(id) ON DELETE CASCADE,
  PRIMARY KEY (connection_id, role)
);

-- Spec 5.2C assignments: which workspaces / purposes a connection serves.
CREATE TABLE provider_connection_assignments (
  connection_id   uuid NOT NULL REFERENCES provider_connections(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id    uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  purpose         text,
  CHECK ((workspace_id IS NOT NULL) <> (purpose IS NOT NULL)),
  UNIQUE (connection_id, workspace_id, purpose)
);
CREATE INDEX pca_workspace_idx ON provider_connection_assignments (workspace_id);

-- Model registry (spec 5.5), refreshed by capability discovery.
CREATE TABLE provider_models (
  id                uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id     uuid NOT NULL REFERENCES provider_connections(id) ON DELETE CASCADE,
  model_id          text NOT NULL,
  display_name      text,
  capabilities      text[] NOT NULL DEFAULT '{}',
  context_window    integer NOT NULL DEFAULT 0,
  max_output_tokens integer,
  pricing           jsonb,                  -- { inputPerMTok, outputPerMTok, cacheReadPerMTok, cacheWritePerMTok }
  quality_profile   jsonb NOT NULL DEFAULT '{}'::jsonb,
  status            text NOT NULL DEFAULT 'active',
  discovered_at     timestamptz NOT NULL DEFAULT now(),
  validated_at      timestamptz,
  UNIQUE (connection_id, model_id)
);

-- Every routed request (spec 5.10 stage 6, 5.12 history).
CREATE TABLE provider_request_logs (
  id              uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id      text NOT NULL,
  workspace_id    uuid REFERENCES workspaces(id) ON DELETE SET NULL,
  project_id      uuid REFERENCES projects(id) ON DELETE SET NULL,
  workflow_id     text,
  agent_id        text,
  mode            ai_mode NOT NULL,
  outcome         text NOT NULL,            -- ok | error | pause | policy_conflict
  connection_id   uuid REFERENCES provider_connections(id) ON DELETE SET NULL,
  provider_id     text,
  model_id        text,
  input_tokens    integer,
  output_tokens   integer,
  cache_read_tokens  integer,
  cache_write_tokens integer,
  cost_usd        numeric(12, 6),
  priced          boolean,
  latency_ms      integer NOT NULL,
  attempts        jsonb NOT NULL DEFAULT '[]'::jsonb,
  skipped         jsonb NOT NULL DEFAULT '[]'::jsonb,
  excluded        jsonb NOT NULL DEFAULT '[]'::jsonb,
  selection_reason text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX prl_user_time_idx ON provider_request_logs (user_id, created_at DESC);
CREATE INDEX prl_spend_idx ON provider_request_logs (user_id, created_at) WHERE cost_usd IS NOT NULL;

-- Spec 5.8.1 per-request escalations from Local Mode.
CREATE TABLE mode_escalations (
  id              uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id      text NOT NULL,
  workspace_id    uuid REFERENCES workspaces(id) ON DELETE SET NULL,
  from_mode       ai_mode NOT NULL,
  to_connection_id uuid REFERENCES provider_connections(id) ON DELETE SET NULL,
  reason          text NOT NULL,
  approved        boolean NOT NULL,
  approved_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Conversations (Module 03)
-- ---------------------------------------------------------------------------
CREATE TABLE conversations (
  id            uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id    uuid REFERENCES projects(id) ON DELETE SET NULL,
  title         text,
  summary       text,
  -- Spec 5.9 session lock snapshot for this conversation's workflow.
  locked_session jsonb,
  archived      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_ws_idx ON conversations (workspace_id, updated_at DESC);
CREATE TRIGGER conversations_touch BEFORE UPDATE ON conversations FOR EACH ROW EXECUTE FUNCTION jarvis_touch_updated_at();

CREATE TYPE message_role AS ENUM ('user', 'assistant', 'system', 'tool');

CREATE TABLE conversation_messages (
  id              uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            message_role NOT NULL,
  -- ContentPart[] from @jarvis/contracts, stored as-is.
  content         jsonb NOT NULL,
  -- Module 17: provenance. 'user' | 'system' | 'untrusted'
  trust           text NOT NULL DEFAULT 'user' CHECK (trust IN ('user', 'system', 'untrusted')),
  request_log_id  uuid REFERENCES provider_request_logs(id) ON DELETE SET NULL,
  edited_from_id  uuid REFERENCES conversation_messages(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conv_idx ON conversation_messages (conversation_id, created_at);

-- ---------------------------------------------------------------------------
-- Audit (Layer 6)
-- ---------------------------------------------------------------------------
CREATE TABLE audit_logs (
  id            uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor         text NOT NULL,               -- 'user:<id>' | 'agent:<id>' | 'system'
  action        text NOT NULL,
  resource_type text,
  resource_id   text,
  workspace_id  uuid REFERENCES workspaces(id) ON DELETE SET NULL,
  details       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_user_time_idx ON audit_logs (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Row-level security (Part 18 seam 2). Applies to the application role; the
-- migration/owner role bypasses it. Policies are identical: rows belong to
-- jarvis_current_user_id().
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'workspaces', 'projects', 'ai_settings', 'provider_connections', 'secrets',
    'provider_connection_credentials', 'provider_connection_assignments', 'provider_models',
    'provider_request_logs', 'mode_escalations', 'conversations', 'conversation_messages', 'audit_logs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF t = 'users' THEN
      EXECUTE 'CREATE POLICY users_self ON users USING (id = jarvis_current_user_id()) WITH CHECK (id = jarvis_current_user_id())';
    ELSE
      EXECUTE format('CREATE POLICY %I_owner ON %I USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id())', t, t);
    END IF;
  END LOOP;
END $$;

-- Application role used by the backend at runtime (password set at install time).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jarvis_app') THEN
    CREATE ROLE jarvis_app NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO jarvis_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jarvis_app;
GRANT SELECT ON provider_catalog TO jarvis_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO jarvis_app;

COMMIT;
