/**
 * Employee retirement contributions recorded on business income (1099 / K-1)
 * share the person's annual employee limit with paycheck deferrals.
 *
 * Reported household, 2026: $15,086.64 recorded + $648.96 scheduled against
 * the $24,500 limit leaves $8,764.40. Run on the real useTaxEstimate path and
 * on the Retirement Planner's own assembly (useRetirementRoom), which the AI
 * export reads; both must give the same figures.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date("2026-12-21T12:00:00"));
const TODAY = "2026-12-21";
const VA = "co-va", SCHOOL = "co-school", LOCUMS = "co-locums", PARTNERS = "co-partners";
const COMPANIES = [
  { id: VA, name: "Federal Hospital", companyType: "w2", company_type: "w2", payFrequency: "biweekly", employeeRole: "primary", include_in_tax: true, advancedFieldVisibility: {}, advanced_field_visibility: {} },
  { id: SCHOOL, name: "City Schools", companyType: "w2", company_type: "w2", payFrequency: "monthly", employeeRole: "spouse", include_in_tax: true, advancedFieldVisibility: {}, advanced_field_visibility: {} },
  { id: LOCUMS, name: "Locums Practice", companyType: "1099_schedule_c", company_type: "1099_schedule_c", employeeRole: "primary", include_in_tax: true, includeSETaxInRecommendation: true, advancedFieldVisibility: {}, advanced_field_visibility: {} },
  { id: PARTNERS, name: "Surgical Partners", companyType: "k1_partnership", company_type: "k1_partnership", k1TaxTreatment: "active", employeeRole: "primary", include_in_tax: true, includeSETaxInRecommendation: true, advancedFieldVisibility: {}, advanced_field_visibility: {} },
];
const db: Record<string, any[]> = {};

/** `extraLocums` adds employee money to one 1099 record (over-limit variant). */
function seed(extraLocums = 0) {
  const base = { user_id: "u1", is_actual: true, status: "received", include_in_tax_estimate: true, pre_tax_deductions: 0, state_withholding: 0, federal_withholding: 0, employer_retirement_contribution: 0, notes: "" };
  const wage = { ...base, source_bucket: "personal", income_type: "w2", ui_income_subtype: "w2_user", tax_category: "w2" };
  const biz = (id: string, tx: string, company: any, type: string, date: string, gross: number, employee: number, employer: number, bucket = "personal") => ({
    ...base, id, source_bucket: bucket, income_type: type, tax_category: type, source_id: company.id, company: company.name, income_date: date,
    gross_amount: gross, paycheck_amount: gross, retirement_401k: employee, employer_retirement_contribution: employer, linked_transaction_id: tx,
  });
  db.income_entries = [
    { ...wage, id: "va1", source_id: VA, company: "Federal Hospital", income_date: "2026-11-27", gross_amount: 180_000, paycheck_amount: 180_000, federal_withholding: 30_000, ss_withholding: 11_160, medicare_withholding: 2_610, retirement_401k: 8_984.79 },
    { ...wage, id: "sp1", source_id: SCHOOL, company: "City Schools", income_date: "2026-11-30", gross_amount: 60_000, paycheck_amount: 60_000, federal_withholding: 6_000, ss_withholding: 3_720, medicare_withholding: 870, retirement_401k: 1_535.78 },
    biz("l1", "tx-l1", COMPANIES[2], "1099", "2026-03-10", 40_000, 2_975 + extraLocums, 500),
    biz("k1", "tx-k1", COMPANIES[3], "k1", "2026-04-10", 30_000, 781.75, 1_526.74),
    biz("k2", "tx-k2", COMPANIES[3], "k1", "2026-07-10", 20_000, 511.85, 990.24, "business"),
    biz("k3", "tx-k3", COMPANIES[3], "k1", "2026-09-10", 20_000, 583.25, 1_132.58),
    // Saved on a merged payment record that is not confirmed: held against the limit, never deducted.
    biz("m1", "tx-m1", COMPANIES[2], "1099", "2026-05-07", 6_840, 750, 0),
  ];
  const tx = (id: string, company: any, date: string, amount: number, status = "active") => ({
    id, user_id: "u1", transaction_type: "income", transaction_date: date, amount, status, vendor: company.name, entity: company.name,
    source_id: company.id, company_type: company.companyType, excluded_from_reports: false, origin_type: "manual", category: "Income", notes: "",
  });
  db.transactions = [
    tx("tx-l1", COMPANIES[2], "2026-03-10", 40_000), tx("tx-k1", COMPANIES[3], "2026-04-10", 30_000),
    tx("tx-k2", COMPANIES[3], "2026-07-10", 20_000), tx("tx-k3", COMPANIES[3], "2026-09-10", 20_000),
    tx("tx-m1", COMPANIES[2], "2026-05-07", 6_840, "merged"),
  ];
  db.retirement_contributions = [{
    id: "rc1", user_id: "u1", company_id: VA, account_type: "401k", contribution_type: "employee", contribution_amount: 500, frequency: "one_time",
    contribution_date: "2026-02-02", start_date: null, end_date: null, tax_year: 2026, notes: "",
  }];
  db.projected_income_streams = [{
    id: "st-va", user_id: "u1", organization_id: null, company: "Federal Hospital", company_type: "w2", pay_frequency: "biweekly", custom_interval_days: null,
    start_date: "2026-12-24", end_date: "2026-12-31", paycheck_amount: 12_979.2, taxes_withheld: 2_000, retirement_401k: 648.96, employer_retirement_contribution: 0,
    pre_tax_deductions: 0, is_active: true, include_in_tax: true, source_id: VA, ui_income_subtype: "w2_user", federal_withholding: 2_000, state_withholding: 0,
    ss_withholding: 0, medicare_withholding: 188.2, healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0, notes: "",
    forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: TODAY, updated_at: TODAY,
  }];
  db.tax_settings = [{ id: "ts1", user_id: "u1", filing_status: "married_filing_jointly", tax_mode: "projected_brackets", ss_wage_cap: 184500, last_year_tax: 0, onboarding_complete: true, updated_at: TODAY, created_at: TODAY }];
}

function builder(table: string) {
  const filters: Array<(r: any) => boolean> = [];
  let single = false;
  const run = () => {
    const rows = (db[table] ?? []).filter((r) => filters.every((f) => f(r)));
    return { data: single ? rows[0] ?? null : rows, error: null };
  };
  const b: any = {
    select: () => b, order: () => b, limit: () => b, range: () => b,
    eq: (c: string, v: any) => (filters.push((r) => r[c] === v), b),
    neq: (c: string, v: any) => (filters.push((r) => r[c] !== v), b),
    in: (c: string, v: any[]) => (filters.push((r) => v.includes(r[c])), b),
    is: (c: string, v: any) => (filters.push((r) => (r[c] ?? null) === v), b),
    gte: (c: string, v: any) => (filters.push((r) => r[c] == null || r[c] >= v), b),
    lte: (c: string, v: any) => (filters.push((r) => r[c] == null || r[c] <= v), b),
    lt: (c: string, v: any) => (filters.push((r) => r[c] == null || r[c] < v), b),
    gt: (c: string, v: any) => (filters.push((r) => r[c] == null || r[c] > v), b),
    like: (c: string, p: string) => (filters.push((r) => String(r[c] ?? "").startsWith(p.replace(/%$/, ""))), b),
    or: () => b, not: () => b, filter: () => b,
    maybeSingle: () => ((single = true), Promise.resolve(run())),
    single: () => ((single = true), Promise.resolve(run())),
    then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
  };
  return b;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "u1" } } }),
      getSession: async () => ({ data: { session: { user: { id: "u1" } } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    from: (t: string) => builder(t),
    rpc: async () => ({ data: null, error: null }),
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: () => {},
  },
}));
vi.mock("@/contexts/CompanyContext", () => ({ useCompanies: () => ({ companies: COMPANIES, closureLookup: { periods: [] } }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, session: { user: { id: "u1" } }, loading: false }) }));
vi.mock("@/hooks/useFeatureAccess", () => ({ useFeatureAccess: () => ({ accessStatus: () => "allowed", can: () => true }) }));

import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useRetirementRoom } from "@/hooks/useRetirementRoom";

const r2 = (n: number) => Math.round(n * 100) / 100;
const used = (x: any, who: "primary" | "spouse") => r2(x.confirmed[who] + x.businessLinked[who] + x.planned[who] + x.standalone[who] + x.roth[who]);

async function run(extraLocums = 0) {
  for (const k of Object.keys(db)) delete db[k];
  seed(extraLocums);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => {
    const estimate = useTaxEstimate();
    const room = useRetirementRoom({
      taxYear: 2026, companies: COMPANIES, reconciledYtd: estimate.reconciledYtdSummariesForecast as any,
      uncountedRetirementRecords: estimate.uncountedRetirementRecords, dateOfBirth: null, filingStatus: "married_filing_jointly",
    });
    return { estimate, room };
  }, { wrapper });
  await waitFor(() => {
    expect(result.current.estimate.employeeDeferralExclusion?.forecast.planned.primary).toBe(648.96);
    expect(result.current.estimate.uncountedRetirementRecords).toHaveLength(1);
    expect(result.current.room.retirementRoom.engineProjected?.employee402g.contributed).toBeGreaterThan(15_000);
  }, { timeout: 8000 });
  return result.current;
}

describe("business-linked employee contributions share the employee limit", () => {
  afterAll(() => { vi.useRealTimers(); });

  it("reported household: $15,086.64 recorded + $648.96 scheduled against $24,500 leaves $8,764.40", async () => {
    const { estimate, room } = await run();
    const snapshot = JSON.stringify(db);
    const actual = estimate.employeeDeferralExclusion!.actual;
    const forecast = estimate.employeeDeferralExclusion!.forecast;

    // Shared calculation in the estimate, once per taxpayer.
    expect(forecast.limit.primary).toBe(24_500);
    expect(forecast.confirmed).toEqual({ primary: 8_984.79, spouse: 1_535.78 });
    // 1099 $2,975 + K-1 $781.75 + $511.85 + $583.25, plus the $750 held pending verification.
    expect(forecast.businessLinked).toEqual({ primary: 5_601.85, spouse: 0 });
    expect(forecast.standalone.primary).toBe(500);
    expect(used(actual, "primary")).toBe(15_086.64);
    expect(used(forecast, "primary")).toBe(15_735.6);
    expect(r2(forecast.limit.primary - used(forecast, "primary"))).toBe(8_764.4);
    expect(used(forecast, "spouse")).toBe(1_535.78);
    // Under the limit: nothing leaves or re-enters taxable income.
    expect([forecast.excess, forecast.confirmedExcess, forecast.plannedExcess, forecast.standaloneExcess, forecast.businessLinkedExcess]).toEqual([0, 0, 0, 0, 0]);

    // The Retirement Planner's own result (what the AI export states) agrees.
    const planner = room.retirementRoom;
    expect(r2(planner.engine.employee402g.contributed)).toBe(15_086.64);
    expect(r2(planner.engineProjected!.employee402g.contributed - planner.engine.employee402g.contributed)).toBe(648.96);
    expect(r2(planner.engineProjected!.employee402g.remaining)).toBe(8_764.4);
    expect(r2(planner.engineProjected!.spouseEmployee402g!.contributed)).toBe(1_535.78);

    seed();
    expect(JSON.stringify(db)).toBe(snapshot); // records untouched
  });

  it("counts toward excess detection without adding or duplicating a deduction", async () => {
    const base = await run();
    const over = await run(10_000);
    const b = base.estimate.employeeDeferralExclusion!.forecast;
    const o = over.estimate.employeeDeferralExclusion!.forecast;

    // $25,735.60 against $24,500: $1,235.60 over, detected on the person who made it.
    expect(o.businessLinked.primary).toBe(15_601.85);
    expect(o.excessByTaxpayer).toEqual({ primary: 1_235.6, spouse: 0 });
    expect(o.excess).toBe(1_235.6);
    // Room is used in order: recorded paychecks, recorded business money, then planned and standalone.
    expect([o.confirmedExcess, o.businessLinkedExcess, o.plannedExcess, o.standaloneExcess]).toEqual([0, 86.64, 648.96, 500]);
    expect([b.plannedExcluded, o.plannedExcluded]).toEqual([648.96, 0]);
    // Paycheck deferrals keep their exclusion; the business money is not excluded a second time here.
    expect(o.confirmedExcluded).toBe(b.confirmedExcluded);

    // The business deduction is the recorded business money, once: only the extra $10,000 moved it.
    const bi = (base.estimate.canonicalInputs as any).includePlannedTaxInputs;
    const oi = (over.estimate.canonicalInputs as any).includePlannedTaxInputs;
    expect(r2(oi.businessRetirement - bi.businessRetirement)).toBe(10_000);
    expect(r2(bi.businessRetirement)).toBe(r2(2_975 + 500 + 781.75 + 1_526.74 + 511.85 + 990.24 + 583.25 + 1_132.58));
    expect(oi.personalRetirement).toBe(bi.personalRetirement);
  });
});
