/**
 * Actual FEDERAL paid coverage for one tax year (used by the federal
 * safe-harbor check and report labels).
 *
 * Counted:   recorded federal income-tax withholding on reviewed actual
 *            records + estimated payments the user classified as federal.
 * Never counted: state payments, unclassified ("unknown") payments,
 *            unreviewed Planner payroll drafts, projected withholding and
 *            tax reserves. Projected withholding is reported separately.
 *
 * A payment's jurisdiction is only what the user recorded. A missing or
 * unrecognised value is "unknown" and is never treated as federal.
 */
import { paymentAppliesToTaxYear } from "@/lib/taxPaymentYear";
import { getFederalIncomeTaxWithheld } from "@/lib/federalWithholding";
import { inReportPeriod, isAwaitingActualReview } from "@/lib/reportsEligibility";

export type PaymentJurisdiction = "federal" | "state" | "unknown";

export const PAYMENT_JURISDICTION_LABEL: Record<PaymentJurisdiction, string> = {
  federal: "Federal",
  state: "State",
  unknown: "Not classified",
};

export function normalizePaymentJurisdiction(value: unknown): PaymentJurisdiction {
  return value === "federal" || value === "state" ? value : "unknown";
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface PaymentsByJurisdiction {
  federal: number;
  state: number;
  unknown: number;
  /** federal + state + unknown — the combined recorded total. */
  total: number;
  unknownCount: number;
}

/**
 * Estimated payments applied to `taxYear`, split by recorded jurisdiction.
 * `cutoff` (YYYY-MM-DD) is the PAYMENT cutoff compared with the payment date.
 */
export function buildPaymentsByJurisdiction(
  payments: ReadonlyArray<{ amount: number | string; payment_date: string; applied_tax_year?: number | null; jurisdiction?: string | null }>,
  taxYear: number,
  cutoff: string,
): PaymentsByJurisdiction {
  const out = { federal: 0, state: 0, unknown: 0 };
  let unknownCount = 0;
  for (const p of payments) {
    if (!paymentAppliesToTaxYear(p as any, taxYear)) continue;
    if (String(p.payment_date || "").slice(0, 10) > cutoff) continue;
    const j = normalizePaymentJurisdiction(p.jurisdiction);
    out[j] += Number(p.amount) || 0;
    if (j === "unknown") unknownCount += 1;
  }
  const federal = r2(out.federal), state = r2(out.state), unknown = r2(out.unknown);
  return { federal, state, unknown, total: r2(federal + state + unknown), unknownCount };
}

/**
 * Federal income-tax withholding sitting on automatic Planner conversions the
 * user has not yet confirmed as actual paychecks, for `taxYear` through `cutoff`.
 */
export function unreviewedDraftFederalWithholding(
  entries: ReadonlyArray<Record<string, any>>,
  taxYear: number,
  cutoff: string,
): number {
  let total = 0;
  const seen = new Set<string>();
  for (const e of entries) {
    if (!isAwaitingActualReview(e)) continue;
    // The same row can arrive from two lists; count it once.
    if (e.id != null) { if (seen.has(String(e.id))) continue; seen.add(String(e.id)); }
    if (e.include_in_tax_estimate === false) continue;
    if (!inReportPeriod(e.income_date, taxYear, cutoff)) continue;
    total += getFederalIncomeTaxWithheld(e as any);
  }
  return r2(total);
}

export interface FederalCoverage {
  /** Recorded federal withholding on reviewed actual records. */
  actualFederalWithholding: number;
  /** Estimated payments classified as federal. */
  federalEstimatedPayments: number;
  /** actualFederalWithholding + federalEstimatedPayments. */
  actualFederalCoverage: number;
  /** Planned withholding not yet received — never part of actual coverage. */
  projectedFederalWithholding: number;
  /** Recorded but excluded from federal coverage. */
  excludedStatePayments: number;
  excludedUnclassifiedPayments: number;
  excludedUnclassifiedCount: number;
  excludedUnreviewedDraftWithholding: number;
  /** True when unclassified payments or unreviewed drafts could change the federal figure. */
  incomplete: boolean;
}

export function buildFederalCoverage(args: {
  /** Engine "actual only" federal withholding (may include unreviewed drafts). */
  actualFederalWithheld: number;
  /** Portion of the above that sits on unreviewed Planner drafts. */
  unreviewedDraftFederalWithheld?: number;
  payments: PaymentsByJurisdiction;
  projectedFederalWithheld?: number;
}): FederalCoverage {
  const drafts = Math.max(0, args.unreviewedDraftFederalWithheld || 0);
  const actualFederalWithholding = r2(Math.max(0, (args.actualFederalWithheld || 0) - drafts));
  const federalEstimatedPayments = r2(Math.max(0, args.payments.federal));
  return {
    actualFederalWithholding,
    federalEstimatedPayments,
    actualFederalCoverage: r2(actualFederalWithholding + federalEstimatedPayments),
    projectedFederalWithholding: r2(Math.max(0, args.projectedFederalWithheld || 0)),
    excludedStatePayments: args.payments.state,
    excludedUnclassifiedPayments: args.payments.unknown,
    excludedUnclassifiedCount: args.payments.unknownCount,
    excludedUnreviewedDraftWithholding: r2(drafts),
    incomplete: args.payments.unknown > 0 || drafts > 0,
  };
}
