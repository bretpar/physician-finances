/**
 * Guard for NEW links. A link group keeps one accounting record and marks the
 * rest as merged, so linking two records that each carry their own gross pay,
 * withholding, retirement or deductions would silently drop one of them.
 * Pure and read-only: it only says whether a selection is safe to link.
 */
type Row = Record<string, any>;

const num = (v: unknown) => Number(v) || 0;
/**
 * Saved amounts a raw bank deposit never carries. Any of them on a record,
 * whatever its import origin, makes it an accounting record. One list for
 * W-2 paychecks and business payments, conflict detection and primary choice.
 */
export const FINANCIAL_DETAIL_FIELDS = [
  "federal_withholding", "state_withholding", "ss_withholding", "medicare_withholding", "taxes_withheld",
  "retirement_401k", "employer_retirement_contribution", "pre_tax_deductions", "healthcare_deduction",
  "hsa_contribution", "employer_hsa_contribution", "fsa_health", "fsa_dependent_care", "fsa_limited_purpose",
  "additional_tax_reserve",
] as const;
const GROSS_FIELDS = ["gross_amount", "paycheck_amount"] as const;
/** Notes metadata holding classified payroll amounts (Roth, pension, after-tax, FSA). */
const DETAIL_NOTE_TAGS = ["[paycheckmd-detail:", "[paycheckmd-fsa:"];

/** Columns every link path must read before it may call a record cash-only. */
export const ACCOUNTING_ENTRY_COLUMNS = [
  "id", "linked_transaction_id", "status", "origin_type", "deposited_amount", "notes", "company", "income_date",
  ...GROSS_FIELDS, ...FINANCIAL_DETAIL_FIELDS,
].join(", ");

/** A bank import: the cash side of a payment, never its accounting record. */
export function isBankImportTransaction(t: Row): boolean {
  return t.source_type === "plaid" && t.origin_type !== "planner_converted";
}

/**
 * The saved entry says something the bank deposit itself does not: payroll
 * detail, classified amounts in its notes, or a gross that differs from the
 * cash received. `cashAmount` is the deposit to compare gross against when the
 * entry has no saved Net Received.
 */
export function entryHasFinancialDetail(entry: Row | null | undefined, cashAmount?: number): boolean {
  if (!entry) return false;
  if (FINANCIAL_DETAIL_FIELDS.some((f) => num(entry[f]) !== 0)) return true;
  const notes = String(entry.notes || "");
  if (DETAIL_NOTE_TAGS.some((t) => notes.includes(t))) return true;
  const cash = Math.abs(num(entry.deposited_amount)) || Math.abs(num(cashAmount));
  if (cash <= 0) return false;
  return GROSS_FIELDS.some((f) => num(entry[f]) !== 0 && Math.abs(Math.abs(num(entry[f])) - cash) >= 0.01);
}

const asList = (e: Row | readonly Row[] | null | undefined): Row[] =>
  (Array.isArray(e) ? e : e ? [e] : []).filter((r: Row) => r && r.status !== "deleted");

/** The income entry adds something the bank deposit itself does not say. */
export function entryHasAccountingDetail(entry: Row | readonly Row[] | null | undefined, tx: Row): boolean {
  return asList(entry).some((e) => entryHasFinancialDetail(e, num(tx.amount)));
}

/** An income record whose saved amounts are the source of truth for a payment. */
export function isAccountingRecord(tx: Row, entry?: Row | readonly Row[] | null): boolean {
  if ((tx.transaction_type || "expense") !== "income") return false;
  return !isBankImportTransaction(tx) || entryHasAccountingDetail(entry, tx);
}

/** Selected income records that would compete to be the one kept (empty when 0 or 1). */
export function findCompetingAccountingRecords<T extends Row>(
  transactions: readonly T[],
  entryByTransactionId: ReadonlyMap<string, Row | readonly Row[]>,
): T[] {
  const accounting = transactions.filter((t) => isAccountingRecord(t, entryByTransactionId.get(String(t.id))));
  return accounting.length > 1 ? accounting : [];
}

export type PrimaryDecision<T> =
  | { kind: "primary"; record: T }
  | { kind: "cash_only" }
  | { kind: "competing"; records: T[] };

/**
 * Which selected record a new link must keep. Exactly one accounting record
 * is always the primary, whatever its origin, age or descriptive metadata.
 */
export function resolveLinkPrimary<T extends Row>(
  transactions: readonly T[],
  entryByTransactionId: ReadonlyMap<string, Row | readonly Row[]>,
): PrimaryDecision<T> {
  const accounting = transactions.filter((t) => isAccountingRecord(t, entryByTransactionId.get(String(t.id))));
  if (accounting.length > 1) return { kind: "competing", records: accounting };
  return accounting.length === 1 ? { kind: "primary", record: accounting[0] } : { kind: "cash_only" };
}

/** Saved entries of each transaction, deleted ones dropped, merged ones kept (their detail is still saved). */
export function groupEntriesByTransaction(entries: readonly Row[]): Map<string, Row[]> {
  const m = new Map<string, Row[]>();
  for (const e of entries) {
    if (!e || e.status === "deleted" || !e.linked_transaction_id) continue;
    const k = String(e.linked_transaction_id);
    m.set(k, [...(m.get(k) || []), e]);
  }
  return m;
}

/** The saved details needed to classify these records could not be read in full. */
export class LinkValidationUnavailableError extends Error {
  readonly code = "link_validation_unavailable";
  readonly retryable = true;
  constructor(what = "these records") {
    super(`Not linked: the saved amounts of ${what} could not be checked, so nothing was changed. Check your connection and try again.`);
    this.name = "LinkValidationUnavailableError";
  }
}

/**
 * Result of a read a link depends on. A failed request, a missing list, or a
 * row without every listed column is "unavailable", never "no detail".
 */
export function requireValidationRows<T extends Row = Row>(
  res: { data?: unknown; error?: unknown } | null | undefined,
  requiredColumns: readonly string[] = [],
  what?: string,
): T[] {
  if (!res || res.error || !Array.isArray(res.data)) throw new LinkValidationUnavailableError(what);
  for (const row of res.data as Row[]) {
    if (!row || requiredColumns.some((c) => row[c] === undefined)) throw new LinkValidationUnavailableError(what);
  }
  return res.data as T[];
}

export const REQUIRED_ENTRY_COLUMNS: readonly string[] = [
  "linked_transaction_id", "status", "deposited_amount", "notes", ...GROSS_FIELDS, ...FINANCIAL_DETAIL_FIELDS,
];
export const REQUIRED_TRANSACTION_COLUMNS: readonly string[] = ["id", "amount", "source_type", "origin_type", "transaction_type"];

const money = (n: number) => `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export class CompetingRecordsError extends Error {
  readonly code = "competing_accounting_records";
  constructor(readonly recordIds: string[], message: string) {
    super(message);
    this.name = "CompetingRecordsError";
  }
}

/** A linked payment's kept record is cash only and the record being added carries the amounts. */
export function primaryMismatchError(record: Row): CompetingRecordsError {
  return new CompetingRecordsError(
    [String(record.id)],
    `Not linked: ${record.vendor || record.company || "this record"} carries its own gross pay, withholding or deductions and has to be the record that is kept, but this payment is already linked around a bank deposit. Unlink the payment, then link them together again. Nothing was changed.`,
  );
}

export function competingRecordsError(records: readonly Row[]): CompetingRecordsError {
  const list = records
    .map((r) => `${r.vendor || r.company || "Income"} ${money(num(r.amount) || num(r.paycheck_amount) || num(r.gross_amount))} on ${r.transaction_date || r.income_date || "no date"}`)
    .join("; ");
  return new CompetingRecordsError(
    records.map((r) => String(r.id)),
    `Not linked: ${records.length} of these are income records with their own amounts (${list}). A link keeps one record and stops counting the others, so their gross pay, withholding and deductions would be lost. Link each record to its own deposits, or remove the duplicate record first.`,
  );
}
