-- Raw bank identity behind a linked record id: an app transaction created from
-- a bank transaction, or the bank transaction itself.
CREATE OR REPLACE FUNCTION public.raw_plaid_identity(_linked_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (SELECT t.plaid_transaction_ref FROM public.transactions t WHERE t.id = _linked_id),
    (SELECT p.id FROM public.plaid_transactions p WHERE p.id = _linked_id)
  )
$$;

REVOKE ALL ON FUNCTION public.raw_plaid_identity(uuid) FROM PUBLIC, anon, authenticated;

-- Personal Income: one active link group per entry, and a bank deposit already
-- claimed by a Business Activity payment cannot be claimed again here.
CREATE OR REPLACE FUNCTION public.enforce_income_link_claims()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_other uuid;
  v_link uuid;
  v_raw uuid;
BEGIN
  IF NEW.status <> 'linked' THEN
    RETURN NEW;
  END IF;

  -- Serialize concurrent claims on the same entries.
  PERFORM 1 FROM public.income_entries
   WHERE id IN (NEW.canonical_entry_id, NEW.merged_entry_id)
   ORDER BY id
   FOR UPDATE;

  SELECT l.linked_group_id INTO v_other
    FROM public.income_entry_links l
   WHERE l.status = 'linked'
     AND l.id IS DISTINCT FROM NEW.id
     AND l.linked_group_id IS DISTINCT FROM NEW.linked_group_id
     AND (
       NEW.canonical_entry_id IN (l.canonical_entry_id, l.merged_entry_id)
       OR NEW.merged_entry_id IN (l.canonical_entry_id, l.merged_entry_id)
     )
     -- A link whose other side was deleted is stale and never blocks.
     AND EXISTS (SELECT 1 FROM public.income_entries e WHERE e.id = l.canonical_entry_id)
     AND EXISTS (SELECT 1 FROM public.income_entries e WHERE e.id = l.merged_entry_id)
   LIMIT 1;

  IF v_other IS NOT NULL THEN
    RAISE EXCEPTION 'income entry already belongs to active link group %', v_other
      USING ERRCODE = '23505';
  END IF;

  SELECT e.linked_transaction_id INTO v_link
    FROM public.income_entries e
   WHERE e.id = NEW.merged_entry_id;

  IF v_link IS NOT NULL THEN
    v_raw := public.raw_plaid_identity(v_link);
    IF v_raw IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(v_raw::text, 0));
      IF EXISTS (
        SELECT 1
          FROM public.transaction_links tl
          JOIN public.transactions t ON t.id = tl.plaid_transaction_record_id
         WHERE tl.status = 'linked'
           AND (t.plaid_transaction_ref = v_raw OR t.id = v_link)
           AND public.link_group_is_active(tl.linked_group_id)
      ) THEN
        RAISE EXCEPTION 'deposit already claimed by a Business Activity payment'
          USING ERRCODE = '23505';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_income_link_claims ON public.income_entry_links;
CREATE TRIGGER trg_enforce_income_link_claims
  BEFORE INSERT OR UPDATE ON public.income_entry_links
  FOR EACH ROW EXECUTE FUNCTION public.enforce_income_link_claims();

-- Business Activity: a bank deposit already claimed by a Personal Income
-- paycheck cannot be claimed again here. (One active group per transaction is
-- already enforced by enforce_single_active_link_group.)
CREATE OR REPLACE FUNCTION public.enforce_deposit_single_route()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_raw uuid;
BEGIN
  IF NEW.status <> 'linked' OR NEW.plaid_transaction_record_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT t.plaid_transaction_ref INTO v_raw
    FROM public.transactions t
   WHERE t.id = NEW.plaid_transaction_record_id;

  IF v_raw IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_raw::text, 0));

  IF EXISTS (
    SELECT 1
      FROM public.income_entry_links il
      JOIN public.income_entries e ON e.id = il.merged_entry_id
     WHERE il.status = 'linked'
       AND e.linked_transaction_id IN (v_raw, NEW.plaid_transaction_record_id)
       AND EXISTS (SELECT 1 FROM public.income_entries c WHERE c.id = il.canonical_entry_id)
  ) THEN
    RAISE EXCEPTION 'deposit already claimed by a Personal Income paycheck'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_deposit_single_route ON public.transaction_links;
CREATE TRIGGER trg_enforce_deposit_single_route
  BEFORE INSERT OR UPDATE ON public.transaction_links
  FOR EACH ROW EXECUTE FUNCTION public.enforce_deposit_single_route();

CREATE INDEX IF NOT EXISTS income_entry_links_merged_active_idx
  ON public.income_entry_links (merged_entry_id) WHERE status = 'linked';
CREATE INDEX IF NOT EXISTS income_entry_links_canonical_active_idx
  ON public.income_entry_links (canonical_entry_id) WHERE status = 'linked';