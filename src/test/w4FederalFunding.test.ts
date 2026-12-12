/**
 * W-4 withholding and tax funding corrections.
 * Fixtures are small on purpose: each test pins one rule.
 */
import { describe, it, expect } from "vitest";
import { buildFederalFundingPlan } from "@/lib/sourceFundingPlan";
import { ALLOCATION_BUCKETS, buildAllocationFromEstimate, computeCanonicalEventRecommendation } from "@/lib/canonicalEventRecommendation";
import { allocateStableW4Targets, summarizeW4Allocation } from "@/lib/w4CurrentWithholding";
import { isRemainingPlannerOccurrence, resolveRemainingPaychecks } from "@/lib/w4PlannerScope";
import { computeAdditionalMedicareTax, computeAdditionalMedicareWithholding } from "@/lib/additionalMedicare";
import { calculateFullEstimate } from "@/lib/taxEngine";
import { buildW4Reconciliation } from "@/lib/w4Reconciliation";

const allocation = (w2Fed: number, bizFed: number, bizSe: number, otherFed = 0): any => ({
  sources: [
    { sourceId: ALLOCATION_BUCKETS.w2, allocatedFederalIncomeTax: w2Fed },
    { sourceId: ALLOCATION_BUCKETS.business, allocatedFederalIncomeTax: bizFed, allocatedSelfEmploymentTax: bizSe },
    { sourceId: ALLOCATION_BUCKETS.other, allocatedFederalIncomeTax: otherFed },
  ],
});

const base = {
  allocation: allocation(40000, 15000, 10000),
  federalIncomeTax: 55000,
  selfEmploymentTax: 10000,
  actualFederalWithheld: 20000,
  futureBaselineW2Withholding: 15000,
  futureCurrentStep4c: 0,
  federalEstimatedPayments: 0,
};

describe("1. W-2 and business tax are funded separately", () => {
  it("allocations reconcile to the total federal liability", () => {
    const p = buildFederalFundingPlan({ ...base, netInvestmentIncomeTax: 380, additionalMedicareWageTax: 900 });
    expect(p.liability.total).toBe(66280);
    expect(p.allocated.w2 + p.allocated.otherIncome + p.allocated.business).toBeCloseTo(66280, 2);
    expect(p.allocated.business).toBe(25000);
    expect(p.allocated.w2).toBe(40900);
    expect(p.allocated.otherIncome).toBe(380);
  });

  it("unfunded business tax does not move into Step 4(c)", () => {
    const p = buildFederalFundingPlan(base);
    // Payroll: 40,000 − 20,000 − 15,000 = 5,000. Business 25,000 stays visible.
    expect(p.payroll.remainingGap).toBe(5000);
    expect(p.business.reserveNeed).toBe(25000);
    expect(p.business.unfunded).toBe(25000);
    expect(p.unfundedHouseholdLiability).toBe(25000);
  });

  it("the election moves it to payroll and stops the reserve request", () => {
    const p = buildFederalFundingPlan({ ...base, fundBusinessThroughPayroll: true, anticipatedFutureBusinessReserves: 9000 });
    expect(p.payroll.remainingGap).toBe(30000);
    expect(p.business.reserveNeed).toBe(0);
    expect(p.business.anticipatedFutureReserves).toBe(0);
    expect(p.business.unfunded).toBe(0);
  });

  it("payroll gap + business reserve need never exceeds what is unfunded, in either mode", () => {
    for (const elected of [false, true]) {
      const p = buildFederalFundingPlan({ ...base, federalEstimatedPayments: 6000, businessCashReserved: 4000, fundBusinessThroughPayroll: elected });
      // 65,000 − 20,000 − 15,000 − 6,000 − 4,000 = 20,000
      expect(p.payroll.remainingGap + p.business.reserveNeed).toBeCloseTo(20000, 2);
    }
  });

  it("business funding is unchanged when planned income becomes actual income", () => {
    const planned = buildFederalFundingPlan({ ...base, anticipatedFutureBusinessReserves: 8000 });
    const converted = buildFederalFundingPlan({ ...base, anticipatedFutureBusinessReserves: 0, businessCashReserved: 8000 });
    expect(planned.business.obligation).toBe(converted.business.obligation);
    expect(planned.business.unfunded).toBe(converted.business.unfunded);
    expect(planned.payroll.remainingGap).toBe(converted.payroll.remainingGap);
  });

  it("election on: a business event's reserve drops its federal tax, keeps state business tax", () => {
    const estimate = calculateFullEstimate({
      totalIncome: 300000, w2Income: 200000, seIncome: 100000, preTaxDeductions: 0, retirement401k: 0,
      businessDeductions: 0, mileageDeduction: 0, taxesWithheld: 0, filingStatus: "single", lastYearTax: 0, taxYear: 2026,
    });
    const common = {
      estimate, allocation: buildAllocationFromEstimate(estimate), incomeType: "1099", incomeBucket: "business" as const,
      grossIncome: 10000, isSelfEmploymentTaxable: true, applyBusinessStateTax: true,
    };
    const settings = { businessStateTaxEnabled: true, businessStateTaxRate: 1.5, businessStateTaxBase: "gross", businessStateTaxApplicationMode: "all_business" };
    const off = computeCanonicalEventRecommendation({ ...common, taxSettings: settings })!;
    const on = computeCanonicalEventRecommendation({ ...common, taxSettings: { ...settings, fundBusinessTaxThroughPayroll: true } })!;
    expect(off.fundedThroughPayroll).toBe(0);
    expect(on.eventTaxTarget).toBe(off.eventTaxTarget);
    expect(on.fundedThroughPayroll).toBeCloseTo(off.target.federalIncomeTax + off.target.selfEmploymentTax, 2);
    expect(on.recommendedWithholding).toBeCloseTo(off.target.businessStateTax, 2);
  });
});

describe("2. Federal payment reconciliation", () => {
  it("state tax and state withholding never enter the federal plan", () => {
    const withState = buildFederalFundingPlan({ ...base, personalStateTaxGross: 9000, businessStateTaxGross: 1500 });
    expect(withState.liability.total).toBe(65000);
    expect(withState.payroll.remainingGap).toBe(5000);
  });

  it("reserves and future withholding are projected funding, never payments", () => {
    const p = buildFederalFundingPlan({ ...base, federalEstimatedPayments: 6000, businessCashReserved: 4000, householdCashReserved: 1000, anticipatedFutureBusinessReserves: 3000 });
    expect(p.actualPayments).toBe(26000); // 20,000 withheld + 6,000 federal payments
    expect(p.actualPaymentBalance).toBe(39000);
    // 15,000 future withholding + 5,000 cash reserved + 3,000 anticipated
    expect(p.projectedFunding).toBe(23000);
    expect(p.projectedFundingBalance).toBe(16000);
    expect(p.business.plannedFutureRemittances).toBe(19000);
  });

  it("only the federal share of mixed cash reserves is credited", () => {
    // Business owes 25,000 federal + 5,000 state → 5/6 of its reserve is federal.
    const p = buildFederalFundingPlan({ ...base, businessCashReserved: 6000, businessStateTaxGross: 5000 });
    expect(p.business.cashReserved).toBe(5000);
  });

  it("federal estimated payments go to business tax first; reconciliation rows add up", () => {
    const p = buildFederalFundingPlan({ ...base, federalEstimatedPayments: 27000 });
    expect(p.business.estimatedPaymentCredit).toBe(25000);
    expect(p.payroll.estimatedPaymentCredit).toBe(2000);
    const rec = buildW4Reconciliation({
      projectedTotalTax: p.payroll.obligation, actualW2WithholdingYtd: p.payroll.actualFederalWithheld,
      futureBaselineW2Withholding: p.payroll.futureBaselineW2Withholding, futureCurrentStep4c: p.payroll.futureCurrentStep4c,
      actualSavedReserves: p.payroll.cashReservedCredit, estimatedPaymentsMade: p.payroll.estimatedPaymentCredit, eligibleFutureBusinessReserves: 0,
    });
    expect(rec.remainingGap).toBe(p.payroll.remainingGap);
    expect(rec.remainingGap).toBe(3000);
    expect(rec.reconciliationDifference).toBe(0);
  });
});

describe("3. Remaining paychecks", () => {
  const args = { override: null, plannerGross: 5000, hasPlannerStream: true, lastPaycheckDate: "2026-12-04", hasSavedFrequency: true, fromLastPaycheckDate: () => 2, fromFrequency: () => 3 };

  it("one scheduled paycheck is authoritative", () => {
    const r = resolveRemainingPaychecks({ ...args, plannerPaychecks: 1 });
    expect(r).toMatchObject({ value: 1, calculatedSource: "planner", overridden: false, plannerAuthoritative: true });
  });

  it("an explicit override wins and stays distinguishable", () => {
    const r = resolveRemainingPaychecks({ ...args, plannerPaychecks: 1, override: 4 });
    expect(r).toMatchObject({ value: 4, calculated: 1, overridden: true });
  });

  it("without a Planner schedule it falls back to history, then frequency", () => {
    // No Planner schedule for this employer: history, then frequency.
    expect(resolveRemainingPaychecks({ ...args, hasPlannerStream: false, plannerPaychecks: 0 }).calculatedSource).toBe("history");
    expect(resolveRemainingPaychecks({ ...args, hasPlannerStream: false, plannerPaychecks: 0, lastPaycheckDate: null }).value).toBe(3);
  });

  it("uses the Planner status and the date after overrides", () => {
    expect(isRemainingPlannerOccurrence({ date: "2026-12-11", matchStatus: "active" }, 2026)).toBe(true); // unmatched, today
    expect(isRemainingPlannerOccurrence({ date: "2026-12-11", matchStatus: "matched" }, 2026)).toBe(false);
    expect(isRemainingPlannerOccurrence({ date: "2026-12-04", matchStatus: "past_due" }, 2026)).toBe(false);
    expect(isRemainingPlannerOccurrence({ date: "2026-12-25", matchStatus: "active", isSkipped: true }, 2026)).toBe(false);
    // Moved from Dec 31, 2026 to Jan 2, 2027: not a 2026 paycheck.
    expect(isRemainingPlannerOccurrence({ date: "2027-01-02", matchStatus: "active" }, 2026)).toBe(false);
    expect(isRemainingPlannerOccurrence({ date: "2027-01-02", matchStatus: "active" }, 2027)).toBe(true);
  });
});

describe("4. Multiple-employer allocation", () => {
  const rows = [
    { streamId: "a", remainingPaychecks: 10, remainingGross: 60000, expectedNormalWithholding: 9000 },
    { streamId: "b", remainingPaychecks: 10, remainingGross: 20000, expectedNormalWithholding: 500 },
  ];

  it("credits baselines first and reconciles to the household target", () => {
    // Required 12,000; baselines 9,500 → 2,500 additional.
    const t = allocateStableW4Targets(rows, 12000);
    const sum = summarizeW4Allocation(rows, t, 12000);
    expect(sum.additionalNeeded).toBe(2500);
    expect(Math.abs(sum.roundingDifference)).toBeLessThanOrEqual(sum.roundingTolerance);
    // A's share of 12,000 is 9,000 = its baseline; B carries the rest.
    expect(t[0].step4cPerPaycheck).toBe(0);
    expect(t[1].step4cPerPaycheck).toBe(250);
  });

  it("an over-withholding employer gets $0 and the rest is redistributed", () => {
    const over = [{ ...rows[0], expectedNormalWithholding: 11000 }, rows[1]];
    const t = allocateStableW4Targets(over, 12000); // additional = 500
    expect(t[0].step4cPerPaycheck).toBe(0);
    expect(t[0].baselineOverwithholding).toBeGreaterThan(0);
    expect(t[1].step4cPerPaycheck).toBe(50);
    expect(t.every((x) => x.step4cPerPaycheck >= 0)).toBe(true);
  });

  it("baseline overwithholding is identified, not answered with more Step 4(c)", () => {
    const t = allocateStableW4Targets(rows, 8000);
    const sum = summarizeW4Allocation(rows, t, 8000);
    expect(t.map((x) => x.step4cPerPaycheck)).toEqual([0, 0]);
    expect(sum.unavoidableBaselineOverwithholding).toBe(1500);
  });

  it("flags amounts beyond practical paycheck capacity", () => {
    const one = [{ streamId: "a", remainingPaychecks: 1, remainingGross: 5000, expectedNormalWithholding: 800 }];
    expect(allocateStableW4Targets(one, 3600)[0].capacityFlag).toBe("high"); // 2,800 extra: over half of gross
    expect(allocateStableW4Targets(one, 6000)[0].capacityFlag).toBe("exceeds_net_pay"); // 5,200 extra > take-home
    expect(allocateStableW4Targets(one, 1300)[0].capacityFlag).toBe("ok");
  });
});

describe("5. Additional Medicare Tax (Form 8959)", () => {
  it("wage side uses the filing-status threshold", () => {
    expect(computeAdditionalMedicareTax({ filingStatus: "single", taxYear: 2026, medicareWages: 300000, selfEmploymentBase: 0 }).wageTax).toBeCloseTo(900, 2);
    expect(computeAdditionalMedicareTax({ filingStatus: "married_filing_jointly", taxYear: 2026, medicareWages: 300000, selfEmploymentBase: 0 }).wageTax).toBeCloseTo(450, 2);
    expect(computeAdditionalMedicareTax({ filingStatus: "married_filing_separately", taxYear: 2027, medicareWages: 150000, selfEmploymentBase: 0 }).wageTax).toBeCloseTo(225, 2);
  });

  it("wages and self-employment income are combined without double counting", () => {
    // Single: 150,000 wages + 100,000 SE base → 50,000 over the threshold in total.
    const mixed = computeAdditionalMedicareTax({ filingStatus: "single", taxYear: 2026, medicareWages: 150000, selfEmploymentBase: 100000 });
    expect(mixed.wageTax).toBe(0);
    expect(mixed.selfEmploymentTax).toBeCloseTo(450, 2);
    // Wages already over the threshold: all SE income is taxed, wages only above it.
    const high = computeAdditionalMedicareTax({ filingStatus: "single", taxYear: 2026, medicareWages: 260000, selfEmploymentBase: 40000 });
    expect(high.wageTax).toBeCloseTo(540, 2);
    expect(high.selfEmploymentTax).toBeCloseTo(360, 2);
    expect(high.total).toBeCloseTo(0.009 * (300000 - 200000), 2);
  });

  it("the engine adds the wage-side tax once and leaves SE tax as before", () => {
    const args = {
      totalIncome: 300000, w2Income: 300000, seIncome: 0, preTaxDeductions: 0, retirement401k: 0, businessDeductions: 0,
      mileageDeduction: 0, taxesWithheld: 0, filingStatus: "single" as const, lastYearTax: 0, taxYear: 2026,
    };
    const e = calculateFullEstimate(args);
    expect(e.additionalMedicareWageTax).toBeCloseTo(900, 2);
    expect(e.seTax.total).toBe(0);
    expect(e.totalTaxLiability).toBeCloseTo(e.federalTax + e.stateTax + e.niit + 900, 2);
    const credited = calculateFullEstimate({ ...args, additionalMedicareWithheld: 900 });
    expect(credited.remainingLiability).toBeCloseTo(e.remainingLiability - 900, 2);
  });

  it("withholding credit is separate from ordinary Medicare and capped per employer", () => {
    const w = computeAdditionalMedicareWithholding([
      // 250,000 paid: 1.45% = 3,625 ordinary; 0.9% × 50,000 = 450 additional.
      { key: "a", actualWages: 250000, actualWagesWithMedicareRecorded: 250000, actualMedicareWithheld: 4075, projectedWages: 50000 },
      // Below $200,000 at this employer: nothing can be Additional Medicare.
      { key: "b", actualWages: 150000, actualWagesWithMedicareRecorded: 150000, actualMedicareWithheld: 2500, projectedWages: 0 },
    ]);
    expect(w.actual).toBe(450);
    expect(w.projected).toBe(450);
  });

  it("a married couple each under $200,000 owes the tax with no employer withholding", () => {
    const tax = computeAdditionalMedicareTax({ filingStatus: "married_filing_jointly", taxYear: 2026, medicareWages: 360000, selfEmploymentBase: 0 });
    const w = computeAdditionalMedicareWithholding([
      { key: "a", actualWages: 180000, actualWagesWithMedicareRecorded: 180000, actualMedicareWithheld: 2610, projectedWages: 0 },
      { key: "b", actualWages: 180000, actualWagesWithMedicareRecorded: 180000, actualMedicareWithheld: 2610, projectedWages: 0 },
    ]);
    expect(tax.wageTax).toBeCloseTo(990, 2);
    expect(w.actual + w.projected).toBe(0);
  });
});
