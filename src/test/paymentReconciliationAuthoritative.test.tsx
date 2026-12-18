/**
 * Payment reconciliation around one authoritative payment record: the saved
 * payment decides gross, taxes, retirement and deductions; linked bank
 * deposits are evidence of cash received. Nothing is taken from the deposits,
 * nothing needs confirming to be counted, and no record is changed.
 * Isolated fixtures (the May 7 payment: $6,840 gross, $750 retirement,
 * deposits of $3,360, $3,180 and $300).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const db = vi.hoisted(() => ({ ops: [] as { table: string; op: string; payload?: any }[] }));
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const b: any = {};
    for (const m of ["select", "eq", "like", "in"]) b[m] = () => b;
    for (const m of ["insert", "delete", "update"]) b[m] = (payload?: any) => { db.ops.push({ table, op: m, payload }); return b; };
    b.then = (ok: any) => Promise.resolve({ data: [], error: null }).then(ok);
    return b;
  };
  return { supabase: { from, auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) } } };
});
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => "org" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { applyMergeLineageGross, findUncountedRetirementRecords, lineageConfirmationKey } from "@/lib/taxRecordSelection";
import { resolveLineageForTaxContext, confirmedGrossByTransactionId } from "@/lib/lineageContext";
import { buildConflictReview, parseLineageConfirmations } from "@/lib/paymentResolution";
import { buildAcceptance, acceptanceMatches, parseAcceptance, computeReconciliation, depositDifferenceKey } from "@/lib/depositReconciliation";
import { buildLineageConflictItems, buildNetDifferenceItems } from "@/lib/linkReview";
import { buildAuthoritativePayments, paymentInputRows } from "@/lib/authoritativePayment";
import { planConnectToPayment } from "@/lib/connectToPayment";
import { buildBusinessReconciliation } from "@/hooks/useDepositReconciliation";
import { soleOwnPaymentRecord } from "@/hooks/useTransactionMatching";
import ReviewPaymentDialog from "@/components/ReviewPaymentDialog";
import ConsolidatedPaymentDetails from "@/components/ConsolidatedPaymentDetails";
import { reviewOfRecord } from "@/components/DepositReconciliationCard";

const tx = (id: string, amount: number, o: Record<string, any> = {}) => ({
  id, amount, transaction_type: "income", status: "merged", source_type: "plaid", origin_type: "manual",
  transaction_date: "2026-05-07", vendor: "ACH PAYROLL", ...o,
});
const entry = (id: string, txId: string, gross: number, o: Record<string, any> = {}) => ({
  id, linked_transaction_id: txId, paycheck_amount: gross, gross_amount: 0, deposited_amount: 0, retirement_401k: 0,
  employer_retirement_contribution: 0, income_date: "2026-05-07", company: "WWEP", status: "received", ...o,
});

// WWEP May 7: the Planner payment ($6,840, $750 employee retirement) sits merged behind the $3,180 deposit.
function may7() {
  const g = "g-may";
  const txs = [
    tx("pay", 6840, { source_type: "merged", origin_type: "planner_converted", linked_group_id: g, vendor: "WWEP", actual_withholding: 1855 }),
    tx("d1", 3180, { status: "active", linked_group_id: g }),
    tx("d2", 3360, { linked_group_id: g }),
    tx("d3", 300, { linked_group_id: g }),
  ];
  const entries = [entry("stub", "pay", 6840, { retirement_401k: 750 }), entry("copy", "d1", 3180, { deposited_amount: 3180 })];
  return { g, txs, entries };
}
/** The counted view, exactly as the estimate, reports and the ledger build it. */
function counted(txs: any[], entries: any[], rows: any[] = []) {
  const lineage = resolveLineageForTaxContext({
    activeTransactions: txs.filter((t) => t.status === "active"),
    transactionHistory: txs,
    allIncomeEntries: entries,
    countedIncomeEntries: entries.filter((e) => txs.find((t) => t.id === e.linked_transaction_id)?.status === "active"),
    ...parseLineageConfirmations(rows),
  });
  const uncounted = findUncountedRetirementRecords({
    allIncomeEntries: entries, transactionHistory: txs, countedIncomeEntries: lineage.incomeEntries, countedTransactions: lineage.transactions, taxYear: 2026,
  });
  return { lineage, uncounted };
}
const sum = (rows: any[], f: string) => rows.reduce((s, r) => s + (Number(r[f]) || 0), 0);
const items = (txs: any[]) => txs.map((t) => ({ itemId: t.id, transaction: t, source: t.source_type === "plaid" ? "imported" : "manual", isCanonical: t.id === "d1" })) as any[];
/** Deposit reconciliation of the May 7 ledger row, as Business Activity and Link Review build it. */
function reconcile(f: ReturnType<typeof may7>, acceptances?: Map<string, any>) {
  const { lineage } = counted(f.txs, f.entries);
  const payment = buildAuthoritativePayments(lineage.findings, f.entries, f.txs).get("d1");
  const mirror = new Map(f.entries.map((e) => [e.linked_transaction_id, e]));
  return buildBusinessReconciliation(f.txs.find((t) => t.id === "d1")!, items(f.txs), mirror, acceptances, undefined, payment)!;
}

beforeEach(() => { db.ops = []; });

describe("the saved payment is the source of truth; deposits are evidence", () => {
  it("May 7 is counted once at $6,840 with its $750 retirement, with nothing confirmed and no record changed", () => {
    const f = may7();
    const before = JSON.stringify([f.txs, f.entries]);
    const { lineage, uncounted } = counted(f.txs, f.entries);
    expect(lineage.findings[0]).toMatchObject({ status: "authoritative_gross_applied", source: "payment_record", paymentTransactionId: "pay", countedBefore: 3180, countedAfter: 6840 });
    // One ledger row; the three deposits are never income of their own.
    expect(lineage.transactions.map((t: any) => [t.id, t.amount])).toEqual([["d1", 6840]]);
    expect(confirmedGrossByTransactionId(lineage.transactions).get("d1")).toBe(6840);
    expect(lineage.incomeEntries.map((e: any) => e.id)).toEqual(["stub"]);
    expect(sum(lineage.incomeEntries, "paycheck_amount")).toBe(6840);
    expect(sum(lineage.incomeEntries, "retirement_401k")).toBe(750);
    expect(uncounted).toEqual([]);
    expect(buildLineageConflictItems({ findings: lineage.findings, incomeEntries: f.entries, transactionHistory: f.txs })).toEqual([]);
    expect(JSON.stringify([f.txs, f.entries])).toBe(before);
  });

  it("a stale deposit summary on the deposit's own copy (Net Received $300) does not make it a second record", () => {
    const f = may7();
    f.entries[1] = { ...f.entries[1], deposited_amount: 300 } as any;
    const { lineage } = counted(f.txs, f.entries);
    expect(lineage.findings[0]).toMatchObject({ status: "authoritative_gross_applied", countedAfter: 6840 });
    expect(reconcile(f).reconciliation).toMatchObject({ expectedCents: 609000, receivedCents: 684000 });
  });

  it("every saved input survives: withholding, Social Security, Medicare, retirement, healthcare and deductions", () => {
    const f = may7();
    const saved = { retirement_401k: 750, employer_retirement_contribution: 300, federal_withholding: 500, state_withholding: 40, ss_withholding: 424.08, medicare_withholding: 99.18, healthcare_deduction: 120, hsa_contribution: 50, pre_tax_deductions: 25 };
    f.entries[0] = { ...f.entries[0], ...saved } as any;
    const kept = counted(f.txs, f.entries).lineage.incomeEntries[0] as any;
    for (const [k, v] of Object.entries(saved)) expect(kept[k]).toBe(v);
    expect(paymentInputRows(kept).map((r) => [r.label, r.amount])).toEqual([
      ["Federal withholding", 500], ["Social Security", 424.08], ["Medicare", 99.18], ["State withholding", 40], ["Employee retirement", 750],
      ["Employer retirement", 300], ["Healthcare", 120], ["HSA", 50], ["Other pre-tax deductions", 25],
    ]);
  });

  it("an earlier Review Payment answer changes nothing: confirming, refreshing and undoing all give the same amounts", () => {
    const f = may7();
    const answer = (retirement: string, grossCents = 684000) => [{ item_key: lineageConfirmationKey(f.g), note: JSON.stringify({ v: 1, grossCents, retirement, fingerprint: "x" }), created_at: "2026-12-18" }];
    const base = JSON.stringify(counted(f.txs, f.entries).lineage);
    // "Not contributed", "contributed separately" and an edited gross can no longer zero or replace saved amounts.
    for (const rows of [answer("withheld"), answer("separate"), answer("not_contributed"), answer("unverified"), answer("withheld", 300000), []]) {
      expect(parseLineageConfirmations(rows).confirmedGroupIds.size).toBe(0);
      expect(JSON.stringify(counted(f.txs, f.entries, rows).lineage)).toBe(base);
    }
  });

  it("editing the payment in its own form is what changes the counted amounts", () => {
    const f = may7();
    f.entries[0] = { ...f.entries[0], paycheck_amount: 6540, retirement_401k: 0 } as any;
    const { lineage } = counted(f.txs, f.entries);
    expect(sum(lineage.transactions, "amount")).toBe(6540);
    expect(sum(lineage.incomeEntries, "retirement_401k")).toBe(0);
  });

  it("adding or removing a deposit never changes income, and no deposit is counted twice", () => {
    const f = may7();
    f.txs.push(tx("d4", 100, { linked_group_id: f.g }));
    expect(sum(counted(f.txs, f.entries).lineage.transactions, "amount")).toBe(6840);
    expect(reconcile(f).reconciliation.receivedCents).toBe(694000);
    const fewer = may7();
    fewer.txs = fewer.txs.filter((t) => t.id !== "d3");
    expect(sum(counted(fewer.txs, fewer.entries).lineage.transactions, "amount")).toBe(6840);
    expect(reconcile(fewer).reconciliation.receivedCents).toBe(654000);
  });

  it("a link with two records carrying their own amounts is not settled automatically (Stage 1 protection)", () => {
    const f = may7();
    f.entries[1] = { ...f.entries[1], federal_withholding: 400 } as any;
    const { lineage, uncounted } = counted(f.txs, f.entries);
    expect(lineage.findings[0].status).toBe("ambiguous");
    expect(sum(lineage.transactions, "amount")).toBe(3180);
    expect(uncounted.map((u) => u.employee)).toEqual([750]);
    expect(buildLineageConflictItems({ findings: lineage.findings, incomeEntries: f.entries, transactionHistory: f.txs })).toHaveLength(1);
    expect(buildConflictReview(lineage.findings[0], f.entries, f.txs)).toMatchObject({ mode: "conflict", originalGross: 6840, countedNow: 3180, depositsTotal: 6840 });
    // Two merged payment records: also left alone.
    const two = may7();
    two.txs.push(tx("pay2", 5000, { source_type: "manual", linked_group_id: two.g }));
    two.entries.push(entry("stub2", "pay2", 5000));
    expect(counted(two.txs, two.entries).lineage.findings[0].status).toBe("ambiguous");
  });

  it("the three Vituity confirmations still add $9,798.02", () => {
    const vituity = (g: string, gross: number, deposit: number, savedNet: number) => ({
      txs: [tx(`${g}-plaid`, deposit, { status: "active", linked_group_id: g, source_id: "v" }), tx(`${g}-manual`, gross, { source_type: "manual", linked_group_id: g, source_id: "v" })],
      entries: [entry(`${g}-mirror`, `${g}-plaid`, deposit, { source_id: "v" }), entry(`${g}-stub`, `${g}-manual`, gross, { deposited_amount: savedNet, retirement_401k: 150, source_id: "v" })],
    });
    const groups = [vituity("a", 17770, 14542.98, 14542), vituity("b", 24228.52, 20807.74, 20807), vituity("c", 15210, 12059.78, 12059)];
    const m = may7();
    const rows = ["a", "b", "c"].map((g) => ({ item_key: lineageConfirmationKey(g), note: null, created_at: "2026-12-01" }));
    const res = applyMergeLineageGross([...groups.flatMap((x) => x.txs), ...m.txs], [...groups.flatMap((x) => x.entries), ...m.entries], parseLineageConfirmations(rows));
    const added = (source?: string) => res.findings.filter((f) => f.status === "authoritative_gross_applied" && f.source === source).reduce((s, f) => s + Math.round((f.countedAfter - f.countedBefore) * 100), 0) / 100;
    expect(added(undefined)).toBe(9798.02);
    expect(added("payment_record")).toBe(3660);
  });
});

describe("deposits are compared with the payment's expected net", () => {
  it("May 7: expected net $6,090, three deposits totaling $6,840, $750 over, listed for review", () => {
    const rec = reconcile(may7());
    expect(rec).toMatchObject({ canonicalId: "d1", label: "WWEP", paymentGross: 6840, paymentTransactionId: "pay", acceptanceKey: depositDifferenceKey("business", "d1") });
    expect(rec.reconciliation).toMatchObject({ status: "discrepancy", expectedCents: 609000, receivedCents: 684000, differenceCents: 75000 });
    expect(rec.reconciliation.deposits.map((d) => d.amount).sort((a, b) => a - b)).toEqual([300, 3180, 3360]);
    const [item] = buildNetDifferenceItems({ reconciliations: [rec], grossById: new Map([["d1", rec.paymentGross!]]) });
    expect(item).toMatchObject({ kind: "net_difference", amount: 750, confirmed: false });
    expect(item.howCounted).toContain("Gross income $6,840.00");
    const review = reviewOfRecord(rec, { gross: rec.paymentGross, entry: rec.paymentEntry });
    expect(review).toMatchObject({ originalGross: 6840, countedNow: 6840, expectedNet: 6090, depositsTotal: 6840, difference: 750 });
    expect(review.details.employeeRetirement).toBe(750);
  });

  it("confirming the difference changes no amount, and it reopens when the deposits change", () => {
    const f = may7();
    const open = reconcile(f);
    const acceptance = { ...buildAcceptance(6090, open.reconciliation.deposits), reason: "other" as const, explanation: "Retirement was not withheld" };
    const accepted = reconcile(f, new Map([[open.acceptanceKey, acceptance]]));
    expect(accepted.reconciliation.status).toBe("confirmed_difference");
    expect(sum(counted(f.txs, f.entries).lineage.transactions, "amount")).toBe(6840);
    expect(sum(counted(f.txs, f.entries).lineage.incomeEntries, "retirement_401k")).toBe(750);
    const fewer = may7();
    fewer.txs = fewer.txs.filter((t) => t.id !== "d3");
    expect(reconcile(fewer, new Map([[open.acceptanceKey, acceptance]])).reconciliation).toMatchObject({ status: "discrepancy", acceptanceStale: true, differenceCents: 45000 });
  });

  it("a saved Net Received on the payment is the expected net", () => {
    const f = may7();
    f.entries[0] = { ...f.entries[0], deposited_amount: 6500 } as any;
    expect(reconcile(f).reconciliation).toMatchObject({ status: "discrepancy", expectedCents: 650000, differenceCents: 34000 });
  });

  it("a confirmed difference keeps its explanation and partial-payment flag, and reopens when a deposit is added", () => {
    const deposits = [{ id: "d1", amount: 4770, date: "2026-07-09", account: null, label: "Bank deposit" }];
    const saved = parseAcceptance(JSON.stringify({ ...buildAcceptance(7330, deposits), reason: "partial_payment", explanation: " Rest paid in August " }))!;
    expect(saved).toMatchObject({ reason: "partial_payment", explanation: "Rest paid in August" });
    expect(acceptanceMatches(saved, 7330, deposits)).toBe(true);
    const more = [...deposits, { id: "d2", amount: 2560, date: "2026-08-01", account: null, label: "Bank deposit" }];
    expect(computeReconciliation({ expectedNet: 7330, deposits: more, acceptance: saved })).toMatchObject({ status: "reconciled", receivedCents: 733000 });
    expect(computeReconciliation({ expectedNet: 7330, deposits: [...deposits, ...deposits] }).receivedCents).toBe(477000);
  });
});

describe("Business ledger: one payment with its deposits underneath", () => {
  it("shows the saved gross, every saved input, expected net, combined deposits, each deposit and the status", () => {
    const f = may7();
    const rec = reconcile(f);
    render(<ConsolidatedPaymentDetails record={rec} gross={rec.paymentGross!} entry={rec.paymentEntry} />);
    const text = screen.getByTestId("consolidated-payment-details").textContent!;
    for (const part of ["Gross income (counted)$6,840.00", "Employee retirement$750.00", "Expected bank deposit$6,090.00", "Deposits received (3)$6,840.00", "Discrepancy · +$750.00", "$3,360.00", "$3,180.00", "$300.00", "not counted as separate income"])
      expect(text).toContain(part);
  });

  it("the payment behind the ledger row is the record the payment form edits", () => {
    const f = may7();
    const p = buildAuthoritativePayments(counted(f.txs, f.entries).lineage.findings, f.entries, f.txs).get("d1")!;
    expect(p).toMatchObject({ ledgerTransactionId: "d1", gross: 6840 });
    expect(p.transaction.id).toBe("pay");
    expect(p.entry.id).toBe("stub");
  });
});

describe("Connect to Payment", () => {
  const dep = (id: string, amount: number, o: Record<string, any> = {}) => tx(id, amount, { status: "active", ...o });
  const payment = tx("p1", 6840, { status: "active", source_type: "manual", vendor: "WWEP" });
  const ledger = [payment, dep("a", 3360), dep("b", 3180), dep("c", 300), tx("old", 900, { status: "active", source_type: "manual", transaction_date: "2025-01-02" })];
  const none = new Map<string, any>();

  it("deposits only: offers nearby payments and never turns the deposits into a payment", () => {
    const plan = planConnectToPayment({ selected: ledger.slice(1, 4), ledger, entriesByTransactionId: none });
    expect(plan).toMatchObject({ blocked: null, paymentId: null, depositIds: ["a", "b", "c"], depositsTotal: 6840 });
    expect(plan.candidates.map((c) => c.id)).toEqual(["p1"]);
  });

  it("a selected payment plus deposits connects the deposits to that payment", () => {
    expect(planConnectToPayment({ selected: [ledger[1], payment, ledger[3]], ledger, entriesByTransactionId: none }))
      .toMatchObject({ blocked: null, paymentId: "p1", depositIds: ["a", "c"] });
  });

  it("a ledger row that already stands for a payment is the payment, so more deposits can be added to it", () => {
    const plan = planConnectToPayment({ selected: [dep("d1", 3180, { linked_group_id: "g" }), dep("n", 100)], ledger, entriesByTransactionId: none, consolidatedPaymentIds: new Set(["d1"]) });
    expect(plan).toMatchObject({ blocked: null, paymentId: "d1", depositIds: ["n"] });
  });

  it("refuses two payments, a deposit already connected elsewhere, and non-income rows", () => {
    const enriched = new Map<string, any>([["b", entry("e", "b", 3180, { federal_withholding: 200 })]]);
    expect(planConnectToPayment({ selected: [payment, ledger[2], ledger[3]], ledger, entriesByTransactionId: enriched }).blocked).toMatch(/More than one/);
    expect(planConnectToPayment({ selected: [payment, dep("x", 50, { linked_group_id: "other" })], ledger, entriesByTransactionId: none }).blocked).toMatch(/already connected/);
    expect(planConnectToPayment({ selected: [payment, dep("e", 20, { transaction_type: "expense" })], ledger, entriesByTransactionId: none }).blocked).toMatch(/Only income/);
  });

  it("unlinking keeps the payment as the payment: its deposits are released as cash, not restored as income", () => {
    expect(soleOwnPaymentRecord(may7().txs)).toBe("pay");
    expect(soleOwnPaymentRecord([tx("a", 1), tx("b", 2)])).toBeNull();
    expect(soleOwnPaymentRecord([tx("a", 1, { source_type: "manual" }), tx("b", 2, { source_type: "manual" })])).toBeNull();
  });
});

describe("Review Payment dialog", () => {
  it("difference: needs an explanation or the partial-payment flag; editing, removing and review later write nothing", () => {
    const deposits = [{ id: "d1", itemId: "t1", amount: 4770, date: "2026-07-09", account: null, label: "Bank deposit" }];
    const record: any = { kind: "business", canonicalId: "p", groupId: "g", acceptanceKey: "k", label: "WWEP", date: "2026-07-09", reconciliation: computeReconciliation({ expectedNet: 7330, deposits }), deposits };
    const onConfirm = vi.fn(); const onClose = vi.fn(); const onUnlink = vi.fn(); const onEdit = vi.fn();
    render(<ReviewPaymentDialog open onOpenChange={onClose} review={reviewOfRecord(record, { gross: 8080 })} onConfirmDifference={onConfirm} onUnlinkDeposit={onUnlink} onEditDetails={onEdit} />);
    expect(screen.getByTestId("review-payment-amounts").textContent).toContain("Gross income (from the saved payment)$8,080.00");
    const confirm = screen.getByRole("button", { name: "Confirm this difference" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("This was a partial payment"));
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith({ reason: "partial_payment", explanation: "" });
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onUnlink).toHaveBeenCalledWith("t1");
    fireEvent.click(screen.getByRole("button", { name: "Edit the payment" }));
    expect(onEdit).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Review later" }));
    expect(onClose).toHaveBeenCalledWith(false);
    expect(db.ops).toEqual([]);
  });

  it("a link with competing records offers no confirmation that could change amounts", () => {
    const f = may7();
    f.entries[1] = { ...f.entries[1], federal_withholding: 400 } as any;
    const review = buildConflictReview(counted(f.txs, f.entries).lineage.findings[0], f.entries, f.txs);
    render(<ReviewPaymentDialog open onOpenChange={() => {}} review={review} />);
    expect(screen.queryByRole("button", { name: /Confirm/ })).toBeNull();
    expect(screen.getByText(/can't tell which one is the payment/)).toBeTruthy();
  });
});
