/**
 * Anticipated investment and other hypothetical income entered in Annual
 * Setup counts in the setup's own projections only. Operational estimates
 * (Dashboard, Tax Overview, Tax Breakdown, Taxes W-4) count it only once it
 * is recorded or scheduled.
 */
import { describe, it, expect } from "vitest";
import { computeUnifiedTaxEstimate, type UnifiedTaxInput } from "@/lib/taxCalculationService";
import { forecastIncomeForEstimate, remainingForecastIncome, type AnnualSetupAssumptions } from "@/lib/annualSetup";
import { approvedAssumptionsForYear } from "@/lib/annualSetupApproval";

const forecastIncome = { interest: 0, ordinaryDividends: 500, qualifiedDividends: 0, shortTermGains: 0, longTermGains: 50_000, otherIncome: 0, oneTimeEvents: [] };
const taxProfile = { filingStatus: "single", qualifyingChildrenCount: 0, otherDependentsCount: 0, deductionType: "standard", itemizedDeductionAmount: 0, stateOfResidence: "WA" };
const approved = approvedAssumptionsForYear({ target_year: 2027, status: "active", active_inputs: { taxProfile, forecastIncome } }, 2027) as AnnualSetupAssumptions;

const base: UnifiedTaxInput = {
  businessIncome: 0, seEligibleBusinessIncome: 0, businessW2: 0, businessFederalWithheld: 0, businessStateWithheld: 0, businessPreTax: 0,
  businessRetirement: 0, ownerHealthcare: 0, businessStateEligibleGross: 0, businessStateEligibleExpenses: 0, businessStateEligibleMileage: 0,
  businessStateEligibleOwnerAdjustments: 0, personalIncome: 300_000, personalW2: 300_000, personalNonW2Income: 0, personalFederalWithheld: 60_000,
  personalStateWithheld: 0, personalPreTax: 0, personalRetirement: 0, netStockGain: 0, businessExpenses: 0, mileageDeduction: 0,
  annualizedRetirement: 0, txActualWithholding: 0, actualEstimatedPaymentsMade: 0, taxSavingsSetAside: 0, remainingPayPeriods: 0,
  projectedW2Income: 0, projectedSEIncome: 0, projectedOtherIncome: 0, projectedFederalWithheld: 0, projectedStateWithheld: 0, projectedPreTax: 0,
  projectedRetirement: 0, projectedHealthInsuranceDeduction: 0, filingStatus: "single", lastYearTax: 0, ssWageCap: 168_600,
  includeProjectedIncome: true, taxYear: 2027,
} as UnifiedTaxInput;

/** The shared estimate with investment income as useTaxEstimate hands it over: recorded plus the anticipated amount it may count. */
function estimate(scenario: boolean, recorded: { ordinary?: number; longTerm?: number } = {}) {
  const addOn = remainingForecastIncome({
    forecast: forecastIncomeForEstimate(approved, { scenario }), taxYear: 2027, today: "2026-12-21",
    recordedOrdinaryInvestment: recorded.ordinary ?? 0, recordedPreferentialInvestment: recorded.longTerm ?? 0,
  });
  const { estimate: est } = computeUnifiedTaxEstimate({
    ...base,
    netStockGain: (recorded.ordinary ?? 0) + addOn.ordinaryInvestment,
    longTermCapitalGains: (recorded.longTerm ?? 0) + addOn.preferentialInvestment,
  });
  return { addOn, est };
}

describe("$50,000 anticipated capital gains and $500 anticipated dividends", () => {
  const setup = estimate(true);
  const operational = estimate(false);
  const baseline = computeUnifiedTaxEstimate(base).estimate;

  it("the approved plan still carries the anticipated amounts for Annual Setup", () => {
    expect(approved.forecastIncome).toMatchObject({ longTermGains: 50_000, ordinaryDividends: 500 });
  });

  it("Annual Setup projections include them", () => {
    expect(setup.addOn).toMatchObject({ preferentialInvestment: 50_000, ordinaryInvestment: 500 });
    expect(setup.est.totalTaxLiability).toBeGreaterThan(baseline.totalTaxLiability + 5_000);
  });

  it("operational estimates after approval do not", () => {
    expect(operational.addOn).toMatchObject({ preferentialInvestment: 0, ordinaryInvestment: 0, otherIncome: 0 });
    expect(operational.est.totalTaxLiability).toBe(baseline.totalTaxLiability);
    expect(operational.est.remainingLiability).toBe(baseline.remainingLiability);
  });

  it("recorded gains and dividends count operationally, once", () => {
    const recorded = estimate(false, { ordinary: 500, longTerm: 50_000 });
    expect(recorded.addOn).toMatchObject({ preferentialInvestment: 0, ordinaryInvestment: 0 });
    expect(recorded.est.totalTaxLiability).toBe(setup.est.totalTaxLiability);
    // In Annual Setup the recorded amounts replace the forecast rather than adding to it.
    expect(estimate(true, { ordinary: 500, longTerm: 50_000 }).est.totalTaxLiability).toBe(setup.est.totalTaxLiability);
  });
});
