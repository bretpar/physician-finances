/**
 * Social Security and Medicare on a single-paycheck Planner edit.
 *
 * The edit form opens with the occurrence's CALCULATED payroll tax (after the
 * employer's annual limits), so the components always add up to the total
 * withholding and take-home pay shown. What is saved depends on intent:
 *
 *   • left unchanged → automatic: the edit stores the schedule's own
 *     per-paycheck amounts plus a notes marker, and the shared payroll walk
 *     keeps pricing it at its (possibly moved) pay date. Editing notes, the
 *     date or an unrelated amount never brings back Social Security that the
 *     annual limit had already stopped.
 *   • typed in → manual: the amounts are kept exactly as entered.
 *
 * Pure. Recorded paychecks are never touched.
 */
import type { ProjectedPaycheck } from "@/hooks/useProjectedIncome";
import { rescaleAutomaticPayrollTax } from "./paycheckPlanMethods";
import { withAutomaticPayrollNote } from "../../supabase/functions/_shared/payrollTaxCore";

const cents = (x: number) => Math.round(x * 100) / 100;
const num = (v: unknown) => {
  const x = typeof v === "string" ? parseFloat(v) : Number(v);
  return Number.isFinite(x) ? x : 0;
};

export interface OverridePayrollHydration {
  /** Calculated Social Security / Medicare of this occurrence, as form values ("" when none). */
  ss_withholding: string;
  medicare_withholding: string;
  /** The amounts come from the automatic calculation (not typed in for this paycheck). */
  automatic: boolean;
  /** Social Security was reduced or stopped by the employer's annual limit. */
  ceilingApplied: boolean;
}

/** Form values for the edit dialog: the occurrence's own calculated amounts, never the parent schedule's. */
export function hydrateOverridePayrollTax(
  entry: Pick<ProjectedPaycheck, "ssWithholding" | "medicareWithholding" | "payrollTax">,
  fallback?: { ssWithholding?: number; medicareWithholding?: number } | null,
): OverridePayrollHydration {
  const priced = !!entry.payrollTax;
  const ss = priced ? num(entry.ssWithholding) : num(entry.ssWithholding ?? fallback?.ssWithholding);
  const medicare = priced ? num(entry.medicareWithholding) : num(entry.medicareWithholding ?? fallback?.medicareWithholding);
  return {
    ss_withholding: ss ? String(ss) : "",
    medicare_withholding: medicare ? String(medicare) : "",
    automatic: priced && !entry.payrollTax!.fixed,
    ceilingApplied: !!entry.payrollTax?.socialSecurityCeilingApplied,
  };
}

export interface OverrideFinancialsForPayroll {
  taxes_withheld: number;
  ss_withholding: number;
  medicare_withholding: number;
  hsa_contribution?: number;
  healthcare_deduction?: number;
  pre_tax_deductions?: number;
}

/**
 * Final Social Security / Medicare / total tax and notes for a saved edit.
 * `hydrated` is what the form opened with; `financials` is what the form now
 * holds. Unchanged automatic amounts are stored as the schedule's own
 * per-paycheck amounts (rescaled when gross pay changed at the standard rate)
 * with the automatic marker; anything else is saved as entered.
 */
export function finalizeOverridePayrollTax<F extends OverrideFinancialsForPayroll>(input: {
  entry: Pick<ProjectedPaycheck, "grossAmount" | "payrollTax" | "hsaContribution" | "healthcareDeduction" | "preTaxDeductions"> | null | undefined;
  hydrated: OverridePayrollHydration | null | undefined;
  financials: F;
  grossAmount: number;
  notes: string;
}): { financials: F; notes: string; automatic: boolean } {
  const { entry, hydrated, financials } = input;
  const unchanged = !!hydrated?.automatic && !!entry?.payrollTax
    && Math.abs(num(hydrated.ss_withholding) - financials.ss_withholding) < 0.005
    && Math.abs(num(hydrated.medicare_withholding) - financials.medicare_withholding) < 0.005;
  if (!unchanged) return { financials, notes: withAutomaticPayrollNote(input.notes, false), automatic: false };

  // The schedule's own amounts before the annual limits; the walk re-applies them.
  let ss = entry!.payrollTax!.savedSocialSecurity;
  let medicare = entry!.payrollTax!.savedMedicare;
  const rescaled = rescaleAutomaticPayrollTax(
    {
      paycheck_amount: entry!.grossAmount, ss_withholding: ss, medicare_withholding: medicare,
      hsa_contribution: entry!.hsaContribution, healthcare_deduction: entry!.healthcareDeduction, pre_tax_deductions: entry!.preTaxDeductions,
    },
    {
      paycheck_amount: input.grossAmount, ss_withholding: ss, medicare_withholding: medicare,
      hsa_contribution: financials.hsa_contribution, healthcare_deduction: financials.healthcare_deduction, pre_tax_deductions: financials.pre_tax_deductions,
    },
  );
  if (rescaled.ss_withholding != null) ss = num(rescaled.ss_withholding);
  if (rescaled.medicare_withholding != null) medicare = num(rescaled.medicare_withholding);
  const change = (ss - financials.ss_withholding) + (medicare - financials.medicare_withholding);
  return {
    financials: {
      ...financials,
      ss_withholding: cents(ss),
      medicare_withholding: cents(medicare),
      taxes_withheld: cents(financials.taxes_withheld + change),
    },
    notes: withAutomaticPayrollNote(input.notes, true),
    automatic: true,
  };
}
