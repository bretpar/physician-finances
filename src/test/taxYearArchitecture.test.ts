/**
 * Phase 1 tax-year architecture: 2026 and 2027 calculate independently from
 * their own published rules, unpublished years are flagged rather than
 * silently substituted, and the tax year follows the LOCAL calendar date.
 *
 * 2027 sources: IRS Rev. Proc. 2026-35, Notice 2026-66, Rev. Proc. 2026-24,
 * SSA 2027 contribution and benefit base, IRC §164(b)(7).
 */
import { describe, it, expect } from "vitest";
import { getTaxYearConfig, resolveTaxYearRules, isTaxYearSupported, calcBracketTax, calcSETax, ACTIVE_TAX_YEAR } from "@/lib/taxBrackets";
import { calculateFullEstimate } from "@/lib/taxEngine";
import { buildTaxYearContext, currentTaxYear, taxYearOfDate } from "@/lib/taxYearContext";
import { getRetirementRules, isRetirementYearSupported, getDeferralCatchUp } from "@/lib/retirementOpportunityEngine";
import { getHsaLimits, isHsaYearSupported } from "@/lib/hsaLimits";
import { getFsaLimits } from "@/lib/fsaDeductions";
import { getSaltRules } from "@/lib/saltDeduction";
import { computeStudentLoanInterestDeduction } from "@/lib/studentLoanInterestDeduction";
import { getIrsMileageRate, getMileageEntryDeduction, isMileageRateAvailable, LATEST_PUBLISHED_MILEAGE_RATE_YEAR } from "@/hooks/useMileage";
import { resolveEffectiveSsWageCap } from "@/hooks/useTaxSettings";
import { computeQuickEstimate } from "@/lib/quickEstimate";
import { calcW2PayrollTax } from "@/lib/w2PayrollTax";

const w2Only = (taxYear: number | undefined, income: number, filingStatus: any = "single", extra: Record<string, unknown> = {}) =>
  calculateFullEstimate({
    totalIncome: income, w2Income: income, seIncome: 0, preTaxDeductions: 0, retirement401k: 0,
    businessDeductions: 0, mileageDeduction: 0, taxesWithheld: 0, filingStatus, lastYearTax: 0, taxYear, ...extra,
  });

describe("official 2027 federal parameters", () => {
  const c = getTaxYearConfig(2027);
  it("ordinary brackets reproduce the Rev. Proc. 2026-35 cumulative table amounts", () => {
    // "Over $793,650: $213,290.50 plus 37%" (MFJ); "$199,237.75" (single);
    // "$197,360.00" (HOH); "$106,645.25" (MFS).
    expect(calcBracketTax(793_650, c.ordinaryBrackets.married_filing_jointly).total).toBeCloseTo(213_290.5, 2);
    expect(calcBracketTax(661_375, c.ordinaryBrackets.single).total).toBeCloseTo(199_237.75, 2);
    expect(calcBracketTax(661_350, c.ordinaryBrackets.head_of_household).total).toBeCloseTo(197_360, 2);
    expect(calcBracketTax(396_825, c.ordinaryBrackets.married_filing_separately).total).toBeCloseTo(106_645.25, 2);
  });
  it("standard deduction, capital-gain thresholds, wage base, credits and QBI", () => {
    expect(c.standardDeduction).toEqual({ single: 16_600, married_filing_jointly: 33_200, married_filing_separately: 16_600, head_of_household: 24_925 });
    expect(c.ltcgBrackets.married_filing_jointly.map((b) => b.max)).toEqual([102_100, 633_600, Infinity]);
    expect(c.ltcgBrackets.single.map((b) => b.max)).toEqual([51_050, 563_200, Infinity]);
    expect(c.ltcgBrackets.head_of_household.map((b) => b.max)).toEqual([68_350, 598_400, Infinity]);
    expect(c.ltcgBrackets.married_filing_separately.map((b) => b.max)).toEqual([51_050, 316_800, Infinity]);
    expect(c.ssWageBase).toBe(192_300);
    expect(c.childTaxCreditPerChild).toBe(2_300);
    expect(c.qbiThresholds.married_filing_jointly).toEqual({ threshold: 416_600, phaseIn: 150_000 });
    expect(c.qbiThresholds.single).toEqual({ threshold: 208_300, phaseIn: 75_000 });
    expect(c.qbiThresholds.married_filing_separately.threshold).toBe(208_325);
  });
  it("retirement limits (Notice 2026-66)", () => {
    const r = getRetirementRules(2027);
    expect([r.employeeDeferral, r.annualAdditions, r.compensationCap, r.catchUp50, r.catchUp60to63]).toEqual([25_500, 75_000, 375_000, 8_500, 11_750]);
    expect(r.simple).toEqual({ limit: 17_500, catchUp50: 4_000, catchUp60to63: 5_250 });
    expect(r.ira).toEqual({ limit: 7_500, catchUp50: 1_100 });
    expect(r.traditionalIraPhaseouts.coveredMarriedJoint).toEqual({ start: 133_000, end: 153_000 });
    expect(r.rothIraPhaseouts.single).toEqual({ start: 158_000, end: 173_000 });
    expect(r.rothIraPhaseouts.marriedJoint).toEqual({ start: 250_000, end: 260_000 });
    // Age-specific catch-up differs by year.
    expect([getDeferralCatchUp(2026, 55), getDeferralCatchUp(2027, 55)]).toEqual([8_000, 8_500]);
    expect([getDeferralCatchUp(2026, 61), getDeferralCatchUp(2027, 61)]).toEqual([11_250, 11_750]);
    expect(getDeferralCatchUp(2027, 64)).toBe(8_500);
  });
  it("HSA, FSA and SALT limits", () => {
    expect(getHsaLimits(2027)).toMatchObject({ individual: 4_500, family: 9_000, catchUp: 1_000 });
    expect(getFsaLimits(2027)).toMatchObject({ health: 3_500, dependentCare: 7_500, inferred: false });
    expect(getSaltRules(2027)).toMatchObject({ cap: 40_804, capMfs: 20_402, threshold: 510_050, thresholdMfs: 255_025, floor: 10_000 });
    expect(getSaltRules(2026)).toMatchObject({ cap: 40_400, threshold: 505_000 });
  });
});

describe("2026 and 2027 calculate independently", () => {
  it("the same income is taxed under each year's own brackets and standard deduction", () => {
    const y26 = w2Only(2026, 300_000);
    const y27 = w2Only(2027, 300_000);
    expect(y26.taxYear).toBe(2026);
    expect(y27.taxYear).toBe(2027);
    expect(y26.standardDeduction).toBe(16_100);
    expect(y27.standardDeduction).toBe(16_600);
    expect(y26.federalTax).toBeCloseTo(calcBracketTax(300_000 - 16_100, getTaxYearConfig(2026).ordinaryBrackets.single).total, 2);
    expect(y27.federalTax).toBeCloseTo(calcBracketTax(300_000 - 16_600, getTaxYearConfig(2027).ordinaryBrackets.single).total, 2);
    expect(y27.federalTax).toBeLessThan(y26.federalTax);
  });
  it("a caller that passes no year keeps the legacy 2026 result exactly", () => {
    expect(ACTIVE_TAX_YEAR).toBe(2026);
    expect(w2Only(undefined, 300_000).federalTax).toBe(w2Only(2026, 300_000).federalTax);
  });
  it("Social Security wage base follows the year for self-employment and payroll tax", () => {
    const se = (taxYear: number) => calculateFullEstimate({
      totalIncome: 400_000, w2Income: 0, seIncome: 400_000, preTaxDeductions: 0, retirement401k: 0,
      businessDeductions: 0, mileageDeduction: 0, taxesWithheld: 0, filingStatus: "single", lastYearTax: 0, taxYear,
    }).seTax;
    expect(se(2026).ssTax).toBeCloseTo(184_500 * 0.124, 2);
    expect(se(2027).ssTax).toBeCloseTo(192_300 * 0.124, 2);
    // Medicare has no wage base and is identical across years.
    expect(se(2027).medicareTax).toBe(se(2026).medicareTax);
    expect(calcSETax(400_000, 0, 2027).ssTaxable).toBe(192_300);
    expect(calcW2PayrollTax({ grossW2Wages: 250_000, filingStatus: "single", taxYear: 2027 }).ssTaxableWages).toBe(192_300);
    expect(calcW2PayrollTax({ grossW2Wages: 250_000, filingStatus: "single", taxYear: 2026 }).ssTaxableWages).toBe(184_500);
    // Statutory default by year; a stale saved default never overrides it.
    expect(resolveEffectiveSsWageCap(184_500, false, 2027)).toBe(192_300);
    expect(resolveEffectiveSsWageCap(184_500, true, 2027)).toBe(192_300);
    expect(resolveEffectiveSsWageCap(150_000, true, 2027)).toBe(150_000);
    expect(resolveEffectiveSsWageCap(undefined, undefined, 2026)).toBe(184_500);
  });
  it("child tax credit, student-loan phase-out and SALT use the year's amounts", () => {
    expect(w2Only(2026, 150_000, "married_filing_jointly", { qualifyingChildrenCount: 2 }).taxCredits).toBe(4_400);
    expect(w2Only(2027, 150_000, "married_filing_jointly", { qualifyingChildrenCount: 2 }).taxCredits).toBe(4_600);
    const sl = (taxYear: number, magi: number, filingStatus = "single") =>
      computeStudentLoanInterestDeduction({ interestPaid: 2_500, magi, filingStatus, taxYear }).deduction;
    expect(sl(2026, 92_500)).toBe(1_250);   // $85k–$100k
    expect(sl(2027, 92_500)).toBeCloseTo(2_500 * (1 - 2_500 / 15_000), 2); // $90k–$105k
    expect(sl(2027, 105_000)).toBe(0);
    expect(sl(2026, 190_000, "married_filing_jointly")).toBe(1_250); // $175k–$205k
    expect(sl(2027, 195_000, "married_filing_jointly")).toBe(1_250); // $180k–$210k
  });
  it.each([
    ["IN", 3150, 2900],
    ["NC", 4500, 3490],
    ["NE", 5840, 3990],
    ["WA", 0, 0],
  ] as const)("Quick Tax Estimate state preview for %s follows the tax year", (state, previous, current) => {
    const estimate = (taxYear?: number) => computeQuickEstimate({
      incomeKind: "w2_only", filingStatus: "single", state, taxYear,
      w2Income: 130_000, businessIncome: 0, investmentIncome: 0,
      deductionStrategy: "itemized", itemizedAmount: 30_000, retirement401k: 0, hsa: 0, otherPretax: 0,
    });
    expect(estimate().stateTax).toBeCloseTo(previous, 2);
    expect(estimate(2026).stateTax).toBeCloseTo(previous, 2);
    expect(estimate(2026).stateTaxNote).toBeUndefined();
    const result = estimate(2027);
    expect(result.stateTax).toBeCloseTo(current, 2);
    if (state === "NE") expect(result.stateTaxNote).toContain("3.99% maximum rate");
    else expect(result.stateTaxNote).toBeUndefined();
  });
  it("Quick Tax Estimate uses the requested year", () => {
    const base = { incomeKind: "w2_only" as const, filingStatus: "single" as const, state: "WA", w2Income: 200_000, businessIncome: 0, investmentIncome: 0, deductionStrategy: "standard" as const, itemizedAmount: 0, retirement401k: 0, hsa: 0, otherPretax: 0 };
    expect(computeQuickEstimate({ ...base, taxYear: 2027 }).federalTax).toBeCloseTo(calcBracketTax(200_000 - 16_600, getTaxYearConfig(2027).ordinaryBrackets.single).total, 2);
    expect(computeQuickEstimate({ ...base, taxYear: 2026 }).federalTax).toBeCloseTo(calcBracketTax(200_000 - 16_100, getTaxYearConfig(2026).ordinaryBrackets.single).total, 2);
  });
});

describe("confirmed 2026 corrections (Rev. Proc. 2025-32)", () => {
  const c = getTaxYearConfig(2026);
  it("head of household 24%/32% boundary is $201,750 and matches the published cumulative tax", () => {
    // Table 2: "Over $201,750 but not over $256,200: $39,207 plus 32%"; "Over $640,600: $191,171".
    expect(calcBracketTax(201_750, c.ordinaryBrackets.head_of_household).total).toBeCloseTo(39_207, 2);
    expect(calcBracketTax(640_600, c.ordinaryBrackets.head_of_household).total).toBeCloseTo(191_171, 2);
  });
  it("head of household maximum 15% capital-gain amount is $579,600", () => {
    expect(c.ltcgBrackets.head_of_household.map((b) => b.max)).toEqual([66_200, 579_600, Infinity]);
  });
});

describe("unsupported or unavailable parameters are flagged, never silently substituted", () => {
  it("a year with no published rules reports the stand-in year", () => {
    expect(isTaxYearSupported(2027)).toBe(true);
    expect(isTaxYearSupported(2028)).toBe(false);
    expect(resolveTaxYearRules(2028)).toMatchObject({ requestedYear: 2028, rulesYear: 2027, supported: false });
    expect(resolveTaxYearRules(2026)).toMatchObject({ rulesYear: 2026, supported: true });
    expect(isRetirementYearSupported(2028)).toBe(false);
    expect(isHsaYearSupported(2028)).toBe(false);
    expect(getFsaLimits(2028).inferred).toBe(true);
    expect(buildTaxYearContext({ taxYear: 2028, today: "2026-12-11" })).toMatchObject({ rulesSupported: false, rulesYear: 2027 });
  });
  it("uses the published 2027 mileage rate and leaves unpublished years unavailable", () => {
    expect(LATEST_PUBLISHED_MILEAGE_RATE_YEAR).toBe(2027);
    expect(isMileageRateAvailable(2027)).toBe(true);
    expect(getIrsMileageRate(2027, 1)).toBe(0.765);
    expect(getMileageEntryDeduction({ year: 2027, month: 12, miles: 10000 })).toBe(7650);
    expect(isMileageRateAvailable(2028)).toBe(false);
    expect(getIrsMileageRate(2028, 1)).toBe(0);
    // 2026 is unchanged, including the mid-year change.
    expect(isMileageRateAvailable(2026)).toBe(true);
    expect(getIrsMileageRate(2026, 6)).toBe(0.725);
    expect(getIrsMileageRate(2026, 7)).toBe(0.76);
  });
});

describe("local year boundaries", () => {
  // 2027-01-01T03:00Z is still Dec 31, 2026 in Los Angeles.
  const newYearsEvePacific = new Date("2027-01-01T03:00:00Z");
  it("the tax year follows the local calendar date, not UTC", () => {
    expect(currentTaxYear(newYearsEvePacific, "America/Los_Angeles")).toBe(2026);
    expect(currentTaxYear(newYearsEvePacific, "UTC")).toBe(2027);
    expect(currentTaxYear(new Date("2027-01-01T08:00:00Z"), "America/Los_Angeles")).toBe(2027);
    const ctx = buildTaxYearContext({ now: newYearsEvePacific, timezone: "America/Los_Angeles" });
    expect(ctx).toMatchObject({ taxYear: 2026, today: "2026-12-31", asOf: "2026-12-31", position: "current" });
  });
  it("past, current and future years get the right as-of date", () => {
    expect(buildTaxYearContext({ taxYear: 2026, today: "2027-01-15" })).toMatchObject({ position: "past", asOf: "2026-12-31" });
    expect(buildTaxYearContext({ today: "2027-01-15" })).toMatchObject({ taxYear: 2027, position: "current", asOf: "2027-01-15" });
    // December 2026 projecting 2027: nothing in 2027 is actual yet.
    expect(buildTaxYearContext({ taxYear: 2027, today: "2026-12-11" })).toMatchObject({ position: "future", asOf: "2026-12-31", rulesYear: 2027, rulesSupported: true });
    expect(taxYearOfDate("2027-01-01")).toBe(2027);
    expect(taxYearOfDate("2026-12-31")).toBe(2026);
    expect(taxYearOfDate(null)).toBeNull();
  });
});
