-- Stand-ins for what the hosted database provides, so pending migration 0012
-- can be tested on an empty, throwaway PostgreSQL database. Never run this
-- against the app's database.
\set ON_ERROR_STOP 1
-- Roles are server-wide: created once, kept for the next run.
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I', r); END IF;
  END LOOP;
END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT USAGE ON SCHEMA auth, public TO authenticated, anon, service_role;
-- The hosted database gives every new table and function in this schema to
-- signed-in and signed-out roles by default. Reproduced here so the tests
-- prove the migration removes that access itself.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
\i :here/production_tables.sql
CREATE TABLE public.organization_members (organization_id uuid NOT NULL, user_id uuid NOT NULL);
CREATE FUNCTION public.get_user_org_ids(_user_id uuid) RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT organization_id FROM public.organization_members WHERE user_id = _user_id AND _user_id = auth.uid() $$;

-- Test helpers: one PASS/FAIL line per check, run as whichever role is active.
CREATE FUNCTION public.t_ok(_label text, _cond boolean) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN COALESCE(_cond, false) THEN 'PASS  ' ELSE 'FAIL  ' END || _label $$;
CREATE FUNCTION public.t_fails(_label text, _sql text, _like text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE _sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE _like THEN RETURN 'PASS  ' || _label || '  -> refused: ' || SQLERRM; END IF;
    RETURN 'FAIL  ' || _label || '  -> unexpected error: ' || SQLERRM;
  END;
  RETURN 'FAIL  ' || _label || '  -> was allowed';
END $$;
