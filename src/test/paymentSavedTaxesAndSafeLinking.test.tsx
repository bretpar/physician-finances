/**
 * (1) Money saved for taxes follows the authoritative payment record, once.
 * (2) Linking deposits can fail safely: nothing is left half-linked and income
 *     is never counted twice, not even while the link is being written.
 * (3) Any linked deposit can be removed, the former primary one included,
 *     without deleting a record or duplicating income.
 * Isolated fixtures on a simulated database that applies every write.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const db = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  /** Return true to make this write fail (nothing is applied). */
  failWrite: null as null | ((w: { table: string; op: string; payload: any; n: number }) => boolean),
  failRead: new Set<string>(),
  writes: [] as { table: string; op: string; payload: any }[],
  /** Called after every applied write. */
  onWrite: null as null | (() => void),
  seq: 0,
  /** Column defaults the real database fills in on insert. */
  defaults: {
    transactions: {
      status: "active", source_type: "manual", origin_type: "manual", plaid_transaction_ref: null, linked_group_id: null,
      match_status: "unmatched", created_at: "2026-05-07T00:00:00Z", receipt_url: null, needs_review: false, excluded_from_reports: false,
    },
    income_entries: {
      origin_type: "manual", source_bucket: "business", gross_amount: 0, created_at: "2026-05-07T00:00:00Z",
      federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0, taxes_withheld: 0,
      fsa_health: 0, fsa_dependent_care: 0, fsa_limited_purpose: 0,
    },
  } as Record<string, any>,
}));

vi.mock("@/integrations/supabase/client", () => {
  const match = (r: any, filters: any[]) =>
    filters.every((f) => {
      if (f[0] === "eq") return r[f[1]] === f[2];
      if (f[0] === "in") return f[2].includes(r[f[1]]);
      if (f[0] === "or") return String(f[1]).split(",").some((c) => { const [col, , val] = c.split("."); return String(r[col]) === val; });
      return true;
    });
  const from = (table: string) => {
    const st = { op: "select", filters: [] as any[], single: false, payload: null as any };
    const b: any = {};
    for (const m of ["neq", "is", "order", "limit", "not"]) b[m] = () => b;
    b.select = () => b;
    for (const m of ["eq", "in"]) b[m] = (col: string, val: any) => { st.filters.push([m, col, val]); return b; };
    b.or = (expr: string) => { st.filters.push(["or", expr]); return b; };
    for (const m of ["insert", "update", "delete"]) b[m] = (payload?: any) => { st.op = m; st.payload = payload; return b; };
    b.maybeSingle = () => { st.single = true; return b; };
    b.single = b.maybeSingle;
    b.then = (ok: any, bad: any) => {
      const rows = (db.tables[table] ||= []);
      let res: any;
      if (st.op === "select") {
        if (db.failRead.has(table)) res = { data: null, error: { message: "network request failed" } };
        else { const out = rows.filter((r) => match(r, st.filters)).map((r) => ({ ...r })); res = { data: st.single ? out[0] ?? null : out, error: null }; }
      } else {
        const n = db.writes.filter((w) => w.table === table && w.op === st.op).length;
        if (db.failWrite?.({ table, op: st.op, payload: st.payload, n })) res = { data: null, error: { message: "write failed" } };
        else {
          db.writes.push({ table, op: st.op, payload: st.payload });
          let data: any = null;
          if (st.op === "insert") {
            const added = [st.payload].flat().map((p) => ({ id: p.id ?? `new-${++db.seq}`, ...(db.defaults[table] || {}), ...p }));
            rows.push(...added);
            data = st.single ? added[0] : added;
          } else if (st.op === "update") {
            for (const r of rows) if (match(r, st.filters)) Object.assign(r, st.payload);
          } else {
            db.tables[table] = rows.filter((r) => !match(r, st.filters));
          }
          res = { data, error: null };
          db.onWrite?.();
        }
      }
      return Promise.resolve(res).then(ok, bad);
    };
    return b;
  };
  return { supabase: { from, auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) }, rpc: async () => ({ data: null, error: null }) } };
});
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => "org" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/incomeEntryHsaSync", () => ({ syncIncomeEntryHsa: vi.fn(), deleteLinkedPayrollHsaForIncomeEntry: vi.fn() }));

import { createMatchGroupForTransactions, releasePrimaryDeposit, useUnlinkMatchGroupItem } from "@/hooks/useTransactionMatching";
import { useAddIncome } from "@/hooks/useIncome";
import { savedForTaxesOfPayment } from "@/lib/taxRecordSelection";
import { resolveLineageForTaxContext } from "@/lib/lineageContext";
import { lineageConfirmationKey } from "@/lib/taxRecordSelection";
import { parseLineageConfirmations } from "@/lib/paymentResolution";
import { isExcludedFromBusiness } from "@/lib/businessExclusion";

const tx = (id: string, amount: number, o: Record<string, any> = {}) => ({
  id, amount, transaction_type: "income", status: "active", source_type: "plaid", origin_type: "manual",
  plaid_transaction_ref: `ref-${id}`, transaction_date: "2026-05-07", vendor: "ACH PAYROLL", category: "Income", notes: null,
  source_id: null, receipt_url: null, recommended_withholding: 0, actual_withholding: 0, linked_group_id: null,
  match_status: "unmatched", account_source: "Checking", created_at: "2026-05-07T00:00:00Z", excluded_from_reports: false, needs_review: false, ...o,
});
const entry = (id: string, txId: string, gross: number, o: Record<string, any> = {}) => ({
  id, linked_transaction_id: txId, paycheck_amount: gross, gross_amount: 0, deposited_amount: 0, retirement_401k: 0,
  employer_retirement_contribution: 0, additional_tax_reserve: 0, income_date: "2026-05-07", company: "WWEP", status: "received", ...o,
});
const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { mutations: { retry: false } } }) }, children);

/** Income counted from the ledger rows alone: active, not excluded. */
const countedIncome = () =>
  (db.tables.transactions || []).filter((t) => t.status === "active" && t.transaction_type === "income" && !isExcludedFromBusiness(t))
    .reduce((s, t) => s + Math.abs(Number(t.amount) || 0), 0);
const row = (id: string) => db.tables.transactions.find((t) => t.id === id)!;
const liveLinks = () => (db.tables.transaction_links || []).filter((l) => l.status === "linked");

beforeEach(() => {
  db.tables = {}; db.failWrite = null; db.failRead = new Set(); db.writes = []; db.onWrite = null; db.seq = 0;
});

/* ───────────────────────── 1. saved for taxes ───────────────────────── */

/** The counted view exactly as the estimate, quarterly tracker and reports build it. */
function counted(txs: any[], entries: any[], confirmedGroups: string[] = []) {
  return resolveLineageForTaxContext({
    activeTransactions: txs.filter((t) => t.status === "active"),
    transactionHistory: txs,
    allIncomeEntries: entries,
    countedIncomeEntries: entries,
    ...parseLineageConfirmations(confirmedGroups.map((g) => ({ item_key: lineageConfirmationKey(g), note: null }))),
  });
}
const savedTotal = (txs: any[]) => txs.reduce((s, t) => s + (Number(t.actual_withholding) || 0), 0);

// WWEP May 7: the payment ($6,840, $1,855 saved for taxes) sits merged behind the $3,180 deposit ($600 on that row).
function may7() {
  const g = "g-may";
  return {
    g,
    txs: [
      tx("pay", 6840, { status: "merged", source_type: "merged", origin_type: "planner_converted", linked_group_id: g, vendor: "WWEP", actual_withholding: 1855 }),
      tx("d1", 3180, { linked_group_id: g, actual_withholding: 600 }),
      tx("d2", 3360, { status: "merged", linked_group_id: g }),
      tx("d3", 300, { status: "merged", linked_group_id: g }),
    ],
    entries: [entry("stub", "pay", 6840, { retirement_401k: 750 }), entry("copy", "d1", 3180, { deposited_amount: 300 })],
  };
}
// A Vituity payment merged behind its deposit, with a saved Net Received proving the pair and an import copy.
function vituity(n: string, gross: number, deposit: number, saved: number) {
  const g = `g-${n}`;
  return {
    g,
    txs: [
      tx(`pay-${n}`, gross, { status: "merged", source_type: "manual", linked_group_id: g, vendor: "Vituity", actual_withholding: saved }),
      tx(`dep-${n}`, deposit, { linked_group_id: g }),
    ],
    entries: [
      entry(`e-${n}`, `pay-${n}`, gross, { deposited_amount: Math.trunc(deposit), retirement_401k: 181.25 }),
      entry(`c-${n}`, `dep-${n}`, deposit),
    ],
  };
}

describe("1. saved for taxes comes from the authoritative payment, once", () => {
  it("May 7 counts $1,855 instead of $600, never $2,455", () => {
    const f = may7();
    const before = JSON.stringify(f);
    const l = counted(f.txs, f.entries);
    const survivor = l.transactions.find((t: any) => t.id === "d1")!;
    expect(survivor.actual_withholding).toBe(1855);
    expect(survivor.lineage_deposit_saved_for_taxes).toBe(600);
    expect(savedTotal(l.transactions)).toBe(1855);
    // The payment's own record carries the reserve; the import copy is gone, so nothing is read twice.
    expect(l.incomeEntries.map((e: any) => e.id)).toEqual(["stub"]);
    expect(l.incomeEntries[0].linked_transaction_id).toBe("d1");
    expect(JSON.stringify(f)).toBe(before);
  });

  it("the three Vituity payments are recognised again: $2,185 + $3,000 + $2,100 = $7,285", () => {
    const v = [vituity("feb", 17770, 14542.98, 2185), vituity("mar", 24228.52, 20807.74, 3000), vituity("apr", 15210, 12059.78, 2100)];
    const txs = v.flatMap((x) => x.txs), entries = v.flatMap((x) => x.entries);
    // The payment record decides with or without a saved confirmation.
    expect(savedTotal(counted(txs, entries).transactions)).toBe(7285);
    const l = counted(txs, entries, v.map((x) => x.g));
    expect(savedTotal(l.transactions)).toBe(7285);
    expect(l.transactions.reduce((s: number, t: any) => s + Math.abs(t.amount), 0)).toBeCloseTo(17770 + 24228.52 + 15210, 2);
  });

  it("November: the payment is already the ledger row, so its $265 stands and the merged deposit's $650 is not added", () => {
    const g = "g-nov";
    const txs = [
      tx("pay", 1520, { source_type: "merged", origin_type: "planner_converted", linked_group_id: g, actual_withholding: 265 }),
      tx("dep", 1474.4, { status: "merged", linked_group_id: g, actual_withholding: 650 }),
    ];
    const entries = [entry("e", "pay", 1520, { deposited_amount: 1474.4 }), entry("c", "dep", 1474.4)];
    const l = counted(txs, entries);
    expect(savedTotal(l.transactions)).toBe(265);
    expect(l.transactions.find((t: any) => t.id === "pay")!.lineage_deposit_saved_for_taxes).toBeUndefined();
  });

  it("an amount entered on the visible deposit row is kept when the payment has none; the two are never added", () => {
    expect(savedForTaxesOfPayment({ actual_withholding: 0 }, { actual_withholding: 600 })).toBe(600);
    expect(savedForTaxesOfPayment({ actual_withholding: 1855 }, { actual_withholding: 600 })).toBe(1855);
    expect(savedForTaxesOfPayment(null, null)).toBe(0);
  });

  it("editing the payment's saved-for-taxes amount is what the totals follow", () => {
    const f = may7();
    f.txs[0].actual_withholding = 2000;
    expect(savedTotal(counted(f.txs, f.entries).transactions)).toBe(2000);
  });
});

/* ───────────────────────── 2. safe linking ───────────────────────── */

const seedUnlinked = () => {
  db.tables.transactions = [
    tx("pay", 6840, { source_type: "manual", plaid_transaction_ref: null, vendor: "WWEP", excluded_from_reports: true }),
    tx("d1", 3180), tx("d2", 3360), tx("d3", 300),
  ];
  db.tables.income_entries = [];
  db.tables.transaction_links = [];
};

describe("2. linking deposits to a payment cannot leave income counted twice", () => {
  it("a completed link: deposits stop counting before the payment is marked linked", async () => {
    seedUnlinked();
    row("pay").excluded_from_reports = false; // an existing counted payment being connected
    const seen: number[] = [];
    db.onWrite = () => seen.push(countedIncome());
    await createMatchGroupForTransactions({ transactionIds: ["pay", "d1", "d2", "d3"] });
    expect(countedIncome()).toBe(6840);
    expect(["d1", "d2", "d3"].map((d) => row(d).status)).toEqual(["merged", "merged", "merged"]);
    // It only ever goes down from the already double-counted start; it never rises.
    expect(Math.max(...seen)).toBeLessThanOrEqual(6840 * 2);
    expect(seen[seen.length - 1]).toBe(6840);
  });

  it.each([
    ["marking the deposits fails", (w: any) => w.table === "transactions" && w.op === "update" && w.payload.status === "merged"],
    ["marking the payment fails", (w: any) => w.table === "transactions" && w.op === "update" && w.payload.status === undefined && w.payload.match_status === "linked"],
  ])("%s: the link is undone and every record is as it was", async (_l, fail) => {
    seedUnlinked();
    const before = JSON.stringify(db.tables.transactions);
    db.failWrite = fail;
    await expect(createMatchGroupForTransactions({ transactionIds: ["pay", "d1", "d2", "d3"] })).rejects.toThrow(/nothing was changed/i);
    expect(JSON.stringify(db.tables.transactions)).toBe(before);
    expect(liveLinks()).toEqual([]);
  });

  const addPayment = (connect: string[]) =>
    renderHook(() => useAddIncome(), { wrapper }).result.current.mutateAsync({
      name: "WWEP", company: "WWEP", income_type: "1099_schedule_c", income_date: "2026-05-07", paycheck_amount: 6840,
      retirement_401k: 750, actual_withholding: 1855, connect_deposit_ids: connect,
    } as any);

  it("recording a new payment for deposits: counted income never exceeds the deposits, then equals the payment", async () => {
    db.tables.transactions = [tx("d1", 3180), tx("d2", 3360), tx("d3", 300)];
    db.tables.income_entries = []; db.tables.transaction_links = [];
    const seen: number[] = [];
    db.onWrite = () => seen.push(countedIncome());
    const res: any = await addPayment(["d1", "d2", "d3"]);
    expect(Math.max(...seen)).toBe(6840);
    expect(countedIncome()).toBe(6840);
    expect(row(res.transactionId)).toMatchObject({ status: "active", excluded_from_reports: false, actual_withholding: 1855 });
    expect(db.tables.income_entries[0]).toMatchObject({ retirement_401k: 750, paycheck_amount: 6840 });
    expect(liveLinks().every((l) => l.manual_transaction_id === res.transactionId)).toBe(true);
  });

  it.each([
    ["the link validation cannot be read", () => { db.failRead.add("transaction_links"); }],
    ["a link write fails part-way", () => { db.failWrite = (w) => w.table === "transactions" && w.op === "update" && w.payload.status === "merged"; }],
  ])("recording a new payment when %s: no payment is left behind and the deposits are unchanged", async (_l, arrange) => {
    db.tables.transactions = [tx("d1", 3180), tx("d2", 3360), tx("d3", 300)];
    db.tables.income_entries = []; db.tables.transaction_links = [];
    const before = JSON.stringify(db.tables.transactions);
    const seen: number[] = [];
    db.onWrite = () => seen.push(countedIncome());
    arrange();
    await expect(addPayment(["d1", "d2", "d3"])).rejects.toThrow(/payment was not saved/i);
    expect(JSON.stringify(db.tables.transactions)).toBe(before);
    expect(db.tables.income_entries).toEqual([]);
    expect(liveLinks()).toEqual([]);
    expect(Math.max(...seen)).toBeLessThanOrEqual(6840);
  });

  it("if even removing the unsaved payment fails, it stays uncounted", async () => {
    db.tables.transactions = [tx("d1", 3180), tx("d2", 3360), tx("d3", 300)];
    db.tables.income_entries = []; db.tables.transaction_links = [];
    db.failRead.add("transaction_links");
    db.failWrite = (w) => w.op === "delete";
    await expect(addPayment(["d1", "d2", "d3"])).rejects.toThrow();
    expect(countedIncome()).toBe(6840);
    expect(db.tables.transactions.find((t) => t.amount === 6840)).toMatchObject({ excluded_from_reports: true });
  });

  it("a payment recorded without deposits is saved and counted as before", async () => {
    db.tables.transactions = []; db.tables.income_entries = [];
    const res: any = await addPayment([]);
    expect(row(res.transactionId).excluded_from_reports).toBe(false);
    expect(countedIncome()).toBe(6840);
  });
});

/* ───────────────────────── 3. removing any deposit ───────────────────────── */

function seedMay7Linked() {
  const f = may7();
  db.tables.transactions = f.txs.map((t) => ({ ...t, match_status: "linked" }));
  db.tables.income_entries = f.entries;
  db.tables.transaction_links = ["pay", "d2", "d3"].map((id, i) => ({
    id: `l${i}`, linked_group_id: f.g, manual_transaction_id: "d1", plaid_transaction_record_id: id, status: "linked", created_by_user: true,
  }));
  return f;
}
/** Income counted with the merge lineage applied, as every total reads it. */
const lineageIncome = () => {
  const l = counted(db.tables.transactions, db.tables.income_entries);
  return l.transactions.filter((t: any) => !isExcludedFromBusiness(t)).reduce((s: number, t: any) => s + Math.abs(t.amount), 0);
};

describe("3. any linked deposit can be removed, the former primary one included", () => {
  it("removing the primary deposit: the payment becomes the ledger row, nothing is deleted, income stays $6,840", async () => {
    const f = seedMay7Linked();
    expect(lineageIncome()).toBe(6840);
    const seen: number[] = [];
    db.onWrite = () => seen.push(lineageIncome());
    await renderHook(() => useUnlinkMatchGroupItem(), { wrapper }).result.current.mutateAsync({ itemId: "d1", groupId: f.g });
    expect(Math.max(...seen)).toBe(6840);
    expect(lineageIncome()).toBe(6840);
    expect(row("pay")).toMatchObject({ status: "active", linked_group_id: f.g, amount: 6840, actual_withholding: 1855 });
    expect(row("d1")).toMatchObject({ status: "active", linked_group_id: null, excluded_from_reports: true, needs_review: true, amount: 3180 });
    expect(["d2", "d3"].map((d) => row(d).status)).toEqual(["merged", "merged"]);
    expect(liveLinks().map((l) => [l.manual_transaction_id, l.plaid_transaction_record_id])).toEqual([["pay", "d2"], ["pay", "d3"]]);
    expect(db.tables.transactions).toHaveLength(4);
    expect(db.tables.income_entries).toHaveLength(2);
    expect(db.writes.some((w) => w.op === "delete")).toBe(false);
    expect(db.tables.income_entries.find((e) => e.id === "stub")).toMatchObject({ retirement_401k: 750, paycheck_amount: 6840 });
  });

  it("a payment with only its primary deposit: both are left unlinked, the payment counted, the deposit as cash", async () => {
    const g = "g1";
    db.tables.transactions = [
      tx("pay", 5000, { status: "merged", source_type: "manual", linked_group_id: g, match_status: "linked" }),
      tx("d1", 4200, { linked_group_id: g, match_status: "linked" }),
    ];
    db.tables.income_entries = [entry("e", "pay", 5000, { retirement_401k: 300 })];
    db.tables.transaction_links = [{ id: "l", linked_group_id: g, manual_transaction_id: "d1", plaid_transaction_record_id: "pay", status: "linked", created_by_user: true }];
    await releasePrimaryDeposit(g, "d1");
    expect(row("pay")).toMatchObject({ status: "active", linked_group_id: null, match_status: "unmatched" });
    expect(row("d1")).toMatchObject({ status: "active", linked_group_id: null, excluded_from_reports: true });
    expect(liveLinks()).toEqual([]);
    expect(countedIncome()).toBe(5000);
  });

  it("a failure while the payment takes over restores the deposit: nothing changes", async () => {
    const f = seedMay7Linked();
    const before = JSON.stringify(db.tables);
    db.failWrite = (w) => w.table === "transactions" && w.op === "update" && w.payload.status === "active" && w.payload.excluded_from_reports === undefined && w.payload.match_status === "linked" && w.n === 1;
    await expect(releasePrimaryDeposit(f.g, "d1")).rejects.toThrow(/nothing was changed/i);
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(lineageIncome()).toBe(6840);
  });

  it("an unreadable link, or a deposit that is the only record of its payment, is refused with no writes", async () => {
    const f = seedMay7Linked();
    db.failRead.add("transactions");
    await expect(releasePrimaryDeposit(f.g, "d1")).rejects.toThrow(/nothing was changed/i);
    db.failRead.clear();
    db.tables.transactions = db.tables.transactions.filter((t) => t.id !== "pay");
    await expect(releasePrimaryDeposit(f.g, "d1")).rejects.toThrow(/only record/i);
    expect(db.writes).toEqual([]);
  });

  it("removing a non-primary deposit still works as before and keeps the payment counted once", async () => {
    const f = seedMay7Linked();
    await renderHook(() => useUnlinkMatchGroupItem(), { wrapper }).result.current.mutateAsync({ itemId: "d3", groupId: f.g });
    expect(row("d3")).toMatchObject({ status: "active", linked_group_id: null, excluded_from_reports: true });
    expect(lineageIncome()).toBe(6840);
  });
});
