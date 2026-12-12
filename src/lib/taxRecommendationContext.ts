/**
 * Remove an existing income transaction and its enrichment row before pricing
 * the draft that replaces it. This gives Add and Edit the same baseline.
 */
export function excludeIncomeTransactionFromTaxContext<
  T extends { id: string },
  E extends { linked_transaction_id?: string | null },
>(
  transactions: readonly T[],
  incomeEntries: readonly E[],
  transactionId?: string | null,
): { transactions: T[]; incomeEntries: E[] } {
  if (!transactionId) {
    return { transactions: [...transactions], incomeEntries: [...incomeEntries] };
  }

  return {
    transactions: transactions.filter((transaction) => transaction.id !== transactionId),
    incomeEntries: incomeEntries.filter((entry) => entry.linked_transaction_id !== transactionId),
  };
}

/**
 * Drop every income_entry that belongs to the transaction being edited.
 *
 * The business enrichment set is not the only place an income_entry can land:
 * depending on the company's filing type, the row written alongside a Business
 * Activity income transaction can carry `source_bucket = 'personal'`, in which
 * case it is loaded by `usePersonalIncomeEntries()` and aggregated as personal
 * income. Excluding it only from the business enrichment set left the edited
 * paycheck counted once through the personal aggregate, so reopening a saved
 * transaction priced a higher effective rate than the Add flow did for the very
 * same values. This helper keeps both buckets on one exclusion rule.
 */
export function excludeIncomeEntriesLinkedToTransaction<E extends object>(
  entries: readonly E[],
  transactionId?: string | null,
): E[] {
  if (!transactionId) return [...entries];
  // Match either the linked bank/Planner transaction ID or the entry's own
  // ID: directly entered Personal Income paychecks have no linked transaction,
  // so their identity is the income entry ID itself. UUIDs never collide across
  // tables, so this excludes only the exact record being edited.
  return entries.filter((entry) => {
    const e = entry as { id?: string | null; linked_transaction_id?: string | null };
    return e.linked_transaction_id !== transactionId && e.id !== transactionId;
  });
}


/**
 * Planner matching inputs for an edit (replacement) context.
 *
 * The saved paycheck being edited is removed from the tax aggregate while its
 * draft is priced. Unless the SAME record is also removed from the Planner
 * matching inputs, it keeps the planned occurrence it was recorded from marked
 * as matched/converted, so that occurrence drops out of the forecast too: the
 * paycheck's income vanishes from its own pricing and reopening a saved
 * paycheck prices lower than the preview did. Releasing the record here puts
 * the forecast back in the state the Add preview priced from — the income is
 * counted once, as the planned occurrence.
 *
 * Only the edited record's own links are released; every other entry,
 * transaction and conversion keeps its matching relationship. Nothing saved
 * is changed — these are in-memory inputs.
 */
export function scopePlannerMatchingForReplacement<
  E extends object,
  T extends { id: string },
  C extends object,
>(
  inputs: {
    incomeEntries: readonly E[];
    transactions: readonly T[];
    plannerConversions: readonly C[];
  },
  transactionId?: string | null,
): { incomeEntries: E[]; transactions: T[]; plannerConversions: C[] } {
  if (!transactionId) {
    return {
      incomeEntries: [...inputs.incomeEntries],
      transactions: [...inputs.transactions],
      plannerConversions: [...inputs.plannerConversions],
    };
  }
  const releasedIds = new Set<string>([transactionId]);
  const releasedConversionIds = new Set<string>();
  const note = (row: object) => {
    const r = row as { id?: string | null; origin_planner_conversion_id?: string | null };
    if (r.id) releasedIds.add(r.id);
    if (r.origin_planner_conversion_id) releasedConversionIds.add(r.origin_planner_conversion_id);
  };
  const incomeEntries = inputs.incomeEntries.filter((entry) => {
    const e = entry as { id?: string | null; linked_transaction_id?: string | null };
    const edited = e.id === transactionId || e.linked_transaction_id === transactionId;
    if (edited) note(entry);
    return !edited;
  });
  const transactions = inputs.transactions.filter((tx) => {
    const edited = tx.id === transactionId;
    if (edited) note(tx);
    return !edited;
  });
  const plannerConversions = inputs.plannerConversions.filter((conversion) => {
    const c = conversion as { id?: string | null; income_entry_id?: string | null; transaction_id?: string | null };
    return !(
      (c.id && releasedConversionIds.has(c.id)) ||
      (c.income_entry_id && releasedIds.has(c.income_entry_id)) ||
      (c.transaction_id && releasedIds.has(c.transaction_id))
    );
  });
  return { incomeEntries, transactions, plannerConversions };
}

const RELEASABLE_STATUSES = new Set(["matched", "suggested", "converted"]);

/** Local calendar day (YYYY-MM-DD) the edited record was first entered, if known. */
function recordEnteredOn(rows: readonly object[], transactionId: string): string | null {
  let earliest: string | null = null;
  for (const row of rows) {
    const r = row as { id?: string | null; linked_transaction_id?: string | null; created_at?: string | null };
    if (r.id !== transactionId && r.linked_transaction_id !== transactionId) continue;
    if (!r.created_at) continue;
    const d = new Date(r.created_at);
    if (Number.isNaN(d.getTime())) continue;
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (!earliest || day < earliest) earliest = day;
  }
  return earliest;
}

/**
 * Planned occurrences for an edit (replacement) context.
 *
 * `generate` builds the occurrences from a set of matching inputs. With no
 * record being edited it runs once, unchanged. In an edit it runs on the
 * scoped inputs (see `scopePlannerMatchingForReplacement`), and an occurrence
 * that only the edited record was holding — matched, suggested or converted
 * with the full inputs, unowned once the record is released — stays an active
 * forecast occurrence whatever its date. Otherwise a paycheck reopened the day
 * after it was saved would find its occurrence overdue and lose its own
 * income from the forecast again.
 *
 * Past-dated entry: when the record was first entered AFTER the occurrence's
 * pay date, that occurrence was already overdue (out of the forecast) while
 * the Add preview and the save were priced. Reopening keeps it overdue, so
 * Add, save and reopen price from the same forecast with unchanged inputs.
 */
export function projectWithReplacementScope<
  E extends object,
  T extends { id: string },
  C extends object,
  P extends { date: string; streamId?: string | null; bonusEventId?: string | null; matchStatus: string },
>(
  inputs: { incomeEntries: readonly E[]; transactions: readonly T[]; plannerConversions: readonly C[] },
  transactionId: string | null | undefined,
  generate: (scoped: { incomeEntries: E[]; transactions: T[]; plannerConversions: C[] }) => P[],
): P[] {
  const scoped = generate(scopePlannerMatchingForReplacement(inputs, transactionId));
  if (!transactionId) return scoped;
  const keyOf = (p: P) => `${p.streamId ?? ""}|${p.bonusEventId ?? ""}|${p.date}`;
  const enteredOn = recordEnteredOn([...inputs.incomeEntries, ...inputs.transactions], transactionId);
  const heldByKey = new Map<string, number>();
  for (const p of generate(scopePlannerMatchingForReplacement(inputs, null))) {
    if (RELEASABLE_STATUSES.has(p.matchStatus)) heldByKey.set(keyOf(p), (heldByKey.get(keyOf(p)) ?? 0) + 1);
  }
  return scoped.map((p) => {
    if (p.matchStatus !== "past_due") return p;
    const held = heldByKey.get(keyOf(p)) ?? 0;
    if (held <= 0) return p;
    heldByKey.set(keyOf(p), held - 1);
    // Already overdue when the record was entered: same state Add priced from.
    if (enteredOn && p.date < enteredOn) return p;
    return { ...p, matchStatus: "active" };
  });
}
