/**
 * Developer-only "Export for AI Analysis" snapshot. One representative
 * made-up household: married filing jointly, two W-2 employers for the
 * taxpayer, one for the spouse, one Schedule C business. Every snapshot
 * figure must equal the canonical output it was read from.
 */
import { computeRetirementRoomView } from "@/lib/retirementRoomView";
import { describe, expect, it } from "vitest";
import { calculateFullEstimate } from "@/lib/taxEngine";
import { reconcileAnnualPayrollTax } from "@/lib/annualPayrollTax";
import { buildReportsTaxSummary, buildRecordedEstimatedPayments } from "@/lib/reportsDataset";
import { summarizeTaxReserves } from "@/lib/taxReserves";
import { getProjectedTotals } from "@/hooks/useProjectedIncome";
import {
  AI_SNAPSHOT_SCHEMA_NAME, AI_SNAPSHOT_SCHEMA_VERSION, aiSnapshotBlockReason, aiSnapshotFilename, buildAiFinancialSnapshot, buildSnapshotEmployerIncome, buildSnapshotPlanner, sha256Hex, snapshotCompanyAlias,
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

const HOUSEHOLD = "account-0001";
const SAVED_COMPANIES = [
  { id: CLINIC_A, name: "Harborview Clinic" }, { id: CLINIC_B, name: "Cascade Hospital" }, { id: SCHOOL, name: "Lakeside Schools" },
  { id: LOCUMS, name: "Parker Locums LLC" }, { id: "k1-co", name: "Evergreen Surgical Partners" },
];
const alias = (prefix: string, id: string, household = HOUSEHOLD) => snapshotCompanyAlias(prefix, household, `id:${id}`);
/** The Retirement Planner's own view for one household: recorded money, plus one scheduled paycheck for the taxpayer. */
const room = (primary: number, spouse: number, scheduled: number) => computeRetirementRoomView({
  taxYear: 2026,
  companies: [{ id: CLINIC_A, name: "Harborview Clinic", companyType: "w2", employeeRole: "primary" }, { id: SCHOOL, name: "Lakeside Schools", companyType: "w2", employeeRole: "spouse" }],
  paychecks: [
    { incomeEntryId: "p", companyId: CLINIC_A, employee: primary, employer: 0, wages: 300_000, date: "2026-11-30", scheduled: false },
    { incomeEntryId: "s", companyId: SCHOOL, employee: spouse, employer: 0, wages: 60_000, date: "2026-11-30", scheduled: false },
    { incomeEntryId: "planner:st:2026-12-24", companyId: CLINIC_A, employee: scheduled, employer: 0, wages: 12_000, date: "2026-12-24", scheduled: true },
  ].filter((p) => p.employee > 0),
  standalone: [], ira: { traditionalContributed: 0, rothContributed: 0 }, includeProjection: true,
});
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
  retirementRoom: room(20_000, 500, 1_000),
  companyRoles: new Map([[CLINIC_A, "primary"], [CLINIC_B, "primary"], [SCHOOL, "spouse"], [LOCUMS, "primary"]]),
  companies: SAVED_COMPANIES, householdKey: HOUSEHOLD,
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
    expect(snap.recommendations.quarterly_estimated_payments[3]).toEqual({ quarter: "Q4", recommended_payment: 3_400, estimated_payments_recorded: 0, federal_withholding_applied: 15_500, scheduled_federal_withholding_applied: null });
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
    expect(rows.map((e) => [e.id, e.taxpayer, e.wages])).toEqual([[alias("employer", CLINIC_A), "taxpayer", 150_000], [alias("employer", CLINIC_B), "taxpayer", 120_000], [alias("employer", SCHOOL), "spouse", 90_000]]);
    for (const e of rows) expect(e.id).toMatch(/^employer_[0-9a-f]{10}$/);
    expect(new Set(rows.map((e) => e.id)).size).toBe(3);
    const primary = payrollActual.taxpayers.find((p) => p.taxpayer === "primary")!;
    expect(snap.employers.recorded!.taxpayers.find((p) => p.taxpayer === "taxpayer")).toMatchObject({
      employer_count: 2, social_security_withheld: r2(primary.socialSecurityWithheld), excess_social_security_credit: r2(primary.actualExcessSocialSecurityCredit),
    });
    // The same employer keeps one id in the forecast.
    expect(snap.employers.forecast!.employers.find((e) => e.taxpayer === "spouse")).toMatchObject({ id: alias("employer", SCHOOL), wages: 97_500 });
  });

  it("businesses are anonymized with their owner", () => {
    expect(snap.business_recorded.by_business).toEqual([expect.objectContaining({ id: alias("business", LOCUMS), kind: "schedule_c", owner: "taxpayer", gross_receipts: 92_000, net_profit: 80_000 })]);
    expect(snap.business_recorded.passive_k1).toEqual([{ id: alias("passive_k1", "k1-co"), income: 2_400 }]);
  });

  it("SHA-256 used for the aliases matches the published test vectors", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  });

  it("aliases stay the same across tax years, a company rename and a different record order", () => {
    const ids = (s: ReturnType<typeof buildAiFinancialSnapshot>) => ({
      employers: s.employers.recorded!.employers.map((e) => e.id).sort(),
      forecast: s.employers.forecast!.employers.map((e) => e.id).sort(),
      business: s.business_recorded.by_business.map((b) => b.id).sort(), passive: s.business_recorded.passive_k1.map((k) => k.id),
    });
    const base = args();
    // 2027: every company renamed, employers and businesses arrive in another order, and a second business comes first.
    const renamed = [...SAVED_COMPANIES, { id: "55555555-eeee-4eee-8eee-555555555555", name: "Second" }].map((c) => ({ ...c, name: `${c.name} (renamed)` })).reverse();
    const reorder = (rec: typeof payrollActual) => ({ ...rec, employers: [...rec.employers].reverse() });
    const other = { ...group(10_000, 1_000), entity: "Second", companyId: "55555555-eeee-4eee-8eee-555555555555", kind: "schedule_c", type: "1099 / Schedule C", flags: [] };
    const next = buildAiFinancialSnapshot(args({
      taxYear: 2027, companies: renamed, payrollActual: reorder(payrollActual), payrollForecast: reorder(payrollForecast),
      employerIncome: { recorded: [...base.employerIncome!.recorded!].reverse(), forecast: [...base.employerIncome!.forecast!].reverse() },
      dataset: { ...base.dataset, worksheets: [other as any, ...base.dataset.worksheets], passiveK1Rows: [{ entity: "Evergreen Surgical Partners (renamed)", income: 900 }] },
    }));
    const a = ids(snap), b = ids(next);
    expect(b.employers).toEqual(a.employers);
    expect(b.forecast).toEqual(a.forecast);
    expect(b.business).toEqual(expect.arrayContaining(a.business));
    expect(b.passive).toEqual(a.passive);
    expect(next.data_quality.incomplete.filter((x) => x.path.startsWith("aliases."))).toEqual([]);
  });

  it("aliases are household-specific and expose neither the household nor the company", () => {
    const elsewhere = buildAiFinancialSnapshot(args({ householdKey: "account-0002" }));
    const mine = new Set(snap.employers.recorded!.employers.map((e) => e.id));
    for (const e of elsewhere.employers.recorded!.employers) expect(mine.has(e.id)).toBe(false);
    const json = JSON.stringify(snap);
    for (const hidden of [HOUSEHOLD, CLINIC_A, CLINIC_B, SCHOOL, LOCUMS, CLINIC_A.slice(0, 8), "Harborview", "Cascade", "Lakeside"]) expect(json).not.toContain(hidden);
    expect(snap.aliases).toMatchObject({ stable_across: ["tax_years", "company_renames", "record_order"] });
  });

  it("a record whose company was never saved is aliased from its saved name and flagged", () => {
    const s = buildAiFinancialSnapshot(args({ companies: SAVED_COMPANIES.filter((c) => c.id !== CLINIC_B) }));
    const id = snapshotCompanyAlias("employer", HOUSEHOLD, `name:${CLINIC_B}`);
    expect(s.employers.recorded!.employers.map((e) => e.id)).toContain(id);
    expect(s.data_quality.incomplete).toContainEqual({ path: `aliases.${id}`, reason: "no_saved_company_alias_follows_the_saved_name" });
  });

  it("remaining employee deferral room is the Retirement Planner's result, per person", () => {
    const planner = room(20_000, 500, 1_000);
    const capacity = snap.retirement.remaining_capacity.employee_deferral;
    expect(capacity.source).toBe("retirement_planner");
    expect(capacity.recorded!.find((p) => p.taxpayer === "taxpayer")).toEqual({
      taxpayer: "taxpayer", annual_limit: planner.engine.employee402g.limit, contributed: 20_000, remaining: planner.engine.employee402g.remaining, over_limit: 0,
    });
    expect(capacity.forecast!.find((p) => p.taxpayer === "taxpayer")).toMatchObject({ contributed: 21_000, of_which_scheduled: 1_000, remaining: planner.engineProjected!.employee402g.remaining });
    expect(capacity.forecast!.find((p) => p.taxpayer === "spouse")).toMatchObject({ contributed: 500, remaining: planner.engineProjected!.spouseEmployee402g!.remaining });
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
  it("capacity states the Retirement Planner figures: $15,086.64 recorded + $648.96 scheduled leaves $8,764.40", () => {
    const planner = room(15_086.64, 1_535.78, 648.96);
    const capacity = buildAiFinancialSnapshot(args({ retirementRoom: planner })).retirement.remaining_capacity.employee_deferral;
    expect(capacity.recorded).toEqual([
      { taxpayer: "taxpayer", annual_limit: 24_500, contributed: 15_086.64, remaining: 9_413.36, over_limit: 0 },
      { taxpayer: "spouse", annual_limit: 24_500, contributed: 1_535.78, remaining: 22_964.22, over_limit: 0 },
    ]);
    expect(capacity.forecast![0]).toEqual({ taxpayer: "taxpayer", annual_limit: 24_500, contributed: 15_735.6, of_which_scheduled: 648.96, remaining: 8_764.4, over_limit: 0 });
    // Every figure is the planner's own, unchanged.
    expect(capacity.forecast![0].remaining).toBe(r2(planner.engineProjected!.employee402g.remaining));
    expect(capacity.recorded![0].contributed).toBe(r2(planner.engine.employee402g.contributed));
  });
  it("capacity is null with a reason when the planner result is missing, never zero", () => {
    const loading = buildAiFinancialSnapshot(args({ retirementRoom: null, retirementRoomUnavailableReason: "retirement_planner_inputs_still_loading" }));
    expect(loading.retirement.remaining_capacity.employee_deferral.recorded).toBeNull();
    expect(loading.data_quality.unavailable).toContainEqual({ path: "retirement.remaining_capacity.employee_deferral.recorded", reason: "retirement_planner_inputs_still_loading" });
    const noProjection = buildAiFinancialSnapshot(args({ retirementRoom: { ...room(100, 0, 0), engineProjected: null } }));
    expect(noProjection.retirement.remaining_capacity.employee_deferral.recorded).not.toBeNull();
    expect(noProjection.retirement.remaining_capacity.employee_deferral.forecast).toBeNull();
    // A spouse with a plan and nothing contributed is the planner's $0; a spouse with no plan at all is null.
    const withPlan = room(100, 0, 0);
    expect(buildAiFinancialSnapshot(args({ retirementRoom: withPlan })).retirement.remaining_capacity.employee_deferral.recorded!.find((p) => p.taxpayer === "spouse")).toMatchObject({ contributed: 0, remaining: 24_500 });
    const { spouseEmployee402g: _none, ...engineWithoutSpouse } = withPlan.engine;
    const noSpouse = buildAiFinancialSnapshot(args({ retirementRoom: { engine: engineWithoutSpouse, engineProjected: null } }));
    expect(noSpouse.retirement.remaining_capacity.employee_deferral.recorded!.find((p) => p.taxpayer === "spouse")).toMatchObject({ contributed: null, remaining: null, over_limit: null });
    expect(noSpouse.data_quality.unavailable).toContainEqual({ path: "retirement.remaining_capacity.employee_deferral.recorded.spouse.contributed", reason: "no_plan_recorded_for_taxpayer" });
    expect(buildAiFinancialSnapshot(args({ rulesSupported: false })).retirement.remaining_capacity.employee_deferral.recorded).toBeNull();
  });
  it("discloses an engine income amount not attributable to selected employer records", () => {
    const s = buildAiFinancialSnapshot(args({ employerIncome: { recorded: [], forecast: [] } }));
    expect(s.employers.recorded!.reconciliation.unattributed_engine_w2_income).toBe(actual.w2Income);
    expect(s.data_quality.incomplete).toContainEqual({ path: "employers.recorded.reconciliation", reason: "engine_w2_income_not_fully_attributed_to_selected_employer_records" });
  });
  it("recorded payroll: FICA wages are the recorded wages; per-employer Medicare stays unavailable, never $0", () => {
    const s = buildAiFinancialSnapshot(args());
    const rows = s.employers.recorded!.employers;
    expect(rows.map((e) => e.fica_wages)).toEqual([150_000, 120_000, 90_000]);
    expect(rows.every((e) => e.medicare_withheld === null && e.additional_medicare_withheld === null)).toBe(true);
    expect(s.data_quality.unavailable.some((i) => i.reason === "recorded_medicare_not_reported_per_employer")).toBe(true);
    expect(s.data_quality.incomplete.some((i) => i.reason.includes("includes_planned_paychecks"))).toBe(false);
    // The scheduled $7,500 paycheck is in the forecast only.
    expect(s.employers.forecast!.employers[2].fica_wages).toBe(97_500);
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
    expect(none.recommendations.quarterly_estimated_payments[0]).toEqual({ quarter: "Q1", recommended_payment: null, estimated_payments_recorded: 5_000, federal_withholding_applied: null, scheduled_federal_withholding_applied: null });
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

describe("Export for AI Analysis — income_planner", () => {
  const companies = [
    { id: CLINIC_A, name: "Harborview Clinic", companyType: "w2", employeeRole: "primary" },
    { id: SCHOOL, name: "Lakeside Schools", companyType: "w2", employeeRole: "spouse" },
    { id: LOCUMS, name: "Parker Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" },
    { id: "k1-co", name: "Evergreen Surgical Partners", companyType: "k1_partnership", employeeRole: "primary" },
  ];
  const stream = (id: string, source_id: string, company: string, company_type: string, pay_frequency: string) =>
    ({ id, source_id, company, company_type, pay_frequency, custom_interval_days: null, state_withholding: 0, forecast_expense_per_period: 0 }) as any;
  const streams = [
    stream("s-clinic", CLINIC_A, "Harborview Clinic", "w2", "biweekly"), stream("s-school", SCHOOL, "Lakeside Schools", "w2", "monthly"),
    stream("s-locums", LOCUMS, "Parker Locums LLC", "1099_schedule_c", "monthly"), stream("s-k1", "k1-co", "Evergreen Surgical Partners", "k1_partnership", "quarterly"),
  ];
  const clinic = {
    date: "2026-12-24", type: "paycheck", label: "Harborview Clinic", streamId: "s-clinic", streamSourceId: CLINIC_A, streamCompanyType: "w2", matchStatus: "active",
    grossAmount: 10_000, taxesWithheld: 1_800, federalWithholding: 1_500, stateWithholding: 300, ssWithholding: 620, medicareWithholding: 145, hasDetailedBreakdown: true, stateSeparate: true,
    retirement401k: 1_000, employerRetirementContribution: 400, preTaxDeductions: 950, healthcareDeduction: 200, hsaContribution: 150, netAmount: 5_685,
    payrollDetail: { ret: { roth_401k: 400 }, pension: 440, postTax: 25, fund: { er: "addition" } },
  };
  const paychecks = [
    clinic,
    { ...clinic }, // the same occurrence twice
    { ...clinic, date: "2026-12-10", matchStatus: "converted" },
    { ...clinic, date: "2026-11-26", matchStatus: "skipped" },
    { date: "2026-12-31", type: "paycheck", label: "Lakeside Schools", streamId: "s-school", streamSourceId: SCHOOL, streamCompanyType: "w2", matchStatus: "active",
      grossAmount: 7_500, taxesWithheld: 0, federalWithholding: 0, stateWithholding: 0, ssWithholding: 465, medicareWithholding: 108.75, hasDetailedBreakdown: true, stateSeparate: true,
      retirement401k: 500, preTaxDeductions: 600, healthcareDeduction: 0, hsaContribution: 0, netAmount: 5_826.25, payrollDetail: { pension: 600, pensionPretax: true } },
    { date: "2026-12-28", type: "paycheck", label: "Parker Locums LLC", streamId: "s-locums", streamSourceId: LOCUMS, streamCompanyType: "1099_schedule_c", matchStatus: "active",
      grossAmount: 8_000, taxesWithheld: 0, ssWithholding: 0, medicareWithholding: 0, stateSeparate: false, retirement401k: 0, employerRetirementContribution: 1_000, preTaxDeductions: 0, healthcareDeduction: 0, hsaContribution: 0,
      additionalTaxReserve: 2_400, netAmount: 8_000, payrollDetail: { fund: { er: "after" } } },
    { date: "2026-12-30", type: "paycheck", label: "Evergreen Surgical Partners", streamId: "s-k1", streamSourceId: "k1-co", streamCompanyType: "k1_partnership", matchStatus: "active",
      grossAmount: 6_000, taxesWithheld: 0, ssWithholding: 0, medicareWithholding: 0, retirement401k: 0, preTaxDeductions: 0, healthcareDeduction: 0, hsaContribution: 0, netAmount: 6_000 },
  ] as any[];
  const planner = buildSnapshotPlanner({ projectedPaychecks: paychecks }, streams, companies, 2026)!;
  const employerIncome = { recorded: [{ key: "harborview clinic", taxpayer: "primary" as const, wages: 150_000 }], forecast: [{ key: "harborview clinic", taxpayer: "primary" as const, wages: 160_000 }] };
  const s = buildAiFinancialSnapshot(args({ planner, employerIncome, companyRoles: new Map([[LOCUMS, "primary"], ["k1-co", "primary"]]) }));
  const p = s.income_planner;

  it("lists each active scheduled payment once; converted, skipped and repeated occurrences are left out", () => {
    expect(p.status).toBe("available");
    expect(p.payments!.map((x) => [x.date, x.income_type, x.frequency])).toEqual([
      ["2026-12-24", "w2", "biweekly"], ["2026-12-28", "1099_schedule_c", "monthly"], ["2026-12-30", "k1_partnership", "quarterly"], ["2026-12-31", "w2", "monthly"],
    ]);
    expect(p.excluded_occurrences).toMatchObject({ converted: 1, skipped: 1, duplicate: 1 });
  });
  it("carries the Planner's own amounts for a W-2 paycheck", () => {
    expect(p.payments![0]).toMatchObject({
      gross: 10_000, take_home: 5_685, taxpayer: "taxpayer",
      withholding: { federal_income_tax: 1_500, state: 300, social_security: 620, medicare: 145, additional_medicare_included_in_medicare: null, social_security_basis: "entered", medicare_basis: "entered" },
      retirement: { employee: 1_000, employee_traditional: 600, employee_roth: 400, employer: 400, funding: { employee: null, employer: "addition", employer_reduces_take_home: false } },
      mandatory_pension: { employee: 440, pre_tax: false, employer_funding: null },
      hsa: 150, healthcare: 200, other_deductions: { after_tax: 25 }, tax_reserve: null,
    });
    expect(p.payments![3]).toMatchObject({ taxpayer: "spouse", mandatory_pension: { employee: 600, pre_tax: true }, retirement: { employer: null } });
  });
  it("1099 and K-1 payments: reserve and funding method kept, payroll taxes null (not applicable) even when saved as $0", () => {
    const none = { social_security: null, medicare: null, additional_medicare_included_in_medicare: null, social_security_basis: "not_applicable", medicare_basis: "not_applicable" };
    expect(p.payments![2].withholding).toMatchObject(none);
    expect(s.data_quality.incomplete.some((x) => x.path === "income_planner.payments.withholding")).toBe(false);
    expect(p.payments![1]).toMatchObject({ gross: 8_000, take_home: 8_000, tax_reserve: 2_400, withholding: none,
      retirement: { employee: 0, employer: 1_000, funding: { employer: "after", employer_reduces_take_home: true } } });
    expect(p.payments![2]).toMatchObject({ gross: 6_000, tax_reserve: null, retirement: { employer: null } });
  });
  it("identifiers match the employers and business sections and no name is written", () => {
    expect(p.payments![0].company_id).toBe(s.employers.forecast!.employers.find((e) => e.wages === 160_000)!.id);
    expect(p.payments![1].company_id).toBe(s.business_recorded.by_business[0].id);
    expect(p.payments![2].company_id).toBe(alias("business", "k1-co")); // no recorded activity yet: same alias form
    expect(p.payments![3].company_id).toBe(alias("employer", SCHOOL));
    expect(p.payments![3].company_id).not.toBe(p.payments![0].company_id);
    const json = JSON.stringify(s);
    for (const name of ["Harborview", "Lakeside", "Locums", "Evergreen", CLINIC_A, "s-clinic", "k1-co"]) expect(json).not.toContain(name);
  });
  it("monthly and annual totals equal the Planner's projected totals", () => {
    const active = [paychecks[0], ...paychecks.slice(4)];
    const totals = getProjectedTotals(active, streams, companies as any);
    expect(p.annual_totals).toMatchObject({ payment_count: 4, gross: 31_500, w2_gross: 17_500, self_employment_gross: 14_000,
      take_home: r2(totals.netIncome), federal_income_tax_withheld: 1_500, state_withheld: 300, employee_retirement: 1_500, employer_retirement: 1_400, hsa: 150 });
    expect(r2(p.payments!.reduce((sum, x) => sum + x.gross, 0))).toBe(p.annual_totals!.gross);
    expect(r2(p.payments!.reduce((sum, x) => sum + x.take_home, 0))).toBe(p.annual_totals!.take_home);
    expect(p.monthly_totals!.find((m) => m.month === "2026-12")).toEqual({ month: "2026-12", gross: 31_500, payments: 4 });
    expect(p.monthly_totals!.filter((m) => m.gross !== 0)).toHaveLength(1);
  });
  it("is marked unavailable, not empty, when the Planner outputs are missing", () => {
    const none = buildAiFinancialSnapshot(args());
    expect(none.income_planner).toMatchObject({ status: "unavailable", payments: null, monthly_totals: null, annual_totals: null });
    expect(none.data_quality.unavailable).toContainEqual({ path: "income_planner", reason: "planner_outputs_not_available" });
    expect(buildSnapshotPlanner(null, streams, companies, 2026)).toBeNull();
    expect(buildSnapshotPlanner({ projectedPaychecks: [] }, undefined, companies, 2026)).toBeNull();
  });
});
