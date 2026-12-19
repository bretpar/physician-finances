/**
 * Phase 2 final corrections:
 *  1. Federal safe-harbor coverage counts only recorded federal withholding
 *     and payments marked Federal.
 *  2. The Dashboard quarterly payment callout waits for the saved-target lookup.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  buildFederalCoverage, buildPaymentsByJurisdiction, normalizePaymentJurisdiction, unreviewedDraftFederalWithholding,
} from "@/lib/federalCoverage";
import { computeSafeHarbor } from "@/lib/safeHarbor";
import { buildRecordedEstimatedPayments, buildReportsTaxSummary } from "@/lib/reportsDataset";

const lookup = vi.hoisted(() => ({ value: { data: undefined as any, isSuccess: false, isError: false, refetch: () => {} } }));
const freezeMutate = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useQuarterDashboardState", () => ({
  useQuarterDashboardState: () => lookup.value,
  useDismissQuarterCallout: () => ({ mutate: vi.fn() }),
  useFreezeQuarterTarget: () => ({ mutate: freezeMutate }),
  findQuarterState: (rows: any[] | undefined, y: number, q: number) => (rows || []).find((r) => r.tax_year === y && r.quarter === q),
}));
import DashboardQuarterlyPaymentCallout from "@/components/dashboard/QuarterlyPaymentCallout";

const pay = (amount: number, jurisdiction: string | null | undefined, extra: Record<string, unknown> = {}) =>
  ({ amount, jurisdiction, payment_date: "2026-06-15", applied_tax_year: 2026, applied_quarter: "Q2", ...extra });

describe("federal safe-harbor coverage", () => {
  it("fixture A: a state payment is not federal coverage ($10,000 covered, $250 short of $10,250)", () => {
    const coverage = buildFederalCoverage({
      actualFederalWithheld: 10_000,
      payments: buildPaymentsByJurisdiction([pay(500, "state")], 2026, "2026-12-11"),
    });
    expect(coverage.actualFederalCoverage).toBe(10_000);
    expect(coverage.excludedStatePayments).toBe(500);
    // Required amount $10,250 = 90% of this year's tax; no prior-year figure recorded.
    const sh = computeSafeHarbor({ filingStatus: "single", currentYearTax: 10_250 / 0.9, totalPaid: coverage.actualFederalCoverage, prior: { priorYearTax: null, priorYearAgi: null, basis: "estimated" } });
    expect(sh.requiredAnnualPayment).toBeCloseTo(10_250, 6);
    expect(sh.shortfall).toBeCloseTo(250, 6);
    expect(sh.totalMeetsRequiredAmount).toBe(false);
  });

  it("fixture B: projected withholding is reported separately, never as paid", () => {
    const coverage = buildFederalCoverage({
      actualFederalWithheld: 0,
      payments: buildPaymentsByJurisdiction([], 2027, "2026-12-11"),
      projectedFederalWithheld: 36_000,
    });
    expect(coverage.actualFederalCoverage).toBe(0);
    expect(coverage.projectedFederalWithholding).toBe(36_000);
    expect(coverage.incomplete).toBe(false);
  });

  it("legacy payments without a jurisdiction stay unknown and are never counted as federal", () => {
    expect(normalizePaymentJurisdiction(undefined)).toBe("unknown");
    expect(normalizePaymentJurisdiction(null)).toBe("unknown");
    expect(normalizePaymentJurisdiction("IRS")).toBe("unknown");
    const split = buildPaymentsByJurisdiction([pay(2_000, undefined), pay(1_000, "federal"), pay(500, "state")], 2026, "2026-12-11");
    expect(split).toEqual({ federal: 1_000, state: 500, unknown: 2_000, total: 3_500, unknownCount: 1 });
    const coverage = buildFederalCoverage({ actualFederalWithheld: 4_000, payments: split });
    expect(coverage.actualFederalCoverage).toBe(5_000);
    expect(coverage.excludedUnclassifiedPayments).toBe(2_000);
    expect(coverage.incomplete).toBe(true);
  });

  it("withholding on unreviewed payroll drafts is excluded", () => {
    const drafts = unreviewedDraftFederalWithholding([
      { id: "a", origin_type: "planner_converted", needs_review: true, income_date: "2026-05-01", federal_withholding: 300 },
      { id: "a", origin_type: "planner_converted", needs_review: true, income_date: "2026-05-01", federal_withholding: 300 },
      { id: "b", origin_type: "planner_converted", needs_review: false, income_date: "2026-05-15", federal_withholding: 700 },
      { id: "c", origin_type: "planner_converted", needs_review: true, income_date: "2025-05-15", federal_withholding: 900 },
    ], 2026, "2026-12-11");
    expect(drafts).toBe(300);
    const coverage = buildFederalCoverage({ actualFederalWithheld: 1_000, unreviewedDraftFederalWithheld: drafts, payments: buildPaymentsByJurisdiction([], 2026, "2026-12-11") });
    expect(coverage.actualFederalCoverage).toBe(700);
    expect(coverage.incomplete).toBe(true);
  });

  it("2026 Q4 attribution is unchanged: a January 2027 payment applied to 2026 Q4 counts once, in 2026, with its jurisdiction", () => {
    const payments = [pay(500, "federal", { payment_date: "2027-01-15", applied_tax_year: 2026, applied_quarter: "Q4" })];
    const y2026 = buildRecordedEstimatedPayments(payments, 2026, "2027-01-20");
    const y2027 = buildRecordedEstimatedPayments(payments, 2027, "2027-01-20");
    expect(y2026.total).toBe(500);
    expect(y2026.byQuarter).toEqual({ Q1: 0, Q2: 0, Q3: 0, Q4: 500 });
    expect(y2026.byJurisdiction.federal).toBe(500);
    expect(y2027.total).toBe(0);
    expect(y2027.byJurisdiction.total).toBe(0);
  });

  it("reports keep the combined payment total and identify the unclassified part", () => {
    const rec = buildRecordedEstimatedPayments([pay(1_000, "federal"), pay(500, "state"), pay(2_000, null)], 2026, "2026-12-11");
    const summary = buildReportsTaxSummary({
      estimate: { federalTax: 20_000, seTax: { total: 0 }, niit: 0, personalStateTaxGross: 1_000, totalTaxLiability: 21_000, federalWithheld: 10_000, stateWithheld: 0, remainingLiability: 11_000 },
      paymentsMade: rec.total, paymentsByJurisdiction: rec.byJurisdiction, reserveSaved: 0,
    });
    expect(summary.paymentsMade).toBe(3_500);
    expect([summary.paymentsFederal, summary.paymentsState, summary.paymentsUnclassified]).toEqual([1_000, 500, 2_000]);
    expect(summary.remaining).toBe(7_500);
  });
});

describe("quarterly payment callout waits for the saved target", () => {
  // Jan 10, 2027: the active payment is 2026 Q4 (period closed, due Jan 15).
  const now = new Date(2027, 0, 10, 12);
  const props = {
    now,
    annualTaxLiability: 40_000, // even method → $10,000 calculated quarter target
    quarterMethod: "even" as const,
    payments: [{ applied_quarter: "Q4", applied_tax_year: 2026, payment_date: "2026-12-20", amount: 2_000 }],
  };
  const renderCallout = () => render(<MemoryRouter><DashboardQuarterlyPaymentCallout {...props} /></MemoryRouter>);
  beforeEach(() => freezeMutate.mockClear());

  it("shows no amount and no payment action while the lookup is pending, and freezes nothing", () => {
    lookup.value = { data: undefined, isSuccess: false, isError: false, refetch: () => {} };
    renderCallout();
    expect(screen.queryByTestId("quarter-callout-amount")).toBeNull();
    expect(screen.queryByText("$8,000")).toBeNull();
    expect(screen.getByRole("button", { name: "Log Q4 Payment" })).toBeDisabled();
    expect(freezeMutate).not.toHaveBeenCalled();
  });

  it("uses the saved $9,000 target once loaded: $7,000, not $8,000", () => {
    lookup.value = { data: [{ id: "1", tax_year: 2026, quarter: 4, dismissed_at: null, frozen_quarter_target: 9_000 }], isSuccess: true, isError: false, refetch: () => {} };
    renderCallout();
    expect(screen.getByTestId("quarter-callout-amount")).toHaveTextContent("$7,000");
    expect(screen.getByRole("button", { name: "Log Q4 Payment" })).toBeEnabled();
    expect(freezeMutate).not.toHaveBeenCalled();
  });

  it("resolves when no saved target exists: $8,000 and the target is saved once", () => {
    lookup.value = { data: [], isSuccess: true, isError: false, refetch: () => {} };
    renderCallout();
    expect(screen.getByTestId("quarter-callout-amount")).toHaveTextContent("$8,000");
    expect(freezeMutate).toHaveBeenCalledTimes(1);
    expect(freezeMutate).toHaveBeenCalledWith({ taxYear: 2026, quarter: 4, target: 10_000 });
  });

  it("on lookup failure shows no amount, keeps the action off and freezes no replacement target", () => {
    lookup.value = { data: [{ id: "1", tax_year: 2026, quarter: 4, dismissed_at: null, frozen_quarter_target: 9_000 }], isSuccess: false, isError: true, refetch: () => {} };
    renderCallout();
    expect(screen.queryByTestId("quarter-callout-amount")).toBeNull();
    expect(screen.getByRole("button", { name: "Log Q4 Payment" })).toBeDisabled();
    expect(freezeMutate).not.toHaveBeenCalled();
  });
});
