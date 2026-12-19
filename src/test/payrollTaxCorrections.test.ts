/**
 * Payroll tax corrections: the excess Social Security credit as a separate
 * federal payment credit (applied once), year-to-date overlap, saved Planner
 * overrides and separate employer / taxpayer / tax-year accumulators.
 */
import { describe, it, expect } from "vitest";
import {
  reconcileAnnualPayrollTax,
  excessSocialSecurityCredits,
  plannedWithholdingOverrides,
  ytdPayrollResidual,
} from "@/lib/annualPayrollTax";
import { computeAdditionalMedicareWithholding } from "@/lib/additionalMedicare";
import { computeUnifiedTaxEstimate, type UnifiedTaxInput } from "@/lib/taxCalculationService";
import { buildFederalFundingPlan } from "@/lib/sourceFundingPlan";
import { ALLOCATION_BUCKETS } from "@/lib/canonicalEventRecommendation";
import { buildQuarterRecommendation } from "@/lib/quarterRecommendation";
import { buildReportsTaxSummary } from "@/lib/reportsDataset";
import { calculateFullEstimate } from "@/lib/taxEngine";
import { setupTaxFiguresFromEstimate } from "@/lib/annualSetupSummary";

const MAX_2026 = 11439; // 184,500 × 6.2%

function engineInput(overrides: Partial<UnifiedTaxInput> = {}): UnifiedTaxInput {
  return {
    businessIncome: 0, seEligibleBusinessIncome: 0, businessW2: 0,
    businessFederalWithheld: 0, businessStateWithheld: 0, businessPreTax: 0,
    businessRetirement: 0, ownerHealthcare: 0, businessStateEligibleGross: 0,
    businessStateEligibleExpenses: 0, businessStateEligibleMileage: 0,
    businessStateEligibleOwnerAdjustments: 0, personalIncome: 300_000, personalW2: 300_000,
    personalNonW2Income: 0, personalFederalWithheld: 30_000, personalStateWithheld: 0,
    personalPreTax: 0, personalRetirement: 0, netStockGain: 0, businessExpenses: 0,
    mileageDeduction: 0, annualizedRetirement: 0, txActualWithholding: 0,
    actualEstimatedPaymentsMade: 0, taxSavingsSetAside: 0, remainingPayPeriods: 12,
    projectedW2Income: 60_000, projectedSEIncome: 0, projectedOtherIncome: 0,
    projectedFederalWithheld: 6_000, projectedStateWithheld: 0, projectedPreTax: 0,
    projectedRetirement: 0, projectedHealthInsuranceDeduction: 0,
    filingStatus: "single", lastYearTax: 0, ssWageCap: 184_500, taxYear: 2026,
    includeProjectedIncome: false, businessNonW2HsaAboveLine: 0,
    personalNonW2HsaAboveLine: 0, ...overrides,
  };
}

/** Two unrelated employers: $361.94 established by recorded paychecks, $2,107.71 for the full year. */
function benchmark() {
  return reconcileAnnualPayrollTax({
    taxYear: 2026,
    filingStatus: "single",
    employers: [
      { key: "a", name: "Hospital A", taxpayer: "primary", actualWages: 150_000, actualSocialSecurityWithheld: 9_300 },
      { key: "b", name: "Clinic B", taxpayer: "primary", actualWages: 40_337.74, actualSocialSecurityWithheld: 2_500.94 },
    ],
    paychecks: [{ date: "2026-12-18", employerKey: "b", ficaWages: 28_157.58 }],
  });
}

describe("excess Social Security credit — multiple employers", () => {
  it("separates what recorded paychecks establish from what planned paychecks add", () => {
    const r = benchmark();
    const t = r.taxpayers[0];
    expect(t.socialSecurityMaximum).toBe(MAX_2026);
    expect(t.actualSocialSecurityWithheld).toBe(11_800.94);
    expect(t.projectedSocialSecurityWithheld).toBe(1_745.77);
    expect(r.actualExcessSocialSecurityCredit).toBe(361.94);
    expect(r.anticipatedExcessSocialSecurityCredit).toBe(2_107.71);
    expect(excessSocialSecurityCredits(r)).toEqual({ actual: 361.94, projected: 1_745.77 });
  });

  it("Actual Only applies the recorded credit, Full Year adds the projected one, liability unchanged", () => {
    const credits = excessSocialSecurityCredits(benchmark());
    const withCredit = {
      actualExcessSocialSecurityCredit: credits.actual,
      projectedExcessSocialSecurityCredit: credits.projected,
    };
    const actualBefore = computeUnifiedTaxEstimate(engineInput());
    const actualAfter = computeUnifiedTaxEstimate(engineInput(withCredit));
    expect(actualAfter.estimate.totalTaxLiability).toBe(actualBefore.estimate.totalTaxLiability);
    expect(actualAfter.estimate.federalTax).toBe(actualBefore.estimate.federalTax);
    expect(actualAfter.estimate.federalWithheld).toBe(actualBefore.estimate.federalWithheld);
    expect(actualBefore.debug.remainingTaxDue - actualAfter.debug.remainingTaxDue).toBeCloseTo(361.94, 2);
    expect(actualAfter.debug.projectedExcessSocialSecurityCredit).toBe(0);

    const fullBefore = computeUnifiedTaxEstimate(engineInput({ includeProjectedIncome: true }));
    const fullAfter = computeUnifiedTaxEstimate(engineInput({ ...withCredit, includeProjectedIncome: true }));
    expect(fullAfter.estimate.totalTaxLiability).toBe(fullBefore.estimate.totalTaxLiability);
    expect(fullBefore.debug.remainingTaxDue - fullAfter.debug.remainingTaxDue).toBeCloseTo(2_107.71, 2);
    expect(fullAfter.debug.countedCreditsTotal - fullBefore.debug.countedCreditsTotal).toBeCloseTo(2_107.71, 2);
    expect(fullAfter.estimate.excessSocialSecurityCredit).toBeCloseTo(2_107.71, 2);
  });

  it("one employer over the yearly maximum is a payroll error, not a credit", () => {
    const single = reconcileAnnualPayrollTax({
      taxYear: 2026, filingStatus: "single", paychecks: [],
      employers: [{ key: "a", taxpayer: "primary", actualWages: 200_000, actualSocialSecurityWithheld: 12_000 }],
    });
    expect(single.anticipatedExcessSocialSecurityCredit).toBe(0);
    expect(single.employers[0].socialSecurityOverWithheld).toBe(561);
    expect(single.taxpayers[0].singleEmployerOverWithholding).toBe(561);

    // With a second employer the credit is measured from the capped amount only.
    const two = reconcileAnnualPayrollTax({
      taxYear: 2026, filingStatus: "single", paychecks: [],
      employers: [
        { key: "a", taxpayer: "primary", actualWages: 200_000, actualSocialSecurityWithheld: 12_000 },
        { key: "b", taxpayer: "primary", actualWages: 10_000, actualSocialSecurityWithheld: 620 },
      ],
    });
    expect(two.actualExcessSocialSecurityCredit).toBe(620);
    expect(two.taxpayers[0].singleEmployerOverWithholding).toBe(561);
  });
});

describe("married taxpayers keep separate accumulators", () => {
  it("spouses never share a maximum, even at the same employer", () => {
    const r = reconcileAnnualPayrollTax({
      taxYear: 2026, filingStatus: "married_filing_jointly", paychecks: [],
      employers: [
        { key: "a", taxpayer: "primary", actualWages: 150_000, actualSocialSecurityWithheld: 9_300 },
        { key: "a::spouse", taxpayer: "spouse", actualWages: 150_000, actualSocialSecurityWithheld: 9_300 },
      ],
    });
    // 18,600 together, yet nobody is over their own 11,439.
    expect(r.anticipatedExcessSocialSecurityCredit).toBe(0);
    expect(r.taxpayers.map((t) => t.actualSocialSecurityWages)).toEqual([150_000, 150_000]);
  });

  it("each spouse earns only their own credit", () => {
    const r = reconcileAnnualPayrollTax({
      taxYear: 2026, filingStatus: "married_filing_jointly", paychecks: [],
      employers: [
        { key: "a", taxpayer: "primary", actualWages: 150_000, actualSocialSecurityWithheld: 9_300 },
        { key: "b", taxpayer: "primary", actualWages: 50_000, actualSocialSecurityWithheld: 3_100 },
        { key: "c::spouse", taxpayer: "spouse", actualWages: 100_000, actualSocialSecurityWithheld: 6_200 },
      ],
    });
    const you = r.taxpayers.find((t) => t.taxpayer === "primary")!;
    const spouse = r.taxpayers.find((t) => t.taxpayer === "spouse")!;
    expect(you.actualExcessSocialSecurityCredit).toBe(961);
    expect(spouse.actualExcessSocialSecurityCredit).toBe(0);
    expect(spouse.actualSocialSecurityWithheld).toBe(6_200);
    expect(r.actualExcessSocialSecurityCredit).toBe(961);
  });
});

describe("onboarding year-to-date overlap", () => {
  it("a summary adds only what recorded paychecks in its period have not counted", () => {
    // Summary Jan–Jun: $120,000 gross, $7,440 Social Security, $1,740 Medicare.
    // Two paychecks inside the period are recorded on their own: $40,000 gross.
    const residual = ytdPayrollResidual({
      residualGross: 80_000, residualSection125: 2_000,
      summarySocialSecurityWithheld: 7_440, summaryMedicareWithheld: 1_740,
      overlappingPaychecks: [
        { ss_withholding: 1_240, medicare_withholding: 290 },
        { ss_withholding: 1_240, medicare_withholding: 290 },
      ],
    });
    expect(residual).toEqual({ ficaWages: 78_000, socialSecurityWithheld: 4_960, medicareWithheld: 1_160 });
  });

  it("never goes below zero when paychecks already cover the whole summary", () => {
    expect(ytdPayrollResidual({
      residualGross: 0, residualSection125: 0, summarySocialSecurityWithheld: 1_000, summaryMedicareWithheld: 200,
      overlappingPaychecks: [{ ss_withholding: 1_240, medicare_withholding: 290 }],
    })).toEqual({ ficaWages: 0, socialSecurityWithheld: 0, medicareWithheld: 0 });
  });

  it("counting the overlap twice would invent a credit; the residual does not", () => {
    const run = (wages: number, withheld: number) => reconcileAnnualPayrollTax({
      taxYear: 2026, filingStatus: "single", paychecks: [],
      employers: [
        // Recorded paychecks at A, then A's summary on the same accumulator.
        { key: "a", taxpayer: "primary", actualWages: 40_000, actualSocialSecurityWithheld: 2_480 },
        { key: "a", taxpayer: "primary", actualWages: wages, actualSocialSecurityWithheld: withheld },
        { key: "b", taxpayer: "primary", actualWages: 70_000, actualSocialSecurityWithheld: 4_340 },
      ],
    });
    // Raw summary on top of its own paychecks: 2,480 + 7,440 + 4,340 = 14,260 → a false 2,821 credit.
    expect(run(120_000, 7_440).actualExcessSocialSecurityCredit).toBe(2_821);
    // Residual: 2,480 + 4,960 + 4,340 = 11,780 → 341.
    expect(run(78_000, 4_960).actualExcessSocialSecurityCredit).toBe(341);
  });
});

describe("saved Planner overrides", () => {
  const walked = { socialSecurityFixed: true, medicareFixed: true };

  it("an entered amount is an override, an explicit $0 included; calculated amounts are not", () => {
    expect(plannedWithholdingOverrides({ type: "regular", stateSeparate: true, ssWithholding: 0, medicareWithholding: 0, payrollTax: walked }))
      .toEqual({ socialSecurity: 0, medicare: 0 });
    expect(plannedWithholdingOverrides({ type: "regular", stateSeparate: true, ssWithholding: 500, medicareWithholding: 145, payrollTax: { socialSecurityFixed: true, medicareFixed: false } }))
      .toEqual({ socialSecurity: 500, medicare: null });
    expect(plannedWithholdingOverrides({ type: "regular", stateSeparate: true, ssWithholding: 620, medicareWithholding: 145, payrollTax: { socialSecurityFixed: false, medicareFixed: false } }))
      .toEqual({ socialSecurity: null, medicare: null });
    // Bonuses and totals without a split carry no entered figure.
    expect(plannedWithholdingOverrides({ type: "bonus", stateSeparate: true, ssWithholding: 0, payrollTax: walked }).socialSecurity).toBeNull();
    expect(plannedWithholdingOverrides({ type: "regular", stateSeparate: false, ssWithholding: 0, payrollTax: walked }).socialSecurity).toBeNull();
  });

  it("a paycheck set to $0 adds no projected Social Security and lowers the projected credit", () => {
    const run = (override: boolean) => reconcileAnnualPayrollTax({
      taxYear: 2026, filingStatus: "single",
      employers: [
        { key: "a", taxpayer: "primary", actualWages: 150_000, actualSocialSecurityWithheld: 9_300 },
        { key: "b", taxpayer: "primary", actualWages: 30_000, actualSocialSecurityWithheld: 1_860 },
      ],
      paychecks: [
        { date: "2026-11-20", employerKey: "b", ficaWages: 10_000 },
        { date: "2026-12-04", employerKey: "b", ficaWages: 10_000, ...(override ? { savedSocialSecurity: 0, fixedSocialSecurity: true } : {}) },
      ],
    });
    expect(run(false).anticipatedExcessSocialSecurityCredit).toBe(961);
    expect(run(true).anticipatedExcessSocialSecurityCredit).toBe(341);
    expect(run(true).paychecks[1].socialSecurity).toBe(0);
    // The wages still count toward that employer's wage base.
    expect(run(true).employers.find((e) => e.key === "b")!.socialSecurityWages).toBe(50_000);
  });
});

describe("Additional Medicare withholding credit", () => {
  const employer = { key: "a", actualWages: 190_000, actualWagesWithMedicareRecorded: 190_000, actualMedicareWithheld: 2_755 };

  it("dated paychecks give the same statutory credit as the annual total", () => {
    const lump = computeAdditionalMedicareWithholding([{ ...employer, projectedWages: 40_000 }]);
    const dated = computeAdditionalMedicareWithholding([{
      ...employer, projectedWages: 0,
      projectedPaychecks: [{ date: "2026-12-18", wages: 20_000 }, { date: "2026-12-04", wages: 20_000 }],
    }]);
    expect(lump.projected).toBe(270); // 0.9% × 30,000 over $200,000
    expect(dated.projected).toBe(270);
  });

  it("keeps an entered amount, including $0, and still moves the employer's position", () => {
    const r = computeAdditionalMedicareWithholding([{
      ...employer, projectedWages: 0,
      projectedPaychecks: [
        { date: "2026-12-04", wages: 20_000, manualAdditionalWithheld: 0 },
        { date: "2026-12-18", wages: 20_000 },
      ],
    }]);
    // Only the second paycheck: 20,000 fully above $200,000.
    expect(r.projected).toBe(180);
    const entered = computeAdditionalMedicareWithholding([{
      ...employer, projectedWages: 0,
      projectedPaychecks: [{ date: "2026-12-04", wages: 20_000, manualAdditionalWithheld: 50 }, { date: "2026-12-18", wages: 20_000 }],
    }]);
    expect(entered.projected).toBe(230);
  });

  it("each employer starts from its own wages", () => {
    const r = computeAdditionalMedicareWithholding([
      { key: "a", actualWages: 150_000, actualWagesWithMedicareRecorded: 0, actualMedicareWithheld: 0, projectedWages: 40_000 },
      { key: "b", actualWages: 150_000, actualWagesWithMedicareRecorded: 0, actualMedicareWithheld: 0, projectedWages: 40_000 },
    ]);
    expect(r.projected).toBe(0); // $380,000 in the household, nobody above $200,000 at one employer
  });
});

describe("the credit is applied exactly once", () => {
  const allocation: any = {
    sources: [
      { sourceId: ALLOCATION_BUCKETS.w2, allocatedFederalIncomeTax: 40_000 },
      { sourceId: ALLOCATION_BUCKETS.business, allocatedFederalIncomeTax: 0, allocatedSelfEmploymentTax: 0 },
      { sourceId: ALLOCATION_BUCKETS.other, allocatedFederalIncomeTax: 0 },
    ],
  };
  const funding = {
    allocation, federalIncomeTax: 40_000, selfEmploymentTax: 0, actualFederalWithheld: 20_000,
    futureBaselineW2Withholding: 15_000, futureCurrentStep4c: 0, federalEstimatedPayments: 0,
  };

  it("W-4 funding lowers the paycheck gap by the credit and nothing else", () => {
    const before = buildFederalFundingPlan(funding);
    const after = buildFederalFundingPlan({ ...funding, actualExcessSocialSecurityCredit: 361.94, projectedExcessSocialSecurityCredit: 1_745.77 });
    expect(after.liability.total).toBe(before.liability.total);
    expect(after.payroll.actualFederalWithheld).toBe(before.payroll.actualFederalWithheld);
    expect(after.payroll.excessSocialSecurityCredit).toBe(2_107.71);
    expect(before.payroll.signedGap - after.payroll.signedGap).toBeCloseTo(2_107.71, 2);
    expect(after.actualPayments - before.actualPayments).toBeCloseTo(361.94, 2);
    expect(after.projectedFunding - before.projectedFunding).toBeCloseTo(1_745.77, 2);
  });

  it("the four quarters add up to the credit once and the target is unchanged", () => {
    const quarters = ([1, 2, 3, 4] as const).map((quarter) => buildQuarterRecommendation({
      annualTaxLiability: 40_000, annualExcessSocialSecurityCredit: 2_107.71, year: 2026, quarter,
    }));
    expect(quarters.map((q) => q.quarterTarget)).toEqual([10_000, 10_000, 10_000, 10_000]);
    expect(quarters.reduce((s, q) => s + q.excessSocialSecurityCreditThisQuarter, 0)).toBeCloseTo(2_107.71, 2);
    expect(quarters.reduce((s, q) => s + q.paidThisQuarter, 0)).toBeCloseTo(2_107.71, 2);
    expect(quarters[0].sourceRows.reduce((s, r) => s + r.paid, 0)).toBeCloseTo(quarters[0].paidThisQuarter, 2);
  });

  it("reports subtract it once, separate from withholding", () => {
    const engine = (excessSocialSecurityCredit: number) => calculateFullEstimate({
      totalIncome: 300_000, w2Income: 300_000, seIncome: 0, preTaxDeductions: 0, retirement401k: 0, businessDeductions: 0,
      mileageDeduction: 0, taxesWithheld: 30_000, filingStatus: "single", lastYearTax: 0, taxYear: 2026, excessSocialSecurityCredit,
    });
    const before = buildReportsTaxSummary({ estimate: engine(0), paymentsMade: 0, reserveSaved: 0 });
    const after = buildReportsTaxSummary({ estimate: engine(361.94), paymentsMade: 0, reserveSaved: 0 });
    expect(after.federalWithheld).toBe(30_000);
    expect(after.totalLiability).toBe(before.totalLiability);
    expect(after.excessSocialSecurityCredit).toBe(361.94);
    expect(after.remaining).toBeCloseTo(before.remaining! - 361.94, 2);
  });

  it("Annual Setup takes the credit from its staged plan only, never also from the estimate", () => {
    const figures = setupTaxFiguresFromEstimate(
      { totalTaxLiability: 150_000, stateTax: 0, federalWithheld: 130_000, additionalMedicareWithheld: 0, excessSocialSecurityCredit: 2_107.71 } as any,
      { annual: {} } as any, 0,
    );
    expect(figures.federalWithholding).toBe(130_000);
    expect(figures.federalLiability).toBe(150_000);
  });
});

describe("2026 → 2027 transition", () => {
  const employers = [
    { key: "a", taxpayer: "primary" as const, actualWages: 150_000, actualSocialSecurityWithheld: 9_300 },
    { key: "b", taxpayer: "primary" as const, actualWages: 50_000, actualSocialSecurityWithheld: 3_100 },
  ];

  it("each tax year uses its own wage base and its own records", () => {
    const y2026 = reconcileAnnualPayrollTax({ taxYear: 2026, filingStatus: "single", employers, paychecks: [] });
    const y2027 = reconcileAnnualPayrollTax({ taxYear: 2027, filingStatus: "single", employers, paychecks: [] });
    expect(y2026.taxpayers[0].socialSecurityMaximum).toBe(11_439);
    expect(y2027.taxpayers[0].socialSecurityMaximum).toBe(11_922.6);
    expect(y2026.actualExcessSocialSecurityCredit).toBe(961);
    expect(y2027.actualExcessSocialSecurityCredit).toBe(477.4);
  });

  it("a new year starts from zero: December wages never use up January's wage base", () => {
    const january = reconcileAnnualPayrollTax({
      taxYear: 2027, filingStatus: "single", employers: [],
      paychecks: [{ date: "2027-01-08", employerKey: "a", ficaWages: 20_000 }],
    });
    expect(january.paychecks[0].socialSecurity).toBe(1_240);
    expect(january.paychecks[0].socialSecurityCeilingReached).toBe(false);
    expect(january.anticipatedExcessSocialSecurityCredit).toBe(0);
  });
});
