import { describe, expect, it } from "vitest";
import { buildQuarterRecommendation, type QuarterRecommendationInput } from "@/lib/quarterRecommendation";
import { buildAiFinancialSnapshot } from "@/lib/aiFinancialSnapshot";

// 2027 mixed W-2 / Schedule C household. Annual liability is already net of
// ordinary tax credits; the SS credit is applied by the quarterly helper.
const scheduled = {
  streamId: "w2", type: "paycheck", date: "2027-03-20", grossAmount: 5_000,
  matchStatus: "active", federalWithholding: 1_000, ssWithholding: 310, medicareWithholding: 72.5,
  taxesWithheld: 1_382.5,
};
const fixture: QuarterRecommendationInput = {
  year: 2027, quarter: 1, now: new Date(2027, 2, 15),
  annualTaxLiability: 12_000, annualExcessSocialSecurityCredit: 1_000,
  personalEntries: [{ id: "recorded-w2", income_date: "2027-02-01", company: "Clinic", federal_withholding: 500 }],
  transactions: [{ id: "biz", transaction_type: "income", transaction_date: "2027-02-10", amount: 10_000, actual_withholding: 500 }],
  payments: [{ applied_tax_year: 2027, applied_quarter: "Q1", jurisdiction: "federal", payment_date: "2027-03-01", amount: 250 }],
  projectedPaychecks: [scheduled, { streamId: "1099", date: "2027-03-25", grossAmount: 10_000, matchStatus: "active", federalWithholding: 0 }],
};

describe("2027 quarterly forecast after scheduled withholding", () => {
  it("counts actual, scheduled, SS credit and recorded payments once without changing actual due or reserves", () => {
    const actual = buildQuarterRecommendation({ ...fixture, projectedPaychecks: [] });
    const forecast = buildQuarterRecommendation(fixture);
    expect(forecast.quarterTarget).toBe(3_000);
    expect(forecast.paidFromWithholding).toBe(500);
    expect(forecast.excessSocialSecurityCreditThisQuarter).toBe(250);
    expect(forecast.estimatedPaymentsMade).toBe(250);
    expect(forecast.scheduledFederalWithholding).toBe(1_000);
    expect(forecast.projectedAdditionalPayment).toBe(1_000);
    expect(forecast.recommendedPaymentToMake).toBe(2_000);
    for (const key of ["quarterTarget", "paidThisQuarter", "savedThisQuarter", "recommendedQuarterlyPayment", "stillNeedToSave", "showDashboardPaymentCallout"] as const) {
      expect(forecast[key]).toBe(actual[key]);
    }
    // The export consumes the same settled recommendation, not new math.
    const snapshot = buildAiFinancialSnapshot({
      generatedAt: "2027-03-15T12:00:00Z", taxYear: 2027, cutoff: "2027-03-15", yearPosition: "current", rulesSupported: true,
      actualEstimate: {}, forecastEstimate: {}, currentPaceEstimate: null,
      income: {}, investments: { warnings: [] },
      dataset: { scheduleC: {}, k1Active: {}, worksheets: [], passiveK1Rows: [], pendingReview: {}, refundsNeedingReview: {}, notes: [] },
      deductions: {}, retirement: { lines: [], byEarner: [], pension: {}, standaloneEmployee: {}, notes: [] },
      taxSummary: { available: true }, recordedPayments: { byQuarter: {}, byJurisdiction: {} }, reserves: null,
      quarters: [{ quarter: "Q1", recommended: forecast.projectedAdditionalPayment, paid: 250, federalWithheld: forecast.paidFromWithholding, scheduledFederalWithheld: forecast.scheduledFederalWithholding }],
      payrollActual: null, payrollForecast: null, retirementRoom: null, companyRoles: new Map(),
    } as any);
    expect(snapshot.recommendations.quarterly_estimated_payments[0]).toMatchObject({
      recommended_payment: 1_000, federal_withholding_applied: 500,
      scheduled_federal_withholding_applied: 1_000, estimated_payments_recorded: 250,
    });
  });

  it("excludes converted, skipped, duplicate, other-year and other-quarter payments; manual zero wins", () => {
    const rec = buildQuarterRecommendation({ ...fixture, projectedPaychecks: [
      scheduled, scheduled,
      { ...scheduled, streamId: "converted", matchStatus: "converted" },
      { ...scheduled, streamId: "skipped", isSkipped: true },
      { ...scheduled, streamId: "matched", matchStatus: "matched" },
      { ...scheduled, streamId: "suggested", matchStatus: "suggested" },
      { ...scheduled, streamId: "other-year", date: "2026-03-20" },
      { ...scheduled, streamId: "other-quarter", date: "2027-04-20" },
      { ...scheduled, streamId: "manual-zero", federalWithholding: 0, ssWithholding: 0, medicareWithholding: 0 },
    ] });
    expect(rec.scheduledFederalWithholding).toBe(1_000);
    expect(rec.projectedAdditionalPayment).toBe(1_000);
    expect(buildQuarterRecommendation({ ...fixture, projectedPaychecks: [{ ...scheduled, federalWithholding: 5_000 }] }).projectedAdditionalPayment).toBe(0);
  });

  it("leaves closed-quarter targets and actual due unchanged", () => {
    const rec = buildQuarterRecommendation({ ...fixture, now: new Date(2027, 3, 10), frozenQuarterTarget: 2_500 });
    expect(rec.quarterTarget).toBe(2_500);
    expect(rec.scheduledFederalWithholding).toBe(0);
    expect(rec.projectedAdditionalPayment).toBe(rec.recommendedPaymentToMake);
  });

  it("cannot use federal scheduled withholding to pay a state target", () => {
    const rec = buildQuarterRecommendation({ ...fixture, annualStateTaxLiability: 4_000,
      projectedPaychecks: [{ ...scheduled, federalWithholding: 5_000 }] });
    expect(rec.projectedAdditionalPayment).toBe(1_000);
  });
});