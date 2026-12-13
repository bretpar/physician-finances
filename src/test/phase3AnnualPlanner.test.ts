/**
 * Phase 3 — annual paycheck and Income Planner foundation.
 * Small fixtures; each test pins one rule.
 */
import { describe, it, expect } from "vitest";
import { reconcileAnnualPayrollTax } from "@/lib/annualPayrollTax";
import { payDatesInYear, fullYearPayDates, firstPayDateOnOrAfter } from "@/lib/paySchedule";
import { planFromAnnualCompensation, planFromGrossPerPaycheck, planFromPreviousPaycheck } from "@/lib/paycheckPlanMethods";
import { planCompensationChange, continuationForYear } from "@/lib/annualEmploymentPlan";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import { rolloverScanStart } from "@/lib/plannerConversion";
import { generateYearScopedProjectedPaychecks } from "@/hooks/useProjectedIncome";

const biweekly = (start: string) => ({ start_date: start, pay_frequency: "biweekly" });
const evenPaychecks = (employerKey: string, annual: number, dates: string[]) =>
  dates.map((date) => ({ date, employerKey, ficaWages: annual / dates.length }));

const stream = (over: Record<string, unknown>): any => ({
  id: "s1", user_id: "u", organization_id: null, company: "Hospital", company_type: "w2",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-02", end_date: null,
  paycheck_amount: 10000, taxes_withheld: 2765, retirement_401k: 0, employer_retirement_contribution: 0,
  pre_tax_deductions: 0, is_active: true, include_in_tax: true, source_id: "c1", ui_income_subtype: "w2_user",
  federal_withholding: 2000, state_withholding: 0, ss_withholding: 620, medicare_withholding: 145,
  healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0, notes: "",
  forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: "", updated_at: "",
  ...over,
});

describe("annual payroll tax reconciliation", () => {
  it("two unrelated employers in 2027: each withholds on its own and the excess is a return credit", () => {
    const dates = payDatesInYear(biweekly("2027-01-08"), 2027);
    const r = reconcileAnnualPayrollTax({
      taxYear: 2027,
      filingStatus: "single",
      paychecks: [...evenPaychecks("primary-job", 350000, dates), ...evenPaychecks("second-job", 75000, dates)],
    });
    const primary = r.employers.find((e) => e.key === "primary-job")!;
    const second = r.employers.find((e) => e.key === "second-job")!;
    expect(primary.socialSecurityWithheld).toBeCloseTo(11922.6, 2);
    expect(second.socialSecurityWithheld).toBeCloseTo(4650, 2);
    expect(r.taxpayers[0].socialSecurityWithheld).toBeCloseTo(16572.6, 2);
    expect(r.anticipatedExcessSocialSecurityCredit).toBeCloseTo(4650, 2);
    // The primary employer stops part-way through the year; the second never stops.
    expect(primary.socialSecurityStopsOn).toMatch(/^2027-/);
    expect(second.socialSecurityStopsOn).toBeNull();
    expect(r.paychecks.filter((p) => p.employerKey === "second-job").every((p) => p.socialSecurity > 0)).toBe(true);
    // Medicare has no ceiling; the 0.9% applies only to the employer's own wages above $200,000.
    expect(primary.medicareWithheld).toBeCloseTo(350000 * 0.0145, 0);
    expect(primary.additionalMedicareWithheld).toBeCloseTo(1350, 2);
    expect(second.additionalMedicareWithheld).toBe(0);
    // Household liability on $425,000 single: 0.9% × $225,000; $675 is still owed with the return.
    expect(r.additionalMedicare.liability).toBeCloseTo(2025, 2);
    expect(r.additionalMedicare.balance).toBeCloseTo(675, 2);
  });

  it("a single employer never creates a credit, and a spouse's wages are counted separately", () => {
    const dates = payDatesInYear(biweekly("2027-01-08"), 2027);
    const one = reconcileAnnualPayrollTax({ taxYear: 2027, filingStatus: "single", paychecks: evenPaychecks("a", 350000, dates) });
    expect(one.anticipatedExcessSocialSecurityCredit).toBe(0);
    const couple = reconcileAnnualPayrollTax({
      taxYear: 2027, filingStatus: "married_filing_jointly",
      employers: [{ key: "a", taxpayer: "primary" }, { key: "b", taxpayer: "spouse" }],
      paychecks: [...evenPaychecks("a", 350000, dates), ...evenPaychecks("b", 75000, dates)],
    });
    expect(couple.anticipatedExcessSocialSecurityCredit).toBe(0);
    expect(couple.taxpayers.find((t) => t.taxpayer === "primary")!.socialSecurityBaseLeftForSelfEmployment).toBe(0);
    expect(couple.taxpayers.find((t) => t.taxpayer === "spouse")!.socialSecurityBaseLeftForSelfEmployment).toBeCloseTo(192300 - 75000, 2);
  });

  it("continues from recorded wages and shares one deferral limit across employers", () => {
    const r = reconcileAnnualPayrollTax({
      taxYear: 2027, filingStatus: "single",
      employers: [{ key: "a", actualWages: 190000, actualSocialSecurityWithheld: 11780 }],
      employeeDeferralLimit: { primary: 1000 },
      paychecks: [
        { date: "2027-11-05", employerKey: "a", ficaWages: 10000, employeeDeferral: 600 },
        { date: "2027-11-19", employerKey: "b", ficaWages: 5000, employeeDeferral: 600 },
      ],
    });
    expect(r.paychecks[0].socialSecurityWages).toBe(2300);
    expect(r.paychecks[0].socialSecurityCeilingReached).toBe(true);
    // The saved election is kept; the part past the shared limit is reported.
    expect(r.paychecks[1].employeeDeferral).toBe(600);
    expect(r.paychecks[1].employeeDeferralOverLimit).toBe(200);
    expect(r.taxpayers[0].employeeDeferralsOverLimit).toBe(200);
    expect(r.taxpayers[0].employeeDeferralLimitReachedOn).toBe("2027-11-19");
  });
});

describe("paycheck setup methods", () => {
  it("annual compensation uses the year's real pay dates", () => {
    // Fridays from 2027-01-01: 27 biweekly pay dates in 2027.
    expect(payDatesInYear(biweekly("2027-01-01"), 2027)).toHaveLength(27);
    const plan = planFromAnnualCompensation({ annualCompensation: 270000, schedule: biweekly("2027-01-01"), taxYear: 2027 })!;
    expect(plan.payDateCount).toBe(27);
    expect(plan.grossPerPaycheck).toBe(10000);
    expect(plan.fields.ss_withholding).toEqual({ amount: 620, provenance: "estimate" });
    // A mid-year start still divides by the whole year's dates.
    expect(fullYearPayDates(biweekly("2027-07-02"), 2027)).toHaveLength(27);
  });

  it("gross per paycheck supports fixed, percentage and automatic amounts", () => {
    const plan = planFromGrossPerPaycheck({
      grossPerPaycheck: 5000,
      fields: {
        federal_withholding: { mode: "percent", value: 20 },
        retirement_401k: { mode: "fixed", value: 300 },
        hsa_contribution: { mode: "fixed", value: 100 },
      },
    });
    expect(plan.fields.federal_withholding).toEqual({ amount: 1000, provenance: "estimate" });
    expect(plan.fields.retirement_401k).toEqual({ amount: 300, provenance: "entered" });
    // Payroll HSA is not Social Security wages; the 401(k) deferral is.
    expect(plan.fields.ss_withholding!.amount).toBeCloseTo(4900 * 0.062, 2);
    expect(plan.fields.medicare_withholding!.amount).toBeCloseTo(4900 * 0.0145, 2);
  });

  it("a December paycheck past the limits is not copied blindly", () => {
    const usual = { paycheck_amount: 20000, federal_withholding: 4000, ss_withholding: 1240, medicare_withholding: 290, retirement_401k: 2500 };
    const earlier = Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, income_date: `2026-0${(i % 9) + 1}-15`, ...usual }));
    const december = { id: "dec", income_date: "2026-12-18", paycheck_amount: 20000, federal_withholding: 4000, ss_withholding: 0, medicare_withholding: 470, retirement_401k: 0 };
    const plan = planFromPreviousPaycheck({ paycheck: december, sameEmployerPaychecks: [...earlier, december] })!;
    expect(plan.grossProvenance).toBe("confirmed");
    expect(plan.fields.federal_withholding).toEqual({ amount: 4000, provenance: "confirmed" });
    expect(plan.fields.ss_withholding).toEqual({ amount: 1240, provenance: "estimate" });
    expect(plan.fields.medicare_withholding).toEqual({ amount: 290, provenance: "estimate" });
    expect(plan.fields.retirement_401k).toEqual({ amount: 2500, provenance: "estimate" });
    expect(plan.notes).toHaveLength(3);
    // An ordinary mid-year paycheck is copied exactly.
    const plain = planFromPreviousPaycheck({ paycheck: earlier[0], sameEmployerPaychecks: earlier })!;
    expect(plain.notes).toHaveLength(0);
    expect(plain.fields.ss_withholding!.provenance).toBe("confirmed");
  });
});

describe("annual continuity", () => {
  it("a recurring schedule continues into the next year on the same cadence", () => {
    const s = stream({});
    const next = generateYearScopedProjectedPaychecks([s], [], [], [], [], [], undefined, null, undefined, undefined, 2027);
    expect(next.length).toBe(payDatesInYear(s, 2027).length);
    expect(next[0].date).toBe(firstPayDateOnOrAfter(s, "2027-01-01"));
    expect(continuationForYear(s, 2027)).toBe("unchanged");
  });

  it("a change from a date ends the old schedule the day before and never precedes recorded income", () => {
    const s = stream({});
    const plan = planCompensationChange({ stream: s, effectiveDate: "2027-01-01" });
    expect(plan).toMatchObject({ ok: true, successorStartDate: "2027-01-01", endExisting: { id: "s1", end_date: "2026-12-31" }, sameCadence: true });
    const refused = planCompensationChange({ stream: s, effectiveDate: "2026-06-01", lastRecordedDate: "2026-06-05" });
    expect(refused.ok).toBe(false);
    // Old and successor schedules together still pay every date exactly once.
    const old = stream({ end_date: "2026-12-31" });
    const successor = stream({ id: "s2", start_date: "2027-01-01", paycheck_amount: 11000 });
    const y2026 = generateYearScopedProjectedPaychecks([old, successor], [], [], [], [], [], undefined, null, undefined, undefined, 2026);
    const y2027 = generateYearScopedProjectedPaychecks([old, successor], [], [], [], [], [], undefined, null, undefined, undefined, 2027);
    expect(y2026.every((p) => p.grossAmount === 10000)).toBe(true);
    expect(y2027.every((p) => p.grossAmount === 11000)).toBe(true);
    expect(y2027.length).toBe(payDatesInYear(successor, 2027).length);
  });
});

describe("rollover", () => {
  it("keeps a late-December paycheck eligible for conversion after New Year", () => {
    expect(rolloverScanStart("2027-01-05")).toBe("2026-12-05");
    expect(rolloverScanStart("2027-06-15")).toBe("2027-01-01");
  });

  it("a December paycheck moved into January shows once, in January", () => {
    const s = stream({ start_date: "2026-01-09" });
    const moved: any = { id: "o", stream_id: "s1", override_date: "2026-12-25", new_date: "2027-01-04", action: "modify",
      paycheck_amount: 10000, taxes_withheld: 2765, retirement_401k: 0, pre_tax_deductions: 0, notes: "" };
    const y2026 = generateYearScopedProjectedPaychecks([s], [], [], [moved], [], [], undefined, null, undefined, undefined, 2026);
    const y2027 = generateYearScopedProjectedPaychecks([s], [], [], [moved], [], [], undefined, null, undefined, undefined, 2027);
    expect(y2026.some((p) => p.date === "2026-12-25" || p.date === "2027-01-04")).toBe(false);
    expect(y2027.filter((p) => p.date === "2027-01-04")).toHaveLength(1);
  });
});

describe("annual financial preview", () => {
  it("totals by paycheck, month, company and year without counting employer money as take-home", () => {
    const w2 = stream({ start_date: "2027-01-01", employer_retirement_contribution: 500, retirement_401k: 500, taxes_withheld: 2765 });
    const consulting = stream({
      id: "s2", company: "Consulting", company_type: "1099", source_id: "c2", ui_income_subtype: "1099_schedule_c",
      pay_frequency: "monthly", start_date: "2027-01-15", paycheck_amount: 8000, taxes_withheld: 0,
      federal_withholding: 0, ss_withholding: 0, medicare_withholding: 0, forecast_expense_per_period: 1000,
    });
    const companies = [
      { id: "c1", name: "Hospital", companyType: "w2" },
      { id: "c2", name: "Consulting", companyType: "1099_schedule_c", defaultSetasideMethod: "flat_percentage", defaultSetasidePct: 30 },
    ];
    const paychecks = generateYearScopedProjectedPaychecks([w2, consulting], [], [], [], [], [], undefined, null, undefined, undefined, 2027)
      .map((p) => ({ ...p, matchStatus: "active" as const }));
    const preview = buildAnnualFinancialPreview({ taxYear: 2027, filingStatus: "single", paychecks, streams: [w2, consulting], companies });

    const hospital = preview.companies.find((c) => c.companyName === "Hospital")!;
    expect(hospital.paycheckCount).toBe(27);
    expect(hospital.grossCompensation).toBe(270000);
    expect(hospital.employerRetirement).toBe(13500);
    // Social Security stops at the wage base: $192,300 × 6.2%, and deposits grow by what stops.
    expect(hospital.socialSecurity).toBeCloseTo(11922.6, 2);
    const plainNet = 10000 - 2765 - 500;
    expect(hospital.expectedDeposits).toBeCloseTo(27 * plainNet + (27 * 620 - 11922.6) - 0.009 * 70000, 2);
    // Three biweekly paychecks land in January 2027 (1st, 15th, 29th).
    expect(preview.paychecks.filter((r) => r.kind === "w2" && r.month === 0)).toHaveLength(3);

    const business = preview.nonW2[0];
    expect(business).toMatchObject({ revenue: 96000, expenses: 12000, taxableProfit: 84000, plannedReserve: 28800, plannedReservePct: 30 });
    expect(preview.annual.businessRevenue).toBe(96000);
    expect(preview.annual.grossCompensation).toBe(270000);
    expect(preview.months.reduce((sum, m) => sum + m.expectedDeposits, 0)).toBeCloseTo(preview.annual.expectedDeposits, 1);
    expect(preview.anticipatedExcessSocialSecurityCredit).toBe(0);
  });
});
