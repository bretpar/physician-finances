-- A real approval request, produced by the app's own staging code for a 2027 plan
-- (one employer with a pay change from January 2027 and one newly added income source).
\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
\set fx `cat :fixture`
CREATE TABLE public.fx AS SELECT :'fx'::jsonb AS j;
INSERT INTO public.companies (id, user_id, name, company_type, employee_role, current_extra_w4_withholding)
  VALUES ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'Hospital A', 'w2', 'primary', 100);
INSERT INTO public.projected_income_streams SELECT * FROM jsonb_populate_record(NULL::public.projected_income_streams,
  (SELECT j->'hospital' FROM public.fx) || '{"created_at":"2026-01-01","updated_at":"2026-01-01","forecast_expense_notes":""}');
INSERT INTO public.tax_settings (user_id, filing_status, last_year_tax) VALUES ('11111111-1111-4111-8111-111111111111', 'single', 90000);
INSERT INTO public.planner_conversions (user_id, stream_id, occurrence_date, ledger_bucket, status)
  VALUES ('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', '2026-12-18', 'personal', 'converted');
CREATE TABLE public.before AS SELECT
  (SELECT to_jsonb(s) - 'end_date' - 'updated_at' FROM public.projected_income_streams s WHERE id = '33333333-3333-4333-8333-333333333333') AS stream,
  (SELECT jsonb_build_object('role', employee_role, 'extra', current_extra_w4_withholding, 'type', company_type) FROM public.companies WHERE id = '22222222-2222-4222-8222-222222222222') AS company,
  (SELECT to_jsonb(t) - 'updated_at' - 'prior_year_tax_inputs' FROM public.tax_settings t) AS tax,
  (SELECT jsonb_agg(to_jsonb(p)) FROM public.planner_conversions p) AS conversions;

SET ROLE authenticated;
SET request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
INSERT INTO public.annual_financial_setups (user_id, target_year, current_step, draft_version, draft_inputs)
  SELECT auth.uid(), 2027, 5, 1, j->'draft' FROM public.fx;
SELECT id AS setup FROM public.annual_financial_setups \gset
\echo
\echo == 5. An approval request built by the app
SELECT public.t_ok('the app''s request is approved: ' || r::text, (r->>'created_streams')::int = 2 AND (r->>'ended_streams')::int = 1 AND (r->>'created_companies')::int = 1)
  FROM (SELECT public.activate_annual_financial_setup(:'setup'::uuid, (q->>'_expected_revision')::int, q->>'_activation_key', q->'_plan', q->'_next_draft', q->'_baseline') AS r
          FROM (SELECT j->'request' AS q FROM public.fx) x) y;
SELECT public.t_ok('2026 schedule, employer, tax settings and recorded paycheck are unchanged',
  (SELECT to_jsonb(s) - 'end_date' - 'updated_at' FROM public.projected_income_streams s WHERE id = '33333333-3333-4333-8333-333333333333') = b.stream
  AND (SELECT jsonb_build_object('role', employee_role, 'extra', current_extra_w4_withholding, 'type', company_type) FROM public.companies WHERE id = '22222222-2222-4222-8222-222222222222') = b.company
  AND (SELECT to_jsonb(t) - 'updated_at' - 'prior_year_tax_inputs' FROM public.tax_settings t) = b.tax
  AND (SELECT jsonb_agg(to_jsonb(p)) FROM public.planner_conversions p) = b.conversions) FROM public.before b;
SELECT public.t_ok('schedules: 2026 one ends 2027-01-07, successor from 2027-01-08 at 21000, new source from 2027-01-15',
  (SELECT string_agg(company || ' ' || start_date || '..' || COALESCE(end_date::text, 'open') || ' ' || paycheck_amount, '; ' ORDER BY company, start_date) FROM public.projected_income_streams)
  = 'Hospital A 2026-01-09..2027-01-07 20000; Hospital A 2027-01-08..open 21000; Locums LLC 2027-01-15..open 4000');
SELECT public.t_ok('the same request again returns the saved result and adds nothing',
  (SELECT (public.activate_annual_financial_setup(:'setup'::uuid, (q->>'_expected_revision')::int, q->>'_activation_key', q->'_plan', q->'_next_draft', q->'_baseline')->>'retried')::boolean
     FROM (SELECT j->'request' AS q FROM public.fx) x)
  AND (SELECT count(*) = 3 FROM public.projected_income_streams) AND (SELECT count(*) = 2 FROM public.companies));
