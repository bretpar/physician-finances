/**
 * Shared eligibility rules for the accountant report (Reports summary tables,
 * per-business worksheets, PDF appendix and CSV). Recorded actuals only.
 */
import { isInTaxYear } from "@/lib/taxYearScope";

/** Last date the report covers: today for the current year, Dec 31 for past years. */
export function reportCutoff(taxYear: number, today: string): string {
  const yearEnd = `${taxYear}-12-31`;
  return today < yearEnd ? today : yearEnd;
}

/** Dated inside the report year and not after the reporting cutoff. */
export function inReportPeriod(date: string | null | undefined, taxYear: number, cutoff?: string | null): boolean {
  if (!isInTaxYear(date, taxYear)) return false;
  return !cutoff || String(date).slice(0, 10) <= cutoff;
}

/**
 * An automatic Planner conversion the user has not yet confirmed as actual
 * income. It stays saved and visible in the ledgers, but is not reported as
 * recorded income until reviewed.
 */
export function isAwaitingActualReview(row: { origin_type?: string | null; needs_review?: boolean | null } | null | undefined): boolean {
  return row?.origin_type === "planner_converted" && row?.needs_review === true;
}
