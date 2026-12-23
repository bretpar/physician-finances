/**
 * Self-employed health insurance deduction ($200 fixtures):
 *  - an eligible 1099 premium lowers AGI exactly once, recorded, scheduled and
 *    on a detailed single-payment Planner edit (whose saved pre-tax total
 *    already holds the premium);
 *  - a premium marked nondeductible never lowers AGI;
 *  - W-2 premiums ignore the selection and are unchanged.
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
  recordedHealth?: number; recordedNotes?: string;
  scheduledHealth?: number; scheduledNotes?: string;
  /** Detailed single-payment edit of the 1099 occurrence: pre-tax total = premium (aggregate). */
  overrideHealth?: number; overrideNotes?: string;
  w2RecordedHealth?: number; w2ScheduledHealth?: number; w2Notes?: string;
}

function seed(v: Variant) {
  const base = { user_id: "u1", is_actual: true, status: "received", include_in_tax_estimate: true, pre_tax_deductions: 0, state_withholding: 0, federal_withholding: 0, employer_retirement_contribution: 0, retirement_401k: 0, healthcare_deduction: 0, notes: "" };
  db.income_entries = [
    { ...base, id: "w1", source_bucket: "personal", income_type: "w2", ui_income_subtype: "w2_user", tax_category: "w2", source_id: CLINIC, company: "Harbor Clinic", income_date: "2026-11-27", gross_amount: 120_000, paycheck_amount: 120_000, federal_withholding: 20_000, taxes_withheld: 20_000, healthcare_deduction: v.w2RecordedHealth ?? 0, notes: v.w2Notes ?? "" },
    { ...base, id: "l1", source_bucket: "personal", income_type: "1099", tax_category: "1099", source_id: LOCUMS, company: "Locums Practice", income_date: "2026-03-10", gross_amount: 100_000, paycheck_amount: 100_000, healthcare_deduction: v.recordedHealth ?? 0, notes: v.recordedNotes ?? "", linked_transaction_id: "tx-l1" },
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
    { ...stream, id: "st-w2", company: "Harbor Clinic", company_type: "w2", ui_income_subtype: "w2_user", source_id: CLINIC, paycheck_amount: 5_000, taxes_withheld: 800, federal_withholding: 800, healthcare_deduction: v.w2ScheduledHealth ?? 0, notes: v.w2Notes ?? "" },
    { ...stream, id: "st-se", company: "Locums Practice", company_type: "1099_schedule_c", source_id: LOCUMS, paycheck_amount: 10_000, healthcare_deduction: v.scheduledHealth ?? 0, notes: v.scheduledNotes ?? "" },
  ];
  db.projected_income_overrides = v.overrideHealth ? [{
    id: "ov1", stream_id: "st-se", user_id: "u1", organization_id: null, override_date: "2026-12-24", new_date: null, action: "modify",
    paycheck_amount: 10_000, taxes_withheld: 0, retirement_401k: 0, employer_retirement_contribution: 0,
    pre_tax_deductions: v.overrideHealth, healthcare_deduction: v.overrideHealth, hsa_contribution: 0,
    federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0, additional_tax_reserve: 0,
    has_detailed_breakdown: true, notes: v.overrideNotes ?? "", created_at: TODAY, updated_at: TODAY,
  }] : [];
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

const r2 = (n: number) => Math.round(n * 100) / 100;
const NONDEDUCTIBLE = withPayrollDetail("", { healthNondeductible: true });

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
  // Tax Breakdown states the estimate's own figures.
  expect(actualBreakdown.agi).toBe(estimate.actualEstimate!.agi);
  expect(forecastBreakdown.agi).toBe(estimate.forecastEstimate!.agi);
  expect(forecastBreakdown.healthInsuranceDeduction).toBe(estimate.forecastEstimate!.healthInsuranceDeduction);
  return { actual: estimate.actualEstimate!, forecast: estimate.forecastEstimate! };
}

describe("self-employed health insurance deduction", () => {
  afterAll(() => { vi.useRealTimers(); });

  it("recorded 1099 premium: deductible lowers AGI by $200 once, nondeductible does not", async () => {
    const none = await run();
    const eligible = await run({ recordedHealth: 200 });
    const non = await run({ recordedHealth: 200, recordedNotes: NONDEDUCTIBLE });
    for (const scope of ["actual", "forecast"] as const) {
      expect(r2(none[scope].agi - eligible[scope].agi)).toBe(200);
      expect(eligible[scope].healthInsuranceDeduction).toBe(200);
      expect(non[scope].agi).toBe(none[scope].agi);
      expect(non[scope].healthInsuranceDeduction).toBe(0);
      // Never a self-employment tax deduction.
      expect(eligible[scope].seTax.total).toBe(none[scope].seTax.total);
    }
  });

  it("scheduled 1099 premium: schedule and detailed single-payment edit each deduct $200 once", async () => {
    const none = await run();
    const scheduled = await run({ scheduledHealth: 200 });
    const scheduledNon = await run({ scheduledHealth: 200, scheduledNotes: NONDEDUCTIBLE });
    const edited = await run({ overrideHealth: 200 });
    const editedNon = await run({ overrideHealth: 200, overrideNotes: NONDEDUCTIBLE });
    // The edit's own choice wins over the schedule's.
    const editedOverSchedule = await run({ scheduledHealth: 200, scheduledNotes: NONDEDUCTIBLE, overrideHealth: 200, overrideNotes: withPayrollDetail("", {}, true) });

    for (const r of [scheduled, edited, editedOverSchedule]) {
      expect(r2(none.forecast.agi - r.forecast.agi)).toBe(200);
      expect(r.forecast.healthInsuranceDeduction).toBe(200);
      expect(r.forecast.preTaxDeductions).toBe(none.forecast.preTaxDeductions);
      expect(r.actual.agi).toBe(none.actual.agi);
    }
    for (const r of [scheduledNon, editedNon]) {
      expect(r.forecast.agi).toBe(none.forecast.agi);
      expect(r.forecast.healthInsuranceDeduction).toBe(0);
      expect(r.forecast.preTaxDeductions).toBe(none.forecast.preTaxDeductions);
    }
  });

  it("W-2 premiums ignore the selection", async () => {
    const w2 = await run({ w2RecordedHealth: 200, w2ScheduledHealth: 200 });
    const flagged = await run({ w2RecordedHealth: 200, w2ScheduledHealth: 200, w2Notes: NONDEDUCTIBLE });
    for (const scope of ["actual", "forecast"] as const) {
      expect(flagged[scope].agi).toBe(w2[scope].agi);
      expect(flagged[scope].preTaxDeductions).toBe(w2[scope].preTaxDeductions);
      expect(flagged[scope].healthInsuranceDeduction).toBe(0);
      expect(w2[scope].healthInsuranceDeduction).toBe(0);
    }
  });
});
