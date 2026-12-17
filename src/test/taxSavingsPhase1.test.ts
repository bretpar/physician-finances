/**
 * Tax Savings Phase 1: ordinary-income marginal rate, retirement deduction
 * reconciled with the tax estimate, income scope, and the audited 2026 SALT
 * benchmarks.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { computeUnifiedTaxEstimate, type UnifiedTaxInput } from "@/lib/taxCalculationService";
import { getMarginalRate } from "@/lib/taxEngine";
import { getTaxYearConfig } from "@/lib/taxBrackets";
import { computeItemizedDeductions } from "@/lib/saltDeduction";
import { engineRetirementDeduction, taxSavingsScopeLabel } from "@/lib/taxSavingsDeductions";
import { splitEmployeeDeferral, readPayrollDetail } from "@/lib/payrollDetail";

function baseInput(overrides: Partial<UnifiedTaxInput> = {}): UnifiedTaxInput {
  return {
    businessIncome: 0, seEligibleBusinessIncome: 0, businessW2: 0, businessFederalWithheld: 0,
    businessStateWithheld: 0, businessPreTax: 0, businessRetirement: 0, ownerHealthcare: 0,
    businessStateEligibleGross: 0, businessStateEligibleExpenses: 0, businessStateEligibleMileage: 0,
    businessStateEligibleOwnerAdjustments: 0, personalIncome: 0, personalW2: 0, personalNonW2Income: 0,
    personalFederalWithheld: 0, personalStateWithheld: 0, personalPreTax: 0, personalRetirement: 0,
    netStockGain: 0, businessExpenses: 0, mileageDeduction: 0, annualizedRetirement: 0,
    txActualWithholding: 0, actualEstimatedPaymentsMade: 0, taxSavingsSetAside: 0, remainingPayPeriods: 12,
    projectedW2Income: 0, projectedSEIncome: 0, projectedOtherIncome: 0, projectedFederalWithheld: 0,
    projectedStateWithheld: 0, projectedPreTax: 0, projectedRetirement: 0,
    projectedHealthInsuranceDeduction: 0, filingStatus: "married_filing_jointly", lastYearTax: 0,
    ssWageCap: 184_500, includeProjectedIncome: false, businessNonW2HsaAboveLine: 0,
    personalNonW2HsaAboveLine: 0, taxYear: 2026,
    ...overrides,
  } as UnifiedTaxInput;
}
const mfj2026 = getTaxYearConfig(2026).ordinaryBrackets.married_filing_jointly;

describe("ordinary-income marginal rate", () => {
  it("ignores preferential long-term gains stacked on top of ordinary income", () => {
    const { estimate } = computeUnifiedTaxEstimate(baseInput({ personalIncome: 400_000, personalW2: 400_000, longTermCapitalGains: 100_000 }));
    const ordinary = estimate.taxableIncome - (estimate.preferentialTaxableIncome ?? 0);
    expect(estimate.preferentialTaxableIncome).toBe(100_000);
    // The former basis (all taxable income) reported the wrong bracket.
    expect(getMarginalRate(estimate.taxableIncome, mfj2026)).toBe(32);
    expect(getMarginalRate(ordinary, mfj2026)).toBe(24);
    expect(estimate.marginalRate).toBe(24);
  });

  it("matches the wages-only rate and leaves the tax itself unchanged", () => {
    const mixed = computeUnifiedTaxEstimate(baseInput({ personalIncome: 400_000, personalW2: 400_000, longTermCapitalGains: 100_000 })).estimate;
    const wagesOnly = computeUnifiedTaxEstimate(baseInput({ personalIncome: 400_000, personalW2: 400_000 })).estimate;
    expect(wagesOnly.marginalRate).toBe(24);
    expect(mixed.ordinaryFederalTaxBeforeCredits).toBeCloseTo(wagesOnly.ordinaryFederalTaxBeforeCredits!, 2);
    expect(mixed.federalTaxBeforeCredits).toBeCloseTo(mixed.ordinaryFederalTaxBeforeCredits! + mixed.preferentialFederalTaxBeforeCredits!, 2);
    expect(mixed.preferentialFederalTaxBeforeCredits).toBeGreaterThan(0);
  });

  it("still reports the higher bracket when the same total is all ordinary income", () => {
    const { estimate } = computeUnifiedTaxEstimate(baseInput({ personalIncome: 500_000, personalW2: 500_000 }));
    expect(estimate.marginalRate).toBe(32);
  });

  it("is a reported figure only: nothing in the engine prices tax from it", () => {
    const src = readFileSync("src/lib/taxEngine.ts", "utf8");
    expect(src).toContain("const marginalRate = getMarginalRate(ordinaryTaxable, brackets);");
    const uses = src.split("\n").filter((l) => /\bmarginalRate\b/.test(l) && !l.trim().startsWith("*") && !l.trim().startsWith("/"));
    // declaration in the type, the calculation, and the returned field
    expect(uses.length).toBe(3);
  });
});

describe("retirement deduction reconciled with the tax estimate", () => {
  const inputs = baseInput({
    personalIncome: 400_000, personalW2: 400_000,
    businessIncome: 120_000, seEligibleBusinessIncome: 120_000,
    personalRetirement: 14_000,     // traditional employee deferrals
    annualizedRetirement: 1_871.22, // deductible standalone contributions
    businessRetirement: 8_000,      // self-employed employer contributions
    projectedW2Income: 40_000, projectedRetirement: 1_449.72,
  });
  const actual = computeUnifiedTaxEstimate({ ...inputs, includeProjectedIncome: false });
  const planned = computeUnifiedTaxEstimate({ ...inputs, includeProjectedIncome: true });

  it("shows exactly what the estimate deducts in each income scope", () => {
    expect(engineRetirementDeduction(actual.debug)).toBeCloseTo(23_871.22, 2);
    expect(engineRetirementDeduction(planned.debug)).toBeCloseTo(25_320.94, 2);
    expect(engineRetirementDeduction(actual.debug)).toBe(actual.estimate.retirement401k);
    expect(engineRetirementDeduction(planned.debug)).toBe(planned.estimate.retirement401k);
  });

  it("each deducted dollar lowers adjusted gross income once", () => {
    const none = computeUnifiedTaxEstimate({ ...inputs, includeProjectedIncome: false, personalRetirement: 0, annualizedRetirement: 0, businessRetirement: 0 });
    expect(none.estimate.agi - actual.estimate.agi).toBeCloseTo(23_871.22, 2);
    expect(engineRetirementDeduction(none.debug)).toBe(0);
  });

  it("has no value until an estimate exists", () => {
    expect(engineRetirementDeduction(null)).toBeNull();
    expect(engineRetirementDeduction(undefined)).toBeNull();
  });

  it("Roth deferrals are classified apart from the deductible traditional amount", () => {
    const notes = '[paycheckmd-detail:{"ret":{"401k":300,"roth_401k":100}}]';
    const split = splitEmployeeDeferral(400, readPayrollDetail(notes));
    expect(split.sharedTraditional).toBe(300);
    expect(split.sharedRoth).toBe(100);
  });

  it("the estimate deducts only traditional paycheck deferrals, and never a W-2 employer match", () => {
    const src = readFileSync("src/hooks/useTaxEstimate.ts", "utf8");
    expect(src).toContain("return s + split.sharedTraditional + split.gov457Traditional;");
    expect(src).toMatch(/const employerRetirement = isW2Entry\s*\?\s*0/);
  });

  it("the Tax Savings page reads the deduction from the estimate for the active scope", () => {
    const src = readFileSync("src/pages/Mileage.tsx", "utf8");
    expect(src).toContain('engineRetirementDeduction(taxMode === "forecast" ? forecastDebug : actualDebug)');
    expect(src).toContain("const retirementPersonalDeduction = engineRetirement ?? retirementSummary.personalDeduction;");
  });
});

describe("2026 SALT phase-down benchmarks (married filing jointly)", () => {
  const salt = (magi: number) => computeItemizedDeductions({
    propertyTax: 45_000, stateIncomeTaxMode: "manual", stateIncomeTaxEstimate: 0, stateIncomeTaxManual: 0,
    salesTaxBase: 0, salesTaxLargePurchases: 0, personalPropertyTax: 0, forceSalesTaxElection: false,
    otherItemizedDeductions: 0, mortgageInterest: 8_259.49, mortgageBalance: null,
    filingStatus: "married_filing_jointly", magi, taxYear: 2026,
  } as any);

  it("Actual Only: MAGI $500,046.75", () => {
    const r = salt(500_046.75);
    expect(r.saltDeduction).toBeCloseTo(40_400, 2);
    expect(r.mortgageInterestDeductible).toBeCloseTo(8_259.49, 2);
    expect(r.totalItemized).toBeCloseTo(48_659.49, 2);
  });

  it("Planned Income: MAGI $526,723.64", () => {
    const r = salt(526_723.64);
    expect(r.saltDeduction).toBeCloseTo(33_882.91, 2);
    expect(r.mortgageInterestDeductible).toBeCloseTo(8_259.49, 2);
    expect(r.totalItemized).toBeCloseTo(42_142.40, 2);
  });

  it("boundaries: full cap at the threshold, reduced just above, floored at $10,000", () => {
    expect(salt(505_000).saltDeduction).toBeCloseTo(40_400, 2);
    expect(salt(505_100).saltDeduction).toBeCloseTo(40_370, 2);
    expect(salt(606_333.33).saltDeduction).toBeCloseTo(10_000, 1);
    expect(salt(606_334).saltDeduction).toBe(10_000);
    expect(salt(2_000_000).saltDeduction).toBe(10_000);
  });
});

describe("income scope", () => {
  it("names the scope a figure is based on", () => {
    expect(taxSavingsScopeLabel("actual")).toBe("Actual Only");
    expect(taxSavingsScopeLabel("forecast")).toBe("Planned Income");
    expect(taxSavingsScopeLabel("forecast", "past")).toBe("Recorded actuals");
    expect(taxSavingsScopeLabel("actual", "future")).toBe("Full-year projection");
  });

  it("Actual Only never includes planned income or planned retirement", () => {
    const inputs = baseInput({ personalIncome: 300_000, personalW2: 300_000, personalRetirement: 10_000, projectedW2Income: 60_000, projectedRetirement: 2_000 });
    const actual = computeUnifiedTaxEstimate({ ...inputs, includeProjectedIncome: false });
    const planned = computeUnifiedTaxEstimate({ ...inputs, includeProjectedIncome: true });
    expect(actual.estimate.agi).toBeCloseTo(290_000, 2);
    expect(planned.estimate.agi).toBeCloseTo(348_000, 2);
    expect(engineRetirementDeduction(actual.debug)).toBe(10_000);
    expect(engineRetirementDeduction(planned.debug)).toBe(12_000);
    expect(actual.estimate.marginalRate).toBe(24);
    expect(planned.estimate.marginalRate).toBe(24);
  });

  it("the page and the SALT card show the scope and the MAGI used", () => {
    expect(readFileSync("src/pages/Mileage.tsx", "utf8")).toContain("Income scope: {incomeScopeLabel}");
    expect(readFileSync("src/components/tax-savings/ItemizedDeductionsCard.tsx", "utf8")).toContain("Income used for the SALT limit (MAGI)");
  });
});
