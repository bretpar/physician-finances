/**
 * Per-entry tax recommendation for investment income.
 *
 * Applies the correct tax method per entry:
 *  - Short-term sale: ordinary/effective rate
 *  - Long-term sale: long-term capital gains brackets (0/15/20)
 *  - Qualified dividend: long-term capital gains brackets
 *  - Non-qualified (ordinary) dividend: ordinary/effective rate
 */

import { type FilingStatus, type Bracket, calcBracketTax, getTaxYearConfig, NIIT_RATE } from "@/lib/taxBrackets";
import type { InvestmentIncomeType } from "@/hooks/useInvestmentIncome";

export type InvestmentTaxMethod =
  | "long_term_capital_gains"
  | "short_term_ordinary"
  | "qualified_dividend"
  | "ordinary_dividend";

export interface InvestmentTaxRecommendation {
  taxableAmount: number;
  taxMethod: InvestmentTaxMethod;
  /** Decimal rate (e.g. 0.15). For LTCG this is the blended rate across the slice. */
  effectiveRate: number;
  rateLabel: string;
  methodLabel: string;
  estimatedTax: number;
}

const METHOD_LABEL: Record<InvestmentTaxMethod, string> = {
  long_term_capital_gains: "Long-term capital gains",
  short_term_ordinary: "Short-term ordinary income",
  qualified_dividend: "Qualified dividend",
  ordinary_dividend: "Ordinary dividend",
};

export function getInvestmentTaxMethod(
  type: InvestmentIncomeType,
  isQualifiedDividend: boolean,
): InvestmentTaxMethod {
  if (type === "long_term_sale") return "long_term_capital_gains";
  if (type === "short_term_sale") return "short_term_ordinary";
  return isQualifiedDividend ? "qualified_dividend" : "ordinary_dividend";
}

/** Compute tax on a slice of income stacked on top of a baseline, against a bracket set.
 *  Returns the slice tax, blended marginal effective rate, and a human label of the rates spanned.
 */
function calcSliceTax(args: {
  brackets: Bracket[];
  baseTaxableIncome: number;
  slice: number;
}): { tax: number; effectiveRate: number; rateLabel: string } {
  const { brackets, baseTaxableIncome, slice } = args;
  if (slice <= 0) return { tax: 0, effectiveRate: 0, rateLabel: "0%" };
  const base = Math.max(0, baseTaxableIncome);
  const totalUpper = calcBracketTax(base + slice, brackets).total;
  const totalLower = calcBracketTax(base, brackets).total;
  const tax = Math.max(0, totalUpper - totalLower);
  const effectiveRate = tax / slice;
  const ratesUsed: number[] = [];
  for (const b of brackets) {
    const sliceTop = base + slice;
    const overlap = Math.max(0, Math.min(sliceTop, b.max) - Math.max(base, b.min));
    if (overlap > 0) ratesUsed.push(b.rate);
  }
  const unique = Array.from(new Set(ratesUsed));
  const rateLabel =
    unique.length === 1
      ? `${(unique[0] * 100).toFixed(0)}%`
      : unique.map((r) => `${(r * 100).toFixed(0)}%`).join(" / ");
  return { tax, effectiveRate, rateLabel };
}

/** Compute LTCG tax on a slice of gain stacked on top of ordinary taxable income. */
export function calcLtcgTaxOnSlice(args: {
  filingStatus: FilingStatus;
  ordinaryTaxableIncome: number;
  gain: number;
  taxYear?: number;
}): { tax: number; effectiveRate: number; rateLabel: string } {
  return calcSliceTax({
    brackets: getTaxYearConfig(args.taxYear).ltcgBrackets[args.filingStatus],
    baseTaxableIncome: args.ordinaryTaxableIncome,
    slice: args.gain,
  });
}

/** Compute ordinary federal tax on a slice stacked on top of the projected ordinary
 *  taxable income — i.e. the true blended marginal rate for that slice. */
export function calcOrdinaryTaxOnSlice(args: {
  filingStatus: FilingStatus;
  ordinaryTaxableIncome: number;
  slice: number;
  taxYear?: number;
}): { tax: number; effectiveRate: number; rateLabel: string } {
  return calcSliceTax({
    brackets: getTaxYearConfig(args.taxYear).ordinaryBrackets[args.filingStatus],
    baseTaxableIncome: args.ordinaryTaxableIncome,
    slice: args.slice,
  });
}

export function calculateInvestmentTaxRecommendation(args: {
  type: InvestmentIncomeType;
  taxableAmount: number;
  isQualifiedDividend?: boolean;
  filingStatus: FilingStatus;
  /** Projected annual ordinary taxable income (excludes this entry's slice). */
  projectedOrdinaryTaxableIncome: number;
  /** Projected MAGI excluding this entry (from the same canonical estimate). Enables NIIT. */
  projectedMagi?: number;
  /** Projected §1411 net investment income excluding this entry. */
  projectedNetInvestmentIncome?: number;
  /** Tax year of the entry being priced. Omitted = legacy default year. */
  taxYear?: number;
}): InvestmentTaxRecommendation {
  const rec = calculateInvestmentIncomeTaxOnly(args);
  if (args.projectedMagi == null) return rec;
  const niit = calcNiitOnSlice({
    filingStatus: args.filingStatus,
    magi: args.projectedMagi,
    netInvestmentIncome: args.projectedNetInvestmentIncome ?? 0,
    slice: rec.taxableAmount,
    taxYear: args.taxYear,
  });
  if (niit <= 0) return rec;
  const estimatedTax = Math.round((rec.estimatedTax + niit) * 100) / 100;
  return {
    ...rec,
    estimatedTax,
    effectiveRate: rec.taxableAmount > 0 ? estimatedTax / rec.taxableAmount : 0,
    rateLabel: `${rec.rateLabel} + 3.8% NIIT`,
  };
}

/** Incremental §1411 NIIT caused by adding `slice` of investment income. */
export function calcNiitOnSlice(args: { filingStatus: FilingStatus; magi: number; netInvestmentIncome: number; slice: number; taxYear?: number }): number {
  const threshold = getTaxYearConfig(args.taxYear).niitThreshold[args.filingStatus];
  const base = (magi: number, nii: number) => Math.min(Math.max(0, nii), Math.max(0, magi - threshold));
  const slice = Math.max(0, args.slice);
  return (base(args.magi + slice, args.netInvestmentIncome + slice) - base(args.magi, args.netInvestmentIncome)) * NIIT_RATE;
}

function calculateInvestmentIncomeTaxOnly(args: {
  type: InvestmentIncomeType;
  taxableAmount: number;
  isQualifiedDividend?: boolean;
  filingStatus: FilingStatus;
  projectedOrdinaryTaxableIncome: number;
  taxYear?: number;
}): InvestmentTaxRecommendation {
  const { type, taxableAmount, isQualifiedDividend = true, filingStatus, projectedOrdinaryTaxableIncome, taxYear } = args;
  const method = getInvestmentTaxMethod(type, isQualifiedDividend);
  const safeTaxable = Math.max(0, taxableAmount);

  if (method === "long_term_capital_gains" || method === "qualified_dividend") {
    const { tax, effectiveRate, rateLabel } = calcLtcgTaxOnSlice({
      filingStatus,
      ordinaryTaxableIncome: projectedOrdinaryTaxableIncome,
      gain: safeTaxable,
      taxYear,
    });
    return {
      taxableAmount: safeTaxable,
      taxMethod: method,
      effectiveRate,
      rateLabel,
      methodLabel: METHOD_LABEL[method],
      estimatedTax: Math.round(tax * 100) / 100,
    };
  }

  // Short-term sale or non-qualified dividend → blended marginal ordinary rate via slice math
  const { tax, effectiveRate, rateLabel } = calcOrdinaryTaxOnSlice({
    filingStatus,
    ordinaryTaxableIncome: projectedOrdinaryTaxableIncome,
    slice: safeTaxable,
    taxYear,
  });
  return {
    taxableAmount: safeTaxable,
    taxMethod: method,
    effectiveRate,
    rateLabel,
    methodLabel: METHOD_LABEL[method],
    estimatedTax: Math.round(tax * 100) / 100,
  };
}

/**
 * Incremental federal income tax + NIIT from changing the household's
 * investment slices. The baseline must already EXCLUDE the entry being priced
 * (an unsaved Add is naturally absent; an Edit is excluded upstream once).
 */
export function calculateIncrementalInvestmentTax(args: {
  filingStatus: FilingStatus;
  baseOrdinaryTaxableIncome: number;
  basePreferentialTaxableIncome: number;
  baseMagi: number;
  baseNetInvestmentIncome: number;
  deltaOrdinary: number;
  deltaPreferential: number;
  deltaNetInvestmentIncome: number;
  taxYear?: number;
}): { federalIncomeTax: number; niit: number; total: number } {
  const yearConfig = getTaxYearConfig(args.taxYear);
  const ordBrackets = yearConfig.ordinaryBrackets[args.filingStatus];
  const ltBrackets = yearConfig.ltcgBrackets[args.filingStatus];
  const fed = (ordRaw: number, prefRaw: number) => {
    const ord = Math.max(0, ordRaw);
    const pref = Math.max(0, prefRaw + Math.min(0, ordRaw));
    return calcBracketTax(ord, ordBrackets).total
      + calcBracketTax(ord + pref, ltBrackets).total - calcBracketTax(ord, ltBrackets).total;
  };
  const threshold = yearConfig.niitThreshold[args.filingStatus];
  const niitOf = (magi: number, nii: number) => Math.min(Math.max(0, nii), Math.max(0, magi - threshold)) * NIIT_RATE;
  const baseOrd = Math.max(0, args.baseOrdinaryTaxableIncome);
  const basePref = Math.max(0, args.basePreferentialTaxableIncome);
  const federalIncomeTax = fed(baseOrd + args.deltaOrdinary, basePref + args.deltaPreferential) - fed(baseOrd, basePref);
  const niit = niitOf(args.baseMagi + args.deltaOrdinary + args.deltaPreferential, args.baseNetInvestmentIncome + args.deltaNetInvestmentIncome)
    - niitOf(args.baseMagi, args.baseNetInvestmentIncome);
  const round = (n: number) => Math.round(n * 100) / 100;
  return { federalIncomeTax: round(federalIncomeTax), niit: round(niit), total: Math.max(0, round(federalIncomeTax + niit)) };
}

/** The federal liability fields of a canonical household estimate this module reads. */
export interface FederalLiabilityEstimate {
  federalTax: number;
  niit: number;
  seTax?: { total: number } | null;
  additionalMedicareWageTax?: number;
}

/**
 * Federal liability of one canonical household estimate: income tax after
 * credits, NIIT, self-employment tax and Additional Medicare Tax on wages.
 * Before withholding, reserves and estimated payments; state tax excluded.
 */
export function federalLiabilityOf(estimate: FederalLiabilityEstimate): number {
  return (Number(estimate.federalTax) || 0) + (Number(estimate.niit) || 0)
    + (Number(estimate.seTax?.total) || 0) + (Number(estimate.additionalMedicareWageTax) || 0);
}

/**
 * Investment reserve recommendation: the complete household calculation run
 * twice, without the entry and with it, for the same tax year and income
 * scope. Every interaction the engine models (SALT, QBI, NIIT, brackets,
 * income-dependent credits, loss netting) is therefore included once. Returns
 * null when either side is unavailable, so no simplified figure stands in.
 */
export function investmentRecommendationFromEstimates(
  before: FederalLiabilityEstimate | null | undefined,
  after: FederalLiabilityEstimate | null | undefined,
): { federalIncomeTax: number; niit: number; total: number } | null {
  if (!before || !after) return null;
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    federalIncomeTax: round(after.federalTax - before.federalTax),
    niit: round(after.niit - before.niit),
    total: Math.max(0, round(federalLiabilityOf(after) - federalLiabilityOf(before))),
  };
}
