/**
 * Reserve and payment cutoffs for quarterly figures, so the tracker, the
 * payment callout and Reports stop at the same dates.
 */
import { reportCutoff } from "@/lib/reportsEligibility";
import { paymentReportCutoff } from "@/lib/reportsDataset";

export interface QuarterCutoffs {
  /** Last date whose recorded reserves count as saved. */
  reserveCutoff: string;
  /** Last payment date whose estimated payments are credited. */
  paymentCutoff: string;
}

/**
 * Actual Only: reserves through the report cutoff (today in the running year,
 * Dec 31 of a finished year). Forecast: every reserve recorded for the year.
 * Payments in both views: dated on or before today, as in Reports.
 */
export function quarterCutoffs(args: { taxYear: number; today: string; forecast: boolean }): QuarterCutoffs {
  return {
    reserveCutoff: args.forecast ? `${args.taxYear}-12-31` : reportCutoff(args.taxYear, args.today),
    paymentCutoff: paymentReportCutoff(args.today),
  };
}
