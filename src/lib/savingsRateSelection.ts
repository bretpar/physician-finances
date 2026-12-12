import type { FilingStatus } from "@/lib/taxBrackets";
/**
 * Savings Rate Selection
 * --------------------------------------------------------------------------
 * Single source of truth for "what % should this paycheck/income entry set
 * aside?" — split cleanly by income bucket so Personal Income and Business
 * Income never pull from the wrong rate.
 *
 *   Personal bucket = federal income tax + personal state income tax only.
 *                     Payroll withholdings are credits against the recommendation.
 *                     ⛔ never B&O / business state / SE add-on
 *
 *   Business bucket = federal income tax + SE tax (or pass-through payroll add-on)
 *                     + business state / B&O (if enabled)
 *                     ⛔ never employee-side payroll only
 *
 * The three withholding methods (flat_estimate / dynamic_actual /
 * dynamic_planner) all flow through the same selection logic so the bucket
 * separation is consistent regardless of which method the user picked.
 */
import { isSETaxableEntity, type K1TaxTreatment } from "@/lib/k1TaxTreatment";
import { SE_TAX_RATE, SE_INCOME_FACTOR, MEDICARE_ADDITIONAL_RATE, type TaxEstimate } from "@/lib/taxEngine";
import { SS_RATE, MEDICARE_RATE, getTaxYearConfig, ACTIVE_TAX_YEAR } from "@/lib/taxBrackets";
import { isW2FilingType, normalizeFilingType } from "@/lib/filingTypes";

export type IncomeBucket = "personal" | "business";

export interface SavingsRateSettingsLike {
  withholdingMethod?: string | null;
  /** Election: federal business tax is funded through W-2 payroll withholding. */
  fundBusinessTaxThroughPayroll?: boolean | null;
  manualEffectiveTaxRate?: number | null;
  stateIncomeTaxEnabled?: boolean | null;
  /** Backwards-compatible alias for personal state income tax only. */
  stateTaxEnabled?: boolean | null;
  personalStateTaxMode?: "none" | "flat_rate" | "annual_estimate" | string | null;
  personalStateTaxRate?: number | null;
  businessStateTaxEnabled?: boolean | null;
  /** Configured business state tax base ("gross" receipts or "net_profit"). */
  businessStateTaxBase?: "gross" | "net_profit" | string | null;
  businessStateTaxRate?: number | null;
  businessStateTaxApplicationMode?: "all_business" | "selected" | string | null;
  businessStateTaxCompanyIds?: string[] | null;
}

export interface SavingsRateInput {
  /** Tax year for the wage base; defaults to the supplied estimate's year. */
  taxYear?: number;
  incomeBucket: IncomeBucket;
  /** UI income type ('W2' | '1099' | 'K1' | 'paycheck' | etc.). Optional. */
  incomeType?: string;
  taxSettings: SavingsRateSettingsLike | null | undefined;
  actualEstimate: TaxEstimate | null | undefined;
  currentPaceEstimate?: TaxEstimate | null | undefined;
  forecastEstimate: TaxEstimate | null | undefined;
  companyId?: string | null;
  applyBusinessStateTax?: boolean | null;
  includeSETaxInRecommendation?: boolean | null;
  /** Canonical K-1 treatment. Source of truth for K-1 SE-tax eligibility. */
  k1TaxTreatment?: K1TaxTreatment | null;
  /** Explicit override for K-1 guaranteed payments or other SE-taxable edge cases. */
  isSelfEmploymentTaxable?: boolean | null;
  /** Filing status used for Additional Medicare threshold. Defaults to "single". */
  filingStatus?: FilingStatus | null;
  /** Current annualized W-2 wages already subject to SS payroll tax.
   *  Defaults to actualEstimate.w2Income when omitted. */
  currentW2Wages?: number | null;
  /** Current net self-employment income before the 92.35% factor.
   *  Defaults to actualEstimate.seIncome when omitted. */
  currentNetSEIncome?: number | null;
  /** Gross amount of THIS specific entry (used to compute an entry-accurate
   *  SE rate that correctly handles crossing the SS wage base). */
  entryGrossAmount?: number | null;
  /** Net SE income contribution of THIS entry, before the 92.35% factor.
   *  Defaults to entryGrossAmount when omitted. */
  entryNetSEIncome?: number | null;
}

export interface SeWageBaseDetail {
  /** Tax year the wage base applies to. */
  taxYear: number;
  /** Annual Social Security wage base for the active tax year (dollars). */
  ssWageBase: number;
  /** W-2 wages already counted toward the wage base (dollars). */
  w2WagesCounted: number;
  /** Prior SE/K-1 net SE base (gross × 92.35%) counted toward the wage base, EXCLUDING this entry. */
  priorSeBaseCounted: number;
  /** This entry's SE base (net SE × 92.35%) considered when crossing the cap. */
  entrySeBase: number;
  /** Remaining Social Security wage base BEFORE this entry (dollars). */
  ssRemainingBefore: number;
  /** Portion of this entry's SE base that is subject to SE Social Security (dollars). */
  ssTaxableForEntry: number;
  /** Portion of this entry's SE base that is ABOVE the Social Security cap (dollars). */
  ssAboveCapForEntry: number;
  /** True when the entry crosses the cap — some but not all of its SE base is SS-taxable. */
  partiallyCapped: boolean;
  /** True when the wage base is fully used and no SE Social Security applies to this entry. */
  fullyCapped: boolean;
}

export interface SavingsRateResult {
  /** Total recommended set-aside rate (percent, e.g. 17.5). */
  rate: number;
  /** Component breakdown (percent values) for transparency / tooltips. */
  components: {
    federal: number;
    employeeSocialSecurity: number;
    employeeMedicare: number;
    /** Combined SE add-on (sum of seSocialSecurity + seMedicare + seAdditionalMedicare). */
    selfEmployment: number;
    /** SE Social Security portion (drops to 0 once SS wage base reached). */
    seSocialSecurity: number;
    /** SE Medicare portion (2.9% × 0.9235 ≈ 2.68%, always applies on SE income). */
    seMedicare: number;
    /** SE Additional Medicare (0.9% × 0.9235) above filing-status threshold. */
    seAdditionalMedicare: number;
    /** True when the SS wage base has been reached (SS portion is $0). */
    seSocialSecurityCapped: boolean;
    /** Detailed wage-base accounting for the entry — present when SE tax applies. */
    seWageBaseDetail?: SeWageBaseDetail;
    personalState: number;
    businessState: number;
  };
  /** Which method drove the federal portion. */
  method: "flat_estimate" | "dynamic_actual" | "dynamic_planner";
  baseRateSource: "manualEffectiveTaxRate" | "federalEffectiveRate" | "effectiveRate";
  /** Human label for UI. */
  label: string;
}

export type WithholdingProfileRateSource = "flat_estimate" | "dynamic_actual" | "dynamic_planner";

export interface WithholdingProfileRateResult {
  methodUsed: WithholdingProfileRateSource;
  /** Dynamic business recommendation base: federal income tax only ÷ total return income. */
  federalProfileRate: number;
  /** All-inclusive display rate: total estimated annual tax ÷ total return income. */
  canonicalEffectiveTaxRate: number;
  source: WithholdingProfileRateSource;
  estimateSource: "manual" | "actual-only" | "forecast";
  label: string;
}

const ZERO_COMPONENTS = {
  federal: 0,
  employeeSocialSecurity: 0,
  employeeMedicare: 0,
  selfEmployment: 0,
  seSocialSecurity: 0,
  seMedicare: 0,
  seAdditionalMedicare: 0,
  seSocialSecurityCapped: false,
  seWageBaseDetail: undefined as SeWageBaseDetail | undefined,
  personalState: 0,
  businessState: 0,
};

const roundRate = (n: number) => Math.round(Math.max(0, Number(n) || 0) * 100) / 100;

function totalReturnIncome(estimate: TaxEstimate | null | undefined): number {
  return Math.max(0, Number(estimate?.totalReturnIncomeBeforeAdjustments || estimate?.totalIncome || 0));
}

function dynamicOrdinaryIncomeProfileRate(estimate: TaxEstimate | null | undefined): number {
  if (estimate?.federalEffectiveRate != null) return roundRate(estimate.federalEffectiveRate);
  const ordinaryIncomeTax = Math.max(0, Number(estimate?.federalTax || 0) + Number(estimate?.personalStateTax || 0));
  const income = totalReturnIncome(estimate);
  if (income <= 0) return 0;
  return roundRate((ordinaryIncomeTax / income) * 100);
}

function canonicalEffectiveTaxRate(estimate: TaxEstimate | null | undefined): number {
  if (estimate?.effectiveRate != null) return roundRate(estimate.effectiveRate);
  const totalTax = Math.max(0, Number(estimate?.totalTaxLiability || 0));
  const income = totalReturnIncome(estimate);
  if (income <= 0) return 0;
  return roundRate((totalTax / income) * 100);
}

function isSETaxableIncome(input: SavingsRateInput): boolean {
  if (input.isSelfEmploymentTaxable != null) return !!input.isSelfEmploymentTaxable;
  const filing = normalizeFilingType(input.incomeType);
  return isSETaxableEntity({
    filingType: filing,
    k1TaxTreatment: input.k1TaxTreatment,
    includeSETaxInRecommendation: input.includeSETaxInRecommendation,
  });
}

export function getBaseRateForIncomeType(input: SavingsRateInput): SavingsRateResult {
  const { incomeBucket, incomeType, taxSettings } = input;
  const settings = taxSettings ?? {};
  const profile = getSelectedWithholdingProfileRate({
    taxSettings: settings,
    actualEstimate: input.actualEstimate,
    currentPaceEstimate: input.currentPaceEstimate,
    forecastEstimate: input.forecastEstimate,
  });
  const method = profile.methodUsed;
  const filing = normalizeFilingType(incomeType);
  const useAllInclusiveBase = incomeBucket === "personal" || isW2FilingType(filing);
  const baseRate = method === "flat_estimate"
    ? profile.federalProfileRate
    : useAllInclusiveBase
      ? profile.canonicalEffectiveTaxRate
      : profile.federalProfileRate;
  const baseRateSource = method === "flat_estimate"
    ? "manualEffectiveTaxRate"
    : useAllInclusiveBase
      ? "effectiveRate"
      : "federalEffectiveRate";

  const components = { ...ZERO_COMPONENTS, federal: baseRate };
  if (incomeBucket === "business" && !useAllInclusiveBase) {
    if (isSETaxableIncome(input)) {
      const seBreakdown = computeMarginalSelfEmploymentBreakdown(input);
      components.seSocialSecurity = seBreakdown.socialSecurity;
      components.seMedicare = seBreakdown.medicare;
      components.seAdditionalMedicare = seBreakdown.additionalMedicare;
      components.seSocialSecurityCapped = seBreakdown.socialSecurityCapped;
      components.seWageBaseDetail = seBreakdown.wageBaseDetail;
      components.selfEmployment = seBreakdown.socialSecurity + seBreakdown.medicare + seBreakdown.additionalMedicare;
    }
    components.businessState = getBusinessStateRate(settings, input);
  }

  const rate = roundRate(
    components.federal +
    components.employeeSocialSecurity +
    components.employeeMedicare +
    components.selfEmployment +
    components.personalState +
    components.businessState,
  );

  return { rate, components, method, baseRateSource, label: profile.label };
}

export function getSelectedWithholdingProfileRate(input: {
  taxSettings: SavingsRateSettingsLike | null | undefined;
  actualEstimate: TaxEstimate | null | undefined;
  currentPaceEstimate?: TaxEstimate | null | undefined;
  forecastEstimate: TaxEstimate | null | undefined;
}): WithholdingProfileRateResult {
  const settings = input.taxSettings ?? {};
  const method = (settings.withholdingMethod || "dynamic_planner") as WithholdingProfileRateSource;

  if (method === "flat_estimate") {
    const federalProfileRate = roundRate(settings.manualEffectiveTaxRate ?? 0);
    return {
      methodUsed: "flat_estimate",
      federalProfileRate,
      canonicalEffectiveTaxRate: federalProfileRate,
      source: "flat_estimate",
      estimateSource: "manual",
      label: "Using manual tax rate",
    };
  }

  const dynamicEstimate = method === "dynamic_planner" ? input.forecastEstimate : (input.currentPaceEstimate ?? input.actualEstimate);
  const federalProfileRate = dynamicOrdinaryIncomeProfileRate(dynamicEstimate);
  const allInclusiveRate = canonicalEffectiveTaxRate(dynamicEstimate);

  if (method === "dynamic_planner") {
    return {
      methodUsed: "dynamic_planner",
      federalProfileRate,
      canonicalEffectiveTaxRate: allInclusiveRate,
      source: "dynamic_planner",
      estimateSource: "forecast",
      label: "Includes planned/future income",
    };
  }

  return {
    methodUsed: "dynamic_actual",
    federalProfileRate,
    canonicalEffectiveTaxRate: allInclusiveRate,
    source: "dynamic_actual",
      estimateSource: "actual-only",
      label: "Based on actual income pace",
  };
}

/** Business state / B&O rate. Independent from the personal state income switch. */
function getBusinessStateRate(s: SavingsRateSettingsLike, input: SavingsRateInput): number {
  if (!s?.businessStateTaxEnabled) return 0;
  if (input.applyBusinessStateTax === false) return 0;
  if (s.businessStateTaxApplicationMode === "selected") {
    if (!input.companyId) return 0;
    if (!s.businessStateTaxCompanyIds?.includes(input.companyId)) return 0;
  }
  return Math.max(0, Number(s.businessStateTaxRate || 0));
}

/**
 * Business state / B&O rate (PERCENT) for one entry. Exported so the canonical
 * event-recommendation layer can attach this tax to the responsible business
 * only — it must never be blended into a household rate applied to W-2 income.
 */
export function getBusinessStateRateForEntry(
  settings: SavingsRateSettingsLike | null | undefined,
  entry: { companyId?: string | null; applyBusinessStateTax?: boolean | null },
): number {
  return getBusinessStateRate(settings ?? {}, {
    incomeBucket: "business",
    taxSettings: settings,
    actualEstimate: null,
    forecastEstimate: null,
    companyId: entry.companyId,
    applyBusinessStateTax: entry.applyBusinessStateTax,
  });
}

/**
 * Marginal SE tax rate for one entry as a FRACTION of the entry's SE base.
 * Wraps the wage-base-aware breakdown so the canonical recommendation layer
 * reuses the same Social Security cap / Additional Medicare logic rather than
 * re-deriving SE tax.
 */
export function getMarginalSelfEmploymentRateFraction(input: SavingsRateInput): number {
  if (!isSETaxableIncome(input)) return 0;
  const b = computeMarginalSelfEmploymentBreakdown(input);
  return Math.max(0, (b.socialSecurity + b.medicare + b.additionalMedicare) / 100);
}

export interface SelfEmploymentDollarBreakdown {
  socialSecurity: number;
  medicare: number;
  additionalMedicare: number;
  total: number;
  wageBaseDetail: SeWageBaseDetail;
}

/**
 * Entry-level SE tax in DOLLARS (cent-rounded per component, total = sum).
 * Same wage-base / threshold logic as the rate helpers — no second formula.
 * Returns null when the entry is not SE-taxable.
 */
export function getSelfEmploymentDollarBreakdown(input: SavingsRateInput): SelfEmploymentDollarBreakdown | null {
  if (!isSETaxableIncome(input)) return null;
  const b = computeMarginalSelfEmploymentBreakdown(input);
  const r = (n: number) => Math.round(Math.max(0, n) * 100) / 100;
  const socialSecurity = r(b.socialSecurityDollars);
  const medicare = r(b.medicareDollars);
  const additionalMedicare = r(b.additionalMedicareDollars);
  return {
    socialSecurity,
    medicare,
    additionalMedicare,
    total: r(socialSecurity + medicare + additionalMedicare),
    wageBaseDetail: b.wageBaseDetail,
  };
}

/** Legacy "flat" SE effective rate (≈14.13%). Kept for back-compat; the
 *  recommendation layer now uses computeMarginalSelfEmploymentRate so that
 *  Social Security drops off after the annual wage base is reached. */
const SE_EFFECTIVE_RATE_PCT = SE_TAX_RATE * SE_INCOME_FACTOR * 100; // ≈ 14.13

function getSelfEmploymentRate(): number {
  return SE_EFFECTIVE_RATE_PCT;
}

/**
 * Marginal SE recommendation rate (percent of entry gross) that respects
 * the active-year Social Security wage base.
 *
 * Behavior:
 *  - Social Security applies only until W-2 wages + SE base reach SS_WAGE_BASE.
 *  - Medicare always applies on the SE base (2.9%).
 *  - Additional Medicare (0.9%) applies above the filing-status threshold
 *    using the same logic as calculateSETax().
 *  - When an entry amount is provided, splits the SS portion across the cap
 *    so an entry that "crosses" the cap only gets SS on the portion under it.
 *  - When no entry amount is provided, returns the marginal per-dollar rate
 *    at the current boundary (current W-2 wages + current SE base).
 *
 * All wage-base and threshold constants come from taxBrackets.ts (no
 * hardcoded year-specific numbers here).
 */
interface SelfEmploymentBreakdown {
  socialSecurity: number;
  medicare: number;
  additionalMedicare: number;
  socialSecurityCapped: boolean;
  wageBaseDetail: SeWageBaseDetail;
  /** Entry-level SE tax DOLLARS (0 on the marginal per-dollar path). */
  socialSecurityDollars: number;
  medicareDollars: number;
  additionalMedicareDollars: number;
}

function computeMarginalSelfEmploymentBreakdown(input: SavingsRateInput): SelfEmploymentBreakdown {
  const estimate = input.actualEstimate ?? input.currentPaceEstimate ?? input.forecastEstimate ?? null;
  const filing = (input.filingStatus ?? "single") as FilingStatus;
  // The estimate carries the tax year it was computed for.
  const yearConfig = getTaxYearConfig(input.taxYear ?? estimate?.taxYear ?? ACTIVE_TAX_YEAR);
  const ssWageBase = yearConfig.ssWageBase;
  const addlThreshold = yearConfig.additionalMedicareThreshold[filing];

  // Social Security / Additional Medicare are measured against FICA wages
  // (gross W-2 minus Section 125) and NET SE earnings — the same inputs the
  // annual engine's calculateSETax() consumed.
  const w2Wages = Math.max(0, Number(input.currentW2Wages ?? estimate?.seTax?.w2SsWagesUsed ?? estimate?.w2Income ?? 0));
  const currentNetSE = Math.max(0, Number(input.currentNetSEIncome ?? estimate?.seTax?.netSEIncome ?? estimate?.seIncome ?? 0));
  const currentSEBase = currentNetSE * SE_INCOME_FACTOR;

  const entryGross = Math.max(0, Number(input.entryGrossAmount ?? 0));
  const entryNetSE = Math.max(0, Number(input.entryNetSEIncome ?? entryGross));
  const entrySEBase = entryNetSE * SE_INCOME_FACTOR;

  const ssRemainingBefore = Math.max(0, ssWageBase - w2Wages - currentSEBase);
  const socialSecurityCapped = ssRemainingBefore <= 0;

  // ── Entry-aware computation ──
  if (entrySEBase > 0) {
    const baseForRate = entryGross > 0 ? entryGross : entryNetSE;
    if (baseForRate <= 0) {
      return {
        socialSecurity: 0,
        medicare: 0,
        additionalMedicare: 0,
        socialSecurityCapped,
        socialSecurityDollars: 0,
        medicareDollars: 0,
        additionalMedicareDollars: 0,
        wageBaseDetail: {
          taxYear: yearConfig.year,
          ssWageBase,
          w2WagesCounted: w2Wages,
          priorSeBaseCounted: currentSEBase,
          entrySeBase: entrySEBase,
          ssRemainingBefore,
          ssTaxableForEntry: 0,
          ssAboveCapForEntry: entrySEBase,
          partiallyCapped: false,
          fullyCapped: socialSecurityCapped,
        },
      };
    }
    const ssTaxable = Math.min(entrySEBase, ssRemainingBefore);
    const ssAboveCap = Math.max(0, entrySEBase - ssTaxable);
    const ssTax = ssTaxable * SS_RATE;
    const medicareTax = entrySEBase * MEDICARE_RATE;
    const totalEarningsBefore = w2Wages + currentSEBase;
    const totalEarningsAfter = totalEarningsBefore + entrySEBase;
    const overThreshold = Math.max(0, totalEarningsAfter - addlThreshold);
    const addlBase = Math.max(0, Math.min(entrySEBase, overThreshold));
    const addlMedicareTax = addlBase * MEDICARE_ADDITIONAL_RATE;
    const partiallyCapped = ssTaxable > 0 && ssTaxable < entrySEBase;
    return {
      socialSecurity: (ssTax / baseForRate) * 100,
      medicare: (medicareTax / baseForRate) * 100,
      additionalMedicare: (addlMedicareTax / baseForRate) * 100,
      socialSecurityCapped,
      socialSecurityDollars: ssTax,
      medicareDollars: medicareTax,
      additionalMedicareDollars: addlMedicareTax,
      wageBaseDetail: {
        taxYear: yearConfig.year,
        ssWageBase,
        w2WagesCounted: w2Wages,
        priorSeBaseCounted: currentSEBase,
        entrySeBase: entrySEBase,
        ssRemainingBefore,
        ssTaxableForEntry: ssTaxable,
        ssAboveCapForEntry: ssAboveCap,
        partiallyCapped,
        fullyCapped: socialSecurityCapped,
      },
    };
  }

  // ── Marginal per-dollar rate at the current boundary ──
  const ssMarginal = ssRemainingBefore > 0 ? SS_RATE * SE_INCOME_FACTOR : 0;
  const medicareMarginal = MEDICARE_RATE * SE_INCOME_FACTOR;
  const totalEarningsBefore = w2Wages + currentSEBase;
  const addlMarginal = totalEarningsBefore >= addlThreshold ? MEDICARE_ADDITIONAL_RATE * SE_INCOME_FACTOR : 0;
  return {
    socialSecurity: ssMarginal * 100,
    medicare: medicareMarginal * 100,
    additionalMedicare: addlMarginal * 100,
    socialSecurityCapped,
    socialSecurityDollars: 0,
    medicareDollars: 0,
    additionalMedicareDollars: 0,
    wageBaseDetail: {
      taxYear: yearConfig.year,
      ssWageBase,
      w2WagesCounted: w2Wages,
      priorSeBaseCounted: currentSEBase,
      entrySeBase: 0,
      ssRemainingBefore,
      ssTaxableForEntry: 0,
      ssAboveCapForEntry: 0,
      partiallyCapped: false,
      fullyCapped: socialSecurityCapped,
    },
  };
}

export function getSavingsRateForIncomeBucket(
  input: SavingsRateInput,
): SavingsRateResult {
  return getBaseRateForIncomeType(input);
}
