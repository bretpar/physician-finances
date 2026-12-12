/**
 * Single source of truth for tax-year constants.
 *
 * Adding a new tax year:
 *   1. Add a new entry to TAX_YEAR_CONFIGS with brackets, LTCG, standard
 *      deduction, and SS wage base for that year.
 *   2. Bump ACTIVE_TAX_YEAR.
 *
 * Everything else (taxEngine.ts, investmentTaxRecommendation.ts,
 * quickEstimate.ts, useTaxBreakdown.ts, EstimatedTax.tsx) imports the
 * active-year aliases from this file. There are no other places that
 * hardcode bracket numbers.
 */

export type FilingStatus =
  | "single"
  | "married_filing_jointly"
  | "married_filing_separately"
  | "head_of_household";

export interface Bracket {
  min: number;
  max: number; // exclusive upper bound; Infinity for top
  rate: number; // 0-1
}

export interface TaxYearConfig {
  year: number;
  ordinaryBrackets: Record<FilingStatus, Bracket[]>;
  ltcgBrackets: Record<FilingStatus, Bracket[]>;
  standardDeduction: Record<FilingStatus, number>;
  ssWageBase: number;
  /** Threshold above which the 0.9% Additional Medicare Tax applies. */
  additionalMedicareThreshold: Record<FilingStatus, number>;
  /**
   * §199A QBI thresholds — taxable-income-before-QBI at which the SSTB
   * phase-out begins, plus the width of the phase-in range.
   * (Rev. Proc. inflation-indexed; $50k single / $100k MFJ range is statutory.)
   */
  qbiThresholds: Record<FilingStatus, { threshold: number; phaseIn: number }>;
  /** §24 Child Tax Credit maximum per qualifying child. */
  childTaxCreditPerChild: number;
  /** §24(h)(4) credit for other dependents (not indexed). */
  otherDependentCredit: number;
  /** §24(b) MAGI phase-out start ($50 per $1,000 or fraction over). Not indexed. */
  childTaxCreditPhaseOutStart: Record<FilingStatus, number>;
  /** §1411 NIIT MAGI thresholds (statutory, not indexed). */
  niitThreshold: Record<FilingStatus, number>;
}

const CTC_PHASE_OUT_START: Record<FilingStatus, number> = {
  single: 200000, married_filing_jointly: 400000, married_filing_separately: 200000, head_of_household: 200000,
};
// IRC §1411(b): $250k MFJ, $125k MFS, $200k all others.
const NIIT_THRESHOLD: Record<FilingStatus, number> = {
  single: 200000, married_filing_jointly: 250000, married_filing_separately: 125000, head_of_household: 200000,
};

// ── 2025 (kept for historical/comparison use) ────────────────────────────
const CONFIG_2025: TaxYearConfig = {
  year: 2025,
  ordinaryBrackets: {
    single: [
      { min: 0, max: 11925, rate: 0.10 },
      { min: 11925, max: 48475, rate: 0.12 },
      { min: 48475, max: 103350, rate: 0.22 },
      { min: 103350, max: 197300, rate: 0.24 },
      { min: 197300, max: 250525, rate: 0.32 },
      { min: 250525, max: 626350, rate: 0.35 },
      { min: 626350, max: Infinity, rate: 0.37 },
    ],
    married_filing_jointly: [
      { min: 0, max: 23850, rate: 0.10 },
      { min: 23850, max: 96950, rate: 0.12 },
      { min: 96950, max: 206700, rate: 0.22 },
      { min: 206700, max: 394600, rate: 0.24 },
      { min: 394600, max: 501050, rate: 0.32 },
      { min: 501050, max: 751600, rate: 0.35 },
      { min: 751600, max: Infinity, rate: 0.37 },
    ],
    // MFS = MFJ ÷ 2 (IRC §1(a) / Rev. Proc. inflation adjustments)
    married_filing_separately: [
      { min: 0, max: 11925, rate: 0.10 },
      { min: 11925, max: 48475, rate: 0.12 },
      { min: 48475, max: 103350, rate: 0.22 },
      { min: 103350, max: 197300, rate: 0.24 },
      { min: 197300, max: 250525, rate: 0.32 },
      { min: 250525, max: 375800, rate: 0.35 },
      { min: 375800, max: Infinity, rate: 0.37 },
    ],
    // HOH — Rev. Proc. 2024-40
    head_of_household: [
      { min: 0, max: 17000, rate: 0.10 },
      { min: 17000, max: 64850, rate: 0.12 },
      { min: 64850, max: 103350, rate: 0.22 },
      { min: 103350, max: 197300, rate: 0.24 },
      { min: 197300, max: 250500, rate: 0.32 },
      { min: 250500, max: 626350, rate: 0.35 },
      { min: 626350, max: Infinity, rate: 0.37 },
    ],
  },
  ltcgBrackets: {
    single: [
      { min: 0, max: 48350, rate: 0 },
      { min: 48350, max: 533400, rate: 0.15 },
      { min: 533400, max: Infinity, rate: 0.20 },
    ],
    married_filing_jointly: [
      { min: 0, max: 96700, rate: 0 },
      { min: 96700, max: 600050, rate: 0.15 },
      { min: 600050, max: Infinity, rate: 0.20 },
    ],
    married_filing_separately: [
      { min: 0, max: 48350, rate: 0 },
      { min: 48350, max: 300025, rate: 0.15 },
      { min: 300025, max: Infinity, rate: 0.20 },
    ],
    head_of_household: [
      { min: 0, max: 64750, rate: 0 },
      { min: 64750, max: 566700, rate: 0.15 },
      { min: 566700, max: Infinity, rate: 0.20 },
    ],
  },
  standardDeduction: { single: 15750, married_filing_jointly: 31500, married_filing_separately: 15750, head_of_household: 23625 },
  ssWageBase: 176100,
  // Additional Medicare threshold: MFS = $125,000 (IRC §3101(b)(2)(C))
  additionalMedicareThreshold: { single: 200000, married_filing_jointly: 250000, married_filing_separately: 125000, head_of_household: 200000 },
  // §199A thresholds — Rev. Proc. 2024-40. MFS = MFJ ÷ 2. HOH = single.
  qbiThresholds: {
    single: { threshold: 197300, phaseIn: 50000 },
    married_filing_jointly: { threshold: 394600, phaseIn: 100000 },
    married_filing_separately: { threshold: 197300, phaseIn: 50000 },
    head_of_household: { threshold: 197300, phaseIn: 50000 },
  },
  // OBBBA (P.L. 119-21) raised the 2025 CTC to $2,200.
  childTaxCreditPerChild: 2200,
  otherDependentCredit: 500,
  childTaxCreditPhaseOutStart: CTC_PHASE_OUT_START,
  niitThreshold: NIIT_THRESHOLD,
};

// ── 2026 (IRS Rev. Proc. 2025-32; SSA wage base announcement Oct 2025) ───
const CONFIG_2026: TaxYearConfig = {
  year: 2026,
  ordinaryBrackets: {
    single: [
      { min: 0, max: 12400, rate: 0.10 },
      { min: 12400, max: 50400, rate: 0.12 },
      { min: 50400, max: 105700, rate: 0.22 },
      { min: 105700, max: 201775, rate: 0.24 },
      { min: 201775, max: 256225, rate: 0.32 },
      { min: 256225, max: 640600, rate: 0.35 },
      { min: 640600, max: Infinity, rate: 0.37 },
    ],
    married_filing_jointly: [
      { min: 0, max: 24800, rate: 0.10 },
      { min: 24800, max: 100800, rate: 0.12 },
      { min: 100800, max: 211400, rate: 0.22 },
      { min: 211400, max: 403550, rate: 0.24 },
      { min: 403550, max: 512450, rate: 0.32 },
      { min: 512450, max: 768700, rate: 0.35 },
      { min: 768700, max: Infinity, rate: 0.37 },
    ],
    // MFS = MFJ ÷ 2 (IRC §1(a))
    married_filing_separately: [
      { min: 0, max: 12400, rate: 0.10 },
      { min: 12400, max: 50400, rate: 0.12 },
      { min: 50400, max: 105700, rate: 0.22 },
      { min: 105700, max: 201775, rate: 0.24 },
      { min: 201775, max: 256225, rate: 0.32 },
      { min: 256225, max: 384350, rate: 0.35 },
      { min: 384350, max: Infinity, rate: 0.37 },
    ],
    // HOH — Rev. Proc. 2025-32
    head_of_household: [
      { min: 0, max: 17700, rate: 0.10 },
      { min: 17700, max: 67450, rate: 0.12 },
      { min: 67450, max: 105700, rate: 0.22 },
      { min: 105700, max: 201750, rate: 0.24 },
      { min: 201750, max: 256200, rate: 0.32 },
      { min: 256200, max: 640600, rate: 0.35 },
      { min: 640600, max: Infinity, rate: 0.37 },
    ],
  },
  ltcgBrackets: {
    single: [
      { min: 0, max: 49450, rate: 0 },
      { min: 49450, max: 545500, rate: 0.15 },
      { min: 545500, max: Infinity, rate: 0.20 },
    ],
    married_filing_jointly: [
      { min: 0, max: 98900, rate: 0 },
      { min: 98900, max: 613700, rate: 0.15 },
      { min: 613700, max: Infinity, rate: 0.20 },
    ],
    married_filing_separately: [
      { min: 0, max: 49450, rate: 0 },
      { min: 49450, max: 306850, rate: 0.15 },
      { min: 306850, max: Infinity, rate: 0.20 },
    ],
    head_of_household: [
      { min: 0, max: 66200, rate: 0 },
      { min: 66200, max: 579600, rate: 0.15 },
      { min: 579600, max: Infinity, rate: 0.20 },
    ],
  },
  standardDeduction: { single: 16100, married_filing_jointly: 32200, married_filing_separately: 16100, head_of_household: 24150 },
  ssWageBase: 184500,
  additionalMedicareThreshold: { single: 200000, married_filing_jointly: 250000, married_filing_separately: 125000, head_of_household: 200000 },
  // §199A — Rev. Proc. 2025-32 §4.26. OBBBA widened the phase-in range to
  // $75k ($150k MFJ) from 2026. MFS threshold is $201,775; all others $201,750.
  qbiThresholds: {
    single: { threshold: 201750, phaseIn: 75000 },
    married_filing_jointly: { threshold: 403500, phaseIn: 150000 },
    married_filing_separately: { threshold: 201775, phaseIn: 75000 },
    head_of_household: { threshold: 201750, phaseIn: 75000 },
  },
  // Rev. Proc. 2025-32 §4.05: $2,200 maximum per child for 2026.
  childTaxCreditPerChild: 2200,
  otherDependentCredit: 500,
  childTaxCreditPhaseOutStart: CTC_PHASE_OUT_START,
  niitThreshold: NIIT_THRESHOLD,
};

// ── 2027 (IRS Rev. Proc. 2026-35; SSA wage base notice 91 FR 67380, Oct 2026) ──
const CONFIG_2027: TaxYearConfig = {
  year: 2027,
  ordinaryBrackets: {
    // Rev. Proc. 2026-35 §3.01 Table 3
    single: [
      { min: 0, max: 12800, rate: 0.10 },
      { min: 12800, max: 52025, rate: 0.12 },
      { min: 52025, max: 109125, rate: 0.22 },
      { min: 109125, max: 208325, rate: 0.24 },
      { min: 208325, max: 264550, rate: 0.32 },
      { min: 264550, max: 661375, rate: 0.35 },
      { min: 661375, max: Infinity, rate: 0.37 },
    ],
    // Table 1
    married_filing_jointly: [
      { min: 0, max: 25600, rate: 0.10 },
      { min: 25600, max: 104050, rate: 0.12 },
      { min: 104050, max: 218250, rate: 0.22 },
      { min: 218250, max: 416650, rate: 0.24 },
      { min: 416650, max: 529100, rate: 0.32 },
      { min: 529100, max: 793650, rate: 0.35 },
      { min: 793650, max: Infinity, rate: 0.37 },
    ],
    // Table 4
    married_filing_separately: [
      { min: 0, max: 12800, rate: 0.10 },
      { min: 12800, max: 52025, rate: 0.12 },
      { min: 52025, max: 109125, rate: 0.22 },
      { min: 109125, max: 208325, rate: 0.24 },
      { min: 208325, max: 264550, rate: 0.32 },
      { min: 264550, max: 396825, rate: 0.35 },
      { min: 396825, max: Infinity, rate: 0.37 },
    ],
    // Table 2
    head_of_household: [
      { min: 0, max: 18250, rate: 0.10 },
      { min: 18250, max: 69650, rate: 0.12 },
      { min: 69650, max: 109100, rate: 0.22 },
      { min: 109100, max: 208300, rate: 0.24 },
      { min: 208300, max: 264550, rate: 0.32 },
      { min: 264550, max: 661350, rate: 0.35 },
      { min: 661350, max: Infinity, rate: 0.37 },
    ],
  },
  // Rev. Proc. 2026-35 §3.03
  ltcgBrackets: {
    single: [
      { min: 0, max: 51050, rate: 0 },
      { min: 51050, max: 563200, rate: 0.15 },
      { min: 563200, max: Infinity, rate: 0.20 },
    ],
    married_filing_jointly: [
      { min: 0, max: 102100, rate: 0 },
      { min: 102100, max: 633600, rate: 0.15 },
      { min: 633600, max: Infinity, rate: 0.20 },
    ],
    married_filing_separately: [
      { min: 0, max: 51050, rate: 0 },
      { min: 51050, max: 316800, rate: 0.15 },
      { min: 316800, max: Infinity, rate: 0.20 },
    ],
    head_of_household: [
      { min: 0, max: 68350, rate: 0 },
      { min: 68350, max: 598400, rate: 0.15 },
      { min: 598400, max: Infinity, rate: 0.20 },
    ],
  },
  // Rev. Proc. 2026-35 §3.15
  standardDeduction: { single: 16600, married_filing_jointly: 33200, married_filing_separately: 16600, head_of_household: 24925 },
  // SSA contribution and benefit base for 2027.
  ssWageBase: 192300,
  additionalMedicareThreshold: { single: 200000, married_filing_jointly: 250000, married_filing_separately: 125000, head_of_household: 200000 },
  // Rev. Proc. 2026-35 §3.28: phase-in range is $75k ($150k MFJ).
  qbiThresholds: {
    single: { threshold: 208300, phaseIn: 75000 },
    married_filing_jointly: { threshold: 416600, phaseIn: 150000 },
    married_filing_separately: { threshold: 208325, phaseIn: 75000 },
    head_of_household: { threshold: 208300, phaseIn: 75000 },
  },
  // Rev. Proc. 2026-35 §3.05: $2,300 maximum per child for 2027.
  childTaxCreditPerChild: 2300,
  otherDependentCredit: 500,
  childTaxCreditPhaseOutStart: CTC_PHASE_OUT_START,
  niitThreshold: NIIT_THRESHOLD,
};

const TAX_YEAR_CONFIGS: Record<number, TaxYearConfig> = {
  2025: CONFIG_2025,
  2026: CONFIG_2026,
  2027: CONFIG_2027,
};

/**
 * LEGACY default year, used only when a caller passes no tax year (older
 * pure-math callers and tests). Financial calculation paths pass an explicit
 * tax year (see src/lib/taxYearContext.ts) — do NOT bump this to roll the app
 * forward; add a config above instead.
 */
export const ACTIVE_TAX_YEAR = 2026;

/** Tax years with verified federal parameters, ascending. */
export const SUPPORTED_TAX_YEARS: readonly number[] = Object.keys(TAX_YEAR_CONFIGS).map(Number).sort((a, b) => a - b);

export function isTaxYearSupported(year: number | null | undefined): boolean {
  return typeof year === "number" && TAX_YEAR_CONFIGS[year] !== undefined;
}

export interface TaxYearRulesResolution {
  /** The year that was asked for. */
  requestedYear: number;
  /** The year whose published rules are actually applied. */
  rulesYear: number;
  /** False when `requestedYear` has no published rules and the nearest known year stands in. */
  supported: boolean;
  config: TaxYearConfig;
}

/**
 * Resolve the rules for a tax year WITHOUT hiding a substitution: a year with
 * no published rules gets the nearest known year's rules and `supported: false`
 * so callers can tell the user the figures are provisional.
 */
export function resolveTaxYearRules(year: number): TaxYearRulesResolution {
  if (TAX_YEAR_CONFIGS[year]) return { requestedYear: year, rulesYear: year, supported: true, config: TAX_YEAR_CONFIGS[year] };
  const first = SUPPORTED_TAX_YEARS[0];
  const last = SUPPORTED_TAX_YEARS[SUPPORTED_TAX_YEARS.length - 1];
  const rulesYear = year < first ? first : last;
  return { requestedYear: year, rulesYear, supported: false, config: TAX_YEAR_CONFIGS[rulesYear] };
}

/** Rules for `year` (nearest known year when unpublished — check `resolveTaxYearRules` to detect that). */
export function getTaxYearConfig(year: number = ACTIVE_TAX_YEAR): TaxYearConfig {
  return resolveTaxYearRules(year).config;
}

const ACTIVE = TAX_YEAR_CONFIGS[ACTIVE_TAX_YEAR];

// ── Legacy-default-year aliases. These are fixed to ACTIVE_TAX_YEAR and are
// kept for display defaults and older tests; calculations must read
// getTaxYearConfig(taxYear) with an explicit year instead. ───────────────
export const ORDINARY_BRACKETS = ACTIVE.ordinaryBrackets;
export const LTCG_BRACKETS = ACTIVE.ltcgBrackets;
export const STANDARD_DEDUCTION = ACTIVE.standardDeduction;
export const SS_WAGE_BASE = ACTIVE.ssWageBase;
export const ADDITIONAL_MEDICARE_THRESHOLD = ACTIVE.additionalMedicareThreshold;
export const QBI_THRESHOLDS = ACTIVE.qbiThresholds;
export const NIIT_RATE = 0.038;

// ── Backward-compat aliases (kept so existing imports keep compiling).
// These now point at the active year, so 2025 imports get 2026 numbers.
// New code should use the unsuffixed exports above.
export const ORDINARY_BRACKETS_2025 = ORDINARY_BRACKETS;
export const LTCG_BRACKETS_2025 = LTCG_BRACKETS;
export const STANDARD_DEDUCTION_2025 = STANDARD_DEDUCTION;
export const SS_WAGE_BASE_2025 = SS_WAGE_BASE;

// ── SE tax constants (statutory; do not change with the year) ────────────
export const SS_RATE = 0.124;
export const MEDICARE_RATE = 0.029;
export const SE_INCOME_FACTOR = 0.9235;

export interface BracketLine {
  rate: number;
  bracketMin: number;
  bracketMax: number;
  amountInBracket: number;
  taxInBracket: number;
}

export interface BracketCalc {
  total: number;
  lines: BracketLine[];
}

export function calcBracketTax(taxableIncome: number, brackets: Bracket[]): BracketCalc {
  const lines: BracketLine[] = [];
  if (taxableIncome <= 0) {
    return { total: 0, lines: [] };
  }
  let total = 0;
  for (const b of brackets) {
    if (taxableIncome <= b.min) break;
    const upper = Math.min(taxableIncome, b.max);
    const amt = upper - b.min;
    if (amt <= 0) continue;
    const tax = amt * b.rate;
    total += tax;
    lines.push({
      rate: b.rate,
      bracketMin: b.min,
      bracketMax: b.max,
      amountInBracket: amt,
      taxInBracket: tax,
    });
  }
  return { total, lines };
}

export interface SETaxCalc {
  netSEIncome: number;
  seBase: number; // 92.35% of net SE income
  ssTaxable: number;
  ssTax: number;
  medicareTax: number;
  total: number;
  deductibleHalf: number;
}

export function calcSETax(netSEIncome: number, w2Wages = 0, taxYear?: number): SETaxCalc {
  if (netSEIncome <= 0) {
    return { netSEIncome: 0, seBase: 0, ssTaxable: 0, ssTax: 0, medicareTax: 0, total: 0, deductibleHalf: 0 };
  }
  const seBase = netSEIncome * SE_INCOME_FACTOR;
  const ssRemaining = Math.max(0, getTaxYearConfig(taxYear).ssWageBase - w2Wages);
  const ssTaxable = Math.min(seBase, ssRemaining);
  const ssTax = ssTaxable * SS_RATE;
  const medicareTax = seBase * MEDICARE_RATE;
  const total = ssTax + medicareTax;
  return { netSEIncome, seBase, ssTaxable, ssTax, medicareTax, total, deductibleHalf: total / 2 };
}

export function getMarginalRate(taxableIncome: number, brackets: Bracket[]): number {
  if (taxableIncome <= 0) return 0;
  for (const b of brackets) {
    if (taxableIncome > b.min && taxableIncome <= b.max) return b.rate;
  }
  return brackets[brackets.length - 1].rate;
}

export function fmtPct(n: number): string {
  return `${(n * 100).toFixed(0)}%`;
}
