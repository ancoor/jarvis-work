BEGIN;
DROP TABLE IF EXISTS audit_logs, conversation_messages, conversations, mode_escalations, provider_request_logs,
  provider_models, provider_connection_assignments, provider_connection_credentials, secrets,
  provider_connections, provider_catalog, ai_settings, projects, workspaces, users CASCADE;
DROP TYPE IF EXISTS message_role, billing_class, locality, connection_type, ai_mode, workspace_type;
DROP FUNCTION IF EXISTS jarvis_touch_updated_at(), jarvis_current_user_id(), jarvis_uuidv7();
COMMIT;
