/**
 * Known deductibility adjustments reach the canonical tax calculation:
 * one $100 business meal is a $50 deduction for AGI, self-employment tax and
 * QBI, counted once. Recorded expenses and Profit & Loss keep $100, and an
 * expense only flagged for review (equipment) is still deducted in full.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date("2026-12-21T12:00:00"));
const TODAY = "2026-12-21";
const LOCUMS = "co-locums";
const COMPANIES = [
  { id: LOCUMS, name: "Locums Practice", companyType: "1099_schedule_c", company_type: "1099_schedule_c", employeeRole: "primary", include_in_tax: true, includeSETaxInRecommendation: true, advancedFieldVisibility: {}, advanced_field_visibility: {} },
];
const db: Record<string, any[]> = {};
const tx = { user_id: "u1", status: "active", vendor: "Locums Practice", entity: "Locums Practice", source_id: LOCUMS, company_type: "1099_schedule_c", excluded_from_reports: false, origin_type: "manual", notes: "" };

function seed(expenseCategory: string | null) {
  db.income_entries = [];
  db.transactions = [
    { ...tx, id: "tx-inc", transaction_type: "income", transaction_date: "2026-03-10", amount: 100_000, category: "Income" },
    ...(expenseCategory ? [{ ...tx, id: "tx-exp", transaction_type: "expense", transaction_date: "2026-04-02", amount: 100, category: expenseCategory, vendor: "Cafe" }] : []),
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
import { buildReportsDataset } from "@/lib/reportsDataset";
import { computeBusinessSummary } from "@/lib/businessSummary";

const r2 = (n: number) => Math.round(n * 100) / 100;

async function run(expenseCategory: string | null) {
  for (const k of Object.keys(db)) delete db[k];
  seed(expenseCategory);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useTaxEstimate(), { wrapper });
  await waitFor(() => expect(result.current.actualEstimate?.agi).toBeGreaterThan(0), { timeout: 8000 });
  const inputs = (result.current.canonicalInputs as any).actualOnlyTaxInputs;
  return { est: result.current.actualEstimate! as any, inputs, transactions: [...db.transactions] };
}

afterAll(() => vi.useRealTimers());

const qbi = (e: any) => e.qbiComputation.perEntity.reduce((s: number, x: any) => s + x.input.qbi, 0);

describe("Reports deductibility rules in the tax calculation", () => {
  it("a $100 business meal produces a $50 deduction for AGI, SE tax and QBI", async () => {
    const none = await run(null);
    const meal = await run("Meals");

    // Deduction: $50, the same figure in the AGI and SE-tax inputs.
    expect(r2(meal.inputs.businessExpenses)).toBe(50);
    expect(r2(meal.inputs.seEligibleBusinessExpenses)).toBe(50);
    expect(r2(meal.est.businessExpenses)).toBe(50);

    // SE tax falls by exactly the SE tax on $50 of net earnings (92.35% × 2.9% above the wage base is
    // not reached here: full 15.3%).
    expect(r2(none.est.seTax.total - meal.est.seTax.total)).toBe(r2(50 * 0.9235 * 0.153));
    // AGI falls by $50 less the smaller half-SE-tax deduction — once, not twice.
    const halfSe = (none.est.seTax.total - meal.est.seTax.total) / 2;
    expect(r2(none.est.agi - meal.est.agi)).toBe(r2(50 - halfSe));
    // QBI follows the same $50 (net of the half-SE-tax change).
    expect(r2(qbi(none.est) - qbi(meal.est))).toBe(r2(50 - halfSe));
  });

  it("Reports agrees, and recorded expenses and Profit & Loss keep the full $100", async () => {
    const meal = await run("Meals");
    const d = buildReportsDataset({ taxYear: 2026, cutoff: TODAY, companies: COMPANIES as any, transactions: meal.transactions as any });
    const w = d.worksheets[0];
    expect(w.totalExpenses).toBe(100);
    expect(w.deductibleExpenses).toBe(50);
    expect(w.adjustmentExpenses).toBe(50);
    expect(w.netProfit).toBe(99_900);
    expect(w.deductibleExpenses).toBe(r2(meal.inputs.businessExpenses));
    const summary = computeBusinessSummary({ transactions: meal.transactions, companies: COMPANIES, taxYear: 2026, asOf: TODAY } as any);
    expect(summary.txExpenses).toBe(100);
    expect(summary.profit).toBe(99_900);
  });

  it("review-flagged equipment remains fully deductible for AGI, SE tax and QBI", async () => {
    const none = await run(null);
    const equipment = await run("Medical Equipment");

    expect(r2(equipment.inputs.businessExpenses)).toBe(100);
    expect(r2(equipment.inputs.seEligibleBusinessExpenses)).toBe(100);
    expect(r2(equipment.est.businessExpenses)).toBe(100);

    const seReduction = none.est.seTax.total - equipment.est.seTax.total;
    expect(r2(seReduction)).toBe(r2(100 * 0.9235 * 0.153));
    const halfSe = seReduction / 2;
    expect(r2(none.est.agi - equipment.est.agi)).toBe(r2(100 - halfSe));
    expect(r2(qbi(none.est) - qbi(equipment.est))).toBe(r2(100 - halfSe));

    // Reports keeps the uncertain amount separate for accountant review; the
    // estimate does not disallow it merely because that review flag exists.
    const d = buildReportsDataset({ taxYear: 2026, cutoff: TODAY, companies: COMPANIES as any, transactions: equipment.transactions as any });
    expect(d.worksheets[0]).toMatchObject({
      totalExpenses: 100,
      deductibleExpenses: 0,
      adjustmentExpenses: 0,
      reviewExpenses: 100,
      netProfit: 99_900,
      taxAdjustedProfit: 100_000,
    });
  });
});
