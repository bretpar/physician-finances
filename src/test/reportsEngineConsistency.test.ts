/**
 * Reports tax summary (page, CSV and PDF share this one object) presents the
 * canonical engine's outputs and calculates no tax of its own.
 */
import { describe, it, expect } from "vitest";
import { calculateFullEstimate } from "@/lib/taxEngine";
import { buildReportsTaxSummary } from "@/lib/reportsDataset";

const estimate = (over: Partial<Parameters<typeof calculateFullEstimate>[0]> = {}) => calculateFullEstimate({
  totalIncome: 300_000, w2Income: 200_000, seIncome: 100_000, preTaxDeductions: 0, retirement401k: 0,
  businessDeductions: 0, mileageDeduction: 0, taxesWithheld: 0, filingStatus: "single", lastYearTax: 0, taxYear: 2026,
  ...over,
});

describe("excess personal state withholding with business state liability", () => {
  // Personal state tax $4,000 with $6,000 withheld; business state tax 1.5% × $100,000 = $1,500, nothing withheld.
  const est = estimate({
    taxesWithheld: 40_000,
    stateTaxInputs: {
      stateIncomeTaxEnabled: true, personalStateTaxMode: "annual_estimate", personalStateTaxAnnualEstimate: 4_000, personalStateWithheld: 6_000,
      businessStateTaxEnabled: true, businessStateTaxRate: 1.5, businessStateTaxBase: "gross", eligibleBusinessGross: 100_000, businessStateWithheld: 0,
    },
  });
  const t = buildReportsTaxSummary({ estimate: est, paymentsMade: 0, reserveSaved: 0 });

  it("the $2,000 of excess personal withholding does not pay the $1,500 business state tax", () => {
    expect(est.businessStateTax).toBe(1_500);
    expect(t.state).toBe(5_500);
    expect(t.stateWithheld).toBe(6_000);
    expect(t.stateWithholdingNotCredited).toBe(2_000);
    expect(t.withheld).toBeCloseTo(40_000 + 4_000, 2);
  });

  it("gross liability, credits and remaining balance are the engine's", () => {
    expect(t.totalLiability).toBeCloseTo(est.totalTaxLiability + 4_000, 2);
    expect(t.totalLiability).toBeCloseTo(t.federal! + t.selfEmployment! + t.niit! + t.state!, 2);
    expect(t.remaining).toBeCloseTo(est.remainingLiability, 2);
    // The displayed rows reconcile: gross − withholding credited = remaining.
    expect(t.remaining).toBeCloseTo(t.totalLiability! - t.withheld!, 2);
  });
});

describe("federal withholding and credits with estimated payments", () => {
  // High wages: Additional Medicare Tax and its withholding, plus an excess Social Security credit.
  const est = estimate({
    totalIncome: 400_000, w2Income: 400_000, seIncome: 0, taxesWithheld: 60_000,
    actualW2FicaWages: 400_000, additionalMedicareWithheld: 1_800, excessSocialSecurityCredit: 361.94,
    additionalTaxPaid: 6_500,
  });
  const payments = { federal: 5_000, state: 500, unknown: 1_000 };
  const t = buildReportsTaxSummary({ estimate: est, paymentsMade: 6_500, paymentsByJurisdiction: payments, reserveSaved: 2_000 });

  it("each federal credit is counted once and the gross liability is unchanged by them", () => {
    expect(t.federalWithheld).toBe(61_800);
    expect(t.excessSocialSecurityCredit).toBe(361.94);
    expect(t.totalLiability).toBeCloseTo(est.totalTaxLiability, 2);
    expect(t.federal).toBeCloseTo(est.federalTax + (est.additionalMedicareWageTax || 0), 2);
  });

  it("uses engine remaining liability with payments already credited, then available reserves", () => {
    expect(est.remainingLiability).toBeGreaterThan(6_500);
    expect(t.remaining).toBeCloseTo(est.remainingLiability, 2);
    expect(t.remaining).toBeCloseTo(t.totalLiability! - t.federalWithheld! - 361.94 - 6_500, 2);
    expect([t.paymentsFederal, t.paymentsState, t.paymentsUnclassified]).toEqual([5_000, 500, 1_000]);
    expect(t.fundingGap).toBeCloseTo(t.remaining! - 2_000, 2);
  });

  it("payments larger than the engine's remaining liability leave $0, never a negative balance", () => {
    const paidOff = estimate({ additionalTaxPaid: 999_999 });
    expect(buildReportsTaxSummary({ estimate: paidOff, paymentsMade: 999_999, reserveSaved: 0 }).remaining).toBe(0);
  });

  it("$10,000 in estimated payments reduces remaining balance and funding need exactly once", () => {
    const unpaid = estimate({ taxesWithheld: 20_000, excessSocialSecurityCredit: 500 });
    const paid = estimate({ taxesWithheld: 20_000, excessSocialSecurityCredit: 500, additionalTaxPaid: 10_000 });
    const before = buildReportsTaxSummary({ estimate: unpaid, paymentsMade: 0, reserveSaved: 2_000 });
    const after = buildReportsTaxSummary({ estimate: paid, paymentsMade: 10_000, reserveSaved: 2_000 });
    expect(before.remaining! - after.remaining!).toBeCloseTo(10_000, 2);
    expect(before.fundingGap! - after.fundingGap!).toBeCloseTo(10_000, 2);
    expect(after.totalLiability).toBe(before.totalLiability);
    expect(after.paymentsMade).toBe(10_000);
  });
});
