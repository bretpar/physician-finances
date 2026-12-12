-- PENDING — NOT APPLIED. Apply only after coordinated review, byte for byte.
-- Forward correction for 0008_deposit_claim_safety and 0009_deposit_allocations.
-- Changes no existing row. Aborts (and rolls back) if existing records conflict.

-- ── 0. Inspect existing records before enforcing anything ──────────────────
DO $$
DECLARE
  v_owner int; v_nonpos int; v_dupe int; v_over int; v_tl_owner int; v_raw_over int; v_conv_dupe int;
BEGIN
  SELECT count(*) INTO v_owner
    FROM public.income_entry_links l
    JOIN public.income_entries c ON c.id = l.canonical_entry_id
    JOIN public.income_entries m ON m.id = l.merged_entry_id
   WHERE l.status = 'linked'
     AND NOT ((c.user_id = l.user_id OR (l.organization_id IS NOT NULL AND c.organization_id = l.organization_id))
          AND (m.user_id = l.user_id OR (l.organization_id IS NOT NULL AND m.organization_id = l.organization_id)));
  SELECT count(*) INTO v_nonpos
    FROM public.income_entry_links WHERE allocated_amount IS NOT NULL AND allocated_amount <= 0;
  SELECT count(*) INTO v_dupe FROM (
    SELECT 1 FROM public.income_entry_links WHERE status = 'linked'
     GROUP BY canonical_entry_id, merged_entry_id HAVING count(*) > 1) d;
  SELECT count(*) INTO v_over FROM (
    SELECT l.merged_entry_id
      FROM public.income_entry_links l
      JOIN public.income_entries m ON m.id = l.merged_entry_id
     WHERE l.status = 'linked'
       AND EXISTS (SELECT 1 FROM public.income_entries c WHERE c.id = l.canonical_entry_id)
     GROUP BY l.merged_entry_id, m.deposited_amount, m.gross_amount, m.paycheck_amount
    HAVING round(sum(COALESCE(l.allocated_amount,
             abs(COALESCE(NULLIF(m.deposited_amount, 0), NULLIF(m.gross_amount, 0), m.paycheck_amount, 0)))) * 100)
         > round(abs(COALESCE(NULLIF(m.deposited_amount, 0), NULLIF(m.gross_amount, 0), m.paycheck_amount, 0)) * 100)) o;
  SELECT count(*) INTO v_tl_owner
    FROM public.transaction_links l
    LEFT JOIN public.transactions a ON a.id = l.manual_transaction_id
    LEFT JOIN public.transactions b ON b.id = l.plaid_transaction_record_id
   WHERE l.status = 'linked'
     AND ((a.id IS NOT NULL AND NOT (a.user_id = l.user_id OR (l.organization_id IS NOT NULL AND a.organization_id = l.organization_id)))
       OR (b.id IS NOT NULL AND NOT (b.user_id = l.user_id OR (l.organization_id IS NOT NULL AND b.organization_id = l.organization_id))));
  -- The same limit measured against the raw bank transaction: every ledger
  -- row made from one bank deposit shares that deposit's amount.
  SELECT count(*) INTO v_raw_over FROM (
    SELECT p.id
      FROM public.income_entry_links l
      JOIN public.income_entries m ON m.id = l.merged_entry_id
      JOIN public.plaid_transactions p ON p.id = public.raw_plaid_identity(m.linked_transaction_id)
     WHERE l.status = 'linked'
       AND m.linked_transaction_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.income_entries c WHERE c.id = l.canonical_entry_id)
     GROUP BY p.id, p.amount
    HAVING abs(p.amount) > 0
       AND round(sum(COALESCE(l.allocated_amount, abs(p.amount))) * 100) > round(abs(p.amount) * 100)) r;
  -- One live ledger record per planned occurrence (section 7).
  SELECT (SELECT count(*) FROM (
            SELECT 1 FROM public.income_entries
             WHERE origin_planner_conversion_id IS NOT NULL AND status = 'received'
             GROUP BY origin_planner_conversion_id HAVING count(*) > 1) a)
       + (SELECT count(*) FROM (
            SELECT 1 FROM public.transactions
             WHERE origin_planner_conversion_id IS NOT NULL AND status = 'active'
             GROUP BY origin_planner_conversion_id HAVING count(*) > 1) b)
    INTO v_conv_dupe;
  IF v_owner + v_nonpos + v_dupe + v_over + v_tl_owner + v_raw_over + v_conv_dupe > 0 THEN
    RAISE EXCEPTION 'Existing link records conflict with the new rules (ownership %, non-positive allocations %, duplicate pairs %, over-allocated deposits %, payment-link ownership %, over-allocated bank transactions %, planned occurrences recorded twice %). Nothing was changed; review them first.',
      v_owner, v_nonpos, v_dupe, v_over, v_tl_owner, v_raw_over, v_conv_dupe;
  END IF;
END $$;

-- ── 1. Ownership helper ────────────────────────────────────────────────────
-- A record belongs to a link when it has the link's user, or sits in the
-- link's organization. RLS already limits which user/organization a caller
-- may write a link for; this ties the linked records to that same owner.
CREATE OR REPLACE FUNCTION public.link_record_owned(_link_user uuid, _link_org uuid, _row_user uuid, _row_org uuid)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT COALESCE(_row_user = _link_user, false)
      OR (_link_org IS NOT NULL AND COALESCE(_row_org = _link_org, false))
$$;

-- ── 2. Allocation rules ────────────────────────────────────────────────────
ALTER TABLE public.income_entry_links
  DROP CONSTRAINT IF EXISTS income_entry_links_allocated_nonneg;
ALTER TABLE public.income_entry_links
  DROP CONSTRAINT IF EXISTS income_entry_links_allocated_positive;
ALTER TABLE public.income_entry_links
  ADD CONSTRAINT income_entry_links_allocated_positive
  CHECK (allocated_amount IS NULL OR allocated_amount > 0);

-- One active claim per paycheck/deposit pair.
CREATE UNIQUE INDEX IF NOT EXISTS income_entry_links_active_pair_uniq
  ON public.income_entry_links (canonical_entry_id, merged_entry_id)
  WHERE status = 'linked';

-- ── 3. Personal Income links: ownership + single route ─────────────────────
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
  v_user uuid;
  v_org uuid;
BEGIN
  IF NEW.status <> 'linked' THEN
    RETURN NEW;
  END IF;
  -- An untouched active link (e.g. a timestamp update) is not re-validated.
  IF TG_OP = 'UPDATE'
     AND OLD.status = 'linked'
     AND OLD.canonical_entry_id = NEW.canonical_entry_id
     AND OLD.merged_entry_id = NEW.merged_entry_id
     AND OLD.user_id = NEW.user_id
     AND OLD.organization_id IS NOT DISTINCT FROM NEW.organization_id
     AND OLD.linked_group_id = NEW.linked_group_id THEN
    RETURN NEW;
  END IF;

  IF NEW.canonical_entry_id = NEW.merged_entry_id THEN
    RAISE EXCEPTION 'a record cannot be linked to itself' USING ERRCODE = '23514';
  END IF;

  -- Serialize concurrent claims on the same entries.
  PERFORM 1 FROM public.income_entries
   WHERE id IN (NEW.canonical_entry_id, NEW.merged_entry_id)
   ORDER BY id
   FOR UPDATE;

  -- Both sides must exist and belong to the link's owner.
  SELECT e.user_id, e.organization_id INTO v_user, v_org
    FROM public.income_entries e WHERE e.id = NEW.canonical_entry_id;
  IF NOT FOUND OR NOT public.link_record_owned(NEW.user_id, NEW.organization_id, v_user, v_org) THEN
    RAISE EXCEPTION 'paycheck does not belong to this account' USING ERRCODE = '42501';
  END IF;
  SELECT e.user_id, e.organization_id, e.linked_transaction_id INTO v_user, v_org, v_link
    FROM public.income_entries e WHERE e.id = NEW.merged_entry_id;
  IF NOT FOUND OR NOT public.link_record_owned(NEW.user_id, NEW.organization_id, v_user, v_org) THEN
    RAISE EXCEPTION 'deposit does not belong to this account' USING ERRCODE = '42501';
  END IF;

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

  IF v_link IS NOT NULL THEN
    -- The bank record behind the deposit (raw bank transaction, or the app
    -- transaction created from it) must belong to the same owner.
    IF EXISTS (
         SELECT 1 FROM public.plaid_transactions p
          WHERE p.id = v_link
            AND NOT public.link_record_owned(NEW.user_id, NEW.organization_id, p.user_id, p.organization_id))
       OR EXISTS (
         SELECT 1 FROM public.transactions t
          WHERE t.id = v_link
            AND NOT public.link_record_owned(NEW.user_id, NEW.organization_id, t.user_id, t.organization_id)) THEN
      RAISE EXCEPTION 'bank deposit does not belong to this account' USING ERRCODE = '42501';
    END IF;

    v_raw := public.raw_plaid_identity(v_link);
    IF v_raw IS NOT NULL THEN
      IF EXISTS (
        SELECT 1 FROM public.plaid_transactions p
         WHERE p.id = v_raw
           AND NOT public.link_record_owned(NEW.user_id, NEW.organization_id, p.user_id, p.organization_id)) THEN
        RAISE EXCEPTION 'bank deposit does not belong to this account' USING ERRCODE = '42501';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(v_raw::text, 0));
      IF EXISTS (
        SELECT 1
          FROM public.transaction_links tl
          JOIN public.transactions t ON t.id = tl.plaid_transaction_record_id
         WHERE tl.status = 'linked'
           AND (t.plaid_transaction_ref = v_raw OR t.id = v_link)
           -- Only the owner's own claims count: another account can never block.
           AND public.link_record_owned(NEW.user_id, NEW.organization_id, t.user_id, t.organization_id)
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

-- ── 4. Business Activity links: ownership + single route ───────────────────
CREATE OR REPLACE FUNCTION public.enforce_deposit_single_route()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_raw uuid;
BEGIN
  IF NEW.status <> 'linked' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.status = 'linked'
     AND OLD.manual_transaction_id IS NOT DISTINCT FROM NEW.manual_transaction_id
     AND OLD.plaid_transaction_record_id IS NOT DISTINCT FROM NEW.plaid_transaction_record_id
     AND OLD.user_id = NEW.user_id
     AND OLD.organization_id IS NOT DISTINCT FROM NEW.organization_id THEN
    RETURN NEW;
  END IF;

  -- Every linked transaction must belong to the link's owner.
  IF EXISTS (
    SELECT 1 FROM public.transactions t
     WHERE t.id IN (NEW.manual_transaction_id, NEW.plaid_transaction_record_id)
       AND NOT public.link_record_owned(NEW.user_id, NEW.organization_id, t.user_id, t.organization_id)) THEN
    RAISE EXCEPTION 'linked transaction does not belong to this account' USING ERRCODE = '42501';
  END IF;

  IF NEW.plaid_transaction_record_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT t.plaid_transaction_ref INTO v_raw
    FROM public.transactions t
   WHERE t.id = NEW.plaid_transaction_record_id;

  IF v_raw IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.plaid_transactions p
     WHERE p.id = v_raw
       AND NOT public.link_record_owned(NEW.user_id, NEW.organization_id, p.user_id, p.organization_id)) THEN
    RAISE EXCEPTION 'bank deposit does not belong to this account' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_raw::text, 0));

  IF EXISTS (
    SELECT 1
      FROM public.income_entry_links il
      JOIN public.income_entries e ON e.id = il.merged_entry_id
     WHERE il.status = 'linked'
       AND e.linked_transaction_id IN (v_raw, NEW.plaid_transaction_record_id)
       -- Only the owner's own claims count: another account can never block.
       AND public.link_record_owned(NEW.user_id, NEW.organization_id, e.user_id, e.organization_id)
       AND EXISTS (SELECT 1 FROM public.income_entries c WHERE c.id = il.canonical_entry_id)
  ) THEN
    RAISE EXCEPTION 'deposit already claimed by a Personal Income paycheck'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

-- ── 5. One allocation limit for legacy and explicit links ──────────────────
-- A legacy link (no explicit amount) claims the WHOLE deposit. Explicit shares
-- and legacy links together can never exceed the deposit itself.
CREATE OR REPLACE FUNCTION public.enforce_deposit_allocation_total()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_deposit numeric;
  v_other numeric;
  v_link uuid;
  v_raw uuid;
  v_raw_amount numeric;
BEGIN
  IF NEW.status <> 'linked' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.status = 'linked'
     AND OLD.merged_entry_id = NEW.merged_entry_id
     AND OLD.canonical_entry_id = NEW.canonical_entry_id
     AND OLD.allocated_amount IS NOT DISTINCT FROM NEW.allocated_amount THEN
    RETURN NEW;
  END IF;

  -- Row lock on the deposit serializes concurrent claims on it.
  SELECT abs(COALESCE(NULLIF(e.deposited_amount, 0), NULLIF(e.gross_amount, 0), e.paycheck_amount, 0)),
         e.linked_transaction_id
    INTO v_deposit, v_link
    FROM public.income_entries e
   WHERE e.id = NEW.merged_entry_id
   FOR UPDATE;

  IF v_deposit IS NULL THEN
    RETURN NEW;
  END IF;

  -- The limit belongs to the underlying bank transaction, not to one ledger
  -- row: every ledger row made from the same raw deposit shares its amount.
  IF v_link IS NOT NULL THEN
    v_raw := public.raw_plaid_identity(v_link);
  END IF;
  IF v_raw IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_raw::text, 0));
    SELECT abs(p.amount) INTO v_raw_amount FROM public.plaid_transactions p WHERE p.id = v_raw;
    IF v_raw_amount IS NOT NULL AND v_raw_amount > 0 THEN
      v_deposit := v_raw_amount;
    END IF;
  END IF;

  IF NEW.allocated_amount IS NOT NULL AND v_deposit <= 0 THEN
    RAISE EXCEPTION 'allocations exceed the deposit amount' USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(SUM(COALESCE(l.allocated_amount, v_deposit)), 0) INTO v_other
    FROM public.income_entry_links l
    JOIN public.income_entries m ON m.id = l.merged_entry_id
   WHERE l.status = 'linked'
     AND l.id IS DISTINCT FROM NEW.id
     AND (
       l.merged_entry_id = NEW.merged_entry_id
       OR (v_raw IS NOT NULL
           -- Only the owner's own claims count: another account can never block.
           AND public.link_record_owned(NEW.user_id, NEW.organization_id, m.user_id, m.organization_id)
           AND (m.linked_transaction_id = v_raw
                OR m.linked_transaction_id IN (SELECT t.id FROM public.transactions t WHERE t.plaid_transaction_ref = v_raw)))
     )
     -- A link whose paycheck was deleted is stale and never blocks.
     AND EXISTS (SELECT 1 FROM public.income_entries c WHERE c.id = l.canonical_entry_id);

  IF round((v_other + COALESCE(NEW.allocated_amount, v_deposit)) * 100) > round(v_deposit * 100) THEN
    RAISE EXCEPTION 'allocations exceed the deposit amount'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_deposit_allocation_total() FROM PUBLIC, anon, authenticated;

-- ── 6. Atomic combined-deposit allocation ──────────────────────────────────
-- Records any planned paycheck/bonus, saves every share, takes the deposit out
-- of income totals and flags unverified payroll — all in ONE transaction. Any
-- failure rolls everything back. Runs with the caller's own permissions (RLS
-- and every trigger above apply). Safe to retry: an occurrence that already
-- has a ledger entry reuses it, and existing shares are updated in place.
--
-- _allocations: [{ "cents": 123456, "expected_net": 1234.56,
--                  "entry_id": "<recorded paycheck>" }
--                | { "cents": ..., "expected_net": ...,
--                    "planned": { "stream_id": ..., "bonus_event_id": ...,
--                                 "occurrence_date": "YYYY-MM-DD",
--                                 "entry": { <income_entries payroll fields> } } }]
CREATE OR REPLACE FUNCTION public.allocate_deposit_atomic(_deposit_entry_id uuid, _allocations jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_dep public.income_entries%ROWTYPE;
  v_target public.income_entries%ROWTYPE;
  v_conv public.planner_conversions%ROWTYPE;
  v_has_conv boolean;
  v_dep_cents bigint;
  v_raw_cents bigint;
  v_total bigint := 0;
  v_item jsonb;
  v_planned jsonb;
  v_entry jsonb;
  v_cents bigint;
  v_exp numeric;
  v_entry_id uuid;
  v_bonus uuid;
  v_stream uuid;
  v_date date;
  v_cols text;
  v_targets uuid[] := '{}';
  v_cents_arr bigint[] := '{}';
  v_exp_arr numeric[] := '{}';
  v_created uuid[] := '{}';
  v_groups uuid[];
  v_group uuid;
  v_review int := 0;
  v_saved int;
  r record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF _allocations IS NULL OR jsonb_typeof(_allocations) <> 'array' OR jsonb_array_length(_allocations) = 0 THEN
    RAISE EXCEPTION 'Select at least one paycheck.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_dep FROM public.income_entries WHERE id = _deposit_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That bank deposit is no longer available.' USING ERRCODE = 'P0002';
  END IF;
  IF v_dep.source_bucket <> 'personal' OR v_dep.origin_type IN ('planner_converted', 'ytd_catchup') THEN
    RAISE EXCEPTION 'That record is not a bank deposit.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.income_entry_links l
              WHERE l.status = 'linked' AND l.canonical_entry_id = _deposit_entry_id) THEN
    RAISE EXCEPTION 'This deposit is linked as a record of its own. Unlink it first.' USING ERRCODE = '23505';
  END IF;
  v_dep_cents := round(abs(COALESCE(NULLIF(v_dep.deposited_amount, 0), NULLIF(v_dep.gross_amount, 0), v_dep.paycheck_amount, 0)) * 100);
  -- When the deposit came from the bank, the raw bank transaction sets the limit.
  IF v_dep.linked_transaction_id IS NOT NULL THEN
    SELECT round(abs(p.amount) * 100) INTO v_raw_cents
      FROM public.plaid_transactions p
     WHERE p.id = COALESCE(
       (SELECT t.plaid_transaction_ref FROM public.transactions t WHERE t.id = v_dep.linked_transaction_id),
       v_dep.linked_transaction_id);
    IF v_raw_cents IS NOT NULL AND v_raw_cents > 0 THEN
      v_dep_cents := v_raw_cents;
    END IF;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(_allocations) LOOP
    v_cents := (v_item->>'cents')::bigint;
    IF v_cents IS NULL OR v_cents <= 0 THEN
      RAISE EXCEPTION 'Each allocation must be more than $0.' USING ERRCODE = '23514';
    END IF;
    v_planned := v_item->'planned';
    v_entry_id := NULL;

    IF v_planned IS NOT NULL AND jsonb_typeof(v_planned) = 'object' THEN
      v_bonus := NULLIF(v_planned->>'bonus_event_id', '')::uuid;
      v_stream := NULLIF(v_planned->>'stream_id', '')::uuid;
      v_date := (v_planned->>'occurrence_date')::date;
      v_entry := v_planned->'entry';
      IF v_date IS NULL OR (v_bonus IS NULL AND v_stream IS NULL) OR v_entry IS NULL OR jsonb_typeof(v_entry) <> 'object' THEN
        RAISE EXCEPTION 'A planned paycheck is missing its details.' USING ERRCODE = '22023';
      END IF;
      -- The planned income itself must be the caller's (RLS-visible).
      IF (v_bonus IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.projected_bonus_events b WHERE b.id = v_bonus))
         OR (v_bonus IS NULL AND NOT EXISTS (SELECT 1 FROM public.projected_income_streams s WHERE s.id = v_stream)) THEN
        RAISE EXCEPTION 'That planned paycheck is no longer available.' USING ERRCODE = 'P0002';
      END IF;

      IF v_bonus IS NOT NULL THEN
        SELECT * INTO v_conv FROM public.planner_conversions WHERE bonus_event_id = v_bonus FOR UPDATE;
      ELSE
        SELECT * INTO v_conv FROM public.planner_conversions
         WHERE stream_id = v_stream AND occurrence_date = v_date FOR UPDATE;
      END IF;
      v_has_conv := FOUND;

      IF v_has_conv THEN
        IF v_conv.status NOT IN ('converted', 'cancelled') THEN
          RAISE EXCEPTION 'This planned paycheck may already be recorded. Resolve it in the Income Planner first.' USING ERRCODE = '23505';
        END IF;
        IF v_conv.transaction_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = v_conv.transaction_id) THEN
          RAISE EXCEPTION 'This planned paycheck is already recorded in Business Activity.' USING ERRCODE = '23505';
        END IF;
        -- Retry / interrupted run: reuse the ledger entry it already has.
        IF v_conv.status = 'converted' THEN
          SELECT e.id INTO v_entry_id FROM public.income_entries e
           WHERE (e.id = v_conv.income_entry_id OR e.origin_planner_conversion_id = v_conv.id)
             AND e.status = 'received' AND e.source_bucket = 'personal'
           ORDER BY (e.id = v_conv.income_entry_id) DESC, e.created_at
           LIMIT 1;
        END IF;
      ELSE
        INSERT INTO public.planner_conversions
          (user_id, organization_id, stream_id, bonus_event_id, occurrence_date, ledger_bucket, status, needs_review_reason)
        VALUES
          (v_uid, v_dep.organization_id, CASE WHEN v_bonus IS NULL THEN v_stream END, v_bonus, v_date, 'personal', 'converted',
           'Recorded from a combined bank deposit — payroll details not confirmed')
        RETURNING * INTO v_conv;
      END IF;

      IF v_entry_id IS NULL THEN
        SELECT string_agg(quote_ident(k), ', ') INTO v_cols
          FROM jsonb_object_keys(v_entry) AS k
         WHERE k IN (SELECT a.attname::text FROM pg_attribute a
                      WHERE a.attrelid = 'public.income_entries'::regclass AND a.attnum > 0 AND NOT a.attisdropped)
           AND k NOT IN ('id', 'user_id', 'organization_id', 'created_at', 'updated_at', 'status', 'source_bucket',
                         'is_actual', 'origin_type', 'origin_planner_conversion_id', 'needs_review', 'reviewed_at',
                         'include_in_tax_estimate', 'include_in_cash_flow', 'linked_transaction_id',
                         'linked_ytd_catchup_id', 'linked_hsa_contribution_id', 'linked_employer_hsa_contribution_id');
        IF v_cols IS NULL THEN
          RAISE EXCEPTION 'A planned paycheck is missing its details.' USING ERRCODE = '22023';
        END IF;
        -- Estimated payroll: recorded as NOT confirmed (needs_review).
        EXECUTE format(
          'INSERT INTO public.income_entries
             (user_id, organization_id, status, source_bucket, is_actual, origin_type, origin_planner_conversion_id,
              needs_review, include_in_tax_estimate, include_in_cash_flow, %1$s)
           SELECT $1, $2, ''received'', ''personal'', true, ''planner_converted'', $3, true, true, false, %1$s
             FROM jsonb_populate_record(NULL::public.income_entries, $4)
           RETURNING id', v_cols)
          INTO v_entry_id
          USING v_uid, v_dep.organization_id, v_conv.id, v_entry;
        v_created := v_created || v_entry_id;
      END IF;

      UPDATE public.planner_conversions
         SET income_entry_id = v_entry_id,
             transaction_id = NULL,
             ledger_bucket = 'personal',
             status = 'converted',
             needs_review_reason = CASE WHEN status = 'converted' THEN needs_review_reason
                                        ELSE 'Recorded from a combined bank deposit — payroll details not confirmed' END
       WHERE id = v_conv.id;
    ELSE
      v_entry_id := NULLIF(v_item->>'entry_id', '')::uuid;
    END IF;

    SELECT * INTO v_target FROM public.income_entries WHERE id = v_entry_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected paycheck no longer exists.' USING ERRCODE = 'P0002';
    END IF;
    IF v_target.id = _deposit_entry_id OR v_target.status <> 'received' OR v_target.source_bucket <> 'personal' THEN
      RAISE EXCEPTION 'A deposit can only be allocated to recorded paychecks.' USING ERRCODE = '22023';
    END IF;
    IF v_entry_id = ANY (v_targets) THEN
      RAISE EXCEPTION 'A paycheck can only be listed once.' USING ERRCODE = '23505';
    END IF;
    v_exp := COALESCE((v_item->>'expected_net')::numeric, v_target.deposited_amount, 0);
    v_targets := v_targets || v_entry_id;
    v_cents_arr := v_cents_arr || v_cents;
    v_exp_arr := v_exp_arr || v_exp;
    v_total := v_total + v_cents;
  END LOOP;

  IF v_total > v_dep_cents THEN
    RAISE EXCEPTION 'allocations exceed the deposit amount' USING ERRCODE = '23514';
  END IF;

  -- One link group: paychecks already tied to another deposit are not merged in.
  SELECT array_agg(DISTINCT l.linked_group_id) INTO v_groups
    FROM public.income_entry_links l
   WHERE l.status = 'linked' AND l.created_by_user
     AND (l.canonical_entry_id = ANY (v_targets) OR l.merged_entry_id = ANY (v_targets) OR l.merged_entry_id = _deposit_entry_id)
     AND NOT (l.merged_entry_id = _deposit_entry_id AND NOT (l.canonical_entry_id = ANY (v_targets)));
  IF COALESCE(array_length(v_groups, 1), 0) > 1 THEN
    RAISE EXCEPTION 'These paychecks are linked to different deposits. Unlink one of them first, then allocate this deposit.' USING ERRCODE = '23505';
  END IF;
  v_group := COALESCE(
    v_groups[1],
    (SELECT l.linked_group_id FROM public.income_entry_links l
      WHERE l.status = 'linked' AND l.merged_entry_id = _deposit_entry_id LIMIT 1),
    gen_random_uuid());

  -- Paychecks removed from the split.
  UPDATE public.income_entry_links
     SET status = 'unlinked'
   WHERE status = 'linked' AND created_by_user
     AND merged_entry_id = _deposit_entry_id
     AND NOT (canonical_entry_id = ANY (v_targets));

  -- Existing shares: decreases before increases, so the total never passes
  -- the deposit part-way through.
  FOR r IN
    SELECT l.id, t.cents, t.exp
      FROM public.income_entry_links l
      JOIN unnest(v_targets, v_cents_arr, v_exp_arr) AS t(eid, cents, exp) ON t.eid = l.canonical_entry_id
     WHERE l.status = 'linked' AND l.merged_entry_id = _deposit_entry_id
     ORDER BY (t.cents - COALESCE(round(l.allocated_amount * 100), v_dep_cents)) ASC
  LOOP
    UPDATE public.income_entry_links
       SET allocated_amount = r.cents / 100.0,
           -- The first confirmed expectation is kept for estimate-vs-actual history.
           allocation_expected_net = COALESCE(allocation_expected_net, r.exp),
           linked_group_id = v_group
     WHERE id = r.id;
  END LOOP;

  INSERT INTO public.income_entry_links
    (user_id, organization_id, linked_group_id, canonical_entry_id, merged_entry_id, status, created_by_user,
     allocated_amount, allocation_expected_net)
  SELECT v_uid, v_dep.organization_id, v_group, t.eid, _deposit_entry_id, 'linked', true, t.cents / 100.0, t.exp
    FROM unnest(v_targets, v_cents_arr, v_exp_arr) AS t(eid, cents, exp)
   WHERE NOT EXISTS (
     SELECT 1 FROM public.income_entry_links l
      WHERE l.status = 'linked' AND l.merged_entry_id = _deposit_entry_id AND l.canonical_entry_id = t.eid);

  -- The deposit confirms cash only — it is never counted as income itself.
  UPDATE public.income_entries
     SET status = 'merged', include_in_tax_estimate = true, needs_review = false
   WHERE id = _deposit_entry_id;
  IF v_dep.linked_transaction_id IS NOT NULL THEN
    UPDATE public.transactions
       SET excluded_from_reports = true, match_status = 'linked'
     WHERE transaction_type = 'income'
       AND (id = v_dep.linked_transaction_id OR plaid_transaction_ref = v_dep.linked_transaction_id);
  END IF;

  -- Cash differs from the expected net → the payroll breakdown is unverified.
  -- Bank reconciliation never confirms payroll; it can only flag it.
  UPDATE public.income_entries e
     SET needs_review = true, reviewed_at = NULL
    FROM unnest(v_targets, v_cents_arr, v_exp_arr) AS t(eid, cents, exp)
   WHERE e.id = t.eid AND t.cents <> round(t.exp * 100);
  GET DIAGNOSTICS v_review = ROW_COUNT;

  -- Verify what was saved before reporting success.
  SELECT count(*) INTO v_saved
    FROM public.income_entry_links l
    JOIN unnest(v_targets, v_cents_arr) AS t(eid, cents) ON t.eid = l.canonical_entry_id
   WHERE l.status = 'linked' AND l.merged_entry_id = _deposit_entry_id
     AND round(l.allocated_amount * 100) = t.cents;
  IF v_saved <> array_length(v_targets, 1)
     OR NOT EXISTS (SELECT 1 FROM public.income_entries WHERE id = _deposit_entry_id AND status = 'merged') THEN
    RAISE EXCEPTION 'The allocation could not be saved. Nothing was changed.' USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'group_id', v_group,
    'unallocated_cents', v_dep_cents - v_total,
    'review_count', v_review,
    'entry_ids', to_jsonb(v_targets),
    'created_entry_ids', to_jsonb(v_created));
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_deposit_atomic(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.allocate_deposit_atomic(uuid, jsonb) TO authenticated;

-- ── 7. One ledger record per planned occurrence ────────────────────────────
-- A planned paycheck or bonus has exactly one conversion row (its stable
-- identity). These make a second live ledger record for the same conversion
-- impossible, whichever path writes it: overlapping requests, a retry, the
-- daily job or a combined-deposit allocation.
CREATE UNIQUE INDEX IF NOT EXISTS income_entries_one_per_planner_conversion
  ON public.income_entries (origin_planner_conversion_id)
  WHERE origin_planner_conversion_id IS NOT NULL AND status = 'received';

CREATE UNIQUE INDEX IF NOT EXISTS transactions_one_per_planner_conversion
  ON public.transactions (origin_planner_conversion_id)
  WHERE origin_planner_conversion_id IS NOT NULL AND status = 'active';
