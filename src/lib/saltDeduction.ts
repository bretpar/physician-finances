/**
 * SALT + itemized deductions (developer MVP).
 *
 * Pure calculation module — no persistence, no React. The tax engine keeps its
 * single flat `itemizedDeductionAmount` input; this module is the ONLY place
 * that derives that number from per-category SALT inputs.
 *
 * 2026 rules implemented here:
 *  - SALT = property taxes + greater of (state income tax OR state/local sales
 *    tax) + personal property tax.
 *  - SALT cap: $40,400 generally, $20,200 married filing separately.
 *  - Cap phase-down: reduced by 30% of MAGI above $505,000
 *    ($252,500 MFS), floored at the statutory minimum ($10,000 / $5,000 MFS).
 *  - Total itemized = capped SALT + other itemized deductions.
 *  - Standard vs itemized: the greater of the two is always applied.
 */

import { ACTIVE_TAX_YEAR, getTaxYearConfig, type FilingStatus } from "@/lib/taxBrackets";

export interface SaltYearRules {
  cap: number; capMfs: number; floor: number; floorMfs: number; threshold: number; thresholdMfs: number;
}
/**
 * IRC §164(b)(7) (P.L. 119-21 §70120): $40,000 cap / $500,000 threshold for
 * 2025, $40,400 / $505,000 for 2026, then 101% of the prior year's amounts
 * through 2029 (2027: $40,804 / $510,050). MFS is one half. The $10,000
 * ($5,000 MFS) floor is fixed. Years from 2030 are not modelled here.
 */
export const SALT_RULES_BY_YEAR: Record<number, SaltYearRules> = {
  2025: { cap: 40_000, capMfs: 20_000, floor: 10_000, floorMfs: 5_000, threshold: 500_000, thresholdMfs: 250_000 },
  2026: { cap: 40_400, capMfs: 20_200, floor: 10_000, floorMfs: 5_000, threshold: 505_000, thresholdMfs: 252_500 },
  2027: { cap: 40_804, capMfs: 20_402, floor: 10_000, floorMfs: 5_000, threshold: 510_050, thresholdMfs: 255_025 },
};
/** SALT rules for a tax year; omitted/unknown year = the legacy default year. */
export function getSaltRules(taxYear?: number): SaltYearRules {
  return SALT_RULES_BY_YEAR[taxYear ?? ACTIVE_TAX_YEAR] ?? SALT_RULES_BY_YEAR[getTaxYearConfig(taxYear).year];
}
// Legacy 2026 aliases (display defaults and existing tests).
export const SALT_CAP_2026 = SALT_RULES_BY_YEAR[2026].cap;
export const SALT_CAP_2026_MFS = SALT_RULES_BY_YEAR[2026].capMfs;
export const SALT_FLOOR_2026 = SALT_RULES_BY_YEAR[2026].floor;
export const SALT_FLOOR_2026_MFS = SALT_RULES_BY_YEAR[2026].floorMfs;
export const SALT_PHASEDOWN_THRESHOLD_2026 = SALT_RULES_BY_YEAR[2026].threshold;
export const SALT_PHASEDOWN_THRESHOLD_2026_MFS = SALT_RULES_BY_YEAR[2026].thresholdMfs;
export const SALT_PHASEDOWN_RATE = 0.3;

/** §163(h)(3) acquisition-debt limits for post-2017 mortgages. */
export const MORTGAGE_DEBT_LIMIT = 750_000;
export const MORTGAGE_DEBT_LIMIT_MFS = 375_000;

const nonNeg = (n: unknown) => {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? v : 0;
};

const isMfs = (filingStatus: FilingStatus) => filingStatus === "married_filing_separately";

export type StateTaxEntryMode = "estimate" | "manual";

export interface ItemizedDeductionInputs {
  /** Tax year whose SALT cap/threshold apply. Omitted = legacy default year. */
  taxYear?: number;
  /** Real-estate / property taxes paid. */
  propertyTax: number;
  /** How the state income tax figure is sourced. */
  stateIncomeTaxMode: StateTaxEntryMode;
  /** Engine-estimated state income tax (used when mode = "estimate"). */
  stateIncomeTaxEstimate: number;
  /** User-entered state income tax (used when mode = "manual"). */
  stateIncomeTaxManual: number;
  /** Base state/local general sales tax (table estimate or actual). */
  salesTaxBase: number;
  /** Sales tax on large purchases (car, boat, home materials). */
  salesTaxLargePurchases: number;
  /** Personal property tax (vehicle registration value-based portion). */
  personalPropertyTax: number;
  /** Advanced override: force the sales-tax path even if income tax is larger. */
  forceSalesTaxElection: boolean;
  /**
   * @deprecated IGNORED. A client-controlled value must never raise (or lower)
   * the statutory SALT cap. Kept only so persisted values type-check.
   */
  saltCapOverride?: number | null;

  /** Qualified home mortgage interest paid this year. */
  mortgageInterest?: number;
  /**
   * Average mortgage balance for the year. When provided and above the
   * acquisition-debt limit, interest is prorated to the deductible share.
   * Leave blank/undefined to deduct the full interest entered.
   */
  mortgageBalance?: number | null;
  /** Other itemized deductions (charity, etc.). */
  otherItemizedDeductions: number;
  filingStatus: FilingStatus;
  /** Modified AGI driving the cap phase-down. */
  magi: number;
}

export interface ItemizedDeductionResult {
  stateIncomeTax: number;
  salesTaxTotal: number;
  /** Which SALT election won. */
  electedStateTaxType: "income" | "sales";
  electedStateTaxAmount: number;
  propertyTax: number;
  personalPropertyTax: number;
  /** SALT before the cap. */
  saltBeforeCap: number;
  /** Statutory cap for the filing status. */
  baseCap: number;
  /** Cap reduction from the MAGI phase-down. */
  phaseDownAmount: number;
  /** Cap actually applied after phase-down / floor / override. */
  effectiveCap: number;
  /** SALT allowed after the cap. */
  saltDeduction: number;
  /** Amount of SALT lost to the cap. */
  saltDisallowed: number;
  /** Mortgage interest entered. */
  mortgageInterest: number;
  /** Deductible share of mortgage interest after the debt limit. */
  mortgageInterestDeductible: number;
  /** Interest disallowed by the acquisition-debt limit. */
  mortgageInterestDisallowed: number;
  /** Debt limit used for the mortgage interest proration. */
  mortgageDebtLimit: number;
  otherItemizedDeductions: number;
  /** Capped SALT + mortgage interest + other itemized. */
  totalItemized: number;
}

export function computeItemizedDeductions(input: ItemizedDeductionInputs): ItemizedDeductionResult {
  const mfs = isMfs(input.filingStatus);

  const stateIncomeTax =
    input.stateIncomeTaxMode === "manual"
      ? nonNeg(input.stateIncomeTaxManual)
      : nonNeg(input.stateIncomeTaxEstimate);
  const salesTaxTotal = nonNeg(input.salesTaxBase) + nonNeg(input.salesTaxLargePurchases);

  const useSales = input.forceSalesTaxElection || salesTaxTotal > stateIncomeTax;
  const electedStateTaxAmount = useSales ? salesTaxTotal : stateIncomeTax;

  const propertyTax = nonNeg(input.propertyTax);
  const personalPropertyTax = nonNeg(input.personalPropertyTax);
  const saltBeforeCap = propertyTax + electedStateTaxAmount + personalPropertyTax;

  const saltRules = getSaltRules(input.taxYear);
  const baseCap = mfs ? saltRules.capMfs : saltRules.cap;
  const floor = mfs ? saltRules.floorMfs : saltRules.floor;
  const threshold = mfs ? saltRules.thresholdMfs : saltRules.threshold;

  const excessMagi = Math.max(0, nonNeg(input.magi) - threshold);
  const rawPhaseDown = excessMagi * SALT_PHASEDOWN_RATE;
  // The phase-down can never push the cap below the statutory floor.
  const phaseDownAmount = Math.min(rawPhaseDown, Math.max(0, baseCap - floor));
  const phasedCap = Math.max(floor, baseCap - phaseDownAmount);

  // Statutory cap/phase-down/floor ALWAYS controls the calculation. Persisted
  // `saltCapOverride` values are intentionally ignored.
  const effectiveCap = phasedCap;


  const saltDeduction = Math.min(saltBeforeCap, effectiveCap);
  const otherItemizedDeductions = nonNeg(input.otherItemizedDeductions);

  const mortgageInterest = nonNeg(input.mortgageInterest);
  const mortgageDebtLimit = mfs ? MORTGAGE_DEBT_LIMIT_MFS : MORTGAGE_DEBT_LIMIT;
  const mortgageBalance = nonNeg(input.mortgageBalance);
  const mortgageInterestDeductible =
    mortgageBalance > mortgageDebtLimit
      ? mortgageInterest * (mortgageDebtLimit / mortgageBalance)
      : mortgageInterest;

  return {
    stateIncomeTax,
    salesTaxTotal,
    electedStateTaxType: useSales ? "sales" : "income",
    electedStateTaxAmount,
    propertyTax,
    personalPropertyTax,
    saltBeforeCap,
    baseCap,
    phaseDownAmount,
    effectiveCap,
    saltDeduction,
    saltDisallowed: Math.max(0, saltBeforeCap - saltDeduction),
    mortgageInterest,
    mortgageInterestDeductible,
    mortgageInterestDisallowed: Math.max(0, mortgageInterest - mortgageInterestDeductible),
    mortgageDebtLimit,
    otherItemizedDeductions,
    totalItemized: saltDeduction + mortgageInterestDeductible + otherItemizedDeductions,
  };
}

export interface DeductionSelection {
  deductionType: "standard" | "itemized";
  standardDeduction: number;
  itemizedDeduction: number;
  /** max(standard, itemized) */
  deductionApplied: number;
  /** Extra deduction gained by itemizing (0 when the standard deduction wins). */
  itemizingBenefit: number;
}

/** Always applies the greater of the standard and itemized deductions. */
export function selectDeduction(params: {
  filingStatus: FilingStatus;
  itemizedTotal: number;
  standardDeductionOverride?: number | null;
  taxYear?: number;
}): DeductionSelection {
  const standardDeduction =
    params.standardDeductionOverride !== null && params.standardDeductionOverride !== undefined
      ? Math.max(0, Number(params.standardDeductionOverride))
      : getTaxYearConfig(params.taxYear).standardDeduction[params.filingStatus];
  const itemizedDeduction = nonNeg(params.itemizedTotal);
  const useItemized = itemizedDeduction > standardDeduction;

  return {
    deductionType: useItemized ? "itemized" : "standard",
    standardDeduction,
    itemizedDeduction,
    deductionApplied: useItemized ? itemizedDeduction : standardDeduction,
    itemizingBenefit: Math.max(0, itemizedDeduction - standardDeduction),
  };
}

/**
 * Bridge between saved tax settings and the engine's flat deduction inputs.
 *
 * When itemized deductions are turned off, saved `deductionType` /
 * `itemizedDeductionAmount` behavior is preserved exactly. When on, SALT is
 * computed here and the greater of standard vs itemized is applied.
 */
export function resolveItemizedDeductionInputs(params: {
  rates: {
    filingStatus: string;
    deductionType: "standard" | "itemized";
    itemizedDeductionAmount: number;
    standardDeductionOverride?: number | null;
    itemizedDeductionsEnabled?: boolean;
    saltPropertyTax?: number;
    saltStateIncomeTaxMode?: StateTaxEntryMode;
    saltStateIncomeTaxManual?: number;
    saltSalesTaxBase?: number;
    saltSalesTaxLargePurchases?: number;
    saltPersonalPropertyTax?: number;
    saltForceSalesTaxElection?: boolean;
    saltCapOverride?: number | null;
    itemizedOtherDeductions?: number;
    itemizedMortgageInterest?: number;
    itemizedMortgageBalance?: number | null;
    personalStateTaxAnnualEstimate?: number;
  };
  /** Fallback state income tax estimate when no annual estimate is saved. */
  stateWithheldEstimate: number;
  magiApprox: number;
  /**
   * Authoritative feature-access decision for the `itemizedDeductions` feature.
   * When explicitly `false`, saved itemized settings must NOT affect the tax
   * calculation, even if `itemizedDeductionsEnabled` is still persisted.
   * Undefined = no gating information supplied (pure-math callers/tests).
   */
  hasFeatureAccess?: boolean;
}): { deductionType: "standard" | "itemized"; itemizedDeductionAmount: number } {
  const { rates } = params;
  if (!rates.itemizedDeductionsEnabled || params.hasFeatureAccess === false) {
    return {
      deductionType: rates.deductionType,
      itemizedDeductionAmount: rates.itemizedDeductionAmount,
    };
  }

  const filingStatus = rates.filingStatus as FilingStatus;
  const savedStateEstimate = nonNeg(rates.personalStateTaxAnnualEstimate);
  const itemized = computeItemizedDeductions({
    propertyTax: nonNeg(rates.saltPropertyTax),
    stateIncomeTaxMode: rates.saltStateIncomeTaxMode === "manual" ? "manual" : "estimate",
    stateIncomeTaxEstimate: savedStateEstimate > 0 ? savedStateEstimate : nonNeg(params.stateWithheldEstimate),
    stateIncomeTaxManual: nonNeg(rates.saltStateIncomeTaxManual),
    salesTaxBase: nonNeg(rates.saltSalesTaxBase),
    salesTaxLargePurchases: nonNeg(rates.saltSalesTaxLargePurchases),
    personalPropertyTax: nonNeg(rates.saltPersonalPropertyTax),
    forceSalesTaxElection: !!rates.saltForceSalesTaxElection,
    saltCapOverride: rates.saltCapOverride ?? null,
    otherItemizedDeductions: nonNeg(rates.itemizedOtherDeductions),
    mortgageInterest: nonNeg(rates.itemizedMortgageInterest),
    mortgageBalance: rates.itemizedMortgageBalance ?? null,
    filingStatus,
    magi: params.magiApprox,
  });

  const selection = selectDeduction({
    filingStatus,
    itemizedTotal: itemized.totalItemized,
    standardDeductionOverride: rates.standardDeductionOverride ?? null,
  });

  // The engine applies `itemizedDeductionAmount` verbatim when the type is
  // "itemized", so only send that when itemizing actually wins.
  return selection.deductionType === "itemized"
    ? { deductionType: "itemized", itemizedDeductionAmount: selection.deductionApplied }
    : { deductionType: "standard", itemizedDeductionAmount: 0 };
}

// ─────────────────────────────────────────────────────────────────────────────
// Canonical engine bridge
// ─────────────────────────────────────────────────────────────────────────────

/**
 * SALT/itemized inputs handed to the canonical tax engine. The engine supplies
 * `filingStatus` and the canonical AGI/MAGI itself — callers must NOT compute a
 * second MAGI approximation.
 */
export type EngineItemizedInputs = Omit<ItemizedDeductionInputs, "filingStatus" | "magi" | "saltCapOverride">;

export interface ItemizedSettingsRates {
  filingStatus: string;
  deductionType: "standard" | "itemized";
  itemizedDeductionAmount: number;
  standardDeductionOverride?: number | null;
  itemizedDeductionsEnabled?: boolean;
  saltPropertyTax?: number;
  saltStateIncomeTaxMode?: StateTaxEntryMode;
  saltStateIncomeTaxManual?: number;
  saltSalesTaxBase?: number;
  saltSalesTaxLargePurchases?: number;
  saltPersonalPropertyTax?: number;
  saltForceSalesTaxElection?: boolean;
  saltCapOverride?: number | null;
  itemizedOtherDeductions?: number;
  itemizedMortgageInterest?: number;
  itemizedMortgageBalance?: number | null;
  personalStateTaxAnnualEstimate?: number;
}

/**
 * Builds the engine-side SALT/itemized inputs from saved settings.
 *
 * Returns `undefined` when the feature is off or the user lacks the
 * `itemizedDeductions` entitlement — saved values stay persisted but cannot
 * affect the canonical calculation. MAGI is deliberately absent: the engine
 * plugs in its own canonical AGI, so Actual / Include-Planned / current-pace
 * modes each phase down SALT with the MAGI belonging to that mode.
 */
export function buildEngineItemizedInputs(params: {
  rates: ItemizedSettingsRates;
  /** Fallback state income tax estimate when no annual estimate is saved. */
  stateWithheldEstimate: number;
  /** Authoritative feature-access decision for `itemizedDeductions`. */
  hasFeatureAccess?: boolean;
}): EngineItemizedInputs | undefined {
  const { rates } = params;
  if (!rates.itemizedDeductionsEnabled || params.hasFeatureAccess === false) return undefined;

  const savedStateEstimate = nonNeg(rates.personalStateTaxAnnualEstimate);
  return {
    propertyTax: nonNeg(rates.saltPropertyTax),
    stateIncomeTaxMode: rates.saltStateIncomeTaxMode === "manual" ? "manual" : "estimate",
    stateIncomeTaxEstimate: savedStateEstimate > 0 ? savedStateEstimate : nonNeg(params.stateWithheldEstimate),
    stateIncomeTaxManual: nonNeg(rates.saltStateIncomeTaxManual),
    salesTaxBase: nonNeg(rates.saltSalesTaxBase),
    salesTaxLargePurchases: nonNeg(rates.saltSalesTaxLargePurchases),
    personalPropertyTax: nonNeg(rates.saltPersonalPropertyTax),
    forceSalesTaxElection: !!rates.saltForceSalesTaxElection,
    otherItemizedDeductions: nonNeg(rates.itemizedOtherDeductions),
    mortgageInterest: nonNeg(rates.itemizedMortgageInterest),
    mortgageBalance: rates.itemizedMortgageBalance ?? null,
  };
}

/**
 * SINGLE point of truth for standard-vs-itemized inside the canonical engine.
 *
 * - When `itemizedInputs` is present, SALT is computed here against the
 *   canonical `magi` and compared to the standard deduction.
 * - When only a legacy flat `itemizedDeductionAmount` is supplied, it is still
 *   honoured but can never drop the deduction below the standard amount.
 */
export function resolveCanonicalDeduction(params: {
  filingStatus: FilingStatus;
  /** Canonical AGI/MAGI from the engine pipeline. */
  magi: number;
  standardDeductionOverride?: number | null;
  deductionType?: "standard" | "itemized";
  itemizedDeductionAmount?: number;
  itemizedInputs?: EngineItemizedInputs;
  taxYear?: number;
}): DeductionSelection & { itemizedDetail: ItemizedDeductionResult | null } {
  const itemizedDetail = params.itemizedInputs
    ? computeItemizedDeductions({
        ...params.itemizedInputs,
        filingStatus: params.filingStatus,
        magi: params.magi,
        taxYear: params.taxYear,
      })
    : null;

  const flatItemized = params.deductionType === "itemized" ? nonNeg(params.itemizedDeductionAmount) : 0;
  const itemizedTotal = Math.max(itemizedDetail?.totalItemized ?? 0, flatItemized);

  const selection = selectDeduction({
    filingStatus: params.filingStatus,
    itemizedTotal,
    standardDeductionOverride: params.standardDeductionOverride ?? null,
    taxYear: params.taxYear,
  });

  return { ...selection, itemizedDetail };
}
