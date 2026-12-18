/**
 * Review Payment models. The saved payment record is the source of truth for
 * gross income, withholding, retirement and deductions; linked bank deposits
 * are evidence of cash received. Nothing here changes what is counted: a
 * discrepancy is settled by editing the payment in its own form, adding or
 * removing deposits, or confirming the difference with an explanation.
 */
type Row = Record<string, any>;

const LINEAGE_PREFIX = "lineage-confirm:";

/**
 * Saved `lineage-confirm:` keys → confirmed "same payment" groups. Keys that
 * carry an earlier Review Payment answer (a JSON note) are kept in the table
 * as history but no longer change any amount: the payment record decides.
 */
export function parseLineageConfirmations(
  rows: ReadonlyArray<{ item_key: string; note?: string | null; created_at?: string | null }> | null | undefined,
): { confirmedGroupIds: Set<string> } {
  const confirmedGroupIds = new Set<string>();
  for (const r of rows ?? []) {
    if (!r?.item_key?.startsWith(LINEAGE_PREFIX) || (r.note && r.note.trim().startsWith("{"))) continue;
    confirmedGroupIds.add(r.item_key.slice(LINEAGE_PREFIX.length));
  }
  return { confirmedGroupIds };
}

export interface ReviewDeposit {
  id: string;
  /** Linked record to pass to the unlink action, when unlinking is offered. */
  itemId?: string;
  label: string;
  date: string | null;
  amount: number;
  account?: string | null;
  pending?: boolean;
}

/** Everything the Review Payment dialog shows, for either kind of finding. */
export interface PaymentReview {
  mode: "conflict" | "difference";
  key: string;
  groupId: string | null;
  title: string;
  date: string | null;
  /** Gross on the original planned / entered record. */
  originalGross: number;
  /** Income the calculations count for this payment today. */
  countedNow: number;
  expectedNet: number;
  deposits: ReviewDeposit[];
  depositsTotal: number;
  details: { employeeRetirement: number; employerRetirement: number; withholding: number; deductions: number };
  /** Linked deposits − expected net. */
  difference: number;
  blockedReason?: string;
  /** difference: the user already confirmed it. */
  confirmed?: boolean;
  confirmedExplanation?: string;
  acceptanceStale?: boolean;
}

const n = (v: unknown) => Number(v) || 0;
const round2 = (v: number) => Math.round(v * 100) / 100;

export function paymentDetailsOf(entry: Row | null | undefined): PaymentReview["details"] {
  const split = n(entry?.federal_withholding) + n(entry?.ss_withholding) + n(entry?.medicare_withholding);
  return {
    employeeRetirement: Math.max(0, n(entry?.retirement_401k)),
    employerRetirement: Math.max(0, n(entry?.employer_retirement_contribution)),
    withholding: round2((split > 0 ? split : n(entry?.taxes_withheld)) + n(entry?.state_withholding)),
    deductions: round2(n(entry?.pre_tax_deductions) + n(entry?.hsa_contribution) + n(entry?.healthcare_deduction) + n(entry?.other_deductions)),
  };
}

/** Expected net of a payment from its saved amounts. */
export function expectedNetOf(details: PaymentReview["details"], gross: number): number {
  return round2(Math.max(0, gross - details.withholding - details.deductions - details.employeeRetirement));
}

interface FindingLike {
  groupId: string | null;
  strandedEntryIds: string[];
  survivorTransactionId: string | null;
  status: string;
  countedBefore: number;
  countedAfter: number;
  missingEvidence: string[];
  components?: Array<{ transactionId: string; amount: number }>;
}

/** Dialog model for a merge group with more than one record carrying its own amounts. */
export function buildConflictReview(finding: FindingLike, incomeEntries: ReadonlyArray<Row>, transactionHistory: ReadonlyArray<Row>): PaymentReview | null {
  if (finding.status !== "ambiguous") return null;
  const entries = finding.strandedEntryIds.map((id) => incomeEntries.find((e) => e.id === id)).filter(Boolean) as Row[];
  if (!entries.length) return null;
  const entry = entries[0];
  const txById = new Map(transactionHistory.map((t) => [String(t.id), t]));
  const survivor = finding.survivorTransactionId ? txById.get(finding.survivorTransactionId) : undefined;
  const depositRow = (t: Row | undefined, id: string, amount: number): ReviewDeposit => ({
    id, itemId: id, label: t?.vendor || "Bank deposit", date: t?.transaction_date ?? null, amount: Math.abs(amount), account: t?.account_source ?? null,
  });
  const deposits: ReviewDeposit[] = [
    ...(survivor ? [depositRow(survivor, String(survivor.id), n(survivor.lineage_net_deposit ?? survivor.amount))] : []),
    ...(finding.components ?? []).map((c) => depositRow(txById.get(c.transactionId), c.transactionId, c.amount)),
  ].sort((a, b) => b.amount - a.amount);
  const depositsTotal = round2(deposits.reduce((s, d) => s + d.amount, 0));
  const originalGross = round2(entries.reduce((s, e) => s + n(e.paycheck_amount), 0));
  const details = paymentDetailsOf(entry);
  const expectedNet = expectedNetOf(details, originalGross);
  return {
    mode: "conflict",
    key: `conflict:${finding.groupId ?? finding.strandedEntryIds.join(",")}`,
    groupId: finding.groupId,
    title: entry.company || "Income",
    date: entry.income_date ?? null,
    originalGross,
    countedNow: round2(finding.countedBefore),
    expectedNet,
    deposits,
    depositsTotal,
    details,
    difference: round2(depositsTotal - expectedNet),
    blockedReason: "More than one saved record in this link carries its own amounts, so the app can't tell which one is the payment. Unlink the extra record, or correct the payment in its own form. Your records are unchanged.",
  };
}

/** Dialog model for a linked payment whose deposits do not add up to its expected net. */
export function buildDifferenceReview(args: {
  key: string;
  groupId: string | null;
  label: string;
  date: string | null;
  gross: number;
  entry?: Row | null;
  expectedCents: number;
  receivedCents: number;
  deposits: ReadonlyArray<ReviewDeposit>;
  confirmed?: boolean;
  confirmedExplanation?: string;
  acceptanceStale?: boolean;
}): PaymentReview {
  const gross = round2(Math.abs(args.gross));
  return {
    mode: "difference",
    key: args.key,
    groupId: args.groupId,
    title: args.label,
    date: args.date,
    originalGross: gross,
    countedNow: gross,
    expectedNet: args.expectedCents / 100,
    deposits: [...args.deposits],
    depositsTotal: args.receivedCents / 100,
    details: paymentDetailsOf(args.entry),
    difference: (args.receivedCents - args.expectedCents) / 100,
    confirmed: args.confirmed,
    confirmedExplanation: args.confirmedExplanation,
    acceptanceStale: args.acceptanceStale,
  };
}
