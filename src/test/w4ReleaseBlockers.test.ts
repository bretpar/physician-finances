/**
 * W-4 release blockers: tax-year Planner scope and the manual business
 * reserve under "Fund business taxes through W-4 withholding".
 */
import { describe, it, expect } from "vitest";
import {
  generateProjectedPaychecks,
  generateYearScopedProjectedPaychecks,
  type ProjectedIncomeStream,
} from "@/hooks/useProjectedIncome";
import { isRemainingPlannerOccurrence } from "@/lib/w4PlannerScope";
import { computeCanonicalEventRecommendation } from "@/lib/canonicalEventRecommendation";

const stream = {
  id: "s1", company: "Acme", company_type: "w2", pay_frequency: "monthly",
  start_date: "2030-01-15", end_date: null, paycheck_amount: 1000, taxes_withheld: 100,
  retirement_401k: 0, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  state_withholding: 0, federal_withholding: 0, ss_withholding: 0, medicare_withholding: 0,
  additional_tax_reserve: 0, is_active: true, include_in_tax: true, notes: "",
  custom_interval_days: null, source_id: "co1",
} as unknown as ProjectedIncomeStream;

const moved = [{
  id: "o1", stream_id: "s1", override_date: "2030-12-15", new_date: "2031-01-05", action: "modify",
  paycheck_amount: 1000, taxes_withheld: 100, retirement_401k: 0, pre_tax_deductions: 0, notes: "",
}] as any[];

const scoped = (year: number, overrides: any[] = moved) =>
  generateYearScopedProjectedPaychecks([stream], [], [], overrides, [], [], undefined, undefined, undefined, undefined, year);

describe("tax-year Planner scope after date overrides", () => {
  it("a December paycheck moved to January leaves the year's forecast and paycheck count", () => {
    const unscoped = generateProjectedPaychecks([stream], [], [], moved, [], [], undefined, undefined, undefined, undefined, 2030);
    expect(unscoped.map((p) => p.date)).toContain("2031-01-05");
    const y2030 = scoped(2030);
    expect(y2030).toHaveLength(11);
    expect(y2030.every((p) => p.date.startsWith("2030"))).toBe(true);
    expect(y2030.reduce((s, p) => s + p.grossAmount, 0)).toBe(11000);
    expect(y2030.filter((p) => isRemainingPlannerOccurrence(p, 2030))).toHaveLength(11);
  });

  it("a paycheck moved into the year is included exactly once", () => {
    const y2031 = scoped(2031);
    expect(y2031.filter((p) => p.date === "2031-01-05")).toHaveLength(1);
    expect(y2031).toHaveLength(13);
  });

  it("without a cross-year move the set is unchanged", () => {
    expect(scoped(2030, []).map((p) => p.date)).toEqual(
      generateProjectedPaychecks([stream], [], [], [], [], [], undefined, undefined, undefined, undefined, 2030).map((p) => p.date),
    );
  });
});

describe("manual business reserve with payroll funding", () => {
  const manual = {
    withholdingMethod: "flat_estimate", manualEffectiveTaxRate: 20,
    businessStateTaxEnabled: true, businessStateTaxRate: 1.5, businessStateTaxBase: "gross",
    businessStateTaxApplicationMode: "all_business",
  };
  const event = {
    estimate: null, incomeType: "1099", incomeBucket: "business" as const, grossIncome: 10000,
    isSelfEmploymentTaxable: false, includeSETaxInRecommendation: false, applyBusinessStateTax: true,
  };

  it("election off: the manual reserve is unchanged", () => {
    const r = computeCanonicalEventRecommendation({ ...event, taxSettings: manual })!;
    expect(r.basis).toBe("flat_rate");
    expect(r.recommendedWithholding).toBe(2150);
    expect(r.fundedThroughPayroll).toBe(0);
    expect(r.manualReserveConflict).toBe(false);
  });

  it("election on: federal part is not requested again, state business reserve stays", () => {
    const r = computeCanonicalEventRecommendation({ ...event, taxSettings: { ...manual, fundBusinessTaxThroughPayroll: true } })!;
    expect(r.eventTaxTarget).toBe(2150); // saved manual rate is still reported
    expect(r.rateBreakdown.rate).toBe(21.5);
    expect(r.fundedThroughPayroll).toBe(2000);
    expect(r.recommendedWithholding).toBe(150);
    expect(r.manualReserveConflict).toBe(false);
  });

  it("a flat rate that cannot be split is flagged and gives no actionable reserve", () => {
    const on = computeCanonicalEventRecommendation({ ...event, forceFlatRatePct: 25, taxSettings: { ...manual, fundBusinessTaxThroughPayroll: true } })!;
    expect(on.manualReserveConflict).toBe(true);
    expect(on.recommendedWithholding).toBe(0);
    expect(on.eventTaxTarget).toBe(2500);
    const off = computeCanonicalEventRecommendation({ ...event, forceFlatRatePct: 25, taxSettings: manual })!;
    expect(off.manualReserveConflict).toBe(false);
    expect(off.recommendedWithholding).toBe(2500);
  });
});
