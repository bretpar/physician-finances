import { describe, it, expect, vi, afterAll } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date("2027-04-15T12:00:00"));
const TODAY = "2027-04-15";
const COMPANIES: any[] = [];
const db: Record<string, any[]> = {};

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
import { computeStudentLoanInterestDeduction } from "@/lib/studentLoanInterestDeduction";

async function run() {
  for (const key of Object.keys(db)) delete db[key];
  db.tax_settings = [{ id: "ts1", user_id: "u1", filing_status: "single",
    tax_mode: "projected_brackets", student_loan_interest_annual: 2500,
    onboarding_complete: true, last_year_tax: 0, updated_at: TODAY, created_at: TODAY }];
  db.income_entries = [];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const hook = renderHook(() => useTaxEstimate({ taxYear: 2027 }), { wrapper });
  await waitFor(() => expect(hook.result.current.actualEstimate).toBeTruthy());
  await waitFor(() => expect(hook.result.current.canonicalInputs?.includePlannedTaxInputs).toBeTruthy());
  const result = hook.result.current;
  hook.unmount();
  qc.clear();
  return result;
}

afterAll(() => vi.useRealTimers());

describe("student loan interest calculation scope", () => {
  it("empty 2027 actuals have $0 AGI while forecasts retain $2,500 expected interest", async () => {
    const result = await run();
    expect((result.canonicalInputs?.actualOnlyTaxInputs as any).studentLoanInterestPaid).toBe(0);
    expect(result.actualEstimate?.studentLoanInterestDeduction).toBe(0);
    expect(result.actualEstimate?.agi).toBe(0);
    expect((result.canonicalInputs?.includePlannedTaxInputs as any).studentLoanInterestPaid).toBe(2500);
    expect(result.forecastEstimate?.studentLoanInterestDeduction).toBe(2500);
    expect(result.forecastEstimate?.agi).toBe(-2500);
  });

  it("preserves the forecast MAGI phaseout", async () => {
    const result = await run();
    const input = result.canonicalInputs?.includePlannedTaxInputs as any;
    expect(computeStudentLoanInterestDeduction({
      interestPaid: input.studentLoanInterestPaid, magi: 200000,
      filingStatus: input.filingStatus, taxYear: input.taxYear,
    }).deduction).toBe(0);
  });
});
