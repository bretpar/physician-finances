-- Annual Financial Setup (Phase 4).
-- One durable setup record per account and target year, plus the single
-- transactional activation function. Nothing here changes existing rows.

CREATE TABLE public.annual_financial_setups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  organization_id uuid REFERENCES public.organizations(id),
  target_year integer NOT NULL CHECK (target_year BETWEEN 2020 AND 2100),
  -- 'draft' until the first successful activation, then 'active'.
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active')),
  current_step smallint NOT NULL DEFAULT 1 CHECK (current_step BETWEEN 1 AND 5),
  draft_version integer NOT NULL DEFAULT 1,
  draft_inputs jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Bumped by trigger whenever the draft changes; activation must name it.
  revision integer NOT NULL DEFAULT 1,
  -- The inputs last applied to the active plan.
  active_inputs jsonb,
  active_revision integer,
  activated_at timestamptz,
  -- First approved plan: written once, never changed afterwards.
  first_approved_baseline jsonb,
  first_approved_at timestamptz,
  -- Safe retries: the key and result of the last successful activation.
  activation_key text,
  activation_result jsonb,
  -- The saved revision the live plan was approved from, and every key ever
  -- used: one reviewed revision is applied once, whatever key is sent.
  activated_from_revision integer,
  used_activation_keys text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT annual_financial_setups_user_year_unique UNIQUE (user_id, target_year)
);

CREATE INDEX annual_financial_setups_org_idx ON public.annual_financial_setups(organization_id);

-- The app may read its own record and write ONLY the draft columns. Status,
-- active inputs and the baseline are written by the activation function.
-- New tables in this schema start with full access for signed-in and
-- signed-out roles, so that is removed first: column grants alone add nothing.
REVOKE ALL ON public.annual_financial_setups FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.annual_financial_setups TO authenticated;
GRANT INSERT (user_id, organization_id, target_year, current_step, draft_version, draft_inputs)
  ON public.annual_financial_setups TO authenticated;
GRANT UPDATE (current_step, draft_version, draft_inputs)
  ON public.annual_financial_setups TO authenticated;
GRANT ALL ON public.annual_financial_setups TO service_role;

ALTER TABLE public.annual_financial_setups ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owners can view their annual setup"
ON public.annual_financial_setups FOR SELECT TO authenticated
USING (user_id = (SELECT auth.uid()));

CREATE POLICY "Owners can start their annual setup"
ON public.annual_financial_setups FOR INSERT TO authenticated
WITH CHECK (
  user_id = (SELECT auth.uid())
  AND (organization_id IS NULL OR organization_id IN (SELECT public.get_user_org_ids((SELECT auth.uid()))))
);

CREATE POLICY "Owners can update their annual setup draft"
ON public.annual_financial_setups FOR UPDATE TO authenticated
USING (user_id = (SELECT auth.uid()))
WITH CHECK (user_id = (SELECT auth.uid()));

-- Second line of defence behind the grants. Only the activation function
-- (which marks its own transaction) may change anything but the draft
-- columns; the first approved plan can never be changed by anyone.
CREATE OR REPLACE FUNCTION public.annual_financial_setups_guard()
RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE
  _activating boolean := current_user NOT IN ('authenticated', 'anon')
    AND COALESCE(current_setting('app.annual_setup_activating', true), '') = NEW.id::text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'draft' OR NEW.revision IS DISTINCT FROM 1
       OR NEW.active_inputs IS NOT NULL OR NEW.active_revision IS NOT NULL OR NEW.activated_at IS NOT NULL
       OR NEW.first_approved_baseline IS NOT NULL OR NEW.first_approved_at IS NOT NULL
       OR NEW.activation_key IS NOT NULL OR NEW.activation_result IS NOT NULL
       OR NEW.activated_from_revision IS NOT NULL OR NEW.used_activation_keys IS DISTINCT FROM '{}'::text[] THEN
      RAISE EXCEPTION 'An annual setup starts as a draft' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.target_year IS DISTINCT FROM OLD.target_year OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'An annual setup cannot be moved to another account or year' USING ERRCODE = '42501';
  END IF;
  IF OLD.first_approved_baseline IS NOT NULL
     AND NEW.first_approved_baseline IS DISTINCT FROM OLD.first_approved_baseline THEN
    RAISE EXCEPTION 'The first approved annual plan cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF OLD.first_approved_at IS NOT NULL AND NEW.first_approved_at IS DISTINCT FROM OLD.first_approved_at THEN
    RAISE EXCEPTION 'The first approved annual plan cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'active' AND NEW.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'An approved annual setup stays approved' USING ERRCODE = '42501';
  END IF;
  IF NOT _activating AND (
       NEW.status IS DISTINCT FROM OLD.status
    OR NEW.revision IS DISTINCT FROM OLD.revision
    OR NEW.active_inputs IS DISTINCT FROM OLD.active_inputs
    OR NEW.active_revision IS DISTINCT FROM OLD.active_revision
    OR NEW.activated_at IS DISTINCT FROM OLD.activated_at
    OR NEW.first_approved_baseline IS DISTINCT FROM OLD.first_approved_baseline
    OR NEW.first_approved_at IS DISTINCT FROM OLD.first_approved_at
    OR NEW.activation_key IS DISTINCT FROM OLD.activation_key
    OR NEW.activation_result IS DISTINCT FROM OLD.activation_result
    OR NEW.activated_from_revision IS DISTINCT FROM OLD.activated_from_revision
    OR NEW.used_activation_keys IS DISTINCT FROM OLD.used_activation_keys
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  ) THEN
    RAISE EXCEPTION 'Only approving a plan can change its approval status' USING ERRCODE = '42501';
  END IF;
  -- The revision is never set by a caller: it moves when the draft changes
  -- and on every approval, so an approved revision can never be sent again.
  NEW.revision := OLD.revision + CASE
    WHEN NEW.draft_inputs IS DISTINCT FROM OLD.draft_inputs OR NEW.activation_key IS DISTINCT FROM OLD.activation_key THEN 1 ELSE 0 END;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER annual_financial_setups_guard
BEFORE INSERT OR UPDATE ON public.annual_financial_setups
FOR EACH ROW EXECUTE FUNCTION public.annual_financial_setups_guard();

-- Whether this account may change a row. Never true on an unknown: a legacy
-- row without an organization belongs only to the account that created it.
CREATE OR REPLACE FUNCTION public.annual_setup_owns_row(_uid uuid, _row_user uuid, _row_org uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT COALESCE(
    _uid IS NOT NULL AND CASE
      WHEN _row_org IS NULL THEN _row_user = _uid
      ELSE EXISTS (SELECT 1 FROM public.get_user_org_ids(_uid) AS o(id) WHERE o.id = _row_org)
    END,
    false);
$$;

-- Another active schedule of the same company, pay type and pay frequency
-- whose pay dates overlap this one (a one-time schedule is its single date).
CREATE OR REPLACE FUNCTION public.annual_setup_overlapping_schedule(_uid uuid, _stream_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT o.id
    FROM public.projected_income_streams s
    JOIN public.projected_income_streams o
      ON o.id <> s.id AND o.is_active
     AND o.source_id IS NOT DISTINCT FROM s.source_id
     AND lower(trim(o.company)) = lower(trim(s.company))
     AND o.pay_frequency = s.pay_frequency
     AND COALESCE(o.custom_interval_days, 0) = COALESCE(s.custom_interval_days, 0)
     AND o.ui_income_subtype IS NOT DISTINCT FROM s.ui_income_subtype
     AND public.annual_setup_owns_row(_uid, o.user_id, o.organization_id)
     AND daterange(o.start_date, CASE WHEN o.pay_frequency = 'single' THEN o.start_date WHEN o.end_date IS NULL THEN NULL ELSE GREATEST(o.end_date, o.start_date) END, '[]')
      && daterange(s.start_date, CASE WHEN s.pay_frequency = 'single' THEN s.start_date WHEN s.end_date IS NULL THEN NULL ELSE GREATEST(s.end_date, s.start_date) END, '[]')
   WHERE s.id = _stream_id
   LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.annual_financial_setups_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.annual_setup_owns_row(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.annual_setup_overlapping_schedule(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Activation: applies one approved plan atomically, or nothing at all.
--
-- _plan (all ids are generated by the app, so a retry inserts nothing twice):
--   new_companies   [{id, name, company_type, source_kind, employee_role, pay_frequency, advanced_field_visibility, current_extra_w4_withholding}]
--   end_streams     [{id, end_date}]
--   update_streams  [{id, fields}]            -- schedules with no recorded paycheck yet
--   new_streams     [{id, source_id, fields}] -- new and successor schedules
--   new_bonuses     [{id, stream_id, name, amount, taxes_withheld, frequency, scheduled_date}]
--   company_meta    [{id, patch, employee_role?, current_extra_w4_withholding?}] -- patch is merged into advanced_field_visibility
--   prior_year_tax_input  {priorYearTax, priorYearAgi, basis} | null
-- _next_draft is the draft rewritten to point at the applied schedules; it
-- becomes both the draft and the active inputs, so a later revision starts
-- from what is live.
--
-- Enforced here whatever the app sends:
--   * every company, schedule and bonus must belong to the caller (unknown = refused);
--   * nothing dated before January 1 of the setup's year changes, new pay starts inside that year,
--     and a schedule with a recorded paycheck is never rewritten or ended before that paycheck;
--   * a new or changed schedule may not overlap the same company's schedule of the same kind;
--   * one saved revision is approved once: the same key repeats the saved result, any other key is refused.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activate_annual_financial_setup(
  _setup_id uuid,
  _expected_revision integer,
  _activation_key text,
  _plan jsonb,
  _next_draft jsonb,
  _baseline jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _setup public.annual_financial_setups%ROWTYPE;
  _item jsonb;
  _f jsonb;
  _stream public.projected_income_streams%ROWTYPE;
  _company public.companies%ROWTYPE;
  _bonus public.projected_bonus_events%ROWTYPE;
  _existing uuid;
  _source uuid;
  _id uuid;
  _d date;
  _ys date;
  _ye date;
  _today date;
  _tz text;
  _year text;
  _before_year boolean;
  _result jsonb;
  _created_streams integer := 0;
  _ended_streams integer := 0;
  _updated_streams integer := 0;
  _created_companies integer := 0;
  _created_bonuses integer := 0;
  _stale constant text := 'This setup changed in another window. Reload it and review the plan again.';
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  IF _setup_id IS NULL OR _expected_revision IS NULL THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  IF _activation_key IS NULL OR length(_activation_key) < 8 THEN RAISE EXCEPTION 'An activation key is required'; END IF;
  IF _plan IS NULL OR jsonb_typeof(_plan) <> 'object' THEN RAISE EXCEPTION 'The plan is missing'; END IF;
  IF _next_draft IS NULL OR jsonb_typeof(_next_draft) <> 'object' THEN RAISE EXCEPTION 'The plan inputs are missing'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(_plan) k WHERE k NOT IN
      ('new_companies', 'end_streams', 'update_streams', 'new_streams', 'new_bonuses', 'company_meta', 'prior_year_tax_input')) THEN
    RAISE EXCEPTION 'This plan contains a change that approval cannot apply. Reload the setup and review it again.';
  END IF;

  SELECT * INTO _setup FROM public.annual_financial_setups WHERE id = _setup_id FOR UPDATE;
  IF NOT FOUND OR _setup.user_id IS DISTINCT FROM _uid THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  -- New rows are saved under the setup's organization: the caller must still belong to it.
  IF _setup.organization_id IS NOT NULL AND NOT public.annual_setup_owns_row(_uid, _uid, _setup.organization_id) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  -- Safe retry of the call that already succeeded: same key, same reviewed revision.
  -- It applies nothing, so it stays safe even if access changed afterwards.
  IF _setup.activation_key = _activation_key AND _setup.activation_result IS NOT NULL
     AND _setup.activated_from_revision IS NOT DISTINCT FROM _expected_revision THEN
    RETURN _setup.activation_result || jsonb_build_object('retried', true);
  END IF;
  -- Approval writes Income Planner schedules, so it uses the Planner's own
  -- entitlement (including Admin overrides), never a separate setup rule.
  IF NOT public.has_feature_access(_uid, 'pageIncomePlanner') THEN
    RAISE EXCEPTION 'Income Planner access is required to approve this plan.' USING ERRCODE = '42501';
  END IF;
  -- The same reviewed revision under another key, or a key that was already used.
  IF _setup.activated_from_revision IS NOT DISTINCT FROM _expected_revision
     OR _activation_key = ANY (_setup.used_activation_keys) THEN
    RAISE EXCEPTION 'This plan was already approved. Reload the setup to see the approved plan.';
  END IF;
  IF _setup.revision IS DISTINCT FROM _expected_revision THEN RAISE EXCEPTION '%', _stale; END IF;
  IF _setup.first_approved_baseline IS NULL AND (_baseline IS NULL OR jsonb_typeof(_baseline) <> 'object') THEN
    RAISE EXCEPTION 'The plan summary is missing. Reload the setup and review the plan again.';
  END IF;
  IF (_next_draft->>'targetYear') IS DISTINCT FROM _setup.target_year::text THEN
    RAISE EXCEPTION 'This plan is for another year. Reload the setup and review the plan again.';
  END IF;

  _year := _setup.target_year::text;
  _ys := make_date(_setup.target_year, 1, 1);
  _ye := make_date(_setup.target_year, 12, 31);
  -- "Today" for the account: its saved time zone, else the latest place on Earth,
  -- so an approval before the year begins is never treated as made during it.
  SELECT t.timezone INTO _tz FROM public.tax_settings t
   WHERE t.user_id = _uid AND t.timezone IN (SELECT name FROM pg_timezone_names) LIMIT 1;
  _today := CASE WHEN _tz IS NOT NULL THEN (now() AT TIME ZONE _tz)::date ELSE (now() AT TIME ZONE 'UTC' - interval '12 hours')::date END;
  _before_year := COALESCE(_today < _ys, true);

  -- New companies (reuse a saved company with the same name instead of duplicating it).
  FOR _item IN SELECT * FROM jsonb_array_elements(COALESCE(_plan->'new_companies', '[]'::jsonb)) LOOP
    IF COALESCE(trim(_item->>'name'), '') = '' THEN RAISE EXCEPTION 'A new company needs a name'; END IF;
    _id := (_item->>'id')::uuid;
    IF _id IS NULL THEN RAISE EXCEPTION 'A new company in this plan is incomplete. Reload the setup.'; END IF;
    SELECT * INTO _company FROM public.companies WHERE id = _id;
    IF FOUND THEN
      -- Only a repeat of this account's own company is skipped.
      IF NOT public.annual_setup_owns_row(_uid, _company.user_id, _company.organization_id)
         OR lower(trim(_company.name)) IS DISTINCT FROM lower(trim(_item->>'name')) THEN
        RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
      END IF;
      CONTINUE;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.companies c
       WHERE c.archived_at IS NULL
         AND lower(trim(c.name)) = lower(trim(_item->>'name'))
         AND public.annual_setup_owns_row(_uid, c.user_id, c.organization_id)
    ) THEN
      RAISE EXCEPTION 'A company named "%" already exists. Choose it instead of adding it again.', _item->>'name';
    END IF;
    INSERT INTO public.companies (id, user_id, organization_id, name, company_type, source_kind, employee_role, pay_frequency, advanced_field_visibility, current_extra_w4_withholding)
    VALUES (
      _id, _uid, _setup.organization_id, trim(_item->>'name'),
      _item->>'company_type', COALESCE(_item->>'source_kind', 'w2_employer'),
      NULLIF(_item->>'employee_role', ''), NULLIF(_item->>'pay_frequency', ''),
      COALESCE(_item->'advanced_field_visibility', '{}'::jsonb),
      COALESCE((_item->>'current_extra_w4_withholding')::numeric, 0)
    );
    _created_companies := _created_companies + 1;
  END LOOP;

  -- Schedules that end on a date. A paycheck already recorded after that date blocks the whole plan.
  FOR _item IN SELECT * FROM jsonb_array_elements(COALESCE(_plan->'end_streams', '[]'::jsonb)) LOOP
    _d := (_item->>'end_date')::date;
    SELECT * INTO _stream FROM public.projected_income_streams WHERE id = (_item->>'id')::uuid FOR UPDATE;
    IF NOT FOUND OR NOT public.annual_setup_owns_row(_uid, _stream.user_id, _stream.organization_id) THEN
      RAISE EXCEPTION 'An income schedule in this plan no longer exists. Reload the setup.';
    END IF;
    IF _d IS NULL THEN RAISE EXCEPTION 'The end date for % is missing.', _stream.company; END IF;
    IF _stream.end_date IS NOT DISTINCT FROM _d THEN CONTINUE; END IF; -- already ends there
    -- The last day of the earlier year is the earliest end: anything before it, or
    -- reviving a schedule that ended earlier, would change the earlier year.
    IF _d < _ys - 1 OR (_stream.end_date IS NOT NULL AND _stream.end_date < _ys - 1) THEN
      RAISE EXCEPTION '%: a % plan can only change pay from January 1, %. Change earlier pay in the Planner.', _stream.company, _year, _year;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.planner_conversions pc
       WHERE pc.stream_id = _stream.id
         AND (pc.status = 'converted' OR pc.income_entry_id IS NOT NULL OR pc.transaction_id IS NOT NULL)
         AND pc.occurrence_date > _d
    ) THEN
      RAISE EXCEPTION 'A paycheck from % was already recorded after %. Choose a later date.', _stream.company, _d;
    END IF;
    IF _d < _stream.start_date THEN
      RAISE EXCEPTION 'The end date for % is before its first pay date.', _stream.company;
    END IF;
    UPDATE public.projected_income_streams SET end_date = _d WHERE id = _stream.id;
    _ended_streams := _ended_streams + 1;
  END LOOP;

  -- Schedules changed in place: only one that starts in the setup's year and has nothing recorded.
  FOR _item IN SELECT * FROM jsonb_array_elements(COALESCE(_plan->'update_streams', '[]'::jsonb)) LOOP
    _f := _item->'fields';
    IF _f IS NULL OR jsonb_typeof(_f) <> 'object' THEN RAISE EXCEPTION 'An income schedule in this plan is incomplete. Reload the setup.'; END IF;
    SELECT * INTO _stream FROM public.projected_income_streams WHERE id = (_item->>'id')::uuid FOR UPDATE;
    IF NOT FOUND OR NOT public.annual_setup_owns_row(_uid, _stream.user_id, _stream.organization_id) THEN
      RAISE EXCEPTION 'An income schedule in this plan no longer exists. Reload the setup.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.planner_conversions pc
       WHERE pc.stream_id = _stream.id
         AND (pc.status = 'converted' OR pc.income_entry_id IS NOT NULL OR pc.transaction_id IS NOT NULL)
    ) THEN
      RAISE EXCEPTION 'A paycheck from % was recorded since this plan was prepared. Reload the setup.', _stream.company;
    END IF;
    _d := COALESCE((_f->>'start_date')::date, _stream.start_date);
    IF _stream.start_date < _ys OR _d < _ys OR _d > _ye THEN
      RAISE EXCEPTION '%: a % plan can only change pay dated in %. Change other years in the Planner.', _stream.company, _year, _year;
    END IF;
    IF _stream.end_date IS NOT NULL AND _stream.end_date < _d THEN
      RAISE EXCEPTION 'The end date for % is before its first pay date.', _stream.company;
    END IF;
    UPDATE public.projected_income_streams SET
      pay_frequency = COALESCE(_f->>'pay_frequency', pay_frequency),
      custom_interval_days = CASE WHEN _f ? 'custom_interval_days' THEN (_f->>'custom_interval_days')::integer ELSE custom_interval_days END,
      start_date = _d,
      paycheck_amount = COALESCE((_f->>'paycheck_amount')::numeric, paycheck_amount),
      taxes_withheld = COALESCE((_f->>'taxes_withheld')::numeric, taxes_withheld),
      federal_withholding = COALESCE((_f->>'federal_withholding')::numeric, federal_withholding),
      state_withholding = COALESCE((_f->>'state_withholding')::numeric, state_withholding),
      ss_withholding = COALESCE((_f->>'ss_withholding')::numeric, ss_withholding),
      medicare_withholding = COALESCE((_f->>'medicare_withholding')::numeric, medicare_withholding),
      retirement_401k = COALESCE((_f->>'retirement_401k')::numeric, retirement_401k),
      employer_retirement_contribution = COALESCE((_f->>'employer_retirement_contribution')::numeric, employer_retirement_contribution),
      pre_tax_deductions = COALESCE((_f->>'pre_tax_deductions')::numeric, pre_tax_deductions),
      healthcare_deduction = COALESCE((_f->>'healthcare_deduction')::numeric, healthcare_deduction),
      hsa_contribution = COALESCE((_f->>'hsa_contribution')::numeric, hsa_contribution),
      additional_tax_reserve = COALESCE((_f->>'additional_tax_reserve')::numeric, additional_tax_reserve),
      forecast_expense_per_period = COALESCE((_f->>'forecast_expense_per_period')::numeric, forecast_expense_per_period),
      notes = COALESCE(_f->>'notes', notes)
    WHERE id = _stream.id;
    IF _stream.is_active AND public.annual_setup_overlapping_schedule(_uid, _stream.id) IS NOT NULL THEN
      RAISE EXCEPTION '% already has a schedule of this kind on those dates. End that one first, or change this plan.', _stream.company;
    END IF;
    _updated_streams := _updated_streams + 1;
  END LOOP;

  -- New and successor schedules. The id comes from the app, so a retry adds nothing.
  FOR _item IN SELECT * FROM jsonb_array_elements(COALESCE(_plan->'new_streams', '[]'::jsonb)) LOOP
    _f := _item->'fields';
    IF _f IS NULL OR jsonb_typeof(_f) <> 'object' THEN RAISE EXCEPTION 'An income schedule in this plan is incomplete. Reload the setup.'; END IF;
    _id := (_item->>'id')::uuid;
    _source := NULLIF(_item->>'source_id', '')::uuid;
    _d := (_f->>'start_date')::date;
    IF _id IS NULL OR _source IS NULL OR _d IS NULL OR COALESCE(trim(_f->>'company'), '') = '' THEN
      RAISE EXCEPTION 'An income schedule in this plan is incomplete. Reload the setup.';
    END IF;
    SELECT * INTO _company FROM public.companies WHERE id = _source;
    IF NOT FOUND OR NOT public.annual_setup_owns_row(_uid, _company.user_id, _company.organization_id) THEN
      RAISE EXCEPTION 'A company in this plan no longer exists. Reload the setup.';
    END IF;
    IF _d < _ys OR _d > _ye THEN
      RAISE EXCEPTION '%: its first pay date must be in %.', _f->>'company', _year;
    END IF;
    IF NULLIF(_f->>'end_date', '')::date < _d THEN
      RAISE EXCEPTION 'The end date for % is before its first pay date.', _f->>'company';
    END IF;
    SELECT * INTO _stream FROM public.projected_income_streams WHERE id = _id;
    IF FOUND THEN
      -- Only a repeat of this account's own, identical schedule is skipped.
      IF NOT public.annual_setup_owns_row(_uid, _stream.user_id, _stream.organization_id) THEN
        RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
      END IF;
      IF _stream.source_id IS DISTINCT FROM _source OR _stream.start_date IS DISTINCT FROM _d THEN
        RAISE EXCEPTION 'An income schedule in this plan was already applied differently. Reload the setup.';
      END IF;
      CONTINUE;
    END IF;
    -- The same schedule must not exist twice for one company.
    IF EXISTS (
      SELECT 1 FROM public.projected_income_streams s
       WHERE s.is_active AND s.source_id IS NOT DISTINCT FROM _source
         AND lower(trim(s.company)) = lower(trim(_f->>'company'))
         AND s.start_date = _d
         AND s.pay_frequency = _f->>'pay_frequency'
         AND public.annual_setup_owns_row(_uid, s.user_id, s.organization_id)
    ) THEN
      RAISE EXCEPTION 'An income schedule for % starting % already exists.', _f->>'company', _f->>'start_date';
    END IF;
    INSERT INTO public.projected_income_streams (
      id, user_id, organization_id, company, company_type, source_id, ui_income_subtype,
      pay_frequency, custom_interval_days, start_date, end_date, paycheck_amount, taxes_withheld,
      federal_withholding, state_withholding, ss_withholding, medicare_withholding,
      retirement_401k, employer_retirement_contribution, pre_tax_deductions, healthcare_deduction,
      hsa_contribution, additional_tax_reserve, forecast_expense_per_period, notes, is_active, include_in_tax
    ) VALUES (
      _id, _uid, _setup.organization_id, _f->>'company', _f->>'company_type', _source, _f->>'ui_income_subtype',
      _f->>'pay_frequency', NULLIF(_f->>'custom_interval_days', '')::integer, _d, NULLIF(_f->>'end_date', '')::date,
      COALESCE((_f->>'paycheck_amount')::numeric, 0), COALESCE((_f->>'taxes_withheld')::numeric, 0),
      COALESCE((_f->>'federal_withholding')::numeric, 0), COALESCE((_f->>'state_withholding')::numeric, 0),
      COALESCE((_f->>'ss_withholding')::numeric, 0), COALESCE((_f->>'medicare_withholding')::numeric, 0),
      COALESCE((_f->>'retirement_401k')::numeric, 0), COALESCE((_f->>'employer_retirement_contribution')::numeric, 0),
      COALESCE((_f->>'pre_tax_deductions')::numeric, 0), COALESCE((_f->>'healthcare_deduction')::numeric, 0),
      COALESCE((_f->>'hsa_contribution')::numeric, 0), COALESCE((_f->>'additional_tax_reserve')::numeric, 0),
      COALESCE((_f->>'forecast_expense_per_period')::numeric, 0), COALESCE(_f->>'notes', ''), true, true
    );
    -- It may not run alongside the same company's schedule of the same kind (the one it replaces must end first).
    IF public.annual_setup_overlapping_schedule(_uid, _id) IS NOT NULL THEN
      RAISE EXCEPTION '% already has a schedule of this kind on those dates. End that one first, or change this plan.', _f->>'company';
    END IF;
    _created_streams := _created_streams + 1;
  END LOOP;

  -- Anticipated bonuses, dated in the setup's year, on schedules owned by this account.
  FOR _item IN SELECT * FROM jsonb_array_elements(COALESCE(_plan->'new_bonuses', '[]'::jsonb)) LOOP
    _id := (_item->>'id')::uuid;
    _d := (_item->>'scheduled_date')::date;
    SELECT * INTO _stream FROM public.projected_income_streams WHERE id = (_item->>'stream_id')::uuid;
    IF NOT FOUND OR _id IS NULL OR NOT public.annual_setup_owns_row(_uid, _stream.user_id, _stream.organization_id) THEN
      RAISE EXCEPTION 'A bonus in this plan belongs to an income schedule that no longer exists.';
    END IF;
    IF _d IS NULL OR _d < _ys OR _d > _ye THEN
      RAISE EXCEPTION '%: its date must be in %.', COALESCE(_item->>'name', 'A bonus'), _year;
    END IF;
    SELECT * INTO _bonus FROM public.projected_bonus_events WHERE id = _id;
    IF FOUND THEN
      -- Only a repeat of the same bonus on the same schedule is skipped.
      IF _bonus.stream_id IS DISTINCT FROM _stream.id OR _bonus.scheduled_date IS DISTINCT FROM _d THEN
        RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
      END IF;
      CONTINUE;
    END IF;
    -- The same bonus must not exist twice on one schedule.
    IF EXISTS (
      SELECT 1 FROM public.projected_bonus_events b
       WHERE b.stream_id = _stream.id
         AND b.scheduled_date = _d
         AND b.amount = COALESCE((_item->>'amount')::numeric, 0)
         AND lower(trim(b.name)) = lower(trim(COALESCE(_item->>'name', 'Bonus')))
    ) THEN
      RAISE EXCEPTION '% on % is already in your Planner.', COALESCE(_item->>'name', 'A bonus'), _item->>'scheduled_date';
    END IF;
    INSERT INTO public.projected_bonus_events (id, stream_id, user_id, organization_id, name, amount, taxes_withheld, frequency, scheduled_date)
    VALUES (_id, _stream.id, _uid, _setup.organization_id, COALESCE(_item->>'name', 'Bonus'),
            COALESCE((_item->>'amount')::numeric, 0), COALESCE((_item->>'taxes_withheld')::numeric, 0),
            COALESCE(_item->>'frequency', 'one-time'), _d);
    _created_bonuses := _created_bonuses + 1;
  END LOOP;

  -- Employer settings used by the plan (Form W-4 entries and similar): merged, never replaced.
  FOR _item IN SELECT * FROM jsonb_array_elements(COALESCE(_plan->'company_meta', '[]'::jsonb)) LOOP
    SELECT * INTO _company FROM public.companies WHERE id = (_item->>'id')::uuid FOR UPDATE;
    IF NOT FOUND OR NOT public.annual_setup_owns_row(_uid, _company.user_id, _company.organization_id) THEN
      RAISE EXCEPTION 'A company in this plan no longer exists. Reload the setup.';
    END IF;
    _f := COALESCE(_item->'patch', '{}'::jsonb);
    IF jsonb_typeof(_f) <> 'object' THEN RAISE EXCEPTION 'A company in this plan is incomplete. Reload the setup.'; END IF;
    -- Before the setup's year begins nothing about the running year may change:
    -- the employer's own Form W-4 entries, extra withholding and who works the job stay as saved.
    IF _before_year AND (
         NULLIF(_item->>'employee_role', '') IS NOT NULL
      OR (_item->>'current_extra_w4_withholding') IS NOT NULL
      OR ((_f ? 'w4_elections') AND (_f->'w4_elections') IS DISTINCT FROM (_company.advanced_field_visibility->'w4_elections'))
    ) THEN
      RAISE EXCEPTION '%: these employer settings start in %. Reload the setup and review the plan again.', _company.name, _year;
    END IF;
    -- Elections saved by starting year: an earlier year's entry is never rewritten
    -- before the setup's year begins, and a later year's entry is never rewritten at all.
    IF (_f ? 'annual_elections') AND EXISTS (
      SELECT 1
        FROM (SELECT jsonb_object_keys(CASE WHEN jsonb_typeof(_f->'annual_elections') = 'object' THEN _f->'annual_elections' ELSE '{}'::jsonb END) AS k
              UNION
              SELECT jsonb_object_keys(CASE WHEN jsonb_typeof(_company.advanced_field_visibility->'annual_elections') = 'object'
                                            THEN _company.advanced_field_visibility->'annual_elections' ELSE '{}'::jsonb END)) keys
       WHERE (_f->'annual_elections'->keys.k) IS DISTINCT FROM (_company.advanced_field_visibility->'annual_elections'->keys.k)
         AND (CASE WHEN keys.k ~ '^[0-9]{4}$' THEN keys.k::integer END) IS DISTINCT FROM _setup.target_year
         AND COALESCE(_before_year OR (CASE WHEN keys.k ~ '^[0-9]{4}$' THEN keys.k::integer END) > _setup.target_year, true)
    ) THEN
      RAISE EXCEPTION '%: a % plan can only change employer settings for %. Reload the setup and review the plan again.', _company.name, _year, _year;
    END IF;
    UPDATE public.companies c
       SET advanced_field_visibility = COALESCE(c.advanced_field_visibility, '{}'::jsonb) || _f,
           employee_role = COALESCE(NULLIF(_item->>'employee_role', ''), c.employee_role),
           current_extra_w4_withholding = COALESCE((_item->>'current_extra_w4_withholding')::numeric, c.current_extra_w4_withholding)
     WHERE c.id = _company.id;
  END LOOP;

  -- Prior-year figures for this tax year's safe-harbor test (other years untouched).
  IF jsonb_typeof(_plan->'prior_year_tax_input') = 'object' THEN
    UPDATE public.tax_settings
       SET prior_year_tax_inputs = COALESCE(prior_year_tax_inputs, '{}'::jsonb)
           || jsonb_build_object(_setup.target_year::text, _plan->'prior_year_tax_input')
     WHERE user_id = _uid;
  END IF;

  _result := jsonb_build_object(
    'activation_key', _activation_key,
    'created_companies', _created_companies,
    'created_streams', _created_streams,
    'ended_streams', _ended_streams,
    'updated_streams', _updated_streams,
    'created_bonuses', _created_bonuses
  );

  -- Marks this transaction as the activation, for the setup record's guard.
  PERFORM set_config('app.annual_setup_activating', _setup.id::text, true);
  UPDATE public.annual_financial_setups SET
    status = 'active',
    draft_inputs = _next_draft,
    active_inputs = _next_draft,
    activated_at = now(),
    first_approved_baseline = COALESCE(first_approved_baseline, _baseline),
    first_approved_at = COALESCE(first_approved_at, now()),
    activation_key = _activation_key,
    activation_result = _result,
    activated_from_revision = _expected_revision,
    used_activation_keys = array_append(used_activation_keys, _activation_key)
  WHERE id = _setup.id;
  -- The guard moved the revision past the approved one; record it as the live one.
  UPDATE public.annual_financial_setups SET active_revision = revision WHERE id = _setup.id;
  PERFORM set_config('app.annual_setup_activating', '', true);

  RETURN _result;
END;
$$;

REVOKE ALL ON FUNCTION public.activate_annual_financial_setup(uuid, integer, text, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_annual_financial_setup(uuid, integer, text, jsonb, jsonb, jsonb) TO authenticated;
