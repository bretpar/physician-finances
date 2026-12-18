/**
 * Stage 1 release blockers: (1) an imported record with saved financial detail
 * is never a cash-only deposit, (2) a failed or partial validation read stops
 * the link before any write, (3) the single accounting record stays primary.
 * Every rejected or failed link is checked for zero database writes.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const db = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  fail: new Set<string>(),
  strip: {} as Record<string, string[]>,
  writes: [] as { table: string; op: string; payload?: any; filters?: any[] }[],
}));

vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const st = { op: "select", filters: [] as any[], single: false, write: null as any };
    const b: any = {};
    for (const m of ["select", "neq", "or", "is", "order", "limit", "not"]) b[m] = () => b;
    for (const m of ["eq", "in"]) b[m] = (col: string, val: any) => { st.filters.push([m, col, val]); return b; };
    for (const m of ["insert", "update", "upsert", "delete"]) {
      b[m] = (payload?: any) => {
        st.op = m;
        st.write = { table, op: m, payload, filters: st.filters };
        db.writes.push(st.write);
        return b;
      };
    }
    b.maybeSingle = () => { st.single = true; return b; };
    b.single = b.maybeSingle;
    b.then = (ok: any, bad: any) => {
      let res: any;
      if (st.op !== "select") res = { data: null, error: null };
      else if (db.fail.has(table)) res = { data: null, error: { message: "network request failed" } };
      else {
        let rows = (db.tables[table] || []).filter((r) =>
          st.filters.every(([m, col, val]) => (m === "in" ? val.includes(r[col]) : r[col] === val)),
        );
        const drop = db.strip[table];
        if (drop) rows = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !drop.includes(k))));
        res = { data: st.single ? rows[0] ?? null : rows, error: null };
      }
      return Promise.resolve(res).then(ok, bad);
    };
    return b;
  };
  return {
    supabase: {
      from,
      auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
      rpc: async (name: string) => { db.writes.push({ table: name, op: "rpc" }); return { data: null, error: null }; },
    },
  };
});
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => "org" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { linkTransactionPair, pickCanonicalLinkedRow, useCreateMatchGroup } from "@/hooks/useTransactionMatching";
import { isImportedCashIncomeRow, useCreateIncomeMatchGroup } from "@/hooks/useIncomeMatching";
import {
  CompetingRecordsError, LinkValidationUnavailableError, isAccountingRecord, resolveLinkPrimary, groupEntriesByTransaction,
} from "@/lib/linkCompetingRecords";

const ZERO = {
  federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0, taxes_withheld: 0,
  retirement_401k: 0, employer_retirement_contribution: 0, pre_tax_deductions: 0, healthcare_deduction: 0,
  hsa_contribution: 0, employer_hsa_contribution: 0, fsa_health: 0, fsa_dependent_care: 0, fsa_limited_purpose: 0,
  additional_tax_reserve: 0,
};
/** A bank-import business transaction. */
const tx = (id: string, amount: number, o: Record<string, any> = {}) => ({
  id, amount, transaction_type: "income", status: "active", source_type: "plaid", origin_type: "manual",
  plaid_transaction_ref: `ref-${id}`, transaction_date: "2026-05-07", vendor: "", category: "Uncategorized", notes: null,
  source_id: null, receipt_url: null, recommended_withholding: 0, actual_withholding: 0, linked_group_id: null,
  match_status: "unmatched", account_source: "Checking", created_at: "2026-05-07T00:00:00Z", ...o,
});
const manualTx = (id: string, amount: number, o: Record<string, any> = {}) =>
  tx(id, amount, { source_type: "manual", plaid_transaction_ref: null, vendor: "WWEP", ...o });
/** The income entry saved for a transaction (business) or a Personal Income row (W-2). */
const entry = (id: string, o: Record<string, any> = {}) => ({
  id, linked_transaction_id: null, status: "received", origin_type: "plaid_import", source_bucket: "personal",
  gross_amount: 0, paycheck_amount: 0, deposited_amount: 0, notes: "Imported from Checking", company: "", name: "",
  income_date: "2026-05-07", source_id: null, created_at: "2026-05-07T00:00:00Z", ...ZERO, ...o,
});
const rawDeposit = (id: string, amount: number, o: Record<string, any> = {}) =>
  entry(id, { linked_transaction_id: `bank-${id}`, gross_amount: amount, paycheck_amount: amount, deposited_amount: amount, ...o });

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { mutations: { retry: false } } }) }, children);
const linkGroup = (transactionIds: string[]) => renderHook(() => useCreateMatchGroup(), { wrapper }).result.current.mutateAsync({ transactionIds });
const linkIncome = (entryIds: string[]) => renderHook(() => useCreateIncomeMatchGroup(), { wrapper }).result.current.mutateAsync({ entryIds });
const inserted = (table: string) => db.writes.filter((w) => w.table === table && w.op === "insert").flatMap((w) => [w.payload].flat());

beforeEach(() => {
  db.tables = {};
  db.fail = new Set();
  db.strip = {};
  db.writes = [];
});

const ENRICHMENTS: [string, Record<string, any>][] = [
  ["federal withholding", { federal_withholding: 800 }],
  ["legacy taxes_withheld", { taxes_withheld: 800 }],
  ["employee retirement", { retirement_401k: 750 }],
  ["employer retirement", { employer_retirement_contribution: 1000 }],
  ["pre-tax deductions", { pre_tax_deductions: 120 }],
  ["healthcare deduction", { healthcare_deduction: 90 }],
  ["FSA", { fsa_health: 50 }],
  ["classified amounts in notes", { notes: 'Imported from Checking [paycheckmd-detail:{"postTax":54.4}]' }],
  ["a gross that differs from the deposit", { gross_amount: 5000 }],
];

describe("1. financially enriched imported records are accounting records", () => {
  it("a raw bank import is still a cash-only deposit on both paths", () => {
    expect(isImportedCashIncomeRow(rawDeposit("d", 3900) as any)).toBe(true);
    const mirror = rawDeposit("m", 3180, { linked_transaction_id: "d" });
    expect(isAccountingRecord(tx("d", 3180), [mirror])).toBe(false);
    expect(isAccountingRecord(tx("d", 3180), undefined)).toBe(false);
  });

  it.each(ENRICHMENTS)("W-2 and business: an import carrying %s is not cash-only", (_label, extra) => {
    // W-2: the explicit import tag used to win before any saved detail was read.
    expect(isImportedCashIncomeRow(rawDeposit("d", 3900, extra) as any)).toBe(false);
    // Business: same rule, same fields, read from the deposit's saved entry.
    expect(isAccountingRecord(tx("d", 3900), [rawDeposit("m", 3900, { linked_transaction_id: "d", ...extra })])).toBe(true);
  });

  it("legacy rows: detail on an entry already marked merged still protects the record; a deleted entry does not", () => {
    const detail = { employer_retirement_contribution: 1000 };
    expect(isAccountingRecord(tx("d", 3180), [rawDeposit("m", 3180, { status: "merged", ...detail })])).toBe(true);
    expect(isAccountingRecord(tx("d", 3180), [rawDeposit("m", 3180, { status: "deleted", ...detail })])).toBe(false);
    const byTx = groupEntriesByTransaction([rawDeposit("m", 3180, { linked_transaction_id: "d", status: "merged", ...detail })]);
    expect(resolveLinkPrimary([tx("d", 3180), tx("d2", 300)], byTx)).toMatchObject({ kind: "primary", record: { id: "d" } });
  });

  it("W-2: linking a paycheck with an enriched import is refused with zero writes", async () => {
    db.tables.income_entries = [
      entry("stub", { origin_type: "manual", notes: "", gross_amount: 5000, deposited_amount: 3900, federal_withholding: 800 }),
      rawDeposit("enriched", 3900, { retirement_401k: 300 }),
    ];
    db.tables.income_entry_links = [];
    await expect(linkIncome(["stub", "enriched"])).rejects.toBeInstanceOf(CompetingRecordsError);
    expect(db.writes).toEqual([]);
  });

  it("business: a payment and an enriched imported deposit are refused with zero writes (group and pair)", async () => {
    db.tables.transactions = [manualTx("pay", 6840), tx("dep", 3180)];
    db.tables.income_entries = [rawDeposit("m", 3180, { linked_transaction_id: "dep", employer_retirement_contribution: 1000 })];
    db.tables.transaction_links = [];
    await expect(linkGroup(["pay", "dep"])).rejects.toBeInstanceOf(CompetingRecordsError);
    await expect(linkTransactionPair({ manualTxId: "pay", plaidTxId: "dep", confidence: "Strong match" } as any)).rejects.toBeInstanceOf(CompetingRecordsError);
    expect(db.writes).toEqual([]);
  });
});

describe("2. validation that cannot be completed stops the link before any write", () => {
  const business = () => {
    db.tables.transactions = [manualTx("pay", 6840), tx("dep", 3180)];
    db.tables.income_entries = [rawDeposit("m", 3180, { linked_transaction_id: "dep" })];
    db.tables.transaction_links = [];
  };
  const personal = () => {
    db.tables.income_entries = [
      entry("stub", { origin_type: "manual", notes: "", gross_amount: 5000, deposited_amount: 3900, federal_withholding: 800 }),
      rawDeposit("dep", 3900),
    ];
    db.tables.income_entry_links = [];
  };
  const expectUnavailable = async (p: Promise<unknown>) => {
    const err = await p.then(() => null, (e) => e);
    expect(err).toBeInstanceOf(LinkValidationUnavailableError);
    expect(err.retryable).toBe(true);
    expect(err.message).toMatch(/nothing was changed.*try again/i);
    expect(db.writes).toEqual([]);
  };

  it("direct pair: a failed detail read, then a partial one", async () => {
    business();
    db.fail.add("income_entries");
    await expectUnavailable(linkTransactionPair({ manualTxId: "pay", plaidTxId: "dep", confidence: "Strong match" } as any));
    db.fail.clear();
    db.strip.income_entries = ["employer_retirement_contribution"];
    await expectUnavailable(linkTransactionPair({ manualTxId: "pay", plaidTxId: "dep", confidence: "Strong match" } as any));
    db.strip = {};
    db.fail.add("transactions");
    await expectUnavailable(linkTransactionPair({ manualTxId: "pay", plaidTxId: "dep", confidence: "Strong match" } as any));
  });

  it("group creation: a failed detail read, then a partial one; a retry afterwards links", async () => {
    business();
    db.fail.add("income_entries");
    await expectUnavailable(linkGroup(["pay", "dep"]));
    db.fail.clear();
    db.strip.income_entries = ["taxes_withheld"];
    await expectUnavailable(linkGroup(["pay", "dep"]));
    db.strip = {};
    await linkGroup(["pay", "dep"]);
    expect(inserted("transaction_links")).toMatchObject([{ manual_transaction_id: "pay", plaid_transaction_record_id: "dep" }]);
  });

  it("incremental linking: failed link-history or detail reads never fall back to a new group", async () => {
    business();
    db.tables.transactions.push(tx("dep2", 3360));
    db.tables.transaction_links = [{ id: "l1", manual_transaction_id: "pay", plaid_transaction_record_id: "dep", linked_group_id: "g", status: "linked", created_by_user: true }];
    db.fail.add("transaction_links");
    await expectUnavailable(linkGroup(["pay", "dep2"]));
    db.fail = new Set(["income_entries"]);
    await expectUnavailable(linkGroup(["pay", "dep2"]));
  });

  it("W-2 paychecks: failed or partial reads, new and incremental", async () => {
    personal();
    db.fail.add("income_entries");
    await expectUnavailable(linkIncome(["stub", "dep"]));
    db.fail.clear();
    db.strip.income_entries = ["retirement_401k"];
    await expectUnavailable(linkIncome(["stub", "dep"]));
    db.strip = {};
    db.fail.add("income_entry_links");
    await expectUnavailable(linkIncome(["stub", "dep"]));
  });
});

describe("3. the single accounting record stays primary", () => {
  it("business group: an enriched import outranks an older, better-described deposit", async () => {
    const older = tx("old", 3360, { created_at: "2026-01-01T00:00:00Z", vendor: "ACH WWEP PAYROLL", category: "Income", notes: "May payment", receipt_url: "r.pdf", source_id: "s" });
    const enriched = tx("rich", 3180, { created_at: "2026-06-01T00:00:00Z" });
    db.tables.transactions = [older, enriched];
    db.tables.income_entries = [rawDeposit("m", 3180, { linked_transaction_id: "rich", gross_amount: 6840, paycheck_amount: 6840, retirement_401k: 750, company: "" })];
    db.tables.transaction_links = [];
    // Origin, age and descriptive metadata alone would have kept the other row.
    expect(pickCanonicalLinkedRow([older, { ...enriched, incomeEnrichmentScore: 2 }] as any).id).toBe("old");
    await linkGroup(["old", "rich"]);
    expect(inserted("transaction_links")).toMatchObject([{ manual_transaction_id: "rich", plaid_transaction_record_id: "old" }]);
    const merged = db.writes.filter((w) => w.table === "transactions" && w.payload?.status === "merged");
    expect(merged.map((w) => w.filters)).toEqual([[["in", "id", ["old"]]]]);
  });

  it("direct pair: the enriched record is kept even when it is passed as the deposit side", async () => {
    db.tables.transactions = [tx("cash", 3360, { created_at: "2026-01-01T00:00:00Z", vendor: "ACH" }), tx("rich", 3180)];
    db.tables.income_entries = [rawDeposit("m", 3180, { linked_transaction_id: "rich", employer_retirement_contribution: 1000 })];
    db.tables.transaction_links = [];
    await linkTransactionPair({ manualTxId: "cash", plaidTxId: "rich", confidence: "Strong match" } as any);
    expect(inserted("transaction_links")).toMatchObject([{ manual_transaction_id: "rich", plaid_transaction_record_id: "cash" }]);
    const merged = db.writes.filter((w) => w.table === "transactions" && w.payload?.status === "merged");
    expect(merged.every((w) => JSON.stringify(w.filters).includes("cash") && !JSON.stringify(w.filters).includes("rich"))).toBe(true);
  });

  it("W-2: an enriched import is the kept paycheck over an older, better-described raw deposit", async () => {
    db.tables.income_entries = [
      rawDeposit("old", 3900, { created_at: "2026-01-01T00:00:00Z", company: "VA", source_id: "s", notes: "Imported from Checking - payroll" }),
      rawDeposit("rich", 3900, { created_at: "2026-06-01T00:00:00Z", gross_amount: 5000, federal_withholding: 800 }),
    ];
    db.tables.income_entry_links = [];
    await linkIncome(["old", "rich"]);
    expect(inserted("income_entry_links")).toMatchObject([{ canonical_entry_id: "rich", merged_entry_id: "old" }]);
    const merged = db.writes.filter((w) => w.table === "income_entries" && w.payload?.status === "merged");
    expect(merged.map((w) => w.filters)).toEqual([[["in", "id", ["old"]]]]);
  });

  it("several accounting records are rejected without modifying anything", async () => {
    db.tables.transactions = [tx("a", 3180), tx("b", 3360), tx("c", 300)];
    db.tables.income_entries = [
      rawDeposit("ma", 3180, { linked_transaction_id: "a", retirement_401k: 750 }),
      rawDeposit("mb", 3360, { linked_transaction_id: "b", federal_withholding: 400 }),
    ];
    db.tables.transaction_links = [];
    await expect(linkGroup(["a", "b", "c"])).rejects.toBeInstanceOf(CompetingRecordsError);
    expect(db.writes).toEqual([]);
  });

  it("incremental: an accounting record added to a payment kept as a bare deposit is refused, zero writes", async () => {
    db.tables.transactions = [tx("d1", 3180), tx("d2", 3360), manualTx("pay", 6840)];
    db.tables.income_entries = [];
    db.tables.transaction_links = [{ id: "l1", manual_transaction_id: "d1", plaid_transaction_record_id: "d2", linked_group_id: "g", status: "linked", created_by_user: true }];
    const err = await linkGroup(["d1", "pay"]).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(CompetingRecordsError);
    expect(err.message).toMatch(/has to be the record that is kept/);
    expect(db.writes).toEqual([]);
  });

  it("split deposits still link: one payment keeps its three deposits", async () => {
    db.tables.transactions = [manualTx("pay", 6840), tx("d1", 3180), tx("d2", 3360), tx("d3", 300)];
    db.tables.income_entries = ["d1", "d2", "d3"].map((d, i) => rawDeposit(`m${i}`, [3180, 3360, 300][i], { linked_transaction_id: d }));
    db.tables.transaction_links = [];
    await linkGroup(["pay", "d1", "d2", "d3"]);
    const links = inserted("transaction_links");
    expect(links.map((l) => l.plaid_transaction_record_id).sort()).toEqual(["d1", "d2", "d3"]);
    expect(links.every((l) => l.manual_transaction_id === "pay")).toBe(true);
  });
});
