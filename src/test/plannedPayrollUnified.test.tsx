/**
 * Integration: one Social Security / Medicare figure per scheduled paycheck in
 * the Income Planner, the full-year payroll reconciliation and the AI export,
 * on the real useTaxEstimate path, for 2026 and 2027.
 *
 * Household (single filer, one person):
 *   • Hospital A — $20,000 monthly, federal $4,000 saved, nothing saved for
 *     Social Security / Medicare: both are calculated (automatic).
 *   • Hospital B — $20,000 monthly, marked typed-in: Social Security an
 *     explicit $0 and Medicare $500 on every paycheck.
 *   • Hospital C — $10,000 monthly, its own saved $600 / $140.
 *   • A 1099 business — $5,000 monthly, no payroll.
 * Recorded 2026 paychecks: $100,000 at A, $50,000 at B.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date("2026-06-15T12:00:00"));
const TODAY = "2026-06-15";
const A = "co-a", B = "co-b", C = "co-c", BIZ = "co-biz";
const db: Record<string, any[]> = {};
const COMPANIES = [
  { id: A, name: "Hospital A", companyType: "w2", company_type: "w2", include_in_tax: true, advanced_field_visibility: {} },
  { id: B, name: "Hospital B", companyType: "w2", company_type: "w2", include_in_tax: true, advanced_field_visibility: {} },
  { id: C, name: "Hospital C", companyType: "w2", company_type: "w2", include_in_tax: true, advanced_field_visibility: {} },
  { id: BIZ, name: "Locums LLC", companyType: "1099_schedule_c", company_type: "1099_schedule_c", include_in_tax: true, advanced_field_visibility: {} },
];

function seed() {
  const wage = { source_bucket: "personal", is_actual: true, status: "received", income_type: "w2", ui_income_subtype: "w2_user", tax_category: "w2", include_in_tax_estimate: true, pre_tax_deductions: 0, state_withholding: 0, retirement_401k: 0 };
  db.income_entries = [
    { ...wage, id: "a1", source_id: A, company: "Hospital A", income_date: "2026-03-01", gross_amount: 100_000, paycheck_amount: 100_000, federal_withholding: 20_000, ss_withholding: 6_200, medicare_withholding: 1_450 },
    { ...wage, id: "b1", source_id: B, company: "Hospital B", income_date: "2026-04-01", gross_amount: 50_000, paycheck_amount: 50_000, federal_withholding: 8_000, ss_withholding: 0, medicare_withholding: 725 },
  ];
  const st = (id: string, src: string, company: string, o: Record<string, unknown>) => ({
    id, user_id: "u1", organization_id: null, company, company_type: "w2", pay_frequency: "monthly", custom_interval_days: null,
    start_date: "2026-07-01", end_date: "2027-12-01", paycheck_amount: 20_000, taxes_withheld: 4_000, retirement_401k: 0, employer_retirement_contribution: 0,
    pre_tax_deductions: 0, is_active: true, include_in_tax: true, source_id: src, ui_income_subtype: "w2_user", federal_withholding: 4_000, state_withholding: 0,
    ss_withholding: 0, medicare_withholding: 0, healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0, notes: "",
    forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: TODAY, updated_at: TODAY, ...o,
  });
  db.projected_income_streams = [
    st("st-a", A, "Hospital A", {}),
    st("st-b", B, "Hospital B", { medicare_withholding: 500, taxes_withheld: 4_500, notes: "Per offer letter\n[paycheckmd-payroll:manual]" }),
    st("st-c", C, "Hospital C", { paycheck_amount: 10_000, federal_withholding: 2_000, ss_withholding: 600, medicare_withholding: 140, taxes_withheld: 2_740 }),
    st("st-biz", BIZ, "Locums LLC", { company_type: "1099_schedule_c", paycheck_amount: 5_000, federal_withholding: 0, taxes_withheld: 0, additional_tax_reserve: 1_500 }),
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
vi.mock("@/hooks/useFeatureAccess", () => ({ useFeatureAccess: () => ({ accessStatus: () => "allowed" }) }));

import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { generateYearScopedProjectedPaychecks, getProjectedTotals } from "@/hooks/useProjectedIncome";
import { buildSnapshotPlanner } from "@/lib/aiFinancialSnapshot";
import { applyPayrollTax, resolveOccurrence } from "../../supabase/functions/planner-convert-daily/calc";

const r2 = (n: number) => Math.round(n * 100) / 100;
const sum = (xs: number[]) => r2(xs.reduce((s, x) => s + x, 0));

async function run(taxYear: number) {
  for (const k of Object.keys(db)) delete db[k];
  seed();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useTaxEstimate({ taxYear }), { wrapper });
  await waitFor(() => expect(result.current.payrollTaxReconciliation?.paychecks.length ?? 0).toBeGreaterThan(0), { timeout: 5000 });
  const estimate = result.current as any;
  // What the Income Planner shows: its own generator, priced by the shared payroll pass.
  const planner = generateYearScopedProjectedPaychecks(db.projected_income_streams as any, [], db.income_entries as any, [], [], [], undefined,
    { periods: [] } as any, undefined, undefined, taxYear, {}, COMPANIES as any).filter((p) => p.matchStatus === "active");
  const exported = buildSnapshotPlanner(estimate.recordSelection.actualPlusPlanned, db.projected_income_streams as any, COMPANIES as any, taxYear)!;
  return { estimate, planner, exported, full: estimate.payrollTaxReconciliation, actual: estimate.payrollTaxReconciliationActual };
}

describe("scheduled payroll withholding — Planner, forecast reconciliation and export agree", () => {
  beforeEach(() => { for (const k of Object.keys(db)) delete db[k]; });
  afterAll(() => { vi.useRealTimers(); });

  for (const year of [2026, 2027]) {
    it(`${year}: one Social Security and Medicare figure per paycheck, take-home reduced once`, async () => {
      const { planner, exported, full, actual, estimate } = await run(year);
      const snapshot = JSON.stringify(db);
      const months = year === 2026 ? 6 : 12;
      const of = (id: string) => planner.filter((p) => p.streamId === id);
      expect(planner).toHaveLength(months * 4);

      // Automatic: 6.2% until this employer's wage base, 1.45% plus 0.9% above $200,000 — and off take-home once.
      const a = of("st-a");
      const base = year === 2026 ? 184_500 : 192_300, recordedA = year === 2026 ? 100_000 : 0;
      expect(a[0]).toMatchObject({ ssWithholding: 1_240, medicareWithholding: 290, netAmount: 14_470 });
      expect(sum(a.map((p) => p.ssWithholding!))).toBe(r2((base - recordedA) * 0.062));
      expect(sum(a.map((p) => p.medicareWithholding!))).toBe(r2(months * 290 + (recordedA + months * 20_000 - 200_000) * 0.009));
      for (const p of a) {
        expect(p.payrollTax).toMatchObject({ fixed: false, socialSecurityCalculated: true, medicareCalculated: true });
        expect(p.netAmount).toBe(r2(20_000 - 4_000 - p.ssWithholding! - p.medicareWithholding!));
        expect(p.taxesWithheld).toBe(r2(4_000 + p.ssWithholding! + p.medicareWithholding!));
      }
      // Typed in: the explicit $0 Social Security and $500 Medicare stay on every paycheck, above $200,000 too.
      for (const p of of("st-b")) {
        expect(p).toMatchObject({ ssWithholding: 0, medicareWithholding: 500, netAmount: 15_500 });
        expect(p.payrollTax).toMatchObject({ fixed: true, additionalMedicare: 0 });
      }
      // The schedule's own saved amounts are kept as saved.
      for (const p of of("st-c")) expect(p).toMatchObject({ ssWithholding: 600, medicareWithholding: 140, netAmount: 7_260 });
      // Non-payroll income carries no payroll tax and its reserve is not a deduction from the deposit.
      for (const p of of("st-biz")) { expect(p.payrollTax).toBeUndefined(); expect(p.netAmount).toBe(5_000); }

      // Forecast reconciliation: the same figure for every scheduled W-2 paycheck.
      const w2 = planner.filter((p) => p.streamId !== "st-biz");
      expect(full.paychecks).toHaveLength(w2.length);
      const key: Record<string, string> = { "st-a": "hospital a", "st-b": "hospital b", "st-c": "hospital c" };
      for (const p of w2) {
        const row = full.paychecks.find((x: any) => x.date === p.date && x.employerKey === key[p.streamId]);
        expect([p.streamId, p.date, row.socialSecurity, r2(row.medicare + row.additionalMedicare)]).toEqual([p.streamId, p.date, p.ssWithholding, p.medicareWithholding]);
      }
      for (const [id, k] of Object.entries(key)) {
        const e = full.employers.find((x: any) => x.key === k);
        expect(e.projectedSocialSecurityWithheld).toBe(sum(of(id).map((p) => p.ssWithholding!)));
        expect(r2(e.medicareWithheld + e.additionalMedicareWithheld)).toBe(sum(of(id).map((p) => p.medicareWithholding!)));
      }
      // The recorded reconciliation still holds recorded paychecks only.
      expect(actual.paychecks).toEqual([]);
      expect(actual.employers.every((e: any) => e.projectedSocialSecurityWithheld === 0)).toBe(true);
      expect(estimate.forecastEstimate.excessSocialSecurityCredit).toBe(full.anticipatedExcessSocialSecurityCredit);

      // Export: the Planner's own figures, payment by payment, and its totals.
      expect(exported.payments).toHaveLength(planner.length);
      const totals = getProjectedTotals(planner, db.projected_income_streams as any, COMPANIES as any);
      expect(sum(exported.payments.map((x) => x.takeHome))).toBe(r2(totals.netIncome));
      expect(r2(exported.annual.netIncome)).toBe(r2(totals.netIncome));
      for (const x of exported.payments) {
        const p = planner.find((q) => q.date === x.date && String(q.streamSourceId) === x.companyId)!;
        if (!x.w2) {
          expect(x).toMatchObject({ socialSecurity: null, medicare: null, additionalMedicare: null, socialSecurityBasis: "not_applicable", medicareBasis: "not_applicable", takeHome: 5_000, taxReserve: 1_500 });
          continue;
        }
        expect([x.date, x.socialSecurity, x.medicare, x.takeHome]).toEqual([p.date, p.ssWithholding, p.medicareWithholding, p.netAmount]);
        expect(x.socialSecurityBasis).toBe(p.streamId === "st-a" ? "calculated" : p.streamId === "st-b" ? "entered" : "saved_on_schedule");
      }
      expect(exported.payments.filter((x) => x.companyId === B).every((x) => x.socialSecurity === 0)).toBe(true); // explicit $0, not null

      // The scheduled job prices the first automatic paycheck the same way.
      const first = a[0];
      const baseline = year === 2026 ? { actualWages: 100_000, actualSocialSecurityWithheld: 6_200 } : undefined;
      const daily: any = applyPayrollTax(resolveOccurrence(db.projected_income_streams[0], undefined, first.date), { w2: true, baseline });
      expect([daily.ssWithholding, daily.medicareWithholding, daily.taxesWithheld]).toEqual([first.ssWithholding, first.medicareWithholding, first.taxesWithheld]);
      seed();
      expect(JSON.stringify(db)).toBe(snapshot); // saved schedules and paychecks untouched
    });
  }
});
