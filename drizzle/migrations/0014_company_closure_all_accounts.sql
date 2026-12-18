CREATE OR REPLACE FUNCTION public.close_company(_company_id uuid, _closed_on date)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _co record; _id uuid;
BEGIN
  IF _closed_on IS NULL THEN RAISE EXCEPTION 'Closure date is required'; END IF;
  IF auth.uid() IS NULL OR public.can_access_company(_company_id) IS NOT TRUE THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  SELECT * INTO _co FROM public.companies WHERE id = _company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  IF _co.archived_at IS NOT NULL OR _co.merged_into_company_id IS NOT NULL THEN RAISE EXCEPTION 'This company was archived or merged and cannot be closed'; END IF;
  IF EXISTS (SELECT 1 FROM public.company_closure_periods WHERE company_id = _company_id AND reopened_on IS NULL) THEN RAISE EXCEPTION 'This company is already closed'; END IF;
  IF EXISTS (SELECT 1 FROM public.company_closure_periods WHERE company_id = _company_id AND reopened_on > _closed_on) THEN RAISE EXCEPTION 'Closure date must be after the company''s most recent reopening'; END IF;
  INSERT INTO public.company_closure_periods (company_id, user_id, organization_id, closed_on) VALUES (_company_id, auth.uid(), _co.organization_id, _closed_on) RETURNING id INTO _id;
  RETURN _id;
END;
$function$;
CREATE OR REPLACE FUNCTION public.reopen_company(_company_id uuid, _reopened_on date)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _p record;
BEGIN
  IF _reopened_on IS NULL THEN RAISE EXCEPTION 'Reopen date is required'; END IF;
  IF auth.uid() IS NULL OR public.can_access_company(_company_id) IS NOT TRUE THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  PERFORM id FROM public.companies WHERE id = _company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  SELECT * INTO _p FROM public.company_closure_periods WHERE company_id = _company_id AND reopened_on IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This company is not closed'; END IF;
  IF _reopened_on <= _p.closed_on THEN RAISE EXCEPTION 'Reopen date must be after the closure date'; END IF;
  UPDATE public.company_closure_periods SET reopened_on = _reopened_on WHERE id = _p.id;
  RETURN _p.id;
END;
$function$;
REVOKE ALL ON FUNCTION public.close_company(uuid,date), public.reopen_company(uuid,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_company(uuid,date), public.reopen_company(uuid,date) TO authenticated;