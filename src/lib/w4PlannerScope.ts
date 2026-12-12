/**
 * Year-scoped Planner occurrence set for the W-4 calculation.
 *
 * Remaining wages, remaining withholding and the remaining paycheck count all
 * read THIS set, which is the same rule the tax forecast uses
 * (`matchStatus === "active"`): an unmatched paycheck dated today is still
 * expected; a matched, suggested, converted, skipped or past-due one is not.
 * The year test runs on the occurrence's final date, after any date override,
 * so a paycheck moved into next year never counts toward this year.
 */
export interface PlannerOccurrenceLike {
  date: string;
  matchStatus: string;
  isSkipped?: boolean;
}

export function isRemainingPlannerOccurrence(p: PlannerOccurrenceLike, taxYear: number): boolean {
  if (p.isSkipped) return false;
  if (p.matchStatus !== "active") return false;
  return Number(String(p.date || "").slice(0, 4)) === taxYear;
}

export type RemainingPaychecksSource = "planner" | "history" | "frequency";

export interface RemainingPaychecks {
  /** Value used by the calculation. */
  value: number;
  /** What the app calculated, before any user override. */
  calculated: number;
  calculatedSource: RemainingPaychecksSource;
  /** True when `value` is the user's explicit override. */
  overridden: boolean;
  /** True when the Planner's scheduled paychecks decide the count. */
  plannerAuthoritative: boolean;
}

/**
 * Resolve an employer's remaining paycheck count.
 *
 * A Planner stream with at least ONE scheduled, year-scoped paycheck is
 * authoritative — a single remaining paycheck is never replaced by a
 * frequency-derived estimate. An explicit user override always wins and is
 * reported as such, next to the calculated value it replaces.
 */
export function resolveRemainingPaychecks(input: {
  /** User override from Settings; null/undefined = none. */
  override: number | null | undefined;
  /** Year-scoped active Planner paychecks for this employer. */
  plannerPaychecks: number;
  plannerGross: number;
  /** False for employers known only from history or Settings. */
  hasPlannerStream: boolean;
  lastPaycheckDate: string | null;
  hasSavedFrequency: boolean;
  fromLastPaycheckDate: () => number;
  fromFrequency: () => number;
}): RemainingPaychecks {
  const planner = Math.max(0, Math.floor(Number(input.plannerPaychecks) || 0));
  const plannerAuthoritative = input.hasPlannerStream && planner >= 1 && Number(input.plannerGross) > 0;
  let calculated: number;
  let calculatedSource: RemainingPaychecksSource;
  if (plannerAuthoritative) { calculated = planner; calculatedSource = "planner"; }
  else if (input.lastPaycheckDate) { calculated = input.fromLastPaycheckDate(); calculatedSource = "history"; }
  else if (planner > 0 && !input.hasSavedFrequency) { calculated = planner; calculatedSource = "planner"; }
  else { calculated = input.fromFrequency(); calculatedSource = "frequency"; }
  calculated = Math.max(0, Math.floor(Number(calculated) || 0));
  const overridden = input.override != null && Number.isFinite(Number(input.override));
  return {
    value: overridden ? Math.max(0, Math.floor(Number(input.override))) : calculated,
    calculated,
    calculatedSource,
    overridden,
    plannerAuthoritative,
  };
}
