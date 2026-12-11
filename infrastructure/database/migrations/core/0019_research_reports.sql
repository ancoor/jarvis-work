-- Migration 0019: research reports (Phase 8, Module 11). One row per finished report: the question, the
-- checked report (claims labelled verified / unverified / assumption / estimate / recommendation), the
-- sources that were read, and any addresses that could not be read.

BEGIN;

CREATE TABLE research_reports (
  id         uuid PRIMARY KEY DEFAULT jarvis_uuidv7(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question   text NOT NULL,
  report     jsonb NOT NULL,
  sources    jsonb NOT NULL,
  failures   jsonb NOT NULL DEFAULT '[]'::jsonb,
  model_id   text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX research_reports_user_idx ON research_reports (user_id, created_at DESC);

ALTER TABLE research_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE research_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY research_reports_owner ON research_reports
  USING (user_id = jarvis_current_user_id()) WITH CHECK (user_id = jarvis_current_user_id());

COMMIT;
