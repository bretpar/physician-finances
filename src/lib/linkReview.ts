/**
 * Pure builder for the Link Review page. Lists income entries and deposits
 * whose links are missing or uncertain and explains how each is currently
 * counted. "Counted" is read from the canonical record-selection bridge,
 * never recomputed here. No tax math.
 */
import { entryHasAccountingDetail, isBankImportTransaction } from "@/lib/linkCompetingRecords";

type Row = Record<string, any>;

export type LinkReviewKind =
  | "suggested"
  | "unlinked_deposit"
  | "unconfirmed_income"
  | "auto_linked"
  | "merge_group"
  | "income_conflict"
  | "net_difference";

export interface LinkReviewItem {
  key: string;
  kind: LinkReviewKind;
  title: string;
  date: string | null;
  amount: number;
  howCounted: string;
  /** Transaction ids involved (for actions). */
  transactionIds: string[];
  groupId?: string | null;
  confidenceLabel?: string;
  /** For merge groups: every transaction to link into a single group. */
  linkAllIds?: string[];
  /** Net difference the user already confirmed (kept visible, not open). */
  confirmed?: boolean;
  /** Net difference: key and exact state a confirmation is saved against. */
  acceptanceKey?: string;
}

export interface LinkReviewArgs {
  transactions: Row[];
  incomeEntries: Row[];
  transactionLinks: Row[];
  suggestions: Array<{ kind: "single" | "split"; plaidTx: Row; manualTx?: Row; manualTxs?: Row[]; confidenceLabel: string; reasons: string[] }>;
  /** Output of buildRecordSelectionBridge (may be null while loading). */
  bridge: { incomeTransactions: Row[]; mergeGroups: Row[] } | null;
  dismissedKeys: Set<string>;
  today: string; // YYYY-MM-DD
}

const num = (v: unknown) => Math.abs(Number(v) || 0);
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const isImported = (t: Row) => t.source_type === "plaid";
const isIncome = (t: Row) => t.transaction_type === "income";
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function countedText(txId: string, bridgeTx: Map<string, Row>, fallbackAmount: number): string {
  const b = bridgeTx.get(txId);
  if (!b) return "Not part of the current tax-year calculation.";
  if (b.included === "gross") return `Counted as business income: ${money(b.gross_selected_for_calculation)}.`;
  return `Not counted in your taxes (${b.reason}). Amount on record: ${money(fallbackAmount)}.`;
}

export function buildLinkReviewItems(args: LinkReviewArgs): LinkReviewItem[] {
  const bridgeTx = new Map((args.bridge?.incomeTransactions ?? []).map((t) => [t.id as string, t]));
  const items: LinkReviewItem[] = [];
  const inSuggestion = new Set<string>();

  for (const s of args.suggestions) {
    const manual = s.kind === "single" ? [s.manualTx!] : s.manualTxs ?? [];
    if (!isIncome(s.plaidTx)) continue;
    const ids = [...manual.map((m) => m.id), s.plaidTx.id];
    ids.forEach((id) => inSuggestion.add(id));
    const manualTotal = manual.reduce((a, m) => a + num(m.amount), 0);
    items.push({
      key: `suggested:${[...ids].sort().join(",")}`,
      kind: "suggested",
      title: `${s.plaidTx.merchant_name || s.plaidTx.vendor || "Deposit"} ↔ ${manual.map((m) => m.vendor).join(", ")}`,
      date: s.plaidTx.transaction_date,
      amount: num(s.plaidTx.amount),
      confidenceLabel: s.confidenceLabel,
      howCounted:
        `Right now both are counted separately: the deposit (${money(num(s.plaidTx.amount))}) and your entry (${money(manualTotal)}). ` +
        `Confirming keeps your entry and stops counting the deposit, so the income is counted once.`,
      transactionIds: ids,
    });
  }

  const linkedTxIds = new Set<string>();
  for (const l of args.transactionLinks) {
    if (l.status !== "linked") continue;
    if (l.manual_transaction_id) linkedTxIds.add(l.manual_transaction_id);
    if (l.plaid_transaction_record_id) linkedTxIds.add(l.plaid_transaction_record_id);
  }
  const isLinked = (t: Row) => t.match_status === "linked" || !!t.linked_group_id || linkedTxIds.has(t.id);

  for (const t of args.transactions) {
    if (!isIncome(t) || t.status !== "active" || isLinked(t) || inSuggestion.has(t.id)) continue;
    if (isImported(t)) {
      items.push({
        key: `deposit:${t.id}`,
        kind: "unlinked_deposit",
        title: t.vendor || "Bank deposit",
        date: t.transaction_date,
        amount: num(t.amount),
        howCounted: `${countedText(t.id, bridgeTx, num(t.amount))} It isn't linked to an income entry, so no pay-stub deductions or withholding are attached and it may duplicate an entry.`,
        transactionIds: [t.id],
      });
    } else if (t.source_type === "manual" && daysBetween(t.transaction_date, args.today) >= 7) {
      items.push({
        key: `income:${t.id}`,
        kind: "unconfirmed_income",
        title: t.vendor || "Income entry",
        date: t.transaction_date,
        amount: num(t.amount),
        howCounted: `${countedText(t.id, bridgeTx, num(t.amount))} No bank deposit has been linked to confirm it.`,
        transactionIds: [t.id],
      });
    }
  }

  // Automatic (not user-confirmed) income links.
  const autoGroups = new Map<string, Set<string>>();
  for (const l of args.transactionLinks) {
    if (l.status !== "linked" || l.created_by_user) continue;
    const set = autoGroups.get(l.linked_group_id) ?? new Set<string>();
    if (l.manual_transaction_id) set.add(l.manual_transaction_id);
    if (l.plaid_transaction_record_id) set.add(l.plaid_transaction_record_id);
    autoGroups.set(l.linked_group_id, set);
  }
  const txById = new Map(args.transactions.map((t) => [t.id as string, t]));
  for (const [gid, ids] of autoGroups) {
    const rows = [...ids].map((id) => txById.get(id)).filter(Boolean) as Row[];
    if (rows.length < 2 || !rows.some(isIncome)) continue;
    const kept = rows.find((r) => r.status === "active");
    items.push({
      key: `auto:${gid}`,
      kind: "auto_linked",
      title: rows.map((r) => r.vendor).join(" ↔ "),
      date: kept?.transaction_date ?? rows[0].transaction_date,
      amount: num(kept?.amount),
      howCounted: kept
        ? `Linked automatically. Only "${kept.vendor}" (${money(num(kept.amount))}) is counted; the other ${rows.length - 1} record(s) are not.`
        : "Linked automatically, but no record in the group is active, so none is counted.",
      transactionIds: rows.map((r) => r.id),
      groupId: gid,
    });
  }

  // Merge groups with stranded income entries.
  for (const g of args.bridge?.mergeGroups ?? []) {
    if (!g.flags?.length) continue;
    const stranded = g.stranded_income_entries ?? [];
    const memberIds: string[] = (g.members ?? []).filter((m: Row) => m.status !== "missing").map((m: Row) => m.id);
    const strandedTxIds: string[] = stranded.map((s: Row) => s.linked_transaction_id);
    const all = [...new Set([...strandedTxIds, ...memberIds])];
    const first = stranded[0];
    items.push({
      key: `merge:${g.linked_group_id ?? strandedTxIds.join(",")}`,
      kind: "merge_group",
      title: `${first?.company ?? "Income"} — entry and deposits don't line up`,
      date: first?.date ?? null,
      amount: Number(g.stranded_gross) || 0,
      howCounted:
        `Your entry (${money(Number(g.stranded_gross) || 0)}) is merged away and not counted, along with its deductions and withholding. ` +
        `Currently counted from this group: ${money(Number(g.surviving_counted_amount) || 0)}. ` +
        `Linking all deposits to the entry counts the entry's gross once and attaches its deductions and withholding.`,
      transactionIds: all,
      groupId: g.linked_group_id ?? null,
      linkAllIds: all,
    });
  }

  return items
    .filter((i) => !args.dismissedKeys.has(i.key))
    .sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
}

/** Records the given one could be linked to: deposits for entries, entries for deposits (±30 days, unlinked). */
export function manualLinkCandidates(deposit: Row, transactions: Row[]): Row[] {
  const wantImported = !isImported(deposit);
  return transactions
    .filter(
      (t) =>
        t.id !== deposit.id &&
        isIncome(t) &&
        t.status === "active" &&
        isImported(t) === wantImported &&
        t.match_status !== "linked" &&
        !t.linked_group_id &&
        Math.abs(daysBetween(t.transaction_date, deposit.transaction_date)) <= 30,
    )
    .sort(
      (a, b) =>
        Math.abs(daysBetween(a.transaction_date, deposit.transaction_date)) -
        Math.abs(daysBetween(b.transaction_date, deposit.transaction_date)),
    );
}

// ── Historical payment conflicts ──────────────────────────────────────────
/** A net difference below this is rounding, not a finding (cents dropped from a saved Net Received). */
export const MATERIAL_NET_DIFFERENCE_CENTS = 100;

interface LineageFindingLike {
  groupId: string | null;
  strandedEntryIds: string[];
  survivorTransactionId: string | null;
  status: string;
  countedBefore: number;
  missingEvidence: string[];
  components?: Array<{ transactionId: string; amount: number }>;
}

/**
 * Merge groups the lineage could neither prove nor propose: two income
 * records exist for one payment and only one is counted. Built from the
 * estimate's own findings (`applyMergeLineageGross`), so the amounts are the
 * ones the taxes use. Display only — nothing is repaired, and these cannot be
 * marked as reviewed: they stay until the records themselves are resolved.
 */
export function buildLineageConflictItems(args: {
  findings: ReadonlyArray<LineageFindingLike>;
  incomeEntries: Row[];
  /** Full transaction history (merged rows included), to recognise bank copies. */
  transactionHistory?: Row[];
}): LinkReviewItem[] {
  const entryById = new Map(args.incomeEntries.map((e) => [e.id as string, e]));
  const txById = new Map((args.transactionHistory ?? []).map((t) => [t.id as string, t]));
  // The import copy of a linked bank deposit says nothing the deposit doesn't:
  // it is the cash side of a normal link, not a second income record.
  const isBankCopy = (e: Row) => {
    const t = txById.get(e.linked_transaction_id);
    return !!t && isBankImportTransaction(t) && !entryHasAccountingDetail(e, t);
  };
  const out: LinkReviewItem[] = [];
  for (const f of args.findings) {
    if (f.status !== "ambiguous") continue;
    const entries = f.strandedEntryIds.map((id) => entryById.get(id)).filter(Boolean) as Row[];
    if (!entries.length || entries.every(isBankCopy)) continue;
    const gross = entries.reduce((s, e) => s + (Number(e.paycheck_amount) || 0), 0);
    const counted = Number(f.countedBefore) || 0;
    const difference = Math.round((gross - counted) * 100) / 100;
    const employee = entries.reduce((s, e) => s + Math.max(0, Number(e.retirement_401k) || 0), 0);
    const employer = entries.reduce((s, e) => s + Math.max(0, Number(e.employer_retirement_contribution) || 0), 0);
    const withheld = entries.reduce((s, e) => s + ["federal_withholding", "state_withholding", "ss_withholding", "medicare_withholding"].reduce((a, k) => a + Math.max(0, Number(e[k]) || 0), 0), 0);
    const others = f.components ?? [];
    const linkedTotal = counted + others.reduce((s, c) => s + c.amount, 0);
    const first = entries[0];
    const parts = [
      `Two income records exist for this payment. Your entry says ${money(gross)} gross, but it was merged into bank deposits and is not counted.`,
      counted > 0 ? `Counted instead: the ${money(counted)} bank deposit.` : "No record in the group is counted.",
      `Difference between the two records: ${money(Math.abs(difference))}.`,
      others.length ? `Other linked deposits, not counted: ${others.map((c) => money(c.amount)).join(", ")} (all linked deposits total ${money(linkedTotal)}).` : "",
      employee > 0 || employer > 0
        ? `Retirement on your entry is unverified and in no deduction: ${[employee > 0 ? `${money(employee)} employee` : "", employer > 0 ? `${money(employer)} employer` : ""].filter(Boolean).join(", ")}.`
        : "",
      withheld > 0 ? `Withholding on your entry (${money(withheld)}) is not counted either.` : "",
      f.missingEvidence.length ? `Not settled automatically because ${f.missingEvidence.join("; ")}.` : "",
      "Your records are unchanged.",
    ];
    out.push({
      key: `conflict:${f.groupId ?? f.strandedEntryIds.join(",")}`,
      kind: "income_conflict",
      title: `${first.company || "Income"} — two income records for one payment`,
      date: first.income_date ?? null,
      amount: Math.abs(difference),
      howCounted: parts.filter(Boolean).join(" "),
      transactionIds: [...entries.map((e) => e.linked_transaction_id as string), ...(f.survivorTransactionId ? [f.survivorTransactionId] : []), ...others.map((c) => c.transactionId)],
      groupId: f.groupId,
    });
  }
  return out;
}

interface ReconciliationLike {
  canonicalId: string;
  acceptanceKey: string;
  label: string;
  date: string | null;
  groupId: string | null;
  reconciliation: { status: string; expectedCents: number; receivedCents: number; differenceCents: number; deposits: ReadonlyArray<unknown> };
}

/**
 * Linked payments whose deposits do not add up to the expected net. Gross,
 * expected net and deposits are reported side by side and never merged into
 * one another. Read from the existing reconciliation (`computeReconciliation`).
 */
export function buildNetDifferenceItems(args: {
  reconciliations: ReadonlyArray<ReconciliationLike>;
  /** Saved gross per canonical record id (display only). */
  grossById?: ReadonlyMap<string, number>;
}): LinkReviewItem[] {
  const out: LinkReviewItem[] = [];
  for (const r of args.reconciliations) {
    const rec = r.reconciliation;
    const open = rec.status === "discrepancy" || rec.status === "partially_matched";
    const confirmed = rec.status === "confirmed_difference";
    if ((!open && !confirmed) || Math.abs(rec.differenceCents) < MATERIAL_NET_DIFFERENCE_CENTS) continue;
    const diff = Math.abs(rec.differenceCents) / 100;
    const gross = args.grossById?.get(r.canonicalId);
    const n = rec.deposits.length;
    out.push({
      key: `net:${r.acceptanceKey}`,
      kind: "net_difference",
      title: `${r.label} — deposits ${rec.differenceCents < 0 ? "below" : "above"} expected net`,
      date: r.date,
      amount: diff,
      confirmed,
      acceptanceKey: r.acceptanceKey,
      groupId: r.groupId,
      transactionIds: [r.canonicalId],
      howCounted:
        `${gross != null ? `Gross income ${money(gross)} (counted, unchanged). ` : ""}Expected bank deposit ${money(rec.expectedCents / 100)}. ` +
        `${n} linked deposit${n === 1 ? "" : "s"} totaling ${money(rec.receivedCents / 100)}: ${money(diff)} ${rec.differenceCents < 0 ? "less" : "more"} than expected. ` +
        (confirmed
          ? "You confirmed this difference. Gross, withholding and deductions were not changed."
          : rec.differenceCents < 0
            ? "A deposit may still be missing, or the saved net is too high. Deposits never replace your gross, withholding or deductions."
            : "The saved net or deductions may be off. Deposits never replace your gross, withholding or deductions."),
    });
  }
  return out.sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
}
