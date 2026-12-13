/**
 * Recurring pay-date arithmetic shared by the Income Planner generator and
 * the annual planning helpers. One rule for "the next pay date", so a plan
 * built for a year uses exactly the dates the Planner will later show
 * (including months with three biweekly paychecks).
 */
import { addDays, addWeeks, addMonths, parseISO, format } from "date-fns";

export function nextPayDate(current: Date, frequency: string, customDays?: number | null): Date {
  switch (frequency) {
    case "weekly": return addWeeks(current, 1);
    case "biweekly": return addWeeks(current, 2);
    case "monthly": return addMonths(current, 1);
    case "quarterly": return addMonths(current, 3);
    case "annual": return addMonths(current, 12);
    case "custom": return addDays(current, customDays || 14);
    default: return addWeeks(current, 2);
  }
}

export interface PaySchedule {
  /** Anchor pay date (YYYY-MM-DD). Every pay date is a whole number of periods from it. */
  start_date: string;
  end_date?: string | null;
  pay_frequency: string;
  custom_interval_days?: number | null;
}

const iso = (d: Date) => format(d, "yyyy-MM-dd");

/** First scheduled pay date on or after `date`, keeping the schedule's cadence. Null when the schedule ended first. */
export function firstPayDateOnOrAfter(schedule: PaySchedule, date: string): string | null {
  if (schedule.pay_frequency === "single" || schedule.pay_frequency === "irregular") {
    return schedule.start_date >= date ? schedule.start_date : null;
  }
  let current = parseISO(schedule.start_date);
  // Guard against a malformed anchor looping forever.
  for (let i = 0; i < 20000 && iso(current) < date; i++) {
    current = nextPayDate(current, schedule.pay_frequency, schedule.custom_interval_days);
  }
  const found = iso(current);
  if (found < date) return null;
  if (schedule.end_date && found > schedule.end_date) return null;
  return found;
}

function previousPayDate(current: Date, frequency: string, customDays?: number | null): Date {
  switch (frequency) {
    case "weekly": return addWeeks(current, -1);
    case "monthly": return addMonths(current, -1);
    case "quarterly": return addMonths(current, -3);
    case "annual": return addMonths(current, -12);
    case "custom": return addDays(current, -(customDays || 14));
    default: return addWeeks(current, -2);
  }
}

/**
 * Pay dates a schedule would have across a WHOLE calendar year on its cadence,
 * ignoring when it starts or ends. Used to turn annual pay into a per-paycheck
 * amount (a biweekly schedule has 26 or 27 dates depending on the year).
 */
export function fullYearPayDates(schedule: PaySchedule, year: number): string[] {
  if (schedule.pay_frequency === "single" || schedule.pay_frequency === "irregular") return [];
  let anchor = parseISO(schedule.start_date);
  for (let i = 0; i < 20000 && iso(anchor) > `${year}-01-01`; i++) {
    anchor = previousPayDate(anchor, schedule.pay_frequency, schedule.custom_interval_days);
  }
  return payDatesInYear({ ...schedule, start_date: iso(anchor), end_date: null }, year);
}

/** Every scheduled pay date that falls inside one calendar year. */
export function payDatesInYear(schedule: PaySchedule, year: number): string[] {
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  if (schedule.pay_frequency === "irregular") return [];
  if (schedule.pay_frequency === "single") {
    return schedule.start_date >= yearStart && schedule.start_date <= yearEnd ? [schedule.start_date] : [];
  }
  const first = firstPayDateOnOrAfter(schedule, schedule.start_date > yearStart ? schedule.start_date : yearStart);
  if (!first) return [];
  const last = schedule.end_date && schedule.end_date < yearEnd ? schedule.end_date : yearEnd;
  const out: string[] = [];
  let current = parseISO(first);
  for (let i = 0; i < 400 && iso(current) <= last; i++) {
    out.push(iso(current));
    current = nextPayDate(current, schedule.pay_frequency, schedule.custom_interval_days);
  }
  return out;
}
