/**
 * Payment resolution: the user's explicit answer for a merged payment the
 * merge lineage could not settle on its own (two income records, one payment).
 *
 * Stored as the note of the existing `lineage-confirm:<groupId>` review key,
 * so saving one edits no financial record, can be undone by deleting the key,
 * and exists at most once per payment. It is applied in memory only, by
 * `applyMergeLineageGross`, and only while the records it was confirmed
 * against are unchanged (`lineageFingerprint`).
 */
type Row = Record<string, any>;

export type RetirementOutcome = "withheld" | "separate" | "not_contributed" | "unverified";

export const RETIREMENT_OUTCOME_LABEL: Record<RetirementOutcome, string> = {
  withheld: "Withheld from this payment",
  separate: "Contributed separately",
  not_contributed: "Not contributed",
  unverified: "Still unverified",
};

export interface PaymentResolution {
  v: 1;
  /** Confirmed actual gross of the payment, in cents. */
  grossCents: number;
  retirement: RetirementOutcome;
  explanation?: string;
  confirmedAt?: string;
  /** State of the underlying records when the user confirmed. */
  fingerprint: string;
}

const cents = (v: unknown) => Math.round((Number(v) || 0) * 100);
const LINEAGE_PREFIX = "lineage-confirm:";

/** Everything a resolution depends on. Any change makes a saved resolution stale. */
export function lineageFingerprint(entry: Row, survivor: Row, otherDeposits: ReadonlyArray<Row>): string {
  const deposits = [survivor, ...otherDeposits]
    .map((t) => `${t.id}:${Math.abs(cents(t.amount))}`)
    .sort();
  return [
    `e=${entry.id}`, `g=${cents(entry.paycheck_amount)}`, `r=${cents(entry.retirement_401k)}`,
    `er=${cents(entry.employer_retirement_contribution)}`,
    `w=${cents(entry.federal_withholding) + cents(entry.state_withholding) + cents(entry.ss_withholding) + cents(entry.medicare_withholding) + cents(entry.taxes_withheld)}`,
    `d=${cents(entry.pre_tax_deductions) + cents(entry.hsa_contribution) + cents(entry.healthcare_deduction)}`,
    `s=${survivor.id}`, `dep=${deposits.join(",")}`,
  ].join("|");
}

export function parsePaymentResolution(note: string | null | undefined): PaymentResolution | null {
  if (!note) return null;
  try {
    const v = JSON.parse(note);
    if (!v || v.v !== 1 || typeof v.grossCents !== "number" || typeof v.fingerprint !== "string") return null;
    if (!(v.retirement in RETIREMENT_OUTCOME_LABEL) || !(v.grossCents > 0)) return null;
    return {
      v: 1, grossCents: Math.round(v.grossCents), retirement: v.retirement, fingerprint: v.fingerprint,
      explanation: typeof v.explanation === "string" ? v.explanation : undefined,
      confirmedAt: typeof v.confirmedAt === "string" ? v.confirmedAt : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Saved `lineage-confirm:` keys → plain confirmations (no note: the existing
 * "yes, same payment") and resolutions (JSON note). One answer per payment:
 * a key with a resolution is never also a plain confirmation, and when the
 * same key appears twice the newest row wins.
 */
export function parseLineageConfirmations(
  rows: ReadonlyArray<{ item_key: string; note?: string | null; created_at?: string | null }> | null | undefined,
): { confirmedGroupIds: Set<string>; resolutions: Map<string, PaymentResolution> } {
  const confirmedGroupIds = new Set<string>();
  const resolutions = new Map<string, PaymentResolution>();
  const sorted = [...(rows ?? [])].sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
  for (const r of sorted) {
    if (!r?.item_key?.startsWith(LINEAGE_PREFIX)) continue;
    const groupId = r.item_key.slice(LINEAGE_PREFIX.length);
    const res = parsePaymentResolution(r.note);
    if (res) {
      resolutions.set(groupId, res);
      confirmedGroupIds.delete(groupId);
    } else if (!resolutions.has(groupId)) {
      confirmedGroupIds.add(groupId);
    }
  }
  return { confirmedGroupIds, resolutions };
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
  /** conflict: income counted while the payment is unresolved (the surviving deposit). */
  countedUnresolved?: number;
  /** Default for the editable confirmed gross. */
  confirmedGross: number;
  expectedNet: number;
  deposits: ReviewDeposit[];
  depositsTotal: number;
  details: { employeeRetirement: number; employerRetirement: number; withholding: number; deductions: number };
  /** Linked deposits − expected net. */
  difference: number;
  /** conflict: a resolution can be saved. */
  resolvable?: boolean;
  blockedReason?: string;
  fingerprint?: string;
  resolution?: PaymentResolution;
  /** A saved resolution no longer matches the records and is not applied. */
  resolutionStale?: boolean;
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

/** Expected net of a payment for a confirmed gross and retirement answer. */
export function expectedNetFor(details: PaymentReview["details"], gross: number, retirement: RetirementOutcome): number {
  return round2(Math.max(0, gross - details.withholding - details.deductions - (retirement === "withheld" ? details.employeeRetirement : 0)));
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
  resolvable?: boolean;
  fingerprint?: string;
  resolution?: PaymentResolution;
  resolutionStale?: boolean;
}

/** Dialog model for a merge group with two income records (ambiguous or already resolved). */
export function buildConflictReview(finding: FindingLike, incomeEntries: ReadonlyArray<Row>, transactionHistory: ReadonlyArray<Row>): PaymentReview | null {
  if (finding.status !== "ambiguous" && finding.status !== "user_resolved") return null;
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
  const applied = finding.status === "user_resolved" ? finding.resolution : undefined;
  const confirmedGross = applied ? applied.grossCents / 100 : originalGross;
  const expectedNet = expectedNetFor(details, confirmedGross, applied?.retirement ?? (details.employeeRetirement > 0 ? "unverified" : "not_contributed"));
  return {
    mode: "conflict",
    key: `conflict:${finding.groupId ?? finding.strandedEntryIds.join(",")}`,
    groupId: finding.groupId,
    title: entry.company || "Income",
    date: entry.income_date ?? null,
    originalGross,
    countedNow: round2(applied ? finding.countedAfter : finding.countedBefore),
    countedUnresolved: round2(finding.countedBefore),
    confirmedGross,
    expectedNet,
    deposits,
    depositsTotal,
    details,
    difference: round2(depositsTotal - expectedNet),
    resolvable: !!finding.resolvable,
    blockedReason: finding.resolvable ? undefined : "This payment has more than one saved record on each side, so it can't be settled here yet. Your records are unchanged.",
    fingerprint: finding.fingerprint,
    resolution: finding.resolution,
    resolutionStale: finding.resolutionStale,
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
    confirmedGross: gross,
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

export interface ResolutionPreviewRow {
  label: string;
  before: number;
  after: number;
  note?: string;
}

/** What confirming would change in the calculations. Saved records never change. */
export function previewPaymentResolution(review: PaymentReview, choice: { gross: number; retirement: RetirementOutcome }): ResolutionPreviewRow[] {
  const recorded = review.details.employeeRetirement;
  // "Before" is always the unresolved state, so editing a saved answer previews against the same baseline.
  const baseline = review.countedUnresolved ?? review.countedNow;
  const expectedBefore = expectedNetFor(review.details, review.originalGross, recorded > 0 ? "unverified" : "not_contributed");
  const expectedAfter = expectedNetFor(review.details, choice.gross, choice.retirement);
  const rows: ResolutionPreviewRow[] = [
    { label: "Income counted", before: baseline, after: round2(choice.gross) },
  ];
  if (recorded > 0) {
    rows.push({
      label: "Employee retirement counted", before: 0, after: choice.retirement === "withheld" ? recorded : 0,
      note: choice.retirement === "separate" ? "Counted only from its own contribution record, never from this payment as well." : undefined,
    });
    rows.push({ label: "Held against contribution limits, unverified", before: recorded, after: choice.retirement === "unverified" ? recorded : 0 });
  }
  rows.push({ label: "Linked deposits minus expected net", before: round2(review.depositsTotal - expectedBefore), after: round2(review.depositsTotal - expectedAfter) });
  return rows;
}

export function buildPaymentResolution(review: PaymentReview, choice: { gross: number; retirement: RetirementOutcome; explanation?: string }, now = new Date()): PaymentResolution {
  if (!review.resolvable || !review.fingerprint) throw new Error("This payment can't be settled here yet.");
  const grossCents = cents(choice.gross);
  if (!(grossCents > 0)) throw new Error("Enter the actual gross amount of this payment.");
  return {
    v: 1, grossCents, retirement: choice.retirement, fingerprint: review.fingerprint,
    explanation: choice.explanation?.trim() || undefined, confirmedAt: now.toISOString(),
  };
}
