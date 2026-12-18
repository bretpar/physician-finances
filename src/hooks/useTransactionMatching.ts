import { useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getUserOrgId } from "@/hooks/useOrgId";
import { toast } from "sonner";
import type { DbTransaction } from "@/hooks/useTransactions";
import type { IncomeEntry } from "@/hooks/useIncome";
import { getTotalFederalPaid } from "@/lib/federalWithholding";
import { findExpenseAutoLinkPairs, type AutoLinkCandidate } from "@/lib/expenseAutoLink";
import { competingRecordsError, isAccountingRecord, isBankImportTransaction, resolveLinkPrimary, groupEntriesByTransaction, requireValidationRows, primaryMismatchError, LinkValidationUnavailableError, ACCOUNTING_ENTRY_COLUMNS, REQUIRED_ENTRY_COLUMNS, REQUIRED_TRANSACTION_COLUMNS } from "@/lib/linkCompetingRecords";

export type ConfidenceLabel = "Strong match" | "Possible match" | "Review needed";

export interface SingleSuggestedMatch {
  kind: "single";
  manualTx: DbTransaction;
  plaidTx: DbTransaction;
  confidence: number;
  confidenceLabel: ConfidenceLabel;
  reasons: string[];
}

export interface SplitSuggestedMatch {
  kind: "split";
  /** The single imported Plaid deposit covering multiple manual entries. */
  plaidTx: DbTransaction;
  /** 2-3 manual income entries whose net/gross sums to the deposit. */
  manualTxs: DbTransaction[];
  /** What we summed on the manual side (net when known, else gross). */
  sumTarget: number;
  confidence: number;
  confidenceLabel: ConfidenceLabel;
  reasons: string[];
}

export type SuggestedMatch = SingleSuggestedMatch | SplitSuggestedMatch;

/**
 * Pure helper for the linking eligibility check. Determines which selected
 * transactions are truly already linked (and thus must be unlinked before
 * being re-linked) versus which link rows are stale (single-sided / orphan
 * group with no live partner) and can be cleaned up silently.
 *
 * A link group counts as "active" only when ≥2 distinct partner transactions
 * referenced by the group still exist. Review status, possible-match status,
 * duplicate flags, Plaid metadata, and stale denormalized
 * `transactions.linked_group_id` are NOT considered "linked".
 */
export function computeLinkEligibility(args: {
  selectedTxIds: string[];
  directLinks: Array<{
    id: string;
    manual_transaction_id: string | null;
    plaid_transaction_record_id: string | null;
    linked_group_id: string;
  }>;
  groupRows: Array<{
    id: string;
    manual_transaction_id: string | null;
    plaid_transaction_record_id: string | null;
    linked_group_id: string;
  }>;
  liveTxIds: Set<string>;
}): {
  trulyLinked: Array<{ txId: string; groupId: string; reason: string }>;
  staleLinkIds: string[];
  activeGroupIds: Set<string>;
} {
  const groupPartnerIds = new Map<string, Set<string>>();
  for (const l of args.groupRows) {
    const set = groupPartnerIds.get(l.linked_group_id) || new Set<string>();
    if (l.manual_transaction_id) set.add(l.manual_transaction_id);
    if (l.plaid_transaction_record_id) set.add(l.plaid_transaction_record_id);
    groupPartnerIds.set(l.linked_group_id, set);
  }
  const activeGroupIds = new Set<string>();
  for (const [gid, partners] of groupPartnerIds.entries()) {
    const liveCount = [...partners].filter((p) => args.liveTxIds.has(p)).length;
    if (liveCount >= 2) activeGroupIds.add(gid);
  }
  const trulyLinked: Array<{ txId: string; groupId: string; reason: string }> = [];
  const staleLinkIds: string[] = [];
  for (const l of args.directLinks) {
    const selectedSide =
      (l.manual_transaction_id && args.selectedTxIds.includes(l.manual_transaction_id) && l.manual_transaction_id) ||
      (l.plaid_transaction_record_id && args.selectedTxIds.includes(l.plaid_transaction_record_id) && l.plaid_transaction_record_id) ||
      null;
    if (!selectedSide) continue;
    if (activeGroupIds.has(l.linked_group_id)) {
      trulyLinked.push({
        txId: selectedSide,
        groupId: l.linked_group_id,
        reason: "active_link_group_with_live_partners",
      });
    } else {
      staleLinkIds.push(l.id);
    }
  }
  return { trulyLinked, staleLinkIds, activeGroupIds };
}

// ---- Transaction Links ----
export function useTransactionLinks() {
  return useQuery({
    queryKey: ["transaction-links"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("transaction_links")
        .select("*")
        .eq("status", "linked");
      if (error) throw error;
      return data || [];
    },
  });
}

// ---- Match Ignores ----
export function useMatchIgnores() {
  return useQuery({
    queryKey: ["match-ignores"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("transaction_match_ignores")
        .select("*");
      if (error) throw error;
      return data || [];
    },
  });
}

function getConfidenceLabel(score: number): "Strong match" | "Possible match" | "Review needed" {
  if (score >= 75) return "Strong match";
  if (score >= 50) return "Possible match";
  return "Review needed";
}

/**
 * Score-based matching (no exact-amount requirement):
 *  - Manual income transactions store GROSS in transactions.amount.
 *    The actual bank deposit lives on the linked income_entry as deposited_amount.
 *  - Plaid imported transactions reflect the bank deposit amount.
 *  - We weigh date proximity, amount plausibility (vs deposited / vs net of gross),
 *    vendor similarity, and company context. We never require exact equality.
 */
export function useSuggestedMatches(
  transactions: DbTransaction[],
  incomeEntries?: IncomeEntry[],
) {
  const { data: ignores = [] } = useMatchIgnores();

  return useMemo(() => {
    const manual = transactions.filter(
      (t) => t.source_type === "manual" && t.match_status !== "linked"
    );
    const plaid = transactions.filter(
      (t) => t.source_type === "plaid" && t.match_status !== "linked"
    );

    const incomeByTxId = new Map<string, IncomeEntry>();
    if (incomeEntries) {
      for (const ie of incomeEntries) {
        if (ie.linked_transaction_id) incomeByTxId.set(ie.linked_transaction_id, ie);
      }
    }

    const ignoredPairs = new Set(
      ignores.map((ig) => `${ig.manual_transaction_id}:${ig.plaid_transaction_record_id}`)
    );

    const suggestions: SuggestedMatch[] = [];

    for (const m of manual) {
      for (const p of plaid) {
        if (ignoredPairs.has(`${m.id}:${p.id}`)) continue;
        if ((m.transaction_type || "expense") !== (p.transaction_type || "expense")) continue;

        const reasons: string[] = [];
        let score = 0;

        const isIncome = (m.transaction_type || "expense") === "income";
        const pAmount = Math.abs(p.amount);
        const mAmount = Math.abs(m.amount); // for income this is GROSS

        // ── Date proximity (required signal) ──
        const mDate = new Date(m.transaction_date).getTime();
        const pDate = new Date(p.transaction_date).getTime();
        const daysDiff = Math.abs(mDate - pDate) / (1000 * 60 * 60 * 24);
        if (daysDiff > 7) continue;
        let dateScore = 0;
        if (daysDiff <= 1) { dateScore = 30; reasons.push(daysDiff === 0 ? "Same date" : "1 day apart"); }
        else if (daysDiff <= 3) { dateScore = 22; reasons.push(`${Math.round(daysDiff)}d apart`); }
        else if (daysDiff <= 5) { dateScore = 14; reasons.push(`${Math.round(daysDiff)}d apart`); }
        else { dateScore = 6; reasons.push(`${Math.round(daysDiff)}d apart`); }
        score += dateScore;

        // ── Amount plausibility (no exact match required) ──
        let amountScore = 0;
        if (isIncome) {
          const linkedIncome = incomeByTxId.get(m.id);
          const deposited = Number(linkedIncome?.deposited_amount || 0);
          const gross = Number(linkedIncome?.paycheck_amount || mAmount);
          // Canonical "Total Federal Payroll Taxes" via shared helper
          // (federal income tax + Social Security + Medicare). State is
          // intentionally separate.
          const totalFederalPayroll = getTotalFederalPaid(linkedIncome as any);
          const stateW = Number((linkedIncome as any)?.state_withholding || 0);
          const preTaxDed = Number(linkedIncome?.pre_tax_deductions || 0);
          const retirement = Number(linkedIncome?.retirement_401k || 0);
          const healthcare = Number((linkedIncome as any)?.healthcare_deduction || 0);
          const hsa = Number((linkedIncome as any)?.hsa_contribution || 0);
          const calcNet = Math.max(
            0,
            gross - totalFederalPayroll - stateW - preTaxDed - retirement - healthcare - hsa,
          );

          // Prefer deposited_amount when present
          if (deposited > 0) {
            const rel = Math.abs(pAmount - deposited) / Math.max(deposited, 1);
            if (rel <= 0.005) { amountScore = 50; reasons.push("Matches net deposit"); }
            else if (rel <= 0.02) { amountScore = 42; reasons.push("Within 2% of deposit"); }
            else if (rel <= 0.10) { amountScore = 28; reasons.push("Close to deposit"); }
            else if (rel <= 0.25) { amountScore = 14; reasons.push("Near deposit"); }
          } else if (calcNet > 0) {
            const rel = Math.abs(pAmount - calcNet) / Math.max(calcNet, 1);
            if (rel <= 0.02) { amountScore = 38; reasons.push("Matches calculated net"); }
            else if (rel <= 0.10) { amountScore = 26; reasons.push("Close to calculated net"); }
            else if (rel <= 0.25) { amountScore = 12; reasons.push("Plausible net of gross"); }
          } else {
            // No deposit info — judge plausibility against gross
            const rel = Math.abs(pAmount - gross) / Math.max(gross, 1);
            if (rel <= 0.02) { amountScore = 35; reasons.push("Matches gross"); }
            else if (pAmount <= gross && pAmount >= gross * 0.5) {
              amountScore = 18; reasons.push("Plausible deposit vs gross");
            } else if (pAmount <= gross && pAmount >= gross * 0.3) {
              amountScore = 8; reasons.push("Possible deposit vs gross");
            }
          }
        } else {
          const diff = Math.abs(mAmount - pAmount);
          const rel = diff / Math.max(mAmount, 1);
          if (rel <= 0.005) { amountScore = 45; reasons.push("Amount matches"); }
          else if (rel <= 0.02) { amountScore = 32; reasons.push("Within 2%"); }
          else if (rel <= 0.10) { amountScore = 16; reasons.push("Close amount"); }
        }
        score += amountScore;

        // ── Vendor similarity ──
        const mVendor = (m.vendor || "").toLowerCase().trim();
        const pVendor = (p.vendor || "").toLowerCase().trim();
        if (mVendor && pVendor && (mVendor.includes(pVendor) || pVendor.includes(mVendor))) {
          score += 18;
          reasons.push("Similar description");
        }

        // ── Company / entity context ──
        if (m.entity && p.entity && m.entity === p.entity && m.entity !== "Unassigned") {
          score += 10;
          reasons.push("Same company");
        }

        // ── Tiering thresholds (per spec) ──
        // Strong: ≤3d AND amount near deposit (amountScore high)
        // Likely: ≤5d AND amount plausibly < gross
        // Possible: ≤7d AND directionally plausible
        const minScore =
          daysDiff <= 3 && amountScore >= 28 ? 40 :
          daysDiff <= 5 && amountScore >= 12 ? 35 :
          daysDiff <= 7 && amountScore >= 8 ? 30 :
          999; // skip
        if (score < minScore) continue;

        const cappedScore = Math.min(score, 100);
        suggestions.push({
          kind: "single",
          manualTx: m,
          plaidTx: p,
          confidence: cappedScore,
          confidenceLabel: getConfidenceLabel(cappedScore),
          reasons,
        });
      }
    }

    // ── Split-deposit combos (one Plaid deposit ↔ multiple manual entries) ──
    // For each unmatched income Plaid deposit, look for subsets of size 2-3
    // manual income entries within ±7 days whose summed net (or gross fallback)
    // is within 5% of the deposit. Combos beat singles on the same Plaid tx
    // only when their score is higher.
    const splitSuggestions: SplitSuggestedMatch[] = [];
    const targetOf = (m: DbTransaction): number => {
      const ie = incomeByTxId.get(m.id);
      const dep = Number(ie?.deposited_amount || 0);
      if (dep > 0) return dep;
      const gross = Number(ie?.paycheck_amount || Math.abs(m.amount));
      const tFed = ie ? getTotalFederalPaid(ie as any) : 0;
      const stateW = Number((ie as any)?.state_withholding || 0);
      const preTax = Number(ie?.pre_tax_deductions || 0);
      const ret = Number(ie?.retirement_401k || 0);
      const hc = Number((ie as any)?.healthcare_deduction || 0);
      const hsa = Number((ie as any)?.hsa_contribution || 0);
      const calcNet = Math.max(0, gross - tFed - stateW - preTax - ret - hc - hsa);
      return calcNet > 0 ? calcNet : gross;
    };

    const incomePlaid = plaid.filter((p) => (p.transaction_type || "expense") === "income");
    const incomeManual = manual.filter((m) => (m.transaction_type || "expense") === "income");

    for (const p of incomePlaid) {
      const pAmt = Math.abs(p.amount);
      if (pAmt <= 0) continue;
      const pDate = new Date(p.transaction_date).getTime();
      // Candidates in ±7 day window, not ignored, not tied to a strong single.
      const candidates = incomeManual.filter((m) => {
        if (ignoredPairs.has(`${m.id}:${p.id}`)) return false;
        const d = Math.abs(new Date(m.transaction_date).getTime() - pDate) / 86400000;
        return d <= 7;
      });
      if (candidates.length < 2) continue;

      // Skip if there's already a Strong single suggestion for this Plaid tx.
      const strongSingle = suggestions.find(
        (s) => s.kind === "single" && s.plaidTx.id === p.id && s.confidence >= 75,
      );
      if (strongSingle) continue;

      const targets = candidates.map((m) => ({ tx: m, target: targetOf(m) }));

      const tryCombo = (combo: Array<{ tx: DbTransaction; target: number }>) => {
        const sum = combo.reduce((s, c) => s + c.target, 0);
        if (sum <= 0) return;
        const rel = Math.abs(pAmt - sum) / pAmt;
        if (rel > 0.05) return;

        // Score: base for split, adjusted by fit + shared entity + date spread.
        let score = rel <= 0.02 ? 78 : 60;
        const reasons: string[] = [
          `Sum of ${combo.length} entries ${rel <= 0.005 ? "matches" : rel <= 0.02 ? "within 2% of" : "close to"} deposit`,
        ];
        const entities = new Set(combo.map((c) => c.tx.entity).filter((e) => e && e !== "Unassigned"));
        if (entities.size === 1 && [...entities][0] === p.entity && p.entity !== "Unassigned") {
          score += 8;
          reasons.push("Same company");
        }
        const maxDayDiff = Math.max(
          ...combo.map((c) => Math.abs(new Date(c.tx.transaction_date).getTime() - pDate) / 86400000),
        );
        if (maxDayDiff <= 3) reasons.push("All within 3 days");
        else if (maxDayDiff <= 5) reasons.push("All within 5 days");
        else reasons.push("All within 7 days");

        const capped = Math.min(score, 100);
        splitSuggestions.push({
          kind: "split",
          plaidTx: p,
          manualTxs: combo.map((c) => c.tx),
          sumTarget: sum,
          confidence: capped,
          confidenceLabel: getConfidenceLabel(capped),
          reasons,
        });
      };

      // Enumerate size-2 and size-3 combos (cap candidates to 6 nearest by date).
      const nearest = targets
        .slice()
        .sort(
          (a, b) =>
            Math.abs(new Date(a.tx.transaction_date).getTime() - pDate) -
            Math.abs(new Date(b.tx.transaction_date).getTime() - pDate),
        )
        .slice(0, 6);
      for (let i = 0; i < nearest.length; i++) {
        for (let j = i + 1; j < nearest.length; j++) {
          tryCombo([nearest[i], nearest[j]]);
          for (let k = j + 1; k < nearest.length; k++) {
            tryCombo([nearest[i], nearest[j], nearest[k]]);
          }
        }
      }
    }

    // Combine and dedupe: highest confidence wins; a tx (manual or plaid)
    // may appear in at most one final suggestion.
    const all: SuggestedMatch[] = [...suggestions, ...splitSuggestions];
    all.sort((a, b) => b.confidence - a.confidence);

    const usedManual = new Set<string>();
    const usedPlaid = new Set<string>();
    return all.filter((s) => {
      if (s.kind === "single") {
        if (usedManual.has(s.manualTx.id) || usedPlaid.has(s.plaidTx.id)) return false;
        usedManual.add(s.manualTx.id);
        usedPlaid.add(s.plaidTx.id);
        return true;
      }
      if (usedPlaid.has(s.plaidTx.id)) return false;
      if (s.manualTxs.some((m) => usedManual.has(m.id))) return false;
      usedPlaid.add(s.plaidTx.id);
      for (const m of s.manualTxs) usedManual.add(m.id);
      return true;
    });
  }, [transactions, incomeEntries, ignores]);
}

// ---- Link two transactions ----
import type {
  ConflictResolution,
  FieldKey,
  MergeInput,
} from "@/lib/linkMergeEngine";
import {
  applyResolutions,
  computeFieldConflicts,
} from "@/lib/linkMergeEngine";

/**
 * Fetch the pair, compute the field-level diff, and return the conflicts
 * that need user review. Fields that match on both sides — or where only
 * one side has a value — are auto-merged and never surfaced. This is
 * invoked BEFORE linking so the UI can open the Resolve Differences modal.
 */
export async function computeLinkConflictsForPair(
  manualTxId: string,
  plaidTxId: string,
): Promise<{
  conflicts: ReturnType<typeof computeFieldConflicts>;
  currentAmount: number | null;
  importedAmount: number | null;
}> {
  const { data: manualTx } = await supabase
    .from("transactions")
    .select("id, amount, transaction_date, vendor, category, notes")
    .eq("id", manualTxId)
    .maybeSingle();
  const { data: plaidTx } = await supabase
    .from("transactions")
    .select("id, amount, transaction_date, vendor, category, notes")
    .eq("id", plaidTxId)
    .maybeSingle();
  if (!manualTx || !plaidTx) {
    return { conflicts: [], currentAmount: null, importedAmount: null };
  }
  const { data: linkedIE } = await supabase
    .from("income_entries")
    .select(
      "id, gross_amount, paycheck_amount, deposited_amount, federal_withholding, state_withholding, ss_withholding, medicare_withholding, retirement_401k, hsa_contribution, pre_tax_deductions",
    )
    .eq("linked_transaction_id", manualTxId)
    .maybeSingle();

  const current: MergeInput["current"] = {
    gross_amount: linkedIE
      ? Number((linkedIE as any).paycheck_amount ?? (linkedIE as any).gross_amount ?? 0) || null
      : Math.abs(Number((manualTx as any).amount) || 0) || null,
    deposited_amount: linkedIE ? Number((linkedIE as any).deposited_amount) || null : null,
    transaction_date: (manualTx as any).transaction_date ?? null,
    vendor: (manualTx as any).vendor ?? null,
    category: (manualTx as any).category ?? null,
    notes: (manualTx as any).notes ?? null,
    federal_withholding: linkedIE ? Number((linkedIE as any).federal_withholding) || null : null,
    state_withholding: linkedIE ? Number((linkedIE as any).state_withholding) || null : null,
    ss_withholding: linkedIE ? Number((linkedIE as any).ss_withholding) || null : null,
    medicare_withholding: linkedIE ? Number((linkedIE as any).medicare_withholding) || null : null,
    retirement_401k: linkedIE ? Number((linkedIE as any).retirement_401k) || null : null,
    hsa_contribution: linkedIE ? Number((linkedIE as any).hsa_contribution) || null : null,
    pre_tax_deductions: linkedIE ? Number((linkedIE as any).pre_tax_deductions) || null : null,
  };
  const imported: MergeInput["imported"] = {
    deposited_amount: Math.abs(Number((plaidTx as any).amount) || 0) || null,
    transaction_date: (plaidTx as any).transaction_date ?? null,
    vendor: (plaidTx as any).vendor ?? null,
    category: (plaidTx as any).category ?? null,
    notes: (plaidTx as any).notes ?? null,
  };
  const conflicts = computeFieldConflicts({ current, imported });
  return {
    conflicts,
    currentAmount: current.deposited_amount ?? current.gross_amount ?? null,
    importedAmount: imported.deposited_amount ?? null,
  };
}

/**
 * Columns that live directly on `transactions` (as opposed to `income_entries`).
 * Everything else routes to the linked income_entry, when present.
 */
const TRANSACTION_LEVEL_KEYS: FieldKey[] = [
  "transaction_date",
  "vendor",
  "category",
  "notes",
];

export interface LinkTransactionPairArgs {
  manualTxId: string;
  plaidTxId: string;
  confidence?: number;
  /**
   * Per-field decisions from ResolveDifferencesModal. When omitted, we
   * link with today's default behavior (no field overrides written).
   */
  resolutions?: ConflictResolution[];
}

/** Same definition the database uses: at least two live transactions still linked. */
async function isActiveLinkGroup(groupId: string): Promise<boolean> {
  const { data: links } = await supabase
    .from("transaction_links")
    .select("manual_transaction_id, plaid_transaction_record_id")
    .eq("linked_group_id", groupId)
    .eq("status", "linked");
  const ids = Array.from(
    new Set(((links || []) as any[]).flatMap((l) => [l.manual_transaction_id, l.plaid_transaction_record_id]).filter(Boolean)),
  ) as string[];
  if (ids.length < 2) return false;
  const { data: live } = await supabase.from("transactions").select("id").in("id", ids);
  return (live || []).length >= 2;
}

const DEPOSIT_CLAIMED_MESSAGE =
  "That deposit is already linked to another paycheck or payment. Unlink it there first.";

/** Database guard (one active claim per deposit) → a plain explanation. */
function friendlyLinkError(err: any): Error {
  const msg = String(err?.message || "");
  // The same bank deposit cannot be matched on both income pages: it would be counted twice.
  if (/claimed by a (Personal Income paycheck|Business Activity payment)/i.test(msg)) {
    return new Error("That deposit is already linked to a Personal Income paycheck. A deposit can be matched on one income page only — unlink it there first.");
  }
  if (err?.code === "23505" || /already (belongs|claimed|linked)/i.test(msg)) return new Error(DEPOSIT_CLAIMED_MESSAGE);
  return err instanceof Error ? err : new Error(msg || "Could not link transactions");
}

/**
 * Recalculate the canonical payment's stored bank-deposit summary
 * (`linked_plaid_*`) from EVERY active deposit linked to it: the sum in
 * integer cents, each deposit once. Called after linking and unlinking so the
 * stored amount never reflects a single deposit or a removed one.
 * Touches no other field of any record.
 */
export async function refreshLinkedDepositSummary(groupId: string): Promise<void> {
  const { data: links } = await supabase
    .from("transaction_links")
    .select("manual_transaction_id, plaid_transaction_record_id")
    .eq("linked_group_id", groupId)
    .eq("status", "linked");
  const linkRows = (links || []) as any[];
  const canonicalId = linkRows[0]?.manual_transaction_id as string | undefined;
  if (!canonicalId) return;
  const memberIds = Array.from(
    new Set(linkRows.map((l) => l.plaid_transaction_record_id).filter((id) => id && id !== canonicalId)),
  ) as string[];
  const { data: members } = memberIds.length
    ? await supabase
        .from("transactions")
        .select("id, amount, transaction_date, account_source, source_type, status, transaction_type")
        .in("id", memberIds)
    : { data: [] as any[] };
  const deposits = ((members || []) as any[]).filter((m) => m.source_type === "plaid" && m.status === "merged");
  await applyLinkedDepositSummary(canonicalId, deposits);
}

export async function applyLinkedDepositSummary(canonicalId: string, deposits: any[]): Promise<void> {
  if (deposits.length === 0) {
    await supabase
      .from("transactions")
      .update({
        linked_plaid_transaction_id: null,
        linked_plaid_amount: null,
        linked_plaid_posted_date: null,
        linked_plaid_account: null,
      } as any)
      .eq("id", canonicalId);
    return;
  }
  const cents = deposits.reduce((sum, d) => sum + Math.round(Math.abs(Number(d.amount) || 0) * 100), 0);
  const sorted = [...deposits].sort((a, b) => String(a.transaction_date).localeCompare(String(b.transaction_date)));
  const accounts = Array.from(new Set(deposits.map((d) => d.account_source).filter(Boolean)));
  await supabase
    .from("transactions")
    .update({
      linked_plaid_transaction_id: sorted[0].id,
      linked_plaid_amount: cents / 100,
      linked_plaid_posted_date: sorted[sorted.length - 1].transaction_date ?? null,
      linked_plaid_account: accounts.length > 1 ? "Multiple accounts" : accounts[0] ?? null,
    } as any)
    .eq("id", canonicalId);
}

/** The one income record in a link that is not a bare bank import, or null when there is none or more than one. */
export function soleOwnPaymentRecord(members: ReadonlyArray<{ id: string; source_type?: string | null; origin_type?: string | null; transaction_type?: string | null }>): string | null {
  const own = members.filter((m) => m.transaction_type === "income" && !isBankImportTransaction(m));
  return own.length === 1 ? own[0].id : null;
}

/**
 * Detach transactions from a link group.
 *
 * An imported bank deposit released from a payment that keeps its own
 * accounting record is NOT returned to income: the payment already represents
 * that money. It stays an active, visible bank transaction waiting for review
 * (`excluded_from_reports`, `needs_review`) until the user counts it as
 * separate income or links it elsewhere. Everything else is restored as before.
 */
export async function detachFromGroup(transactionIds: string[], canonicalId: string | null): Promise<void> {
  if (transactionIds.length === 0) return;
  const { data: rows } = await supabase
    .from("transactions")
    .select("id, source_type, transaction_type")
    .in("id", transactionIds);
  const all = (rows || []) as any[];
  const canonicalRow = canonicalId
    ? ((await supabase.from("transactions").select("id, source_type, linked_group_id").eq("id", canonicalId).maybeSingle()).data as any)
    : null;
  // The canonical record of a confirmed pair is stored as "merged"; a bank
  // import is "plaid". Anything else is a manual / Planner accounting record.
  let paymentId: string | null = canonicalRow && canonicalRow.source_type !== "plaid" ? (canonicalRow.id as string) : null;
  // Older links kept a bank deposit as their primary row while the payment
  // record sits merged behind it. That payment is still the payment: its
  // deposits are released as cash, never restored as income beside it.
  if (!paymentId && canonicalRow?.linked_group_id) {
    const { data: members } = await supabase
      .from("transactions")
      .select("id, source_type, origin_type, transaction_type")
      .eq("linked_group_id", canonicalRow.linked_group_id);
    paymentId = soleOwnPaymentRecord((members || []) as any[]);
  }
  const released = all
    .filter((r) => !!paymentId && r.id !== paymentId && r.source_type === "plaid" && r.transaction_type === "income")
    .map((r) => r.id);
  const restored = transactionIds.filter((id) => !released.includes(id));
  if (released.length > 0) {
    const { error } = await supabase
      .from("transactions")
      .update({
        match_status: "unmatched",
        linked_group_id: null,
        status: "active",
        excluded_from_reports: true,
        needs_review: true,
      } as any)
      .in("id", released);
    if (error) throw error;
  }
  await restoreTransactions(restored);
}

/** A bank deposit released from a linked payment and not yet classified. */
export function isReleasedBusinessDeposit(t: {
  source_type?: string | null; transaction_type?: string | null; status?: string | null;
  excluded_from_reports?: boolean | null; needs_review?: boolean | null; linked_group_id?: string | null;
  category?: string | null;
}): boolean {
  return (
    t.source_type === "plaid" && t.transaction_type === "income" && t.status === "active" &&
    t.excluded_from_reports === true && !!t.needs_review && !t.linked_group_id &&
    (t.category || "") !== "Interest Income"
  );
}

/** Explicitly count a released bank deposit as its own business income. */
export function useClassifyReleasedDeposit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (transactionId: string) => {
      const { error } = await supabase
        .from("transactions")
        .update({ excluded_from_reports: false, needs_review: false } as any)
        .eq("id", transactionId)
        .eq("status", "active");
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transactions"] });
      toast.success("Counted as separate income.");
    },
    onError: (e: any) => toast.error(e.message || "Could not update this deposit"),
  });
}

/**
 * Shared link implementation. The manual row stays canonical/active; the Plaid
 * row is soft-marked `merged`. Used by the manual "Confirm match" flow and by
 * the expense auto-link pass so both share identical backend behavior.
 */
export async function linkTransactionPair({
  manualTxId,
  plaidTxId,
  confidence,
  resolutions,
}: LinkTransactionPairArgs): Promise<void> {
  {
    {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const orgId = await getUserOrgId();

      // Validate both records exist before linking and pull the Plaid net
      // deposit metadata so we can denormalize it onto the manual row. The
      // manual row remains the source of truth — we never copy planned fields
      // (amount/vendor/entity/category/etc.) from the Plaid row EXCEPT where
      // the user explicitly picked the imported (or a custom) value via the
      // Resolve Differences modal.
      // Read before any write. A failed or partial read is never taken as
      // "no saved detail": the link stops with a retryable error.
      const pairRes = await supabase
        .from("transactions")
        .select("id, amount, transaction_date, vendor, account_source, source_type, origin_type, transaction_type")
        .in("id", [manualTxId, plaidTxId]);
      const pairRows = requireValidationRows(pairRes, REQUIRED_TRANSACTION_COLUMNS);
      const manualRow = pairRows.find((r) => r.id === manualTxId);
      const plaidRow = pairRows.find((r) => r.id === plaidTxId);

      console.log("[LinkTx] manual:", manualTxId, "exists:", !!manualRow, "| plaid:", plaidTxId, "exists:", !!plaidRow);

      if (!manualRow || !plaidRow) {
        throw new Error(
          !manualRow && !plaidRow
            ? "Both transactions no longer exist. Please refresh."
            : !manualRow
              ? "Manual transaction no longer exists. Please refresh."
              : "Imported transaction no longer exists. Please refresh."
        );
      }

      // The deposit side stops counting once linked, so the record that carries
      // saved amounts must be the one kept. Same rule as group linking.
      if ((plaidRow as any).transaction_type === "income" || (manualRow as any).transaction_type === "income") {
        const entriesRes = await supabase
          .from("income_entries")
          .select(ACCOUNTING_ENTRY_COLUMNS)
          .in("linked_transaction_id", [manualTxId, plaidTxId]);
        const entriesByTx = groupEntriesByTransaction(requireValidationRows(entriesRes, REQUIRED_ENTRY_COLUMNS));
        const decision = resolveLinkPrimary([manualRow, plaidRow] as any[], entriesByTx);
        if (decision.kind === "competing") throw competingRecordsError(decision.records);
        if (decision.kind === "primary" && decision.record.id === plaidTxId) {
          // Only the "deposit" side is an accounting record: it is kept as it
          // is saved, and no imported values are applied over it.
          return linkTransactionPair({ manualTxId: plaidTxId, plaidTxId: manualTxId, confidence });
        }
      }

      // Compute merge results from user resolutions (if any). We build BOTH:
      //  - `fieldLocks` to persist on transaction_links, so future syncs
      //    respect the user's choice per field.
      //  - `appliedValues` split into transactions-level vs income-entry-level
      //    updates, so we only touch each row's own columns.
      let fieldLocks: Record<string, string> = {};
      let appliedTxUpdate: Record<string, any> = {};
      let appliedIEUpdate: Record<string, any> = {};
      let userChoseDepositedAmount = false;
      if (resolutions && resolutions.length > 0) {
        // Rebuild the same MergeInput used to derive the conflicts. This
        // keeps applyResolutions self-contained and doesn't require the
        // caller to shuttle raw values back to the mutation.
        const pair = await computeLinkConflictsForPair(manualTxId, plaidTxId);
        // Note: `pair.conflicts` may be empty if data has drifted since the
        // modal opened — applyResolutions only writes what's in `resolutions`,
        // so that's fine.
        const currentSide: MergeInput["current"] = {};
        const importedSide: MergeInput["imported"] = {};
        for (const c of pair.conflicts) {
          (currentSide as any)[c.key] = c.currentValue;
          (importedSide as any)[c.key] = c.importedValue;
        }
        const { appliedValues, fieldLocks: locks } = applyResolutions(
          { current: currentSide, imported: importedSide },
          resolutions,
        );
        for (const [k, v] of Object.entries(locks)) fieldLocks[k] = v as string;
        for (const [k, v] of Object.entries(appliedValues)) {
          if (v === undefined) continue;
          if (k === "deposited_amount") {
            userChoseDepositedAmount = true;
            appliedIEUpdate.deposited_amount = v;
            continue;
          }
          if (TRANSACTION_LEVEL_KEYS.includes(k as FieldKey)) {
            appliedTxUpdate[k] = v;
          } else {
            appliedIEUpdate[k] = v;
          }
        }
      }

      // A payment that is already linked keeps its group: this deposit is
      // ADDED to it (a second or third deposit) instead of opening a new one.
      const { data: existingGroupLink } = await supabase
        .from("transaction_links")
        .select("linked_group_id")
        .eq("manual_transaction_id", manualTxId)
        .eq("status", "linked")
        .limit(1)
        .maybeSingle();
      const existingGroupId = (existingGroupLink as any)?.linked_group_id as string | undefined;
      const groupId = existingGroupId && (await isActiveLinkGroup(existingGroupId)) ? existingGroupId : crypto.randomUUID();

      // Create link record — includes field_locks so future Plaid resyncs
      // (or any code path that reads locks) will not silently overwrite the
      // user's chosen values.
      const { error: linkErr } = await supabase.from("transaction_links").insert({
        user_id: user.id,
        organization_id: orgId,
        linked_group_id: groupId,
        manual_transaction_id: manualTxId,
        plaid_transaction_record_id: plaidTxId,
        status: "linked",
        confidence_score: confidence || null,
        created_by_user: true,
        field_locks: fieldLocks,
      } as any);
      if (linkErr) throw friendlyLinkError(linkErr);

      // Update manual tx — it stays the canonical (active) row. We mutate
      // ONLY link bookkeeping fields, denormalized Plaid net deposit
      // metadata, and any field the user explicitly resolved via the modal.
      const canonicalUpdate: Record<string, any> = {
        match_status: "linked",
        linked_group_id: groupId,
        source_type: "merged",
        status: "active",
        ...appliedTxUpdate,
      };
      const { error: e1 } = await supabase
        .from("transactions")
        .update(canonicalUpdate as any)
        .eq("id", manualTxId);
      if (e1) throw e1;

      // SOFT-MARK the Plaid duplicate as 'merged'. The row is preserved for
      // audit / unlink, but business-ledger and global queries filter
      // status='active', so it disappears from the UI and totals.
      const { error: e2 } = await supabase
        .from("transactions")
        .update({
          status: "merged",
          match_status: "linked",
          linked_group_id: groupId,
        })
        .eq("id", plaidTxId);
      if (e2) throw e2;

      // Stored bank-deposit summary = every active deposit in the group.
      await refreshLinkedDepositSummary(groupId);

      // Deposited-amount handling on the linked income_entry:
      //   1) If the user explicitly resolved deposited_amount in the modal,
      //      write exactly the chosen value and skip the legacy overwrite.
      //   2) Otherwise fall back to the existing canPlaidOverwriteDeposited
      //      backfill (preserves prior behavior when the modal wasn't used).
      // We also flush any other income-entry-level resolved fields here.
      try {
        const { data: linkedIE } = await supabase
          .from("income_entries")
          .select(
            "id, deposited_amount, paycheck_amount, gross_amount, federal_withholding, state_withholding, ss_withholding, medicare_withholding, pre_tax_deductions, retirement_401k, hsa_contribution, healthcare_deduction, origin_type, entry_kind, origin_planner_conversion_id, notes",
          )
          .eq("linked_transaction_id", manualTxId)
          .maybeSingle();
        if (linkedIE) {
          // Only values the user explicitly chose are written. A linked
          // deposit never replaces the saved Net Received by itself: the
          // expected net and the cash actually received stay separate.
          void userChoseDepositedAmount;
          const ieUpdate: Record<string, any> = { ...appliedIEUpdate };
          if (Object.keys(ieUpdate).length > 0) {
            await supabase
              .from("income_entries")
              .update(ieUpdate as any)
              .eq("id", (linkedIE as any).id);
          }
        }
      } catch (err) {
        console.warn("[LinkTx] income_entry backfill skipped:", err);
      }

    }
  }
}


export function useLinkTransactions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: LinkTransactionPairArgs) => linkTransactionPair(args),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transactions"] });
      qc.invalidateQueries({ queryKey: ["transaction-links"] });
      qc.invalidateQueries({ queryKey: ["income_entries"] });
      qc.invalidateQueries({ queryKey: ["match-groups"] });
      toast.success("Transactions linked");
    },
    onError: (e) => toast.error(e.message),
  });
}

/**
 * Auto-link pass for EXPENSE transactions only. Runs after a Plaid sync:
 * finds unambiguous manual↔imported expense pairs (same type, ≤2 calendar
 * days, ≤1% amount drift, exactly one qualifying manual row, neither side
 * already actively linked) and links them with the shared
 * `linkTransactionPair` logic. Everything else is left for Suggested Matches.
 *
 * Returns the number of pairs linked. Never throws — auto-link is best-effort.
 */
export async function runExpenseAutoLink(): Promise<number> {
  try {
    // Single implementation of the criteria + atomic linking lives in the
    // database (auto_link_expenses_for_user → auto_link_expense_pair), shared
    // with the server-side Plaid import path.
    const { data, error } = await supabase.rpc("auto_link_expenses_for_user", {});
    if (error) throw error;
    return Number((data as any)?.linked || 0);
  } catch (err) {
    console.warn("[AutoLink] pass skipped:", err);
    return 0;
  }
}


// ---- Unlink transactions ----
export function useUnlinkTransactions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (groupId: string) => {
      // Restore the manual side back to "unmatched / manual" and re-activate
      // the Plaid side that was soft-marked as 'merged' at link time.
      const { error: e1 } = await supabase
        .from("transactions")
        .update({
          match_status: "unmatched",
          linked_group_id: null,
          source_type: "manual",
          linked_plaid_transaction_id: null,
          linked_plaid_amount: null,
          linked_plaid_posted_date: null,
          linked_plaid_account: null,
        } as any)
        .eq("linked_group_id", groupId)
        .eq("source_type", "merged")
        .eq("status", "active");

      // Released bank deposits stay out of income until the user classifies
      // them: the manual payment already represents that money.
      const { data: mergedRows } = await supabase
        .from("transactions")
        .select("id, source_type, transaction_type")
        .eq("linked_group_id", groupId)
        .eq("status", "merged");
      const mergedAll = (mergedRows || []) as any[];
      const releasedIds = mergedAll.filter((r) => r.source_type === "plaid" && r.transaction_type === "income").map((r) => r.id);
      const otherIds = mergedAll.filter((r) => !releasedIds.includes(r.id)).map((r) => r.id);
      let e2: any = null;
      if (releasedIds.length > 0) {
        const r = await supabase
          .from("transactions")
          .update({ match_status: "unmatched", linked_group_id: null, status: "active", excluded_from_reports: true, needs_review: true } as any)
          .in("id", releasedIds);
        e2 = r.error;
      }
      if (!e2 && otherIds.length > 0) {
        const r = await supabase
          .from("transactions")
          .update({ match_status: "unmatched", linked_group_id: null, status: "active" })
          .in("id", otherIds);
        e2 = r.error;
      }

      const { error: e3 } = await supabase
        .from("transaction_links")
        .update({ status: "unlinked" })
        .eq("linked_group_id", groupId);

      if (e1 || e2 || e3) throw new Error("Failed to unlink");
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transactions"] });
      qc.invalidateQueries({ queryKey: ["transaction-links"] });
      toast.success("Transactions unlinked");
    },
    onError: (e) => toast.error(e.message),
  });
}

// ============================================================
// New many-to-many match groups (long-press multi-select model)
// ============================================================

export interface MatchGroupItem {
  itemId: string;
  transaction: DbTransaction;
  source: "manual" | "imported";
  /** True for the one accounting record the group keeps for this payment. */
  isCanonical?: boolean;
}

/**
 * Returns a Map keyed by linked_group_id with only real user-created links.
 * Suggested/import/planner match groups are intentionally ignored here so they
 * never show as linked transactions in the ledger or detail sheet.
 */
export function useMatchGroups() {
  return useQuery({
    queryKey: ["match-groups"],
    queryFn: async () => {
      const { data: links, error: lErr } = await supabase
        .from("transaction_links")
        .select("id, linked_group_id, manual_transaction_id, plaid_transaction_record_id")
        .eq("status", "linked")
        .eq("created_by_user", true);
      if (lErr) throw lErr;

      const groupIds = Array.from(new Set((links || []).map((l: any) => l.linked_group_id as string)));
      const txIds = Array.from(new Set((links || []).flatMap((l: any) => [l.manual_transaction_id, l.plaid_transaction_record_id]).filter(Boolean)));
      if (groupIds.length === 0 || txIds.length === 0) return new Map<string, MatchGroupItem[]>();

      let txById = new Map<string, DbTransaction>();
      if (txIds.length > 0) {
        // Need merged rows too — bypass the status='active' filter used by useTransactions().
        const { data: txs, error: tErr } = await supabase
          .from("transactions")
          .select("*")
          .in("id", txIds);
        if (tErr) throw tErr;
        txById = new Map((txs || []).map((t: any) => [t.id as string, t as DbTransaction]));
      }

      const map = new Map<string, MatchGroupItem[]>();
      for (const link of links || []) {
        const groupId = (link as any).linked_group_id as string;
        const arr = map.get(groupId) || [];
        const seen = new Set(arr.map((it) => it.transaction.id));
        for (const txId of [(link as any).manual_transaction_id, (link as any).plaid_transaction_record_id].filter(Boolean)) {
          if (seen.has(txId)) continue;
          const tx = txById.get(txId);
          if (!tx) continue;
          arr.push({
            itemId: tx.id,
            transaction: tx,
            source: isImportedSource(tx.source_type) ? "imported" : "manual",
            isCanonical: txId === (link as any).manual_transaction_id,
          });
          seen.add(tx.id);
        }
        map.set(groupId, arr);
      }
      return map;
    },
  });
}

const isImportedSource = (s: string | null | undefined) =>
  s === "plaid" || s === "merged";

const isManualLikeSource = (s: string | null | undefined) =>
  !s || s === "manual" || s === "planner";

/**
 * Returns true when the income_entry's current `deposited_amount` is safe to
 * overwrite with the newly linked Plaid deposit. Gross income / withholding /
 * 401(k) / deductions / company / notes are NEVER touched here.
 *
 * Safe-to-overwrite cases:
 *   a) deposited_amount is missing/zero
 *   b) deposited_amount equals gross (placeholder)
 *   c) entry came from planner conversion (origin_type/entry_kind/origin_planner_conversion_id)
 *   d) notes mention "From planner"
 *   e) deposited_amount equals the calculated take-home from saved planner fields
 *
 * Only a clear user-edited net (none of the above) blocks overwrite.
 */
export function canPlaidOverwriteDeposited(ie: any): boolean {
  const dep = Number(ie?.deposited_amount) || 0;
  if (dep <= 0) return true;
  const gross =
    Number(ie?.paycheck_amount) || Number(ie?.gross_amount) || 0;
  if (gross > 0 && Math.abs(dep - gross) < 0.01) return true;
  const origin = String(ie?.origin_type || "").toLowerCase();
  const kind = String(ie?.entry_kind || "").toLowerCase();
  if (
    origin === "planner_converted" ||
    kind === "planner_conversion" ||
    ie?.origin_planner_conversion_id
  ) {
    return true;
  }
  const notes = String(ie?.notes || "").toLowerCase();
  if (notes.includes("from planner")) return true;
  // Compare to calculated take-home from saved planner fields.
  const fed = Number(ie?.federal_withholding) || 0;
  const ss = Number(ie?.ss_withholding) || 0;
  const med = Number(ie?.medicare_withholding) || 0;
  const state = Number(ie?.state_withholding) || 0;
  const preTax = Number(ie?.pre_tax_deductions) || 0;
  const ret = Number(ie?.retirement_401k) || 0;
  const hsa = Number(ie?.hsa_contribution) || 0;
  const health = Number(ie?.healthcare_deduction) || 0;
  const calcNet = Math.max(0, gross - fed - ss - med - state - preTax - ret - hsa - health);

  if (calcNet > 0 && Math.abs(dep - calcNet) < 0.5) return true;
  return false;
}

/**
 * Canonical row selector for a linked group.
 *
 * Global hierarchy (highest wins):
 *  1) Origin tier: manual / planner / app-created rows ALWAYS beat
 *     imported (plaid/merged) rows. An imported row can only be canonical
 *     when every candidate in the group is imported.
 *  2) Within the same origin tier: most-complete tax/accounting data.
 *     Counts non-empty enrichment fields on the transaction row itself
 *     AND on its linked income_entry (if any).
 *  3) Earliest created_at.
 *
 * This guarantees a Plaid/imported row can never overwrite or hide a
 * richer manual/planner accounting row during linking, even when the
 * Plaid row carries vendor / account / posted-date metadata that would
 * otherwise boost its completeness score.
 *
 * Exported for unit testing.
 */
export interface CanonicalCandidate {
  id: string;
  source_type: string | null;
  created_at: string;
  category?: string | null;
  source_id?: string | null;
  vendor?: string | null;
  notes?: string | null;
  recommended_withholding?: number | null;
  actual_withholding?: number | null;
  receipt_url?: string | null;
  origin_type?: string | null;
  plaid_transaction_ref?: string | null;
  /** Optional enrichment from a linked income_entry (gross/withholding/etc). */
  incomeEnrichmentScore?: number;
}

export function pickCanonicalLinkedRow<T extends CanonicalCandidate>(rows: T[]): T {
  if (rows.length === 0) throw new Error("pickCanonicalLinkedRow: empty rows");
  const scored = rows.map((r) => {
    let completeness = 0;
    if (r.category && r.category !== "Uncategorized") completeness++;
    if (r.source_id) completeness++;
    if (r.vendor && r.vendor.trim()) completeness++;
    if (r.notes && r.notes.trim()) completeness++;
    if (Number(r.recommended_withholding || 0) > 0) completeness++;
    if (Number(r.actual_withholding || 0) > 0) completeness++;
    if (r.receipt_url) completeness++;
    completeness += Math.max(0, Number(r.incomeEnrichmentScore || 0));
    // Origin is the PRIMARY sort key. Manual/planner = 1, imported
    // (plaid/merged) = 0. Completeness only breaks ties within the same
    // tier, so Plaid metadata can never outrank a manual/planner row.
    // A payment that was linked before is stored as "merged" and keeps that
    // label after unlinking: it is still the accounting record, not a bank
    // import, unless it was itself created from a bank row.
    const linkedAccountingRecord =
      r.origin_type === "planner_converted" || (r.source_type === "merged" && !r.plaid_transaction_ref);
    const originRank = isManualLikeSource(r.source_type) || linkedAccountingRecord ? 1 : 0;
    return { row: r, completeness, originRank, createdAt: r.created_at };
  });
  scored.sort((a, b) => {
    if (b.originRank !== a.originRank) return b.originRank - a.originRank;
    if (b.completeness !== a.completeness) return b.completeness - a.completeness;
    return a.createdAt.localeCompare(b.createdAt);
  });
  return scored[0].row;
}

/**
 * Create a many-to-many match group from a free-form selection of
 * transactions. Rules:
 *  - Requires ≥2 transactions
 *  - Refuses if any selected tx is already in another active group
 *  - If the group contains ≥1 manual AND ≥1 imported, the imported rows
 *    are flipped to status='merged' so they no longer contribute to
 *    dashboard/tax/ledger totals (manual is the source of truth).
 *  - Otherwise (manual-only or imported-only) all rows stay active.
 */
/** A link that failed part-way and was undone: nothing stays half-linked. */
function linkNotCompletedError(cause: any): Error {
  console.error("[LinkTx] link not completed, undone", cause);
  return new Error("The link could not be completed, so nothing was changed. Please try again.");
}

/**
 * Link transactions into one group (the one accounting record stays primary,
 * bank deposits are merged behind it). Validation comes first and writes
 * nothing; if a write fails part-way the link is undone, so a deposit is never
 * left counted as income beside the payment it was being linked to.
 */
export async function createMatchGroupForTransactions({ transactionIds }: { transactionIds: string[] }): Promise<string> {
  if (transactionIds.length < 2) {
    throw new Error("Select at least 2 transactions to link");
  }
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const orgId = await getUserOrgId();

  // Everything down to the first write is validation. A failed or partial
  // read is never taken as "no saved detail" or "not linked yet": the link
  // stops with a retryable error and nothing is changed.
  const rowsRes = await supabase
    .from("transactions")
    .select(
      "id, amount, source_type, origin_type, plaid_transaction_ref, transaction_type, transaction_date, account_source, linked_group_id, match_status, created_at, category, source_id, vendor, notes, recommended_withholding, actual_withholding, receipt_url"
    )
    .in("id", transactionIds);
  const rows = requireValidationRows(rowsRes, REQUIRED_TRANSACTION_COLUMNS);
  if (rows.length !== transactionIds.length) {
    throw new Error("Some transactions no longer exist. Please refresh.");
  }

  console.log("[LinkTx] selected ids:", transactionIds);

  // Saved detail of every selected record: it decides which record is
  // kept and whether two records compete to be that one.
  const hasIncome = (rows as any[]).some((r) => r.transaction_type === "income");
  const incomeRes = await supabase
    .from("income_entries")
    .select(ACCOUNTING_ENTRY_COLUMNS)
    .in("linked_transaction_id", transactionIds);
  // Expense-only selections have no accounting detail to protect.
  const incomeRows = hasIncome
    ? requireValidationRows(incomeRes, REQUIRED_ENTRY_COLUMNS)
    : ((Array.isArray(incomeRes?.data) ? incomeRes.data : []) as any[]);
  const entryByTx = groupEntriesByTransaction(incomeRows as any[]);

  // Two records with their own amounts cannot share one link: the one not
  // kept would stop counting. Refused before any record is changed.
  const primary = resolveLinkPrimary(rows as any[], entryByTx);
  if (primary.kind === "competing") throw competingRecordsError(primary.records);

  // Verify "already linked" against real user-created transaction_links
  // only. A transaction is "truly linked" ONLY if it belongs to an
  // active linked_group_id that still references ≥2 live partner
  // transactions. Single-sided / orphan link rows (where the other
  // side was deleted) are stale and must NOT block re-linking.
  const { data: directLinks, error: directLinksErr } = await supabase
    .from("transaction_links")
    .select("id, manual_transaction_id, plaid_transaction_record_id, linked_group_id, status, created_by_user")
    .or(
      `manual_transaction_id.in.(${transactionIds.join(",")}),plaid_transaction_record_id.in.(${transactionIds.join(",")})`
    )
    .eq("status", "linked")
    .eq("created_by_user", true);
  if (directLinksErr || !Array.isArray(directLinks)) throw new LinkValidationUnavailableError();

  const touchedGroupIds = Array.from(
    new Set(((directLinks || []) as any[]).map((l) => l.linked_group_id).filter(Boolean))
  );

  let groupRows: any[] = [];
  if (touchedGroupIds.length > 0) {
    const { data: allGroupLinks, error: groupErr } = await supabase
      .from("transaction_links")
      .select("id, manual_transaction_id, plaid_transaction_record_id, linked_group_id")
      .in("linked_group_id", touchedGroupIds)
      .eq("status", "linked")
      .eq("created_by_user", true);
    if (groupErr || !Array.isArray(allGroupLinks)) throw new LinkValidationUnavailableError();
    groupRows = allGroupLinks as any[];
  }

  const allPartnerIds = Array.from(
    new Set(groupRows.flatMap((l) => [l.manual_transaction_id, l.plaid_transaction_record_id]).filter(Boolean) as string[])
  );
  let livePartnerIds = new Set<string>();
  if (allPartnerIds.length > 0) {
    const { data: liveTxs, error: liveErr } = await supabase
      .from("transactions")
      .select("id")
      .in("id", allPartnerIds);
    if (liveErr || !Array.isArray(liveTxs)) throw new LinkValidationUnavailableError();
    livePartnerIds = new Set(((liveTxs || []) as any[]).map((r) => r.id));
  }

  const { trulyLinked, staleLinkIds } = computeLinkEligibility({
    selectedTxIds: transactionIds,
    directLinks: (directLinks || []) as any[],
    groupRows,
    liveTxIds: livePartnerIds,
  });

  const staleTxIds: string[] = [];
  for (const r of rows as any[]) {
    const isActive = trulyLinked.some((t) => t.txId === r.id);
    if (!isActive && (r.linked_group_id || r.match_status === "linked")) {
      staleTxIds.push(r.id);
    }
  }

  // Incremental linking: when the selection touches exactly ONE active
  // group, the not-yet-linked transactions are added to it. Selections
  // spanning two groups are still refused.
  const touchedActiveGroups = Array.from(new Set(trulyLinked.map((t) => t.groupId)));
  if (touchedActiveGroups.length > 1) {
    console.warn("[LinkTx] BLOCKED — spans groups:", trulyLinked);
    throw new Error("These transactions belong to different linked groups. Unlink one of them first.");
  }
  if (touchedActiveGroups.length === 1) {
    const existingGroupId = touchedActiveGroups[0];
    const existingRows = groupRows.filter((l) => l.linked_group_id === existingGroupId);
    const existingCanonicalId = existingRows[0]?.manual_transaction_id as string | undefined;
    const inGroup = new Set<string>(
      existingRows.flatMap((l) => [l.manual_transaction_id, l.plaid_transaction_record_id]).filter(Boolean) as string[],
    );
    const newIds = transactionIds.filter((id) => !inGroup.has(id));
    if (!existingCanonicalId || newIds.length === 0) {
      throw new Error("These transactions are already linked together.");
    }
    // Everything added to a linked payment stops counting, so it must be cash only.
    const addedAccounting = (rows as any[]).filter((r) => newIds.includes(r.id) && isAccountingRecord(r, entryByTx.get(r.id)));
    if (addedAccounting.length > 0) {
      // The kept record of the existing link is classified by the same rule.
      let keptRow = (rows as any[]).find((r) => r.id === existingCanonicalId);
      let keptEntries = entryByTx.get(existingCanonicalId);
      if (!keptRow) {
        const keptRes = await supabase.from("transactions").select("id, amount, transaction_date, vendor, source_type, origin_type, transaction_type").eq("id", existingCanonicalId);
        keptRow = requireValidationRows(keptRes, REQUIRED_TRANSACTION_COLUMNS)[0];
        const keptEntryRes = await supabase.from("income_entries").select(ACCOUNTING_ENTRY_COLUMNS).eq("linked_transaction_id", existingCanonicalId);
        keptEntries = requireValidationRows(keptEntryRes, REQUIRED_ENTRY_COLUMNS).filter((e) => e.status !== "deleted");
        if (!keptRow) throw new LinkValidationUnavailableError();
      }
      if (addedAccounting.length === 1 && !isAccountingRecord(keptRow, keptEntries)) throw primaryMismatchError(addedAccounting[0]);
      throw competingRecordsError([keptRow, ...addedAccounting]);
    }
    const { error: addErr } = await supabase.from("transaction_links").insert(
      newIds.map((txId) => ({
        user_id: user.id,
        organization_id: orgId,
        linked_group_id: existingGroupId,
        manual_transaction_id: existingCanonicalId,
        plaid_transaction_record_id: txId,
        status: "linked",
        created_by_user: true,
      })) as any,
    );
    if (addErr) throw friendlyLinkError(addErr);
    const { error: mErr } = await supabase
      .from("transactions")
      .update({ match_status: "linked", linked_group_id: existingGroupId, status: "merged" } as any)
      .in("id", newIds);
    if (mErr) {
      // Undo the half-made link: the deposits stay exactly as they were.
      await supabase.from("transaction_links").update({ status: "unlinked" } as any)
        .eq("linked_group_id", existingGroupId).eq("status", "linked").in("plaid_transaction_record_id", newIds);
      throw linkNotCompletedError(mErr);
    }
    await refreshLinkedDepositSummary(existingGroupId);
    return existingGroupId;
  }

  // Clean up stale single-sided link rows so they never block again.
  if (staleLinkIds.length > 0) {
    console.log("[LinkTx] cleaning stale link rows:", staleLinkIds);
    await supabase
      .from("transaction_links")
      .update({ status: "unlinked" } as any)
      .in("id", staleLinkIds);
  }

  // Clear stale denormalized flags so future loads reflect reality.
  if (staleTxIds.length > 0) {
    console.log("[LinkTx] clearing stale tx link flags:", staleTxIds);
    await supabase
      .from("transactions")
      .update({ match_status: "unmatched", linked_group_id: null } as any)
      .in("id", staleTxIds);
  }

  // Server-side repair for stale/orphaned groups the client cannot see
  // (e.g. auto-link rows with created_by_user = false). Uses the same
  // "≥2 live transactions" definition of an active group as
  // computeLinkEligibility(); genuinely active groups are left alone.
  const { error: repairErr } = await (supabase as any).rpc(
    "repair_stale_links_for_transactions",
    { _tx_ids: transactionIds },
  );
  if (repairErr) console.warn("[LinkTx] stale link repair failed:", repairErr.message);

  const enrichmentByTx = new Map<string, number>();
  for (const ie of (incomeRows || []) as any[]) {
    let score = 0;
    if (Number(ie.paycheck_amount || 0) > 0) score++;
    if (Number(ie.federal_withholding || 0) > 0) score++;
    if (Number(ie.state_withholding || 0) > 0) score++;
    if (Number(ie.retirement_401k || 0) > 0) score++;
    if (Number(ie.hsa_contribution || 0) > 0) score++;
    if (Number(ie.healthcare_deduction || 0) > 0) score++;
    if (ie.notes && String(ie.notes).trim()) score++;
    if (ie.company && String(ie.company).trim()) score++;
    enrichmentByTx.set(ie.linked_transaction_id, (enrichmentByTx.get(ie.linked_transaction_id) || 0) + score);
  }

  const candidates: CanonicalCandidate[] = (rows as any[]).map((r) => ({
    id: r.id,
    source_type: r.source_type,
    created_at: r.created_at,
    category: r.category,
    source_id: r.source_id,
    vendor: r.vendor,
    notes: r.notes,
    recommended_withholding: r.recommended_withholding,
    actual_withholding: r.actual_withholding,
    receipt_url: r.receipt_url,
    origin_type: r.origin_type,
    plaid_transaction_ref: r.plaid_transaction_ref,
    incomeEnrichmentScore: enrichmentByTx.get(r.id) || 0,
  }));
  // Exactly one accounting record is the primary, whatever its import
  // origin, creation date or descriptive metadata. Ranking only chooses
  // among records that carry no amounts of their own.
  const canonical = primary.kind === "primary"
    ? candidates.find((c) => c.id === primary.record.id)!
    : pickCanonicalLinkedRow(candidates);
  const mergedIds = candidates.filter((c) => c.id !== canonical.id).map((c) => c.id);

  console.log("[LinkTx] canonical:", canonical.id, "merged:", mergedIds);

  const groupId = crypto.randomUUID();
  const linkRows = mergedIds.map((txId) => ({
    user_id: user.id,
    organization_id: orgId,
    linked_group_id: groupId,
    manual_transaction_id: canonical.id,
    plaid_transaction_record_id: txId,
    status: "linked",
    created_by_user: true,
  }));
  const { error: iErr } = await supabase.from("transaction_links").insert(linkRows as any);
  if (iErr) throw friendlyLinkError(iErr);

  // The deposits leave the counted set BEFORE the payment is marked linked:
  // at no point are a payment and its deposits both counted as income. Any
  // failure undoes the whole link.
  const undoLink = async () => {
    await supabase.from("transaction_links").update({ status: "unlinked" } as any).eq("linked_group_id", groupId);
    const byId = new Map((rows as any[]).map((r) => [r.id, r]));
    for (const id of [canonical.id, ...mergedIds]) {
      await supabase.from("transactions")
        .update({ match_status: byId.get(id)?.match_status ?? "unmatched", linked_group_id: byId.get(id)?.linked_group_id ?? null, status: "active" } as any)
        .eq("id", id);
    }
  };
  if (mergedIds.length > 0) {
    const { error: e2 } = await supabase
      .from("transactions")
      .update({ match_status: "linked", linked_group_id: groupId, status: "merged" } as any)
      .in("id", mergedIds);
    if (e2) { await undoLink(); throw linkNotCompletedError(e2); }
  }
  // Canonical row stays active and owns the link metadata.
  const { error: e1 } = await supabase
    .from("transactions")
    .update({ match_status: "linked", linked_group_id: groupId } as any)
    .eq("id", canonical.id);
  if (e1) { await undoLink(); throw linkNotCompletedError(e1); }

  // Stored bank-deposit summary = the sum of EVERY linked deposit. The
  // saved Net Received, gross and payroll values are never written here.
  await refreshLinkedDepositSummary(groupId);

  return groupId;
}

export function useCreateMatchGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: createMatchGroupForTransactions,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transactions"] });
      qc.invalidateQueries({ queryKey: ["match-groups"] });
      qc.invalidateQueries({ queryKey: ["transaction-links"] });
      qc.invalidateQueries({ queryKey: ["income_entries"] });
      toast.success("Transactions linked.");
    },

    onError: (e: any) => toast.error(e.message || "Could not link transactions"),
  });
}

async function restoreTransactions(transactionIds: string[]) {
  if (transactionIds.length === 0) return;
  const { error } = await supabase
    .from("transactions")
    .update({ match_status: "unmatched", linked_group_id: null, status: "active" } as any)
    .in("id", transactionIds);
  if (error) throw error;
}

export function useUnlinkMatchGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (groupId: string) => {
      const { data: links } = await supabase
        .from("transaction_links")
        .select("manual_transaction_id, plaid_transaction_record_id")
        .eq("linked_group_id", groupId)
        .eq("status", "linked")
        .eq("created_by_user", true);
      const canonicalId = ((links || [])[0] as any)?.manual_transaction_id ?? null;
      const ids = Array.from(new Set((links || []).flatMap((l: any) => [l.manual_transaction_id, l.plaid_transaction_record_id]).filter(Boolean)));
      await detachFromGroup(ids, canonicalId);
      const { error } = await supabase
        .from("transaction_links")
        .update({ status: "unlinked" } as any)
        .eq("linked_group_id", groupId)
        .eq("created_by_user", true);
      if (error) throw error;
      if (canonicalId) await applyLinkedDepositSummary(canonicalId, []);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transactions"] });
      qc.invalidateQueries({ queryKey: ["match-groups"] });
      qc.invalidateQueries({ queryKey: ["transaction-links"] });
      toast.success("Transactions unlinked.");
    },
    onError: (e: any) => toast.error(e.message || "Could not unlink"),
  });
}

/**
 * Remove the bank deposit that is a link's PRIMARY ledger row (an older link
 * kept the deposit active and merged the payment record behind it).
 * The saved payment takes its place as the primary; the deposit is released as
 * uncounted cash awaiting review, exactly like any other removed deposit; the
 * other deposits stay linked to the payment. No record is deleted and no saved
 * amount is edited. Order: the deposit stops counting first, then the payment
 * starts, so income is never counted twice; a failure restores the deposit.
 */
export async function releasePrimaryDeposit(groupId: string, depositId: string): Promise<void> {
  const unavailable = () => new Error("Could not check this link, so nothing was changed. Please try again.");
  const { data: members, error: mErr } = await supabase
    .from("transactions")
    .select("id, source_type, origin_type, transaction_type, status, match_status, excluded_from_reports, needs_review")
    .eq("linked_group_id", groupId);
  if (mErr || !Array.isArray(members)) throw unavailable();
  const deposit = (members as any[]).find((m) => m.id === depositId);
  const paymentId = soleOwnPaymentRecord(members as any[]);
  if (!deposit || !isBankImportTransaction(deposit) || !paymentId || paymentId === depositId) {
    throw new Error("This deposit is the only record of this payment, so it cannot be removed from it. Unlink the whole payment instead.");
  }
  const remaining = (members as any[]).filter((m) => m.id !== depositId && m.id !== paymentId).map((m) => m.id as string);
  const failed = () => new Error("The deposit could not be removed, so nothing was changed. Please try again.");

  const { error: dErr } = await supabase
    .from("transactions")
    .update({ match_status: "unmatched", linked_group_id: null, status: "active", excluded_from_reports: true, needs_review: true } as any)
    .eq("id", depositId);
  if (dErr) throw failed();

  const paymentUpdate = remaining.length > 0
    ? { status: "active", match_status: "linked" }
    : { status: "active", match_status: "unmatched", linked_group_id: null };
  const { error: pErr } = await supabase.from("transactions").update(paymentUpdate as any).eq("id", paymentId);
  if (pErr) {
    await supabase.from("transactions")
      .update({
        match_status: deposit.match_status ?? "linked", linked_group_id: groupId, status: deposit.status ?? "active",
        excluded_from_reports: deposit.excluded_from_reports ?? false, needs_review: deposit.needs_review ?? false,
      } as any)
      .eq("id", depositId);
    throw failed();
  }

  // Links: the payment no longer hangs off the deposit; the rest point at the payment.
  await supabase.from("transaction_links").update({ status: "unlinked" } as any)
    .eq("linked_group_id", groupId).eq("status", "linked")
    .or(`manual_transaction_id.eq.${paymentId},plaid_transaction_record_id.eq.${paymentId}`);
  if (remaining.length > 0) {
    await supabase.from("transaction_links").update({ manual_transaction_id: paymentId } as any)
      .eq("linked_group_id", groupId).eq("status", "linked").eq("manual_transaction_id", depositId);
    await refreshLinkedDepositSummary(groupId);
  } else {
    await supabase.from("transaction_links").update({ status: "unlinked" } as any).eq("linked_group_id", groupId);
    await applyLinkedDepositSummary(paymentId, []);
  }
  await applyLinkedDepositSummary(depositId, []);
}

export function useUnlinkMatchGroupItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ itemId, groupId }: { itemId: string; groupId: string }) => {
      const { data: before } = await supabase
        .from("transaction_links")
        .select("manual_transaction_id, plaid_transaction_record_id")
        .eq("linked_group_id", groupId)
        .eq("status", "linked")
        .eq("created_by_user", true);
      const beforeRows = (before || []) as any[];
      const canonicalId = (beforeRows[0]?.manual_transaction_id as string | undefined) ?? null;
      const allIds = Array.from(new Set(beforeRows.flatMap((l) => [l.manual_transaction_id, l.plaid_transaction_record_id]).filter(Boolean))) as string[];

      // Removing the deposit that is the link's primary ledger row: the payment
      // record behind it becomes the primary, the deposit is released as cash.
      if (canonicalId && itemId === canonicalId) {
        await releasePrimaryDeposit(groupId, itemId);
        return;
      }

      const { error } = await supabase
        .from("transaction_links")
        .update({ status: "unlinked" } as any)
        .eq("linked_group_id", groupId)
        .eq("status", "linked")
        .eq("created_by_user", true)
        .or(`manual_transaction_id.eq.${itemId},plaid_transaction_record_id.eq.${itemId}`);
      if (error) throw error;

      const { data: remainingLinks } = await supabase
        .from("transaction_links")
        .select("manual_transaction_id, plaid_transaction_record_id")
        .eq("linked_group_id", groupId)
        .eq("status", "linked")
        .eq("created_by_user", true);
      const remainingIds = Array.from(new Set((remainingLinks || []).flatMap((l: any) => [l.manual_transaction_id, l.plaid_transaction_record_id]).filter(Boolean)));
      if (remainingIds.length < 2) {
        // Nothing left to hold the group together: every former member leaves
        // it, so no record keeps a stale group reference.
        await detachFromGroup(allIds.length > 0 ? allIds : [itemId], canonicalId);
        await supabase
          .from("transaction_links")
          .update({ status: "unlinked" } as any)
          .eq("linked_group_id", groupId)
          .eq("created_by_user", true);
        if (canonicalId) await applyLinkedDepositSummary(canonicalId, []);
      } else {
        await detachFromGroup([itemId], canonicalId);
        // Cash received is recalculated from the deposits still linked.
        await refreshLinkedDepositSummary(groupId);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transactions"] });
      qc.invalidateQueries({ queryKey: ["match-groups"] });
      qc.invalidateQueries({ queryKey: ["transaction-links"] });
      toast.success("Unlinked.");
    },
    onError: (e: any) => toast.error(e.message || "Could not unlink"),
  });
}

// ---- Ignore a match suggestion ----
export function useIgnoreMatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      manualTxId,
      plaidTxId,
    }: {
      manualTxId: string;
      plaidTxId: string;
    }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const orgId = await getUserOrgId();
      const { error } = await supabase.from("transaction_match_ignores").insert({
        user_id: user.id,
        organization_id: orgId,
        manual_transaction_id: manualTxId,
        plaid_transaction_record_id: plaidTxId,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["match-ignores"] });
      toast.success("Match dismissed");
    },
    onError: (e) => toast.error(e.message),
  });
}
