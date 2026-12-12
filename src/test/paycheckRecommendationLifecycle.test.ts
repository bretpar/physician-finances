/**
 * Paycheck recommendation lifecycle and funding corrections. Each test pins
 * one confirmed defect; fixtures are small on purpose.
 */
import { describe, it, expect } from "vitest";
import { addDays, format } from "date-fns";
import { generateProjectedPaychecks, type ProjectedIncomeStream } from "@/hooks/useProjectedIncome";
import { projectWithReplacementScope, scopePlannerMatchingForReplacement } from "@/lib/taxRecommendationContext";
import { buildReminderComparison, resolveEventPayrollFunding } from "@/lib/incomeRecommendationSurface";
import { computeCanonicalEventRecommendation, ALLOCATION_BUCKETS } from "@/lib/canonicalEventRecommendation";
import { recommendationSnapshotFields, isUnavailableRecommendationSnapshot } from "@/hooks/useIncomeRecommendation";
import { deriveBaselineQuarterTarget } from "@/lib/catchUpRecommendation";
import { resolveW2PaycheckGuide } from "@/lib/w2PaycheckRecMethod";
import { buildFederalFundingPlan, payrollWithholdingCapacity } from "@/lib/sourceFundingPlan";

const iso = (offsetDays: number) => format(addDays(new Date(), offsetDays), "yyyy-MM-dd");
const makeStream = (id: string, date: string): ProjectedIncomeStream => ({
  id, company: "Clinic", company_type: "w2", source_id: "co-1", pay_frequency: "single", start_date: date, end_date: null,
  paycheck_amount: 10000, taxes_withheld: 0, retirement_401k: 0, employer_retirement_contribution: 0, pre_tax_deductions: 0,
  healthcare_deduction: 0, hsa_contribution: 0, state_withholding: 0, federal_withholding: 0, ss_withholding: 0,
  medicare_withholding: 0, additional_tax_reserve: 0, is_active: true, include_in_tax: true, notes: "", custom_interval_days: null,
} as ProjectedIncomeStream);
const entry = (id: string, date: string) => ({
  id, income_date: date, paycheck_amount: 10000, company: "Clinic", source_id: "co-1", income_type: "w2", status: "received",
});

describe("1. an edited paycheck keeps its planned occurrence in its own pricing forecast", () => {
  const today = iso(0);
  const yesterday = iso(-1);
  const year = Number(today.slice(0, 4));
  const run = (streams: ProjectedIncomeStream[], entries: any[], conversions: any[], editedId: string | null) =>
    projectWithReplacementScope(
      { incomeEntries: entries, transactions: [] as Array<{ id: string }>, plannerConversions: conversions },
      editedId,
      (m) => generateProjectedPaychecks(streams, [], m.incomeEntries as any, [], m.plannerConversions as any, m.transactions as any, undefined, null, undefined, undefined, year),
    );
  const forecastGross = (ps: Array<{ matchStatus: string; grossAmount: number }>) =>
    ps.filter((p) => p.matchStatus === "active").reduce((s, p) => s + p.grossAmount, 0);

  it("preview (not yet saved) and reopen (saved, being edited) see the same forecast income", () => {
    const streams = [makeStream("s1", today)];
    const preview = run(streams, [], [], null);
    const afterSave = run(streams, [entry("e1", today)], [], null);
    const reopened = run(streams, [entry("e1", today)], [], "e1");
    expect(forecastGross(preview)).toBe(10000);
    // Saved: the occurrence is held by the record, which is counted as actual income instead.
    expect(forecastGross(afterSave)).toBe(0);
    // Reopened: the record is replaced by the draft, so the occurrence carries the income again.
    expect(forecastGross(reopened)).toBe(10000);
  });

  it("stays the same when the paycheck is reopened after its date has passed", () => {
    if (yesterday.slice(0, 4) !== today.slice(0, 4)) return;
    const streams = [makeStream("s1", yesterday)];
    expect(run(streams, [entry("e1", yesterday)], [], "e1")[0].matchStatus).toBe("active");
    // An overdue occurrence nobody recorded is still not forecast income.
    expect(run(streams, [], [], "e1")[0].matchStatus).toBe("past_due");
  });

  it("releases a converted occurrence only for the record that owns it", () => {
    const streams = [makeStream("s1", today), makeStream("s2", today)];
    const conversions = [
      { stream_id: "s1", bonus_event_id: null, occurrence_date: today, status: "converted", income_entry_id: "e1", transaction_id: null },
      { stream_id: "s2", bonus_event_id: null, occurrence_date: today, status: "converted", income_entry_id: "e2", transaction_id: null },
    ];
    const entries = [entry("e1", today), entry("e2", today)];
    const reopened = run(streams, entries, conversions, "e1");
    expect(reopened.find((p) => p.streamId === "s1")!.matchStatus).toBe("active");
    expect(reopened.find((p) => p.streamId === "s2")!.matchStatus).toBe("converted");
    expect(forecastGross(reopened)).toBe(10000); // never both paychecks
  });

  it("scopes entries, transactions and conversions by the same identity", () => {
    const scoped = scopePlannerMatchingForReplacement(
      {
        incomeEntries: [{ id: "mirror", linked_transaction_id: "tx1" }, { id: "other", linked_transaction_id: "tx2" }],
        transactions: [{ id: "tx1" }, { id: "tx2" }],
        plannerConversions: [{ income_entry_id: "mirror", transaction_id: null }, { income_entry_id: null, transaction_id: "tx2" }],
      },
      "tx1",
    );
    expect(scoped.incomeEntries.map((e) => e.id)).toEqual(["other"]);
    expect(scoped.transactions.map((t) => t.id)).toEqual(["tx2"]);
    expect(scoped.plannerConversions).toEqual([{ income_entry_id: null, transaction_id: "tx2" }]);
  });
});

describe("2. the after-save reminder asks for what the preview and saved recommendation asked for", () => {
  const settings = {
    withholdingMethod: "flat_estimate", manualEffectiveTaxRate: 23.51,
    businessStateTaxEnabled: false, businessStateTaxRate: 0, businessStateTaxBase: "gross",
    businessStateTaxApplicationMode: "all_business",
  };
  const event = {
    estimate: null, incomeType: "1099", incomeBucket: "business" as const, grossIncome: 10000,
    isSelfEmploymentTaxable: false, includeSETaxInRecommendation: false, applyBusinessStateTax: true,
  };
  const remind = (r: NonNullable<ReturnType<typeof computeCanonicalEventRecommendation>>, reserves = {}) =>
    buildReminderComparison({ ...r, recommendedAdditionalReserve: r.recommendedWithholding }, reserves);

  it("election off: the full $2,351 reserve is still requested", () => {
    const c = remind(computeCanonicalEventRecommendation({ ...event, taxSettings: settings })!);
    expect(c.recommended).toBe(2351);
    expect(c.additionalNeeded).toBe(2351);
  });

  it("a $0 business reserve (federal tax assigned to payroll) produces no reminder", () => {
    const r = computeCanonicalEventRecommendation({ ...event, taxSettings: { ...settings, fundBusinessTaxThroughPayroll: true } })!;
    expect(r.totalSuggestedReserve).toBe(2351); // the old reminder started from this
    const c = remind(r);
    expect(c.recommended).toBe(0);
    expect(c.additionalNeeded).toBe(0);
    expect(c.assignedToPayroll).toBe(2351);
  });

  it("a state-only $150 reserve stays $150, not $2,501", () => {
    const withState = { ...settings, fundBusinessTaxThroughPayroll: true, businessStateTaxEnabled: true, businessStateTaxRate: 1.5 };
    const c = remind(computeCanonicalEventRecommendation({ ...event, taxSettings: withState })!);
    expect(c.recommended).toBe(150);
    expect(c.additionalNeeded).toBe(150);
    expect(remind(computeCanonicalEventRecommendation({ ...event, taxSettings: withState })!, { actualWithholding: 150 }).additionalNeeded).toBe(0);
  });

  it("annual W-4 paycheck mode asks for no separate cash savings", () => {
    const r = computeCanonicalEventRecommendation({
      estimate: null, taxSettings: settings, incomeType: "w2", incomeBucket: "personal", grossIncome: 10000,
      creditedWithholding: 0, w2FundingMethod: "annual_w4",
    })!;
    expect(r.fundedByAnnualW4).toBe(true);
    expect(r.totalSuggestedReserve).toBeGreaterThan(0);
    const c = remind(r);
    expect(c.recommended).toBe(0);
    expect(c.additionalNeeded).toBe(0);
    // Per-paycheck savings mode keeps its ask.
    const target = computeCanonicalEventRecommendation({
      estimate: null, taxSettings: settings, incomeType: "w2", incomeBucket: "personal", grossIncome: 10000,
      creditedWithholding: 1000, w2FundingMethod: "paycheck_target",
    })!;
    expect(remind(target).additionalNeeded).toBe(1351);
    expect(remind(target).recommended).toBe(2351);
  });

  it("already-received income gets no reminder", () => {
    const r = computeCanonicalEventRecommendation({ ...event, isFutureOpportunity: false, taxSettings: settings })!;
    expect(buildReminderComparison({ ...r, recommendedAdditionalReserve: 2351, isFutureOpportunity: false }).recommended).toBe(0);
  });
});

describe("3. a recommendation that could not be calculated is stored as unavailable", () => {
  it("a new record gets the explicit status, never a calculated $0 / on track", () => {
    const fields = recommendationSnapshotFields(null, { keepSaved: false, unavailable: true });
    expect(fields.recommendation_status).toBe("unavailable");
    expect(isUnavailableRecommendationSnapshot(fields)).toBe(true);
  });
  it("an edit keeps the valid snapshot already saved", () => {
    expect(recommendationSnapshotFields(null, { keepSaved: true, unavailable: true })).toEqual({});
  });
  it("a genuinely calculated $0 stays a calculated recommendation", () => {
    const zero = { baseTaxEstimate: 0, dynamicTaxRecommendation: 0, quarterlyAdjustmentAmount: 0, recommendationStatus: "on_track" } as any;
    const fields = recommendationSnapshotFields(zero, { keepSaved: false, unavailable: false });
    expect(fields).toEqual({ base_tax_estimate: 0, dynamic_tax_recommendation: 0, quarterly_adjustment_amount: 0, recommendation_status: "on_track" });
    expect(isUnavailableRecommendationSnapshot(fields)).toBe(false);
  });
  it("compliance ignores rows without a recommendation instead of counting them as followed", () => {
    // Only the calculated row is judged; an unavailable row contributes nothing.
    expect(deriveBaselineQuarterTarget([{ id: "a", recommended: 500, satisfied: 500 }], 500)).toBe(500);
    expect(deriveBaselineQuarterTarget([], 500)).toBe(0);
  });
});

describe("4. the Income guide follows the selected employer's linked record", () => {
  const guide = (over: Record<string, unknown>) =>
    resolveW2PaycheckGuide({
      method: "annual_w4", isW2: true, status: "ready", signedAnnualGap: 4000, employerName: "",
      allocations: [
        { company: "Optum Health", companyId: "co-optum", step4cPerPaycheck: 120, remainingPaychecks: 5 },
        { company: "VA", companyId: "co-va", step4cPerPaycheck: 80, remainingPaychecks: 3 },
      ],
      rows: [
        { company: "Optum Health", companyId: "co-optum", remainingPaychecks: 5 },
        { company: "VA", companyId: "co-va", remainingPaychecks: 3 },
        { company: "Old Clinic", companyId: "co-old", remainingPaychecks: 0 },
      ],
      normalize: (n: string) => n.trim().toLowerCase(),
      ...over,
    } as any)!;

  it("a selected saved employer shows only its own amount, with an empty name field", () => {
    const g = guide({ employerCompanyId: "co-va" });
    expect(g.kind).toBe("single");
    expect((g as any).display.amount).toBe(80);
  });
  it("the linked id wins over a different free-text name", () => {
    expect((guide({ employerCompanyId: "co-optum", employerName: "VA" }) as any).display.amount).toBe(120);
  });
  it("a selected employer with no paychecks left is not replaced by other employers", () => {
    expect(guide({ employerCompanyId: "co-old" })).toMatchObject({ kind: "no_paychecks", employer: "Old Clinic" });
  });
  it("falls back to the selected employer's name when no row carries its id", () => {
    expect((guide({ employerCompanyId: "co-unknown", employerCompanyName: "optum health" }) as any).display.amount).toBe(120);
  });
  it("no employer selected: each employer is listed separately", () => {
    const g = guide({});
    expect(g).toMatchObject({ kind: "by_employer", reason: "none_selected" });
    expect((g as any).employers.map((e: any) => e.perPaycheck)).toEqual([120, 80]);
  });
});

describe("5. tax assigned to payroll is funded only as far as paychecks can carry it", () => {
  const allocation: any = {
    sources: [
      { sourceId: ALLOCATION_BUCKETS.w2, allocatedFederalIncomeTax: 40000 },
      { sourceId: ALLOCATION_BUCKETS.business, allocatedFederalIncomeTax: 15000, allocatedSelfEmploymentTax: 10000 },
      { sourceId: ALLOCATION_BUCKETS.other, allocatedFederalIncomeTax: 0 },
    ],
  };
  const base = {
    allocation, federalIncomeTax: 55000, selfEmploymentTax: 10000, actualFederalWithheld: 20000,
    futureBaselineW2Withholding: 15000, futureCurrentStep4c: 0, federalEstimatedPayments: 0,
    fundBusinessThroughPayroll: true,
  };

  it("zero remaining paychecks and no planned payroll funding: the assigned tax stays unfunded", () => {
    const p = buildFederalFundingPlan({ ...base, futureBaselineW2Withholding: 0, payrollAdditionalCapacity: payrollWithholdingCapacity([{ remainingPaychecks: 0, remainingGross: 0 }], 0.5) });
    expect(p.business.payrollElected).toBe(true);
    expect(p.business.assignedToPayroll).toBe(25000);
    expect(p.business.achievableThroughPayroll).toBe(0);
    expect(p.business.unfunded).toBe(25000);
    expect(p.business.fundedThroughPayroll).toBe(false);
    expect(p.unfundedHouseholdLiability).toBe(25000);
    // Not moved back to reserves (election kept) and not left in the W-4 ask (not double-counted).
    expect(p.business.reserveNeed).toBe(0);
    expect(p.payroll.businessFundedThroughPayroll).toBe(0);
    expect(p.payroll.obligation).toBe(40000);
  });

  it("partial capacity: payroll's own gap comes first, the rest is shown as unfunded", () => {
    // Own gap 40,000 − 20,000 − 15,000 = 5,000. Capacity 12,000 → 7,000 for business.
    const p = buildFederalFundingPlan({ ...base, payrollAdditionalCapacity: 12000 });
    expect(p.business.achievableThroughPayroll).toBe(7000);
    expect(p.business.unfunded).toBe(18000);
    expect(p.payroll.remainingGap).toBe(12000);
    expect(p.payroll.remainingGap + p.business.unfunded).toBe(30000);
  });

  it("enough capacity: fully funded through payroll, as before", () => {
    const p = buildFederalFundingPlan({ ...base, payrollAdditionalCapacity: 60000 });
    expect(p.business.unfunded).toBe(0);
    expect(p.business.fundedThroughPayroll).toBe(true);
    expect(p.payroll.remainingGap).toBe(30000);
    expect(p.business.coveredByPlannedWithholding).toBe(0);
  });

  it("election off is unchanged and never reads as funded through payroll", () => {
    const p = buildFederalFundingPlan({ ...base, fundBusinessThroughPayroll: false, payrollAdditionalCapacity: 0 });
    expect(p.business.assignedToPayroll).toBe(0);
    expect(p.business.fundedThroughPayroll).toBe(false);
    expect(p.business.unfunded).toBe(25000);
    expect(p.payroll.remainingGap).toBe(5000);
  });

  it("capacity counts only employers with a paycheck left, up to the practical share of pay", () => {
    expect(payrollWithholdingCapacity([
      { remainingPaychecks: 4, remainingGross: 40000, expectedNormalWithholding: 8000 },
      { remainingPaychecks: 0, remainingGross: 90000, expectedNormalWithholding: 0 },
    ], 0.5)).toBe(12000);
  });

  it("one business receipt reports its unfunded share without adding it to the reserve", () => {
    expect(resolveEventPayrollFunding(2351, { assignedToPayroll: 25000, achievableThroughPayroll: 0 })).toEqual({ assigned: 2351, achievable: 0, unfunded: 2351 });
    expect(resolveEventPayrollFunding(2351, { assignedToPayroll: 25000, achievableThroughPayroll: 25000 }).unfunded).toBe(0);
    expect(resolveEventPayrollFunding(1000, { assignedToPayroll: 20000, achievableThroughPayroll: 5000 })).toEqual({ assigned: 1000, achievable: 250, unfunded: 750 });
    expect(resolveEventPayrollFunding(2351, null).unfunded).toBe(0);
  });
});
