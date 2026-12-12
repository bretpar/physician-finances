/**
 * Explicit tax-year calculation context.
 *
 * Every financial calculation should receive its tax year and "as of" date
 * from here rather than reading the clock or a global active year, so that a
 * 2026 figure keeps using 2026 rules while a 2027 figure uses 2027 rules —
 * including across the December → January boundary and for next-year
 * projections made in December.
 *
 * Dates are local calendar dates (YYYY-MM-DD) in the user's timezone, never
 * UTC, so the year does not roll over early on the evening of Dec 31.
 */
import { getTodayLocalDateString, resolveBrowserTimezone } from "@/lib/localDate";
import { resolveTaxYearRules } from "@/lib/taxBrackets";

export type TaxYearPosition = "past" | "current" | "future";

export interface TaxYearContext {
  /** The tax year being calculated. */
  taxYear: number;
  /** Today's local calendar date. */
  today: string;
  /** First and last day of the tax year. */
  yearStart: string;
  yearEnd: string;
  /**
   * Last date whose records count as "actual" for this tax year:
   * a finished year → Dec 31; the running year → today; a year that has not
   * started → the day before it starts (nothing is actual yet).
   */
  asOf: string;
  position: TaxYearPosition;
  /** Year whose published federal rules apply, and whether that is a stand-in. */
  rulesYear: number;
  rulesSupported: boolean;
}

/** Today's local calendar date in the user's timezone. */
export function localToday(now: Date = new Date(), timezone: string = resolveBrowserTimezone()): string {
  return getTodayLocalDateString(timezone, now);
}

/** The calendar (= tax) year of a local date; defaults to today. */
export function currentTaxYear(now: Date = new Date(), timezone?: string): number {
  return Number(localToday(now, timezone ?? resolveBrowserTimezone()).slice(0, 4));
}

/** Tax year a dated record belongs to, or null when the date is unusable. */
export function taxYearOfDate(date: string | null | undefined): number | null {
  const d = String(date ?? "");
  const y = Number(d.slice(0, 4));
  return d.length >= 10 && Number.isInteger(y) && y > 1900 ? y : null;
}

export function buildTaxYearContext(args: { taxYear?: number | null; today?: string; now?: Date; timezone?: string } = {}): TaxYearContext {
  const today = args.today ?? localToday(args.now ?? new Date(), args.timezone ?? resolveBrowserTimezone());
  const thisYear = Number(today.slice(0, 4));
  const taxYear = typeof args.taxYear === "number" && Number.isInteger(args.taxYear) ? args.taxYear : thisYear;
  const yearStart = `${taxYear}-01-01`;
  const yearEnd = `${taxYear}-12-31`;
  const position: TaxYearPosition = taxYear < thisYear ? "past" : taxYear > thisYear ? "future" : "current";
  const asOf = position === "past" ? yearEnd : position === "current" ? today : `${taxYear - 1}-12-31`;
  const rules = resolveTaxYearRules(taxYear);
  return { taxYear, today, yearStart, yearEnd, asOf, position, rulesYear: rules.rulesYear, rulesSupported: rules.supported };
}
