/**
 * "Connect to Payment": which of the selected Business ledger rows is the
 * payment and which are bank deposits for it. A payment is the one record
 * with its own saved amounts; deposits are cash received and never become
 * income of their own. Pure and read-only: the link hooks still validate
 * against the database before any write.
 */
import { isAccountingRecord } from "@/lib/linkCompetingRecords";

type Row = Record<string, any>;

export interface ConnectCandidate {
  id: string;
  label: string;
  date: string | null;
  gross: number;
}

export interface ConnectPlan {
  /** Why this selection cannot be connected; null when it can. */
  blocked: string | null;
  /** The selected row that is itself a payment, if any. */
  paymentId: string | null;
  depositIds: string[];
  depositsTotal: number;
  /** Existing payments the deposits could belong to (only when no payment is selected). */
  candidates: ConnectCandidate[];
}

const abs = (v: unknown) => Math.abs(Number(v) || 0);
const dayDiff = (a: string | null | undefined, b: string | null | undefined) =>
  a && b ? Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 86_400_000 : 9999;

export function planConnectToPayment(args: {
  selected: ReadonlyArray<Row>;
  /** Every active ledger row (candidates are chosen from these). */
  ledger: ReadonlyArray<Row>;
  entriesByTransactionId: ReadonlyMap<string, Row | readonly Row[]>;
  /** Ledger rows that stand for a saved payment sitting behind a linked deposit. */
  consolidatedPaymentIds?: ReadonlySet<string>;
  /** Gross shown for a ledger row (the saved payment's gross where it differs from the row). */
  grossOf?: (tx: Row) => number;
}): ConnectPlan {
  const isPayment = (t: Row) =>
    args.consolidatedPaymentIds?.has(String(t.id)) === true || isAccountingRecord(t, args.entriesByTransactionId.get(String(t.id)));
  const selectedIds = new Set(args.selected.map((t) => String(t.id)));
  const payments = args.selected.filter(isPayment);
  const deposits = args.selected.filter((t) => !isPayment(t));
  const base = {
    paymentId: payments.length === 1 ? String(payments[0].id) : null,
    depositIds: deposits.map((t) => String(t.id)),
    depositsTotal: Math.round(deposits.reduce((s, t) => s + abs(t.amount), 0) * 100) / 100,
    candidates: [] as ConnectCandidate[],
  };
  if (args.selected.some((t) => (t.transaction_type || "expense") !== "income"))
    return { ...base, blocked: "Only income can be connected to a payment. Remove the expenses or transfers from your selection." };
  if (payments.length > 1)
    return { ...base, blocked: "More than one selected record is a payment with its own amounts. Deposits can be connected to one payment only, so nothing saved on the other is lost." };
  if (deposits.length === 0)
    return { ...base, blocked: "Select the bank deposits that belong to this payment." };
  const taken = deposits.find((t) => t.linked_group_id);
  if (taken)
    return { ...base, blocked: `${taken.vendor || "A selected deposit"} is already connected to a payment. Remove it there first, so it is not used twice.` };
  if (payments.length === 1) return { ...base, blocked: null };
  const anchor = deposits.map((t) => t.transaction_date).filter(Boolean).sort()[0] ?? null;
  const candidates = args.ledger
    .filter((t) => !selectedIds.has(String(t.id)) && (t.transaction_type || "expense") === "income" && isPayment(t))
    .map((t) => ({ t, d: dayDiff(t.transaction_date, anchor) }))
    .filter((x) => x.d <= 120)
    .sort((a, b) => a.d - b.d)
    .slice(0, 25)
    .map(({ t }) => ({
      id: String(t.id), label: t.vendor || "Payment", date: t.transaction_date ?? null,
      gross: args.grossOf ? args.grossOf(t) : abs(t.amount),
    }));
  return { ...base, candidates, blocked: null };
}
