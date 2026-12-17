// US Federal Tax Engine — SE tax, safe harbor, time-based tracking.
// All bracket / standard-deduction / SS-wage-base constants live in
// src/lib/taxBrackets.ts (single year-keyed source). `calculateFullEstimate`
// reads the rules for the `taxYear` it is given; the constants re-exported
// below are legacy default-year aliases for display and older tests.

import {
  ORDINARY_BRACKETS,
  STANDARD_DEDUCTION as ACTIVE_STANDARD_DEDUCTION,
  SS_WAGE_BASE,
  ADDITIONAL_MEDICARE_THRESHOLD,
  SE_INCOME_FACTOR as ACTIVE_SE_INCOME_FACTOR,
  calcBracketTax,
  getTaxYearConfig,
  NIIT_RATE,
  type FilingStatus,
} from "@/lib/taxBrackets";
import { buildTaxAdjustmentPipeline, type TaxAdjustment } from "@/lib/taxPipeline";
import { computeStudentLoanInterestDeduction } from "@/lib/studentLoanInterestDeduction";
import { computeSafeHarbor } from "@/lib/safeHarbor";
import { resolveCanonicalDeduction, type EngineItemizedInputs } from "@/lib/saltDeduction";

import {
  computeQbiDeduction,
  type QbiComputation,
  type QbiEntityInput,
} from "@/lib/qbi";

export interface TaxBracket {
  min: number;
  max: number;
  rate: number;
}

export const BRACKETS_SINGLE: TaxBracket[] = ORDINARY_BRACKETS.single;
export const BRACKETS_MFJ: TaxBracket[] = ORDINARY_BRACKETS.married_filing_jointly;

export const STANDARD_DEDUCTION = ACTIVE_STANDARD_DEDUCTION;
export const SE_TAX_RATE = 0.153; // 12.4% SS + 2.9% Medicare
export const SE_INCOME_FACTOR = ACTIVE_SE_INCOME_FACTOR; // 92.35% of net SE income
export const SS_WAGE_CAP_DEFAULT = SS_WAGE_BASE;
export const MEDICARE_ADDITIONAL_THRESHOLD = ADDITIONAL_MEDICARE_THRESHOLD;
import { computeAdditionalMedicareTax } from "./additionalMedicare";
export const MEDICARE_ADDITIONAL_RATE = 0.009; // 0.9%

export function calculateProgressiveTax(taxableIncome: number, brackets: TaxBracket[]): number {
  if (taxableIncome <= 0) return 0;
  let tax = 0;
  for (const b of brackets) {
    if (taxableIncome <= b.min) break;
    const taxable = Math.min(taxableIncome, b.max) - b.min;
    tax += taxable * b.rate;
  }
  return tax;
}

export function calculateEffectiveRate(tax: number, income: number): number {
  if (income <= 0) return 0;
  return (tax / income) * 100;
}

export function getMarginalRate(taxableIncome: number, brackets: TaxBracket[]): number {
  if (taxableIncome <= 0) return 0;
  for (const b of brackets) {
    if (taxableIncome <= b.max) return b.rate * 100;
  }
  return brackets[brackets.length - 1].rate * 100;
}

export interface SelfEmploymentTax {
  /** Net SE income before the statutory 92.35% factor. */
  netSEIncome: number;
  /** SE-taxable base after multiplying net SE income by 92.35%. */
  seBase: number;
  ssTax: number;
  medicareTax: number;
  additionalMedicare: number;
  total: number;
  /**
   * IRC §164(f) above-the-line deduction. Equals (ssTax + regular Medicare)/2
   * — the employer-equivalent half of self-employment tax.
   *
   * NOTE: Additional Medicare Tax (0.9%) is EXCLUDED because it is an
   * employee-only surtax with no employer match and no deductible half.
   * See IRC §164(f)(1) and Schedule SE line 13.
   */
  deductibleHalf: number;
  // ── Display-only intermediates (surfaced for the SE tax details UI) ─────
  /** Active-year Social Security wage base applied to this calc. */
  ssWageCap: number;
  /** W-2 wages that consumed Social Security wage-base room. Prefers FICA
   *  wages (gross W-2 − Section 125, i.e. the Box-3 equivalent) when
   *  supplied by the caller; falls back to gross W-2 wages. */
  w2SsWagesUsed: number;
  /**
   * Actual (YTD) portion of `w2SsWagesUsed`, echoed straight from caller.
   * When the caller does not split actual vs planned, this equals the full
   * `w2SsWagesUsed` value (backward-compatible).
   */
  actualW2SsWagesUsed: number;
  /**
   * Planned (future) portion of `w2SsWagesUsed`, echoed straight from
   * caller. Zero when the caller does not split actual vs planned, or when
   * planned income is not included in the estimate.
   */
  plannedW2SsWagesUsed: number;
  /** Sum of `actualW2SsWagesUsed + plannedW2SsWagesUsed` — equals `w2SsWagesUsed`. */
  totalW2SsWagesUsed: number;
  /** SS wage-base room left over for SE income after subtracting W-2 wages. */
  ssRemainingBase: number;
  /** Portion of the SE base actually subject to the 12.4% SS tax. */
  ssTaxableBase: number;
}

export function calculateSETax(
  netSEIncome: number,
  filingStatus: FilingStatus,
  ssWageCap: number = SS_WAGE_CAP_DEFAULT,
  w2Wages: number = 0,
  /**
   * FICA-taxable W-2 wages (gross W-2 MINUS Section 125). Used for the SS
   * cap-offset and the Additional Medicare Tax threshold — both are defined
   * against FICA wages, not gross. Defaults to `w2Wages` when the caller
   * does not know Section 125 (backward-compatible).
   */
  w2FicaWages?: number,
  /**
   * Optional split of `w2FicaWages` into actual (YTD) and planned (future)
   * components. When both are supplied, their sum overrides
   * `w2FicaWages`/`w2Wages` as the effective W-2 wages consumed against the
   * SS wage base, and both values are echoed back on the result so the UI
   * can display them without re-deriving them from breakdown aggregates
   * (which are Section 125-inclusive gross, not FICA wages).
   */
  actualW2FicaWages?: number,
  plannedW2FicaWages?: number,
  /**
   * FICA wages of the SAME earner who owns the SE income. The Social Security
   * wage base is per individual, so a spouse's W-2 wages must never consume it.
   * Additional Medicare stays on household (joint) wages. When omitted, all
   * W-2 wages are assumed to belong to the SE earner (legacy behaviour).
   */
  ssCapW2Wages?: number,
  /** Tax year whose Additional Medicare threshold applies. Omitted = legacy default year. */
  taxYear?: number,
): SelfEmploymentTax {
  const hasSplit =
    typeof actualW2FicaWages === "number" || typeof plannedW2FicaWages === "number";
  const actualPart = Math.max(0, actualW2FicaWages ?? 0);
  const plannedPart = Math.max(0, plannedW2FicaWages ?? 0);
  const effectiveW2 = hasSplit
    ? actualPart + plannedPart
    : Math.max(0, w2FicaWages ?? w2Wages);
  const echoActual = hasSplit ? actualPart : effectiveW2;
  const echoPlanned = hasSplit ? plannedPart : 0;

  const zero: SelfEmploymentTax = {
    netSEIncome: 0, seBase: 0, ssTax: 0, medicareTax: 0, additionalMedicare: 0,
    total: 0, deductibleHalf: 0,
    ssWageCap: Math.max(0, ssWageCap),
    w2SsWagesUsed: effectiveW2,
    actualW2SsWagesUsed: echoActual,
    plannedW2SsWagesUsed: echoPlanned,
    totalW2SsWagesUsed: effectiveW2,
    ssRemainingBase: Math.max(0, ssWageCap - (typeof ssCapW2Wages === "number" ? Math.max(0, ssCapW2Wages) : effectiveW2)),
    ssTaxableBase: 0,
  };
  if (netSEIncome <= 0) return zero;

  const seBase = netSEIncome * SE_INCOME_FACTOR;

  // SS: 12.4% up to the SE earner's own wage cap, minus that earner's W-2 wages.
  const ssEarnerW2 = typeof ssCapW2Wages === "number" ? Math.max(0, ssCapW2Wages) : effectiveW2;
  const ssRemaining = Math.max(0, ssWageCap - ssEarnerW2);
  const ssTaxable = Math.min(seBase, ssRemaining);
  const ssTax = ssTaxable * 0.124;

  // Medicare: 2.9% on all SE income
  const medicareTax = seBase * 0.029;

  // Additional Medicare: 0.9% over threshold (based on FICA-taxable earnings).
  // Form 8959 Part II: the threshold is reduced by household Medicare wages,
  // so the wage-side tax (Part I) and this one never overlap.
  const additionalMedicare = computeAdditionalMedicareTax({
    filingStatus, taxYear, medicareWages: effectiveW2, selfEmploymentBase: seBase,
  }).selfEmploymentTax;

  const total = ssTax + medicareTax + additionalMedicare;
  // IRC §164(f): only the employer-equivalent portion (12.4% SS + 2.9%
  // Medicare) is deductible. The 0.9% Additional Medicare surtax has no
  // employer match and is excluded from the deductible half.
  const deductibleHalf = (ssTax + medicareTax) / 2;

  return {
    netSEIncome, seBase, ssTax, medicareTax, additionalMedicare, total, deductibleHalf,
    ssWageCap: Math.max(0, ssWageCap),
    w2SsWagesUsed: effectiveW2,
    actualW2SsWagesUsed: echoActual,
    plannedW2SsWagesUsed: echoPlanned,
    totalW2SsWagesUsed: effectiveW2,
    ssRemainingBase: ssRemaining,
    ssTaxableBase: ssTaxable,
  };
}


// --- Time-based tracking types ---
export type TrackingStatus = "on_track" | "ahead" | "slightly_behind" | "behind";

export interface TimeBasedTracking {
  daysElapsed: number;
  daysInYear: number;
  yearProgress: number; // 0-1
  expectedTaxToDate: number;
  totalPaid: number; // withheld + quarterly payments + savings
  difference: number; // positive = ahead, negative = behind
  percentDeviation: number; // how far off from expected (%)
  status: TrackingStatus;
  statusLabel: string;
  remainingTax: number;
  monthsRemaining: number;
  suggestedMonthlyPayment: number;
  // Safe harbor
  safeHarborTarget: number;
  safeHarborProgress: number; // 0-100
  safeHarborMet: boolean;
  safeHarborLabel: string;
  // Progress bar
  paidVsExpectedPercent: number; // % of expected taxes paid (can exceed 100)
}

export function calculateTimeBasedTracking(params: {
  annualTax: number;
  totalPaid: number; // all taxes paid/withheld/saved
  lastYearTax: number;
  /** Current-year AGI. No longer used for the safe-harbor threshold. */
  agi: number;
  /** Prior-year AGI (decides 100% vs 110%); null/omitted = not recorded. */
  priorYearAgi?: number | null;
  filingStatus?: FilingStatus;
  /** Tax year being tracked. Omitted = the calendar year of today. */
  taxYear?: number;
}): TimeBasedTracking {
  const { annualTax, totalPaid, lastYearTax } = params;

  const now = new Date();
  const trackedYear = params.taxYear ?? now.getFullYear();
  const startOfYear = new Date(trackedYear, 0, 1);
  const endOfYear = new Date(trackedYear, 11, 31);
  const daysInYear = Math.ceil((endOfYear.getTime() - startOfYear.getTime()) / (1000 * 60 * 60 * 24)) + 1;
  // A finished year is fully elapsed; a year that has not started is at zero.
  const daysElapsed = Math.min(daysInYear, Math.max(0, Math.ceil((now.getTime() - startOfYear.getTime()) / (1000 * 60 * 60 * 24))));
  const yearProgress = daysElapsed / daysInYear;

  const expectedTaxToDate = annualTax * yearProgress;
  const difference = totalPaid - expectedTaxToDate;
  const percentDeviation = expectedTaxToDate > 0 ? (difference / expectedTaxToDate) * 100 : 0;

  // Status: only warning if >10% behind
  let status: TrackingStatus;
  let statusLabel: string;
  if (difference >= 0) {
    status = "ahead";
    statusLabel = `Ahead by ${formatCurrency(difference)}`;
  } else if (percentDeviation >= -10) {
    status = "on_track";
    statusLabel = "On Track";
  } else if (percentDeviation >= -25) {
    status = "slightly_behind";
    statusLabel = `Slightly behind by ${formatCurrency(Math.abs(difference))}`;
  } else {
    status = "behind";
    statusLabel = `Behind by ${formatCurrency(Math.abs(difference))}`;
  }

  // Forward-looking recommendation
  const remainingTax = Math.max(0, annualTax - totalPaid);
  const monthsRemaining = Math.max(1, 12 - now.getMonth());
  const suggestedMonthlyPayment = remainingTax / monthsRemaining;

  // Safe harbor: min of 90% current year or 100%/110% of last year
  // Prior-year tax and PRIOR-year AGI (never this year's) — see safeHarbor.ts.
  const safeHarborTarget = computeSafeHarbor({
    filingStatus: params.filingStatus,
    currentYearTax: annualTax,
    totalPaid,
    prior: { priorYearTax: lastYearTax > 0 ? lastYearTax : null, priorYearAgi: params.priorYearAgi ?? null, basis: "estimated" },
  }).requiredAnnualPayment;
  const safeHarborProgress = safeHarborTarget > 0 ? Math.min(100, (totalPaid / safeHarborTarget) * 100) : 100;
  const safeHarborMet = totalPaid >= safeHarborTarget;
  // Totals only: payment timing and eligibility are not checked, so no
  // penalty protection is promised.
  const safeHarborLabel = safeHarborMet ? "Meets the safe-harbor amount" : "Below the safe-harbor amount";

  // Progress bar: % of expected taxes paid
  const paidVsExpectedPercent = expectedTaxToDate > 0 ? Math.min(200, (totalPaid / expectedTaxToDate) * 100) : 100;

  return {
    daysElapsed, daysInYear, yearProgress,
    expectedTaxToDate, totalPaid, difference, percentDeviation,
    status, statusLabel,
    remainingTax, monthsRemaining, suggestedMonthlyPayment,
    safeHarborTarget, safeHarborProgress, safeHarborMet, safeHarborLabel,
    paidVsExpectedPercent,
  };
}

function formatCurrency(n: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
}

export interface TaxEstimate {
  /** Tax year whose federal rules produced this estimate. */
  taxYear?: number;
  totalIncome: number;
  w2Income: number;
  /** True self-employment income (Schedule C + active K-1 partnership) used for SE tax. */
  seIncome: number;
  /** All business gross receipts (SE + S-Corp distributions etc.) — display only. */
  grossBusinessIncome: number;
  /** Ordinary business operating expenses (reduce business profit). */
  businessExpenses: number;
  /** Net business profit = gross business income − business expenses − mileage. */
  netBusinessProfit: number;
  /** Other taxable income that is neither W-2 nor business (cap gains, dividends, rental, etc.). */
  otherIncome: number;
  /** w2 + netBusinessProfit + otherIncome — what flows onto a 1040 before adjustments. */
  totalReturnIncomeBeforeAdjustments: number;
  /** Payroll pre-tax deductions already removed from W-2 wages before AGI adjustments. */
  w2PreTaxDeductions: number;
  /** W-2 gross income minus payroll pre-tax deductions. */
  w2TaxableIncomeBase: number;
  preTaxDeductions: number;
  retirement401k: number;
  healthInsuranceDeduction: number;
  /** §221 student loan interest deduction actually allowed after cap + phase-out. */
  studentLoanInterestDeduction: number;
  /** Half of SE tax — above-the-line adjustment to AGI. */
  halfSETaxDeduction: number;
  businessDeductions: number;
  mileageDeduction: number;
  agi: number;
  standardDeduction: number;
  /** Resolved deduction actually applied — standard or itemized */
  deductionApplied: number;
  /** "standard" or "itemized" */
  deductionType: "standard" | "itemized";
  taxableIncome: number;
  federalTaxBeforeCredits: number;
  /** Ordinary-income slice of federalTaxBeforeCredits (progressive brackets). */
  ordinaryFederalTaxBeforeCredits: number;
  /** Preferential slice (LTCG + qualified dividends) of federalTaxBeforeCredits. */
  preferentialFederalTaxBeforeCredits: number;
  /** Portion of taxableIncome taxed at LTCG / qualified-dividend rates. */
  preferentialTaxableIncome: number;
  /** Total credits applied (CTC + ODC, with phase-out) */
  taxCredits: number;
  federalTax: number;
  seTax: SelfEmploymentTax;
  /** State income tax owed (personal). Includes withheld floor; never negative. */
  personalStateTax: number;
  /** State income tax owed (business). Net of any provided business state withholding. Never negative. */
  businessStateTax: number;
  /** Backwards-compat alias = personalStateTax + businessStateTax. */
  stateTax: number;
  /** Gross state liabilities BEFORE withholding, and the credit applied to each (capped). */
  personalStateTaxGross?: number;
  businessStateTaxGross?: number;
  personalStateWithheldCredited?: number;
  businessStateWithheldCredited?: number;
  /** Signed net SE income (gross SE − SE-eligible expenses − mileage); may be negative. */
  seNetIncomeSigned?: number;
  /** Eligible business gross used by the business state tax (display/allocation only). */
  businessStateEligibleGross?: number;
  /** Eligible business expenses + mileage subtracted when base = net_profit. */
  businessStateEligibleExpenses?: number;
  totalTaxLiability: number;
  taxesAlreadyWithheld: number;
  /** Federal-only withholding included in taxesAlreadyWithheld. */
  federalWithheld: number;
  /** State-only withholding (separate from federal). */
  stateWithheld: number;
  remainingLiability: number;
  quarterlyEstimate: number;
  effectiveRate: number;
  /** Federal income tax only as % of total income (excludes SE) */
  federalEffectiveRate: number;
  /** Marginal rate (%) on ordinary taxable income, excluding preferential long-term gains. */
  marginalRate: number;
  // Safe harbor (legacy)
  safeHarborTarget: number;
  safeHarborStatus: "on_track" | "behind" | "ahead";
  // Per-paycheck
  recommendedSetAside: number;
  /** When user provides a withholding override, this reflects their target.
   *  Otherwise equals recommendedSetAside. */
  targetSetAside: number;
  // Time-based tracking
  tracking: TimeBasedTracking;
  /** §199A QBI deduction actually applied to taxable income. */
  qbiDeduction: number;
  /** Per-entity breakdown + phase-out state for the QBI deduction. */
  qbiComputation: QbiComputation;
  /** §1411 Net Investment Income Tax (3.8%), included in totalTaxLiability. */
  niit: number;
  /** Form 8959 Part I: 0.9% on Medicare wages over the threshold; in totalTaxLiability. */
  additionalMedicareWageTax?: number;
  /** Form 8959 Part V credit: Additional Medicare Tax withheld by employers. */
  additionalMedicareWithheld?: number;
  /** Excess Social Security withheld across several employers: a federal payment credit of its own (Schedule 3). Never lowers the liability. */
  excessSocialSecurityCredit?: number;
  niitComputation: { netInvestmentIncome: number; magi: number; threshold: number; base: number };
  /**
   * Ordered pipeline of every discrete adjustment/credit/surtax applied to
   * this estimate, grouped by calculation stage. Developer-only diagnostic —
   * do NOT use for user-facing math. See src/lib/taxPipeline.ts.
   */
  adjustments: TaxAdjustment[];
}

/** Child Tax Credit + Other Dependent Credit with the §24(b) MAGI phase-out.
 *  Per-child amount is tax-year specific (2026: $2,200, Rev. Proc. 2025-32).
 *  Phase-out: $50 per $1,000 (or fraction) of MAGI over $400k MFJ / $200k others. */
export function calculateDependentCredits(
  qualifyingChildren: number,
  otherDependents: number,
  agi: number,
  filingStatus: FilingStatus,
  taxYear?: number,
): number {
  const cfg = getTaxYearConfig(taxYear);
  const baseCredit = Math.max(0, qualifyingChildren) * cfg.childTaxCreditPerChild + Math.max(0, otherDependents) * cfg.otherDependentCredit;
  if (baseCredit <= 0) return 0;
  const threshold = cfg.childTaxCreditPhaseOutStart[filingStatus];
  if (agi <= threshold) return baseCredit;
  const over = agi - threshold;
  const reduction = Math.ceil(over / 1000) * 50;
  return Math.max(0, baseCredit - reduction);
}

export interface StateTaxInputs {
  /** Personal state income tax switch. Business state tax is controlled separately. */
  stateIncomeTaxEnabled?: boolean;
  /** Backwards-compatible alias for personal state income tax only. */
  stateTaxEnabled?: boolean;
  /** Personal state tax mode: 'none' | 'flat_rate' | 'annual_estimate'. */
  personalStateTaxMode?: "none" | "flat_rate" | "annual_estimate";
  /** Personal state tax rate (percent, e.g. 4.5). Used when mode='flat_rate'. */
  personalStateTaxRate?: number;
  /** Personal annual state tax estimate ($). Used when mode='annual_estimate'. */
  personalStateTaxAnnualEstimate?: number;
  /** Personal-only taxable base so business profit is never taxed as personal state income. */
  personalStateTaxableIncome?: number;
  /** Withholding already paid to state on personal income. */
  personalStateWithheld?: number;
  /** Business state tax: enabled + rate (percent). */
  businessStateTaxEnabled?: boolean;
  businessStateTaxRate?: number;
  /** Business state tax base for the *eligible* portion of business income. */
  businessStateTaxBase?: "net_profit" | "gross";
  /** Eligible business gross income (already filtered by application mode + per-company toggle). */
  eligibleBusinessGross?: number;
  /** Eligible business expenses (proportional, used when base='net_profit'). */
  eligibleBusinessExpenses?: number;
  /** Eligible mileage deduction (proportional). */
  eligibleBusinessMileage?: number;
  /** Eligible owner healthcare + retirement (subtracted when base='net_profit'). */
  eligibleBusinessOwnerAdjustments?: number;
  /** Withholding already paid to state on business income. */
  businessStateWithheld?: number;
}

export function calculatePersonalStateTax(args: {
  taxableIncome: number;
  agi: number;
  inputs: StateTaxInputs;
}): { tax: number; withheld: number; gross?: number } {
  const { taxableIncome, agi, inputs } = args;
  const withheld = Math.max(0, inputs.personalStateWithheld || 0);

  if (inputs.stateIncomeTaxEnabled ?? inputs.stateTaxEnabled) {
    let gross = 0;
    if (inputs.personalStateTaxMode === "flat_rate") {
      const base = inputs.personalStateTaxableIncome ?? taxableIncome;
      gross = Math.max(0, base) * ((inputs.personalStateTaxRate || 0) / 100);
    } else if (inputs.personalStateTaxMode === "annual_estimate") {
      gross = Math.max(0, inputs.personalStateTaxAnnualEstimate || 0);
    }
    // mode='none' → 0
    const due = Math.max(0, gross - withheld);
    return { tax: due, withheld, gross };
  }

  return { tax: 0, withheld };
}

export function calculateBusinessStateTax(args: {
  inputs: StateTaxInputs;
}): { tax: number; withheld: number; gross?: number } {
  const { inputs } = args;
  const withheld = Math.max(0, inputs.businessStateWithheld || 0);
  if (!inputs.businessStateTaxEnabled) return { tax: 0, withheld };
  const rate = (inputs.businessStateTaxRate || 0) / 100;
  if (rate <= 0) return { tax: 0, withheld };
  const gross = Math.max(0, inputs.eligibleBusinessGross || 0);
  const base = inputs.businessStateTaxBase === "gross"
    ? gross
    : Math.max(
        0,
        gross
          - (inputs.eligibleBusinessExpenses || 0)
          - (inputs.eligibleBusinessMileage || 0),
        // Generic net_profit base = gross receipts − operating expenses −
        // mileage, BEFORE owner-level HSA / health / retirement deductions.
        // `eligibleBusinessOwnerAdjustments` is intentionally not subtracted.
      );
  const due = Math.max(0, base * rate - withheld);
  return { tax: due, withheld, gross: base * rate };
}

export function calculateFullEstimate(params: {
  totalIncome: number;
  w2Income: number;
  /** True SE income (Schedule C + K-1 partnership active earnings) used for SE tax base. */
  seIncome: number;
  /** Expenses assigned to SE-taxable companies. Defaults to all business deductions for backwards compatibility. */
  seBusinessDeductions?: number;
  /** Mileage assigned to SE-taxable companies. Defaults to all mileage deductions for backwards compatibility. */
  seMileageDeduction?: number;
  /** All business gross receipts (SE + S-Corp distributions, etc.) — display only. */
  grossBusinessIncome?: number;
  /** Other taxable income that is not W-2 and not business (cap gains, dividends, rental…). */
  otherIncome?: number;
  /** W-2 payroll pre-tax deductions; subtracted once before total return income. */
  w2PreTaxDeductions?: number;
  /**
   * Optional split of W-2 FICA wages into actual (YTD) and planned (future)
   * components. When both are provided, they are passed through to
   * `calculateSETax` so the UI can display each half without re-deriving
   * FICA wages from Section 125-inclusive gross-income aggregates.
   */
  actualW2FicaWages?: number;
  plannedW2FicaWages?: number;
  /** Non-W-2 pre-tax above-the-line deductions only. */
  preTaxDeductions: number;
  retirement401k: number;
  healthInsuranceDeduction?: number;
  businessDeductions: number;
  mileageDeduction: number;
  taxesWithheld: number;
  filingStatus: FilingStatus;
  lastYearTax: number;
  /** Prior-year AGI for the safe-harbor 100%/110% test; null = not recorded. */
  priorYearAgi?: number | null;
  standardDeductionOverride?: number | null;
  ssWageCap?: number;
  remainingPayPeriods?: number;
  additionalTaxPaid?: number;
  deductionType?: "standard" | "itemized";
  itemizedDeductionAmount?: number;
  /**
   * Optional SALT/itemized detail. When supplied, the engine computes SALT
   * against its OWN canonical AGI/MAGI and applies max(standard, itemized).
   */
  itemizedInputs?: EngineItemizedInputs;

  qualifyingChildrenCount?: number;
  otherDependentsCount?: number;
  withholdingOverrideType?: "none" | "percent" | "amount";
  withholdingOverridePercent?: number | null;
  withholdingOverrideAmount?: number | null;
  /**
   * Long-term capital gains + qualified dividends slice (already part of otherIncome / totalIncome).
   * Carved out at the federal-tax step and taxed at LTCG brackets stacked on ordinary taxable income.
   */
  longTermCapitalGains?: number;
  stateTaxInputs?: StateTaxInputs;
  /**
   * Per-entity QBI inputs. When omitted, the engine synthesizes a single
   * aggregate SSTB entity from netSEIncome − ½SE − SE health insurance −
   * `qbiSeRetirementDeduction` (physician-focused fallback). Callers with
   * true per-entity data should provide this array to get accurate SSTB
   * classification and multi-entity phase-outs.
   */
  qbiEntities?: readonly QbiEntityInput[];
  /**
   * Self-employed retirement contributions attributable to SE income
   * (SEP / Solo-401(k) / etc.). Reduces the synthesized aggregate QBI
   * when `qbiEntities` is not provided. Excludes W-2 401(k) elective deferrals.
   */
  qbiSeRetirementDeduction?: number;
  /**
   * Annual student loan interest the user expects to pay. The engine applies
   * the §221 cap + MAGI phase-out via `computeStudentLoanInterestDeduction`.
   */
  studentLoanInterestPaid?: number;
  /** FICA wages (actual + planned) of the earner who owns the SE income. */
  seEarnerW2FicaWages?: number;
  /** Net investment income for §1411 (gains, dividends, interest, rents), after losses. */
  netInvestmentIncome?: number;
  /** Additional Medicare Tax withheld by employers (Form 8959 Part V credit). */
  additionalMedicareWithheld?: number;
  /** Excess Social Security credit (one person, several employers). Counted once, as a federal payment. */
  excessSocialSecurityCredit?: number;
  /**
   * Tax year whose federal rules apply (brackets, capital-gain rates, standard
   * deduction, Social Security wage base, QBI, credits, student-loan and SALT
   * limits). Omitted = legacy default year (ACTIVE_TAX_YEAR).
   */
  taxYear?: number;
}): TaxEstimate {
  const {
    totalIncome, w2Income, seIncome,
    seBusinessDeductions: seBusinessDeductionsParam,
    seMileageDeduction: seMileageDeductionParam,
    grossBusinessIncome: grossBusinessIncomeParam,
    otherIncome: otherIncomeParam,
    w2PreTaxDeductions: w2PreTaxDeductionsParam = 0,
    actualW2FicaWages,
    plannedW2FicaWages,
    preTaxDeductions, retirement401k,
    healthInsuranceDeduction = 0,
    studentLoanInterestPaid = 0,
    businessDeductions, mileageDeduction, taxesWithheld, filingStatus,
    lastYearTax, priorYearAgi, standardDeductionOverride, ssWageCap: ssWageCapParam,
    remainingPayPeriods = 12, additionalTaxPaid = 0,
    deductionType = "standard",
    itemizedDeductionAmount = 0,
    qualifyingChildrenCount = 0,
    otherDependentsCount = 0,
    withholdingOverrideType = "none",
    withholdingOverridePercent = null,
    withholdingOverrideAmount = null,
    longTermCapitalGains: longTermCapitalGainsParam = 0,
    stateTaxInputs = {},
    qbiEntities,
    qbiSeRetirementDeduction = 0,
    seEarnerW2FicaWages,
    netInvestmentIncome = 0,
    taxYear,
  } = params;
  // One year-specific rule set for the whole calculation.
  const yearConfig = getTaxYearConfig(taxYear);
  const ssWageCap = ssWageCapParam ?? yearConfig.ssWageBase;

  // Default backward-compat: if caller didn't separate, treat seIncome as both
  // gross business and SE-eligible. otherIncome defaults to whatever's left of
  // totalIncome after w2 + business.
  const seBusinessDeductions = seBusinessDeductionsParam ?? businessDeductions;
  const seMileageDeduction = seMileageDeductionParam ?? mileageDeduction;
  const grossBusinessIncome = grossBusinessIncomeParam ?? seIncome;
  const otherIncome = otherIncomeParam ?? Math.max(0, totalIncome - w2Income - grossBusinessIncome);
  const w2PreTaxDeductions = Math.max(0, w2PreTaxDeductionsParam);
  const w2TaxableIncomeBase = Math.max(0, w2Income - w2PreTaxDeductions);

  // SE tax — only on TRUE self-employment net income. The SS cap offset and
  // Additional Medicare threshold use FICA wages (gross W-2 − Section 125),
  // not gross W-2, per IRS Pub 15-B.
  const netSEIncome = seIncome - seBusinessDeductions - seMileageDeduction;
  const w2FicaWages = actualW2FicaWages != null || plannedW2FicaWages != null
    ? Math.max(0, (actualW2FicaWages ?? 0) + (plannedW2FicaWages ?? 0))
    : Math.max(0, w2Income - w2PreTaxDeductions);
  const seTax = calculateSETax(
    netSEIncome,
    filingStatus,
    ssWageCap,
    w2Income,
    w2FicaWages,
    actualW2FicaWages,
    plannedW2FicaWages,
    seEarnerW2FicaWages,
    yearConfig.year,
  );
  // Form 8959 Part I: 0.9% on household Medicare wages above the threshold.
  // (Part II, on self-employment income, is inside seTax.)
  const additionalMedicareWageTax = computeAdditionalMedicareTax({
    filingStatus, taxYear: yearConfig.year, medicareWages: w2FicaWages, selfEmploymentBase: seTax.seBase,
  }).wageTax;
  const additionalMedicareWithheld = Math.max(0, params.additionalMedicareWithheld || 0);
  const excessSocialSecurityCredit = Math.max(0, params.excessSocialSecurityCredit || 0);

  // Net business profit (display) — uses gross business income (all biz) minus
  // expenses & mileage. May differ from netSEIncome when SE-ineligible business
  // income (e.g. S-Corp distributions) is present.
  const netBusinessProfit = grossBusinessIncome - businessDeductions - mileageDeduction;

  // Total return income uses W-2 after payroll pre-tax deductions, so those deductions are counted exactly once.
  const totalReturnIncomeBeforeAdjustments = w2TaxableIncomeBase + netBusinessProfit + otherIncome;

  // AGI = return income - non-W-2 above-the-line adjustments (no duplicate W-2 pre-tax subtraction).
  const agiBeforeStudentLoanInterest =
    totalReturnIncomeBeforeAdjustments - preTaxDeductions - retirement401k - healthInsuranceDeduction - seTax.deductibleHalf;

  // §221 student loan interest — isolated module so cap/phase-out rules can evolve.
  const studentLoanInterestResult = computeStudentLoanInterestDeduction({
    interestPaid: studentLoanInterestPaid,
    magi: agiBeforeStudentLoanInterest,
    filingStatus,
    taxYear: yearConfig.year,
  });
  const studentLoanInterestDeduction = studentLoanInterestResult.deduction;
  const agi = agiBeforeStudentLoanInterest - studentLoanInterestDeduction;



  // ── Standard vs itemized: the canonical engine is the final authority ────
  // Callers may pass a flat itemized amount and/or structured SALT inputs; in
  // both cases the engine applies max(standard, valid itemized) so no caller
  // can force a deduction below the standard amount.
  const deductionResolution = resolveCanonicalDeduction({
    filingStatus,
    magi: agi,
    standardDeductionOverride,
    deductionType,
    itemizedDeductionAmount,
    itemizedInputs: params.itemizedInputs,
    taxYear: yearConfig.year,
  });
  const standardDeduction = deductionResolution.standardDeduction;
  const resolvedDeductionType = deductionResolution.deductionType;
  const deductionApplied = deductionResolution.deductionApplied;
  const taxableIncomeBeforeQbi = Math.max(0, agi - deductionApplied);


  // ── §199A QBI deduction ─────────────────────────────────────────────────
  // When the caller does not supply per-entity data, synthesize one aggregate
  // SSTB entity (physician-focused app default). Attributable adjustments:
  // ½ SE tax, self-employed health insurance, and SE-side retirement (SEP /
  // Solo-401k) — all of which reduce QBI per §199A regs.
  const attributableSeReductions =
    seTax.deductibleHalf + healthInsuranceDeduction + Math.max(0, qbiSeRetirementDeduction);
  const defaultAggregateQbi = Math.max(0, netSEIncome - attributableSeReductions);
  const effectiveQbiEntities: readonly QbiEntityInput[] =
    qbiEntities && qbiEntities.length > 0
      ? qbiEntities
      : defaultAggregateQbi > 0
        ? [{ id: "aggregate", name: "Aggregate SE Business", isSSTB: true, qbi: defaultAggregateQbi, synthesized: true }]
        : [];
  const qbiComputation = computeQbiDeduction({
    entities: effectiveQbiEntities,
    taxableIncomeBeforeQbi,
    netCapitalGain: Math.max(0, longTermCapitalGainsParam),
    filingStatus,
    taxYear: yearConfig.year,
  });
  const qbiDeduction = qbiComputation.totalDeduction;
  const taxableIncome = Math.max(0, taxableIncomeBeforeQbi - qbiDeduction);

  // Federal income tax (before credits) — separate ordinary slice and LTCG slice.
  // LTCG (long-term gains + qualified dividends) is taxed at LTCG brackets, stacked on top
  // of ordinary taxable income. The slice is capped at the total taxable income (post-deductions)
  // so deductions absorb LTCG last.
  const brackets = yearConfig.ordinaryBrackets[filingStatus];
  const ltcgSlice = Math.min(taxableIncome, Math.max(0, longTermCapitalGainsParam));
  const ordinaryTaxable = Math.max(0, taxableIncome - ltcgSlice);
  const ordinaryFederalTax = calculateProgressiveTax(ordinaryTaxable, brackets);
  const ltcgBrackets = yearConfig.ltcgBrackets[filingStatus];
  const ltcgFederalTax = ltcgSlice > 0
    ? Math.max(
        0,
        calcBracketTax(ordinaryTaxable + ltcgSlice, ltcgBrackets).total
          - calcBracketTax(ordinaryTaxable, ltcgBrackets).total,
      )
    : 0;
  const federalTaxBeforeCredits = ordinaryFederalTax + ltcgFederalTax;

  // Dependent credits (reduce federal tax, not income)
  const taxCredits = calculateDependentCredits(qualifyingChildrenCount, otherDependentsCount, agi, filingStatus, yearConfig.year);
  const federalTax = Math.max(0, federalTaxBeforeCredits - taxCredits);

  // ── State tax (separate engine; floored at 0; withholding only offsets state) ──
  const personal = calculatePersonalStateTax({ taxableIncome, agi, inputs: stateTaxInputs });
  const business = calculateBusinessStateTax({ inputs: stateTaxInputs });
  const personalStateTax = personal.tax;
  const businessStateTax = business.tax;
  const stateTax = personalStateTax + businessStateTax;
  const stateWithheld = personal.withheld + business.withheld;

  // §1411 NIIT: 3.8% × lesser of NII or MAGI over the threshold (MAGI = AGI;
  // the foreign earned income add-back is not modelled).
  const niitThreshold = yearConfig.niitThreshold[filingStatus];
  const niitBase = Math.min(Math.max(0, netInvestmentIncome), Math.max(0, agi - niitThreshold));
  const niit = niitBase * NIIT_RATE;

  // Total liability includes state tax due (already net of state withholding)
  const totalTaxLiability = federalTax + seTax.total + stateTax + niit + additionalMedicareWageTax;
  // taxesWithheld passed in is FEDERAL-side withholding only (state isolated)
  const federalWithheld = Math.max(0, taxesWithheld);
  // Additional Medicare Tax withheld is a federal credit of its own (Form 8959
  // Part V) — never mixed into ordinary Medicare or income-tax withholding.
  // Excess Social Security is likewise a payment credit: the liability above is unchanged.
  const totalPaid = federalWithheld + additionalMedicareWithheld + excessSocialSecurityCredit + additionalTaxPaid;
  const remainingLiability = Math.max(0, totalTaxLiability - totalPaid);

  // Quarterly — IRS estimated-tax periods (Q1: Jan–Mar, Q2: Apr–May,
  // Q3: Jun–Aug, Q4: Sep–Dec). NOT calendar quarters.
  // A finished tax year has one (final) period left; a year that has not
  // started yet still has all four.
  const now = new Date();
  const m = now.getMonth();
  const calendarYear = now.getFullYear();
  const currentQuarter =
    taxYear != null && taxYear < calendarYear ? 4
    : taxYear != null && taxYear > calendarYear ? 1
    : m < 3 ? 1 : m < 5 ? 2 : m < 8 ? 3 : 4;
  const remainingQuarters = Math.max(1, 4 - currentQuarter + 1);
  const quarterlyEstimate = remainingLiability / remainingQuarters;

  // Rates
  const effectiveRate = calculateEffectiveRate(totalTaxLiability, totalReturnIncomeBeforeAdjustments);
  const federalEffectiveRate = calculateEffectiveRate(federalTax, totalReturnIncomeBeforeAdjustments);
  // Ordinary-income marginal rate: preferential long-term gains are stacked on
  // top at their own rates, so they never push ordinary income into a higher bracket.
  const marginalRate = getMarginalRate(ordinaryTaxable, brackets);

  // Safe harbor (legacy compat)
  const safeHarborTarget = computeSafeHarbor({
    filingStatus,
    currentYearTax: totalTaxLiability,
    totalPaid,
    prior: { priorYearTax: lastYearTax > 0 ? lastYearTax : null, priorYearAgi: priorYearAgi ?? null, basis: "estimated" },
  }).requiredAnnualPayment;
  const correctedStatus: TaxEstimate["safeHarborStatus"] =
    safeHarborTarget <= 0 ? "on_track"
    : totalPaid >= safeHarborTarget ? "ahead"
    : totalPaid >= safeHarborTarget * 0.75 ? "on_track"
    : "behind";

  // Per-paycheck recommendation
  const effectivePayPeriods = Math.max(1, remainingPayPeriods);
  const recommendedSetAside = remainingLiability / effectivePayPeriods;

  // Optional withholding override (planning layer — does NOT change underlying tax math)
  let targetSetAside = recommendedSetAside;
  if (withholdingOverrideType === "percent" && withholdingOverridePercent != null) {
    const annualTarget = totalIncome * (withholdingOverridePercent / 100);
    const remainingTarget = Math.max(0, annualTarget - totalPaid);
    targetSetAside = remainingTarget / effectivePayPeriods;
  } else if (withholdingOverrideType === "amount" && withholdingOverrideAmount != null) {
    targetSetAside = withholdingOverrideAmount;
  }

  // Time-based tracking
  const tracking = calculateTimeBasedTracking({
    annualTax: totalTaxLiability,
    totalPaid,
    lastYearTax,
    agi,
    priorYearAgi,
    filingStatus,
    taxYear,
  });

  const estimate: TaxEstimate = {
    taxYear: yearConfig.year,
    totalIncome, w2Income, seIncome,
    grossBusinessIncome,
    businessExpenses: businessDeductions,
    netBusinessProfit,
    otherIncome,
    totalReturnIncomeBeforeAdjustments,
    w2PreTaxDeductions,
    w2TaxableIncomeBase,
    halfSETaxDeduction: seTax.deductibleHalf,
    preTaxDeductions, retirement401k, healthInsuranceDeduction,
    studentLoanInterestDeduction,
    businessDeductions, mileageDeduction, agi, standardDeduction, taxableIncome,
    deductionApplied, deductionType: resolvedDeductionType,
    federalTaxBeforeCredits, taxCredits,
    ordinaryFederalTaxBeforeCredits: ordinaryFederalTax,
    preferentialFederalTaxBeforeCredits: ltcgFederalTax,
    preferentialTaxableIncome: ltcgSlice,
    federalTax, seTax,
    personalStateTax, businessStateTax, stateTax,
    seNetIncomeSigned: netSEIncome,
    // Explicit annual state boundary: gross liability, credit applied once to
    // its own category (capped), remaining due = personalStateTax/businessStateTax.
    personalStateTaxGross: personal.gross ?? personalStateTax,
    businessStateTaxGross: business.gross ?? businessStateTax,
    personalStateWithheldCredited: Math.min(personal.withheld, personal.gross ?? 0),
    businessStateWithheldCredited: Math.min(business.withheld, business.gross ?? 0),
    businessStateEligibleGross: Math.max(0, stateTaxInputs.eligibleBusinessGross || 0),
    businessStateEligibleExpenses:
      Math.max(0, stateTaxInputs.eligibleBusinessExpenses || 0) +
      Math.max(0, stateTaxInputs.eligibleBusinessMileage || 0),
    totalTaxLiability,
    taxesAlreadyWithheld: federalWithheld,
    federalWithheld, stateWithheld,
    remainingLiability, quarterlyEstimate, effectiveRate, federalEffectiveRate, marginalRate,
    safeHarborTarget, safeHarborStatus: correctedStatus, recommendedSetAside, targetSetAside,
    tracking,
    qbiDeduction, qbiComputation,
    niit,
    additionalMedicareWageTax,
    additionalMedicareWithheld,
    excessSocialSecurityCredit,
    niitComputation: { netInvestmentIncome: Math.max(0, netInvestmentIncome), magi: agi, threshold: niitThreshold, base: niitBase },
    adjustments: [],
  };
  // Populate the developer-diagnostic pipeline. Purely derived from the
  // already-computed estimate — never influences tax math.
  estimate.adjustments = buildTaxAdjustmentPipeline(estimate);
  return estimate;
}
