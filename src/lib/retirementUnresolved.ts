/**
 * Retirement money recorded on a payment whose merge is not proven or
 * confirmed (`findUncountedRetirementRecords`) may or may not have reached the
 * plan. It is never a verified deduction, but it IS held against contribution
 * limits so remaining room is never overstated.
 *
 * Presentation helpers only: the canonical room engine receives the record as
 * an ordinary paycheck source (so employee, employer and shared
 * annual-additions limits each see it exactly once), and these helpers split
 * the engine's "contributed" figure back into counted vs awaiting verification.
 */
import type { UncountedRetirementRecord } from "@/lib/taxRecordSelection";

export const AWAITING_VERIFICATION_NOTE =
  "Awaiting verification: this payment record was merged into bank deposits and the match is not confirmed. It is held against the limit in case it was contributed, and is not deducted.";

/**
 * Marks capacity inputs that are awaiting verification. Their wages are zeroed
 * because the estimate does not count that payment's income either, so the
 * reserve can only lower room, never raise it through extra compensation.
 */
export function reserveUnresolvedForCapacity<T extends { incomeEntryId: string; wages: number }>(
  paychecks: ReadonlyArray<T>,
  records: ReadonlyArray<UncountedRetirementRecord>,
): T[] {
  const ids = new Set(records.map((r) => r.incomeEntryId));
  return paychecks.map((p) => (ids.has(String(p.incomeEntryId)) ? { ...p, wages: 0 } : p));
}

/** Unresolved employee / employer money for a set of companies (all when omitted). */
export function unresolvedReserve(
  records: ReadonlyArray<UncountedRetirementRecord>,
  companyIds?: ReadonlySet<string | null>,
): { employee: number; employer: number } {
  let employee = 0;
  let employer = 0;
  for (const r of records) {
    if (companyIds && !companyIds.has(r.companyId)) continue;
    employee += r.employee;
    employer += r.employer;
  }
  return { employee, employer };
}

/**
 * Splits an engine "contributed" figure that already includes the reserve.
 * Remaining and scheduled are the engine's own numbers, untouched.
 */
export function splitReservedContribution(contributedWithReserve: number, reserve: number): { counted: number; awaiting: number } {
  const awaiting = Math.max(0, Math.min(reserve, contributedWithReserve));
  return { counted: Math.max(0, contributedWithReserve - awaiting), awaiting };
}

/** One sentence explaining the reserve; null when nothing is awaiting verification. */
export function describeReservedCapacity(awaiting: number, money: (n: number) => string): string | null {
  if (!(awaiting > 0)) return null;
  return `${money(awaiting)} is recorded on a payment that is not verified yet. It is held against this limit in case it reached the plan, so the room shown is the cautious figure, and it is not counted as a deduction. Confirming the match counts it; correcting the record releases it.`;
}
