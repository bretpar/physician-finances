/**
 * Payroll confirmation — ONE shared rule for whether a saved paycheck's
 * payroll figures (gross, withholding, deductions) are confirmed actuals or
 * still a provisional estimate.
 *
 * These stay separate concepts and none is derived from another:
 *   • original Planner estimate   — the planned occurrence
 *   • provisional payroll         — a ledger row holding that estimate, unconfirmed
 *   • confirmed actual payroll    — a row the user entered or explicitly confirmed
 *   • actual allocated bank cash  — linked/allocated deposits (depositReconciliation.ts)
 *   • cash reconciliation status  — deposits vs expected net
 *   • payroll confirmation status — this module
 *
 * Linking or allocating a bank deposit confirms CASH only. It never confirms
 * payroll: only the user does, through Confirm Payroll Details.
 *
 * Provisional rows count toward clearly labeled projections exactly once
 * (the Planner no longer generates their occurrence) and never toward
 * confirmed actual income, actual withholding, or accountant reports.
 */
import { isAwaitingActualReview } from "@/lib/reportsEligibility";
import { expectedNetFromRecord, toCents } from "@/lib/depositReconciliation";
import { getTotalFederalPaid } from "@/lib/federalWithholding";
import { postTaxTotal, readPayrollDetail } from "@/lib/payrollDetail";

export type PayrollConfirmationStatus = "confirmed" | "provisional";

type Row = { origin_type?: string | null; needs_review?: boolean | null } | null | undefined;

/** A Planner-estimated row the user has not confirmed. Same rule the reports use. */
export function isProvisionalPayroll(row: Row): boolean {
  return isAwaitingActualReview(row);
}

export function payrollConfirmationStatus(row: Row): PayrollConfirmationStatus {
  return isProvisionalPayroll(row) ? "provisional" : "confirmed";
}

export interface ProvisionalPayrollSummary {
  count: number;
  gross: number;
  /** Estimated federal payroll taxes on those rows — NOT taxes actually paid. */
  federalWithholding: number;
  stateWithholding: number;
  entries: any[];
}

/** Unconfirmed Personal Income paychecks dated inside `taxYear`. */
export function summarizeProvisionalPayroll(
  entries: ReadonlyArray<any> | null | undefined,
  taxYear?: number | null,
): ProvisionalPayrollSummary {
  const rows = (entries || []).filter((e) => {
    if (!isProvisionalPayroll(e)) return false;
    const status = String(e.status ?? "received").toLowerCase();
    if (status === "merged" || status === "deleted" || status === "unlinked") return false;
    if (e.include_in_tax_estimate === false) return false;
    return !taxYear || String(e.income_date || "").slice(0, 4) === String(taxYear);
  });
  return {
    count: rows.length,
    gross: rows.reduce((s, e) => s + (Number(e.gross_amount) || 0), 0),
    federalWithholding: rows.reduce((s, e) => s + getTotalFederalPaid(e), 0),
    stateWithholding: rows.reduce((s, e) => s + (Number(e.state_withholding) || 0), 0),
    entries: [...rows].sort((a, b) => String(b.income_date || "").localeCompare(String(a.income_date || ""))),
  };
}

export interface PayrollFields {
  gross_amount: number;
  federal_withholding: number;
  ss_withholding: number;
  medicare_withholding: number;
  state_withholding: number;
  retirement_401k: number;
  healthcare_deduction: number;
  hsa_contribution: number;
  pre_tax_deductions: number;
}

export interface PayrollArithmetic {
  /** federal income tax + Social Security + Medicare. */
  federalTotalCents: number;
  /** gross − taxes − deductions, from the entered payroll figures only. */
  calculatedNetCents: number;
  /** Actual bank cash allocated to this paycheck; null when none is linked. */
  allocatedCents: number | null;
  /** allocated − calculated net; null when no cash is linked. */
  differenceCents: number | null;
  issues: string[];
}

/**
 * After-tax deductions saved on a paycheck's payroll detail — the same shared
 * rule (`postTaxTotal`) the Planner, annual preview and conversion subtract.
 */
export function savedPostTaxCents(e: { notes?: string | null } | null | undefined): number {
  return toCents(postTaxTotal(readPayrollDetail(e?.notes)));
}

/**
 * Check entered payroll figures. Reads bank cash; never writes it.
 * `postTaxCents` is the paycheck's saved after-tax deduction: it lowers net
 * pay only and is not one of the editable fields.
 */
export function checkPayrollArithmetic(f: PayrollFields, allocatedCents: number | null, postTaxCents = 0): PayrollArithmetic {
  const issues: string[] = [];
  const vals = Object.values(f);
  if (vals.some((v) => !Number.isFinite(v) || v < 0)) issues.push("Amounts can't be negative.");
  const gross = toCents(f.gross_amount);
  if (gross <= 0) issues.push("Enter the gross pay from the pay statement.");
  const federalTotalCents = toCents(f.federal_withholding) + toCents(f.ss_withholding) + toCents(f.medicare_withholding);
  const out = federalTotalCents + toCents(f.state_withholding) + toCents(f.retirement_401k)
    + toCents(f.healthcare_deduction) + toCents(f.hsa_contribution) + toCents(f.pre_tax_deductions)
    + Math.max(0, postTaxCents || 0);
  if (gross > 0 && out > gross) issues.push("Taxes and deductions add up to more than gross pay.");
  const calculatedNetCents = Math.max(0, gross - out);
  const differenceCents = allocatedCents == null ? null : allocatedCents - calculatedNetCents;
  if (differenceCents != null && differenceCents !== 0) {
    issues.push(
      differenceCents > 0
        ? "The bank deposit is larger than the net pay these figures produce."
        : "The bank deposit is smaller than the net pay these figures produce.",
    );
  }
  return { federalTotalCents, calculatedNetCents, allocatedCents, differenceCents, issues };
}

/** Net pay a saved record implies from its payroll detail (ignores saved Net Received). */
export function calculatedNetFromRecord(e: Record<string, any>): number {
  return expectedNetFromRecord({ ...e, deposited_amount: 0 });
}
