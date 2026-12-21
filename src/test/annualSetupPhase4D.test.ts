import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
} from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import {
  annualSetupAssumptions, prefillAnnualSetupDraft, remainingForecastIncome, resolveSetupPaycheck, stageAnnualSetup,
  type AnnualSetupDraft, type SetupCompany,
} from "@/lib/annualSetup";
import {
  addSetupOneTimeEvent, applySetupDeferralAdjustment, changeSetupRetirementKind, removeSetupDeferralAdjustment, setSetupRetirementAmount,
  setSetupRetirementKindAmount, setSetupRetirementPercent, setSetupSourceAction, updateSetupForecastIncome, updateSetupSource, updateSetupTaxProfile,
} from "@/lib/annualSetupEdits";
import { buildSetupRetirementSummary } from "@/lib/annualSetupRetirement";
import { employeeDeferralExclusionLimits } from "@/lib/employeeDeferralExclusion";
import { readPayrollDetail } from "@/lib/payrollDetail";

const companies: SetupCompany[] = [{ id: "cA", name: "County Hospital", companyType: "w2", payFrequency: "biweekly" }];
const stream: any = {
  id: "sA", user_id: "u", organization_id: null, source_id: "cA", company: "County Hospital", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 10000, taxes_withheld: 2765, federal_withholding: 2000, state_withholding: 0, ss_withholding: 620, medicare_withholding: 145,
  retirement_401k: 1000, employer_retirement_contribution: 300, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
};
const ctx = () => ({ streams: [structuredClone(stream)], bonuses: [], companies });
const start = () => setSetupSourceAction(prefillAnnualSetupDraft({ targetYear: 2027, streams: [stream], companies, taxSettings: { filingStatus: "single" } }), "sA", "modify");
const limits = employeeDeferralExclusionLimits(2027, null);

/** The year priced exactly as the wizard pages price it. */
function year(draft: AnnualSetupDraft) {
  const staged = stageAnnualSetup(draft, ctx());
  const sc = staged.companies as any[];
  const paychecks = generateYearScopedProjectedPaychecks(
    staged.streams, staged.bonuses, [], [], [], [], employerRetirementReducesByStream(staged.streams, sc), null, undefined,
    fsaConfigsByStream(staged.streams, sc), 2027, healthcarePretaxByStream(staged.streams, sc), sc,
  );
  const preview = buildAnnualFinancialPreview({
    taxYear: 2027, filingStatus: "single" as any, paychecks, streams: staged.streams, companies: sc, incomeEntries: [], conversions: [], employeeDeferralLimit: limits,
  });
  const retirement = buildSetupRetirementSummary({ draft, staged, paychecks, preview, sharedLimit: limits, governmental457Limit: limits, effectiveFrom: "2027-01-01" });
  return { staged, preview, retirement };
}

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 16, 12)); });
afterAll(() => { vi.useRealTimers(); });

describe("Phase 4D page 3: retirement elections", () => {
  it("prefills the saved election; a percent election follows gross pay and Roth does not lower taxable wages", () => {
    const base = start().sources[0];
    expect(base.fields).toMatchObject({ retirement: 1000, employerRetirement: 300 });
    expect(resolveSetupPaycheck(base, 2027).federalTaxableWages).toBe(9000);

    const pct = setSetupRetirementPercent(changeSetupRetirementKind(base, null, "traditional_403b"), 12, 2027);
    const p = resolveSetupPaycheck(pct, 2027);
    expect(p.retirement).toBe(1200);
    expect(p.retirementKinds).toEqual({ traditional_403b: 1200 });
    expect(p.federalTaxableWages).toBe(8800);
    // Pay changed on page 2: the same election follows it, nothing is retyped.
    expect(resolveSetupPaycheck({ ...pct, grossPerPaycheck: 12000 }, 2027).retirement).toBe(1440);

    const roth = resolveSetupPaycheck(changeSetupRetirementKind(changeSetupRetirementKind(base, null, "traditional_401k"), "traditional_401k", "roth_401k"), 2027);
    expect(roth.retirement).toBe(1000);
    expect(roth.federalTaxableWages).toBe(10000);
    expect(roth.net).toBe(resolveSetupPaycheck(base, 2027).net);
  });

  it("shows the governmental 457(b) limit apart from the shared limit, each with its own excess, and caps nothing", () => {
    let draft = updateSetupSource(start(), "sA", (s) => setSetupRetirementKindAmount(setSetupRetirementKindAmount({ ...s, retirementKinds: {} }, "traditional_403b", 1200), "gov_457b", 1100));
    const { staged, retirement } = year(draft);
    const next = staged.plan.new_streams[0];
    // The election is saved as entered: $2,300 each paycheck, classified by plan.
    expect(next.fields.retirement_401k).toBe(2300);
    expect(readPayrollDetail(String(next.fields.notes)).ret).toEqual({ traditional_403b: 1200, gov_457b: 1100 });

    const me = retirement.people.find((p) => p.taxpayer === "primary")!;
    expect(me.shared).toMatchObject({ limit: limits.primary, projected: 31200, remaining: 0, excess: 31200 - limits.primary });
    expect(me.governmental457).toMatchObject({ limit: limits.primary, projected: 28600, remaining: 0, excess: 28600 - limits.primary });
    expect(me.employerContributions).toBe(7800);
    expect(retirement.bySource.sA).toMatchObject({ paychecks: 26, employee: 59800, employer: 7800 });

    // Lowering only the 457(b) clears its warning and leaves the shared one.
    draft = updateSetupSource(draft, "sA", (s) => setSetupRetirementKindAmount(s, "gov_457b", 500));
    const lower = year(draft).retirement.people[0];
    expect(lower.governmental457).toMatchObject({ projected: 13000, excess: 0, remaining: limits.primary - 13000 });
    expect(lower.shared.excess).toBe(31200 - limits.primary);
  });

  it("applies the existing suggestion as a dated change to future draft paychecks only", () => {
    const draft = updateSetupSource(start(), "sA", (s) => setSetupRetirementAmount(s, 1200));
    const before = year(draft);
    expect(before.retirement.recommendations).toHaveLength(1);
    const rec = before.retirement.recommendations[0];
    expect(rec.projectedExcess).toBe(31200 - limits.primary);
    expect(rec.sourceKeysByEmployer[rec.employers[0].employerKey]).toEqual(["sA"]);

    // Nothing changes until it is applied.
    expect(before.staged.plan.new_streams).toHaveLength(1);
    const applied = applySetupDeferralAdjustment(draft, "sA", "2027-07-01", 700);
    const after = year(applied);
    expect(after.staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
    expect(after.staged.plan.new_streams.map((s) => s.fields.retirement_401k)).toEqual([1200, 700]);
    expect(after.staged.streams.find((s) => s.id === "sA")).toMatchObject({ retirement_401k: 1000 });
    const me = after.retirement.people[0];
    expect(me.shared.projected).toBeLessThan(31200);
    expect(after.preview.annual.employeeRetirement).toBe(me.shared.projected);
    expect(after.preview.annual.expectedDeposits).toBeGreaterThan(before.preview.annual.expectedDeposits);

    // The suggestion from January 1 brings the year to the limit, never above it.
    const full = year(applySetupDeferralAdjustment(draft, "sA", rec.effectiveFrom, rec.employers[0].suggestedPerPaycheck));
    expect(full.retirement.people[0].shared.excess).toBe(0);
    expect(full.retirement.recommendations).toEqual([]);
    expect(removeSetupDeferralAdjustment(applied, "sA").deferralAdjustments).toEqual([]);
  });
});

describe("Phase 4D page 4: tax profile and anticipated income", () => {
  it("edits stay in the draft; recurring income and one-time events are kept apart from recorded income", () => {
    const saved = { filingStatus: "single", qualifyingChildrenCount: 1, stateOfResidence: "WA", priorYearTaxInputs: { "2027": { priorYearTax: 80000, priorYearAgi: 400000, basis: "final" } } };
    const snapshot = structuredClone(saved);
    let draft = prefillAnnualSetupDraft({ targetYear: 2027, streams: [stream], companies, taxSettings: saved });
    expect(draft.taxProfile).toMatchObject({ filingStatus: "single", qualifyingChildrenCount: 1, stateOfResidence: "WA", priorYearTax: 80000, priorYearAgi: 400000, priorYearBasis: "final" });

    draft = updateSetupTaxProfile(draft, { filingStatus: "married_filing_jointly", qualifyingChildrenCount: 2, priorYearTax: 90000, priorYearBasis: "estimated" });
    draft = updateSetupForecastIncome(draft, { interest: 2000, ordinaryDividends: 1000, qualifiedDividends: 3000, shortTermGains: 500, longTermGains: 10000, otherIncome: 1200 });
    draft = addSetupOneTimeEvent(draft, { label: "Property sale", date: "2027-06-15", amount: 50000, treatment: "long_term" });
    draft = addSetupOneTimeEvent(draft, { label: "Consulting fee", date: "2027-09-01", amount: 4000, treatment: "ordinary" });
    expect(saved).toEqual(snapshot);
    expect(draft.taxProfile).toMatchObject({ filingStatus: "married_filing_jointly", qualifyingChildrenCount: 2, priorYearTax: 90000, priorYearAgi: 400000, priorYearBasis: "estimated" });
    expect(stageAnnualSetup(draft, ctx()).plan.prior_year_tax_input).toEqual({ priorYearTax: 90000, priorYearAgi: 400000, basis: "estimated" });

    const { forecastIncome } = annualSetupAssumptions(draft);
    const ahead = remainingForecastIncome({ forecast: forecastIncome, taxYear: 2027, today: "2026-12-16" });
    expect(ahead).toMatchObject({ ordinaryInvestment: 3500, preferentialInvestment: 63000, otherIncome: 5200 });
    // Recorded investment income replaces the forecast dollar for dollar; a past one-time event drops out.
    const later = remainingForecastIncome({ forecast: forecastIncome, taxYear: 2027, today: "2027-06-30", recordedOrdinaryInvestment: 3000, recordedPreferentialInvestment: 63000 });
    expect(later.ordinaryInvestment).toBe(500);
    expect(later.preferentialInvestment).toBe(0);
  });
});
