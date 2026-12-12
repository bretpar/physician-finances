/**
 * Quarter / estimated-tax deadline helpers shared across the app.
 *
 * IRS estimated-tax deadlines:
 *   Q1 → Apr 15
 *   Q2 → Jun 15
 *   Q3 → Sep 15
 *   Q4 → Jan 15 (of following year)
 */

export type QuarterNumber = 1 | 2 | 3 | 4;
export type QuarterLabel = "Q1" | "Q2" | "Q3" | "Q4";

export interface QuarterInfo {
  quarter: QuarterNumber;
  label: QuarterLabel;
  deadline: Date;
  /** e.g. "Q2 (Jun 15)" */
  longLabel: string;
  /** e.g. "Jun 15" */
  deadlineLabel: string;
}

/**
 * IRS estimated-tax period for `now`:
 *   Q1: Jan 1 – Mar 31 (due Apr 15)
 *   Q2: Apr 1 – May 31 (due Jun 15)
 *   Q3: Jun 1 – Aug 31 (due Sep 15)
 *   Q4: Sep 1 – Dec 31 (due Jan 15 next year)
 *
 * These are the IRS estimated-tax periods — Q2 is only 2 months and Q3
 * starts in June. The Dashboard tracker, YTD-catchup mirror, and
 * `getQuarterPayments` all rely on this mapping so a June 5 business
 * income entry is attributed to Q3 (the period whose deadline is Sep 15).
 */
export function getCurrentQuarter(now: Date = new Date()): QuarterInfo {
  const year = now.getFullYear();
  const month = now.getMonth();
  if (month < 3) return mk(1, new Date(year, 3, 15), "Apr 15");
  if (month < 5) return mk(2, new Date(year, 5, 15), "Jun 15");
  if (month < 8) return mk(3, new Date(year, 8, 15), "Sep 15");
  return mk(4, new Date(year + 1, 0, 15), "Jan 15");
}

/** Backwards-compatible alias used by useIncomeRecommendation. */
export function getNextQuarterDeadline(): { quarter: number; deadline: Date; quarterLabel: string } {
  const q = getCurrentQuarter();
  return { quarter: q.quarter, deadline: q.deadline, quarterLabel: q.longLabel };
}

function mk(q: QuarterNumber, deadline: Date, deadlineLabel: string): QuarterInfo {
  const label = `Q${q}` as QuarterLabel;
  return { quarter: q, label, deadline, longLabel: `${label} (${deadlineLabel})`, deadlineLabel };
}

/**
 * Sum the amounts of tax_payments rows whose applied tax quarter (and optionally
 * applied tax year) match. Falls back to legacy `quarter` field when
 * `applied_quarter` isn't present on the row.
 */
export function getQuarterPayments<
  T extends {
    quarter?: string;
    applied_quarter?: string;
    applied_tax_year?: number;
    payment_date?: string;
    amount: number | string;
  },
>(payments: T[] | undefined, quarter: QuarterLabel, taxYear?: number): number {
  if (!payments) return 0;
  return payments
    .filter((p) => {
      const q = (p.applied_quarter || p.quarter || "").toUpperCase();
      if (q !== quarter) return false;
      if (taxYear == null) return true;
      const y =
        p.applied_tax_year ??
        (p.payment_date ? new Date(p.payment_date + "T00:00:00").getFullYear() : undefined);
      return y === taxYear;
    })
    .reduce((s, p) => s + Number(p.amount || 0), 0);
}

export interface QuarterPaymentsByJurisdiction {
  /** Payments the user recorded as Federal. */
  federal: number;
  /** Payments the user recorded as State. */
  state: number;
  /** Payments not marked Federal or State. Never credited to either target. */
  unknown: number;
  /** Every recorded payment applied to the quarter. */
  total: number;
}

/**
 * Same quarter / tax-year selection as `getQuarterPayments`, split by the
 * jurisdiction the user recorded. A missing or unrecognised jurisdiction is
 * "unknown" — it is never assumed to be federal or state.
 */
export function getQuarterPaymentsByJurisdiction<
  T extends {
    quarter?: string;
    applied_quarter?: string;
    applied_tax_year?: number;
    payment_date?: string;
    amount: number | string;
    jurisdiction?: string | null;
  },
>(payments: T[] | undefined, quarter: QuarterLabel, taxYear?: number): QuarterPaymentsByJurisdiction {
  const of = (j: "federal" | "state" | "unknown") =>
    getQuarterPayments(
      (payments || []).filter((p) => (p.jurisdiction === "federal" || p.jurisdiction === "state" ? p.jurisdiction : "unknown") === j),
      quarter,
      taxYear,
    );
  const federal = of("federal");
  const state = of("state");
  const unknown = of("unknown");
  return { federal, state, unknown, total: federal + state + unknown };
}
