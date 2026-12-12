/**
 * Read-only dry run over existing link data. It reports records whose stored
 * cash amounts or claims look wrong and what a repair WOULD change. It writes
 * nothing, and a proposed repair only ever concerns derived cash amounts —
 * never gross pay, withholding, deductions or how income is classified.
 */
import { toCents, fromCents } from "@/lib/depositReconciliation";

export type DiagnosticKind =
  | "stored_received_mismatch"
  | "stale_after_unlink"
  | "duplicate_claim"
  | "planner_destination_conflict"
  | "possible_duplicate_income";

export interface DiagnosticFinding {
  kind: DiagnosticKind;
  route: "personal" | "business" | "both";
  recordId: string;
  label: string;
  detail: string;
  /** Null when the record needs a person to decide. */
  proposedRepair: string | null;
}

export const DIAGNOSTIC_KIND_LABEL: Record<DiagnosticKind, string> = {
  stored_received_mismatch: "Stored received amount ≠ linked deposits",
  stale_after_unlink: "Stale amount or group after unlinking",
  duplicate_claim: "Deposit claimed more than once",
  planner_destination_conflict: "Conflicting Planner destination",
  possible_duplicate_income: "Possible duplicate income after unlinking",
};

export interface DiagnosticInput {
  transactions: any[];
  transactionLinks: any[];
  incomeEntries: any[];
  incomeEntryLinks: any[];
  plannerConversions: any[];
}

const usd = (cents: number) => `$${fromCents(cents).toFixed(2)}`;
const absCents = (v: unknown) => toCents(Math.abs(Number(v) || 0));

export function runDepositReconciliationDiagnostic(input: DiagnosticInput): DiagnosticFinding[] {
  const out: DiagnosticFinding[] = [];
  const txById = new Map<string, any>(input.transactions.map((t) => [t.id, t]));
  const ieById = new Map<string, any>(input.incomeEntries.map((e) => [e.id, e]));
  const activeTxLinks = input.transactionLinks.filter((l) => l.status === "linked");
  const activeIeLinks = input.incomeEntryLinks.filter((l) => l.status === "linked");

  // ── Business groups ─────────────────────────────────────────────
  const txGroups = new Map<string, any[]>();
  for (const l of activeTxLinks) txGroups.set(l.linked_group_id, [...(txGroups.get(l.linked_group_id) || []), l]);
  const canonicalWithActiveGroup = new Set<string>();
  for (const [groupId, links] of txGroups) {
    const canonical = txById.get(links[0].manual_transaction_id);
    if (!canonical) continue;
    const memberIds = Array.from(new Set(links.map((l) => l.plaid_transaction_record_id).filter((id) => id && id !== canonical.id)));
    const deposits = memberIds.map((id) => txById.get(id)).filter((t) => t && t.source_type === "plaid" && t.status === "merged");
    if (deposits.length === 0) continue;
    canonicalWithActiveGroup.add(canonical.id);
    const sum = deposits.reduce((s, d) => s + absCents(d.amount), 0);
    const stored = absCents(canonical.linked_plaid_amount);
    if (stored !== sum) {
      out.push({
        kind: "stored_received_mismatch",
        route: "business",
        recordId: canonical.id,
        label: `${canonical.vendor || "Payment"} · ${canonical.transaction_date}`,
        detail: `${deposits.length} linked deposit${deposits.length === 1 ? "" : "s"} total ${usd(sum)}; stored received amount is ${usd(stored)} (group ${groupId}).`,
        proposedRepair: `Set the stored received amount to ${usd(sum)}. No payroll value changes.`,
      });
    }
  }
  for (const t of input.transactions) {
    if (t.status !== "active" || canonicalWithActiveGroup.has(t.id)) continue;
    const inAnyActiveLink = activeTxLinks.some((l) => l.manual_transaction_id === t.id || l.plaid_transaction_record_id === t.id);
    if (inAnyActiveLink) continue;
    const staleAmount = t.linked_plaid_amount != null && absCents(t.linked_plaid_amount) > 0;
    const staleGroup = !!t.linked_group_id;
    if (staleAmount || staleGroup) {
      out.push({
        kind: "stale_after_unlink",
        route: "business",
        recordId: t.id,
        label: `${t.vendor || "Transaction"} · ${t.transaction_date}`,
        detail: [
          staleAmount ? `stored received amount ${usd(absCents(t.linked_plaid_amount))} with no linked deposit` : null,
          staleGroup ? "still points at a link group that has no active links" : null,
        ].filter(Boolean).join("; ") + ".",
        proposedRepair: "Clear the stored received amount and the stale group reference. No payroll value changes.",
      });
    }
  }

  // ── Personal groups ─────────────────────────────────────────────
  const isImported = (e: any) => String(e?.origin_type || "") === "plaid_import";
  const ieGroups = new Map<string, any[]>();
  for (const l of activeIeLinks) ieGroups.set(l.linked_group_id, [...(ieGroups.get(l.linked_group_id) || []), l]);
  for (const [groupId, links] of ieGroups) {
    const canonical = ieById.get(links[0].canonical_entry_id);
    if (!canonical || isImported(canonical)) continue;
    const deposits = Array.from(new Set(links.map((l) => l.merged_entry_id)))
      .map((id) => ieById.get(id)).filter((e) => e && isImported(e) && e.status === "merged");
    if (deposits.length < 2) continue;
    const amounts = deposits.map((d) => absCents(d.deposited_amount || d.gross_amount));
    const sum = amounts.reduce((s, c) => s + c, 0);
    const stored = absCents(canonical.deposited_amount);
    if (stored !== sum && amounts.includes(stored)) {
      const calcNet = toCents(Math.max(0,
        (Number(canonical.gross_amount) || 0) - (Number(canonical.taxes_withheld) || (Number(canonical.federal_withholding) || 0) + (Number(canonical.ss_withholding) || 0) + (Number(canonical.medicare_withholding) || 0))
        - (Number(canonical.state_withholding) || 0) - (Number(canonical.pre_tax_deductions) || 0) - (Number(canonical.retirement_401k) || 0)
        - (Number(canonical.hsa_contribution) || 0) - (Number(canonical.healthcare_deduction) || 0)));
      out.push({
        kind: "stored_received_mismatch",
        route: "personal",
        recordId: canonical.id,
        label: `${canonical.name || canonical.company || "Paycheck"} · ${canonical.income_date}`,
        detail: `${deposits.length} linked deposits total ${usd(sum)}; saved Net Received is ${usd(stored)}, the amount of a single deposit (group ${groupId}).`,
        proposedRepair: calcNet === sum
          ? `Set Net Received to ${usd(sum)} — it equals both the linked deposits and the net calculated from the saved payroll detail.`
          : null,
      });
    }
  }

  // ── Duplicate / conflicting claims ──────────────────────────────
  const txClaims = new Map<string, Set<string>>();
  for (const l of activeTxLinks) {
    if (!l.plaid_transaction_record_id) continue;
    const set = txClaims.get(l.plaid_transaction_record_id) || new Set<string>();
    set.add(l.linked_group_id);
    txClaims.set(l.plaid_transaction_record_id, set);
  }
  for (const [txId, groups] of txClaims) {
    if (groups.size < 2) continue;
    const t = txById.get(txId);
    out.push({
      kind: "duplicate_claim", route: "business", recordId: txId,
      label: `${t?.vendor || "Deposit"} · ${t?.transaction_date || ""}`,
      detail: `Linked in ${groups.size} active groups: ${[...groups].join(", ")}.`,
      proposedRepair: null,
    });
  }
  const ieClaims = new Map<string, Set<string>>();
  for (const l of activeIeLinks) {
    const set = ieClaims.get(l.merged_entry_id) || new Set<string>();
    set.add(l.linked_group_id);
    ieClaims.set(l.merged_entry_id, set);
  }
  for (const [entryId, groups] of ieClaims) {
    if (groups.size < 2) continue;
    const e = ieById.get(entryId);
    out.push({
      kind: "duplicate_claim", route: "personal", recordId: entryId,
      label: `${e?.name || "Deposit"} · ${e?.income_date || ""}`,
      detail: `Linked in ${groups.size} active groups: ${[...groups].join(", ")}.`,
      proposedRepair: null,
    });
  }
  // Same raw bank deposit claimed through both routes.
  const rawOfTx = (t: any) => t?.plaid_transaction_ref || null;
  const businessRaw = new Map<string, string>();
  for (const txId of txClaims.keys()) {
    const raw = rawOfTx(txById.get(txId));
    if (raw) businessRaw.set(raw, txId);
    businessRaw.set(txId, txId);
  }
  for (const entryId of ieClaims.keys()) {
    const e = ieById.get(entryId);
    const linkId = e?.linked_transaction_id;
    if (!linkId) continue;
    const raw = rawOfTx(txById.get(linkId)) || linkId;
    const hit = businessRaw.get(raw) || businessRaw.get(linkId);
    if (hit) {
      out.push({
        kind: "duplicate_claim", route: "both", recordId: entryId,
        label: `${e?.name || "Deposit"} · ${e?.income_date || ""}`,
        detail: `The same bank deposit is linked to a Personal Income paycheck and to a Business Activity payment (transaction ${hit}).`,
        proposedRepair: null,
      });
    }
  }

  // ── Planner conversion destinations ─────────────────────────────
  const destSeen = new Map<string, string>();
  for (const c of input.plannerConversions) {
    const dest = c.income_entry_id || c.transaction_id;
    if (!dest) continue;
    const label = `Planned ${c.occurrence_date} (conversion ${c.id})`;
    const prior = destSeen.get(dest);
    if (prior) {
      out.push({
        kind: "planner_destination_conflict", route: c.income_entry_id ? "personal" : "business", recordId: c.id, label,
        detail: `Points at the same record as conversion ${prior} (${dest}).`,
        proposedRepair: null,
      });
    } else destSeen.set(dest, c.id);
    const row = c.income_entry_id ? ieById.get(c.income_entry_id) : txById.get(c.transaction_id);
    if (row && row.status === "merged") {
      out.push({
        kind: "planner_destination_conflict", route: c.income_entry_id ? "personal" : "business", recordId: c.id, label,
        detail: `Its destination (${dest}) is a merged deposit, not the paycheck that represents this income.`,
        proposedRepair: null,
      });
    }
  }

  // ── Possible duplicate income after unlinking ───────────────────
  for (const l of input.transactionLinks) {
    if (l.status === "linked" || !l.plaid_transaction_record_id || !l.manual_transaction_id) continue;
    const dep = txById.get(l.plaid_transaction_record_id);
    const canonical = txById.get(l.manual_transaction_id);
    if (!dep || !canonical) continue;
    if (dep.source_type !== "plaid" || dep.transaction_type !== "income" || dep.status !== "active" || dep.excluded_from_reports) continue;
    if (canonical.source_type === "plaid" || canonical.status !== "active" || canonical.transaction_type !== "income" || canonical.excluded_from_reports) continue;
    if (activeTxLinks.some((x) => x.plaid_transaction_record_id === dep.id)) continue;
    if (out.some((f) => f.kind === "possible_duplicate_income" && f.recordId === dep.id)) continue;
    out.push({
      kind: "possible_duplicate_income", route: "business", recordId: dep.id,
      label: `${dep.vendor || "Deposit"} · ${dep.transaction_date} · ${usd(absCents(dep.amount))}`,
      detail: `Was unlinked from "${canonical.vendor || "payment"}" (${canonical.transaction_date}, ${usd(absCents(canonical.amount))}), which is still counted. Both now count as income.`,
      proposedRepair: null,
    });
  }
  for (const l of input.incomeEntryLinks) {
    if (l.status === "linked") continue;
    const dep = ieById.get(l.merged_entry_id);
    const canonical = ieById.get(l.canonical_entry_id);
    if (!dep || !canonical || !isImported(dep) || isImported(canonical)) continue;
    if (dep.status !== "received" || dep.include_in_tax_estimate === false) continue;
    if (canonical.status === "merged" || canonical.include_in_tax_estimate === false) continue;
    if (activeIeLinks.some((x) => x.merged_entry_id === dep.id)) continue;
    if (out.some((f) => f.kind === "possible_duplicate_income" && f.recordId === dep.id)) continue;
    out.push({
      kind: "possible_duplicate_income", route: "personal", recordId: dep.id,
      label: `${dep.name || "Deposit"} · ${dep.income_date} · ${usd(absCents(dep.deposited_amount || dep.gross_amount))}`,
      detail: `Was unlinked from "${canonical.name || canonical.company || "paycheck"}" (${canonical.income_date}), which is still counted. Both now count as income.`,
      proposedRepair: null,
    });
  }
  return out;
}
