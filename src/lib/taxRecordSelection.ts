/**
 * Canonical record selection shared by the annual tax calculation
 * (useTaxEstimate) and the Tax Breakdown source cards (useTaxBreakdown).
 *
 * Pure helpers only — no tax math. Both callers must pick the SAME records:
 *  - Business gross comes from active income transactions that pass the
 *    canonical business-exclusion rule.
 *  - Business income_entries only ENRICH (withholding / deductions) and only
 *    when linked to one of those live transactions. A business entry whose
 *    linked transaction is merged/deleted never contributes gross.
 *  - Personal income comes from the personal-bucket actual rows the estimate
 *    already selected (merged rows are never personal or planned income).
 *  - Planned income comes only from Planner occurrences still "active" after
 *    conversion / matching against the same active business transactions.
 */
import { isExcludedFromBusiness, type BusinessExclusionFields } from "@/lib/businessExclusion";
import type { MatchableBusinessTransaction, ProjectedPaycheck } from "@/hooks/useProjectedIncome";

export interface SelectionTx extends BusinessExclusionFields {
  id: string;
  transaction_type?: string | null;
  transaction_date: string;
  amount: number | string;
  status?: string | null;
  vendor?: string | null;
  source_id?: string | null;
  origin_type?: string | null;
  origin_planner_conversion_id?: string | null;
}

export interface SelectionEntry {
  id: string;
  linked_transaction_id?: string | null;
}

/** Business income transaction counted toward canonical business gross. */
export function isCanonicalBusinessIncomeTx(t: SelectionTx): boolean {
  if (t.transaction_type !== "income") return false;
  // Merged / deleted rows are never business gross (the surviving representation is).
  if (t.status && t.status !== "active") return false;
  return !isExcludedFromBusiness(t);
}

/** income_entries that enrich business income (linked to a live canonical income tx). */
export function selectLinkedEnrichmentEntries<E extends SelectionEntry>(
  entries: readonly E[],
  txs: readonly SelectionTx[],
): E[] {
  const live = new Set(txs.filter(isCanonicalBusinessIncomeTx).map((t) => t.id));
  return entries.filter((e) => !!e.linked_transaction_id && live.has(e.linked_transaction_id));
}

/** Active business income transactions used to flag converted/matched Planner occurrences. */
export function buildMatchableBusinessIncomeTransactions(
  txs: readonly SelectionTx[],
): MatchableBusinessTransaction[] {
  return txs
    .filter((t) => t.transaction_type === "income" && t.status === "active" && !isExcludedFromBusiness(t))
    .map((t) => ({
      id: t.id,
      transaction_date: t.transaction_date,
      vendor: t.vendor || "",
      amount: Number(t.amount) || 0,
      source_id: t.source_id ?? null,
      status: t.status as string,
      transaction_type: t.transaction_type as string,
      origin_type: t.origin_type ?? null,
      origin_planner_conversion_id: t.origin_planner_conversion_id ?? null,
    }));
}

/** The exact records one canonical scope used. Read-only; for display + diagnostics. */
export interface CanonicalRecordSelection<T = any, E = any, P = any> {
  businessIncomeTransactions: T[];
  linkedEnrichmentEntries: E[];
  personalEntries: P[];
  /** All generated Planner occurrences (every matchStatus); only "active" count as planned. */
  projectedPaychecks: ProjectedPaycheck[];
}

export function plannedOccurrences(sel: Pick<CanonicalRecordSelection, "projectedPaychecks">): ProjectedPaycheck[] {
  return sel.projectedPaychecks.filter((p) => p.matchStatus === "active");
}

// ── Merge lineage: gross pay vs. bank-deposit representation ──────────────
export interface MergeLineageFinding {
  groupId: string | null;
  strandedEntryIds: string[];
  survivorTransactionId: string | null;
  status: "authoritative_gross_applied" | "proposed_pending_confirmation" | "ambiguous";
  /** `payment_record`: the merged payment record itself is counted, exactly as saved, with its linked deposits as evidence. */
  source?: "payment_record";
  /** The merged record whose saved amounts are counted (the payment the ledger row stands for). */
  paymentTransactionId?: string;
  /**
   * Set when the group has the "truncated Net Received + imported deposit
   * mirror" shape. Nothing is applied until the user confirms the mapping.
   */
  proposedMapping?: {
    strandedEntryId: string;
    survivorTransactionId: string;
    mirrorEntryId: string | null;
    gross: number;
    savedNetReceived: number;
    survivorDeposit: number;
    confirmationKey: string;
  };
  /** Other merged deposits in the group (e.g. separate receipts). */
  components?: Array<{ transactionId: string; amount: number }>;
  confirmed?: boolean;
  countedBefore: number;
  countedAfter: number;
  missingEvidence: string[];
}

import { entryHasAccountingDetail, isBankImportTransaction } from "@/lib/linkCompetingRecords";

/** A bank-import row, including one stored as "merged" after an earlier link. */
const isBankDepositRow = (t: Record<string, any>) =>
  isBankImportTransaction(t) || (t.source_type === "merged" && !!t.plaid_transaction_ref && t.origin_type !== "planner_converted");

const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

export const lineageConfirmationKey = (groupId: string) => `lineage-confirm:${groupId}`;

const num = (v: unknown) => Number(v) || 0;
/**
 * An income entry that is only the bank-import copy of a deposit: same
 * amount to the cent, no gross, deductions or withholding of its own.
 */
export function isDepositMirrorEntry(e: Record<string, any>, survivor: Record<string, any>): boolean {
  const zeroFields = ["gross_amount", "deposited_amount", "retirement_401k", "employer_retirement_contribution", "pre_tax_deductions",
    "healthcare_deduction", "hsa_contribution", "taxes_withheld", "federal_withholding", "state_withholding", "ss_withholding", "medicare_withholding"];
  return (
    e.linked_transaction_id === survivor.id &&
    near(num(e.paycheck_amount), Math.abs(num(survivor.amount))) &&
    zeroFields.every((f) => num(e[f]) === 0) &&
    (!e.income_date || !survivor.transaction_date || e.income_date === survivor.transaction_date) &&
    (!e.source_id || !survivor.source_id || e.source_id === survivor.source_id)
  );
}

/**
 * Money set aside for taxes on a payment whose record sits merged behind a
 * linked bank deposit: the amount saved on the PAYMENT record. The deposit
 * row's own amount is used only when the payment carries none, so an amount
 * entered on the visible row before linking is never lost; the two are never
 * added. A reserve only: it is not withholding, not an estimated payment and
 * not part of the expected deposit.
 */
export function savedForTaxesOfPayment(
  paymentTx: { actual_withholding?: unknown } | null | undefined,
  depositTx: { actual_withholding?: unknown } | null | undefined,
): number {
  const own = Math.max(0, Number(paymentTx?.actual_withholding) || 0);
  return own > 0 ? own : Math.max(0, Number(depositTx?.actual_withholding) || 0);
}

/**
 * Shared calculation selection for merge groups whose saved gross-pay entry
 * was merged away while a net bank-deposit row survived. Returns IN-MEMORY
 * copies only — no record is changed.
 *
 * The saved gross (and the entry's deductions/withholding) becomes the
 * authoritative representation of the payment only when the lineage proves
 * it is the same economic payment:
 *   • exactly one active survivor in the group, and it is an imported deposit
 *   • exactly one stranded income entry with gross > 0
 *   • no other income entry already carries the survivor
 *   • the stranded entry's saved Net Received equals the survivor deposit
 * Otherwise the group is left exactly as counted today and flagged with the
 * missing evidence. Never picks the larger amount and never counts both.
 */
export function applyMergeLineageGross<T extends Record<string, any>, E extends Record<string, any>>(
  transactions: T[],
  incomeEntries: E[],
  options: { confirmedGroupIds?: ReadonlySet<string> } = {},
): { transactions: T[]; incomeEntries: E[]; findings: MergeLineageFinding[] } {
  const txById = new Map(transactions.map((t) => [t.id as string, t]));
  const byGroup = new Map<string, E[]>();
  for (const e of incomeEntries) {
    const tx = e.linked_transaction_id ? txById.get(e.linked_transaction_id) : undefined;
    if (!tx || tx.status === "active" || tx.transaction_type !== "income" || !tx.linked_group_id) continue;
    const list = byGroup.get(tx.linked_group_id) ?? [];
    list.push(e);
    byGroup.set(tx.linked_group_id, list);
  }
  const txPatch = new Map<string, number>();
  const savedPatch = new Map<string, number>();
  const entryRelink = new Map<string, string>();
  const dropMirror = new Set<string>();
  const findings: MergeLineageFinding[] = [];
  for (const [groupId, stranded] of byGroup) {
    const survivors = transactions.filter((t) => t.linked_group_id === groupId && t.status === "active");
    const survivor = survivors.length === 1 ? survivors[0] : null;
    const missing: string[] = [];
    if (survivors.length === 0) missing.push("no active record survives in the group");
    if (survivors.length > 1) missing.push("more than one active record survives in the group");
    if (survivor && survivor.source_type !== "plaid" && survivor.source_type !== "merged")
      missing.push("survivor is not an imported bank deposit");
    if (stranded.length !== 1) missing.push(`${stranded.length} merged income entries claim this group`);
    const entry = stranded.length === 1 ? stranded[0] : null;
    const gross = entry ? Number(entry.paycheck_amount) || 0 : 0;
    const deposit = survivor ? Math.abs(Number(survivor.amount) || 0) : 0;
    if (entry && gross <= 0) missing.push("merged entry has no saved gross pay");
    const survivorEntries = survivor ? incomeEntries.filter((e) => e.linked_transaction_id === survivor.id) : [];
    const mirror = survivor && survivorEntries.length === 1 && isDepositMirrorEntry(survivorEntries[0], survivor) ? survivorEntries[0] : null;
    if (survivorEntries.length > 0 && !mirror) missing.push("survivor already carries its own income entry");
    const savedDeposit = entry ? Number(entry.deposited_amount) || 0 : 0;
    // Whole-dollar Net Received that matches the deposit once cents are dropped.
    const truncatedMatch = !!entry && !!survivor && savedDeposit > 0 && !near(savedDeposit, deposit) &&
      Number.isInteger(savedDeposit) && savedDeposit === Math.trunc(deposit);
    if (entry && savedDeposit <= 0) missing.push("merged entry has no saved Net Received to tie it to a deposit");
    else if (entry && survivor && !near(savedDeposit, deposit) && !truncatedMatch)
      missing.push(`saved Net Received ${savedDeposit.toFixed(2)} does not equal surviving deposit ${deposit.toFixed(2)}`);
    const otherMembers = transactions.filter((t) => t.linked_group_id === groupId && t.status !== "active" && t.id !== entry?.linked_transaction_id);
    const components = otherMembers.map((t) => ({ transactionId: t.id as string, amount: Math.abs(Number(t.amount) || 0) }));
    if (otherMembers.length > 1) missing.push(`${otherMembers.length} additional merged deposits need confirmation as components`);

    // The payment record is the source of truth; linked bank deposits are
    // only evidence of cash received. When the group holds exactly ONE
    // record with its own amounts (the merged payment) and every other
    // member is a bare bank deposit, the payment counts once, exactly as
    // saved: gross, withholding, retirement and deductions. Nothing is
    // taken from the deposits and nothing needs confirming; whether the
    // deposits add up to its expected net is deposit reconciliation's job.
    const txOf = (e: E) => txById.get(e.linked_transaction_id)!;
    const own = stranded.filter((e) => !isBankDepositRow(txOf(e)) || entryHasAccountingDetail(e, txOf(e)));
    const payment = own.length === 1 ? own[0] : null;
    const paymentTx = payment ? txOf(payment) : null;
    const paymentGross = payment ? num(payment.paycheck_amount) : 0;
    const others = transactions.filter((t) => t.linked_group_id === groupId && t.id !== paymentTx?.id);
    // A bank row's import copy is compared with the row's own amount: its
    // stored Net Received is a deposit summary written by linking, not an
    // amount the user entered, so it cannot make the copy a second record.
    const cashOnly = (t: T) =>
      isBankDepositRow(t) &&
      !entryHasAccountingDetail(incomeEntries.filter((e) => e.linked_transaction_id === t.id).map((e) => ({ ...e, deposited_amount: 0 })), t);
    const deposits = others.filter((t) => t.status !== "active").map((t) => ({ transactionId: t.id as string, amount: Math.abs(num(t.amount)) }));
    const paymentRecordDecides = !!payment && !!paymentTx && !!survivor && paymentGross > 0 && others.every(cashOnly);

    // Proof is complete only with an exact Net Received and no survivor entry.
    // A mirror entry or a truncated Net Received is strong evidence but not
    // proof: it needs the user's confirmation before it is applied.
    const needsConfirmation = !!mirror || truncatedMatch;
    const confirmed = needsConfirmation && options.confirmedGroupIds?.has(groupId) === true;
    if (missing.length === 0 && entry && survivor && (!needsConfirmation || confirmed)) {
      txPatch.set(survivor.id, gross);
      savedPatch.set(survivor.id, savedForTaxesOfPayment(txById.get(entry.linked_transaction_id), survivor));
      entryRelink.set(entry.id, survivor.id);
      if (mirror) dropMirror.add(mirror.id);
      findings.push({ groupId, strandedEntryIds: [entry.id], survivorTransactionId: survivor.id, status: "authoritative_gross_applied", paymentTransactionId: entry.linked_transaction_id, countedBefore: deposit, countedAfter: gross, missingEvidence: [], confirmed: needsConfirmation || undefined });
    } else if (missing.length === 0 && entry && survivor && needsConfirmation && !paymentRecordDecides) {
      findings.push({
        groupId, strandedEntryIds: [entry.id], survivorTransactionId: survivor.id, status: "proposed_pending_confirmation",
        countedBefore: deposit, countedAfter: deposit,
        missingEvidence: [
          ...(truncatedMatch ? [`saved Net Received ${savedDeposit.toFixed(2)} matches deposit ${deposit.toFixed(2)} only with the cents dropped`] : []),
          ...(mirror ? ["survivor carries an imported copy of the deposit with no deductions"] : []),
          "needs your confirmation that the imported entry is the same payment as the gross-pay entry",
        ],
        proposedMapping: { strandedEntryId: entry.id, survivorTransactionId: survivor.id, mirrorEntryId: mirror?.id ?? null, gross, savedNetReceived: savedDeposit, survivorDeposit: deposit, confirmationKey: lineageConfirmationKey(groupId) },
      });
    } else {
      if (paymentRecordDecides && payment && paymentTx && survivor) {
        txPatch.set(survivor.id, paymentGross);
        savedPatch.set(survivor.id, savedForTaxesOfPayment(paymentTx, survivor));
        entryRelink.set(payment.id, survivor.id);
        for (const e of survivorEntries) dropMirror.add(e.id);
        findings.push({
          groupId, strandedEntryIds: [payment.id], survivorTransactionId: survivor.id, paymentTransactionId: paymentTx.id as string,
          status: "authoritative_gross_applied", source: "payment_record", countedBefore: deposit, countedAfter: paymentGross,
          missingEvidence: [], components: deposits.length ? deposits : undefined,
        });
        continue;
      }
      findings.push({ groupId, strandedEntryIds: stranded.map((e) => e.id), survivorTransactionId: survivor?.id ?? null, status: "ambiguous", countedBefore: deposit, countedAfter: deposit, missingEvidence: missing, components: components.length ? components : undefined });
    }
  }
  if (txPatch.size === 0) return { transactions, incomeEntries, findings };
  return {
    transactions: transactions.map((t) => {
      const g = txPatch.get(t.id);
      if (g == null) return t;
      // The payment's own "saving for taxes" amount replaces the deposit row's:
      // one allocation per payment, never the two added together.
      const saved = savedPatch.get(t.id);
      return ({
        ...t, amount: Math.sign(Number(t.amount) || 1) * g, lineage_net_deposit: Math.abs(Number(t.amount) || 0),
        ...(saved == null ? {} : { actual_withholding: saved, lineage_deposit_saved_for_taxes: Number((t as any).actual_withholding) || 0 }),
      } as T);
    }),
    incomeEntries: incomeEntries.filter((e) => !dropMirror.has(e.id)).map((e) => {
      const to = entryRelink.get(e.id);
      return to == null ? e : ({ ...e, linked_transaction_id: to, lineage_original_transaction_id: e.linked_transaction_id } as E);
    }),
    findings,
  };
}

/** Retirement money saved on an income entry that the canonical selection does not count. */
export interface UncountedRetirementRecord {
  incomeEntryId: string;
  companyId: string | null;
  companyName: string;
  date: string | null;
  employee: number;
  employer: number;
  /** The entry's payment record was merged into another record and the merge lineage is not proven or confirmed. */
  reason: "merged_payment_unconfirmed";
}

/**
 * Income entries carrying retirement money whose payment record was merged
 * away, and which the merge lineage (`applyMergeLineageGross`) did not bring
 * back. READ ONLY and display only: it explains why recorded money is in no
 * total; it never adds the money anywhere. `counted*` are the lineage-applied
 * sets the estimate itself uses, so this cannot disagree with it.
 */
export function findUncountedRetirementRecords(args: {
  allIncomeEntries: ReadonlyArray<Record<string, any>>;
  transactionHistory: ReadonlyArray<Record<string, any>>;
  countedIncomeEntries: ReadonlyArray<Record<string, any>>;
  countedTransactions: ReadonlyArray<Record<string, any>>;
  taxYear: number;
}): UncountedRetirementRecord[] {
  const counted = new Set(
    selectLinkedEnrichmentEntries(args.countedIncomeEntries as any[], args.countedTransactions as any[]).map((e: any) => String(e.id)),
  );
  const history = new Map(args.transactionHistory.map((t) => [String(t.id), t]));
  const out: UncountedRetirementRecord[] = [];
  for (const e of args.allIncomeEntries) {
    const employee = Math.max(0, Number(e.retirement_401k) || 0);
    const employer = Math.max(0, Number(e.employer_retirement_contribution) || 0);
    if (!(employee > 0 || employer > 0) || !e.linked_transaction_id || counted.has(String(e.id))) continue;
    if (e.status === "merged" || e.is_actual === false || e.include_in_tax_estimate === false) continue;
    if (String(e.income_date || "").slice(0, 4) !== String(args.taxYear)) continue;
    if (history.get(String(e.linked_transaction_id))?.status !== "merged") continue;
    out.push({
      incomeEntryId: String(e.id), companyId: e.source_id ? String(e.source_id) : null, companyName: String(e.company || ""),
      date: e.income_date || null, employee, employer, reason: "merged_payment_unconfirmed",
    });
  }
  return out.sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

/** One sentence describing uncounted retirement records, shared by every surface. */
export function describeUncountedRetirement(records: ReadonlyArray<UncountedRetirementRecord>): string | null {
  if (!records.length) return null;
  const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const parts = records.map((r) => {
    const amounts = [r.employee > 0 ? `${money(r.employee)} employee` : "", r.employer > 0 ? `${money(r.employer)} employer` : ""].filter(Boolean).join(" and ");
    return `${amounts}${r.companyName ? ` for ${r.companyName}` : ""}${r.date ? ` dated ${r.date}` : ""}`;
  });
  return `Recorded but not counted: ${parts.join("; ")}. ${records.length === 1 ? "It is" : "They are"} saved on a payment record that was merged into bank deposits, and that match is not confirmed, so ${records.length === 1 ? "it is" : "they are"} in no contribution total or deduction.`;
}

/**
 * A bank deposit the user confirmed as a Planner BONUS: the linked payment
 * record holds the confirmed gross, the bank row only the net cash received.
 * The payment counts at its saved gross, in memory only (same marker as merge
 * lineage, so displays and the estimate read one amount). Applied only when
 * the records prove it: an imported bank row recorded through that bonus's
 * conversion, with exactly one linked payment record carrying the same
 * conversion and a gross above zero. Anything else keeps the deposit.
 */
export function applyConfirmedBonusMatchGross<T extends Record<string, any>>(
  transactions: T[],
  incomeEntries: ReadonlyArray<Record<string, any>>,
  bonusTransactionIds: ReadonlySet<string> | undefined,
): T[] {
  if (!bonusTransactionIds?.size) return transactions;
  let changed = false;
  const out = transactions.map((t) => {
    if (!bonusTransactionIds.has(String(t.id)) || t.status !== "active" || t.transaction_type !== "income") return t;
    if (t.source_type !== "plaid" || t.origin_type !== "planner_converted" || !t.origin_planner_conversion_id) return t;
    if (t.lineage_net_deposit != null) return t;
    const linked = incomeEntries.filter((e) => e.linked_transaction_id === t.id && e.status !== "merged");
    if (linked.length !== 1 || linked[0].origin_planner_conversion_id !== t.origin_planner_conversion_id) return t;
    const gross = num(linked[0].paycheck_amount);
    const deposit = Math.abs(num(t.amount));
    if (gross <= 0 || near(gross, deposit)) return t;
    changed = true;
    return { ...t, amount: Math.sign(Number(t.amount) || 1) * gross, lineage_net_deposit: deposit } as T;
  });
  return changed ? out : transactions;
}
