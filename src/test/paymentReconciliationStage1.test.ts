/**
 * Payment reconciliation, Stage 1: linking never drops accounting detail and
 * historical conflicts are listed. Shapes mirror the audited account
 * (anonymized ids); every expected amount comes from the QA brief.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => "org" }));

import { applyMergeLineageGross } from "@/lib/taxRecordSelection";
import { buildLineageConflictItems, buildNetDifferenceItems } from "@/lib/linkReview";
import { buildAcceptance, computeReconciliation } from "@/lib/depositReconciliation";
import { buildBusinessReconciliation } from "@/hooks/useDepositReconciliation";
import { pickCanonicalLinkedRow } from "@/hooks/useTransactionMatching";
import { isImportedCashIncomeRow } from "@/hooks/useIncomeMatching";
import { findCompetingAccountingRecords, isAccountingRecord, competingRecordsError, CompetingRecordsError } from "@/lib/linkCompetingRecords";

const tx = (id: string, amount: number, o: Record<string, any> = {}) => ({
  id, amount, transaction_type: "income", status: "merged", source_type: "plaid", origin_type: "manual",
  transaction_date: "2026-05-07", vendor: "ACH PAYROLL", ...o,
});
const entry = (id: string, txId: string, gross: number, o: Record<string, any> = {}) => ({
  id, linked_transaction_id: txId, paycheck_amount: gross, gross_amount: 0, deposited_amount: 0, retirement_401k: 0,
  employer_retirement_contribution: 0, income_date: "2026-05-07", company: "WWEP", status: "received", ...o,
});

// WWEP May 7: the planned $6,840 payment was merged under a $3,180 deposit.
function may7() {
  const g = "g-may";
  const txs = [
    tx("pay", 6840, { source_type: "merged", origin_type: "planner_converted", linked_group_id: g, vendor: "WWEP" }),
    tx("d1", 3180, { status: "active", linked_group_id: g }),
    tx("d2", 3360, { linked_group_id: g }),
    tx("d3", 300, { linked_group_id: g }),
  ];
  const entries = [entry("stub", "pay", 6840, { retirement_401k: 750 }), entry("copy", "d1", 3180, { deposited_amount: 3180 })];
  return { txs, entries };
}

function vituity(g: string, gross: number, deposit: number, savedNet: number) {
  const txs = [
    tx(`${g}-plaid`, deposit, { status: "active", linked_group_id: g, source_id: "v" }),
    tx(`${g}-manual`, gross, { source_type: "manual", linked_group_id: g, source_id: "v" }),
  ];
  const entries = [
    entry(`${g}-mirror`, `${g}-plaid`, deposit, { source_id: "v" }),
    entry(`${g}-stub`, `${g}-manual`, gross, { deposited_amount: savedNet, retirement_401k: 150, source_id: "v" }),
  ];
  return { txs, entries };
}

/** A linked 1099 payment with its deposits, as Business Activity builds it. */
function payment(id: string, date: string, gross: number, savedNet: number, deposits: number[], acceptance?: any) {
  const canonical = tx(id, gross, { status: "active", source_type: "manual", origin_type: "planner_converted", transaction_date: date, vendor: "WWEP", linked_group_id: `g-${id}` });
  const items = [
    { itemId: id, transaction: canonical, source: "manual", isCanonical: true },
    ...deposits.map((a, i) => ({ itemId: `${id}-d${i}`, transaction: tx(`${id}-d${i}`, a, { transaction_date: date }), source: "imported" })),
  ] as any[];
  const mirror = new Map([[id, entry(`${id}-e`, id, gross, { deposited_amount: savedNet })]]);
  const acceptances = acceptance ? new Map([[`deposit-diff:business:${id}`, acceptance]]) : undefined;
  return { canonical, rec: buildBusinessReconciliation(canonical, items, mirror, acceptances, undefined)! };
}

describe("historical conflicts appear in Link Review", () => {
  it("WWEP May 7 with a second record carrying its own amounts: $3,660 income-record conflict and $750 unverified retirement, records untouched", () => {
    const { txs, entries } = may7();
    // The counted deposit's own entry has withholding saved on it: two records compete.
    entries[1] = { ...entries[1], federal_withholding: 400 } as any;
    const r = applyMergeLineageGross(txs, entries);
    expect(r.findings[0].status).toBe("ambiguous");
    expect(r.transactions).toBe(txs);
    expect(r.incomeEntries).toBe(entries);
    const [item] = buildLineageConflictItems({ findings: r.findings, incomeEntries: entries });
    expect(item.kind).toBe("income_conflict");
    expect(item.amount).toBe(3660);
    expect(item.date).toBe("2026-05-07");
    expect(item.howCounted).toContain("$6,840.00 gross");
    expect(item.howCounted).toContain("the $3,180.00 bank deposit");
    expect(item.howCounted).toContain("$750.00 employee");
    expect(item.howCounted).toContain("all linked deposits total $6,840.00");
    expect(item.key).toBe("conflict:g-may");
  });

  it("keeps the three confirmed Vituity lineages ($9,798.02) and lists none of them as a conflict", () => {
    const groups = [vituity("a", 17770, 14542.98, 14542), vituity("b", 24228.52, 20807.74, 20807), vituity("c", 15210, 12059.78, 12059)];
    const txs = groups.flatMap((g) => g.txs);
    const entries = groups.flatMap((g) => g.entries);
    const r = applyMergeLineageGross(txs, entries, { confirmedGroupIds: new Set(["a", "b", "c"]) });
    expect(r.findings.map((f) => f.status)).toEqual(Array(3).fill("authoritative_gross_applied"));
    const added = r.findings.reduce((s, f) => s + Math.round((f.countedAfter - f.countedBefore) * 100), 0) / 100;
    expect(added).toBe(9798.02);
    expect(buildLineageConflictItems({ findings: r.findings, incomeEntries: entries })).toEqual([]);
    // Unconfirmed, the same groups are proposals, still not conflicts.
    const pending = applyMergeLineageGross(txs, entries);
    expect(buildLineageConflictItems({ findings: pending.findings, incomeEntries: entries })).toEqual([]);
  });

  it("a normal link (payment kept, deposit's import copy merged) is not a conflict", () => {
    const txs = [
      tx("pay", 1520, { status: "active", source_type: "merged", origin_type: "planner_converted", linked_group_id: "g", vendor: "Vituity" }),
      tx("dep", 1474.4, { linked_group_id: "g" }),
    ];
    const entries = [entry("e", "pay", 1520, { deposited_amount: 1474.4, retirement_401k: 15.5 }), entry("copy", "dep", 1474.4)];
    const r = applyMergeLineageGross(txs, entries);
    expect(r.findings[0].status).toBe("ambiguous");
    expect(buildLineageConflictItems({ findings: r.findings, incomeEntries: entries, transactionHistory: txs })).toEqual([]);
    // May 7 with a competing record is still a conflict with the history supplied; on its own it is simply the payment.
    const plain = may7();
    expect(buildLineageConflictItems({ findings: applyMergeLineageGross(plain.txs, plain.entries).findings, incomeEntries: plain.entries, transactionHistory: plain.txs })).toEqual([]);
    const m = may7();
    m.entries[1] = { ...m.entries[1], federal_withholding: 400 } as any;
    expect(buildLineageConflictItems({ findings: applyMergeLineageGross(m.txs, m.entries).findings, incomeEntries: m.entries, transactionHistory: m.txs })).toHaveLength(1);
  });

  it("WWEP July 9, October 7 and December 8 net differences, with gross and expected net kept apart", () => {
    const july = payment("jul", "2026-07-09", 8130, 7330, [1410, 3360]);
    const oct = payment("oct", "2026-10-07", 9900, 8900, [3180, 6720]);
    const dec = payment("dec", "2026-12-08", 7720, 6970, [3360, 1000]);
    expect(july.rec.reconciliation).toMatchObject({ expectedCents: 733000, receivedCents: 477000, differenceCents: -256000, status: "partially_matched" });
    expect(oct.rec.reconciliation).toMatchObject({ expectedCents: 890000, receivedCents: 990000, differenceCents: 100000, status: "discrepancy" });
    expect(dec.rec.reconciliation).toMatchObject({ expectedCents: 697000, receivedCents: 436000, differenceCents: -261000 });
    const grossById = new Map([["jul", 8130], ["oct", 9900], ["dec", 7720]]);
    const items = buildNetDifferenceItems({ reconciliations: [july.rec, oct.rec, dec.rec], grossById });
    expect(items.map((i) => [i.date, i.amount, i.confirmed])).toEqual([
      ["2026-12-08", 2610, false], ["2026-10-07", 1000, false], ["2026-07-09", 2560, false],
    ]);
    expect(items[2].howCounted).toContain("Gross income $8,130.00 (counted, unchanged)");
    expect(items[2].howCounted).toContain("Expected bank deposit $7,330.00");
    expect(items[2].howCounted).toContain("2 linked deposits totaling $4,770.00");
    // The saved gross on the payment is exactly what it was.
    expect(july.canonical.amount).toBe(8130);
  });

  it("a confirmed difference stays visible as confirmed and reopens when a deposit changes", () => {
    const first = payment("oct", "2026-10-07", 9900, 8900, [3180, 6720]);
    const acceptance = buildAcceptance(8900, first.rec.reconciliation.deposits);
    const accepted = payment("oct", "2026-10-07", 9900, 8900, [3180, 6720], acceptance);
    const [item] = buildNetDifferenceItems({ reconciliations: [accepted.rec] });
    expect(item).toMatchObject({ amount: 1000, confirmed: true });
    const changed = payment("oct", "2026-10-07", 9900, 8900, [3180, 6720, 50], acceptance);
    expect(buildNetDifferenceItems({ reconciliations: [changed.rec] })[0]).toMatchObject({ amount: 1050, confirmed: false });
  });

  it("W-2 paycheck: lists a material net difference, not dropped cents or a reconciled paycheck", () => {
    const rec = (id: string, expectedNet: number, deposits: number[]) => ({
      canonicalId: id, acceptanceKey: `deposit-diff:personal:${id}`, label: "Hospital", date: "2026-06-15", groupId: null,
      reconciliation: computeReconciliation({ expectedNet, deposits: deposits.map((amount, i) => ({ id: `${id}-${i}`, amount, date: null, account: null, label: "" })) }),
    });
    const items = buildNetDifferenceItems({ reconciliations: [rec("w2", 8873.06, [8273.06]), rec("cents", 12190, [12190.73]), rec("ok", 5000, [2000, 3000])] });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: "net:deposit-diff:personal:w2", amount: 600 });
  });
});

describe("new links never drop an accounting record", () => {
  const manual = (id: string, amount: number, o: Record<string, any> = {}) => tx(id, amount, { status: "active", source_type: "manual", vendor: "WWEP", ...o });
  const deposit = (id: string, amount: number) => tx(id, amount, { status: "active" });

  it("1099 split deposits: one payment with several deposits links; nothing competes", () => {
    const rows = [manual("pay", 6840), deposit("d1", 3180), deposit("d2", 3360), deposit("d3", 300)];
    const entries = new Map([["pay", entry("e", "pay", 6840, { retirement_401k: 750 })], ["d1", entry("copy", "d1", 3180, { deposited_amount: 3180 })]]);
    expect(findCompetingAccountingRecords(rows, entries)).toEqual([]);
  });

  it("1099: one deposit against two recorded payments is refused instead of dropping one", () => {
    const rows = [manual("a", 5000), manual("b", 4000), deposit("d", 9000)];
    const competing = findCompetingAccountingRecords(rows, new Map());
    expect(competing.map((r) => r.id)).toEqual(["a", "b"]);
    const err = competingRecordsError(competing);
    expect(err).toBeInstanceOf(CompetingRecordsError);
    expect(err.recordIds).toEqual(["a", "b"]);
    expect(err.message).toContain("$5,000.00");
    expect(err.message).toContain("$4,000.00");
  });

  it("a bank deposit that carries its own retirement or a different gross is an accounting record", () => {
    const d = deposit("d", 3180);
    expect(isAccountingRecord(d, entry("copy", "d", 3180, { deposited_amount: 3180 }))).toBe(false);
    expect(isAccountingRecord(d, entry("x", "d", 3180, { retirement_401k: 750 }))).toBe(true);
    expect(isAccountingRecord(d, entry("x", "d", 6840))).toBe(true);
    expect(isAccountingRecord({ ...d, transaction_type: "expense" })).toBe(false);
  });

  it("a payment that was linked before still outranks older bank deposits (the May 7 shape)", () => {
    const rows = [
      { id: "d1", source_type: "plaid", created_at: "2026-05-01", vendor: "ACH", category: "Income", source_id: "s", notes: "imported", incomeEnrichmentScore: 2 },
      { id: "pay", source_type: "merged", origin_type: "planner_converted", plaid_transaction_ref: null, created_at: "2026-05-06", vendor: "WWEP" },
    ];
    expect(pickCanonicalLinkedRow(rows).id).toBe("pay");
    // A bank row that was itself the kept record of an old link is still a bank row.
    const bank = [
      { id: "m", source_type: "manual", created_at: "2026-05-06" },
      { id: "p", source_type: "merged", plaid_transaction_ref: "raw-1", created_at: "2026-05-01", vendor: "ACH", category: "Income", notes: "x" },
    ];
    expect(pickCanonicalLinkedRow(bank).id).toBe("m");
  });

  it("W-2: a paycheck with payroll detail is never the merged side; a bank copy is", () => {
    const paycheck = { origin_type: "manual", gross_amount: 12979.2, deposited_amount: 8873.06, federal_withholding: 1838.8, retirement_401k: 648.96 } as any;
    const bankCopy = { origin_type: "manual", gross_amount: 8873.06, deposited_amount: 8873.06, linked_transaction_id: "raw" } as any;
    expect(isImportedCashIncomeRow(paycheck)).toBe(false);
    expect(isImportedCashIncomeRow(bankCopy)).toBe(true);
  });

  it("every link path checks for competing records before it writes a link", () => {
    const tm = readFileSync("src/hooks/useTransactionMatching.ts", "utf8");
    const create = tm.slice(tm.indexOf("export async function createMatchGroupForTransactions"));
    expect(create.indexOf("resolveLinkPrimary(rows")).toBeGreaterThan(0);
    expect(create.indexOf("resolveLinkPrimary(rows")).toBeLessThan(create.indexOf('.from("transaction_links").insert'));
    expect(create.indexOf("addedAccounting.length > 0")).toBeLessThan(create.indexOf('.from("transaction_links").insert'));
    const pair = tm.slice(tm.indexOf("export async function linkTransactionPair"), tm.indexOf("export function useLinkTransactions"));
    expect(pair.indexOf("resolveLinkPrimary([manualRow, plaidRow]")).toBeGreaterThan(0);
    expect(pair.indexOf("resolveLinkPrimary([manualRow, plaidRow]")).toBeLessThan(pair.indexOf('.from("transaction_links").insert'));
    const im = readFileSync("src/hooks/useIncomeMatching.ts", "utf8");
    const personal = im.slice(im.indexOf("export function useCreateIncomeMatchGroup"));
    expect(personal.indexOf("competingPaychecks.length > 0")).toBeGreaterThan(0);
    expect(personal.indexOf("competingPaychecks.length > 0")).toBeLessThan(personal.indexOf('.from("income_entry_links").insert'));
    // Linking still writes no gross, net, withholding or deduction on its own.
    expect(pair).toContain("const ieUpdate: Record<string, any> = { ...appliedIEUpdate };");
  });
});
