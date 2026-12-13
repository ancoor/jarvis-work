-- First-run owner bootstrap under forced RLS (spec Part 18 seam 2).
--
-- The API connects as the RLS-bound jarvis_app role. Before an owner exists
-- there is no jarvis.current_user_id, so a plain INSERT into users is rejected
-- and a plain SELECT sees nothing: setup could never succeed. These two
-- SECURITY DEFINER functions are the only bootstrap path. They run as the
-- migration owner, do one narrow thing each, pin search_path, and are
-- executable only by jarvis_app. Every other statement stays under RLS.
BEGIN;

CREATE OR REPLACE FUNCTION jarvis_owner()
RETURNS TABLE (id uuid, display_name text, time_zone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.display_name, u.time_zone FROM users u ORDER BY u.created_at, u.id LIMIT 1
$$;

CREATE OR REPLACE FUNCTION jarvis_create_owner(p_display_name text, p_email text, p_time_zone text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  new_id uuid;
BEGIN
  INSERT INTO users (display_name, email, time_zone)
    VALUES (p_display_name, p_email, coalesce(p_time_zone, 'UTC'))
    RETURNING users.id INTO new_id;
  INSERT INTO ai_settings (user_id) VALUES (new_id);
  RETURN new_id;
END $$;

REVOKE ALL ON FUNCTION jarvis_owner() FROM PUBLIC;
REVOKE ALL ON FUNCTION jarvis_create_owner(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jarvis_owner() TO jarvis_app;
GRANT EXECUTE ON FUNCTION jarvis_create_owner(text, text, text) TO jarvis_app;

COMMIT;
