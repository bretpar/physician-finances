/**
 * Which tax year and quarter a NEW estimated payment is applied to by
 * default. The user can always change both; they are saved explicitly and
 * the payment date never decides the tax year.
 *
 *  • Viewing a finished year  → that year's Q4 (a late payment for it).
 *  • Viewing a year not started → that year's Q1.
 *  • Viewing the running year → the payment that is due now, which in
 *    January is the PRIOR year's Q4.
 */
import type { TaxYearPosition } from "@/lib/taxYearContext";

export function defaultPaymentApplication(args: {
  selectedYear: number;
  yearPosition: TaxYearPosition;
  activeTarget: { year: number; quarter: number };
}): { year: number; quarter: 1 | 2 | 3 | 4 } {
  if (args.activeTarget.year === args.selectedYear || args.yearPosition === "current") {
    return { year: args.activeTarget.year, quarter: args.activeTarget.quarter as 1 | 2 | 3 | 4 };
  }
  return { year: args.selectedYear, quarter: args.yearPosition === "past" ? 4 : 1 };
}
