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
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.role', true), '') $$;
-- The hosted database gives every new table and function in this schema to
-- signed-in and signed-out roles by default. Reproduced here so the tests
-- prove the migration removes that access itself.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
\i :here/production_tables.sql
CREATE TABLE public.organization_members (organization_id uuid NOT NULL, user_id uuid NOT NULL);
CREATE FUNCTION public.get_user_org_ids(_user_id uuid) RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT organization_id FROM public.organization_members WHERE user_id = _user_id AND _user_id = auth.uid() $$;

-- The existing Planner entitlement, copied from
-- drizzle/migrations/0012_enforce_selected_feature_and_ownership_checks.sql.
-- Account A is entitled; account B is not. The migration must call this helper,
-- not maintain a second subscription rule for Annual Setup.
CREATE TABLE public.user_roles (user_id uuid NOT NULL, role text NOT NULL);
CREATE TABLE public.feature_access_overrides (feature_key text PRIMARY KEY, access_level text NOT NULL);
INSERT INTO public.user_roles VALUES
  ('11111111-1111-4111-8111-111111111111', 'premium'),
  ('99999999-9999-4999-8999-999999999999', 'free');
CREATE FUNCTION public.has_feature_access(_user_id uuid, _feature_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_role text;
  v_required text;
  v_override text;
BEGIN
  IF _user_id IS NULL THEN
    RETURN false;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    IF auth.uid() <> _user_id THEN
      RETURN false;
    END IF;
  ELSIF auth.role() IS DISTINCT FROM 'service_role' THEN
    RETURN false;
  END IF;

  SELECT CASE
    WHEN bool_or(r.role::text IN ('developer', 'super_admin', 'admin')) THEN 'developer'
    WHEN bool_or(r.role::text = 'premium_beta') THEN 'premium_beta'
    WHEN bool_or(r.role::text = 'premium') THEN 'premium'
    ELSE 'free'
  END
  INTO v_role
  FROM public.user_roles r
  WHERE r.user_id = _user_id;

  v_role := COALESCE(v_role, 'free');
  v_required := CASE _feature_key
    WHEN 'pageIncomePlanner' THEN 'premium'
    WHEN 'forecastingAutomation' THEN 'premium'
    WHEN 'studentLoanPlanner' THEN 'developer'
    ELSE 'disabled'
  END;

  SELECT o.access_level INTO v_override
  FROM public.feature_access_overrides o
  WHERE o.feature_key = _feature_key;

  IF v_override IN ('free', 'premium', 'premium_beta', 'developer', 'disabled') THEN
    v_required := v_override;
  END IF;

  RETURN CASE v_required
    WHEN 'free' THEN true
    WHEN 'premium' THEN v_role IN ('premium', 'premium_beta', 'developer')
    WHEN 'premium_beta' THEN v_role IN ('premium_beta', 'developer')
    WHEN 'developer' THEN v_role = 'developer'
    ELSE false
  END;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.has_feature_access(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_feature_access(uuid, text) TO authenticated, service_role;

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
