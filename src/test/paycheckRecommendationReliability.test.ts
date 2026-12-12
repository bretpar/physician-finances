/**
 * Individual paycheck / business income recommendation reliability:
 * readiness, stable results during refresh, own-tax-year pricing, payroll-funded
 * business reserves and planned paychecks awaiting a record.
 */
import { describe, it, expect } from "vitest";
import { createSettledHold, resolveInputReadiness } from "@/lib/inputReadiness";
import { resolveRecommendationStatus, catchUpAppliesToEntryYear } from "@/hooks/useRecommendationContext";
import { recommendationSnapshotFields } from "@/hooks/useIncomeRecommendation";
import { computeCanonicalEventRecommendation } from "@/lib/canonicalEventRecommendation";
import { classifyPlannerOccurrence, resolveRemainingPaychecks } from "@/lib/w4PlannerScope";
import { resolveW2PaycheckGuide } from "@/lib/w2PaycheckRecMethod";

describe("stable results while saved records refresh", () => {
  const ready = resolveInputReadiness([{ isLoading: false }]);
  const refreshing = resolveInputReadiness([{ isFetching: true }]);
  const failed = resolveInputReadiness([{ isError: true, isFetching: true }]);

  it("keeps the last fully loaded value until every request has returned", () => {
    const hold = createSettledHold<{ tax: number }>();
    expect(hold("2026", { tax: 100 }, ready)).toEqual({ tax: 100 });
    // Half-refreshed inputs produce a different interim value: not shown.
    expect(hold("2026", { tax: 250 }, refreshing)).toEqual({ tax: 100 });
    expect(hold("2026", { tax: 180 }, ready)).toEqual({ tax: 180 });
  });

  it("never answers a failed request from older data", () => {
    const hold = createSettledHold<{ tax: number }>();
    hold("2026", { tax: 100 }, ready);
    expect(hold("2026", null, failed)).toBeNull();
    expect(hold("2026", { tax: 300 }, refreshing)).toEqual({ tax: 300 });
  });

  it("keeps years and edited records apart", () => {
    const hold = createSettledHold<{ tax: number }>();
    hold("2026|", { tax: 100 }, ready);
    expect(hold("2027|", { tax: 7 }, refreshing)).toEqual({ tax: 7 });
  });
});

describe("per-entry recommendation readiness", () => {
  const base = { estimateLoading: false, estimateFailed: false, settingsLoading: false, settingsFailed: false, quarterStatus: "ready" as const };
  it("a failed request is unavailable, even while something else is loading", () => {
    expect(resolveRecommendationStatus({ ...base, estimateFailed: true, settingsLoading: true })).toBe("unavailable");
    expect(resolveRecommendationStatus({ ...base, quarterStatus: "unavailable" })).toBe("unavailable");
    expect(resolveRecommendationStatus({ ...base, settingsFailed: true })).toBe("unavailable");
  });
  it("is calculating until every input has loaded, then ready", () => {
    expect(resolveRecommendationStatus({ ...base, quarterStatus: "calculating" })).toBe("calculating");
    expect(resolveRecommendationStatus(base)).toBe("ready");
  });
  it("an edit keeps the saved recommendation when none could be calculated", () => {
    expect(recommendationSnapshotFields(null, { keepSaved: true })).toEqual({});
    expect(recommendationSnapshotFields(null, { keepSaved: false })).toMatchObject({ dynamic_tax_recommendation: 0 });
  });
  it("quarterly catch-up reaches only entries dated in the quarter's own tax year", () => {
    expect(catchUpAppliesToEntryYear(2026, 2026)).toBe(true);
    expect(catchUpAppliesToEntryYear(2027, 2026)).toBe(false);
  });
});

describe("business reserve when federal business tax is funded through payroll", () => {
  const settings = {
    withholdingMethod: "flat_estimate", manualEffectiveTaxRate: 23.51,
    businessStateTaxEnabled: false, businessStateTaxRate: 0, businessStateTaxBase: "gross",
    businessStateTaxApplicationMode: "all_business",
  };
  const event = {
    estimate: null, incomeType: "1099", incomeBucket: "business" as const, grossIncome: 10000,
    isSelfEmploymentTaxable: false, includeSETaxInRecommendation: false, applyBusinessStateTax: true,
  };
  const elected = { ...settings, fundBusinessTaxThroughPayroll: true };

  it("election off: the $10,000 receipt keeps its $2,351 reserve", () => {
    const r = computeCanonicalEventRecommendation({ ...event, taxSettings: settings })!;
    expect(r.recommendedWithholding).toBe(2351);
    expect(r.historicalShortfall).toBe(2351);
  });

  it("election on, no state tax: $0 reserve for a new receipt and no fallback shortfall", () => {
    const r = computeCanonicalEventRecommendation({ ...event, taxSettings: elected })!;
    expect(r.fundedThroughPayroll).toBe(2351);
    expect(r.recommendedWithholding).toBe(0);
    expect(r.historicalShortfall).toBe(0);
    expect(r.rateBreakdown.rate).toBe(23.51); // saved manual rate untouched
  });

  it("election on: an already-received receipt carries no federal shortfall either", () => {
    const r = computeCanonicalEventRecommendation({ ...event, isFutureOpportunity: false, taxSettings: elected })!;
    expect(r.recommendedWithholding).toBe(0);
    expect(r.historicalShortfall).toBe(0);
  });

  it("election on: the quarterly catch-up does not bring the federal tax back", () => {
    const r = computeCanonicalEventRecommendation({ ...event, catchUpAmount: 900, taxSettings: elected })!;
    expect(r.catchUpApplied).toBe(0);
    expect(r.recommendedWithholding).toBe(0);
    const off = computeCanonicalEventRecommendation({ ...event, catchUpAmount: 900, taxSettings: settings })!;
    expect(off.catchUpApplied).toBe(900);
  });

  it("election on: the state business reserve is kept", () => {
    const withState = { ...elected, businessStateTaxEnabled: true, businessStateTaxRate: 1.5 };
    const r = computeCanonicalEventRecommendation({ ...event, taxSettings: withState })!;
    expect(r.recommendedWithholding).toBe(150);
    expect(r.historicalShortfall).toBe(150);
    const past = computeCanonicalEventRecommendation({ ...event, isFutureOpportunity: false, taxSettings: withState })!;
    expect(past.historicalShortfall).toBe(150);
  });
});

describe("planned paychecks awaiting a record", () => {
  it("separates future, received, awaiting, completed and out-of-year paychecks", () => {
    const at = (matchStatus: string, date = "2026-12-18", isSkipped = false) => classifyPlannerOccurrence({ date, matchStatus, isSkipped }, 2026);
    expect(at("active")).toBe("future");
    expect(at("suggested")).toBe("received_unconfirmed");
    expect(at("past_due")).toBe("awaiting_record");
    expect(at("matched")).toBe("completed");
    expect(at("converted")).toBe("completed");
    expect(at("skipped", "2026-12-18", true)).toBe("skipped");
    expect(at("active", "2027-01-02")).toBe("outside_year");
  });

  const args = {
    override: null, plannerGross: 0, hasPlannerStream: true, plannerPaychecks: 0,
    lastPaycheckDate: "2026-11-27", hasSavedFrequency: true,
    fromLastPaycheckDate: () => 2, fromFrequency: () => 3,
  };

  it("an employer with only unrecorded past paychecks is not a verified zero and gains no invented paychecks", () => {
    const r = resolveRemainingPaychecks({ ...args, awaitingRecordPaychecks: 1 });
    expect(r).toMatchObject({ value: 0, verifiedZero: false, awaitingRecordOnly: true, calculatedSource: "planner" });
  });

  it("an employer with genuinely nothing left stays a verified zero", () => {
    const r = resolveRemainingPaychecks({ ...args, awaitingRecordPaychecks: 0 });
    expect(r).toMatchObject({ value: 0, verifiedZero: true, awaitingRecordOnly: false });
  });

  it("future paychecks are counted on their own; unrecorded past ones are never added to them", () => {
    const r = resolveRemainingPaychecks({ ...args, plannerPaychecks: 2, plannerGross: 8000, awaitingRecordPaychecks: 1 });
    expect(r).toMatchObject({ value: 2, verifiedZero: false, awaitingRecordOnly: false });
  });

  it("the Income guide says the employer is waiting on records, not out of paychecks", () => {
    const guide = resolveW2PaycheckGuide({
      method: "annual_w4", isW2: true, status: "ready", signedAnnualGap: 1200, employerName: "Optum",
      allocations: [], rows: [{ company: "Optum", remainingPaychecks: 0, awaitingRecordPaychecks: 2 }],
      normalize: (n) => n.toLowerCase(),
    });
    expect(guide).toEqual({ kind: "no_paychecks", employer: "Optum", awaitingRecordPaychecks: 2 });
  });
});
