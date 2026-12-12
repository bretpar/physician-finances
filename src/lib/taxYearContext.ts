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

/**
 * Months of the tax year that have started as of the context's as-of date:
 * a finished year → 12, the running year → the current month number,
 * a year that has not started → 0.
 */
export function elapsedMonthsInTaxYear(ctx: TaxYearContext): number {
  if (ctx.position === "past") return 12;
  if (ctx.position === "future") return 0;
  return Math.min(12, Math.max(1, Number(ctx.today.slice(5, 7)) || 1));
}

/**
 * Factor that turns year-to-date actuals into a full-year pace. A finished
 * year is already a full year (1), and a year that has not started has no
 * actuals to scale (1) — only the running year is annualized.
 */
export function paceAnnualizationFactor(ctx: TaxYearContext): number {
  return ctx.position === "current" ? 12 / elapsedMonthsInTaxYear(ctx) : 1;
}

/**
 * Pay periods left in the tax year for spreading a remaining reserve.
 * A finished year has none (0): nothing is spread across paychecks that no
 * longer exist, and the caller keeps the outstanding balance visible.
 */
export function remainingReservePeriods(ctx: TaxYearContext, receivedEntryCount: number): number {
  if (ctx.position === "past") return 0;
  const elapsed = elapsedMonthsInTaxYear(ctx);
  // The running month still counts as remaining, as it always has.
  const monthsRemaining = ctx.position === "future" ? 12 : 12 - (elapsed - 1);
  const avgPerMonth = receivedEntryCount > 0 && elapsed > 0 ? receivedEntryCount / elapsed : 1;
  return Math.max(1, Math.round(avgPerMonth * monthsRemaining));
}

/**
 * Date after which scheduled paychecks of the tax year are still to come:
 * the running year → today, a year that has not started → the day before it
 * starts (the whole year remains), a finished year → null (none remain).
 */
export function forecastFromDate(ctx: TaxYearContext): string | null {
  return ctx.position === "past" ? null : ctx.asOf;
}

/**
 * Which calculated result each view should show for a tax year:
 *  • finished year  → recorded actuals for every view (nothing is projected
 *    or annualized after the year has closed);
 *  • running year   → unchanged (actuals, annualized pace, planned forecast);
 *  • future year    → the full-year projection also stands in for "current
 *    pace", which would otherwise be a misleading $0.
 */
export function selectYearResults<T>(
  position: TaxYearPosition,
  results: { actual: T; pace: T; planned: T },
): { actualResult: T; currentPaceResult: T; forecastResult: T } {
  if (position === "past") return { actualResult: results.actual, currentPaceResult: results.actual, forecastResult: results.actual };
  if (position === "future") return { actualResult: results.actual, currentPaceResult: results.planned, forecastResult: results.planned };
  return { actualResult: results.actual, currentPaceResult: results.pace, forecastResult: results.planned };
}
