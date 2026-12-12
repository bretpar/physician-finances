/**
 * Federal estimated-tax safe harbor (IRC §6654(d); IRS Pub. 505; Form 2210).
 *
 * Required annual payment = the smaller of
 *   • 90% of the tax for the current year, or
 *   • 100% of the tax shown on the prior-year return — 110% when the
 *     prior-year AGI was more than $150,000 ($75,000 if married filing
 *     separately for the current year).
 *
 * The prior-year test needs the PRIOR year's total tax and the PRIOR year's
 * AGI. Neither is ever inferred from the current year: a missing figure is
 * reported as missing. This helper only compares totals; it does not check
 * that each instalment was paid on time, that the prior year was a full
 * 12-month year with a filed return, or any special exception, so it never
 * states that a penalty cannot apply.
 */
import type { FilingStatus } from "@/lib/taxBrackets";

export const SAFE_HARBOR_HIGH_AGI_THRESHOLD = 150_000;
export const SAFE_HARBOR_HIGH_AGI_THRESHOLD_MFS = 75_000;

export type PriorYearBasis = "final" | "estimated";

export interface PriorYearTaxInput {
  /** Total tax of the year before `taxYear`; null when not recorded. */
  priorYearTax: number | null;
  /** AGI of the year before `taxYear`; null when not recorded. */
  priorYearAgi: number | null;
  /** "final" = from the filed return; "estimated" = not yet final. */
  basis: PriorYearBasis;
}

export type PriorYearTaxInputsByYear = Record<string, Partial<PriorYearTaxInput> | undefined>;

/** Last tax year the single legacy "last year's tax" value was entered for. */
export const LEGACY_LAST_YEAR_TAX_MAX_YEAR = 2026;

/**
 * Prior-year figures for one tax year. A year-specific entry wins. The legacy
 * single "last year's tax" value is preserved for the years it was entered
 * for (through 2026) with AGI unknown and basis "estimated"; it is never
 * carried into a later year, where it would describe the wrong prior year.
 */
export function resolvePriorYearTaxInput(args: {
  taxYear: number;
  byYear?: PriorYearTaxInputsByYear | null;
  legacyLastYearTax?: number | null;
}): PriorYearTaxInput {
  const row = args.byYear?.[String(args.taxYear)];
  const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));
  if (row && (num(row.priorYearTax) != null || num(row.priorYearAgi) != null)) {
    return { priorYearTax: num(row.priorYearTax), priorYearAgi: num(row.priorYearAgi), basis: row.basis === "final" ? "final" : "estimated" };
  }
  const legacy = num(args.legacyLastYearTax);
  if (legacy != null && legacy > 0 && args.taxYear <= LEGACY_LAST_YEAR_TAX_MAX_YEAR) {
    return { priorYearTax: legacy, priorYearAgi: null, basis: "estimated" };
  }
  return { priorYearTax: null, priorYearAgi: null, basis: "estimated" };
}

export function safeHarborHighAgiThreshold(filingStatus: FilingStatus | string | null | undefined): number {
  return filingStatus === "married_filing_separately" ? SAFE_HARBOR_HIGH_AGI_THRESHOLD_MFS : SAFE_HARBOR_HIGH_AGI_THRESHOLD;
}

export interface SafeHarborResult {
  /** 90% of the current-year tax. */
  currentYear90: number;
  /** 100% or 110% of prior-year tax; null when prior-year tax is not recorded. */
  priorYearAmount: number | null;
  /** 1 or 1.1; null when prior-year tax is not recorded. */
  priorYearMultiplier: 1 | 1.1 | null;
  /** True when prior-year AGI is not recorded and 110% is used as the cautious figure. */
  multiplierAssumed: boolean;
  highAgiThreshold: number;
  /** Smaller of the available tests. */
  requiredAnnualPayment: number;
  /** Which test sets the required amount. */
  basisUsed: "current_year_90" | "prior_year";
  priorYearBasis: PriorYearBasis | "missing";
  totalPaid: number;
  shortfall: number;
  /** Total paid reaches the required annual amount. Says nothing about timing. */
  totalMeetsRequiredAmount: boolean;
  /** Plain-language caveats to show with the result. */
  notes: string[];
}

export function computeSafeHarbor(args: {
  filingStatus: FilingStatus | string | null | undefined;
  /** Total tax for the year being paid (estimate or final). */
  currentYearTax: number;
  /** Withholding plus estimated payments applied to the year. */
  totalPaid: number;
  prior: PriorYearTaxInput;
}): SafeHarborResult {
  const currentYear90 = Math.max(0, args.currentYearTax) * 0.9;
  const highAgiThreshold = safeHarborHighAgiThreshold(args.filingStatus);
  const priorTax = args.prior.priorYearTax != null && args.prior.priorYearTax > 0 ? args.prior.priorYearTax : null;
  const notes: string[] = [];

  let priorYearAmount: number | null = null;
  let priorYearMultiplier: 1 | 1.1 | null = null;
  let multiplierAssumed = false;
  if (priorTax != null) {
    if (args.prior.priorYearAgi == null) {
      // Prior-year AGI is not recorded: use the higher 110% figure rather than
      // guess the AGI from this year's income.
      priorYearMultiplier = 1.1;
      multiplierAssumed = true;
      notes.push(`Prior-year AGI is not recorded, so the higher 110% figure is used. Enter it to confirm whether 100% applies (AGI of ${fmtUsd(highAgiThreshold)} or less).`);
    } else {
      priorYearMultiplier = args.prior.priorYearAgi > highAgiThreshold ? 1.1 : 1;
    }
    priorYearAmount = priorTax * priorYearMultiplier;
    if (args.prior.basis !== "final") notes.push("The prior-year tax is an estimate, not the figure from a filed return. Update it once the return is final.");
  } else {
    notes.push("Prior-year total tax is not recorded, so only the 90%-of-this-year test is shown.");
  }

  const usePrior = priorYearAmount != null && priorYearAmount < currentYear90;
  const requiredAnnualPayment = usePrior ? (priorYearAmount as number) : currentYear90;
  const totalPaid = Math.max(0, args.totalPaid);
  const shortfall = Math.max(0, requiredAnnualPayment - totalPaid);
  notes.push("This compares yearly totals only. A penalty can still apply if payments were late for a quarter, or if the prior year was not a full 12-month year with a filed return.");

  return {
    currentYear90,
    priorYearAmount,
    priorYearMultiplier,
    multiplierAssumed,
    highAgiThreshold,
    requiredAnnualPayment,
    basisUsed: usePrior ? "prior_year" : "current_year_90",
    priorYearBasis: priorTax == null ? "missing" : args.prior.basis,
    totalPaid,
    shortfall,
    totalMeetsRequiredAmount: totalPaid >= requiredAnnualPayment,
    notes,
  };
}

function fmtUsd(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}
