CREATE OR REPLACE FUNCTION public.has_feature_access(_user_id uuid, _feature_key text)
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

DROP POLICY IF EXISTS student_loans_select_own ON public.student_loans;
DROP POLICY IF EXISTS student_loans_insert_own ON public.student_loans;
DROP POLICY IF EXISTS student_loans_update_own ON public.student_loans;
DROP POLICY IF EXISTS student_loans_delete_own ON public.student_loans;

CREATE POLICY student_loans_select_own ON public.student_loans
FOR SELECT TO authenticated
USING (
  user_id = (select auth.uid())
  AND (select public.has_feature_access((select auth.uid()), 'studentLoanPlanner'))
);
CREATE POLICY student_loans_insert_own ON public.student_loans
FOR INSERT TO authenticated
WITH CHECK (
  user_id = (select auth.uid())
  AND (select public.has_feature_access((select auth.uid()), 'studentLoanPlanner'))
);
CREATE POLICY student_loans_update_own ON public.student_loans
FOR UPDATE TO authenticated
USING (
  user_id = (select auth.uid())
  AND (select public.has_feature_access((select auth.uid()), 'studentLoanPlanner'))
)
WITH CHECK (
  user_id = (select auth.uid())
  AND (select public.has_feature_access((select auth.uid()), 'studentLoanPlanner'))
);
CREATE POLICY student_loans_delete_own ON public.student_loans
FOR DELETE TO authenticated
USING (
  user_id = (select auth.uid())
  AND (select public.has_feature_access((select auth.uid()), 'studentLoanPlanner'))
);

DROP POLICY IF EXISTS "Owner fallback select projected_income_streams" ON public.projected_income_streams;
DROP POLICY IF EXISTS "Owner fallback insert projected_income_streams" ON public.projected_income_streams;
DROP POLICY IF EXISTS "Owner fallback update projected_income_streams" ON public.projected_income_streams;
DROP POLICY IF EXISTS "Owner fallback delete projected_income_streams" ON public.projected_income_streams;
DROP POLICY IF EXISTS "Users can view org projected streams" ON public.projected_income_streams;
DROP POLICY IF EXISTS "Users can create org projected streams" ON public.projected_income_streams;
DROP POLICY IF EXISTS "Users can update org projected streams" ON public.projected_income_streams;
DROP POLICY IF EXISTS "Users can delete org projected streams" ON public.projected_income_streams;

CREATE POLICY "Owner fallback select projected_income_streams" ON public.projected_income_streams
FOR SELECT TO authenticated
USING (
  user_id = (select auth.uid()) AND organization_id IS NULL
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Owner fallback insert projected_income_streams" ON public.projected_income_streams
FOR INSERT TO authenticated
WITH CHECK (
  user_id = (select auth.uid()) AND organization_id IS NULL
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Owner fallback update projected_income_streams" ON public.projected_income_streams
FOR UPDATE TO authenticated
USING (
  user_id = (select auth.uid()) AND organization_id IS NULL
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
)
WITH CHECK (
  user_id = (select auth.uid()) AND organization_id IS NULL
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Owner fallback delete projected_income_streams" ON public.projected_income_streams
FOR DELETE TO authenticated
USING (
  user_id = (select auth.uid()) AND organization_id IS NULL
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Users can view org projected streams" ON public.projected_income_streams
FOR SELECT TO authenticated
USING (
  organization_id IN (SELECT public.get_user_org_ids((select auth.uid())))
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Users can create org projected streams" ON public.projected_income_streams
FOR INSERT TO authenticated
WITH CHECK (
  organization_id IN (SELECT public.get_user_org_ids((select auth.uid())))
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Users can update org projected streams" ON public.projected_income_streams
FOR UPDATE TO authenticated
USING (
  organization_id IN (SELECT public.get_user_org_ids((select auth.uid())))
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
)
WITH CHECK (
  organization_id IN (SELECT public.get_user_org_ids((select auth.uid())))
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Users can delete org projected streams" ON public.projected_income_streams
FOR DELETE TO authenticated
USING (
  organization_id IN (SELECT public.get_user_org_ids((select auth.uid())))
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);

DROP POLICY IF EXISTS "Owner fallback select planner_conversions" ON public.planner_conversions;
DROP POLICY IF EXISTS "Owner fallback insert planner_conversions" ON public.planner_conversions;
DROP POLICY IF EXISTS "Owner fallback update planner_conversions" ON public.planner_conversions;
DROP POLICY IF EXISTS "Owner fallback delete planner_conversions" ON public.planner_conversions;
DROP POLICY IF EXISTS "Users can view org planner_conversions" ON public.planner_conversions;
DROP POLICY IF EXISTS "Users can create org planner_conversions" ON public.planner_conversions;
DROP POLICY IF EXISTS "Users can update org planner_conversions" ON public.planner_conversions;
DROP POLICY IF EXISTS "Users can delete org planner_conversions" ON public.planner_conversions;

CREATE POLICY "Owner fallback select planner_conversions" ON public.planner_conversions
FOR SELECT TO authenticated
USING (
  user_id = (select auth.uid()) AND organization_id IS NULL
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Owner fallback insert planner_conversions" ON public.planner_conversions
FOR INSERT TO authenticated
WITH CHECK (
  user_id = (select auth.uid()) AND organization_id IS NULL
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Owner fallback update planner_conversions" ON public.planner_conversions
FOR UPDATE TO authenticated
USING (
  user_id = (select auth.uid()) AND organization_id IS NULL
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
)
WITH CHECK (
  user_id = (select auth.uid()) AND organization_id IS NULL
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Owner fallback delete planner_conversions" ON public.planner_conversions
FOR DELETE TO authenticated
USING (
  user_id = (select auth.uid()) AND organization_id IS NULL
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Users can view org planner_conversions" ON public.planner_conversions
FOR SELECT TO authenticated
USING (
  organization_id IN (SELECT public.get_user_org_ids((select auth.uid())))
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Users can create org planner_conversions" ON public.planner_conversions
FOR INSERT TO authenticated
WITH CHECK (
  organization_id IN (SELECT public.get_user_org_ids((select auth.uid())))
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Users can update org planner_conversions" ON public.planner_conversions
FOR UPDATE TO authenticated
USING (
  organization_id IN (SELECT public.get_user_org_ids((select auth.uid())))
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
)
WITH CHECK (
  organization_id IN (SELECT public.get_user_org_ids((select auth.uid())))
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);
CREATE POLICY "Users can delete org planner_conversions" ON public.planner_conversions
FOR DELETE TO authenticated
USING (
  organization_id IN (SELECT public.get_user_org_ids((select auth.uid())))
  AND (select public.has_feature_access((select auth.uid()), 'pageIncomePlanner'))
);

CREATE OR REPLACE FUNCTION public.enforce_forecasting_automation_access()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.auto_convert_future_income_to_ledger
     AND (TG_OP = 'INSERT' OR OLD.auto_convert_future_income_to_ledger IS DISTINCT FROM NEW.auto_convert_future_income_to_ledger)
     AND auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.has_feature_access(auth.uid(), 'forecastingAutomation') THEN
    RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS enforce_forecasting_automation_access_trigger ON public.tax_settings;
CREATE TRIGGER enforce_forecasting_automation_access_trigger
BEFORE INSERT OR UPDATE OF auto_convert_future_income_to_ledger ON public.tax_settings
FOR EACH ROW EXECUTE FUNCTION public.enforce_forecasting_automation_access();

CREATE OR REPLACE FUNCTION public.enforce_planner_income_access()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF (NEW.origin_type = 'planner_converted' OR NEW.origin_planner_conversion_id IS NOT NULL)
     AND (TG_OP = 'INSERT' OR ROW(NEW.origin_type, NEW.origin_planner_conversion_id) IS DISTINCT FROM ROW(OLD.origin_type, OLD.origin_planner_conversion_id))
     AND auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.has_feature_access(auth.uid(), 'pageIncomePlanner') THEN
    RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS enforce_planner_income_access_trigger ON public.income_entries;
CREATE TRIGGER enforce_planner_income_access_trigger
BEFORE INSERT OR UPDATE OF origin_type, origin_planner_conversion_id ON public.income_entries
FOR EACH ROW EXECUTE FUNCTION public.enforce_planner_income_access();

CREATE OR REPLACE FUNCTION public.sync_income_hsa_atomic(p_income_entry_id uuid, p_employee_amount numeric, p_employer_amount numeric, p_contribution_date date DEFAULT NULL::date, p_company_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_entry            public.income_entries%ROWTYPE;
  v_caller           uuid := auth.uid();
  v_date             date;
  v_company          uuid;
  v_year             integer;
  v_employee_id      uuid;
  v_employer_id      uuid;
BEGIN
  IF v_caller IS NULL AND current_setting('role', true) IS DISTINCT FROM 'service_role'
     AND current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;

  IF p_income_entry_id IS NULL THEN
    RAISE EXCEPTION 'income_entry_id is required' USING ERRCODE = '22004';
  END IF;

  SELECT * INTO v_entry FROM public.income_entries WHERE id = p_income_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'income_entry % not found', p_income_entry_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_caller IS NOT NULL AND v_caller <> v_entry.user_id THEN
    RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
  END IF;

  v_date    := COALESCE(p_contribution_date, v_entry.income_date);
  v_company := COALESCE(p_company_id, v_entry.source_id);
  v_year    := EXTRACT(YEAR FROM v_date)::int;

  IF v_caller IS NOT NULL AND v_company IS NOT NULL AND NOT public.can_access_company(v_company) THEN
    RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
  END IF;

  IF p_employee_amount IS NOT NULL THEN
    IF p_employee_amount > 0 THEN
      INSERT INTO public.hsa_contributions (
        user_id, organization_id, contribution_date, amount,
        company_id, income_entry_id,
        source_type, created_from, tax_year,
        contribution_type, linked_income_entry_role, notes
      ) VALUES (
        v_entry.user_id, v_entry.organization_id, v_date, p_employee_amount,
        v_company, p_income_entry_id,
        'payroll', 'income', v_year,
        'employee_payroll', 'employee', p_notes
      )
      ON CONFLICT (income_entry_id, contribution_type)
      WHERE income_entry_id IS NOT NULL
      DO UPDATE SET
        amount            = EXCLUDED.amount,
        contribution_date = EXCLUDED.contribution_date,
        company_id        = EXCLUDED.company_id,
        tax_year          = EXCLUDED.tax_year,
        organization_id   = EXCLUDED.organization_id,
        source_type       = 'payroll',
        linked_income_entry_role = 'employee',
        updated_at        = now()
      RETURNING id INTO v_employee_id;
    ELSE
      DELETE FROM public.hsa_contributions
       WHERE income_entry_id = p_income_entry_id
         AND contribution_type = 'employee_payroll'
       RETURNING NULL::uuid INTO v_employee_id;
      v_employee_id := NULL;
    END IF;
  ELSE
    SELECT id INTO v_employee_id
      FROM public.hsa_contributions
     WHERE income_entry_id = p_income_entry_id
       AND contribution_type = 'employee_payroll';
  END IF;

  IF p_employer_amount IS NOT NULL THEN
    IF p_employer_amount > 0 THEN
      INSERT INTO public.hsa_contributions (
        user_id, organization_id, contribution_date, amount,
        company_id, income_entry_id,
        source_type, created_from, tax_year,
        contribution_type, linked_income_entry_role, notes
      ) VALUES (
        v_entry.user_id, v_entry.organization_id, v_date, p_employer_amount,
        v_company, p_income_entry_id,
        'payroll', 'income', v_year,
        'employer', 'employer', p_notes
      )
      ON CONFLICT (income_entry_id, contribution_type)
      WHERE income_entry_id IS NOT NULL
      DO UPDATE SET
        amount            = EXCLUDED.amount,
        contribution_date = EXCLUDED.contribution_date,
        company_id        = EXCLUDED.company_id,
        tax_year          = EXCLUDED.tax_year,
        organization_id   = EXCLUDED.organization_id,
        source_type       = 'payroll',
        linked_income_entry_role = 'employer',
        updated_at        = now()
      RETURNING id INTO v_employer_id;
    ELSE
      DELETE FROM public.hsa_contributions
       WHERE income_entry_id = p_income_entry_id
         AND contribution_type = 'employer'
       RETURNING NULL::uuid INTO v_employer_id;
      v_employer_id := NULL;
    END IF;
  ELSE
    SELECT id INTO v_employer_id
      FROM public.hsa_contributions
     WHERE income_entry_id = p_income_entry_id
       AND contribution_type = 'employer';
  END IF;

  UPDATE public.income_entries
     SET linked_hsa_contribution_id          = v_employee_id,
         linked_employer_hsa_contribution_id = v_employer_id
   WHERE id = p_income_entry_id
     AND (
       COALESCE(linked_hsa_contribution_id, '00000000-0000-0000-0000-000000000000'::uuid)
          IS DISTINCT FROM COALESCE(v_employee_id, '00000000-0000-0000-0000-000000000000'::uuid)
       OR COALESCE(linked_employer_hsa_contribution_id, '00000000-0000-0000-0000-000000000000'::uuid)
         IS DISTINCT FROM COALESCE(v_employer_id, '00000000-0000-0000-0000-000000000000'::uuid)
     );

  RETURN jsonb_build_object(
    'income_entry_id', p_income_entry_id,
    'employee_id',     v_employee_id,
    'employer_id',     v_employer_id
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.sync_income_hsa_atomic(uuid, numeric, numeric, date, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_income_hsa_atomic(uuid, numeric, numeric, date, uuid, text) TO authenticated, service_role;
