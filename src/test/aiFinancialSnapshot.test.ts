/**
 * Developer-only "Export for AI Analysis" snapshot. One representative
 * made-up household: married filing jointly, two W-2 employers for the
 * taxpayer, one for the spouse, one Schedule C business. Every snapshot
 * figure must equal the canonical output it was read from.
 */
import { describe, expect, it } from "vitest";
import { calculateFullEstimate } from "@/lib/taxEngine";
import { reconcileAnnualPayrollTax } from "@/lib/annualPayrollTax";
import { computeEmployeeDeferralExclusion, employeeDeferralExclusionLimits } from "@/lib/employeeDeferralExclusion";
import { computeRetirementOpportunity } from "@/lib/retirementOpportunityEngine";
import { buildReportsTaxSummary, buildRecordedEstimatedPayments } from "@/lib/reportsDataset";
import { summarizeTaxReserves } from "@/lib/taxReserves";
import {
  AI_SNAPSHOT_SCHEMA_NAME, AI_SNAPSHOT_SCHEMA_VERSION, aiSnapshotBlockReason, aiSnapshotFilename, buildAiFinancialSnapshot, buildSnapshotEmployerIncome,
  type AiFinancialSnapshotArgs,
} from "@/lib/aiFinancialSnapshot";

const r2 = (n: number) => Math.round(n * 100) / 100;
const CLINIC_A = "11111111-aaaa-4aaa-8aaa-111111111111", CLINIC_B = "22222222-bbbb-4bbb-8bbb-222222222222";
const SCHOOL = "33333333-cccc-4ccc-8ccc-333333333333", LOCUMS = "44444444-dddd-4ddd-8ddd-444444444444";

const engine = (over: Partial<Parameters<typeof calculateFullEstimate>[0]> = {}) => calculateFullEstimate({
  totalIncome: 440_000, w2Income: 360_000, seIncome: 80_000, preTaxDeductions: 0, retirement401k: 20_000,
  businessDeductions: 0, mileageDeduction: 0, taxesWithheld: 62_000, filingStatus: "married_filing_jointly", lastYearTax: 0, taxYear: 2026,
  excessSocialSecurityCredit: 1_240, additionalTaxPaid: 9_000,
  ...over,
});
const actual = engine();
const pace = engine({ totalIncome: 520_000, w2Income: 420_000, seIncome: 100_000 });
const forecast = engine({ totalIncome: 560_000, w2Income: 450_000, seIncome: 110_000, taxesWithheld: 78_000 });

const payroll = (planned: boolean) => reconcileAnnualPayrollTax({
  taxYear: 2026, filingStatus: "married_filing_jointly",
  employers: [
    { key: CLINIC_A, name: "Harborview Clinic", taxpayer: "primary", actualWages: 150_000, actualSocialSecurityWithheld: 9_300, actualEmployeeDeferrals: 12_000 },
    { key: CLINIC_B, name: "Cascade Hospital", taxpayer: "primary", actualWages: 120_000, actualSocialSecurityWithheld: 7_440, actualEmployeeDeferrals: 8_000 },
    { key: SCHOOL, name: "Lakeside Schools", taxpayer: "spouse", actualWages: 90_000, actualSocialSecurityWithheld: 5_580 },
  ],
  paychecks: planned ? [{ date: "2026-12-30", employerKey: SCHOOL, ficaWages: 7_500, employeeDeferral: 500 }] : [],
});
const payrollActual = payroll(false), payrollForecast = payroll(true);
const deferrals = (planned: boolean) => computeEmployeeDeferralExclusion({ limit: employeeDeferralExclusionLimits(2026),
  confirmed: { primary: 20_000, spouse: 0 }, planned: { primary: 0, spouse: planned ? 500 : 0 } });

const payments = buildRecordedEstimatedPayments([
  { amount: 5_000, payment_date: "2026-04-10", applied_tax_year: 2026, applied_quarter: "Q1", jurisdiction: "federal" },
  { amount: 4_000, payment_date: "2026-06-12", applied_tax_year: 2026, applied_quarter: "Q2", jurisdiction: "federal" },
], 2026, "2026-12-21");
const reserves = summarizeTaxReserves([{ savedFromBusinessTransactions: 3_000, savedFromIncomeReserves: 500, savedFromInvestments: 0, manualTaxSavings: 1_000, rawSavedThisQuarter: 4_500, savedThisQuarter: 2_500 }]);
const taxSummary = buildReportsTaxSummary({ estimate: actual, paymentsMade: payments.total, paymentsByJurisdiction: payments.byJurisdiction, reserveSaved: reserves.gross, reserveAvailable: reserves.available });

const group = (gross: number, expenses: number) => ({
  grossReceipts: gross, categories: [{ id: "supplies", label: "Supplies", amount: expenses, deductible: expenses, adjustment: 0, review: 0 }],
  totalExpenses: expenses, deductibleExpenses: expenses, adjustmentExpenses: 0, reviewExpenses: 0, netProfit: gross - expenses,
  taxAdjustedProfit: gross - expenses, netProfitDeductibleOnly: gross - expenses, reconciliation: [], mileage: 0, homeOffice: 0,
});
const empty = group(0, 0);

const args = (over: Partial<AiFinancialSnapshotArgs> = {}): AiFinancialSnapshotArgs => ({
  generatedAt: "2026-12-22T01:00:00.000Z", taxYear: 2026, cutoff: "2026-12-21", yearPosition: "current", rulesSupported: true,
  filingStatus: "married_filing_jointly",
  actualEstimate: actual, currentPaceEstimate: pace, forecastEstimate: forecast,
  income: { w2: 360_000, income1099: 92_000, k1: 0, k1Active: 0, k1Passive: 0, investment: 1_500, interest: 300, dividend: 700, ordinaryLosses: 0, total: 454_500 },
  investments: { shortTerm: 500, longTerm: 1_000, interest: 300, dividends: 700, qualifiedDividends: 600, capitalLossDeduction: 0, capitalLossCarryforward: 0, warnings: [] },
  dataset: {
    scheduleC: group(92_000, 12_000), k1Active: empty,
    worksheets: [{ ...group(92_000, 12_000), entity: "Parker Locums LLC", companyId: LOCUMS, kind: "schedule_c", type: "1099 / Schedule C", flags: [] }],
    passiveK1Rows: [{ entity: "Evergreen Surgical Partners", income: 2_400 }],
    pendingReview: { count: 0, amount: 0 }, refundsNeedingReview: { count: 0, amount: 0 },
    notes: ["Parker Locums LLC: equipment purchases may need review."],
  },
  deductions: { hsa: 8_300, hsaDeductible: 8_300, hsaExcess: 0, hsaLimit: 8_750, healthcare: 6_000, ownerLevelTotal: 14_300, payrollHealthPremiums: 4_800, mileage: 0, homeOffice: 0 },
  retirement: {
    lines: [{ earner: "taxpayer", earnerLabel: "Taxpayer", side: "employee", label: "1099 standalone employee contributions — Fidelity Solo 401k ****1234", treatment: "Pre-tax", amount: 5_000 }],
    employeeTotal: 25_000, employeeRothTotal: 3_000, employeePretaxTotal: 22_000, employerTotal: 9_000, iraTotal: 0,
    pension: { employee: 2_200, employer: 0, employeeInSummaries: 0, employerInSummaries: 0 }, reviewTotal: 0, total: 34_000,
    byEarner: [{ earner: "taxpayer", earnerLabel: "Taxpayer", employee: 25_000, employer: 9_000, ira: 0 }],
    possibleDuplicateAmount: 0, standaloneEmployee: { recorded: 5_000, scheduleDerived: 0, possibleDuplicate: 0 },
    notes: ["Harborview Clinic match estimated."],
  },
  taxSummary, recordedPayments: payments, reserves,
  quarters: [
    { quarter: "Q1", recommended: 0, paid: 5_000, federalWithheld: 15_500 },
    { quarter: "Q2", recommended: 0, paid: 4_000, federalWithheld: 15_500 },
    { quarter: "Q3", recommended: 1_200, paid: 0, federalWithheld: 15_500 },
    { quarter: "Q4", recommended: 3_400, paid: 0, federalWithheld: 15_500 },
  ],
  payrollActual, payrollForecast,
  employerIncome: {
    recorded: payrollActual.employers.map((e) => ({ key: e.key, taxpayer: e.taxpayer, wages: e.wages })),
    forecast: payrollForecast.employers.map((e) => ({ key: e.key, taxpayer: e.taxpayer, wages: e.wages })),
  },
  employeeDeferrals: { actual: deferrals(false), forecast: deferrals(true) },
  companyRoles: new Map([[CLINIC_A, "primary"], [CLINIC_B, "primary"], [SCHOOL, "spouse"], [LOCUMS, "primary"]]),
  ...over,
});
const snap = buildAiFinancialSnapshot(args());

describe("snapshot header", () => {
  it("is versioned and names its year, generation date and filing status", () => {
    expect(snap.schema).toEqual({ name: AI_SNAPSHOT_SCHEMA_NAME, version: AI_SNAPSHOT_SCHEMA_VERSION });
    expect(snap).toMatchObject({ tax_year: 2026, generated_at: "2026-12-22T01:00:00.000Z", filing_status: "married_filing_jointly", scope: "household" });
    expect(aiSnapshotFilename(2026, snap.generated_at)).toBe("paycheckmd-financial-snapshot-2026-v1-2026-12-22.json");
  });
});

describe("numerical parity with the canonical calculations", () => {
  it.each([["actual", actual], ["current_pace", pace], ["forecast", forecast]] as const)("%s estimate equals the engine output", (key, est) => {
    const s = snap.estimates[key];
    expect(s.status).toBe("available");
    expect(s.agi).toBe(r2(est.agi));
    expect(s.taxable_income).toBe(r2(est.taxableIncome));
    expect(s.deductions).toMatchObject({ type: est.deductionType, applied: r2(est.deductionApplied), qbi: r2(est.qbiDeduction) });
    expect(s.income).toMatchObject({ total: r2(est.totalIncome), w2_wages: r2(est.w2Income), business_net_profit: r2(est.netBusinessProfit) });
    expect(s.tax_liabilities).toMatchObject({
      federal_income_tax: r2(est.federalTax), self_employment_tax: r2(est.seTax.total), net_investment_income_tax: r2(est.niit),
      total_net_of_credited_state_withholding: r2(est.totalTaxLiability),
    });
    expect(s.withholding_and_credits).toMatchObject({ federal_withheld: r2(est.federalWithheld), excess_social_security_credit: 1_240 });
    expect(s.remaining_liability).toBe(r2(est.remainingLiability));
  });

  it("the recorded tax summary is the Reports summary, figure for figure", () => {
    expect(snap.tax_summary_recorded).toMatchObject({
      gross_liability: taxSummary.totalLiability, federal_income_tax: taxSummary.federal, self_employment_tax: taxSummary.selfEmployment,
      state_gross: taxSummary.state, federal_withheld: taxSummary.federalWithheld, withholding_credited: taxSummary.withheld,
      remaining_after_withholding_credits_and_payments: taxSummary.remaining,
    });
    // Estimated payments are subtracted once: the engine already did it.
    expect(snap.tax_summary_recorded.remaining_after_withholding_credits_and_payments).toBe(r2(Math.max(0, actual.remainingLiability)));
  });

  it("estimated payments and reserves stay separate and match their sources", () => {
    expect(snap.estimated_payments).toMatchObject({ total: 9_000, count: 2, by_quarter: { Q1: 5_000, Q2: 4_000, Q3: 0, Q4: 0 }, by_jurisdiction: { federal: 9_000, state: 0, unclassified: 0 } });
    expect(snap.tax_reserves).toEqual({ recorded: 4_500, used_for_estimated_payments: 2_000, available: 2_500, sources: { business_payments: 3_000, income_reserves: 500, investments: 0, manual: 1_000 } });
    expect(snap.recommendations.additional_reserve_funding_needed).toBe(taxSummary.fundingGap);
    expect(snap.recommendations.quarterly_estimated_payments[3]).toEqual({ quarter: "Q4", recommended_payment: 3_400, estimated_payments_recorded: 0, federal_withholding_applied: 15_500 });
  });

  it("income, business and retirement figures are the report's", () => {
    expect(snap.income_recorded).toMatchObject({ w2_wages: 360_000, income_1099: 92_000, total: 454_500, interest: 300, dividends: 700 });
    expect(snap.business_recorded.schedule_c).toMatchObject({ gross_receipts: 92_000, total_expenses: 12_000, net_profit: 80_000 });
    expect(snap.retirement).toMatchObject({ employee_total: 25_000, employee_pre_tax: 22_000, employee_roth: 3_000, employer_total: 9_000, total: 34_000, mandatory_pension: { employee: 2_200, employer: 0 } });
  });
});

describe("breakdowns by employer, business and taxpayer", () => {
  it("employers are anonymized, keep their taxpayer and their payroll figures", () => {
    const rows = snap.employers.recorded!.employers;
    expect(rows.map((e) => [e.id, e.taxpayer, e.wages])).toEqual([["employer_1", "taxpayer", 150_000], ["employer_2", "taxpayer", 120_000], ["employer_3", "spouse", 90_000]]);
    const primary = payrollActual.taxpayers.find((p) => p.taxpayer === "primary")!;
    expect(snap.employers.recorded!.taxpayers.find((p) => p.taxpayer === "taxpayer")).toMatchObject({
      employer_count: 2, social_security_withheld: r2(primary.socialSecurityWithheld), excess_social_security_credit: r2(primary.actualExcessSocialSecurityCredit),
    });
    // The same employer keeps one id in the forecast.
    expect(snap.employers.forecast!.employers.find((e) => e.taxpayer === "spouse")).toMatchObject({ id: "employer_3", wages: 97_500 });
  });

  it("businesses are anonymized with their owner", () => {
    expect(snap.business_recorded.by_business).toEqual([expect.objectContaining({ id: "business_1", kind: "schedule_c", owner: "taxpayer", gross_receipts: 92_000, net_profit: 80_000 })]);
    expect(snap.business_recorded.passive_k1).toEqual([{ id: "passive_k1_1", income: 2_400 }]);
  });

  it("remaining employee deferral room uses the canonical contribution scope, per person", () => {
    const primary = payrollActual.taxpayers.find((p) => p.taxpayer === "primary")!;
    expect(snap.retirement.remaining_capacity.employee_deferral.recorded!.find((p) => p.taxpayer === "taxpayer")).toEqual({
      taxpayer: "taxpayer", annual_limit: primary.employeeDeferralLimit, contributed: 20_000, remaining: primary.employeeDeferralRemainingCapacity, over_limit: 0,
    });
    const spouse = payrollForecast.taxpayers.find((p) => p.taxpayer === "spouse")!;
    expect(snap.retirement.remaining_capacity.employee_deferral.forecast!.find((p) => p.taxpayer === "spouse")).toMatchObject({ contributed: 500, remaining: spouse.employeeDeferralRemainingCapacity });
  });
});

describe("export mapping corrections — representative household", () => {
  const companies = [{ id: CLINIC_A, name: "Private clinic", employeeRole: "primary" }, { id: SCHOOL, name: "Private school", employeeRole: "spouse" }];
  const selection = {
    businessIncomeTransactions: [], linkedEnrichmentEntries: [],
    personalEntries: [
      { id: "paycheck_a", source_id: CLINIC_A, income_type: "w2", paycheck_amount: 200_000 },
      { id: "paycheck_b", source_id: SCHOOL, income_type: "w2", paycheck_amount: 35_889.20 },
      { id: "interest", income_type: "interest", paycheck_amount: 12_007.20 },
    ],
    projectedPaychecks: [
      { streamSourceId: CLINIC_A, streamCompanyType: "w2", matchStatus: "active", grossAmount: 10_000 },
      { streamSourceId: CLINIC_A, streamCompanyType: "w2", matchStatus: "converted", grossAmount: 12_007.20 },
      { streamSourceId: SCHOOL, streamCompanyType: "w2", matchStatus: "skipped", grossAmount: 1_000 },
    ] as any[],
  };
  it("selected employer gross equals actual W-2 income; forecast adds active planned W-2 only", () => {
    const recorded = buildSnapshotEmployerIncome(selection, [], companies, false)!;
    const forecast = buildSnapshotEmployerIncome(selection, [], companies, true)!;
    expect(r2(recorded.reduce((sum, e) => sum + e.wages, 0))).toBe(235_889.20);
    expect(r2(forecast.reduce((sum, e) => sum + e.wages, 0))).toBe(245_889.20);
    const payroll = reconcileAnnualPayrollTax({ taxYear: 2026, filingStatus: "married_filing_jointly", paychecks: [], employers: recorded.map((e) => ({ ...e, actualWages: e.wages - 1_000 })) });
    const s = buildAiFinancialSnapshot(args({
      actualEstimate: engine({ w2Income: 235_889.20 }), forecastEstimate: engine({ w2Income: 245_889.20 }),
      payrollActual: payroll, payrollForecast: payroll, employerIncome: { recorded, forecast },
    }));
    expect(s.employers.recorded!.reconciliation).toEqual({ employer_gross_wages: 235_889.20, engine_w2_income: 235_889.20, unattributed_engine_w2_income: 0 });
    expect(s.employers.forecast!.reconciliation.employer_gross_wages).toBe(245_889.20);
    expect(s.employers.recorded!.employers[0]).toMatchObject({ wages: 200_000, fica_wages: 199_000 });
    expect(s.employers.recorded!.wage_definitions.fica_wages).toContain("section_125");
    expect(JSON.stringify(s)).not.toContain("Private");
  });
  it("capacity counts taxpayer $15,086.64 and spouse $1,535.78, matching Retirement Planner", () => {
    const actual = computeEmployeeDeferralExclusion({ limit: employeeDeferralExclusionLimits(2026),
      confirmed: { primary: 14_086.64, spouse: 1_535.78 }, standalone: { primary: 500, spouse: 0 }, roth: { primary: 500, spouse: 0 } });
    const forecast = computeEmployeeDeferralExclusion({ limit: employeeDeferralExclusionLimits(2026),
      confirmed: actual.confirmed, standalone: actual.standalone, roth: actual.roth, planned: { primary: 1_000, spouse: 200 } });
    const planner = computeRetirementOpportunity({ taxYear: 2026, plans: [
      { companyName: "", planKind: "401k", entityKind: "w2", earner: "primary", employeeContribution: 15_086.64, employerContribution: 0 },
      { companyName: "", planKind: "401k", entityKind: "w2", earner: "spouse", employeeContribution: 1_535.78, employerContribution: 0 },
    ] });
    const s = buildAiFinancialSnapshot(args({ employeeDeferrals: { actual, forecast } }));
    expect(s.retirement.remaining_capacity.employee_deferral.recorded).toEqual([
      { taxpayer: "taxpayer", annual_limit: planner.employee402g.limit, contributed: 15_086.64, remaining: r2(planner.employee402g.remaining), over_limit: 0 },
      { taxpayer: "spouse", annual_limit: planner.spouseEmployee402g!.limit, contributed: 1_535.78, remaining: r2(planner.spouseEmployee402g!.remaining), over_limit: 0 },
    ]);
    expect(s.retirement.remaining_capacity.employee_deferral.forecast![0].contributed).toBe(16_086.64);
    expect(buildAiFinancialSnapshot(args({ employeeDeferrals: null })).retirement.remaining_capacity.employee_deferral.recorded).toBeNull();
    expect(buildAiFinancialSnapshot(args({ rulesSupported: false })).retirement.remaining_capacity.employee_deferral.recorded).toBeNull();
  });
  it("discloses an engine income amount not attributable to selected employer records", () => {
    const s = buildAiFinancialSnapshot(args({ employerIncome: { recorded: [], forecast: [] } }));
    expect(s.employers.recorded!.reconciliation.unattributed_engine_w2_income).toBe(actual.w2Income);
    expect(s.data_quality.incomplete).toContainEqual({ path: "employers.recorded.reconciliation", reason: "engine_w2_income_not_fully_attributed_to_selected_employer_records" });
  });
  it("does not mislabel planned payroll reconciliation amounts as recorded FICA or Medicare", () => {
    const s = buildAiFinancialSnapshot(args({ payrollActual: payrollForecast }));
    expect(s.employers.recorded!.employers[0].fica_wages).toBeNull();
    expect(s.employers.recorded!.employers[0].medicare_withheld).toBeNull();
    expect(s.data_quality.incomplete.some((i) => i.reason.includes("includes_planned_paychecks"))).toBe(true);
  });
  it("business W-2 uses its selected gross transaction, never the enrichment mirror", () => {
    const business = { ...selection, personalEntries: [], projectedPaychecks: [],
      businessIncomeTransactions: [{ id: "gross", transaction_type: "income", source_id: CLINIC_A, amount: 10_000 }],
      linkedEnrichmentEntries: [{ id: "mirror", source_id: CLINIC_A, income_type: "w2", paycheck_amount: 8_000 }] };
    expect(buildSnapshotEmployerIncome(business, [], [{ ...companies[0], companyType: "w2" }], false)![0].wages).toBe(10_000);
  });
});

describe("privacy", () => {
  it("holds no names, saved ids, account labels or notes", () => {
    const json = JSON.stringify(snap);
    for (const secret of ["Harborview", "Cascade", "Lakeside", "Parker", "Evergreen", "Fidelity", "1234", CLINIC_A, CLINIC_B, SCHOOL, LOCUMS, "equipment purchases", "match estimated"]) {
      expect(json).not.toContain(secret);
    }
  });
});

describe("unavailable values are identified, never written as zero", () => {
  it("a year with no published rules reports each estimate as unavailable", () => {
    const none = buildAiFinancialSnapshot(args({
      rulesSupported: false, actualEstimate: null, currentPaceEstimate: null, forecastEstimate: null, payrollActual: null, payrollForecast: null,
      taxSummary: buildReportsTaxSummary({ estimate: null, paymentsMade: 9_000, paymentsByJurisdiction: payments.byJurisdiction, reserveSaved: 4_500, reserveAvailable: 2_500 }),
      quarters: [{ quarter: "Q1", paid: 5_000 }],
    }));
    expect(none.estimates.actual).toEqual({ status: "unavailable", basis: "recorded_activity_through_period_end", reason: "tax_rules_not_published_for_year" });
    expect(none.tax_summary_recorded).toMatchObject({ available: false, gross_liability: null, federal_withheld: null, remaining_after_withholding_credits_and_payments: null });
    expect(none.employers.recorded).toBeNull();
    expect(none.recommendations.quarterly_estimated_payments[0]).toEqual({ quarter: "Q1", recommended_payment: null, estimated_payments_recorded: 5_000, federal_withholding_applied: null });
    expect(none.recommendations.additional_reserve_funding_needed).toBeNull();
    // Recorded payments and reserves are still real figures.
    expect(none.estimated_payments.total).toBe(9_000);
    const paths = none.data_quality.unavailable.map((u) => u.path);
    expect(paths).toEqual(expect.arrayContaining(["estimates.actual", "estimates.forecast", "tax_summary_recorded.gross_liability", "employers.recorded"]));
  });

  it("a figure the engine did not report is null and listed, and capacity not calculated here is flagged", () => {
    const partial = buildAiFinancialSnapshot(args({ actualEstimate: { ...actual, personalStateTaxGross: undefined } as any }));
    expect(partial.estimates.actual.tax_liabilities!.state_personal_gross).toBeNull();
    expect(partial.data_quality.unavailable).toContainEqual({ path: "estimates.actual.tax_liabilities.state_personal_gross", reason: "not_reported_by_tax_engine" });
    expect(snap.retirement.remaining_capacity.ira).toBeNull();
    expect(snap.data_quality.unavailable).toContainEqual({ path: "retirement.remaining_capacity.ira", reason: "not_calculated_in_reports" });
  });

  it("unclassified payments are reported as incomplete", () => {
    const p = buildRecordedEstimatedPayments([{ amount: 700, payment_date: "2026-04-10", applied_tax_year: 2026, applied_quarter: "Q1" }], 2026, "2026-12-21");
    const s = buildAiFinancialSnapshot(args({ recordedPayments: p }));
    expect(s.estimated_payments.by_jurisdiction.unclassified).toBe(700);
    expect(s.data_quality.incomplete.map((x) => x.path)).toContain("estimated_payments.by_jurisdiction.unclassified");
  });
});

describe("export is blocked until the calculations have settled", () => {
  const ok = { isDeveloper: true, readiness: "ready" as const, refreshing: false, companyFilter: "all" };
  it("allows a developer once everything has loaded", () => expect(aiSnapshotBlockReason(ok)).toBeNull());
  it("blocks everyone else", () => expect(aiSnapshotBlockReason({ ...ok, isDeveloper: false })).toMatch(/Developer/));
  it("blocks while loading or refreshing", () => {
    expect(aiSnapshotBlockReason({ ...ok, readiness: "loading" })).toMatch(/loading/);
    expect(aiSnapshotBlockReason({ ...ok, refreshing: true })).toMatch(/loading/);
  });
  it("blocks after a failed load", () => expect(aiSnapshotBlockReason({ ...ok, readiness: "failed" })).toMatch(/failed/));
  it("blocks a single-company view", () => expect(aiSnapshotBlockReason({ ...ok, companyFilter: "Some Company" })).toMatch(/All Companies/));
});
