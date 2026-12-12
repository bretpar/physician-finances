/**
 * One bank deposit covering SEVERAL paychecks (e.g. a regular paycheck and a
 * bonus paid together). Pure, integer-cent math — nothing here reads or writes
 * gross pay, withholding or deductions. An allocation is only ever a share of
 * NET cash; it is never treated as taxable gross income.
 */
export interface AllocationLineInput {
  key: string;
  /** Expected net deposit of this paycheck (from its saved record or Planner estimate). */
  expectedCents: number;
  /** Saved paycheck whose net pay is recorded and reviewed (not an estimate). */
  netKnown: boolean;
  /** A variable amount (bonus or not-yet-recorded planned income). */
  variable: boolean;
}

export interface AllocationCheck {
  allocatedCents: number;
  /** deposit − allocated. Positive = still unallocated. Negative = over-allocated. */
  unallocatedCents: number;
  errors: string[];
  /** Every cent of the deposit is allocated and nothing is invalid. */
  complete: boolean;
}

export function checkAllocation(depositCents: number, lineCents: ReadonlyArray<number>): AllocationCheck {
  const errors: string[] = [];
  if (lineCents.length === 0) errors.push("Select at least one paycheck.");
  if (lineCents.some((c) => !Number.isFinite(c) || c < 0)) errors.push("An allocation can't be negative.");
  if (lineCents.some((c) => c === 0)) errors.push("Enter an amount for each selected paycheck, or untick it.");
  const allocatedCents = lineCents.reduce((s, c) => s + (Number.isFinite(c) ? Math.max(0, Math.round(c)) : 0), 0);
  const unallocatedCents = Math.round(depositCents) - allocatedCents;
  if (unallocatedCents < 0) errors.push("The allocations add up to more than the bank deposit.");
  return { allocatedCents, unallocatedCents, errors, complete: errors.length === 0 && unallocatedCents === 0 };
}

/**
 * Suggested starting allocation.
 *  - A paycheck gets its expected net, capped at what is left of the deposit.
 *  - The balance goes to ONE variable line only when it is the only variable
 *    line and every other selected paycheck has a known (recorded, reviewed)
 *    net amount. Otherwise nothing is inferred and the balance stays open.
 */
export function suggestAllocation(depositCents: number, lines: ReadonlyArray<AllocationLineInput>): {
  cents: Record<string, number>;
  residualKey: string | null;
} {
  const cents: Record<string, number> = {};
  const variable = lines.filter((l) => l.variable);
  const fixed = lines.filter((l) => !l.variable);
  const residualLine = variable.length === 1 && fixed.length > 0 && fixed.every((l) => l.netKnown) ? variable[0] : null;
  let remaining = Math.max(0, Math.round(depositCents));
  for (const l of lines) {
    if (l === residualLine) continue;
    const take = Math.min(remaining, Math.max(0, Math.round(l.expectedCents)));
    cents[l.key] = take;
    remaining -= take;
  }
  if (residualLine) cents[residualLine.key] = remaining;
  return { cents, residualKey: residualLine && remaining > 0 ? residualLine.key : null };
}

/** Parse a typed dollar amount into cents; NaN when it is not a number. */
export function parseDollarsToCents(v: string): number {
  const t = String(v ?? "").replace(/[$,\s]/g, "");
  if (t === "") return 0;
  if (!/^-?\d*(\.\d{0,2})?$/.test(t) || t === "-" || t === ".") return NaN;
  return Math.round(parseFloat(t) * 100);
}
