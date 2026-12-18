/**
 * Estimated Net helper for the Personal Income edit form.
 *
 * Basic Planner conversions store only an aggregate federal payroll-tax /
 * withholding amount (taxes_withheld) with zero detailed Federal / SS /
 * Medicare components. The estimator must fall back to that aggregate instead
 * of treating withholding as $0 — but must never count both.
 */

import { retirementCashSplit, type RetirementFunding } from "./payrollDetail";

export interface EstimatedNetInput {
  gross: number;
  /** Detailed federal income tax withheld. */
  federal: number;
  ss: number;
  medicare: number;
  /** Aggregate "Total Federal Payroll Taxes" (taxes_withheld) if stored. */
  aggregateFederalPayrollTaxes: number;
  state: number;
  retirement: number;
  otherPreTax: number;
  healthcare: number;
  hsa: number;
  /**
   * Employer-side contributions. They stay classified as employer
   * contributions; they only reduce net cash when the company setting
   * "reduces my paycheck" is enabled. Defaults: 0 / false.
   */
  employerRetirement?: number;
  employerRetirementReducesPaycheck?: boolean;
  employerHsa?: number;
  employerHsaReducesPaycheck?: boolean;
  /** The payment's own funding methods (override the company setting; cash only). */
  retirementFunding?: RetirementFunding | null;
  /**
   * After-tax money saved in the paycheck's payroll detail (mandatory pension
   * and other after-tax deductions, `postTaxTotal`). Lowers net only.
   */
  postTax?: number;
}


const n = (v: unknown) => {
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};

/**
 * Effective federal payroll withholding: detailed components when any are
 * present, otherwise the stored aggregate. Never the sum of both.
 */
export function effectiveFederalWithholding(input: {
  federal: number;
  ss: number;
  medicare: number;
  aggregateFederalPayrollTaxes: number;
}): number {
  const detailed = n(input.federal) + n(input.ss) + n(input.medicare);
  if (detailed > 0) return detailed;
  return Math.max(0, n(input.aggregateFederalPayrollTaxes));
}

/** Employer contribution amounts that reduce cash received, per company settings. */
export function employerPaycheckReductions(input: {
  employerRetirement?: number;
  employerRetirementReducesPaycheck?: boolean;
  employerHsa?: number;
  employerHsaReducesPaycheck?: boolean;
}): number {
  const retirement = input.employerRetirementReducesPaycheck
    ? Math.max(0, n(input.employerRetirement))
    : 0;
  const hsa = input.employerHsaReducesPaycheck ? Math.max(0, n(input.employerHsa)) : 0;
  return retirement + hsa;
}

export function computeEstimatedNet(input: EstimatedNetInput): number {
  const withholding = effectiveFederalWithholding(input);
  const net =
    n(input.gross) -
    withholding -
    n(input.state) -
    n(input.otherPreTax) -
    n(input.healthcare) -
    n(input.hsa) -
    retirementCashSplit({
      employee: input.retirement, employer: input.employerRetirement,
      funding: input.retirementFunding, employerReducesByDefault: input.employerRetirementReducesPaycheck,
    }).fromDeposit -
    (input.employerHsaReducesPaycheck ? Math.max(0, n(input.employerHsa)) : 0) -
    Math.max(0, n(input.postTax));
  return Math.max(0, net);

}
