/**
 * Patch applied to an existing Personal Income row when a Planner occurrence is
 * confirmed as its match.
 *
 * Two separate kinds of update:
 *   • identity / lineage — origin link, plus company / name / source / subtype
 *     only where the saved row has none. Always allowed.
 *   • financial — Planner payroll detail (gross, withholding, deductions,
 *     retirement, reserves). Allowed ONLY when the row is affirmatively a
 *     genuine, unedited raw bank import.
 *
 * Any single hint (blank company, a retained `plaid_import` origin, a linked
 * bank transaction with an "Imported from" note) is not enough: a paycheck the
 * user saved keeps every one of those after editing. When provenance is
 * uncertain the saved financial values — including explicit zeros — win.
 */
const num = (v: unknown) => Number(v) || 0;

/** Payroll detail a raw bank import never carries; any non-zero value means someone entered it. */
export const PAYROLL_DETAIL_FIELDS = [
  "federal_withholding", "state_withholding", "ss_withholding", "medicare_withholding", "taxes_withheld",
  "retirement_401k", "employer_retirement_contribution", "healthcare_deduction", "hsa_contribution",
  "pre_tax_deductions", "fsa_health", "fsa_dependent_care", "fsa_limited_purpose", "additional_tax_reserve",
] as const;

/**
 * True only for a row that still looks exactly as the bank import wrote it:
 * import origin, linked bank transaction, the import note, a bank deposit, no
 * payroll detail, and gross/paycheck either empty or equal to that deposit.
 */
export function isImportedOnlyIncomeRow(existing: Record<string, any>): boolean {
  if (!existing) return false;
  if (String(existing.origin_type || "").toLowerCase() !== "plaid_import") return false;
  if (!existing.linked_transaction_id) return false;
  if (!String(existing.notes || "").toLowerCase().includes("imported from")) return false;
  const deposited = num(existing.deposited_amount);
  if (deposited <= 0) return false;
  for (const f of PAYROLL_DETAIL_FIELDS) if (num(existing[f]) !== 0) return false;
  for (const f of ["gross_amount", "paycheck_amount"]) {
    const v = num(existing[f]);
    if (v !== 0 && Math.abs(v - deposited) > 0.005) return false;
  }
  return true;
}

type Stream = { company?: string | null; source_id?: string | null; ui_income_subtype?: string | null };

/** Lineage plus identity backfills. Never touches a financial field, date or note. */
export function buildConfirmMatchIdentityPatch(existing: Record<string, any>, conversionId: string, stream: Stream): Record<string, any> {
  const patch: Record<string, any> = { origin_type: "planner_converted", origin_planner_conversion_id: conversionId };
  if (stream.company && !existing.company) {
    patch.company = stream.company;
    if (!existing.name) patch.name = stream.company;
  }
  if (stream.source_id && !existing.source_id) patch.source_id = stream.source_id;
  if (stream.ui_income_subtype && !existing.ui_income_subtype) patch.ui_income_subtype = stream.ui_income_subtype;
  return patch;
}

/** Planner payroll enrichment — empty unless the row is a proven raw import. */
export function buildConfirmMatchFinancialPatch(existing: Record<string, any>, plannerFields: Record<string, any>, stream: Stream): Record<string, any> {
  if (!isImportedOnlyIncomeRow(existing)) return {};
  const patch: Record<string, any> = { ...plannerFields };
  // The payor text a bank import stores as "company" is replaced by the employer.
  if (stream.company) {
    patch.company = stream.company;
    if (!existing.name) patch.name = stream.company;
  }
  return patch;
}

export function buildConfirmMatchPatch(args: {
  existing: Record<string, any>;
  conversionId: string;
  /** Planner payroll fields (withholding, deductions, gross) for enrichment. */
  plannerFields: Record<string, any>;
  stream: Stream;
}): Record<string, any> {
  const { existing, conversionId, plannerFields, stream } = args;
  return {
    ...buildConfirmMatchFinancialPatch(existing, plannerFields, stream),
    ...buildConfirmMatchIdentityPatch(existing, conversionId, stream),
  };
}
