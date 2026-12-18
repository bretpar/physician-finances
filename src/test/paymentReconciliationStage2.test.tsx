/**
 * Payment reconciliation, Stage 2: a historical conflict is settled by an
 * explicit, reversible answer that changes no record, is counted exactly once
 * and stops applying when the records behind it change. Isolated fixtures.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const db = vi.hoisted(() => ({ ops: [] as { table: string; op: string; payload?: any }[] }));
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const b: any = {};
    for (const m of ["select", "eq", "like", "in"]) b[m] = () => b;
    for (const m of ["insert", "delete"]) b[m] = (payload?: any) => { db.ops.push({ table, op: m, payload }); return b; };
    b.then = (ok: any) => Promise.resolve({ data: [], error: null }).then(ok);
    return b;
  };
  return { supabase: { from, auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) } } };
});
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => "org" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { applyMergeLineageGross, findUncountedRetirementRecords, lineageConfirmationKey } from "@/lib/taxRecordSelection";
import { resolveLineageForTaxContext, confirmedGrossByTransactionId } from "@/lib/lineageContext";
import {
  buildConflictReview, buildPaymentResolution, parseLineageConfirmations, previewPaymentResolution, expectedNetFor,
  type PaymentResolution, type RetirementOutcome,
} from "@/lib/paymentResolution";
import { buildAcceptance, acceptanceMatches, parseAcceptance, computeReconciliation } from "@/lib/depositReconciliation";
import { buildLineageConflictItems } from "@/lib/linkReview";
import ReviewPaymentDialog from "@/components/ReviewPaymentDialog";
import { reviewOfRecord } from "@/components/DepositReconciliationCard";
import { useSavePaymentResolution, useUndoPaymentResolution } from "@/hooks/useLineageConfirmations";

const tx = (id: string, amount: number, o: Record<string, any> = {}) => ({
  id, amount, transaction_type: "income", status: "merged", source_type: "plaid", origin_type: "manual",
  transaction_date: "2026-05-07", vendor: "ACH PAYROLL", ...o,
});
const entry = (id: string, txId: string, gross: number, o: Record<string, any> = {}) => ({
  id, linked_transaction_id: txId, paycheck_amount: gross, gross_amount: 0, deposited_amount: 0, retirement_401k: 0,
  employer_retirement_contribution: 0, income_date: "2026-05-07", company: "WWEP", status: "received", ...o,
});

// WWEP May 7: planned $6,840 with $750 employee retirement, merged under the $3,180 deposit.
function may7() {
  const g = "g-may";
  const txs = [
    tx("pay", 6840, { source_type: "merged", origin_type: "planner_converted", linked_group_id: g, vendor: "WWEP" }),
    tx("d1", 3180, { status: "active", linked_group_id: g }),
    tx("d2", 3360, { linked_group_id: g }),
    tx("d3", 300, { linked_group_id: g }),
  ];
  const entries = [entry("stub", "pay", 6840, { retirement_401k: 750 }), entry("copy", "d1", 3180, { deposited_amount: 3180 })];
  return { g, txs, entries };
}
const finding = (txs: any[], entries: any[], resolutions?: Map<string, PaymentResolution>) =>
  applyMergeLineageGross(txs, entries, { resolutions }).findings[0];
function resolve(retirement: RetirementOutcome, gross = 6840, f = may7()) {
  const review = buildConflictReview(finding(f.txs, f.entries), f.entries, f.txs)!;
  const resolution = buildPaymentResolution(review, { gross, retirement, explanation: "Stub shows $6,840" }, new Date("2026-12-18T00:00:00Z"));
  return { ...f, review, resolution, resolutions: new Map([[f.g, resolution]]) };
}
/** The counted view, exactly as the estimate and reports build it. */
function counted(txs: any[], entries: any[], resolutions?: Map<string, PaymentResolution>) {
  const lineage = resolveLineageForTaxContext({
    activeTransactions: txs.filter((t) => t.status === "active"),
    transactionHistory: txs,
    allIncomeEntries: entries,
    countedIncomeEntries: entries.filter((e) => txs.find((t) => t.id === e.linked_transaction_id)?.status === "active"),
    resolutions,
  });
  const uncounted = findUncountedRetirementRecords({
    allIncomeEntries: entries, transactionHistory: txs, countedIncomeEntries: lineage.incomeEntries, countedTransactions: lineage.transactions, taxYear: 2026,
  });
  return { lineage, uncounted };
}
const sum = (rows: any[], f: string) => rows.reduce((s, r) => s + (Number(r[f]) || 0), 0);

beforeEach(() => { db.ops = []; });

describe("Review Payment shows the May 7 payment with gross, expected net and cash kept apart", () => {
  it("original gross $6,840, counted $3,180, deposits $3,360 + $3,180 + $300, retirement $750", () => {
    const { txs, entries } = may7();
    const review = buildConflictReview(finding(txs, entries), entries, txs)!;
    expect(review).toMatchObject({ mode: "conflict", originalGross: 6840, countedNow: 3180, confirmedGross: 6840, depositsTotal: 6840, resolvable: true });
    expect(review.deposits.map((d) => d.amount)).toEqual([3360, 3180, 300]);
    expect(review.details.employeeRetirement).toBe(750);
    // Expected net is derived from the gross and the retirement answer, never from the deposits.
    expect(expectedNetFor(review.details, 6840, "withheld")).toBe(6090);
    expect(expectedNetFor(review.details, 6840, "separate")).toBe(6840);
  });

  it("previews the change before anything is saved", () => {
    const { txs, entries } = may7();
    const review = buildConflictReview(finding(txs, entries), entries, txs)!;
    const rows = Object.fromEntries(previewPaymentResolution(review, { gross: 6840, retirement: "withheld" }).map((r) => [r.label, [r.before, r.after]]));
    expect(rows["Income counted"]).toEqual([3180, 6840]);
    expect(rows["Employee retirement counted"]).toEqual([0, 750]);
    expect(rows["Held against contribution limits, unverified"]).toEqual([750, 0]);
    expect(rows["Linked deposits minus expected net"]).toEqual([0, 750]);
    const unverified = Object.fromEntries(previewPaymentResolution(review, { gross: 6840, retirement: "unverified" }).map((r) => [r.label, [r.before, r.after]]));
    expect(unverified["Employee retirement counted"]).toEqual([0, 0]);
    expect(unverified["Held against contribution limits, unverified"]).toEqual([750, 750]);
  });
});

describe("historical conflict resolution", () => {
  it("unresolved: counted at the $3,180 deposit, $750 uncounted and held", () => {
    const { txs, entries } = may7();
    const { lineage, uncounted } = counted(txs, entries);
    expect(lineage.findings[0].status).toBe("ambiguous");
    expect(sum(lineage.transactions, "amount")).toBe(3180);
    expect(uncounted.map((u) => u.employee)).toEqual([750]);
  });

  it("confirmed $6,840, retirement withheld: income and retirement each counted exactly once, records untouched", () => {
    const r = resolve("withheld");
    const before = JSON.stringify([r.txs, r.entries]);
    const { lineage, uncounted } = counted(r.txs, r.entries, r.resolutions);
    expect(lineage.findings[0]).toMatchObject({ status: "user_resolved", countedBefore: 3180, countedAfter: 6840 });
    // One active record, counted at the confirmed gross; the other deposits stay uncounted.
    expect(lineage.transactions.map((t: any) => [t.id, t.amount])).toEqual([["d1", 6840]]);
    expect(confirmedGrossByTransactionId(lineage.transactions).get("d1")).toBe(6840);
    // The gross-pay entry comes back once; the deposit's import copy is no longer counted.
    expect(lineage.incomeEntries.map((e: any) => e.id)).toEqual(["stub"]);
    expect(sum(lineage.incomeEntries, "paycheck_amount")).toBe(6840);
    expect(sum(lineage.incomeEntries, "retirement_401k")).toBe(750);
    expect(uncounted).toEqual([]);
    expect(JSON.stringify([r.txs, r.entries])).toBe(before);
  });

  it.each([
    ["separate", 0, []],
    ["not_contributed", 0, []],
    ["unverified", 0, [750]],
  ] as [RetirementOutcome, number, number[]][])("retirement %s: counted %d from this payment, held %j", (outcome, countedRetirement, held) => {
    const r = resolve(outcome);
    const { lineage, uncounted } = counted(r.txs, r.entries, r.resolutions);
    expect(sum(lineage.transactions, "amount")).toBe(6840);
    expect(sum(lineage.incomeEntries, "retirement_401k")).toBe(countedRetirement);
    expect(uncounted.map((u) => u.employee)).toEqual(held);
    // The saved record still says $750.
    expect(r.entries[0].retirement_401k).toBe(750);
  });

  it("an edited actual gross is the amount counted", () => {
    const r = resolve("withheld", 6540);
    expect(sum(counted(r.txs, r.entries, r.resolutions).lineage.transactions, "amount")).toBe(6540);
  });

  it("resolved payments leave the open conflicts list; undoing brings the conflict back", () => {
    const r = resolve("withheld");
    const resolved = applyMergeLineageGross(r.txs, r.entries, { resolutions: r.resolutions });
    expect(buildLineageConflictItems({ findings: resolved.findings, incomeEntries: r.entries, transactionHistory: r.txs })).toEqual([]);
    const undone = applyMergeLineageGross(r.txs, r.entries, { resolutions: new Map() });
    expect(buildLineageConflictItems({ findings: undone.findings, incomeEntries: r.entries, transactionHistory: r.txs })[0].amount).toBe(3660);
  });

  it.each([
    ["a deposit amount changes", (f: any) => { f.txs[2] = { ...f.txs[2], amount: 3400 }; }],
    ["a deposit is added", (f: any) => { f.txs.push(tx("d4", 100, { linked_group_id: f.g })); }],
    ["a deposit is removed", (f: any) => { f.txs.splice(3, 1); }],
    ["the saved gross changes", (f: any) => { f.entries[0] = { ...f.entries[0], paycheck_amount: 7000 }; }],
    ["the saved retirement changes", (f: any) => { f.entries[0] = { ...f.entries[0], retirement_401k: 500 }; }],
    ["withholding is added", (f: any) => { f.entries[0] = { ...f.entries[0], federal_withholding: 400 }; }],
  ])("the confirmation stops applying when %s", (_label, change) => {
    const r = resolve("withheld");
    change(r);
    const { lineage } = counted(r.txs, r.entries, r.resolutions);
    expect(lineage.findings[0]).toMatchObject({ status: "ambiguous", resolutionStale: true });
    expect(sum(lineage.transactions, "amount")).toBe(3180);
    expect(sum(lineage.incomeEntries, "retirement_401k")).toBe(0);
  });

  it("is not offered when the counted deposit carries accounting detail of its own (Stage 1 protection)", () => {
    const f = may7();
    f.entries[1] = { ...f.entries[1], federal_withholding: 400 } as any;
    const fnd = finding(f.txs, f.entries);
    expect(fnd.resolvable).toBe(false);
    const forced = new Map([[f.g, { v: 1, grossCents: 684000, retirement: "withheld", fingerprint: "anything" } as PaymentResolution]]);
    expect(counted(f.txs, f.entries, forced).lineage.findings[0].status).toBe("ambiguous");
    expect(() => buildPaymentResolution(buildConflictReview(fnd, f.entries, f.txs)!, { gross: 6840, retirement: "withheld" })).toThrow();
  });
});

describe("saved answers: one per payment, reversible, existing confirmations preserved", () => {
  const vituity = (g: string, gross: number, deposit: number, savedNet: number) => ({
    txs: [tx(`${g}-plaid`, deposit, { status: "active", linked_group_id: g, source_id: "v" }), tx(`${g}-manual`, gross, { source_type: "manual", linked_group_id: g, source_id: "v" })],
    entries: [entry(`${g}-mirror`, `${g}-plaid`, deposit, { source_id: "v" }), entry(`${g}-stub`, `${g}-manual`, gross, { deposited_amount: savedNet, retirement_401k: 150, source_id: "v" })],
  });

  it("the three Vituity confirmations still add $9,798.02 alongside a May 7 resolution", () => {
    const groups = [vituity("a", 17770, 14542.98, 14542), vituity("b", 24228.52, 20807.74, 20807), vituity("c", 15210, 12059.78, 12059)];
    const m = resolve("withheld");
    const rows = [
      ...["a", "b", "c"].map((g) => ({ item_key: lineageConfirmationKey(g), note: null, created_at: "2026-12-01" })),
      { item_key: lineageConfirmationKey(m.g), note: JSON.stringify(m.resolution), created_at: "2026-12-18" },
    ];
    const parsed = parseLineageConfirmations(rows);
    expect([...parsed.confirmedGroupIds].sort()).toEqual(["a", "b", "c"]);
    const txs = [...groups.flatMap((x) => x.txs), ...m.txs];
    const entries = [...groups.flatMap((x) => x.entries), ...m.entries];
    const res = applyMergeLineageGross(txs, entries, parsed);
    const added = (status: string) => res.findings.filter((f) => f.status === status).reduce((s, f) => s + Math.round((f.countedAfter - f.countedBefore) * 100), 0) / 100;
    expect(added("authoritative_gross_applied")).toBe(9798.02);
    expect(added("user_resolved")).toBe(3660);
  });

  it("two rows for one payment never apply twice: the newest answer is the only one", () => {
    const older = resolve("unverified", 6000).resolution;
    const newer = resolve("withheld", 6840).resolution;
    const parsed = parseLineageConfirmations([
      { item_key: "lineage-confirm:g-may", note: JSON.stringify(newer), created_at: "2026-12-18T02:00:00Z" },
      { item_key: "lineage-confirm:g-may", note: JSON.stringify(older), created_at: "2026-12-18T01:00:00Z" },
    ]);
    expect(parsed.resolutions.size).toBe(1);
    expect(parsed.resolutions.get("g-may")).toMatchObject({ grossCents: 684000, retirement: "withheld" });
    expect(parsed.confirmedGroupIds.has("g-may")).toBe(false);
    // Unreadable notes are ignored rather than guessed at.
    expect(parseLineageConfirmations([{ item_key: "lineage-confirm:x", note: '{"v":1,"grossCents":-5}' }]).resolutions.size).toBe(0);
  });

  it("saving replaces the previous answer (delete, then one insert) and undo only deletes; no income record is written", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => React.createElement(QueryClientProvider, { client: new QueryClient() }, children);
    const r = resolve("withheld");
    await renderHook(() => useSavePaymentResolution(), { wrapper }).result.current.mutateAsync({ groupId: r.g, resolution: r.resolution });
    expect(db.ops.map((o) => `${o.table}:${o.op}`)).toEqual(["link_review_dismissals:delete", "link_review_dismissals:insert"]);
    expect(db.ops[1].payload).toMatchObject({ item_key: "lineage-confirm:g-may", user_id: "u1" });
    expect(JSON.parse(db.ops[1].payload.note)).toMatchObject({ grossCents: 684000, retirement: "withheld", explanation: "Stub shows $6,840", confirmedAt: "2026-12-18T00:00:00.000Z" });
    db.ops = [];
    await renderHook(() => useUndoPaymentResolution(), { wrapper }).result.current.mutateAsync(r.g);
    expect(db.ops.map((o) => `${o.table}:${o.op}`)).toEqual(["link_review_dismissals:delete"]);
  });
});

describe("deposit differences", () => {
  const deposits = [{ id: "d1", amount: 4770, date: "2026-07-09", account: null, label: "Bank deposit" }];
  it("a confirmed difference keeps its explanation and partial-payment flag, and reopens when a deposit is added", () => {
    const saved = parseAcceptance(JSON.stringify({ ...buildAcceptance(7330, deposits), reason: "partial_payment", explanation: " Rest paid in August " }))!;
    expect(saved).toMatchObject({ reason: "partial_payment", explanation: "Rest paid in August" });
    expect(acceptanceMatches(saved, 7330, deposits)).toBe(true);
    expect(computeReconciliation({ expectedNet: 7330, deposits, acceptance: saved }).status).toBe("confirmed_difference");
    const more = [...deposits, { id: "d2", amount: 2560, date: "2026-08-01", account: null, label: "Bank deposit" }];
    expect(computeReconciliation({ expectedNet: 7330, deposits: more, acceptance: saved })).toMatchObject({ status: "reconciled", receivedCents: 733000 });
    // The same deposit linked twice is still one deposit.
    expect(computeReconciliation({ expectedNet: 7330, deposits: [...deposits, ...deposits] }).receivedCents).toBe(477000);
  });

  it("Review Payment for a linked payment shows every deposit and their total, not a single deposit", () => {
    const two = [...deposits, { id: "d2", amount: 1000, date: "2026-07-11", account: null, label: "Bank deposit" }];
    const record: any = { kind: "business", canonicalId: "p", groupId: "g", acceptanceKey: "deposit-diff:business:p", label: "WWEP", date: "2026-07-09", reconciliation: computeReconciliation({ expectedNet: 7330, deposits: two }), deposits: two };
    const review = reviewOfRecord(record, { gross: 8080, entry: { retirement_401k: 750 } });
    expect(review).toMatchObject({ mode: "difference", originalGross: 8080, countedNow: 8080, expectedNet: 7330, depositsTotal: 5770, difference: -1560 });
    expect(review.deposits.map((d) => d.amount)).toEqual([4770, 1000]);
  });
});

describe("Review Payment dialog", () => {
  it("conflict: shows the amounts and the preview, and confirms the edited gross with the chosen retirement answer", () => {
    const { txs, entries } = may7();
    const review = buildConflictReview(finding(txs, entries), entries, txs)!;
    const onConfirm = vi.fn();
    render(<ReviewPaymentDialog open onOpenChange={() => {}} review={review} onConfirmResolution={onConfirm} />);
    const amounts = screen.getByTestId("review-payment-amounts").textContent!;
    expect(amounts).toContain("Original planned gross$6,840.00");
    expect(amounts).toContain("Currently counted as income$3,180.00");
    for (const a of ["$3,360.00", "$300.00"]) expect(screen.getByText(a)).toBeTruthy();
    expect(screen.getByText("Actual cash received (3 deposits)")).toBeTruthy();
    expect(screen.getByTestId("review-payment-preview").textContent).toContain("$3,180.00 → $6,840.00");
    fireEvent.click(screen.getByLabelText(/Withheld from this payment/));
    expect(screen.getByTestId("review-payment-preview").textContent).toContain("Employee retirement counted$0.00 → $750.00");
    fireEvent.change(screen.getByLabelText("Confirmed actual gross"), { target: { value: "6540" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm payment" }));
    expect(onConfirm).toHaveBeenCalledWith({ gross: 6540, retirement: "withheld", explanation: "" });
  });

  it("conflict: an invalid gross cannot be confirmed", () => {
    const { txs, entries } = may7();
    render(<ReviewPaymentDialog open onOpenChange={() => {}} review={buildConflictReview(finding(txs, entries), entries, txs)} onConfirmResolution={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Confirmed actual gross"), { target: { value: "" } });
    expect((screen.getByRole("button", { name: "Confirm payment" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("difference: needs an explanation or the partial-payment flag before it can be confirmed; review later writes nothing", () => {
    const deposits = [{ id: "d1", itemId: "t1", amount: 4770, date: "2026-07-09", account: null, label: "Bank deposit" }];
    const record: any = { kind: "business", canonicalId: "p", groupId: "g", acceptanceKey: "k", label: "WWEP", date: "2026-07-09", reconciliation: computeReconciliation({ expectedNet: 7330, deposits }), deposits };
    const onConfirm = vi.fn(); const onClose = vi.fn(); const onUnlink = vi.fn();
    render(<ReviewPaymentDialog open onOpenChange={onClose} review={reviewOfRecord(record, { gross: 8080 })} onConfirmDifference={onConfirm} onUnlinkDeposit={onUnlink} />);
    const confirm = screen.getByRole("button", { name: "Confirm this difference" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("This was a partial payment"));
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith({ reason: "partial_payment", explanation: "" });
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onUnlink).toHaveBeenCalledWith("t1");
    fireEvent.click(screen.getByRole("button", { name: "Review later" }));
    expect(onClose).toHaveBeenCalledWith(false);
    expect(db.ops).toEqual([]);
  });
});
