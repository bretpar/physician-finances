/**
 * Signed business-expense rule, shared by every total that counts expenses.
 *
 * Stored convention (unchanged): an expense row holds a positive amount. A
 * NEGATIVE amount on an expense row is a refund or correction of an expense.
 * Nothing is rewritten — the sign is only read.
 *
 * Same-year rule: a refund reduces the expenses of its own business, category
 * and calendar year, and so inherits that category's treatment. A refund that
 * does not fit inside the expenses recorded for that business, category and
 * year cannot be shown to be a same-year refund (it may be a recovery of a
 * prior-year expense). It is held out — counted as $0 — and flagged for review.
 * Income, transfers and reimbursements are separate classifications and are
 * not touched here.
 */
import { resolveScheduleCCategory } from "@/lib/scheduleC";

type Row = Record<string, any>;

/** Raw signed amount of an expense row (positive = cost, negative = refund). */
export const signedExpenseAmount = (t: Row | null | undefined): number => Number(t?.amount) || 0;

export const isExpenseRefund = (t: Row | null | undefined): boolean =>
  t?.transaction_type === "expense" && signedExpenseAmount(t) < 0;

const groupKey = (t: Row): string => {
  const company = String(t.source_id || t.entity || "").trim().toLowerCase();
  const category = resolveScheduleCCategory(t.category) ?? String(t.category || "").trim().toLowerCase();
  return `${company}|${category}|${String(t.transaction_date || "").slice(0, 4)}`;
};

export interface SignedExpenses<T extends Row> {
  /** Amount the row contributes: its signed amount, or 0 for a held refund. */
  amountOf: (row: T) => number;
  /** True when the row is a refund held out for review. */
  isHeld: (row: T) => boolean;
  /** Refund rows not applied (possible prior-year recoveries). */
  held: T[];
  /** Positive total of the held refunds. */
  heldAmount: number;
  /** Positive total of the refunds applied against same-year expenses. */
  appliedRefunds: number;
  /** Net expenses after applied refunds. */
  total: number;
}

/** Apply the same-year refund rule to expense rows already in scope. */
export function applySameYearRefunds<T extends Row>(expenseRows: readonly T[]): SignedExpenses<T> {
  const charges = new Map<string, number>();
  const refunds: T[] = [];
  for (const t of expenseRows) {
    const amt = signedExpenseAmount(t);
    if (amt < 0) refunds.push(t);
    else charges.set(groupKey(t), (charges.get(groupKey(t)) || 0) + amt);
  }
  refunds.sort((a, b) =>
    String(a.transaction_date || "").localeCompare(String(b.transaction_date || "")) || String(a.id || "").localeCompare(String(b.id || "")));
  const used = new Map<string, number>();
  const heldSet = new Set<T>();
  let appliedRefunds = 0, heldAmount = 0;
  for (const r of refunds) {
    const key = groupKey(r);
    const size = -signedExpenseAmount(r);
    const soFar = used.get(key) || 0;
    if (soFar + size <= (charges.get(key) || 0) + 0.005) { used.set(key, soFar + size); appliedRefunds += size; }
    else { heldSet.add(r); heldAmount += size; }
  }
  const amountOf = (row: T) => (heldSet.has(row) ? 0 : signedExpenseAmount(row));
  return {
    amountOf,
    isHeld: (row) => heldSet.has(row),
    held: [...heldSet],
    heldAmount,
    appliedRefunds,
    total: expenseRows.reduce((s, t) => s + amountOf(t), 0),
  };
}

export const HELD_REFUND_NOTE = (count: number, amount: string) =>
  `${count} expense ${count === 1 ? "refund" : "refunds"} (${amount}) ${count === 1 ? "is" : "are"} larger than the same-year expenses recorded for that business and category, so ${count === 1 ? "it" : "they"} may be a recovery of a prior-year expense. Not applied to expenses or income — needs review.`;

/**
 * Known deductibility adjustments, shared by Reports and the tax estimate.
 * Share of a recorded expense that is NOT deductible under a general rule:
 * business meals are 50% deductible unless an exception is documented.
 * Amounts only flagged for review (equipment, mixed vehicle method) are not
 * disallowed here — review is a question for the preparer, not an adjustment.
 */
export const MEALS_NONDEDUCTIBLE_SHARE = 0.5;

export function knownNondeductibleShare(category: unknown): number {
  if (/equipment/i.test(String(category || ""))) return 0;
  return resolveScheduleCCategory(category as any) === "meals" ? MEALS_NONDEDUCTIBLE_SHARE : 0;
}

/** Tax-deductible part of an expense row: its signed amount less the known adjustment. Recorded amounts are never changed. */
export function taxDeductibleExpenseAmount<T extends Row>(signed: SignedExpenses<T>, row: T): number {
  return signed.amountOf(row) * (1 - knownNondeductibleShare(row.category));
}
