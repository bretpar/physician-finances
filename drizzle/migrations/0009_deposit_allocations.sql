ALTER TABLE public.income_entry_links
  ADD COLUMN IF NOT EXISTS allocated_amount numeric,
  ADD COLUMN IF NOT EXISTS allocation_expected_net numeric;

ALTER TABLE public.income_entry_links
  DROP CONSTRAINT IF EXISTS income_entry_links_allocated_nonneg;
ALTER TABLE public.income_entry_links
  ADD CONSTRAINT income_entry_links_allocated_nonneg
  CHECK (allocated_amount IS NULL OR allocated_amount >= 0);

-- One bank deposit may be allocated across several paychecks, but the active
-- allocations can never add up to more than the deposit itself.
CREATE OR REPLACE FUNCTION public.enforce_deposit_allocation_total()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_deposit numeric;
  v_other numeric;
BEGIN
  IF NEW.status <> 'linked' OR NEW.allocated_amount IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT abs(COALESCE(NULLIF(e.deposited_amount, 0), NULLIF(e.gross_amount, 0), e.paycheck_amount, 0))
    INTO v_deposit
    FROM public.income_entries e
   WHERE e.id = NEW.merged_entry_id
   FOR UPDATE;

  IF v_deposit IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(SUM(l.allocated_amount), 0) INTO v_other
    FROM public.income_entry_links l
   WHERE l.status = 'linked'
     AND l.merged_entry_id = NEW.merged_entry_id
     AND l.id IS DISTINCT FROM NEW.id
     AND l.allocated_amount IS NOT NULL;

  IF round((v_other + NEW.allocated_amount) * 100) > round(v_deposit * 100) THEN
    RAISE EXCEPTION 'allocations exceed the deposit amount'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_deposit_allocation_total() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enforce_deposit_allocation_total ON public.income_entry_links;
CREATE TRIGGER trg_enforce_deposit_allocation_total
  BEFORE INSERT OR UPDATE ON public.income_entry_links
  FOR EACH ROW EXECUTE FUNCTION public.enforce_deposit_allocation_total();