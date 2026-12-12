import { describe, it, expect } from "vitest";
import { resolveInputReadiness } from "@/lib/inputReadiness";
import { resolveRemainingPaychecks } from "@/lib/w4PlannerScope";
import { resolveW2PaycheckGuide } from "@/lib/w2PaycheckRecMethod";
import { reviewPaymentsPath, reviewYearFromSearch } from "@/lib/reviewPaymentsLink";

const normalize = (s: string) => s.trim().toLowerCase();

describe("1. Shared recommendation readiness", () => {
  it("a failed request is unavailable, never ready with empty data", () => {
    const r = resolveInputReadiness([{ isLoading: false }, { isLoading: false, isError: true }]);
    expect(r).toMatchObject({ status: "failed", failed: true });
  });

  it("a failed background refresh over cached data is still unavailable", () => {
    expect(resolveInputReadiness([{ isLoading: false, isError: true, isFetching: false }]).status).toBe("failed");
  });

  it("is loading until every input has loaded, then ready; a refresh stays ready", () => {
    expect(resolveInputReadiness([{ isLoading: true }, {}]).status).toBe("loading");
    expect(resolveInputReadiness([{}, {}], { loading: true }).status).toBe("loading");
    expect(resolveInputReadiness([{ isFetching: true }, {}])).toMatchObject({ status: "ready", refreshing: true });
    expect(resolveInputReadiness([{}, {}], { failed: true }).status).toBe("failed");
  });

  const guide = { method: "annual_w4" as const, isW2: true, signedAnnualGap: 5000, employerName: "Optum", normalize,
    allocations: [{ company: "Optum", step4cPerPaycheck: 300, remainingPaychecks: 2 }], rows: [{ company: "Optum", remainingPaychecks: 2 }] };

  it("the Income guide gives no amount while calculating, unavailable or with unclassified payments", () => {
    expect(resolveW2PaycheckGuide({ ...guide, status: "calculating" })).toEqual({ kind: "calculating" });
    expect(resolveW2PaycheckGuide({ ...guide, status: "unavailable" })).toEqual({ kind: "unavailable" });
    expect(resolveW2PaycheckGuide({ ...guide, status: "provisional", excludedUnclassifiedPayments: 4000 }))
      .toEqual({ kind: "provisional", excludedUnclassifiedPayments: 4000 });
  });

  it("when ready it gives the selected employer's own amount", () => {
    const g = resolveW2PaycheckGuide({ ...guide, status: "ready" });
    expect(g).toMatchObject({ kind: "single", display: { amount: 300 } });
  });
});

describe("2. Employer-specific Income guidance", () => {
  const base = { method: "annual_w4" as const, isW2: true, status: "ready" as const, signedAnnualGap: 9000, normalize,
    allocations: [
      { company: "Optum", step4cPerPaycheck: 300, remainingPaychecks: 2 },
      { company: "VA", step4cPerPaycheck: 450, remainingPaychecks: 1 },
    ],
    rows: [{ company: "Optum", remainingPaychecks: 2 }, { company: "VA", remainingPaychecks: 1 }, { company: "Closed Clinic", remainingPaychecks: 0 }] };

  it("with no employer selected it lists each employer separately and never a sum", () => {
    const g = resolveW2PaycheckGuide({ ...base, employerName: "" });
    expect(g).toEqual({ kind: "by_employer", reason: "none_selected", employers: [
      { employer: "Optum", perPaycheck: 300, remainingPaychecks: 2 },
      { employer: "VA", perPaycheck: 450, remainingPaychecks: 1 },
    ] });
    expect(JSON.stringify(g)).not.toContain("750");
  });

  it("an employer the calculation does not know gets the separate list, not a sum", () => {
    expect(resolveW2PaycheckGuide({ ...base, employerName: "New Hospital" })).toMatchObject({ kind: "by_employer", reason: "not_found" });
  });

  it("an employer with no paychecks left gets no per-paycheck amount", () => {
    expect(resolveW2PaycheckGuide({ ...base, employerName: "Closed Clinic" })).toMatchObject({ kind: "no_paychecks", employer: "Closed Clinic" });
    expect(resolveW2PaycheckGuide({ ...base, employerName: "", allocations: [] })).toMatchObject({ kind: "no_paychecks", employer: null });
  });
});

describe("3. Verified zero remaining paychecks", () => {
  const args = { override: null, plannerGross: 0, lastPaycheckDate: "2026-12-04", hasSavedFrequency: true, fromLastPaycheckDate: () => 2, fromFrequency: () => 3 };

  it("a Planner schedule with every remaining paycheck moved out of the year stays zero", () => {
    const r = resolveRemainingPaychecks({ ...args, hasPlannerStream: true, plannerPaychecks: 0 });
    expect(r).toMatchObject({ value: 0, calculated: 0, calculatedSource: "planner", plannerAuthoritative: true, verifiedZero: true });
  });

  it("an employer with no Planner schedule still falls back to history", () => {
    const r = resolveRemainingPaychecks({ ...args, hasPlannerStream: false, plannerPaychecks: 0 });
    expect(r).toMatchObject({ value: 2, calculatedSource: "history", verifiedZero: false });
  });
});

describe("4. Review payments navigation", () => {
  it("the link carries the W-4 warning's tax year and the page reads it back", () => {
    const path = reviewPaymentsPath(2026);
    expect(path).toBe("/taxes?reviewYear=2026#payment-history");
    expect(reviewYearFromSearch("?reviewYear=2026")).toBe(2026);
    expect(reviewYearFromSearch("?logPayment=Q2")).toBeNull();
    expect(reviewYearFromSearch("?reviewYear=abc")).toBeNull();
  });
});
