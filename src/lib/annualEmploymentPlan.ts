/**
 * Carrying employment and recurring income from one year into the next.
 *
 * A recurring Planner schedule with no end date already continues into every
 * later year on the same pay dates, so "continue unchanged" needs no change.
 * A change that starts on a date is saved as a NEW schedule that begins on
 * that date, while the existing one is ended the day before:
 *
 *   old schedule  ──────────────┤ (end = day before)
 *   successor                   ├──────────────►  (same company, new amounts)
 *
 * Earlier paychecks, their tax treatment and prior-year calculations keep
 * reading the old schedule untouched. The company (`source_id`) is the same,
 * so bank connections, employer settings and reconciliation links are kept.
 */
import { addDays, format, parseISO } from "date-fns";
import { firstPayDateOnOrAfter, type PaySchedule } from "./paySchedule";

export type EmploymentContinuation = "unchanged" | "modified" | "ended" | "new";

export interface ContinuableStream extends PaySchedule {
  id: string;
  company: string;
  source_id?: string | null;
  is_active?: boolean;
}

export interface CompensationChangePlan {
  ok: true;
  /** End the existing schedule on this date (inclusive last pay day). */
  endExisting: { id: string; end_date: string };
  /** First pay date of the successor schedule. */
  successorStartDate: string;
  /** True when the successor keeps the same pay dates, so single-paycheck edits can follow it. */
  sameCadence: boolean;
}
export interface PlanRefusal { ok: false; reason: string }

const dayBefore = (date: string) => format(addDays(parseISO(date), -1), "yyyy-MM-dd");

/**
 * Plan a change of pay or deductions that starts on `effectiveDate`.
 * `lastRecordedDate` is the latest occurrence of this schedule already
 * recorded as actual income: a change may never start on or before it.
 */
export function planCompensationChange(input: {
  stream: ContinuableStream;
  effectiveDate: string;
  /** New cadence, when it changes too. */
  nextSchedule?: Pick<PaySchedule, "pay_frequency" | "custom_interval_days">;
  lastRecordedDate?: string | null;
}): CompensationChangePlan | PlanRefusal {
  const { stream, effectiveDate } = input;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) return { ok: false, reason: "Choose the date the change starts." };
  if (stream.pay_frequency === "single" || stream.pay_frequency === "irregular") {
    return { ok: false, reason: "Only repeating income can change from a date." };
  }
  if (effectiveDate <= stream.start_date) {
    return { ok: false, reason: "The change must start after this income's first pay date. Leave the date empty to change the whole schedule." };
  }
  if (stream.end_date && effectiveDate > stream.end_date) {
    return { ok: false, reason: "This income has already ended before that date." };
  }
  if (input.lastRecordedDate && effectiveDate <= input.lastRecordedDate) {
    return { ok: false, reason: "The change must start after the last paycheck already recorded from this income." };
  }
  const sameCadence = !input.nextSchedule || (
    input.nextSchedule.pay_frequency === stream.pay_frequency &&
    (stream.pay_frequency !== "custom" || Number(input.nextSchedule.custom_interval_days || 14) === Number(stream.custom_interval_days || 14))
  );
  // Same cadence: stay on the existing pay dates. New cadence: start on the chosen date.
  const successorStartDate = sameCadence ? firstPayDateOnOrAfter({ ...stream, end_date: null }, effectiveDate) : effectiveDate;
  if (!successorStartDate) return { ok: false, reason: "No pay date was found on or after that date." };
  return { ok: true, endExisting: { id: stream.id, end_date: dayBefore(successorStartDate) }, successorStartDate, sameCadence };
}

/** End employment: `lastPayDate` is the final pay day that still counts. */
export function planEndEmployment(input: {
  stream: ContinuableStream;
  lastPayDate: string;
}): { ok: true; end_date: string } | PlanRefusal {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.lastPayDate)) return { ok: false, reason: "Choose the last pay date." };
  if (input.lastPayDate < input.stream.start_date) return { ok: false, reason: "The last pay date must be on or after the first pay date." };
  return { ok: true, end_date: input.lastPayDate };
}

/** How one schedule carries into `year`, read from its own dates (nothing is stored). */
export function continuationForYear(stream: ContinuableStream, year: number): EmploymentContinuation | "not_started" {
  if (stream.is_active === false) return "ended";
  if (stream.end_date && stream.end_date < `${year}-01-01`) return "ended";
  if (stream.start_date > `${year}-12-31`) return "not_started";
  if (stream.start_date >= `${year}-01-01`) return "new";
  return "unchanged";
}
