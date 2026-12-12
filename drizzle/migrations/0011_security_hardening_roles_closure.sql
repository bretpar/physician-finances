-- 1. Only an owner may add an owner membership.
DROP POLICY IF EXISTS "Admins/owners can insert org members" ON public.organization_members;
CREATE POLICY "Admins/owners can insert org members"
  ON public.organization_members
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_admin_or_owner(auth.uid(), organization_id)
    AND (role <> 'owner'::public.app_role
         OR public.has_org_role(auth.uid(), organization_id, 'owner'::public.app_role))
  );

-- 2. Lookup helpers answer only about the caller (or for trusted server-side callers).
CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = _user_id
      AND role = _role
      AND (
        _user_id = auth.uid()
        OR auth.role() = 'service_role'
        OR (auth.role() IS NULL AND session_user <> 'authenticator')
      )
  );
$function$;

CREATE OR REPLACE FUNCTION public.get_user_org_ids(_user_id uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT organization_id FROM public.organization_members
  WHERE user_id = _user_id
    AND (
      _user_id = auth.uid()
      OR auth.role() = 'service_role'
      OR (auth.role() IS NULL AND session_user <> 'authenticator')
    );
$function$;

CREATE OR REPLACE FUNCTION public.is_org_admin_or_owner(_user_id uuid, _org_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_members
    WHERE user_id = _user_id AND organization_id = _org_id AND role IN ('owner', 'admin')
      AND (
        _user_id = auth.uid()
        OR auth.role() = 'service_role'
        OR (auth.role() IS NULL AND session_user <> 'authenticator')
      )
  );
$function$;

-- 3. Closing / reopening a company requires a Developer account, as the Settings screen does.
CREATE OR REPLACE FUNCTION public.close_company(_company_id uuid, _closed_on date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _co record; _id uuid;
BEGIN
  IF _closed_on IS NULL THEN RAISE EXCEPTION 'Closure date is required'; END IF;
  IF public.get_my_account_role() IS DISTINCT FROM 'developer' THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  IF NOT public.can_access_company(_company_id) THEN RAISE EXCEPTION 'Not authorized'; END IF;
  SELECT * INTO _co FROM public.companies WHERE id = _company_id;
  IF _co.archived_at IS NOT NULL OR _co.merged_into_company_id IS NOT NULL THEN
    RAISE EXCEPTION 'This company was archived or merged and cannot be closed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_closure_periods WHERE company_id = _company_id AND reopened_on IS NULL) THEN
    RAISE EXCEPTION 'This company is already closed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_closure_periods WHERE company_id = _company_id AND reopened_on > _closed_on) THEN
    RAISE EXCEPTION 'Closure date must be after the company''s most recent reopening';
  END IF;
  INSERT INTO public.company_closure_periods (company_id, user_id, organization_id, closed_on)
  VALUES (_company_id, auth.uid(), _co.organization_id, _closed_on)
  RETURNING id INTO _id;
  RETURN _id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reopen_company(_company_id uuid, _reopened_on date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _p record;
BEGIN
  IF _reopened_on IS NULL THEN RAISE EXCEPTION 'Reopen date is required'; END IF;
  IF public.get_my_account_role() IS DISTINCT FROM 'developer' THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  IF NOT public.can_access_company(_company_id) THEN RAISE EXCEPTION 'Not authorized'; END IF;
  SELECT * INTO _p FROM public.company_closure_periods
   WHERE company_id = _company_id AND reopened_on IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This company is not closed'; END IF;
  IF _reopened_on <= _p.closed_on THEN
    RAISE EXCEPTION 'Reopen date must be after the closure date';
  END IF;
  UPDATE public.company_closure_periods SET reopened_on = _reopened_on WHERE id = _p.id;
  RETURN _p.id;
END;
$function$;

-- 4. A bank account's default company must belong to the same user or their organization.
CREATE OR REPLACE FUNCTION public.enforce_plaid_account_company_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.default_company_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.default_company_id IS NOT DISTINCT FROM OLD.default_company_id THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.companies c
    WHERE c.id = NEW.default_company_id
      AND (
        c.user_id = NEW.user_id
        OR c.organization_id IN (
          SELECT m.organization_id FROM public.organization_members m WHERE m.user_id = NEW.user_id
        )
      )
  ) THEN
    RAISE EXCEPTION 'Default company does not belong to this account' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.enforce_plaid_account_company_owner() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_plaid_account_company_owner ON public.plaid_accounts;
CREATE TRIGGER enforce_plaid_account_company_owner
  BEFORE INSERT OR UPDATE OF default_company_id ON public.plaid_accounts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plaid_account_company_owner();