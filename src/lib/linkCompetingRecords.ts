/**
 * Guard for NEW links. A link group keeps one accounting record and marks the
 * rest as merged, so linking two records that each carry their own gross pay,
 * withholding, retirement or deductions would silently drop one of them.
 * Pure and read-only: it only says whether a selection is safe to link.
 */
type Row = Record<string, any>;

const num = (v: unknown) => Number(v) || 0;
const DETAIL_FIELDS = [
  "retirement_401k", "employer_retirement_contribution", "pre_tax_deductions", "healthcare_deduction",
  "hsa_contribution", "employer_hsa_contribution", "taxes_withheld", "federal_withholding",
  "state_withholding", "ss_withholding", "medicare_withholding", "other_deductions",
] as const;

/** A bank import: the cash side of a payment, never its accounting record. */
export function isBankImportTransaction(t: Row): boolean {
  return t.source_type === "plaid" && t.origin_type !== "planner_converted";
}

/** The income entry adds something the bank deposit itself does not say. */
export function entryHasAccountingDetail(entry: Row | null | undefined, tx: Row): boolean {
  if (!entry) return false;
  if (DETAIL_FIELDS.some((f) => num(entry[f]) > 0)) return true;
  const gross = num(entry.paycheck_amount) || num(entry.gross_amount);
  return gross > 0 && Math.abs(gross - Math.abs(num(tx.amount))) >= 0.01;
}

/** An income record whose saved amounts are the source of truth for a payment. */
export function isAccountingRecord(tx: Row, entry?: Row | null): boolean {
  if ((tx.transaction_type || "expense") !== "income") return false;
  return !isBankImportTransaction(tx) || entryHasAccountingDetail(entry, tx);
}

/** Selected income records that would compete to be the one kept (empty when 0 or 1). */
export function findCompetingAccountingRecords<T extends Row>(
  transactions: readonly T[],
  entryByTransactionId: ReadonlyMap<string, Row>,
): T[] {
  const accounting = transactions.filter((t) => isAccountingRecord(t, entryByTransactionId.get(String(t.id))));
  return accounting.length > 1 ? accounting : [];
}

const money = (n: number) => `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export class CompetingRecordsError extends Error {
  readonly code = "competing_accounting_records";
  constructor(readonly recordIds: string[], message: string) {
    super(message);
    this.name = "CompetingRecordsError";
  }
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
