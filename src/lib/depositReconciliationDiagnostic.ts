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
  | "possible_duplicate_income"
  | "allocation_limit"
  | "invalid_allocation"
  | "ownership_conflict"
  | "raw_lineage"
  | "interrupted_conversion"
  | "provisional_counted_confirmed";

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
  possible_duplicate_income: "Possible duplicate income",
  allocation_limit: "Deposit claimed beyond its amount",
  invalid_allocation: "Invalid or duplicate allocation",
  ownership_conflict: "Ownership conflict or stale link",
  raw_lineage: "Bank transaction lineage",
  interrupted_conversion: "Interrupted or released conversion",
  provisional_counted_confirmed: "Unconfirmed payroll counted as confirmed",
};

export interface DiagnosticInput {
  transactions: any[];
  transactionLinks: any[];
  incomeEntries: any[];
  incomeEntryLinks: any[];
  plannerConversions: any[];
  /** Raw bank transactions (optional; lineage checks are skipped without it). */
  plaidTransactions?: any[];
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
  // ── Explicit allocations, legacy full-deposit links, one shared limit ──
  const depositAmountCents = (e: any) => absCents(e?.deposited_amount || e?.gross_amount || e?.paycheck_amount);
  const linksByDeposit = new Map<string, any[]>();
  for (const l of activeIeLinks) linksByDeposit.set(l.merged_entry_id, [...(linksByDeposit.get(l.merged_entry_id) || []), l]);
  for (const [depositId, links] of linksByDeposit) {
    const dep = ieById.get(depositId);
    const live = links.filter((l) => ieById.has(l.canonical_entry_id));
    if (!dep || live.length === 0) continue;
    const depCents = depositAmountCents(dep);
    const explicit = live.filter((l) => l.allocated_amount != null);
    const legacy = live.filter((l) => l.allocated_amount == null);
    const label = `${dep.name || "Deposit"} · ${dep.income_date} · ${usd(depCents)}`;
    // A legacy link claims the whole deposit; explicit shares claim their amount.
    const claimed = explicit.reduce((sum, l) => sum + absCents(l.allocated_amount), 0) + legacy.length * depCents;
    if (claimed > depCents) {
      out.push({
        kind: "allocation_limit", route: "personal", recordId: depositId, label,
        detail: `${explicit.length} explicit share${explicit.length === 1 ? "" : "s"} and ${legacy.length} whole-deposit link${legacy.length === 1 ? "" : "s"} claim ${usd(claimed)} of a ${usd(depCents)} deposit.`,
        proposedRepair: null,
      });
    }
    for (const l of explicit) {
      if (Number(l.allocated_amount) <= 0) {
        out.push({
          kind: "invalid_allocation", route: "personal", recordId: l.id, label,
          detail: `Share of ${Number(l.allocated_amount).toFixed(2)} for paycheck ${l.canonical_entry_id} is zero or negative.`,
          proposedRepair: null,
        });
      }
    }
    const pairs = new Map<string, number>();
    for (const l of live) pairs.set(l.canonical_entry_id, (pairs.get(l.canonical_entry_id) || 0) + 1);
    for (const [canonicalId, count] of pairs) {
      if (count > 1) {
        out.push({
          kind: "invalid_allocation", route: "personal", recordId: depositId, label,
          detail: `${count} active links join this deposit to the same paycheck (${canonicalId}).`,
          proposedRepair: null,
        });
      }
    }
  }

  // ── Ownership and stale links ──────────────────────────────────
  const owned = (link: any, row: any) =>
    !row?.user_id || !link?.user_id || row.user_id === link.user_id
    || (link.organization_id && row.organization_id === link.organization_id);
  for (const l of activeIeLinks) {
    const c = ieById.get(l.canonical_entry_id);
    const m = ieById.get(l.merged_entry_id);
    if (!c || !m) {
      out.push({
        kind: "ownership_conflict", route: "personal", recordId: l.id,
        label: `Link ${l.id}`,
        detail: `Active link whose ${!c ? "paycheck" : "deposit"} record is missing or not visible to this account (${!c ? l.canonical_entry_id : l.merged_entry_id}). It is ignored by every check and blocks nothing.`,
        proposedRepair: "Mark the link unlinked. No income record changes.",
      });
    } else if (!owned(l, c) || !owned(l, m)) {
      out.push({
        kind: "ownership_conflict", route: "personal", recordId: l.id,
        label: `${c.name || "Paycheck"} · ${c.income_date}`,
        detail: "The link, the paycheck and the deposit do not share one owner.",
        proposedRepair: null,
      });
    }
  }
  for (const l of activeTxLinks) {
    for (const id of [l.manual_transaction_id, l.plaid_transaction_record_id]) {
      const t = id ? txById.get(id) : null;
      if (t && !owned(l, t)) {
        out.push({
          kind: "ownership_conflict", route: "business", recordId: l.id,
          label: `${t.vendor || "Transaction"} · ${t.transaction_date}`,
          detail: "The link and the transaction it joins do not share one owner.",
          proposedRepair: null,
        });
      }
    }
  }

  // ── Raw bank transaction lineage ───────────────────────────────
  if (input.plaidTransactions) {
    const rawById = new Map<string, any>(input.plaidTransactions.map((r) => [r.id, r]));
    const rawOfLink = (id: string | null | undefined) => (id ? (rawById.has(id) ? id : rawOfTx(txById.get(id))) : null);
    for (const t of input.transactions) {
      if (t.plaid_transaction_ref && !rawById.has(t.plaid_transaction_ref)) {
        out.push({
          kind: "raw_lineage", route: "business", recordId: t.id,
          label: `${t.vendor || "Transaction"} · ${t.transaction_date}`,
          detail: `Points at a bank transaction that no longer exists (${t.plaid_transaction_ref}).`,
          proposedRepair: null,
        });
      }
    }
    // One raw deposit standing behind more than one income record that counts.
    const countedByRaw = new Map<string, any[]>();
    for (const e of input.incomeEntries) {
      const raw = rawOfLink(e.linked_transaction_id);
      if (!raw || e.status !== "received" || e.include_in_tax_estimate === false) continue;
      countedByRaw.set(raw, [...(countedByRaw.get(raw) || []), e]);
    }
    for (const [raw, rows] of countedByRaw) {
      if (rows.length < 2) continue;
      out.push({
        kind: "raw_lineage", route: "personal", recordId: raw,
        label: `${rows[0].name || "Deposit"} · ${rows[0].income_date}`,
        detail: `${rows.length} counted income records stand on the same bank transaction: ${rows.map((r) => r.id).join(", ")}.`,
        proposedRepair: null,
      });
    }
    // Genuine twins are kept apart by a suffixed fingerprint; listed for reference.
    const twinGroups = new Map<string, any[]>();
    for (const r of input.plaidTransactions) {
      const fp = String(r.dedupe_fingerprint || "");
      if (!fp) continue;
      const base = fp.includes("|#") ? fp.slice(0, fp.indexOf("|#")) : fp;
      twinGroups.set(base, [...(twinGroups.get(base) || []), r]);
    }
    for (const rows of twinGroups.values()) {
      if (rows.length < 2) continue;
      const accounts = new Set(rows.map((r) => r.plaid_account_id));
      out.push({
        kind: "raw_lineage", route: "both", recordId: rows[0].id,
        label: `${rows[0].name || "Bank transaction"} · ${rows[0].date} · ${usd(absCents(rows[0].amount))}`,
        detail: `${rows.length} bank transactions share this date, amount and description across ${accounts.size} account${accounts.size === 1 ? "" : "s"} and are kept as separate deposits (${rows.map((r) => r.plaid_transaction_id).join(", ")}).`,
        proposedRepair: "None — distinct deposits. Listed so a wrongly split reconnect can be recognised.",
      });
    }
  }

  // ── Interrupted or released conversions ────────────────────────
  for (const c of input.plannerConversions) {
    const label = `Planned ${c.occurrence_date}${c.bonus_event_id ? " (bonus)" : ""} (conversion ${c.id})`;
    const hasEntry = !!c.income_entry_id && ieById.has(c.income_entry_id);
    const hasTx = !!c.transaction_id && txById.has(c.transaction_id);
    const orphans = input.incomeEntries.filter((e) => e.origin_planner_conversion_id === c.id && e.id !== c.income_entry_id && e.status === "received");
    if (c.status === "converted" && !hasEntry && !hasTx) {
      out.push({
        kind: "interrupted_conversion", route: c.ledger_bucket === "business" ? "business" : "personal", recordId: c.id, label,
        detail: orphans.length > 0
          ? `Marked converted but not joined to its ledger record; ${orphans.length} paycheck record${orphans.length === 1 ? "" : "s"} point back at it (${orphans.map((e) => e.id).join(", ")}).`
          : "Marked converted but no ledger record exists. The Planner shows it as done while nothing is recorded.",
        proposedRepair: orphans.length === 1
          ? `Join the conversion to paycheck ${orphans[0].id}. No payroll value changes.`
          : "Recording it again from the Planner reuses this conversion; no duplicate is created.",
      });
    } else if (c.status === "cancelled") {
      out.push({
        kind: "interrupted_conversion", route: c.ledger_bucket === "business" ? "business" : "personal", recordId: c.id, label,
        detail: "Its ledger record was deleted and the occurrence went back to the Planner. It can be recorded again or removed there.",
        proposedRepair: "None needed — recording it again reuses this conversion.",
      });
    }
  }

  // ── Payroll counted as confirmed while it disagrees with the bank cash ──
  for (const [, links] of ieGroups) {
    const byCanonical = new Map<string, any[]>();
    for (const l of links) byCanonical.set(l.canonical_entry_id, [...(byCanonical.get(l.canonical_entry_id) || []), l]);
    for (const [canonicalId, mine] of byCanonical) {
      const e = ieById.get(canonicalId);
      if (!e || e.origin_type !== "planner_converted" || e.needs_review === true || e.status !== "received") continue;
      const cash = mine.reduce((sum, l) => {
        const dep = ieById.get(l.merged_entry_id);
        if (!dep || !isImported(dep)) return sum;
        return sum + (l.allocated_amount != null ? absCents(l.allocated_amount) : depositAmountCents(dep));
      }, 0);
      if (cash === 0) continue;
      const net = absCents(e.deposited_amount);
      if (cash !== net) {
        out.push({
          kind: "provisional_counted_confirmed", route: "personal", recordId: e.id,
          label: `${e.name || e.company || "Paycheck"} · ${e.income_date}`,
          detail: `Recorded from a Planner estimate and counted as confirmed actual income (gross ${usd(absCents(e.gross_amount))}), but its linked bank cash is ${usd(cash)} against a saved net of ${usd(net)}. A bank link may have cleared its review flag.`,
          proposedRepair: null,
        });
      }
    }
  }

  // ── Deposit and paycheck both counted (e.g. after an interrupted allocation) ──
  const dayMs = 86400000;
  for (const dep of input.incomeEntries) {
    if (!isImported(dep) || dep.status !== "received" || dep.include_in_tax_estimate === false) continue;
    if (activeIeLinks.some((l) => l.merged_entry_id === dep.id || l.canonical_entry_id === dep.id)) continue;
    if (out.some((f) => f.kind === "possible_duplicate_income" && f.recordId === dep.id)) continue;
    const depCents = depositAmountCents(dep);
    const depTime = new Date(dep.income_date).getTime();
    const near = input.incomeEntries.filter((e) =>
      e.id !== dep.id && e.origin_type === "planner_converted" && e.status === "received" && e.include_in_tax_estimate !== false
      && !activeIeLinks.some((l) => l.canonical_entry_id === e.id)
      && Math.abs(new Date(e.income_date).getTime() - depTime) <= 5 * dayMs
      && absCents(e.deposited_amount) > 0 && absCents(e.deposited_amount) <= depCents);
    if (near.length === 0) continue;
    out.push({
      kind: "possible_duplicate_income", route: "personal", recordId: dep.id,
      label: `${dep.name || "Deposit"} · ${dep.income_date} · ${usd(depCents)}`,
      detail: `Counted as income on its own while ${near.length} Planner-recorded paycheck${near.length === 1 ? "" : "s"} within 5 days (${near.map((e) => `${e.income_date} net ${usd(absCents(e.deposited_amount))}`).join("; ")}) ${near.length === 1 ? "is" : "are"} also counted and not linked to any deposit.`,
      proposedRepair: null,
    });
  }
  return out;
}
