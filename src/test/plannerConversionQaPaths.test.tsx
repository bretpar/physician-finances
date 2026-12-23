import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, renderHook, screen, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { DuplicateConversionsReview } from "@/components/DuplicateConversionsReview";
import { buildPlannerOccurrenceConvertInput, generateYearScopedProjectedPaychecks, useConfirmSuggestedMatch, useManualPlannerConvert } from "@/hooks/useProjectedIncome";
import { readPayrollDetail, withPayrollDetail } from "@/lib/payrollDetail";

type Row = Record<string, any>;
const state = vi.hoisted(() => ({ db: {} as Record<string, Row[]>, ops: [] as Array<{ table: string; kind: string; payload: Row; filters: Row }> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => "fixture-org" }));
vi.mock("@/lib/plaidTransactionExclusion", () => ({ excludeLinkedTransactionForIncomeEntry: vi.fn(async () => {}) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  auth: { getUser: async () => ({ data: { user: { id: "fixture-user" } } }) },
  from: (table: string) => {
    let kind = "select";
    let payload: Row = {};
    const filters: Row = {};
    let executed: any;
    const run = () => {
      if (executed) return executed;
      const rows = state.db[table] ??= [];
      const matches = rows.filter((r) => Object.entries(filters).every(([k,v]) => r[k] === v));
      let data = matches;
      if (kind !== "select") {
        state.ops.push({ table, kind, payload, filters: { ...filters } });
        if (kind === "insert") { const r = { id: `${table}-new`, ...payload }; rows.push(r); data = [r]; }
        if (kind === "update") { matches.forEach((r) => Object.assign(r, payload)); }
        if (kind === "delete") state.db[table] = rows.filter((r) => !matches.includes(r));
      }
      return executed = { data, error: null };
    };
    const chain: any = {
      select: () => chain, order: () => chain, limit: () => chain,
      eq: (k: string,v: any) => { filters[k] = v; return chain; },
      gte: () => chain, lte: () => chain,
      insert: (p: Row) => { kind = "insert"; payload = p; return chain; },
      update: (p: Row) => { kind = "update"; payload = p; return chain; },
      delete: () => { kind = "delete"; return chain; },
      maybeSingle: async () => { const r = run(); return { ...r, data: r.data[0] ?? null }; },
      single: async () => { const r = run(); return { ...r, data: r.data[0] ?? null }; },
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve,reject),
    };
    return chain;
  },
} }));
const wrapper = ({ children }: { children: React.ReactNode }) => {
  const [qc] = React.useState(() => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }));
  return <MemoryRouter><QueryClientProvider client={qc}>{children}</QueryClientProvider></MemoryRouter>;
};
const baseStream = (): Row => ({
  id: "s1", user_id: "fixture-user", organization_id: "fixture-org", source_id: "c1", company: "Fixture Business",
  company_type: "1099_schedule_c", ui_income_subtype: "1099_schedule_c", pay_frequency: "single",
  start_date: "2027-04-15", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 5000, taxes_withheld: 0, retirement_401k: 500, employer_retirement_contribution: 100,
  pre_tax_deductions: 0, healthcare_deduction: 200, hsa_contribution: 0,
  federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0,
  additional_tax_reserve: 50, notes: withPayrollDetail("schedule", { healthNondeductible: true }),
});
const occurrences = () => generateYearScopedProjectedPaychecks(state.db.projected_income_streams as any,
  state.db.projected_bonus_events as any, [], state.db.projected_income_overrides as any, [], [], undefined,
  null, undefined, undefined, 2027);
beforeEach(() => {
  cleanup(); state.ops.length = 0;
  state.db = { projected_income_streams: [baseStream()], projected_bonus_events: [], projected_income_overrides: [],
    planner_conversions: [], income_entries: [], transactions: [], company_closure_periods: [],
    companies: [{ id: "c1", name: "Fixture Business", company_type: "1099_schedule_c", employee_role: "self", advanced_field_visibility: {} }] };
});

describe("three Planner conversion QA paths", () => {
  it("Convert anyway saves the resolved individual override and its nondeductible insurance details", async () => {
    state.db.projected_income_streams[0].notes = withPayrollDetail("schedule", {});
    state.db.projected_income_overrides = [{ id: "ov1", stream_id: "s1", override_date: "2027-04-15", action: "modify",
      paycheck_amount: 3000, taxes_withheld: 0, retirement_401k: 250, employer_retirement_contribution: 75,
      pre_tax_deductions: 230, healthcare_deduction: 200, hsa_contribution: 0, additional_tax_reserve: 25,
      federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0,
      has_detailed_breakdown: true, notes: withPayrollDetail("override", { healthNondeductible: true, postTax: 20, fund: { ee: "after" } }) }];
    state.db.planner_conversions = [{ id: "duplicate1", stream_id: "s1", bonus_event_id: null,
      occurrence_date: "2027-04-15", ledger_bucket: "business", status: "duplicate_skipped" }];
    render(<DuplicateConversionsReview />, { wrapper });
    fireEvent.click(await screen.findByRole("button", { name: /^Review$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Convert anyway$/ }));
    await waitFor(() => expect(state.db.income_entries).toHaveLength(1));
    const saved = state.db.income_entries[0];
    expect(saved.gross_amount).toBe(3000);
    expect(saved.retirement_401k).toBe(250);
    expect(saved.employer_retirement_contribution).toBe(75);
    expect(saved.healthcare_deduction).toBe(200);
    expect(saved.pre_tax_deductions).toBe(30);
    expect(saved.additional_tax_reserve).toBe(25);
    expect(saved.deposited_amount).toBe(2750);
    expect(readPayrollDetail(saved.notes)).toEqual({ healthNondeductible: true, postTax: 20, fund: { ee: "after" } });
    expect(state.db.planner_conversions[0].transaction_id).toBe(saved.linked_transaction_id);
  });

  it("reusing a linked income entry saves the current designation in both directions without duplicates", async () => {
    state.db.transactions = [{ id: "bank1", amount: 4200, account_source: "Fixture Bank" }];
    state.db.income_entries = [{ id: "mirror1", linked_transaction_id: "bank1", notes: "legacy", healthcare_deduction: 200 }];
    const { result } = renderHook(() => useManualPlannerConvert(), { wrapper });
    for (const nondeductible of [true, false]) {
      state.db.projected_income_streams[0].notes = withPayrollDetail("schedule", nondeductible ? { healthNondeductible: true } : {});
      state.db.planner_conversions = [];
      const p = occurrences()[0];
      await result.current.mutateAsync({ ...buildPlannerOccurrenceConvertInput(p, "business"), existingTransactionId: "bank1" });
      expect(state.db.income_entries).toHaveLength(1);
      expect(state.db.income_entries[0].id).toBe("mirror1");
      expect(!!readPayrollDetail(state.db.income_entries[0].notes).healthNondeductible).toBe(nondeductible);
      expect(state.db.income_entries[0].healthcare_deduction).toBe(200);
      expect(state.db.income_entries[0].deposited_amount).toBe(4200);
      expect(state.db.income_entries[0].linked_transaction_id).toBe("bank1");
    }
    expect(state.ops.filter((o) => o.kind === "insert" && o.table === "income_entries")).toHaveLength(0);
    expect(state.db.transactions[0].amount).toBe(4200);
  });

  it("confirming a suggested bonus uses its own amounts and conversion identity, not parent deductions", async () => {
    state.db.projected_bonus_events = [{ id: "bonus1", stream_id: "s1", name: "Bonus", amount: 1000,
      taxes_withheld: 100, scheduled_date: "2027-04-15", frequency: "one-time" }];
    state.db.transactions = [{ id: "bank-bonus", amount: 900, transaction_date: "2027-04-15", user_id: "fixture-user" }];
    const bonus = occurrences().find((p) => p.type === "bonus")!;
    const { result } = renderHook(() => useConfirmSuggestedMatch(), { wrapper });
    await result.current.mutateAsync({ streamId: "s1", bonusEventId: "bonus1", occurrence: bonus,
      occurrenceDate: bonus.date, incomeEntryId: "bank-bonus", ledgerBucket: "business" });
    const saved = state.db.income_entries[0];
    expect(saved.gross_amount).toBe(1000);
    expect(saved.taxes_withheld).toBe(100);
    expect(saved.deposited_amount).toBe(900);
    for (const k of ["healthcare_deduction", "hsa_contribution", "pre_tax_deductions", "retirement_401k", "employer_retirement_contribution", "additional_tax_reserve"]) expect(saved[k]).toBe(0);
    expect(readPayrollDetail(saved.notes)).toEqual({});
    expect(state.db.planner_conversions[0]).toMatchObject({ stream_id: null, bonus_event_id: "bonus1", transaction_id: "bank-bonus" });
    expect(state.db.projected_income_streams[0].paycheck_amount).toBe(5000);
    expect(state.db.projected_income_streams[0].healthcare_deduction).toBe(200);
  });
});

describe("five Planner conversion QA defects (after 7598613c)", () => {
  const movedOverride = (): Row => ({ id: "ov1", stream_id: "s1", override_date: "2027-04-15", new_date: "2027-04-20", action: "modify",
    paycheck_amount: 6200, taxes_withheld: 0, retirement_401k: 300, employer_retirement_contribution: 0, pre_tax_deductions: 0,
    healthcare_deduction: 250, hsa_contribution: 0, federal_withholding: 0, state_withholding: 0, ss_withholding: 0,
    medicare_withholding: 0, additional_tax_reserve: 0, has_detailed_breakdown: false,
    notes: withPayrollDetail("edit", { healthNondeductible: true }) });

  it.each([["from the Planner row", true], ["from Taxes match review", false]])(
    "1. a moved payment confirmed %s keeps its own gross, deductions and insurance choice", async (_label, withOccurrence) => {
      state.db.projected_income_streams[0].notes = "";
      state.db.projected_income_overrides = [movedOverride()];
      state.db.transactions = [{ id: "bank-1", amount: 5500, transaction_date: "2027-04-20", user_id: "fixture-user" }];
      const moved = occurrences().find((p) => p.type === "paycheck")!;
      expect(moved.date).toBe("2027-04-20");
      const { result } = renderHook(() => useConfirmSuggestedMatch(), { wrapper });
      await result.current.mutateAsync({ streamId: "s1", occurrence: withOccurrence ? moved : undefined,
        occurrenceDate: "2027-04-20", incomeEntryId: "bank-1", ledgerBucket: "business" });
      const saved = state.db.income_entries[0];
      expect(saved.gross_amount).toBe(6200);
      expect(saved.retirement_401k).toBe(300);
      expect(saved.healthcare_deduction).toBe(250);
      expect(readPayrollDetail(saved.notes).healthNondeductible).toBe(true);
      expect(saved.deposited_amount).toBe(5500);
      expect(state.db.projected_income_overrides[0]).toMatchObject({ paycheck_amount: 6200, new_date: "2027-04-20" });
    });

  it("2. a manually recorded W-2 bonus saves its own withholding and net, not the paycheck's", async () => {
    Object.assign(state.db.projected_income_streams[0], { company_type: "w2", ui_income_subtype: "w2", notes: "",
      taxes_withheld: 1050, federal_withholding: 650, state_withholding: 200, ss_withholding: 300, medicare_withholding: 100,
      healthcare_deduction: 200, retirement_401k: 500, additional_tax_reserve: 50 });
    state.db.companies[0].company_type = "w2";
    state.db.projected_bonus_events = [{ id: "bonus1", stream_id: "s1", name: "Bonus", amount: 2000,
      taxes_withheld: 440, scheduled_date: "2027-05-10", frequency: "one-time" }];
    const bonus = occurrences().find((p) => p.type === "bonus")!;
    const { result } = renderHook(() => useManualPlannerConvert(), { wrapper });
    await result.current.mutateAsync(buildPlannerOccurrenceConvertInput(bonus, "personal"));
    const saved = state.db.income_entries[0];
    expect(saved.gross_amount).toBe(2000);
    expect(saved.taxes_withheld).toBe(bonus.taxesWithheld);
    expect(saved.deposited_amount).toBe(bonus.netAmount);
    expect(saved.deposited_amount).toBe(2000 - bonus.taxesWithheld);
    expect(saved.federal_withholding).not.toBe(650);
    expect(saved.state_withholding).toBe(0);
    for (const k of ["healthcare_deduction", "retirement_401k", "additional_tax_reserve", "pre_tax_deductions"]) expect(saved[k]).toBe(0);
  });

  it("5. recording one quarter of a recurring bonus leaves the later quarters scheduled", async () => {
    state.db.projected_bonus_events = [{ id: "q-bonus", stream_id: "s1", name: "Quarterly", amount: 1000,
      taxes_withheld: 100, scheduled_date: "2027-01-15", frequency: "quarterly" }];
    const bonuses = () => generateYearScopedProjectedPaychecks(state.db.projected_income_streams as any,
      state.db.projected_bonus_events as any, [], [], state.db.planner_conversions as any, [], undefined,
      null, undefined, undefined, 2027).filter((p) => p.type === "bonus");
    expect(bonuses().map((p) => p.date)).toEqual(["2027-01-15", "2027-04-15", "2027-07-15", "2027-10-15"]);
    const { result } = renderHook(() => useManualPlannerConvert(), { wrapper });
    const first = await result.current.mutateAsync(buildPlannerOccurrenceConvertInput(bonuses()[0], "business"));
    expect(first.alreadyExisted).toBe(false);
    expect(bonuses().map((p) => p.matchStatus === "converted")).toEqual([true, false, false, false]);
    // The second quarter is its own conversion, not "already recorded".
    const second = await result.current.mutateAsync(buildPlannerOccurrenceConvertInput(bonuses()[1], "business"));
    expect(second.alreadyExisted).toBe(false);
    expect(state.db.planner_conversions.map((c) => [c.bonus_event_id, c.occurrence_date])).toEqual([
      ["q-bonus", "2027-01-15"], ["q-bonus", "2027-04-15"]]);
    expect(bonuses().map((p) => p.matchStatus === "converted")).toEqual([true, true, false, false]);
    // Recording the same quarter again changes nothing.
    const again = await result.current.mutateAsync(buildPlannerOccurrenceConvertInput(bonuses()[1], "business"));
    expect(again.alreadyExisted).toBe(true);
    expect(state.db.planner_conversions).toHaveLength(2);
  });
});
