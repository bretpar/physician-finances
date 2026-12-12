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

/**
 * What a Planner occurrence means for this tax year's W-4 calculation.
 *
 *  - `future`: scheduled and not yet received — a remaining paycheck.
 *  - `received_unconfirmed`: a recorded paycheck already looks like this one
 *    ("suggested match"). The income counts once, through the recorded
 *    paycheck; it is not a remaining paycheck.
 *  - `awaiting_record`: the planned date has passed and nothing is recorded.
 *    Not a remaining paycheck (its withholding can no longer change) and not
 *    yet counted as income anywhere — it is reported so the employer is never
 *    described as simply having no paychecks left.
 *  - `completed`: matched or converted to a recorded paycheck.
 *  - `skipped` / `outside_year`: not part of this year's plan.
 */
export type PlannerOccurrenceState =
  | "future" | "received_unconfirmed" | "awaiting_record" | "completed" | "skipped" | "outside_year";

export function classifyPlannerOccurrence(p: PlannerOccurrenceLike, taxYear: number): PlannerOccurrenceState {
  if (Number(String(p.date || "").slice(0, 4)) !== taxYear) return "outside_year";
  if (p.isSkipped || p.matchStatus === "skipped") return "skipped";
  switch (p.matchStatus) {
    case "active": return "future";
    case "suggested": return "received_unconfirmed";
    case "past_due": return "awaiting_record";
    default: return "completed";
  }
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
  /**
   * True when the employer HAS a Planner schedule and it holds no eligible
   * paycheck in the tax year (for example every remaining one was moved into
   * next year). A known zero — not a missing schedule.
   */
  verifiedZero: boolean;
  /**
   * True when the schedule has no future paycheck left but planned paychecks
   * whose date has passed are still unrecorded. Still zero remaining
   * paychecks, but NOT a verified zero: the employer is waiting on records.
   */
  awaitingRecordOnly: boolean;
}

/**
 * Resolve an employer's remaining paycheck count.
 *
 * A Planner stream with at least ONE scheduled, year-scoped paycheck is
 * authoritative — a single remaining paycheck is never replaced by a
 * frequency-derived estimate. A Planner schedule with NO eligible paycheck
 * left in the year is a verified zero and is kept as zero; history and pay
 * frequency are fallbacks only for employers with no Planner schedule at all.
 * An explicit user override always wins and is reported as such, next to the
 * calculated value it replaces.
 */
export function resolveRemainingPaychecks(input: {
  /** User override from Settings; null/undefined = none. */
  override: number | null | undefined;
  /** Year-scoped active Planner paychecks for this employer. */
  plannerPaychecks: number;
  plannerGross: number;
  /** False for employers known only from history or Settings (schedule unavailable). */
  hasPlannerStream: boolean;
  /** Planned paychecks this year whose date has passed with nothing recorded. */
  awaitingRecordPaychecks?: number;
  lastPaycheckDate: string | null;
  hasSavedFrequency: boolean;
  fromLastPaycheckDate: () => number;
  fromFrequency: () => number;
}): RemainingPaychecks {
  const planner = Math.max(0, Math.floor(Number(input.plannerPaychecks) || 0));
  const awaitingRecord = Math.max(0, Math.floor(Number(input.awaitingRecordPaychecks) || 0));
  const scheduleHasNoFuture = input.hasPlannerStream && planner === 0;
  const verifiedZero = scheduleHasNoFuture && awaitingRecord === 0;
  const awaitingRecordOnly = scheduleHasNoFuture && awaitingRecord > 0;
  const plannerAuthoritative = scheduleHasNoFuture || (input.hasPlannerStream && planner >= 1 && Number(input.plannerGross) > 0);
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
    verifiedZero,
    awaitingRecordOnly,
  };
}

export interface UnresolvedPaychecksSummary {
  /** Planned paychecks whose date passed with nothing recorded — counted nowhere yet. */
  awaitingRecordPaychecks: number;
  awaitingRecordGross: number;
  /** Planned paychecks that look received but whose match is not confirmed. */
  pendingMatchPaychecks: number;
  /**
   * True when the uncounted planned pay is large enough to move the annual
   * forecast: at least $500 and at least 1% of projected household income.
   */
  material: boolean;
}

/**
 * Household summary of the W-4 calculation's own per-employer missing-paycheck
 * and pending-match states (see `classifyPlannerOccurrence`). It only reports
 * them: uncounted planned pay is never added to actual or projected income, so
 * nothing is counted twice.
 */
export function summarizeUnresolvedPaychecks(
  rows: ReadonlyArray<{ awaitingRecordPaychecks?: number; awaitingRecordGross?: number; receivedUnconfirmedPaychecks?: number }>,
  projectedHouseholdGross: number,
): UnresolvedPaychecksSummary {
  let awaitingRecordPaychecks = 0;
  let awaitingRecordGross = 0;
  let pendingMatchPaychecks = 0;
  for (const r of rows) {
    awaitingRecordPaychecks += Math.max(0, Math.floor(Number(r.awaitingRecordPaychecks) || 0));
    awaitingRecordGross += Math.max(0, Number(r.awaitingRecordGross) || 0);
    pendingMatchPaychecks += Math.max(0, Math.floor(Number(r.receivedUnconfirmedPaychecks) || 0));
  }
  const household = Math.max(0, Number(projectedHouseholdGross) || 0);
  const material = awaitingRecordPaychecks > 0 && awaitingRecordGross >= Math.max(500, household * 0.01);
  return {
    awaitingRecordPaychecks,
    awaitingRecordGross: Math.round(awaitingRecordGross * 100) / 100,
    pendingMatchPaychecks,
    material,
  };
}

/** One planned paycheck the user still has to record, match, reschedule or skip. */
export interface UnresolvedPlannerOccurrence {
  streamId: string;
  /** Final (displayed) pay date, after any date change. */
  date: string;
  employer: string;
  grossAmount: number;
  state: "awaiting_record" | "received_unconfirmed";
  isBonus: boolean;
  suggestedIncomeId?: string;
  suggestedTransactionId?: string;
  suggestedBucket?: "personal" | "business";
}
