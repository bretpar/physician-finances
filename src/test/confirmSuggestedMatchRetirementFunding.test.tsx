import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useConfirmSuggestedMatch } from "@/hooks/useProjectedIncome";
import { readPayrollDetail, withPayrollDetail } from "@/lib/payrollDetail";
import { readRetirementFunding } from "@/lib/paymentCashTreatment";

type Row = Record<string, any>;
type Op = { kind: "insert" | "update"; table: string; payload: Row; filters: Record<string, any> };

const ops: Op[] = [];
let streamRow: Row = {};
let personalRow: Row | null = null;
let businessMirror: Row | null = null;
let transactionRow: Row = {};

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => "org-1" }));
vi.mock("@/lib/plaidTransactionExclusion", () => ({ excludeLinkedTransactionForIncomeEntry: vi.fn(async () => {}) }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
    from: (table: string) => ({
      select: () => {
        const filters: Record<string, any> = {};
        const chain: any = {
          eq: (column: string, value: any) => {
            filters[column] = value;
            return chain;
          },
          limit: () => chain,
          maybeSingle: async () => {
            let data: Row | null = null;
            if (table === "income_entries") data = filters.linked_transaction_id ? businessMirror : personalRow;
            if (table === "projected_income_streams") data = streamRow;
            return { data, error: null };
          },
          single: async () => ({ data: table === "projected_income_streams" ? streamRow : null, error: null }),
          then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return chain;
      },
      insert: (payload: Row) => {
        ops.push({ kind: "insert", table, payload, filters: {} });
        const chain: any = {
          select: () => chain,
          single: async () => ({
            data: { id: table === "planner_conversions" ? "conversion-1" : "new-income" },
            error: null,
          }),
          maybeSingle: async () => ({ data: { id: "new-income" }, error: null }),
          then: (resolve: any) => Promise.resolve({ data: null, error: null }).then(resolve),
        };
        return chain;
      },
      update: (payload: Row) => {
        const op: Op = { kind: "update", table, payload, filters: {} };
        ops.push(op);
        const chain: any = {
          eq: (column: string, value: any) => {
            op.filters[column] = value;
            return chain;
          },
          select: () => chain,
          maybeSingle: async () => ({ data: table === "transactions" ? transactionRow : null, error: null }),
          single: async () => ({ data: table === "transactions" ? transactionRow : null, error: null }),
          then: (resolve: any) => Promise.resolve({ data: null, error: null }).then(resolve),
        };
        return chain;
      },
    }),
  },
}));

const wrapper = ({ children }: { children: React.ReactNode }) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return React.createElement(QueryClientProvider, { client: queryClient }, children);
};

function makeStream(overrides: Row = {}): Row {
  return {
    id: "stream-1",
    company: "Hospital",
    company_type: "w2",
    paycheck_amount: 5000,
    taxes_withheld: 1000,
    retirement_401k: 0,
    employer_retirement_contribution: 0,
    pre_tax_deductions: 0,
    federal_withholding: 1000,
    state_withholding: 0,
    ss_withholding: 0,
    medicare_withholding: 0,
    healthcare_deduction: 0,
    hsa_contribution: 0,
    additional_tax_reserve: 0,
    notes: "",
    source_id: null,
    ui_income_subtype: "w2",
    ...overrides,
  };
}

async function confirm(ledgerBucket: "personal" | "business") {
  const { result } = renderHook(() => useConfirmSuggestedMatch(), { wrapper });
  await result.current.mutateAsync({
    streamId: streamRow.id,
    occurrenceDate: "2026-08-14",
    incomeEntryId: ledgerBucket === "personal" ? "income-w2" : "tx-biz",
    ledgerBucket,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
}

beforeEach(() => {
  ops.length = 0;
  streamRow = {};
  personalRow = null;
  businessMirror = null;
  transactionRow = {};
});

describe("useConfirmSuggestedMatch retirement funding", () => {
  it("keeps a 1099 $400 employer contribution made after deposit and an explicit employee zero", async () => {
    streamRow = makeStream({
      id: "stream-biz",
      company: "WWEP",
      company_type: "1099_schedule_c",
      paycheck_amount: 3360,
      taxes_withheld: 0,
      federal_withholding: 0,
      retirement_401k: 500,
      employer_retirement_contribution: 0,
      source_id: "biz-1",
      ui_income_subtype: "1099_schedule_c",
    });
    transactionRow = {
      id: "tx-biz",
      amount: 3360,
      transaction_date: "2026-05-07",
      vendor: "WWEP",
      source_id: "biz-1",
      company_type: "1099_schedule_c",
      user_id: "user-1",
      organization_id: "org-1",
    };
    businessMirror = {
      id: "mirror-biz",
      origin_type: "manual",
      linked_transaction_id: "tx-biz",
      company: "WWEP",
      source_id: "biz-1",
      gross_amount: 3360,
      paycheck_amount: 3360,
      deposited_amount: 3360,
      retirement_401k: 0,
      employer_retirement_contribution: 400,
      notes: withPayrollDetail("saved payment", { fund: { er: "after" } }),
    };

    await confirm("business");

    const update = ops.find((op) => op.kind === "update" && op.table === "income_entries");
    expect(update).toBeTruthy();
    const saved = { ...businessMirror, ...update!.payload };
    expect(saved.employer_retirement_contribution).toBe(400);
    expect(saved.retirement_401k).toBe(0);
    expect(readRetirementFunding(saved.notes)).toEqual({ er: "after" });
    expect(update!.payload).not.toHaveProperty("employer_retirement_contribution");
    expect(update!.payload).not.toHaveProperty("retirement_401k");
    expect(update!.payload).not.toHaveProperty("notes");
  });

  it("enriches a W-2 bank import with the $250 employer-funded contribution and its funding method", async () => {
    streamRow = makeStream({
      employer_retirement_contribution: 250,
      notes: withPayrollDetail("schedule", { fund: { er: "addition" } }),
    });
    personalRow = {
      id: "income-w2",
      origin_type: "plaid_import",
      linked_transaction_id: "tx-w2",
      notes: "Imported from Chase",
      company: "DFAS",
      gross_amount: 4750,
      paycheck_amount: 4750,
      deposited_amount: 4750,
    };

    await confirm("personal");

    const update = ops.find((op) => op.kind === "update" && op.table === "income_entries");
    expect(update).toBeTruthy();
    expect(update!.payload.employer_retirement_contribution).toBe(250);
    expect(update!.payload.retirement_401k).toBe(0);
    expect(readRetirementFunding(update!.payload.notes)).toEqual({ er: "addition" });
    expect(readPayrollDetail(update!.payload.notes).fund).toEqual({ er: "addition" });
    expect(update!.payload).not.toHaveProperty("deposited_amount");
  });
});
