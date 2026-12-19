/**
 * Phase 2 — financial-year selection, historical reporting, estimated
 * payments across the year boundary, prior-year quarters and safe harbor.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import {
  getSelectedFinancialYear, setSelectedFinancialYear, resetSelectedFinancialYear,
  financialYearOptions, defaultQuarterForYear,
} from "@/lib/financialYearStore";
import { buildTaxYearContext, selectYearResults, paceAnnualizationFactor, remainingReservePeriods } from "@/lib/taxYearContext";
import { buildRecordedEstimatedPayments, buildReportsTaxSummary, paymentReportCutoff } from "@/lib/reportsDataset";
import { reportCutoff } from "@/lib/reportsEligibility";
import { paymentAppliesToTaxYear } from "@/lib/taxPaymentYear";
import { defaultPaymentApplication } from "@/lib/taxPaymentApplication";
import { getQuarterPayments } from "@/lib/quarters";
import { buildQuarterRecommendation, getActivePaymentTarget } from "@/lib/quarterRecommendation";
import { computeSafeHarbor, resolvePriorYearTaxInput } from "@/lib/safeHarbor";
import { computeUnifiedTaxEstimate } from "@/lib/taxCalculationService";
import { makeInput } from "@/lib/taxValidation/defaults";

describe("shared financial-year selection", () => {
  beforeEach(() => resetSelectedFinancialYear());
  afterEach(() => { vi.useRealTimers(); resetSelectedFinancialYear(); });

  it("defaults to the current local calendar year and keeps a selection until reset", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 11, 12));
    expect(getSelectedFinancialYear()).toBe(2026);
    setSelectedFinancialYear(2027);
    expect(getSelectedFinancialYear()).toBe(2027);
    resetSelectedFinancialYear();
    expect(getSelectedFinancialYear()).toBe(2026);
  });
  it("an untouched selection follows the calendar into the new year", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 31, 23));
    expect(getSelectedFinancialYear()).toBe(2026);
    vi.setSystemTime(new Date(2027, 0, 1, 1));
    expect(getSelectedFinancialYear()).toBe(2027);
  });
  it("offers next year only once its rules are published, plus earlier years", () => {
    expect(financialYearOptions(2026)).toEqual([2027, 2026, 2025]);
    // 2028 rules are not in the app yet, so it is not offered during 2027.
    expect(financialYearOptions(2027)).toEqual([2027, 2026, 2025]);
    expect(financialYearOptions(2027, [2024])).toEqual([2027, 2026, 2025, 2024]);
  });
  it("opens quarterly views on Q4 for a finished year and Q1 for a year not started", () => {
    expect(defaultQuarterForYear(buildTaxYearContext({ taxYear: 2026, today: "2027-01-10" }), 1)).toBe(4);
    expect(defaultQuarterForYear(buildTaxYearContext({ taxYear: 2027, today: "2026-12-11" }), 4)).toBe(1);
    expect(defaultQuarterForYear(buildTaxYearContext({ taxYear: 2026, today: "2026-06-10" }), 3)).toBe(3);
  });
});

describe("historical versus future-year calculations", () => {
  const r = { actual: "actual", pace: "pace", planned: "planned" };
  it("a finished year shows recorded actuals in every view", () => {
    expect(selectYearResults("past", r)).toEqual({ actualResult: "actual", currentPaceResult: "actual", forecastResult: "actual" });
  });
  it("a future year uses the full-year projection instead of a $0 current pace", () => {
    expect(selectYearResults("future", r)).toEqual({ actualResult: "actual", currentPaceResult: "planned", forecastResult: "planned" });
  });
  it("the running year is unchanged", () => {
    expect(selectYearResults("current", r)).toEqual({ actualResult: "actual", currentPaceResult: "pace", forecastResult: "planned" });
  });
  it("a finished 2026 is never annualized or spread over paychecks, and keeps its balance", () => {
    const ctx = buildTaxYearContext({ taxYear: 2026, today: "2027-03-02" });
    expect(ctx.position).toBe("past");
    expect(ctx.asOf).toBe("2026-12-31");
    expect(paceAnnualizationFactor(ctx)).toBe(1);
    expect(remainingReservePeriods(ctx, 26)).toBe(0);
    // $350,000 of 2026 wages with $60,000 withheld: the balance stays visible.
    const { estimate, debug } = computeUnifiedTaxEstimate(makeInput({
      personalIncome: 350_000, personalW2: 350_000, personalFederalWithheld: 60_000, taxYear: 2026,
      remainingPayPeriods: remainingReservePeriods(ctx, 26),
    } as any));
    expect(estimate.federalTax).toBeCloseTo(85_634.25, 2);
    expect(debug.remainingTaxDue).toBeGreaterThan(0);
    // No remaining paychecks: the "set aside" figure is the whole balance, once.
    expect(estimate.recommendedSetAside).toBeCloseTo(debug.remainingTaxDue, 2);
  });
  it("2026 and 2027 still calculate from their own rules", () => {
    const tax = (taxYear: number) => computeUnifiedTaxEstimate(makeInput({ personalIncome: 350_000, personalW2: 350_000, taxYear } as any)).estimate.federalTax;
    expect(tax(2026)).toBeCloseTo(85_634.25, 2);
    expect(tax(2027)).not.toBe(tax(2026));
  });
});

describe("January payment applied to the prior year's Q4", () => {
  const payment = { id: "p1", payment_date: "2027-01-15", applied_tax_year: 2026, applied_quarter: "Q4", quarter: "Q4", amount: 500 };
  const today = "2027-01-20";

  it("counts exactly once in 2026 Q4 tracking and never toward 2027", () => {
    expect(paymentAppliesToTaxYear(payment, 2026)).toBe(true);
    expect(paymentAppliesToTaxYear(payment, 2027)).toBe(false);
    expect(getQuarterPayments([payment], "Q4", 2026)).toBe(500);
    for (const q of ["Q1", "Q2", "Q3", "Q4"] as const) expect(getQuarterPayments([payment], q, 2027)).toBe(0);
    for (const q of ["Q1", "Q2", "Q3"] as const) expect(getQuarterPayments([payment], q, 2026)).toBe(0);
  });

  it("the report keeps the Dec 31 income cutoff but counts the payment by applied year", () => {
    // Income cutoff for the finished year stays Dec 31, 2026 …
    expect(reportCutoff(2026, today)).toBe("2026-12-31");
    // … while the payment cutoff is today, so the Jan 15 payment is counted.
    const y2026 = buildRecordedEstimatedPayments([payment], 2026, paymentReportCutoff(today));
    expect(y2026.total).toBe(500);
    expect(y2026.count).toBe(1);
    expect(y2026.byQuarter).toEqual({ Q1: 0, Q2: 0, Q3: 0, Q4: 500 });
    const y2027 = buildRecordedEstimatedPayments([payment], 2027, paymentReportCutoff(today));
    expect(y2027.total).toBe(0);
    expect(y2027.count).toBe(0);
    // The defect: applying the income cutoff to payments dropped it from 2026.
    expect(buildRecordedEstimatedPayments([payment], 2026, reportCutoff(2026, today)).total).toBe(0);
  });

  it("annual summary, PDF and CSV read one payments object, credited once", () => {
    const payments = buildRecordedEstimatedPayments([payment], 2026, paymentReportCutoff(today));
    const summary = buildReportsTaxSummary({
      estimate: { federalTax: 10_000, seTax: { total: 0 }, niit: 0, totalTaxLiability: 10_000, federalWithheld: 9_000, stateWithheld: 0, remainingLiability: 1_000 },
      paymentsMade: payments.total,
      reserveSaved: 0,
    });
    // The page, PDF and CSV all render `summary` and `payments.byQuarter`.
    expect(summary.paymentsMade).toBe(500);
    expect(summary.remaining).toBe(500);
    expect(payments.byQuarter.Q4).toBe(summary.paymentsMade);
  });

  it("a payment made before the year ends is unaffected", () => {
    const dec = { ...payment, id: "p2", payment_date: "2026-12-20" };
    expect(buildRecordedEstimatedPayments([dec, payment], 2026, paymentReportCutoff(today)).total).toBe(1_000);
  });

  it("a new payment defaults to the quarter that is due now — 2026 Q4 in January 2027", () => {
    const active = getActivePaymentTarget(new Date(2027, 0, 10));
    expect(active).toEqual({ year: 2026, quarter: 4 });
    expect(defaultPaymentApplication({ selectedYear: 2027, yearPosition: "current", activeTarget: active })).toEqual({ year: 2026, quarter: 4 });
    expect(defaultPaymentApplication({ selectedYear: 2026, yearPosition: "past", activeTarget: active })).toEqual({ year: 2026, quarter: 4 });
    // Viewing a finished year later in the next year: that year's Q4, not today's quarter.
    expect(defaultPaymentApplication({ selectedYear: 2026, yearPosition: "past", activeTarget: { year: 2027, quarter: 2 } })).toEqual({ year: 2026, quarter: 4 });
    expect(defaultPaymentApplication({ selectedYear: 2027, yearPosition: "future", activeTarget: { year: 2026, quarter: 4 } })).toEqual({ year: 2027, quarter: 1 });
  });
});

describe("prior-year quarterly obligations", () => {
  const now = new Date(2027, 0, 10);
  const payments = [{ payment_date: "2027-01-05", applied_tax_year: 2026, applied_quarter: "Q4", quarter: "Q4", amount: 2_000 }];
  const q4 = (annualTaxLiability: number, frozenQuarterTarget: number | null = null) =>
    buildQuarterRecommendation({ annualTaxLiability, year: 2026, quarter: 4, quarterMethod: "even", payments, now, frozenQuarterTarget });

  it("2026 Q4 is priced from the 2026 liability, less 2026 payments", () => {
    const rec = q4(40_000);
    expect(rec.taxYear).toBe(2026);
    expect(rec.quarterTarget).toBe(10_000);
    expect(rec.estimatedPaymentsMade).toBe(2_000);
    expect(rec.recommendedPaymentToMake).toBe(8_000);
  });
  it("the same quarter priced from a 2027 liability gives a different, wrong target", () => {
    // What January's Dashboard used to do. The page now requests the
    // recommendation inputs for the payment's own tax year instead.
    expect(q4(100_000).quarterTarget).toBe(25_000);
    expect(getActivePaymentTarget(now).year).toBe(2026);
  });
  it("a saved 2026 Q4 target caps the closed quarter", () => {
    expect(q4(100_000, 9_000).quarterTarget).toBe(9_000);
    expect(q4(100_000, 9_000).recommendedPaymentToMake).toBe(7_000);
  });
  it("a 2027 payment never reduces the 2026 quarter", () => {
    const rec = buildQuarterRecommendation({
      annualTaxLiability: 40_000, year: 2026, quarter: 4, quarterMethod: "even", now,
      payments: [{ payment_date: "2027-01-05", applied_tax_year: 2027, applied_quarter: "Q4", quarter: "Q4", amount: 2_000 }],
    });
    expect(rec.estimatedPaymentsMade).toBe(0);
  });
});

describe("federal safe harbor", () => {
  const base = { currentYearTax: 100_000, totalPaid: 0 };
  const prior = (priorYearTax: number | null, priorYearAgi: number | null, basis: "final" | "estimated" = "final") => ({ priorYearTax, priorYearAgi, basis });

  it("uses 100% of prior-year tax when prior-year AGI is $150,000 or less", () => {
    const r = computeSafeHarbor({ ...base, filingStatus: "single", prior: prior(60_000, 150_000) });
    expect(r.priorYearMultiplier).toBe(1);
    expect(r.requiredAnnualPayment).toBe(60_000);
    expect(r.basisUsed).toBe("prior_year");
  });
  it("uses 110% when PRIOR-year AGI is above $150,000", () => {
    const r = computeSafeHarbor({ ...base, filingStatus: "married_filing_jointly", prior: prior(60_000, 150_001) });
    expect(r.priorYearMultiplier).toBe(1.1);
    expect(r.requiredAnnualPayment).toBeCloseTo(66_000, 6);
  });
  it("uses the $75,000 threshold for married filing separately", () => {
    expect(computeSafeHarbor({ ...base, filingStatus: "married_filing_separately", prior: prior(60_000, 80_000) }).priorYearMultiplier).toBe(1.1);
    expect(computeSafeHarbor({ ...base, filingStatus: "married_filing_separately", prior: prior(60_000, 75_000) }).priorYearMultiplier).toBe(1);
    expect(computeSafeHarbor({ ...base, filingStatus: "single", prior: prior(60_000, 80_000) }).priorYearMultiplier).toBe(1);
  });
  it("takes the smaller of 90% of this year and the prior-year amount", () => {
    const r = computeSafeHarbor({ currentYearTax: 50_000, totalPaid: 45_000, filingStatus: "single", prior: prior(60_000, 100_000) });
    expect(r.requiredAnnualPayment).toBe(45_000);
    expect(r.basisUsed).toBe("current_year_90");
    expect(r.totalMeetsRequiredAmount).toBe(true);
  });
  it("never invents prior-year figures", () => {
    const noTax = computeSafeHarbor({ ...base, filingStatus: "single", prior: prior(null, null) });
    expect(noTax.priorYearAmount).toBeNull();
    expect(noTax.priorYearBasis).toBe("missing");
    expect(noTax.requiredAnnualPayment).toBe(90_000);
    // Tax recorded, AGI not: the cautious 110% is used and flagged, not guessed from this year.
    const noAgi = computeSafeHarbor({ ...base, filingStatus: "single", prior: prior(60_000, null) });
    expect(noAgi.multiplierAssumed).toBe(true);
    expect(noAgi.requiredAnnualPayment).toBeCloseTo(66_000, 6);
  });
  it("flags an estimated prior-year figure and never promises penalty protection", () => {
    const r = computeSafeHarbor({ currentYearTax: 100_000, totalPaid: 70_000, filingStatus: "single", prior: prior(60_000, 100_000, "estimated") });
    expect(r.priorYearBasis).toBe("estimated");
    expect(r.totalMeetsRequiredAmount).toBe(true);
    expect(r.notes.join(" ")).toMatch(/estimate, not the figure from a filed return/);
    expect(r.notes.join(" ")).toMatch(/penalty can still apply/);
  });
  it("this year's AGI no longer decides the threshold in the tax estimate", () => {
    const est = (priorYearAgi: number | null) => computeUnifiedTaxEstimate(makeInput({
      personalIncome: 400_000, personalW2: 400_000, lastYearTax: 20_000, priorYearAgi, taxYear: 2026,
    } as any)).estimate.safeHarborTarget;
    expect(est(100_000)).toBe(20_000);
    expect(est(200_000)).toBeCloseTo(22_000, 6);
  });

  describe("year-specific prior-year inputs", () => {
    it("keeps the existing single value for the years it was entered for, with AGI unknown", () => {
      expect(resolvePriorYearTaxInput({ taxYear: 2026, byYear: {}, legacyLastYearTax: 48_000 })).toEqual({ priorYearTax: 48_000, priorYearAgi: null, basis: "estimated" });
    });
    it("does not carry that value into 2027, where it would describe the wrong year", () => {
      expect(resolvePriorYearTaxInput({ taxYear: 2027, byYear: {}, legacyLastYearTax: 48_000 })).toEqual({ priorYearTax: null, priorYearAgi: null, basis: "estimated" });
    });
    it("a year-specific entry wins and each year keeps its own figures", () => {
      const byYear = { "2026": { priorYearTax: 50_000, priorYearAgi: 140_000, basis: "final" as const }, "2027": { priorYearTax: 85_000, priorYearAgi: 350_000, basis: "estimated" as const } };
      expect(resolvePriorYearTaxInput({ taxYear: 2026, byYear, legacyLastYearTax: 48_000 })).toEqual({ priorYearTax: 50_000, priorYearAgi: 140_000, basis: "final" });
      expect(resolvePriorYearTaxInput({ taxYear: 2027, byYear, legacyLastYearTax: 48_000 })).toEqual({ priorYearTax: 85_000, priorYearAgi: 350_000, basis: "estimated" });
    });
  });
});
