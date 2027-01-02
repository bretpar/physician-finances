// Lightweight federal + SE + state tax estimate used by the public /estimate flow.
// Intentionally simple — this is a marketing preview, not the tax engine.

// Filing status comes from the centralized tax config so Quick Estimate and
// the main engine can never diverge.
export type { FilingStatus } from "@/lib/taxBrackets";
import type { FilingStatus } from "@/lib/taxBrackets";
export type IncomeKind = "w2_only" | "w2_plus_business" | "business_only";
export type DeductionStrategy = "standard" | "itemized";

export interface QuickEstimateInput {
  incomeKind: IncomeKind;
  filingStatus: FilingStatus;
  state: string;            // 2-letter; "" = unknown
  w2Income: number;
  businessIncome: number;   // 1099/K-1
  investmentIncome: number;
  deductionStrategy: DeductionStrategy;
  itemizedAmount: number;
  retirement401k: number;
  hsa: number;
  otherPretax: number;
  /** Tax year to estimate. Omitted = legacy default year. */
  taxYear?: number;
}

export interface QuickEstimateResult {
  grossIncome: number;
  pretaxDeductions: number;
  taxableBase: number;          // after std/itemized + pretax
  federalTax: number;
  seTax: number;
  stateTax: number;
  stateTaxNote?: string;
  totalTax: number;
  effectiveRate: number;        // 0..1
  recommendedSetAside: number;  // dollars to set aside annually for self-employment portion
  quarterlyReserve: number;     // recommended set-aside / 4
}

// Brackets / std deduction / SS wage base come from the centralized
// year-keyed config in taxBrackets.ts (active tax year).
import { calcSETax, getTaxYearConfig } from "@/lib/taxBrackets";

// Rough state-level flat-ish estimates. Not precise — preview only.
const STATE_FLAT_RATES: Record<string, number> = {
  AK: 0, FL: 0, NH: 0, NV: 0, SD: 0, TN: 0, TX: 0, WA: 0, WY: 0,
  AL: 0.04, AZ: 0.025, AR: 0.044, CA: 0.08, CO: 0.044, CT: 0.055,
  DE: 0.055, GA: 0.0539, HI: 0.07, ID: 0.058, IL: 0.0495, IN: 0.0315,
  IA: 0.044, KS: 0.057, KY: 0.045, LA: 0.0425, ME: 0.0575, MD: 0.0475,
  MA: 0.05, MI: 0.0425, MN: 0.0685, MS: 0.047, MO: 0.0495, MT: 0.0575,
  NE: 0.0584, NJ: 0.0525, NM: 0.049, NY: 0.0633, NC: 0.045, ND: 0.0195,
  OH: 0.035, OK: 0.0475, OR: 0.0875, PA: 0.0307, RI: 0.0475, SC: 0.064,
  UT: 0.0465, VT: 0.066, VA: 0.0575, WV: 0.0482, WI: 0.0535, DC: 0.0675,
};

// Keep the original preview assumptions for earlier years and unchanged states.
const STATE_PREVIEW_OVERRIDES: Record<number, Record<string, { rate: number; note?: string }>> = {
  2027: {
    IN: { rate: 0.029 },
    NC: { rate: 0.0349 },
    NE: {
      rate: 0.0399,
      note: "Nebraska uses graduated rates. This estimate applies the 3.99% maximum rate to the entire estimated taxable amount and may overstate your tax.",
    },
  },
};

function applyBrackets(taxable: number, brackets: Array<[number, number]>) {
  if (taxable <= 0) return 0;
  let tax = 0;
  let prev = 0;
  for (const [cap, rate] of brackets) {
    const slice = Math.max(0, Math.min(taxable, cap) - prev);
    tax += slice * rate;
    if (taxable <= cap) break;
    prev = cap;
  }
  return tax;
}

export function computeQuickEstimate(input: QuickEstimateInput): QuickEstimateResult {
  const grossIncome = Math.max(0, input.w2Income) + Math.max(0, input.businessIncome) + Math.max(0, input.investmentIncome);
  const pretaxDeductions = Math.max(0, input.retirement401k) + Math.max(0, input.hsa) + Math.max(0, input.otherPretax);

  // SE tax uses the SAME canonical helper as the main tax engine. W-2 wages
  // consume the Social Security wage base first, so business income above the
  // base adds Medicare only.
  const yearConfig = getTaxYearConfig(input.taxYear);
  const se = calcSETax(Math.max(0, input.businessIncome), Math.max(0, input.w2Income), yearConfig.year);
  const seTax = se.total;
  const seDeduction = se.deductibleHalf;

  const stdOrItemized = input.deductionStrategy === "itemized"
    ? Math.max(0, input.itemizedAmount)
    : yearConfig.standardDeduction[input.filingStatus];

  const taxableBase = Math.max(0, grossIncome - pretaxDeductions - seDeduction - stdOrItemized);

  const brackets: Array<[number, number]> = (yearConfig.ordinaryBrackets[input.filingStatus] ?? yearConfig.ordinaryBrackets.single).map((b) => [b.max, b.rate]);
  const federalTax = applyBrackets(taxableBase, brackets);

  const state = input.state?.toUpperCase();
  const preview = STATE_PREVIEW_OVERRIDES[yearConfig.year]?.[state];
  const stateRate = preview?.rate ?? STATE_FLAT_RATES[state] ?? 0.05;
  const stateTax = Math.max(0, grossIncome - pretaxDeductions - stdOrItemized) * stateRate;

  const totalTax = federalTax + seTax + stateTax;
  const effectiveRate = grossIncome > 0 ? totalTax / grossIncome : 0;

  // Recommended set-aside: the portion of tax NOT covered by W-2 withholding.
  // We approximate W-2's share of total tax as (w2Income / grossIncome) of the federal+state piece,
  // and add full SE tax (always owed by the earner).
  const w2Share = grossIncome > 0 ? Math.max(0, input.w2Income) / grossIncome : 0;
  const nonWithheld = (federalTax + stateTax) * (1 - w2Share) + seTax;
  const recommendedSetAside = Math.max(0, nonWithheld);
  const quarterlyReserve = recommendedSetAside / 4;

  return {
    grossIncome, pretaxDeductions, taxableBase,
    federalTax, seTax, stateTax, stateTaxNote: preview?.note, totalTax, effectiveRate,
    recommendedSetAside, quarterlyReserve,
  };
}

export const US_STATES: Array<[string, string]> = [
  ["AL","Alabama"],["AK","Alaska"],["AZ","Arizona"],["AR","Arkansas"],["CA","California"],
  ["CO","Colorado"],["CT","Connecticut"],["DE","Delaware"],["DC","District of Columbia"],
  ["FL","Florida"],["GA","Georgia"],["HI","Hawaii"],["ID","Idaho"],["IL","Illinois"],
  ["IN","Indiana"],["IA","Iowa"],["KS","Kansas"],["KY","Kentucky"],["LA","Louisiana"],
  ["ME","Maine"],["MD","Maryland"],["MA","Massachusetts"],["MI","Michigan"],["MN","Minnesota"],
  ["MS","Mississippi"],["MO","Missouri"],["MT","Montana"],["NE","Nebraska"],["NV","Nevada"],
  ["NH","New Hampshire"],["NJ","New Jersey"],["NM","New Mexico"],["NY","New York"],
  ["NC","North Carolina"],["ND","North Dakota"],["OH","Ohio"],["OK","Oklahoma"],["OR","Oregon"],
  ["PA","Pennsylvania"],["RI","Rhode Island"],["SC","South Carolina"],["SD","South Dakota"],
  ["TN","Tennessee"],["TX","Texas"],["UT","Utah"],["VT","Vermont"],["VA","Virginia"],
  ["WA","Washington"],["WV","West Virginia"],["WI","Wisconsin"],["WY","Wyoming"],
];

export const ESTIMATE_STORAGE_KEY = "paycheckmd-estimate-draft";
