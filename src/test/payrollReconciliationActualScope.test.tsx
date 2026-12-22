/**
 * Integration: recorded vs full-year payroll reconciliation on the real
 * useTaxEstimate path. One person, two W-2 employers with recorded
 * paychecks, and six scheduled monthly paychecks still ahead at the first.
 * The recorded reconciliation must hold recorded paychecks only; the
 * full-year one keeps the scheduled paychecks; the recorded tax estimate is
 * the same with or without the schedule.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

const Y = new Date().getFullYear();
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(`${Y}-06-15T12:00:00`));
const TODAY = `${Y}-06-15`;
const A = "co-a", B = "co-b";
const db: Record<string, any[]> = {};

function seed(withSchedule: boolean) {
  const wage = { source_bucket: "personal", is_actual: true, status: "received", income_type: "w2", ui_income_subtype: "w2_user", tax_category: "w2", include_in_tax_estimate: true, pre_tax_deductions: 0, state_withholding: 0, retirement_401k: 0 };
  db.income_entries = [
    { ...wage, id: "a1", source_id: A, company: "Hospital A", income_date: `${Y}-03-01`, gross_amount: 100_000, paycheck_amount: 100_000, federal_withholding: 20_000, ss_withholding: 6_200, medicare_withholding: 1_450 },
    { ...wage, id: "b1", source_id: B, company: "Hospital B", income_date: `${Y}-04-01`, gross_amount: 50_000, paycheck_amount: 50_000, federal_withholding: 8_000, ss_withholding: 3_100, medicare_withholding: 725 },
  ];
  db.projected_income_streams = withSchedule ? [{
    id: "st-a", user_id: "u1", organization_id: null, company: "Hospital A", company_type: "w2", pay_frequency: "monthly", custom_interval_days: null,
    start_date: `${Y}-07-01`, end_date: `${Y}-12-01`, paycheck_amount: 20_000, taxes_withheld: 4_000, retirement_401k: 0, employer_retirement_contribution: 0,
    pre_tax_deductions: 0, is_active: true, include_in_tax: true, source_id: A, ui_income_subtype: "w2_user", federal_withholding: 4_000, state_withholding: 0,
    ss_withholding: 1_240, medicare_withholding: 290, healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0, notes: "",
    forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: TODAY, updated_at: TODAY,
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
vi.mock("@/contexts/CompanyContext", () => ({
  useCompanies: () => ({ companies: [
    { id: A, name: "Hospital A", companyType: "w2", company_type: "w2", include_in_tax: true, advanced_field_visibility: {} },
    { id: B, name: "Hospital B", companyType: "w2", company_type: "w2", include_in_tax: true, advanced_field_visibility: {} },
  ], closureLookup: { periods: [] } }),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, session: { user: { id: "u1" } }, loading: false }) }));
vi.mock("@/hooks/useFeatureAccess", () => ({ useFeatureAccess: () => ({ accessStatus: () => "allowed" }) }));

import { useTaxEstimate } from "@/hooks/useTaxEstimate";

async function run(withSchedule: boolean) {
  for (const k of Object.keys(db)) delete db[k];
  seed(withSchedule);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useTaxEstimate(), { wrapper });
  await waitFor(() => expect(result.current.payrollTaxReconciliationActual?.employers.length).toBe(2), { timeout: 5000 });
  if (withSchedule) await waitFor(() => expect(result.current.payrollTaxReconciliation?.paychecks.length).toBe(6), { timeout: 5000 });
  return result.current;
}
const byWages = (rec: any) => [...rec.employers].sort((a: any, b: any) => b.wages - a.wages);

describe("useTaxEstimate — recorded payroll reconciliation holds recorded paychecks only", () => {
  beforeEach(() => { for (const k of Object.keys(db)) delete db[k]; });
  afterAll(() => { vi.useRealTimers(); });

  it("scheduled paychecks stay out of the recorded reconciliation and in the full-year one; recorded estimate is unchanged", async () => {
    const planned = await run(true);
    const snapshot = JSON.stringify(db);
    const actual = planned.payrollTaxReconciliationActual!;
    const full = planned.payrollTaxReconciliation!;

    // Recorded: two recorded paychecks, nothing scheduled.
    expect(actual.paychecks).toEqual([]);
    expect(byWages(actual).map((e: any) => [e.wages, e.actualSocialSecurityWithheld, e.projectedSocialSecurityWithheld, e.socialSecurityWithheld, e.medicareWithheld, e.additionalMedicareWithheld]))
      .toEqual([[100_000, 6_200, 0, 6_200, 0, 0], [50_000, 3_100, 0, 3_100, 0, 0]]);
    expect(actual.taxpayers).toHaveLength(1);
    expect(actual.taxpayers[0]).toMatchObject({ socialSecurityWages: 150_000, actualSocialSecurityWages: 150_000, socialSecurityWithheld: 9_300, actualSocialSecurityWithheld: 9_300, projectedSocialSecurityWithheld: 0 });
    expect(actual.anticipatedExcessSocialSecurityCredit).toBe(actual.actualExcessSocialSecurityCredit);
    expect(actual.actualExcessSocialSecurityCredit).toBe(0);
    expect(actual.additionalMedicare.withheld).toBe(0);

    // Full year: the six scheduled $20,000 paychecks are still there.
    expect(full.paychecks).toHaveLength(6);
    expect(byWages(full).map((e: any) => e.wages)).toEqual([220_000, 50_000]);
    expect(full.taxpayers[0].projectedSocialSecurityWithheld).toBeGreaterThan(0);
    expect(full.anticipatedExcessSocialSecurityCredit).toBeGreaterThan(0);
    expect(full.actualExcessSocialSecurityCredit).toBe(0);
    expect(full.additionalMedicare.withheld).toBe(180); // 0.9% of Hospital A wages above $200,000
    expect(planned.forecastEstimate!.w2Income).toBe(270_000);
    expect(planned.forecastEstimate!.excessSocialSecurityCredit).toBe(full.anticipatedExcessSocialSecurityCredit);

    // Recorded estimate: same figures with or without the schedule.
    const none = await run(false);
    expect(planned.actualEstimate!.w2Income).toBe(150_000);
    expect(planned.actualEstimate).toEqual(none.actualEstimate);
    expect(actual).toEqual(none.payrollTaxReconciliationActual);
    seed(true);
    expect(JSON.stringify(db)).toBe(snapshot); // records untouched
  });
});
