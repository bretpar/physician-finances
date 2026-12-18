-- Release-blocker checks for pending migration 0012 (run by run.sh on a throwaway database).
-- The setup year is next calendar year, so every "before the year begins" rule applies today.
\set ON_ERROR_STOP 0
\pset tuples_only on
\pset format unaligned
\set A '11111111-1111-4111-8111-111111111111'
\set B '99999999-9999-4999-8999-999999999999'

CREATE TABLE public.t_cfg AS SELECT extract(year FROM now())::int + 1 AS y;
-- d(0,'01-08') = January 8 of the setup year; d(-1, ...) the year before; d(1, ...) the year after.
CREATE FUNCTION public.d(_off int, _md text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT (y + _off)::text || '-' || _md FROM public.t_cfg $$;
CREATE FUNCTION public.yr() RETURNS int LANGUAGE sql STABLE AS $$ SELECT y FROM public.t_cfg $$;
-- Everything an approval could change, as one value.
CREATE FUNCTION public.t_state() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5(
    COALESCE((SELECT jsonb_agg(to_jsonb(s) - 'updated_at' ORDER BY s.id)::text FROM public.projected_income_streams s), '') ||
    COALESCE((SELECT jsonb_agg(to_jsonb(c) - 'updated_at' ORDER BY c.id)::text FROM public.companies c), '') ||
    COALESCE((SELECT jsonb_agg(to_jsonb(b) - 'updated_at' ORDER BY b.id)::text FROM public.projected_bonus_events b), '') ||
    COALESCE((SELECT jsonb_agg(to_jsonb(t) - 'updated_at' ORDER BY t.id)::text FROM public.tax_settings t), '') ||
    COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id)::text FROM public.planner_conversions p), '')) $$;
-- One approval attempt. _expect NULL = must succeed; otherwise the refusal must match it.
CREATE FUNCTION public.t_act(_label text, _expect text, _setup uuid, _rev int, _key text, _plan jsonb,
                             _baseline jsonb DEFAULT '{"plan":"first"}', _draft jsonb DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE _r jsonb;
BEGIN
  BEGIN
    _r := public.activate_annual_financial_setup(_setup, _rev, _key, _plan,
            COALESCE(_draft, jsonb_build_object('targetYear', public.yr(), 'appliedBy', _key)), _baseline);
  EXCEPTION WHEN OTHERS THEN
    IF _expect IS NOT NULL AND SQLERRM ILIKE _expect THEN RETURN 'PASS  ' || _label || '  -> refused: ' || SQLERRM; END IF;
    RETURN 'FAIL  ' || _label || '  -> ' || CASE WHEN _expect IS NULL THEN 'refused: ' ELSE 'unexpected error: ' END || SQLERRM;
  END;
  IF _expect IS NULL THEN RETURN 'PASS  ' || _label || '  -> ' || _r::text; END IF;
  RETURN 'FAIL  ' || _label || '  -> was allowed: ' || _r::text;
END $$;

-- ── Saved data ────────────────────────────────────────────────────────────
-- Account A: member of organization O (so its organization list is not empty),
-- with its own legacy records that have no organization.
INSERT INTO public.organizations (id, name, owner_user_id) VALUES
  ('0a000000-0000-4000-8000-000000000001', 'A household', :'A'),
  ('0b000000-0000-4000-8000-000000000001', 'B household', :'B');
INSERT INTO public.organization_members VALUES ('0a000000-0000-4000-8000-000000000001', :'A'), ('0b000000-0000-4000-8000-000000000001', :'B');
INSERT INTO public.companies (id, user_id, organization_id, name, company_type, employee_role, current_extra_w4_withholding, advanced_field_visibility) VALUES
  ('ca000000-0000-4000-8000-000000000001', :'A', NULL, 'Hospital A', 'w2', 'primary', 100,
     jsonb_build_object('w4_elections', '{"filingStatus":"single"}'::jsonb,
                        'annual_elections', jsonb_build_object((public.yr() - 1)::text, '{"extraW4":75}'::jsonb))),
  ('cb000000-0000-4000-8000-000000000001', :'B', NULL, 'Clinic B (legacy, no organization)', 'w2', 'primary', 0, '{}'),
  ('cb000000-0000-4000-8000-000000000002', :'B', '0b000000-0000-4000-8000-000000000001', 'Clinic B (organization)', 'w2', 'primary', 0, '{}');
INSERT INTO public.projected_income_streams (id, user_id, organization_id, source_id, company, company_type, ui_income_subtype, pay_frequency, start_date, end_date, paycheck_amount, federal_withholding, retirement_401k) VALUES
  -- A: the running-year schedule, one that ended mid-year, one starting in the setup year with a recorded paycheck, one starting in the setup year with nothing recorded.
  ('5a000000-0000-4000-8000-000000000001', :'A', NULL, 'ca000000-0000-4000-8000-000000000001', 'Hospital A', 'w2', 'w2_user', 'biweekly', public.d(-1, '01-09')::date, NULL, 20000, 5000, 900),
  ('5a000000-0000-4000-8000-000000000002', :'A', NULL, 'ca000000-0000-4000-8000-000000000001', 'Hospital A', 'w2', 'w2_user', 'monthly',  public.d(-1, '01-15')::date, public.d(-1, '06-30')::date, 3000, 0, 0),
  ('5a000000-0000-4000-8000-000000000003', :'A', NULL, 'ca000000-0000-4000-8000-000000000001', 'Hospital A', 'w2', 'w2_user', 'weekly',   public.d(0, '01-02')::date, NULL, 1000, 0, 0),
  ('5a000000-0000-4000-8000-000000000004', :'A', NULL, 'ca000000-0000-4000-8000-000000000001', 'Hospital A', 'w2', 'w2_user', 'semimonthly', public.d(0, '02-15')::date, NULL, 1500, 0, 0),
  ('5a000000-0000-4000-8000-000000000005', :'A', NULL, 'ca000000-0000-4000-8000-000000000001', 'Hospital A', 'w2', 'w2_user', 'quarterly', public.d(-1, '03-31')::date, NULL, 2500, 0, 0),
  -- B: a legacy schedule with no organization, and one in B's organization. Both start in the setup year, so only ownership can refuse them.
  ('5b000000-0000-4000-8000-000000000001', :'B', NULL, 'cb000000-0000-4000-8000-000000000001', 'Clinic B (legacy, no organization)', 'w2', 'w2_user', 'biweekly', public.d(0, '01-08')::date, NULL, 9000, 0, 0),
  ('5b000000-0000-4000-8000-000000000002', :'B', '0b000000-0000-4000-8000-000000000001', 'cb000000-0000-4000-8000-000000000002', 'Clinic B (organization)', 'w2', 'w2_user', 'biweekly', public.d(0, '01-08')::date, NULL, 9000, 0, 0);
INSERT INTO public.tax_settings (user_id, filing_status, last_year_tax) VALUES (:'A', 'single', 90000), (:'B', 'single', 50000);
INSERT INTO public.planner_conversions (user_id, stream_id, occurrence_date, ledger_bucket, status, income_entry_id) VALUES
  (:'A', '5a000000-0000-4000-8000-000000000001', public.d(-1, '12-18')::date, 'personal', 'converted', NULL),
  (:'A', '5a000000-0000-4000-8000-000000000003', public.d(0, '02-13')::date, 'personal', 'needs_review', gen_random_uuid());
GRANT SELECT ON public.t_cfg TO authenticated, anon;

\echo
\echo == 1. Restricted column writes (grants)
SELECT public.t_ok('signed-in role has no table-wide UPDATE, DELETE or TRUNCATE',
  NOT has_table_privilege('authenticated', 'public.annual_financial_setups', 'UPDATE')
  AND NOT has_table_privilege('authenticated', 'public.annual_financial_setups', 'DELETE')
  AND NOT has_table_privilege('authenticated', 'public.annual_financial_setups', 'TRUNCATE')
  AND NOT has_table_privilege('authenticated', 'public.annual_financial_setups', 'INSERT'));
SELECT public.t_ok('signed-out role has no access to the table at all',
  NOT has_any_column_privilege('anon', 'public.annual_financial_setups', 'SELECT')
  AND NOT has_any_column_privilege('anon', 'public.annual_financial_setups', 'INSERT')
  AND NOT has_any_column_privilege('anon', 'public.annual_financial_setups', 'UPDATE')
  AND NOT has_table_privilege('anon', 'public.annual_financial_setups', 'DELETE'));
SELECT public.t_ok('signed-in role may update exactly the three draft columns',
  (SELECT array_agg(column_name::text ORDER BY column_name::text) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'annual_financial_setups'
      AND has_column_privilege('authenticated', 'public.annual_financial_setups', column_name::text, 'UPDATE'))
  = ARRAY['current_step', 'draft_inputs', 'draft_version']);
SELECT public.t_ok('signed-out and public roles cannot call the activation function; signed-in can',
  NOT has_function_privilege('anon', 'public.activate_annual_financial_setup(uuid, integer, text, jsonb, jsonb, jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.activate_annual_financial_setup(uuid, integer, text, jsonb, jsonb, jsonb)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.activate_annual_financial_setup(uuid, integer, text, jsonb, jsonb, jsonb)', 'EXECUTE')
  AND COALESCE(NOT has_function_privilege('authenticated', to_regprocedure('public.annual_setup_owns_row(uuid, uuid, uuid)')::oid, 'EXECUTE'), false));

SET ROLE authenticated;
SET request.jwt.claim.sub = :'A';
SELECT public.t_fails('cannot create a setup that is already approved',
  format($$INSERT INTO public.annual_financial_setups (user_id, target_year, status, draft_inputs) VALUES (auth.uid(), %s, 'active', '{}')$$, public.yr()), '%permission denied%');
SELECT public.t_fails('cannot create a setup with a baseline',
  format($$INSERT INTO public.annual_financial_setups (user_id, target_year, first_approved_baseline) VALUES (auth.uid(), %s, '{}')$$, public.yr()), '%permission denied%');
SELECT public.t_fails('cannot create a setup for another account',
  format($$INSERT INTO public.annual_financial_setups (user_id, target_year) VALUES ('99999999-9999-4999-8999-999999999999', %s)$$, public.yr()), '%row-level security%');
INSERT INTO public.annual_financial_setups (user_id, target_year, current_step, draft_version, draft_inputs)
  SELECT auth.uid(), public.yr(), 5, 1, jsonb_build_object('targetYear', public.yr(), 'v', 1);
SELECT id AS setup, revision AS rev FROM public.annual_financial_setups \gset
SELECT public.t_fails('cannot set status', $$UPDATE public.annual_financial_setups SET status = 'active'$$, '%permission denied%');
SELECT public.t_fails('cannot set the approved baseline', $$UPDATE public.annual_financial_setups SET first_approved_baseline = '{"forged":true}'$$, '%permission denied%');
SELECT public.t_fails('cannot set the active inputs', $$UPDATE public.annual_financial_setups SET active_inputs = '{}'$$, '%permission denied%');
SELECT public.t_fails('cannot set the revision', $$UPDATE public.annual_financial_setups SET revision = 99$$, '%permission denied%');
SELECT public.t_fails('cannot set the activation key or result', $$UPDATE public.annual_financial_setups SET activation_key = 'afs-forged-key', activation_result = '{}'$$, '%permission denied%');
SELECT public.t_fails('cannot clear the used keys or approved revision', $$UPDATE public.annual_financial_setups SET used_activation_keys = '{}', activated_from_revision = NULL$$, '%permission denied%');
SELECT public.t_fails('cannot move it to another year, account or organization', $$UPDATE public.annual_financial_setups SET target_year = 2030, user_id = '99999999-9999-4999-8999-999999999999', organization_id = NULL$$, '%permission denied%');
SELECT public.t_fails('cannot delete it', $$DELETE FROM public.annual_financial_setups$$, '%permission denied%');
UPDATE public.annual_financial_setups SET current_step = 4, draft_inputs = jsonb_build_object('targetYear', public.yr(), 'v', 2);
SELECT public.t_ok('saving the draft still works and moves the revision by one',
  (SELECT revision = :rev + 1 AND status = 'draft' AND current_step = 4 FROM public.annual_financial_setups));
SELECT revision AS rev FROM public.annual_financial_setups \gset

SET request.jwt.claim.sub = :'B';
SELECT public.t_ok('another account cannot see the setup', (SELECT count(*) = 0 FROM public.annual_financial_setups));
UPDATE public.annual_financial_setups SET draft_inputs = '{"hijacked":true}';
SET request.jwt.claim.sub = :'A';
SELECT public.t_ok('another account cannot change its draft', (SELECT revision = :rev AND NOT draft_inputs ? 'hijacked' FROM public.annual_financial_setups));
RESET ROLE; SET ROLE anon; RESET request.jwt.claim.sub;
SELECT public.t_fails('signed out: cannot read setups', $$SELECT count(*) FROM public.annual_financial_setups$$, '%permission denied%');
RESET ROLE;
-- Behind the grants: even a role with full table access cannot change approval status outside the activation function.
SELECT public.t_fails('guard: status cannot change outside approval', $$UPDATE public.annual_financial_setups SET status = 'active'$$, '%Only approving a plan%');
SELECT public.t_fails('guard: baseline cannot be written outside approval', $$UPDATE public.annual_financial_setups SET first_approved_baseline = '{"forged":true}'$$, '%Only approving a plan%');
SELECT public.t_fails('guard: revision cannot be set', $$UPDATE public.annual_financial_setups SET revision = 1$$, '%Only approving a plan%');
SELECT set_config('app.annual_setup_activating', :'setup', false) IS NOT NULL AS flag_set \gset
SET ROLE authenticated;
SET request.jwt.claim.sub = :'A';
SELECT public.t_fails('a signed-in caller cannot pose as the activation function', $$UPDATE public.annual_financial_setups SET status = 'active'$$, '%permission denied%');
RESET ROLE;
SELECT set_config('app.annual_setup_activating', '', false) IS NOT NULL AS flag_cleared \gset
SELECT public.t_state() AS before \gset

\echo
\echo == 2. Unauthorized access through the activation function
SET ROLE anon; RESET request.jwt.claim.sub;
SELECT public.t_fails('signed out: cannot call activation',
  format($$SELECT public.activate_annual_financial_setup(%L, %s, 'afs-anon-key-0001', '{}', '{}', '{}')$$, :'setup', :rev), '%permission denied%');
RESET ROLE; SET ROLE authenticated;
SET request.jwt.claim.sub = :'B';
SELECT public.t_act('another account cannot approve this setup', 'Not authorized', :'setup', :rev, 'afs-intruder-key-1', '{}');
SET request.jwt.claim.sub = :'A';
SELECT public.t_act('unknown setup', 'Not authorized', gen_random_uuid(), :rev, 'afs-unknown-setup-1', '{}');
SELECT public.t_act('missing revision', 'Not authorized', :'setup', NULL, 'afs-missing-rev-01', '{}');
SELECT public.t_act('cannot end another account''s legacy schedule (no organization)', '%no longer exists%', :'setup', :rev, 'afs-legacy-end-001',
  jsonb_build_object('end_streams', jsonb_build_array(jsonb_build_object('id', '5b000000-0000-4000-8000-000000000001', 'end_date', public.d(0, '03-31')))));
SELECT public.t_act('cannot rewrite another account''s legacy schedule', '%no longer exists%', :'setup', :rev, 'afs-legacy-upd-001',
  jsonb_build_object('update_streams', jsonb_build_array(jsonb_build_object('id', '5b000000-0000-4000-8000-000000000001', 'fields', '{"paycheck_amount": 1}'::jsonb))));
SELECT public.t_act('cannot add a schedule to another account''s legacy company', '%no longer exists%', :'setup', :rev, 'afs-legacy-new-001',
  jsonb_build_object('new_streams', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'source_id', 'cb000000-0000-4000-8000-000000000001',
    'fields', jsonb_build_object('company', 'Clinic B', 'company_type', 'w2', 'pay_frequency', 'monthly', 'start_date', public.d(0, '02-01'), 'paycheck_amount', 1)))));
SELECT public.t_act('cannot add a bonus to another account''s legacy schedule', '%no longer exists%', :'setup', :rev, 'afs-legacy-bonus-01',
  jsonb_build_object('new_bonuses', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'stream_id', '5b000000-0000-4000-8000-000000000001', 'name', 'Bonus', 'amount', 5, 'scheduled_date', public.d(0, '03-15')))));
SELECT public.t_act('cannot change another account''s legacy company settings', '%no longer exists%', :'setup', :rev, 'afs-legacy-meta-001',
  jsonb_build_object('company_meta', jsonb_build_array(jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000001', 'patch', '{"show_hsa": true}'::jsonb))));
SELECT public.t_act('cannot end a schedule in an organization the caller is not in', '%no longer exists%', :'setup', :rev, 'afs-other-org-0001',
  jsonb_build_object('end_streams', jsonb_build_array(jsonb_build_object('id', '5b000000-0000-4000-8000-000000000002', 'end_date', public.d(0, '03-31')))));
SELECT public.t_act('cannot change a company in an organization the caller is not in', '%no longer exists%', :'setup', :rev, 'afs-other-org-0002',
  jsonb_build_object('company_meta', jsonb_build_array(jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000002', 'patch', '{"show_hsa": true}'::jsonb))));
SELECT public.t_act('cannot claim another account''s schedule id as "already applied"', 'Not authorized', :'setup', :rev, 'afs-claim-id-00001',
  jsonb_build_object('new_streams', jsonb_build_array(jsonb_build_object('id', '5b000000-0000-4000-8000-000000000001', 'source_id', 'ca000000-0000-4000-8000-000000000001',
    'fields', jsonb_build_object('company', 'Hospital A', 'company_type', 'w2', 'pay_frequency', 'monthly', 'start_date', public.d(0, '02-01'))))));
SELECT public.t_act('cannot claim another account''s company id as a new company', 'Not authorized', :'setup', :rev, 'afs-claim-co-00001',
  jsonb_build_object('new_companies', jsonb_build_array(jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000001', 'name', 'Clinic B (legacy, no organization)', 'company_type', 'w2'))));

\echo
\echo == 3. Out-of-year changes, recorded paychecks and overlapping schedules
SELECT public.t_act('cannot end the running-year schedule before December 31', '%can only change pay from January 1%', :'setup', :rev, 'afs-early-end-0001',
  jsonb_build_object('end_streams', jsonb_build_array(jsonb_build_object('id', '5a000000-0000-4000-8000-000000000001', 'end_date', public.d(-1, '12-19')))));
SELECT public.t_act('cannot reopen a schedule that ended in the earlier year', '%can only change pay from January 1%', :'setup', :rev, 'afs-revive-000001',
  jsonb_build_object('end_streams', jsonb_build_array(jsonb_build_object('id', '5a000000-0000-4000-8000-000000000002', 'end_date', public.d(0, '03-31')))));
SELECT public.t_act('cannot add a schedule starting in the earlier year', '%must be in%', :'setup', :rev, 'afs-early-new-0001',
  jsonb_build_object('new_streams', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'source_id', 'ca000000-0000-4000-8000-000000000001',
    'fields', jsonb_build_object('company', 'Hospital A', 'company_type', 'w2', 'pay_frequency', 'monthly', 'start_date', public.d(-1, '12-15'), 'paycheck_amount', 500)))));
SELECT public.t_act('cannot add a schedule starting after the setup year', '%must be in%', :'setup', :rev, 'afs-late-new-00001',
  jsonb_build_object('new_streams', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'source_id', 'ca000000-0000-4000-8000-000000000001',
    'fields', jsonb_build_object('company', 'Hospital A', 'company_type', 'w2', 'pay_frequency', 'monthly', 'start_date', public.d(1, '01-05'), 'paycheck_amount', 500)))));
SELECT public.t_act('cannot rewrite a schedule that began in the earlier year', '%can only change pay dated in%', :'setup', :rev, 'afs-early-upd-0001',
  jsonb_build_object('update_streams', jsonb_build_array(jsonb_build_object('id', '5a000000-0000-4000-8000-000000000005', 'fields', '{"paycheck_amount": 9999}'::jsonb))));
SELECT public.t_act('cannot move a setup-year schedule back into the earlier year', '%can only change pay dated in%', :'setup', :rev, 'afs-early-upd-0002',
  jsonb_build_object('update_streams', jsonb_build_array(jsonb_build_object('id', '5a000000-0000-4000-8000-000000000004', 'fields', jsonb_build_object('start_date', public.d(-1, '11-15'))))));
SELECT public.t_act('cannot add a bonus dated in the earlier year', '%must be in%', :'setup', :rev, 'afs-early-bonus-01',
  jsonb_build_object('new_bonuses', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'stream_id', '5a000000-0000-4000-8000-000000000001', 'name', 'Year-end bonus', 'amount', 5000, 'scheduled_date', public.d(-1, '12-23')))));
SELECT public.t_act('cannot add a bonus dated after the setup year', '%must be in%', :'setup', :rev, 'afs-late-bonus-001',
  jsonb_build_object('new_bonuses', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'stream_id', '5a000000-0000-4000-8000-000000000001', 'name', 'Later bonus', 'amount', 5000, 'scheduled_date', public.d(1, '02-01')))));
SELECT public.t_act('before the year: cannot change who works the job', '%employer settings start in%', :'setup', :rev, 'afs-early-role-001',
  jsonb_build_object('company_meta', jsonb_build_array(jsonb_build_object('id', 'ca000000-0000-4000-8000-000000000001', 'patch', '{}'::jsonb, 'employee_role', 'spouse'))));
SELECT public.t_act('before the year: cannot change extra withholding', '%employer settings start in%', :'setup', :rev, 'afs-early-extra-01',
  jsonb_build_object('company_meta', jsonb_build_array(jsonb_build_object('id', 'ca000000-0000-4000-8000-000000000001', 'patch', '{}'::jsonb, 'current_extra_w4_withholding', 400))));
SELECT public.t_act('before the year: cannot change the saved Form W-4 entries', '%employer settings start in%', :'setup', :rev, 'afs-early-w4-00001',
  jsonb_build_object('company_meta', jsonb_build_array(jsonb_build_object('id', 'ca000000-0000-4000-8000-000000000001', 'patch', '{"w4_elections": {"filingStatus": "married"}}'::jsonb))));
SELECT public.t_act('cannot rewrite an earlier year''s dated elections', '%can only change employer settings for%', :'setup', :rev, 'afs-early-elect-01',
  jsonb_build_object('company_meta', jsonb_build_array(jsonb_build_object('id', 'ca000000-0000-4000-8000-000000000001',
    'patch', jsonb_build_object('annual_elections', jsonb_build_object((public.yr() - 1)::text, '{"extraW4": 999}'::jsonb, public.yr()::text, '{"extraW4": 250}'::jsonb))))));
SELECT public.t_act('cannot drop an earlier year''s dated elections', '%can only change employer settings for%', :'setup', :rev, 'afs-early-elect-02',
  jsonb_build_object('company_meta', jsonb_build_array(jsonb_build_object('id', 'ca000000-0000-4000-8000-000000000001',
    'patch', jsonb_build_object('annual_elections', jsonb_build_object(public.yr()::text, '{"extraW4": 250}'::jsonb))))));
SELECT public.t_act('cannot end a schedule before a paycheck already recorded from it', '%already recorded after%', :'setup', :rev, 'afs-recorded-end-1',
  jsonb_build_object('end_streams', jsonb_build_array(jsonb_build_object('id', '5a000000-0000-4000-8000-000000000003', 'end_date', public.d(0, '01-31')))));
SELECT public.t_act('cannot rewrite a schedule that has a recorded paycheck', '%was recorded since%', :'setup', :rev, 'afs-recorded-upd-1',
  jsonb_build_object('update_streams', jsonb_build_array(jsonb_build_object('id', '5a000000-0000-4000-8000-000000000003', 'fields', '{"paycheck_amount": 1}'::jsonb))));
SELECT public.t_act('cannot add a schedule that overlaps the one it should replace', '%already has a schedule of this kind%', :'setup', :rev, 'afs-overlap-new-01',
  jsonb_build_object('new_streams', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'source_id', 'ca000000-0000-4000-8000-000000000001',
    'fields', jsonb_build_object('company', 'Hospital A', 'company_type', 'w2', 'ui_income_subtype', 'w2_user', 'pay_frequency', 'biweekly', 'start_date', public.d(0, '01-08'), 'paycheck_amount', 21000)))));
SELECT public.t_act('cannot change a schedule into one that overlaps another', '%already has a schedule of this kind%', :'setup', :rev, 'afs-overlap-upd-01',
  jsonb_build_object('update_streams', jsonb_build_array(jsonb_build_object('id', '5a000000-0000-4000-8000-000000000004', 'fields', '{"pay_frequency": "biweekly"}'::jsonb))));
SELECT public.t_act('cannot send a kind of change approval does not know', '%cannot apply%', :'setup', :rev, 'afs-unknown-key-01',
  '{"delete_streams": [{"id": "5a000000-0000-4000-8000-000000000001"}]}');
SELECT public.t_act('cannot approve inputs for another year', '%another year%', :'setup', :rev, 'afs-wrong-year-001', '{}', '{"plan":"first"}', '{"targetYear": 1999}');
SELECT public.t_act('first approval needs the plan summary', '%summary is missing%', :'setup', :rev, 'afs-no-baseline-01', '{}', NULL);
RESET ROLE;
SELECT public.t_ok('nothing changed after every refusal above (schedules, companies, bonuses, tax settings, recorded paychecks)', public.t_state() = :'before');
SELECT public.t_ok('the setup is still an unapproved draft at the same revision',
  (SELECT status = 'draft' AND revision = :rev AND activation_key IS NULL AND first_approved_baseline IS NULL FROM public.annual_financial_setups));

\echo
\echo == 4. Approval, safe retry and duplicate activation
CREATE TABLE public.t_plan AS SELECT jsonb_build_object(
  'new_companies', jsonb_build_array(jsonb_build_object('id', 'cc000000-0000-4000-8000-000000000001', 'name', 'Locums LLC', 'company_type', '1099_schedule_c', 'source_kind', '1099_schedule_c')),
  'end_streams', jsonb_build_array(jsonb_build_object('id', '5a000000-0000-4000-8000-000000000001', 'end_date', public.d(0, '01-07'))),
  'new_streams', jsonb_build_array(
    jsonb_build_object('id', '5c000000-0000-4000-8000-000000000001', 'source_id', 'ca000000-0000-4000-8000-000000000001',
      'fields', jsonb_build_object('company', 'Hospital A', 'company_type', 'w2', 'ui_income_subtype', 'w2_user', 'pay_frequency', 'biweekly', 'start_date', public.d(0, '01-08'), 'paycheck_amount', 21000, 'federal_withholding', 5200, 'retirement_401k', 900)),
    jsonb_build_object('id', '5c000000-0000-4000-8000-000000000002', 'source_id', 'cc000000-0000-4000-8000-000000000001',
      'fields', jsonb_build_object('company', 'Locums LLC', 'company_type', '1099', 'ui_income_subtype', '1099_schedule_c', 'pay_frequency', 'monthly', 'start_date', public.d(0, '01-15'), 'paycheck_amount', 4000))),
  'new_bonuses', jsonb_build_array(jsonb_build_object('id', 'b0000000-0000-4000-8000-000000000001', 'stream_id', '5c000000-0000-4000-8000-000000000001', 'name', 'Spring bonus', 'amount', 5000, 'scheduled_date', public.d(0, '03-15'))),
  'company_meta', jsonb_build_array(jsonb_build_object('id', 'ca000000-0000-4000-8000-000000000001',
    'patch', jsonb_build_object('annual_elections', jsonb_build_object((public.yr() - 1)::text, '{"extraW4": 75}'::jsonb, public.yr()::text, '{"extraW4": 250, "employeeRole": "spouse"}'::jsonb)))),
  'prior_year_tax_input', '{"priorYearTax": 88000, "priorYearAgi": 400000, "basis": "actual"}'::jsonb) AS plan;
GRANT SELECT ON public.t_plan TO authenticated;
CREATE TABLE public.t_before AS SELECT
  (SELECT to_jsonb(s) - 'end_date' - 'updated_at' FROM public.projected_income_streams s WHERE id = '5a000000-0000-4000-8000-000000000001') AS stream,
  (SELECT jsonb_build_object('role', employee_role, 'extra', current_extra_w4_withholding, 'w4', advanced_field_visibility->'w4_elections',
                             'earlier', advanced_field_visibility->'annual_elections'->((public.yr() - 1)::text)) FROM public.companies WHERE id = 'ca000000-0000-4000-8000-000000000001') AS employer,
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.planner_conversions p) AS recorded,
  (SELECT to_jsonb(t) - 'updated_at' - 'prior_year_tax_inputs' FROM public.tax_settings t WHERE user_id = :'A') AS tax,
  (SELECT md5(jsonb_agg(to_jsonb(x) ORDER BY x.id)::text) FROM (SELECT * FROM public.projected_income_streams WHERE user_id = :'B') x) AS other_account;
SET ROLE authenticated;
SET request.jwt.claim.sub = :'A';
SELECT public.t_ok('the approving account has the existing Income Planner entitlement', public.has_feature_access(auth.uid(), 'pageIncomePlanner'));
SELECT public.t_act('a valid plan for the setup year is approved', NULL, :'setup', :rev, 'afs-approve-000001', (SELECT plan FROM public.t_plan));
SELECT public.t_ok('approved: status, live revision and the revision it was approved from',
  (SELECT status = 'active' AND revision = :rev + 1 AND active_revision = revision AND activated_from_revision = :rev
          AND first_approved_baseline = '{"plan":"first"}' AND active_inputs = draft_inputs FROM public.annual_financial_setups));
SELECT public.t_ok('applied: old schedule ends January 7, successor and new source start in the setup year, one bonus',
  (SELECT end_date = public.d(0, '01-07')::date FROM public.projected_income_streams WHERE id = '5a000000-0000-4000-8000-000000000001')
  AND (SELECT start_date = public.d(0, '01-08')::date AND paycheck_amount = 21000 AND user_id = :'A' FROM public.projected_income_streams WHERE id = '5c000000-0000-4000-8000-000000000001')
  AND (SELECT count(*) = 1 FROM public.projected_income_streams WHERE id = '5c000000-0000-4000-8000-000000000002')
  AND (SELECT count(*) = 1 FROM public.projected_bonus_events));
RESET ROLE;
SELECT public.t_ok('the running year is untouched: schedule, employer columns, saved W-4, earlier elections, recorded paychecks, tax settings',
  (SELECT b.stream = (SELECT to_jsonb(s) - 'end_date' - 'updated_at' FROM public.projected_income_streams s WHERE id = '5a000000-0000-4000-8000-000000000001')
      AND b.employer = (SELECT jsonb_build_object('role', employee_role, 'extra', current_extra_w4_withholding, 'w4', advanced_field_visibility->'w4_elections',
                             'earlier', advanced_field_visibility->'annual_elections'->((public.yr() - 1)::text)) FROM public.companies WHERE id = 'ca000000-0000-4000-8000-000000000001')
      AND b.recorded = (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.planner_conversions p)
      AND b.tax = (SELECT to_jsonb(t) - 'updated_at' - 'prior_year_tax_inputs' FROM public.tax_settings t WHERE user_id = :'A')
      AND b.other_account = (SELECT md5(jsonb_agg(to_jsonb(x) ORDER BY x.id)::text) FROM (SELECT * FROM public.projected_income_streams WHERE user_id = :'B') x)
     FROM public.t_before b));
SELECT public.t_ok('the setup year''s elections and safe-harbor figures are saved for that year only',
  (SELECT advanced_field_visibility->'annual_elections'->(public.yr()::text)->>'employeeRole' = 'spouse' FROM public.companies WHERE id = 'ca000000-0000-4000-8000-000000000001')
  AND (SELECT prior_year_tax_inputs ? (public.yr()::text) AND (SELECT count(*) FROM jsonb_object_keys(prior_year_tax_inputs)) = 1 FROM public.tax_settings WHERE user_id = :'A'));
SELECT public.t_state() AS applied \gset
SET ROLE authenticated;
SET request.jwt.claim.sub = :'A';
SELECT public.t_ok('same key, same revision again: the saved result comes back and nothing is applied twice',
  (public.activate_annual_financial_setup(:'setup', :rev, 'afs-approve-000001', (SELECT plan FROM public.t_plan), jsonb_build_object('targetYear', public.yr()), NULL)->>'retried')::boolean
  AND public.t_state() = :'applied' AND (SELECT revision = :rev + 1 FROM public.annual_financial_setups));
SELECT public.t_act('same reviewed revision under a different key is refused', '%already approved%', :'setup', :rev, 'afs-approve-other-1', (SELECT plan FROM public.t_plan), '{"plan":"replaced"}');
SELECT public.t_act('an empty plan for the same reviewed revision under a different key is refused', '%already approved%', :'setup', :rev, 'afs-approve-other-2', '{}');
SELECT public.t_act('a used key cannot approve a later revision', '%already approved%', :'setup', :rev + 1, 'afs-approve-000001', '{}');
SELECT public.t_act('a revision that does not exist is refused as out of date', '%changed in another window%', :'setup', :rev + 7, 'afs-approve-stale-1', '{}');
-- The hole this closes: an approval whose inputs equal the saved draft used to leave the revision where it was.
SELECT public.t_act('a second approval that leaves the draft as it is still succeeds once', NULL, :'setup', :rev + 1, 'afs-approve-000002', '{}', '{"plan":"second"}',
  (SELECT draft_inputs FROM public.annual_financial_setups));
SELECT public.t_act('and its revision cannot be approved again under another key', '%already approved%', :'setup', :rev + 1, 'afs-approve-000003', '{}');
SELECT public.t_ok('the revision moved on, the first approved baseline is kept, and nothing was applied twice',
  (SELECT revision = :rev + 2 AND active_revision = :rev + 2 AND activated_from_revision = :rev + 1
          AND first_approved_baseline = '{"plan":"first"}' AND cardinality(used_activation_keys) = 2 FROM public.annual_financial_setups)
  AND public.t_state() = :'applied');
SELECT public.t_fails('an approved setup''s status and baseline still cannot be written by the app',
  $$UPDATE public.annual_financial_setups SET status = 'draft', first_approved_baseline = NULL$$, '%permission denied%');
RESET ROLE;
SELECT public.t_fails('guard: the first approved baseline cannot be replaced by anyone', $$UPDATE public.annual_financial_setups SET first_approved_baseline = '{"forged":true}'$$, '%cannot be changed%');
SELECT public.t_fails('guard: an approved setup cannot be turned back into a draft', $$UPDATE public.annual_financial_setups SET status = 'draft'$$, '%stays approved%');

\echo
\echo == 5. Income Planner entitlement
SET ROLE authenticated;
SET request.jwt.claim.sub = :'B';
INSERT INTO public.annual_financial_setups (user_id, target_year, current_step, draft_version, draft_inputs)
  SELECT auth.uid(), public.yr(), 5, 1, jsonb_build_object('targetYear', public.yr(), 'v', 1);
SELECT id AS b_setup FROM public.annual_financial_setups WHERE user_id = :'B' \gset
UPDATE public.annual_financial_setups SET current_step = 4, draft_inputs = jsonb_build_object('targetYear', public.yr(), 'v', 2) WHERE id = :'b_setup';
SELECT public.t_ok('a non-entitled account can still save its own draft',
  (SELECT current_step = 4 AND draft_inputs->>'v' = '2' AND status = 'draft' FROM public.annual_financial_setups WHERE id = :'b_setup'));
SELECT revision AS b_rev FROM public.annual_financial_setups WHERE id = :'b_setup' \gset
SELECT public.t_ok('the other account does not have the Income Planner entitlement', NOT public.has_feature_access(auth.uid(), 'pageIncomePlanner'));
SELECT public.t_act('a non-entitled account cannot approve its own setup', '%Income Planner access is required%', :'b_setup', :b_rev, 'afs-free-denied-001', '{}');
SELECT public.t_ok('the refused approval leaves the setup as an unapproved draft',
  (SELECT status = 'draft' AND revision = :b_rev AND activation_key IS NULL AND first_approved_baseline IS NULL
     FROM public.annual_financial_setups WHERE id = :'b_setup'));
RESET ROLE;
