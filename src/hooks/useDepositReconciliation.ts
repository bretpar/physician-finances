/**
 * Reconciliation of linked bank deposits against the canonical paycheck or
 * payment they belong to. Read-only over income records: the only thing
 * written here is the user's explicit acceptance of a mismatch, stored as a
 * `link_review_dismissals` row keyed to the canonical record.
 */
import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  useIncomeMatchGroups,
  isImportedCashIncomeRow,
  type IncomeMatchGroupItem,
} from "@/hooks/useIncomeMatching";
import { useMatchGroups, type MatchGroupItem } from "@/hooks/useTransactionMatching";
import { getCanonicalTotalFederalPayrollTaxes } from "@/lib/federalWithholding";
import { useAuthoritativePayments } from "@/hooks/useAuthoritativePayments";
import type { AuthoritativePayment } from "@/lib/authoritativePayment";
import { useCompanies } from "@/contexts/CompanyContext";
import { cashTreatmentResolver, type CashTreatmentOf } from "@/lib/paymentCashTreatment";
import {
  buildAcceptance,
  computeReconciliation,
  depositDifferenceKey,
  toCents,
  expectedNetFromRecord,
  retirementCashOfRecord,
  parseAcceptance,
  type DifferenceAcceptance,
  type LinkedDeposit,
  type Reconciliation,
} from "@/lib/depositReconciliation";

export interface ReconciliationDeposit extends LinkedDeposit {
  /** Linked record to pass to the unlink action; absent for the record's own deposit. */
  itemId?: string;
  /** Set when this is the paycheck's allocated share of a larger combined deposit. */
  combinedDepositEntryId?: string;
  /** Full amount of that combined deposit. */
  combinedDepositAmount?: number;
}

/** A combined bank deposit split across several paychecks. */
export interface DepositAllocationSummary {
  groupId: string;
  depositEntry: Record<string, any>;
  depositCents: number;
  allocatedCents: number;
  /** deposit − allocated; above zero means part of the deposit is still open. */
  unallocatedCents: number;
  paycheckIds: string[];
}

export interface RecordReconciliation {
  kind: "personal" | "business";
  canonicalId: string;
  groupId: string | null;
  acceptanceKey: string;
  label: string;
  date: string | null;
  reconciliation: Reconciliation;
  deposits: ReconciliationDeposit[];
  /** Combined deposit this paycheck is a share of (opens the allocation review). */
  combinedDepositEntryId?: string;
  /** business: the saved payment this ledger row stands for, when that record sits behind the linked deposit. */
  paymentEntry?: Record<string, any>;
  paymentGross?: number;
  paymentTransactionId?: string;
  /** Retirement the user funds from cash already received (never part of the expected deposit). */
  afterDepositCents?: number;
}

/** Bank facts for a raw deposit, shared by the personal and business routes. */
export interface RawDepositMeta {
  rawId: string;
  amount: number;
  date: string | null;
  pending: boolean;
  account: string | null;
}

const ACCEPTANCE_PREFIX = "deposit-diff:";

export function useDepositDifferenceAcceptances() {
  return useQuery({
    queryKey: ["deposit-diff-acceptances"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("link_review_dismissals")
        .select("item_key, note")
        .like("item_key", `${ACCEPTANCE_PREFIX}%`);
      if (error) throw error;
      const map = new Map<string, DifferenceAcceptance>();
      for (const r of (data || []) as any[]) {
        const a = parseAcceptance(r.note);
        if (a) map.set(r.item_key as string, a);
      }
      return map;
    },
  });
}

/** Record that the user accepts this exact mismatch. Changes no income record. */
export function useAcceptDepositDifference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ key, acceptance }: { key: string; acceptance: DifferenceAcceptance }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      // The table allows insert and delete only, so a new acceptance replaces the old one.
      const { error: dErr } = await supabase.from("link_review_dismissals").delete().eq("user_id", user.id).eq("item_key", key);
      if (dErr) throw dErr;
      const { error } = await supabase
        .from("link_review_dismissals")
        .insert({ user_id: user.id, item_key: key, note: JSON.stringify(acceptance) } as any);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["deposit-diff-acceptances"] });
      toast.success("Difference confirmed. Your paycheck details were not changed.");
    },
    onError: (e: any) => toast.error(e.message || "Could not confirm the difference"),
  });
}

export function useReopenDepositDifference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (key: string) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const { error } = await supabase.from("link_review_dismissals").delete().eq("user_id", user.id).eq("item_key", key);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["deposit-diff-acceptances"] }),
    onError: (e: any) => toast.error(e.message || "Could not reopen"),
  });
}

/**
 * Resolve record ids to the raw bank deposit behind them. An id may be a raw
 * bank transaction itself or an app transaction created from one, so the
 * personal and business routes end at the same identity.
 */
export function useRawDepositMeta(ids: string[]) {
  const key = useMemo(() => Array.from(new Set(ids.filter(Boolean))).sort(), [ids]);
  return useQuery({
    queryKey: ["raw-deposit-meta", key],
    enabled: key.length > 0,
    queryFn: async () => {
      const map = new Map<string, RawDepositMeta>();
      const cols = "id, amount, date, pending, plaid_account_id";
      const [{ data: direct }, { data: viaTx }] = await Promise.all([
        supabase.from("plaid_transactions").select(cols).in("id", key),
        supabase.from("transactions").select("id, plaid_transaction_ref").in("id", key).not("plaid_transaction_ref", "is", null),
      ]);
      const refs = Array.from(new Set(((viaTx || []) as any[]).map((t) => t.plaid_transaction_ref as string)));
      const { data: viaRef } = refs.length
        ? await supabase.from("plaid_transactions").select(cols).in("id", refs)
        : { data: [] as any[] };
      const raws = [...((direct || []) as any[]), ...((viaRef || []) as any[])];
      const accountIds = Array.from(new Set(raws.map((r) => r.plaid_account_id).filter(Boolean)));
      const { data: accounts } = accountIds.length
        ? await supabase.from("plaid_accounts").select("plaid_account_id, account_name, account_mask").in("plaid_account_id", accountIds)
        : { data: [] as any[] };
      const accountLabel = new Map<string, string>(
        ((accounts || []) as any[]).map((a) => [a.plaid_account_id, a.account_mask ? `${a.account_name} ••${a.account_mask}` : a.account_name]),
      );
      const rawById = new Map<string, RawDepositMeta>(
        raws.map((r) => [r.id as string, {
          rawId: r.id as string,
          amount: Math.abs(Number(r.amount) || 0),
          date: (r.date as string) ?? null,
          pending: !!r.pending,
          account: accountLabel.get(r.plaid_account_id) ?? null,
        }]),
      );
      for (const r of (direct || []) as any[]) map.set(r.id, rawById.get(r.id)!);
      for (const t of (viaTx || []) as any[]) {
        const m = rawById.get(t.plaid_transaction_ref);
        if (m) map.set(t.id, m);
      }
      return map;
    },
  });
}

const importAccountFromNotes = (notes: unknown): string | null => {
  const m = /imported from\s+(.+?)(?:[.;\n]|$)/i.exec(String(notes || ""));
  return m ? m[1].trim() : null;
};

/** Reconciliation of one Personal Income paycheck against its linked deposits. */
export function buildPersonalReconciliation(
  entry: Record<string, any>,
  groupId: string | null,
  items: ReadonlyArray<IncomeMatchGroupItem> | undefined,
  acceptances: Map<string, DifferenceAcceptance> | undefined,
  meta: Map<string, RawDepositMeta> | undefined,
  /** Company setting + payment marker deciding which retirement amounts reduce the deposit. */
  treatmentOf?: CashTreatmentOf,
): RecordReconciliation | null {
  if (isImportedCashIncomeRow(entry as any)) return null;
  const members = (items || []).filter((it) => it.entry.id !== entry.id);
  // A group holding an allocated (combined) deposit keeps each paycheck
  // separate: every paycheck is reconciled against its own share only.
  const perPaycheck = hasDepositAllocation(items);
  // Otherwise every accounting record in the group is paid by the same deposits.
  const accounting = perPaycheck
    ? [entry]
    : [entry, ...members.filter((it) => !isImportedCashIncomeRow(it.entry)).map((it) => it.entry)];
  const expectedNet = accounting.reduce((s, r) => s + expectedNetFromRecord(r, { treatment: treatmentOf?.(r) }), 0);
  const deposits: ReconciliationDeposit[] = [];
  let allocatedShares = 0;
  let expectedAtAllocation: number | null = null;
  let combinedDepositEntryId: string | undefined;
  // The record's own bank deposit (a paycheck confirmed onto an imported row).
  const ownRaw = entry.linked_transaction_id ? meta?.get(entry.linked_transaction_id) : undefined;
  if (ownRaw) {
    deposits.push({ id: ownRaw.rawId, amount: ownRaw.amount, date: ownRaw.date, account: ownRaw.account, label: "Bank deposit", pending: ownRaw.pending });
  }
  for (const it of members) {
    const d: any = it.entry;
    if (!isImportedCashIncomeRow(d)) continue;
    const raw = d.linked_transaction_id ? meta?.get(d.linked_transaction_id) : undefined;
    const fullAmount = Math.abs(Number(d.deposited_amount) || Number(d.gross_amount) || Number(d.paycheck_amount) || 0);
    if (perPaycheck) {
      // Only the deposits that pay THIS paycheck, at its allocated share.
      const claim = (it.claims || []).find((c) => c.canonicalId === entry.id);
      if (!claim) continue;
      if (claim.allocated != null) {
        allocatedShares++;
        expectedAtAllocation = claim.expectedAtAllocation;
        combinedDepositEntryId = d.id;
        deposits.push({
          id: raw?.rawId ?? d.id,
          // Unlinking removes this paycheck from the combined deposit only.
          itemId: entry.id,
          amount: Math.abs(claim.allocated),
          date: d.income_date ?? raw?.date ?? null,
          account: raw?.account ?? importAccountFromNotes(d.notes),
          label: `${d.name || d.company || "Bank deposit"} — share of combined deposit`,
          pending: raw?.pending ?? false,
          active: d.status === "merged",
          combinedDepositEntryId: d.id,
          combinedDepositAmount: fullAmount,
        });
        continue;
      }
    }
    deposits.push({
      id: raw?.rawId ?? d.id,
      itemId: d.id,
      amount: fullAmount,
      date: d.income_date ?? raw?.date ?? null,
      account: raw?.account ?? importAccountFromNotes(d.notes),
      label: d.name || d.company || "Bank deposit",
      pending: raw?.pending ?? false,
      active: d.status === "merged",
    });
  }
  const acceptanceKey = depositDifferenceKey("personal", entry.id);
  let acceptance = acceptances?.get(acceptanceKey);
  // Confirming an allocation IS the explicit acceptance of that share, for as
  // long as the paycheck's expected net is what it was when the user confirmed.
  // A later change to the paycheck reopens the review.
  if (perPaycheck && allocatedShares > 0 && allocatedShares === deposits.length && expectedAtAllocation != null) {
    const current = buildAcceptance(expectedNet, deposits);
    const unchanged = toCents(expectedAtAllocation) === current.expectedCents;
    if (unchanged) acceptance = current;
    else if (!acceptance) acceptance = { expectedCents: toCents(expectedAtAllocation), deposits: current.deposits };
  }
  const reconciliation = computeReconciliation({ expectedNet, deposits, acceptance });
  const counted = new Set(reconciliation.deposits.map((d) => d.id));
  return {
    kind: "personal",
    combinedDepositEntryId,
    canonicalId: entry.id,
    groupId,
    acceptanceKey,
    afterDepositCents: toCents(accounting.reduce((s, r) => s + retirementCashOfRecord(r, treatmentOf?.(r)).afterDeposit, 0)),
    label: entry.name || entry.company || "Paycheck",
    date: entry.income_date ?? null,
    reconciliation,
    deposits: dedupeForDisplay(deposits, counted),
  };
}

/** Reconciliation of one Business Activity payment against its linked deposits. */
export function buildBusinessReconciliation(
  tx: Record<string, any>,
  items: ReadonlyArray<MatchGroupItem> | undefined,
  mirrorByTxId: Map<string, any> | undefined,
  acceptances: Map<string, DifferenceAcceptance> | undefined,
  meta: Map<string, RawDepositMeta> | undefined,
  /**
   * `tx` is the active bank deposit of a link whose saved payment record was
   * merged behind it: the expected net comes from that payment, and every
   * deposit of the link, this one included, is cash received for it.
   */
  payment?: AuthoritativePayment,
  /** Company setting + payment marker deciding which retirement amounts reduce the deposit. */
  treatmentOf?: CashTreatmentOf,
): RecordReconciliation | null {
  if ((tx.transaction_type || "expense") !== "income") return null;
  // A plain bank import is not an accounting record to reconcile against.
  if (!payment && tx.source_type === "plaid" && tx.origin_type !== "planner_converted") return null;
  const members = (items || []).filter((it) => it.transaction.id !== tx.id && it.transaction.id !== payment?.transaction.id);
  const isDeposit = (t: any) => t.source_type === "plaid";
  const expectedOf = (t: any) => {
    const mirror = mirrorByTxId?.get(t.id);
    const gross = Math.abs(Number(t.amount) || 0);
    return mirror
      ? expectedNetFromRecord(mirror, { fallbackGross: gross, federalTotal: getCanonicalTotalFederalPayrollTaxes(mirror), treatment: treatmentOf?.(mirror, t) })
      : gross;
  };
  const accounting = [tx, ...members.map((it) => it.transaction as any).filter((t) => !isDeposit(t) && t.transaction_type === "income")];
  const expectedNet = payment
    ? expectedNetFromRecord(payment.entry, { fallbackGross: payment.gross, federalTotal: getCanonicalTotalFederalPayrollTaxes(payment.entry as any), treatment: treatmentOf?.(payment.entry, payment.transaction) })
    : accounting.reduce((s, t) => s + expectedOf(t), 0);
  const deposits: ReconciliationDeposit[] = [];
  // The payment's own bank deposit (a payment recorded on the imported row).
  if (tx.plaid_transaction_ref || payment) {
    const raw = meta?.get(tx.plaid_transaction_ref);
    deposits.push({
      id: tx.plaid_transaction_ref || tx.id,
      // The former primary deposit of a payment can be removed like any other.
      ...(payment ? { itemId: tx.id } : {}),
      amount: raw?.amount ?? Math.abs(Number(tx.amount) || 0),
      date: raw?.date ?? tx.transaction_date ?? null,
      account: raw?.account ?? tx.account_source ?? null,
      label: payment ? tx.vendor || "Bank deposit" : "Bank deposit",
      pending: raw?.pending ?? false,
    });
  }
  for (const it of members) {
    const t: any = it.transaction;
    if (!isDeposit(t) || t.transaction_type !== "income") continue;
    const raw = t.plaid_transaction_ref ? meta?.get(t.plaid_transaction_ref) : undefined;
    deposits.push({
      id: t.plaid_transaction_ref || t.id,
      itemId: t.id,
      amount: Math.abs(Number(t.amount) || 0),
      date: t.transaction_date ?? raw?.date ?? null,
      account: raw?.account ?? t.account_source ?? null,
      label: t.vendor || "Bank deposit",
      pending: raw?.pending ?? false,
      active: t.status === "merged",
    });
  }
  const acceptanceKey = depositDifferenceKey("business", tx.id);
  const reconciliation = computeReconciliation({ expectedNet, deposits, acceptance: acceptances?.get(acceptanceKey) });
  const counted = new Set(reconciliation.deposits.map((d) => d.id));
  return {
    kind: "business",
    canonicalId: tx.id,
    groupId: tx.linked_group_id ?? null,
    acceptanceKey,
    afterDepositCents: toCents(payment
      ? retirementCashOfRecord(payment.entry, treatmentOf?.(payment.entry, payment.transaction)).afterDeposit
      : accounting.reduce((sum, t) => { const m = mirrorByTxId?.get(t.id); return sum + (m ? retirementCashOfRecord(m, treatmentOf?.(m, t)).afterDeposit : 0); }, 0)),
    label: payment?.transaction.vendor || tx.vendor || "Payment",
    date: payment?.transaction.transaction_date ?? tx.transaction_date ?? null,
    ...(payment ? { paymentEntry: payment.entry, paymentGross: payment.gross, paymentTransactionId: String(payment.transaction.id) } : {}),
    reconciliation,
    deposits: dedupeForDisplay(deposits, counted),
  };
}

/** True when a group holds a bank deposit the user split across paychecks. */
export function hasDepositAllocation(items: ReadonlyArray<IncomeMatchGroupItem> | undefined): boolean {
  return (items || []).some((it) => (it.claims || []).some((c) => c.allocated != null));
}

/** Every combined deposit the user has allocated, with what is still open. */
export function listDepositAllocations(
  groups: Map<string, IncomeMatchGroupItem[]> | undefined,
): DepositAllocationSummary[] {
  const out: DepositAllocationSummary[] = [];
  for (const [groupId, items] of groups?.entries() || []) {
    for (const it of items) {
      const claims = (it.claims || []).filter((c) => c.allocated != null);
      if (claims.length === 0 || !isImportedCashIncomeRow(it.entry)) continue;
      const d: any = it.entry;
      const depositCents = toCents(Math.abs(Number(d.deposited_amount) || Number(d.gross_amount) || Number(d.paycheck_amount) || 0));
      const allocatedCents = claims.reduce((s, c) => s + toCents(Math.abs(c.allocated || 0)), 0);
      out.push({
        groupId,
        depositEntry: d,
        depositCents,
        allocatedCents,
        unallocatedCents: depositCents - allocatedCents,
        paycheckIds: claims.map((c) => c.canonicalId),
      });
    }
  }
  return out.sort((a, b) => String(b.depositEntry.income_date || "").localeCompare(String(a.depositEntry.income_date || "")));
}

function dedupeForDisplay(deposits: ReconciliationDeposit[], counted: Set<string>): ReconciliationDeposit[] {
  const seen = new Set<string>();
  const out: ReconciliationDeposit[] = [];
  for (const d of deposits) {
    if (seen.has(d.id) || d.active === false) continue;
    if (!counted.has(d.id) && !d.pending) continue;
    seen.add(d.id);
    out.push(d);
  }
  return out;
}

/** Every linked Personal Income paycheck, keyed by its canonical entry id. */
export function usePersonalReconciliations() {
  const { data: groups } = useIncomeMatchGroups();
  const { data: acceptances } = useDepositDifferenceAcceptances();
  const linkIds = useMemo(() => {
    const ids: string[] = [];
    for (const items of groups?.values() || []) for (const it of items) {
      const id = (it.entry as any).linked_transaction_id;
      if (id) ids.push(id);
    }
    return ids;
  }, [groups]);
  const { data: meta } = useRawDepositMeta(linkIds);
  const { companies } = useCompanies();
  const treatmentOf = useMemo(() => cashTreatmentResolver(companies as any), [companies]);
  const byCanonical = useMemo(() => {
    const map = new Map<string, RecordReconciliation>();
    for (const [groupId, items] of groups?.entries() || []) {
      // A combined deposit pays several paychecks: each one is its own record.
      const targets = hasDepositAllocation(items)
        ? items.filter((it) => !isImportedCashIncomeRow(it.entry) && (it.entry as any).status !== "merged")
        : [items.find((it) => it.isCanonical) ?? items.find((it) => !isImportedCashIncomeRow(it.entry))];
      for (const target of targets) {
        if (!target) continue;
        const r = buildPersonalReconciliation(target.entry as any, groupId, items, acceptances, meta, treatmentOf);
        if (r) map.set(target.entry.id, r);
      }
    }
    return map;
  }, [groups, acceptances, meta, treatmentOf]);
  const allocations = useMemo(() => listDepositAllocations(groups), [groups]);
  return { byCanonical, groups, acceptances, meta, allocations, treatmentOf };
}

/** Every linked Business Activity payment, keyed by its canonical transaction id. */
export function useBusinessReconciliations(mirrorByTxId: Map<string, any> | undefined) {
  const { data: groups } = useMatchGroups();
  const { data: acceptances } = useDepositDifferenceAcceptances();
  const payments = useAuthoritativePayments();
  const refIds = useMemo(() => {
    const ids: string[] = [];
    for (const items of groups?.values() || []) for (const it of items) {
      const ref = (it.transaction as any).plaid_transaction_ref;
      if (ref) ids.push(ref);
    }
    return ids;
  }, [groups]);
  const { data: meta } = useRawDepositMeta(refIds);
  const { companies } = useCompanies();
  const treatmentOf = useMemo(() => cashTreatmentResolver(companies as any), [companies]);
  const byCanonical = useMemo(() => {
    const map = new Map<string, RecordReconciliation>();
    for (const items of groups?.values() || []) {
      const canonical = items.find((it) => it.isCanonical) ?? items.find((it) => (it.transaction as any).status === "active");
      if (!canonical) continue;
      const r = buildBusinessReconciliation(canonical.transaction as any, items, mirrorByTxId, acceptances, meta, payments.get(canonical.transaction.id), treatmentOf);
      if (r) map.set(canonical.transaction.id, r);
    }
    return map;
  }, [groups, acceptances, meta, mirrorByTxId, payments, treatmentOf]);
  return { byCanonical, groups, acceptances, meta, payments, treatmentOf };
}

/** Records the Income pages must surface: an unaccepted mismatch that is not simply still open. */
export function unresolvedDiscrepancies(byCanonical: Map<string, RecordReconciliation>): RecordReconciliation[] {
  return Array.from(byCanonical.values())
    .filter((r) => r.reconciliation.status === "discrepancy")
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
}
