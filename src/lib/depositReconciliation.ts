/**
 * Bank-deposit reconciliation for ONE canonical paycheck or payment.
 *
 * Four values stay separate and none is derived by overwriting another:
 *   • gross income            — the saved record (never touched here)
 *   • expected net deposit    — what the record says should reach the bank
 *   • actual linked deposits  — unique, active, posted bank deposits linked to it
 *   • reconciliation difference — received − expected, in integer cents
 *
 * Nothing in this module writes or changes payroll values; it only reads them.
 * Amounts are compared to the cent — there is no percentage tolerance.
 */
import { getTotalFederalPaid } from "@/lib/federalWithholding";
import type { PaymentCashTreatment } from "./paymentCashTreatment";
import { readPayrollDetail, retirementCashSplit, type RetirementCashSplit, type RetirementFunding } from "./payrollDetail";

export const toCents = (n: unknown): number => Math.round((Number(n) || 0) * 100);
export const fromCents = (c: number): number => Math.round(c) / 100;

export interface LinkedDeposit {
  /** Stable identity of the linked deposit record (never the amount/date). */
  id: string;
  amount: number;
  date: string | null;
  account: string | null;
  label: string;
  /** Bank still reports the deposit as pending — not counted yet. */
  pending?: boolean;
  /** False when the link or the deposit record is no longer active. */
  active?: boolean;
}

export type ReconciliationStatus =
  | "unmatched"
  | "partially_matched"
  | "reconciled"
  | "discrepancy"
  | "confirmed_difference";

export const RECONCILIATION_STATUS_LABEL: Record<ReconciliationStatus, string> = {
  unmatched: "Unmatched",
  partially_matched: "Partially matched",
  reconciled: "Reconciled",
  discrepancy: "Discrepancy",
  confirmed_difference: "Confirmed difference",
};

/** What the user accepted: the exact deposits, their amounts and the expected net. */
export interface DifferenceAcceptance {
  expectedCents: number;
  deposits: Array<{ id: string; cents: number }>;
  /** Why the user accepted it (Review Payment). Never part of the match. */
  reason?: "partial_payment" | "other";
  explanation?: string;
}

export interface Reconciliation {
  status: ReconciliationStatus;
  expectedCents: number;
  receivedCents: number;
  /** received − expected. Negative = still outstanding, positive = excess. */
  differenceCents: number;
  /** Deposits counted toward `receivedCents`. */
  deposits: LinkedDeposit[];
  /** Linked deposits not counted yet (pending at the bank). */
  pendingDeposits: LinkedDeposit[];
  /** A saved acceptance exists but no longer matches the deposits or expected net. */
  acceptanceStale: boolean;
}

/** Unique, active, posted deposits — each identity once, whatever its amount or date. */
export function countedDeposits(deposits: ReadonlyArray<LinkedDeposit>): LinkedDeposit[] {
  const seen = new Set<string>();
  const out: LinkedDeposit[] = [];
  for (const d of deposits) {
    if (!d || !d.id || seen.has(d.id)) continue;
    seen.add(d.id);
    if (d.active === false || d.pending) continue;
    if (toCents(Math.abs(Number(d.amount) || 0)) <= 0) continue;
    out.push(d);
  }
  return out;
}

export function sumDepositCents(deposits: ReadonlyArray<LinkedDeposit>): number {
  return countedDeposits(deposits).reduce((s, d) => s + toCents(Math.abs(Number(d.amount) || 0)), 0);
}

export function buildAcceptance(expectedNet: number, deposits: ReadonlyArray<LinkedDeposit>): DifferenceAcceptance {
  return {
    expectedCents: toCents(expectedNet),
    deposits: countedDeposits(deposits)
      .map((d) => ({ id: d.id, cents: toCents(Math.abs(Number(d.amount) || 0)) }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export function acceptanceMatches(
  acceptance: DifferenceAcceptance | null | undefined,
  expectedNet: number,
  deposits: ReadonlyArray<LinkedDeposit>,
): boolean {
  if (!acceptance) return false;
  const now = buildAcceptance(expectedNet, deposits);
  if (acceptance.expectedCents !== now.expectedCents) return false;
  const saved = [...(acceptance.deposits || [])].sort((a, b) => a.id.localeCompare(b.id));
  if (saved.length !== now.deposits.length) return false;
  return saved.every((d, i) => d.id === now.deposits[i].id && d.cents === now.deposits[i].cents);
}

export function parseAcceptance(note: string | null | undefined): DifferenceAcceptance | null {
  if (!note) return null;
  try {
    const v = JSON.parse(note);
    if (!v || typeof v.expectedCents !== "number" || !Array.isArray(v.deposits)) return null;
    return {
      expectedCents: Math.round(v.expectedCents),
      deposits: v.deposits
        .filter((d: any) => d && typeof d.id === "string")
        .map((d: any) => ({ id: d.id, cents: Math.round(Number(d.cents) || 0) })),
      ...(v.reason === "partial_payment" || v.reason === "other" ? { reason: v.reason } : {}),
      ...(typeof v.explanation === "string" && v.explanation.trim() ? { explanation: v.explanation.trim() } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Status rules:
 *  - no counted deposit                        → unmatched
 *  - received equals expected (to the cent)    → reconciled
 *  - mismatch the user accepted, unchanged     → confirmed_difference
 *  - received above expected                   → discrepancy
 *  - received below expected, acceptance stale → discrepancy (review reopened)
 *  - received below expected                   → partially_matched (stays open)
 */
export function computeReconciliation(input: {
  expectedNet: number;
  deposits: ReadonlyArray<LinkedDeposit>;
  acceptance?: DifferenceAcceptance | null;
}): Reconciliation {
  const expectedCents = Math.max(0, toCents(input.expectedNet));
  const deposits = countedDeposits(input.deposits);
  const countedIds = new Set(deposits.map((d) => d.id));
  const seenPending = new Set<string>();
  const pendingDeposits = input.deposits.filter((d) => {
    if (!d?.id || countedIds.has(d.id) || seenPending.has(d.id) || d.active === false || !d.pending) return false;
    seenPending.add(d.id);
    return true;
  });
  const receivedCents = sumDepositCents(deposits);
  const differenceCents = receivedCents - expectedCents;
  const accepted = acceptanceMatches(input.acceptance, input.expectedNet, input.deposits);
  const acceptanceStale = !!input.acceptance && !accepted;
  let status: ReconciliationStatus;
  if (deposits.length === 0) status = "unmatched";
  else if (differenceCents === 0) status = "reconciled";
  else if (accepted) status = "confirmed_difference";
  else if (differenceCents > 0 || acceptanceStale) status = "discrepancy";
  else status = "partially_matched";
  return { status, expectedCents, receivedCents, differenceCents, deposits, pendingDeposits, acceptanceStale };
}

/** Open for more deposits: nothing final has been reached or accepted. */
export function isOpenForDeposits(r: Reconciliation): boolean {
  return r.status === "unmatched" || r.status === "partially_matched" || r.status === "discrepancy";
}

const n = (v: unknown) => Number(v) || 0;

/**
 * Net cash a saved record's own figures produce: gross − taxes withheld −
 * deductions. Employee retirement is left out when the payment paid it
 * separately; employer retirement / HSA come out only when the company's
 * "reduces my paycheck" setting is on (`treatment`). A future tax reserve is
 * never part of it: money set aside is not money withheld.
 */
/** Methods saved on the record itself (detail tag): the resolved treatment's, else its notes'. */
function savedFundingOfRecord(e: Record<string, any> | null | undefined, t?: PaymentCashTreatment): RetirementFunding | undefined {
  return t?.funding ?? readPayrollDetail(e?.notes).fund;
}

/** Saved methods plus the legacy "made separately" marker carried by the treatment. */
function fundingOfRecord(e: Record<string, any> | null | undefined, t?: PaymentCashTreatment): RetirementFunding | undefined {
  const saved = savedFundingOfRecord(e, t);
  const ee = saved?.ee ?? (t?.retirementMadeSeparately ? "after" as const : undefined);
  return ee || saved?.er ? { ...(ee ? { ee } : {}), ...(saved?.er ? { er: saved.er } : {}) } : undefined;
}

/**
 * How a saved record's retirement amounts affect cash (shared rule
 * `retirementCashSplit`): the part taken out before the bank deposit and the
 * part the user funds afterwards from cash already received.
 */
export function retirementCashOfRecord(
  e: Record<string, any> | null | undefined,
  treatment?: PaymentCashTreatment,
  funding: RetirementFunding | undefined = fundingOfRecord(e, treatment),
): RetirementCashSplit {
  return retirementCashSplit({
    employee: e?.retirement_401k, employer: e?.employer_retirement_contribution,
    funding, employerReducesByDefault: !!treatment?.employerRetirementReducesPaycheck,
  });
}

export function calculatedNetOfRecord(
  e: Record<string, any> | null | undefined,
  opts?: { fallbackGross?: number; federalTotal?: number; treatment?: PaymentCashTreatment; funding?: RetirementFunding },
): number {
  const gross = n(e?.gross_amount) || n(e?.paycheck_amount) || n(opts?.fallbackGross);
  if (!e) return Math.max(0, gross);
  const t = opts?.treatment;
  const cash = opts?.funding ? retirementCashOfRecord(e, t, opts.funding) : retirementCashOfRecord(e, t);
  const federal = opts?.federalTotal ?? getTotalFederalPaid(e as any);
  return Math.max(
    0,
    gross - n(federal) - n(e.state_withholding) - n(e.pre_tax_deductions)
      - cash.fromDeposit
      - n(e.hsa_contribution) - n(e.healthcare_deduction) - n(e.other_deductions)
      - (t?.employerHsaReducesPaycheck ? Math.max(0, n(e.employer_hsa_contribution)) : 0),
  );
}

/**
 * Expected net deposit of a saved paycheck / payment record.
 *   1) the saved Net Received, unless it is only the gross placeholder on a
 *      record that carries payroll detail, or only the formula estimate that
 *      left out an employer contribution the company setting takes from pay.
 *      An entered or bank-matched Net Received is the payment's own saved
 *      treatment: a later change to company settings never rewrites it;
 *   2) otherwise `calculatedNetOfRecord` from the saved payroll detail;
 *   3) otherwise gross.
 * `federalTotal` lets a caller supply the federal total its own page uses.
 */
export function expectedNetFromRecord(
  e: Record<string, any> | null | undefined,
  opts?: { fallbackGross?: number; federalTotal?: number; treatment?: PaymentCashTreatment },
): number {
  const gross = n(e?.gross_amount) || n(e?.paycheck_amount) || n(opts?.fallbackGross);
  if (!e) return Math.max(0, gross);
  const calcNet = calculatedNetOfRecord(e, opts);
  const saved = n(e.deposited_amount);
  const hasDetail = calcNet > 0 && toCents(calcNet) < toCents(gross);
  // A saved Net Received that is, to the cent, the record's own formula with
  // the employer contribution NOT taken out is the estimate a conversion wrote,
  // not an amount the user entered or the bank paid: it follows the company
  // setting. Any other saved Net Received is the payment's own and is kept.
  const t = opts?.treatment;
  const formulaEstimate = !!t && (t.employerRetirementReducesPaycheck || t.employerHsaReducesPaycheck) && saved > 0 &&
    toCents(calcNet) < toCents(saved) &&
    toCents(saved) === toCents(calculatedNetOfRecord(e, { ...opts, treatment: { ...t, employerRetirementReducesPaycheck: false, employerHsaReducesPaycheck: false } }));
  if (formulaEstimate) return calcNet;
  // A payment with its own funding method: a saved Net Received that is only
  // the formula under a different method is the earlier estimate, so the
  // chosen method decides. Any other saved amount is still the payment's own.
  const own = savedFundingOfRecord(e, t);
  if (own && (own.ee || own.er) && saved > 0 && toCents(saved) !== toCents(calcNet)) {
    const alternatives: RetirementFunding[] = [
      { ee: "deducted", er: "deducted" }, { ee: "deducted", er: "addition" },
      { ee: "after", er: "deducted" }, { ee: "after", er: "addition" },
    ];
    if (alternatives.some((funding) => toCents(calculatedNetOfRecord(e, { ...opts, funding })) === toCents(saved))) return calcNet;
  }
  if (saved > 0 && !(hasDetail && toCents(saved) === toCents(gross))) return saved;
  if (hasDetail) return calcNet;
  return Math.max(0, gross);
}

export const depositDifferenceKey = (kind: "personal" | "business", canonicalId: string) =>
  `deposit-diff:${kind}:${canonicalId}`;
