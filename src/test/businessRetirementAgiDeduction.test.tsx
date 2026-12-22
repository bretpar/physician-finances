/**
 * AGI treatment of business retirement money ($1,000 fixtures):
 *  - a recorded Roth employee contribution on 1099 income never lowers AGI or QBI;
 *  - a scheduled traditional self-employed employer contribution lowers
 *    forecast AGI once, withheld from the payment or funded separately;
 *  - controls: a recorded traditional employee contribution is deducted, a
 *    scheduled W-2 employer match is not.
 * Tax Breakdown and the JSON export read the same estimate.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { withPayrollDetail } from "@/lib/payrollDetail";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date("2026-12-21T12:00:00"));
const TODAY = "2026-12-21";
const CLINIC = "co-clinic", LOCUMS = "co-locums";
const COMPANIES = [
  { id: CLINIC, name: "Harbor Clinic", companyType: "w2", company_type: "w2", payFrequency: "biweekly", employeeRole: "primary", include_in_tax: true, advancedFieldVisibility: {}, advanced_field_visibility: {} },
  { id: LOCUMS, name: "Locums Practice", companyType: "1099_schedule_c", company_type: "1099_schedule_c", employeeRole: "primary", include_in_tax: true, includeSETaxInRecommendation: true, advancedFieldVisibility: {}, advanced_field_visibility: {} },
];
const db: Record<string, any[]> = {};

interface Variant {
  recordedEmployee?: number; recordedNotes?: string;
  scheduledSeEmployer?: number; scheduledSeNotes?: string;
  scheduledW2Employer?: number;
}

function seed(v: Variant) {
  const base = { user_id: "u1", is_actual: true, status: "received", include_in_tax_estimate: true, pre_tax_deductions: 0, state_withholding: 0, federal_withholding: 0, employer_retirement_contribution: 0, retirement_401k: 0, notes: "" };
  db.income_entries = [
    { ...base, id: "w1", source_bucket: "personal", income_type: "w2", ui_income_subtype: "w2_user", tax_category: "w2", source_id: CLINIC, company: "Harbor Clinic", income_date: "2026-11-27", gross_amount: 120_000, paycheck_amount: 120_000, federal_withholding: 20_000, ss_withholding: 7_440, medicare_withholding: 1_740 },
    { ...base, id: "l1", source_bucket: "personal", income_type: "1099", tax_category: "1099", source_id: LOCUMS, company: "Locums Practice", income_date: "2026-03-10", gross_amount: 100_000, paycheck_amount: 100_000, retirement_401k: v.recordedEmployee ?? 0, notes: v.recordedNotes ?? "", linked_transaction_id: "tx-l1" },
  ];
  db.transactions = [{
    id: "tx-l1", user_id: "u1", transaction_type: "income", transaction_date: "2026-03-10", amount: 100_000, status: "active", vendor: "Locums Practice", entity: "Locums Practice",
    source_id: LOCUMS, company_type: "1099_schedule_c", excluded_from_reports: false, origin_type: "manual", category: "Income", notes: "",
  }];
  const stream = {
    user_id: "u1", organization_id: null, pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-12-24", end_date: "2026-12-31",
    taxes_withheld: 0, retirement_401k: 0, employer_retirement_contribution: 0, pre_tax_deductions: 0, is_active: true, include_in_tax: true,
    federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0, healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0,
    notes: "", forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: TODAY, updated_at: TODAY,
  };
  db.projected_income_streams = [
    { ...stream, id: "st-w2", company: "Harbor Clinic", company_type: "w2", ui_income_subtype: "w2_user", source_id: CLINIC, paycheck_amount: 5_000, taxes_withheld: 800, federal_withholding: 800, employer_retirement_contribution: v.scheduledW2Employer ?? 0 },
    { ...stream, id: "st-se", company: "Locums Practice", company_type: "1099_schedule_c", source_id: LOCUMS, paycheck_amount: 10_000, employer_retirement_contribution: v.scheduledSeEmployer ?? 0, notes: v.scheduledSeNotes ?? "" },
  ];
  db.tax_settings = [{ id: "ts1", user_id: "u1", filing_status: "single", tax_mode: "projected_brackets", ss_wage_cap: 184500, last_year_tax: 0, onboarding_complete: true, updated_at: TODAY, created_at: TODAY }];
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
import { useTaxBreakdown } from "@/hooks/useTaxBreakdown";
import { buildAiFinancialSnapshot } from "@/lib/aiFinancialSnapshot";

const r2 = (n: number) => Math.round(n * 100) / 100;

async function run(v: Variant = {}) {
  for (const k of Object.keys(db)) delete db[k];
  seed(v);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => ({
    estimate: useTaxEstimate(),
    actualBreakdown: useTaxBreakdown(undefined, "actual"),
    forecastBreakdown: useTaxBreakdown(undefined, "forecast"),
  }), { wrapper });
  await waitFor(() => {
    expect(result.current.estimate.forecastEstimate?.seIncome).toBeGreaterThan(100_000);
    expect(result.current.forecastBreakdown.agi).toBeGreaterThan(0);
    expect(result.current.actualBreakdown.agi).toBeGreaterThan(0);
  }, { timeout: 8000 });
  const { estimate, actualBreakdown, forecastBreakdown } = result.current;
  const inputs = (scope: "actualOnlyTaxInputs" | "includePlannedTaxInputs") => (estimate.canonicalInputs as any)[scope];
  const qbiAdjustment = (scope: "actualOnlyTaxInputs" | "includePlannedTaxInputs") =>
    r2(inputs(scope).businessRetirementQbi + (scope === "includePlannedTaxInputs" ? inputs(scope).projectedSeRetirement : 0));
  return {
    actual: estimate.actualEstimate!, forecast: estimate.forecastEstimate!, actualBreakdown, forecastBreakdown,
    actualQbiAdjustment: qbiAdjustment("actualOnlyTaxInputs"), forecastQbiAdjustment: qbiAdjustment("includePlannedTaxInputs"),
    employerRows: estimate.selfEmployedEmployerRetirement,
  };
}
type Run = Awaited<ReturnType<typeof run>>;

/** Tax Breakdown and the JSON export state the estimate's own AGI and retirement deduction. */
function expectSurfacesAgree(r: Run) {
  expect(r.actualBreakdown.agi).toBe(r.actual.agi);
  expect(r.forecastBreakdown.agi).toBe(r.forecast.agi);
  expect(r.actualBreakdown.retirement401k).toBe(r.actual.retirement401k);
  expect(r.forecastBreakdown.retirement401k).toBe(r.forecast.retirement401k);
  const snap: any = buildAiFinancialSnapshot({
    generatedAt: "2026-12-21T20:00:00.000Z", taxYear: 2026, cutoff: TODAY, yearPosition: "current", rulesSupported: true, filingStatus: "single",
    actualEstimate: r.actual, currentPaceEstimate: null, forecastEstimate: r.forecast, companies: COMPANIES.map((c) => ({ id: c.id, name: c.name })), householdKey: "u1",
    // Sections this test does not read: present, empty.
    income: {}, investments: { warnings: [] }, dataset: { scheduleC: {}, k1Active: {}, worksheets: [], passiveK1Rows: [], pendingReview: {}, refundsNeedingReview: {}, notes: [] },
    deductions: {}, retirement: { lines: [], byEarner: [], pension: {}, standaloneEmployee: {}, notes: [] }, taxSummary: {}, recordedPayments: { byQuarter: {}, byJurisdiction: {} }, reserves: null, quarters: [],
    payrollActual: null, payrollForecast: null, employerIncome: { recorded: [], forecast: [] }, retirementRoom: null, companyRoles: new Map(),
  } as any);
  const json = JSON.stringify(snap);
  expect(json).toContain(`"agi":${r2(r.actual.agi)}`);
  expect(json).toContain(`"agi":${r2(r.forecast.agi)}`);
  expect(json).toContain(`"retirement_contributions":${r2(r.forecast.retirement401k)}`);
}

describe("business retirement money in AGI and QBI", () => {
  afterAll(() => { vi.useRealTimers(); });

  it("recorded employee contribution: Roth is not deducted, traditional is", async () => {
    const none = await run();
    const roth = await run({ recordedEmployee: 1_000, recordedNotes: withPayrollDetail("", { ret: { roth_401k: 1_000 } }) });
    const trad = await run({ recordedEmployee: 1_000 });

    for (const scope of ["actual", "forecast"] as const) {
      expect(roth[scope].agi).toBe(none[scope].agi);
      expect(roth[scope].retirement401k).toBe(none[scope].retirement401k);
      expect(roth[scope].qbiDeduction).toBe(none[scope].qbiDeduction);
      expect(r2(none[scope].agi - trad[scope].agi)).toBe(1_000);
      expect(r2(trad[scope].retirement401k - none[scope].retirement401k)).toBe(1_000);
    }
    expect([none.actualQbiAdjustment, roth.actualQbiAdjustment, trad.actualQbiAdjustment]).toEqual([0, 0, 1_000]);
    expect([none.forecastQbiAdjustment, roth.forecastQbiAdjustment, trad.forecastQbiAdjustment]).toEqual([0, 0, 1_000]);
    for (const r of [none, roth, trad]) expectSurfacesAgree(r);
  });

  it("scheduled employer contribution: self-employed is deducted once in the forecast, a W-2 match is not", async () => {
    const none = await run();
    const withheld = await run({ scheduledSeEmployer: 1_000, scheduledSeNotes: withPayrollDetail("", { fund: { er: "deducted" } }) });
    const separate = await run({ scheduledSeEmployer: 1_000, scheduledSeNotes: withPayrollDetail("", { fund: { er: "after" } }) });
    const match = await run({ scheduledW2Employer: 1_000 });

    for (const r of [withheld, separate]) {
      expect(r2(none.forecast.agi - r.forecast.agi)).toBe(1_000);
      expect(r2(r.forecast.retirement401k - none.forecast.retirement401k)).toBe(1_000);
      expect(r.forecastQbiAdjustment).toBe(1_000);
      // Nothing scheduled reaches the recorded view.
      expect(r.actual.agi).toBe(none.actual.agi);
      expect(r.actualQbiAdjustment).toBe(0);
      expect(r.employerRows.actual).toEqual([]);
      expect(r.employerRows.forecast).toEqual([{ companyId: LOCUMS, companyName: "Locums Practice", amount: 1_000 }]);
    }
    expect(separate.forecast.agi).toBe(withheld.forecast.agi);

    expect(match.forecast.agi).toBe(none.forecast.agi);
    expect(match.forecast.retirement401k).toBe(none.forecast.retirement401k);
    expect(match.forecast.qbiDeduction).toBe(none.forecast.qbiDeduction);
    expect(match.forecastQbiAdjustment).toBe(0);
    expect(match.employerRows.forecast).toEqual([]);
    for (const r of [none, withheld, separate, match]) expectSurfacesAgree(r);
  });
});
