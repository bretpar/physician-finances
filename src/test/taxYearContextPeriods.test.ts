/**
 * Phase 1 year-context correction (Codex review of a71278f0):
 *  1. The saved-employer forecast counts remaining paychecks in the SELECTED
 *     tax year, not in today's calendar year.
 *  2. Pace annualization and reserve periods follow the selected year's
 *     as-of date, so a finished year is never re-annualized.
 */
import { describe, it, expect } from "vitest";
import { buildTaxYearContext, paceAnnualizationFactor, remainingReservePeriods, forecastFromDate } from "@/lib/taxYearContext";
import { defaultRemainingPaychecks } from "@/components/tax/W4PaycheckAdjustmentCard";
import { computeSavedW2CompanyProjectionAddon } from "@/lib/savedW2CompanyProjection";
import { computeUnifiedTaxEstimate } from "@/lib/taxCalculationService";
import { makeInput } from "@/lib/taxValidation/defaults";

const forecast2027 = (today: string) => {
  const ctx = buildTaxYearContext({ taxYear: 2027, today });
  const from = forecastFromDate(ctx);
  if (!from) return { futureGross: 0, futureFederalWithheld: 0 };
  return computeSavedW2CompanyProjectionAddon({
    companies: [{ id: "c1", name: "Hospital", companyType: "w2", payFrequency: "monthly", projectedAnnualGross: 350_000, expectedFederalWithholdingPerPaycheck: 3_000 }],
    coveredCompanyIds: new Set(),
    ytdGrossByCompanyKey: new Map(),
    remainingPaychecksFor: (f) => defaultRemainingPaychecks(f || "biweekly", new Date(`${today}T00:00:00`), ctx.taxYear),
  });
};

describe("saved-employer forecast uses the selected tax year", () => {
  it("2027 viewed on Dec 31, 2026 and on Jan 1, 2027 both give $350,000 gross and $36,000 withholding", () => {
    for (const today of ["2026-12-31", "2027-01-01"]) {
      const r = forecast2027(today);
      expect(r.futureGross).toBe(350_000);
      expect(r.futureFederalWithheld).toBe(36_000);
    }
  });
  it("counts a whole future year for every frequency and nothing for a finished year", () => {
    const dec = new Date(2026, 11, 11);
    expect(defaultRemainingPaychecks("weekly", dec, 2027)).toBe(52);
    expect(defaultRemainingPaychecks("biweekly", dec, 2027)).toBe(26);
    expect(defaultRemainingPaychecks("semimonthly", dec, 2027)).toBe(24);
    expect(defaultRemainingPaychecks("monthly", dec, 2027)).toBe(12);
    expect(defaultRemainingPaychecks("quarterly", dec, 2027)).toBe(4);
    expect(defaultRemainingPaychecks("monthly", new Date(2027, 0, 1), 2026)).toBe(0);
    expect(defaultRemainingPaychecks("annually", new Date(2027, 0, 1), 2026)).toBe(0);
  });
  it("current-year counting is unchanged", () => {
    const june = new Date(2026, 5, 15);
    for (const f of ["weekly", "biweekly", "semimonthly", "monthly", "quarterly"]) {
      expect(defaultRemainingPaychecks(f, june, 2026)).toBe(defaultRemainingPaychecks(f, june));
    }
    expect(defaultRemainingPaychecks("monthly", june)).toBe(7);
  });
});

describe("pace and reserve periods follow the selected year's as-of date", () => {
  const completed2026 = makeInput({ personalIncome: 350_000, personalW2: 350_000, taxYear: 2026 } as any);
  const paceTax = (factor: number) =>
    computeUnifiedTaxEstimate({ ...completed2026, personalIncome: 350_000 * factor, personalW2: 350_000 * factor }).estimate;

  it("a completed 2026 viewed on Jan 1, 2027 is not re-annualized", () => {
    const ctx = buildTaxYearContext({ taxYear: 2026, today: "2027-01-01" });
    expect(paceAnnualizationFactor(ctx)).toBe(1);
    const pace = paceTax(paceAnnualizationFactor(ctx));
    const actual = computeUnifiedTaxEstimate(completed2026).estimate;
    expect(pace.w2Income).toBe(350_000);
    expect(pace.federalTax).toBeCloseTo(85_634.25, 2);
    expect(pace.federalTax).toBe(actual.federalTax);
    // The defect: January's ×12 turned the finished year into $4.2M of wages.
    expect(paceTax(12).federalTax).toBeCloseTo(1_504_000.25, 2);
  });
  it("a finished year has no remaining paychecks to spread a reserve across", () => {
    expect(remainingReservePeriods(buildTaxYearContext({ taxYear: 2026, today: "2027-01-01" }), 24)).toBe(0);
    expect(remainingReservePeriods(buildTaxYearContext({ taxYear: 2026, today: "2027-06-20" }), 24)).toBe(0);
  });
  it("the running year keeps its existing pace and reserve behavior", () => {
    const june = buildTaxYearContext({ taxYear: 2026, today: "2026-06-15" });
    expect(paceAnnualizationFactor(june)).toBe(2);
    // 12 received in 6 months → 2 per month × 7 months left (June included).
    expect(remainingReservePeriods(june, 12)).toBe(14);
    expect(paceAnnualizationFactor(buildTaxYearContext({ taxYear: 2026, today: "2026-01-20" }))).toBe(12);
  });
  it("a year that has not started plans across the whole year", () => {
    const next = buildTaxYearContext({ taxYear: 2027, today: "2026-12-11" });
    expect(paceAnnualizationFactor(next)).toBe(1);
    expect(remainingReservePeriods(next, 0)).toBe(12);
  });
});
