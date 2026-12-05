/**
 * Integration: tax-year scoping on the real useTaxEstimate loading path.
 * Fixture: $400,000 current-year W-2 wages plus $100,000 prior-year wages,
 * prior-year business receipts, a prior-year investment sale with tax saved
 * and a prior-year tax reserve. Only current-year records may reach the
 * estimate; saved records are never changed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

const Y = new Date().getFullYear();
const TODAY = new Date().toISOString().split("T")[0];
const FUTURE = `${Y}-12-31`;
const SRC = "co-k1";
const db: Record<string, any[]> = {};

function seed() {
  const wage = { source_bucket: "personal", is_actual: true, status: "received", income_type: "w2", ui_income_subtype: "w2_user", tax_category: "w2", company: "Hospital", include_in_tax_estimate: true, pre_tax_deductions: 0, federal_withholding: 0, state_withholding: 0, retirement_401k: 0 };
  db.income_entries = [
    { ...wage, id: "cur", income_date: `${Y}-01-01`, gross_amount: 400_000, paycheck_amount: 400_000 },
    { ...wage, id: "prior", income_date: `${Y - 1}-06-15`, gross_amount: 100_000, paycheck_amount: 100_000, federal_withholding: 20_000, additional_tax_reserve: 2_000 },
    { ...wage, id: "later", income_date: FUTURE, gross_amount: 10_000, paycheck_amount: 10_000 },
    { ...wage, id: "next", income_date: `${Y + 1}-01-15`, gross_amount: 7_000, paycheck_amount: 7_000 },
  ];
  db.transactions = [
    { id: "old-biz", transaction_type: "income", status: "active", source_type: "manual", amount: 50_000, transaction_date: `${Y - 1}-05-01`, source_id: SRC, entity: "K1Co", company_type: "k1_partnership", vendor: "K1Co" },
    { id: "old-exp", transaction_type: "expense", status: "active", source_type: "manual", amount: 9_000, transaction_date: `${Y - 1}-05-02`, source_id: SRC, entity: "K1Co", company_type: "k1_partnership", vendor: "Supplies" },
  ];
  db.investment_income_entries = [
    { id: "old-inv", entry_date: `${Y - 1}-04-01`, investment_income_type: "short_term_sale", asset_name_or_ticker: "VTI", sale_proceeds: 60_000, cost_basis: 40_000, taxable_amount: 20_000, is_qualified_dividend: true, actual_tax_saved: 4_000, notes: "" },
  ];
  db.stock_transactions = [
    { id: "old-stock", sale_date: `${Y - 1}-03-01`, total_sale_amount: 30_000, cost_basis: 20_000, gain_loss: 10_000, sale_type: "short_term", notes: "" },
  ];
  db.tax_savings = [
    { id: "old-save", amount: 3_000, savings_date: `${Y - 1}-03-01` },
    { id: "cur-save", amount: 1_000, savings_date: `${Y}-01-01` },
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
vi.mock("@/contexts/CompanyContext", () => ({
  useCompanies: () => ({ companies: [{ id: SRC, name: "K1Co", company_type: "k1_partnership", include_in_tax: true, apply_business_state_tax: false, advanced_field_visibility: {} }], closureLookup: { periods: [] } }),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, session: { user: { id: "u1" } }, loading: false }) }));
vi.mock("@/hooks/useFeatureAccess", () => ({ useFeatureAccess: () => ({ accessStatus: () => "allowed" }) }));

import { useTaxEstimate } from "@/hooks/useTaxEstimate";

describe("useTaxEstimate — selected tax year only", () => {
  beforeEach(() => { for (const k of Object.keys(db)) delete db[k]; });

  it("$400k current-year wages + $100k prior-year wages → $400k; prior-year business, investments and reserves stay out", async () => {
    seed();
    const snapshot = JSON.stringify(db);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useTaxEstimate(), { wrapper });
    await waitFor(() => expect((result.current.canonicalInputs?.actualOnlyTaxInputs as any)?.personalW2).toBeGreaterThan(0), { timeout: 5000 });

    const actual: any = result.current.canonicalInputs!.actualOnlyTaxInputs;
    const full: any = result.current.canonicalInputs!.includePlannedTaxInputs;
    const futureCounts = FUTURE > TODAY; // Dec 31 itself is no longer "future"

    // Actual: current year through today only.
    expect(actual.personalW2).toBe(futureCounts ? 400_000 : 410_000);
    expect(actual.personalIncome).toBe(actual.personalW2);
    // Full year: adds the future-dated record inside this year, never next year's.
    expect(full.personalW2).toBe(410_000);

    for (const inp of [actual, full]) {
      expect(inp.businessIncome).toBe(0);            // prior-year receipts
      expect(inp.businessExpenses).toBe(0);          // prior-year expenses
      expect(inp.netStockGain).toBe(0);              // prior-year sales (both ledgers)
      expect(inp.longTermCapitalGains).toBe(0);
      expect(inp.netInvestmentIncome).toBe(0);
      expect(inp.personalFederalWithheld).toBe(0);   // prior-year withholding
      expect(inp.taxSavingsSetAside).toBe(1_000);    // only this year's reserve; not $3k + $2k + $4k
    }
    expect(JSON.stringify(db)).toBe(snapshot);       // records untouched
  });
});
