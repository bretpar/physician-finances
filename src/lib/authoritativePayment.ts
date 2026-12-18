/**
 * The payment a ledger row stands for when its own record was merged behind a
 * linked bank deposit: the saved payment record (gross, withholding,
 * retirement, deductions) is what is counted, and the deposits are evidence
 * of cash received. Read from the merge-lineage findings the tax estimate
 * itself uses, so displays cannot disagree with it. Read only.
 */
import { retirementCashOfRecord } from "./depositReconciliation";
import type { PaymentCashTreatment } from "./paymentCashTreatment";
type Row = Record<string, any>;

export interface AuthoritativePayment {
  groupId: string | null;
  /** Active ledger row (a bank deposit) that shows this payment. */
  ledgerTransactionId: string;
  /** The saved payment record and its income entry. */
  transaction: Row;
  entry: Row;
  gross: number;
}

interface FindingLike {
  groupId: string | null;
  status: string;
  strandedEntryIds: string[];
  survivorTransactionId: string | null;
  paymentTransactionId?: string;
}

export function buildAuthoritativePayments(
  findings: ReadonlyArray<FindingLike>,
  incomeEntries: ReadonlyArray<Row>,
  transactionHistory: ReadonlyArray<Row>,
): Map<string, AuthoritativePayment> {
  const out = new Map<string, AuthoritativePayment>();
  const txById = new Map(transactionHistory.map((t) => [String(t.id), t]));
  const entryById = new Map(incomeEntries.map((e) => [String(e.id), e]));
  for (const f of findings) {
    if (f.status !== "authoritative_gross_applied" || !f.survivorTransactionId) continue;
    const entry = entryById.get(String(f.strandedEntryIds[0]));
    const transaction = txById.get(String(f.paymentTransactionId ?? entry?.linked_transaction_id));
    if (!entry || !transaction) continue;
    out.set(f.survivorTransactionId, {
      groupId: f.groupId, ledgerTransactionId: f.survivorTransactionId, transaction, entry,
      gross: Math.abs(Number(entry.paycheck_amount) || Number(transaction.amount) || 0),
    });
  }
  return out;
}

const num = (v: unknown) => Number(v) || 0;

/** Every saved financial input of a payment, in display order; zero rows are left out. */
export function paymentInputRows(
  entry: Row | null | undefined,
  federalTotal?: number,
  /** Labels only: which saved retirement amounts come out of the expected deposit. */
  treatment?: PaymentCashTreatment,
): Array<{ label: string; amount: number }> {
  if (!entry) return [];
  const cash = treatment ? retirementCashOfRecord(entry, treatment) : null;
  const split = num(entry.federal_withholding) + num(entry.ss_withholding) + num(entry.medicare_withholding);
  const rows: Array<[string, number]> = split > 0
    ? [["Federal withholding", num(entry.federal_withholding)], ["Social Security", num(entry.ss_withholding)], ["Medicare", num(entry.medicare_withholding)]]
    : [["Federal taxes withheld", federalTotal ?? num(entry.taxes_withheld)]];
  rows.push(
    ["State withholding", num(entry.state_withholding)],
    [cash?.employeeFunding === "after" ? "Employee retirement (contributed after deposit)" : "Employee retirement", num(entry.retirement_401k)],
    [cash ? `Employer retirement (${cash.employerFunding === "deducted" ? "deducted before deposit" : cash.employerFunding === "after" ? "contributed after deposit" : "employer-funded in addition to pay"})` : "Employer retirement", num(entry.employer_retirement_contribution)],
    ["Healthcare", num(entry.healthcare_deduction)],
    ["HSA", num(entry.hsa_contribution)],
    [treatment ? (treatment.employerHsaReducesPaycheck ? "Employer HSA (reduces this payment)" : "Employer HSA (does not reduce this payment)") : "Employer HSA", num(entry.employer_hsa_contribution)],
    ["Other pre-tax deductions", num(entry.pre_tax_deductions)],
    ["Other deductions", num(entry.other_deductions)],
  );
  return rows.filter(([, a]) => Math.abs(a) >= 0.005).map(([label, amount]) => ({ label, amount }));
}
