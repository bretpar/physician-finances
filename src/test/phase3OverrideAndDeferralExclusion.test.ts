/**
 * Phase 3 — final tax and payroll override corrections.
 *   1. Employee deferrals above a person's annual limit do not reduce taxable income.
 *   2. Social Security and Medicare overrides on one paycheck are independent.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { generateYearScopedProjectedPaychecks, type ProjectedPaycheck } from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import { buildOccurrenceLedgerFields } from "@/lib/plannerOccurrenceLedger";
import { hydrateOverridePayrollTax, finalizeOverridePayrollTax } from "@/lib/plannerPayrollOverride";
import { computeEmployeeDeferralExclusion, employeeDeferralExclusionLimits, emptyDeferrals } from "@/lib/employeeDeferralExclusion";
import { computeUnifiedTaxEstimate, type UnifiedTaxInput } from "@/lib/taxCalculationService";
import { buildOverrideFinancials, withholdingDetailFields } from "@/pages/ProjectedIncome";
import { automaticPayrollParts, payrollTaxpayerOfKey } from "../../supabase/functions/_shared/payrollTaxCore";
import { applyPayrollTax, resolveOccurrence } from "../../supabase/functions/planner-convert-daily/calc";

const stream = (over: Record<string, unknown>): any => ({
  id: "s1", user_id: "u", organization_id: null, company: "Hospital", company_type: "w2",
  pay_frequency: "monthly", custom_interval_days: null, start_date: "2027-01-15", end_date: null,
  paycheck_amount: 0, taxes_withheld: 0, retirement_401k: 0, employer_retirement_contribution: 0,
  pre_tax_deductions: 0, is_active: true, include_in_tax: true, source_id: "c1", ui_income_subtype: "w2_user",
  federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0,
  healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0, notes: "",
  forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: "", updated_at: "",
  ...over,
});
const w2 = (over: Record<string, unknown>, gross: number, federal: number): any => {
  const ss = Math.round(gross * 6.2) / 100;
  const medicare = Math.round(gross * 1.45) / 100;
  return stream({
    paycheck_amount: gross, federal_withholding: federal, ss_withholding: ss, medicare_withholding: medicare,
    taxes_withheld: Math.round((federal + ss + medicare) * 100) / 100, ...over,
  });
};
const generate = (streams: any[], opts: { entries?: any[]; overrides?: any[]; companies?: any[] } = {}) =>
  generateYearScopedProjectedPaychecks(streams, [], opts.entries ?? [], opts.overrides ?? [], [], [], undefined, null, undefined, undefined, 2027, undefined, opts.companies);
const sum = (rows: any[], f: (r: any) => number) => Math.round(rows.reduce((s, r) => s + f(r), 0) * 100) / 100;

/* ── 1. Excess employee deferrals stay in taxable income ─────────────── */
describe("employee deferrals above the annual limit — $360,000 wages, $30,000 deferred, 2027", () => {
  beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2027, 0, 2, 12)); });
  afterAll(() => { vi.useRealTimers(); });

  const a = w2({ id: "a", company: "Employer A", source_id: "ca", retirement_401k: 1500, employer_retirement_contribution: 300 }, 18000, 3000);
  const b = w2({ id: "b", company: "Employer B", source_id: "cb", start_date: "2027-01-20", retirement_401k: 1000, employer_retirement_contribution: 200 }, 12000, 2000);
  const companies = [{ id: "ca", name: "Employer A", companyType: "w2" }, { id: "cb", name: "Employer B", companyType: "w2" }];
  const limit = () => employeeDeferralExclusionLimits(2027, null);

  // Same grouping the tax estimate uses: each planned paycheck's own taxpayer.
  const plannedByTaxpayer = (rows: ProjectedPaycheck[]) => {
    const out = emptyDeferrals();
    for (const p of rows) out[payrollTaxpayerOfKey(p.payrollTax!.employerKey)] += Number(p.retirement401k) || 0;
    return out;
  };
  const taxInput = (over: Partial<UnifiedTaxInput>): UnifiedTaxInput => ({
    businessIncome: 0, seEligibleBusinessIncome: 0, businessW2: 0, businessFederalWithheld: 0, businessStateWithheld: 0,
    businessPreTax: 0, businessRetirement: 0, ownerHealthcare: 0, businessStateEligibleGross: 0, businessStateEligibleExpenses: 0,
    businessStateEligibleMileage: 0, businessStateEligibleOwnerAdjustments: 0, personalIncome: 0, personalW2: 0, personalNonW2Income: 0,
    personalFederalWithheld: 0, personalStateWithheld: 0, personalPreTax: 0, personalRetirement: 0, netStockGain: 0, businessExpenses: 0,
    mileageDeduction: 0, annualizedRetirement: 0, txActualWithholding: 0, actualEstimatedPaymentsMade: 0, taxSavingsSetAside: 0,
    remainingPayPeriods: 12, projectedW2Income: 0, projectedSEIncome: 0, projectedOtherIncome: 0, projectedFederalWithheld: 0,
    projectedStateWithheld: 0, projectedPreTax: 0, projectedRetirement: 0, projectedHealthInsuranceDeduction: 0,
    filingStatus: "single", lastYearTax: 0, ssWageCap: 192300, taxYear: 2027, includeProjectedIncome: true,
    ...over,
  } as UnifiedTaxInput);
  const forecast = (streams: any[]) => {
    const paychecks = generate(streams, { companies });
    const preview = buildAnnualFinancialPreview({ taxYear: 2027, filingStatus: "single", paychecks, streams, companies, includeStatuses: ["active", "past_due"] });
    const exclusion = computeEmployeeDeferralExclusion({ limit: limit(), confirmed: emptyDeferrals(), planned: plannedByTaxpayer(paychecks) });
    const estimate = computeUnifiedTaxEstimate(taxInput({
      projectedW2Income: sum(paychecks, (r) => r.grossAmount),
      projectedRetirement: sum(paychecks, (r) => r.retirement401k) - exclusion.plannedExcess,
    }));
    return { paychecks, preview, exclusion, estimate };
  };

  it("excludes only $25,500 from taxable income: $317,900 taxable, $79,021.50 federal income tax", () => {
    const { paychecks, exclusion, estimate } = forecast([a, b]);
    expect(sum(paychecks, (r) => r.grossAmount)).toBe(360000);
    expect(exclusion.plannedExcluded).toBe(25500);
    expect(exclusion.excess).toBe(4500);
    expect(estimate.debug.totalTaxableIncome).toBe(317900);
    expect(estimate.debug.federalIncomeTax).toBe(79021.5);
  });

  it("the uncapped exclusion was the defect: $313,400 and $77,446.50", () => {
    const wrong = computeUnifiedTaxEstimate(taxInput({ projectedW2Income: 360000, projectedRetirement: 30000 }));
    expect(wrong.debug.totalTaxableIncome).toBe(313400);
    expect(wrong.debug.federalIncomeTax).toBe(77446.5);
  });

  it("keeps the full $30,000 of payroll deductions, the $4,500 warning and the $6,000 employer money", () => {
    const { paychecks, preview } = forecast([a, b]);
    const me = preview.payrollTax.taxpayers[0];
    expect(sum(paychecks, (r) => r.retirement401k)).toBe(30000);
    expect(preview.annual.employeeRetirement).toBe(30000);
    expect(preview.annual.expectedDeposits).toBe(sum(paychecks, (r) => r.netAmount));
    expect(me.employeeDeferralsOverLimit).toBe(4500);
    expect(me.employerContributions).toBe(6000);
    // A converted paycheck still saves the elected amount.
    expect(buildOccurrenceLedgerFields(paychecks.find((r) => r.streamId === "a" && r.date === "2027-12-15") as any).retirement_401k).toBe(1500);
  });

  it("after the July adjustment is confirmed: $25,500 deducted, same taxable income and tax, $4,500 less payroll deduction", () => {
    const change = (s: any, id: string, deferral: number) => [
      { ...s, end_date: "2027-06-30" },
      { ...s, id, start_date: s.start_date.replace("-01-", "-07-"), retirement_401k: deferral },
    ];
    const before = forecast([a, b]);
    const after = forecast([...change(a, "a2", 1050), ...change(b, "b2", 700)]);
    expect(sum(after.paychecks, (r) => r.retirement401k)).toBe(25500);
    expect(after.exclusion.excess).toBe(0);
    expect(after.preview.payrollTax.taxpayers[0].employeeDeferralsOverLimit).toBe(0);
    expect(after.preview.payrollTax.taxpayers[0].employerContributions).toBe(6000);
    expect(after.estimate.debug.totalTaxableIncome).toBe(317900);
    expect(after.estimate.debug.federalIncomeTax).toBe(79021.5);
    expect(after.preview.annual.expectedDeposits).toBe(Math.round((before.preview.annual.expectedDeposits + 4500) * 100) / 100);
  });

  it("Actual Only uses confirmed deferrals; Full Year fills the remaining room with planned ones", () => {
    const confirmed = { primary: 20000, spouse: 0 };
    const actualOnly = computeEmployeeDeferralExclusion({ limit: limit(), confirmed });
    expect(actualOnly).toMatchObject({ confirmedExcluded: 20000, plannedExcluded: 0, excess: 0 });
    const fullYear = computeEmployeeDeferralExclusion({ limit: limit(), confirmed, planned: { primary: 10000, spouse: 0 } });
    expect(fullYear).toMatchObject({ confirmedExcluded: 20000, plannedExcluded: 5500, confirmedExcess: 0, plannedExcess: 4500, excess: 4500 });
    // Confirmed paychecks already past the limit: recorded amounts stay, only the exclusion stops.
    const over = computeEmployeeDeferralExclusion({ limit: limit(), confirmed: { primary: 27000, spouse: 0 }, planned: { primary: 3000, spouse: 0 } });
    expect(over).toMatchObject({ confirmedExcluded: 25500, confirmedExcess: 1500, plannedExcluded: 0, plannedExcess: 3000, excess: 4500 });
    expect(over.confirmed.primary).toBe(27000);
  });

  it("each spouse has an own limit, the primary taxpayer's catch-up applies, and outside deferrals share the room", () => {
    const spouses = computeEmployeeDeferralExclusion({ limit: limit(), confirmed: emptyDeferrals(), planned: { primary: 30000, spouse: 20000 } });
    expect(spouses.plannedExcluded).toBe(45500);
    expect(spouses.excessByTaxpayer).toEqual({ primary: 4500, spouse: 0 });
    const older = employeeDeferralExclusionLimits(2027, "1970-03-01");
    expect(older.primary).toBeGreaterThan(25500);
    expect(older.spouse).toBe(25500);
    expect(computeEmployeeDeferralExclusion({ limit: older, confirmed: emptyDeferrals(), planned: { primary: 30000, spouse: 0 } }).plannedExcluded).toBe(Math.min(30000, older.primary));
    const shared = computeEmployeeDeferralExclusion({ limit: limit(), confirmed: { primary: 20000, spouse: 0 }, standalone: { primary: 8000, spouse: 0 } });
    expect(shared).toMatchObject({ confirmedExcluded: 20000, standaloneExcluded: 5500, standaloneExcess: 2500 });
  });
});

/* ── 2. Independent Social Security and Medicare overrides ───────────── */
describe("one paycheck: Social Security and Medicare overrides are independent", () => {
  beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2027, 10, 20, 12)); });
  afterAll(() => { vi.useRealTimers(); });

  // $180,000 already recorded; $10,000 paychecks on Dec 3, 17 and 31.
  const s = w2({ id: "h", pay_frequency: "biweekly", start_date: "2027-12-03" }, 10000, 2000);
  const entries = [{
    id: "e1", income_date: "2027-10-01", company: "Hospital", source_id: "c1", paycheck_amount: 180000, income_type: "w2",
    status: "received", ss_withholding: 11160,
  }];
  const last = () => generate([s], { entries }).find((r) => r.date === "2027-12-31")!;
  const form = (entry: ProjectedPaycheck, hydrated: ReturnType<typeof hydrateOverridePayrollTax>, over: Record<string, string> = {}) => ({
    detailed: false, tax_classified: true, taxes_withheld: String(entry.taxesWithheld), retirement_401k: "0",
    employer_retirement_contribution: "", pre_tax_deductions: "0", federal_withholding: String(entry.federalWithholding),
    ss_withholding: hydrated.ss_withholding, medicare_withholding: hydrated.medicare_withholding, state_withholding: "",
    healthcare_deduction: "", hsa_contribution: "", additional_tax_reserve: "", ...over,
  });
  const save = (entry: ProjectedPaycheck, over: Record<string, string>, notes = "Holiday schedule") => {
    const hydrated = hydrateOverridePayrollTax(entry);
    const saved = finalizeOverridePayrollTax({ entry, hydrated, financials: buildOverrideFinancials(form(entry, hydrated, over)), grossAmount: 10000, notes });
    const override = { id: "o1", stream_id: "h", override_date: entry.date, new_date: null, action: "modify", paycheck_amount: 10000, ...saved.financials, notes: saved.notes };
    const edited = generate([s], { entries, overrides: [override] }).find((r) => r.date === "2027-12-31")!;
    return { saved, override, edited };
  };
  const lines = (e: ProjectedPaycheck) => Object.fromEntries(withholdingDetailFields(e).map((f) => [f.label, f.value]));
  const job = (override: any) =>
    applyPayrollTax({ ...resolveOccurrence(s, override, "2027-12-31"), type: "paycheck" } as any, { w2: true, baseline: { actualWages: 200000, actualSocialSecurityWithheld: 11922.6 } }) as any;

  it("before any override: $2,000 + $0 + $145 + $90 = $2,235, net $7,765", () => {
    const e = last();
    expect([e.federalWithholding, e.ssWithholding, e.medicareWithholding, e.payrollTax?.additionalMedicare]).toEqual([2000, 0, 235, 90]);
    expect(e.taxesWithheld).toBe(2235);
    expect(e.netAmount).toBe(7765);
  });

  it("a Social Security-only override keeps Medicare automatic with its $90 Additional Medicare", () => {
    const { saved, override, edited } = save(last(), { ss_withholding: "100" });
    expect(saved).toMatchObject({ socialSecurityAutomatic: false, medicareAutomatic: true });
    expect(automaticPayrollParts(override.notes)).toEqual({ socialSecurity: false, medicare: true });
    expect(edited.ssWithholding).toBe(100);
    expect(edited.medicareWithholding).toBe(235);
    expect(edited.payrollTax).toMatchObject({ socialSecurityFixed: true, medicareFixed: false, additionalMedicare: 90 });
    expect(edited.taxesWithheld).toBe(2335);
    expect(edited.netAmount).toBe(7665);
    expect(lines(edited)).toMatchObject({
      "− Federal income tax": "$2,000.00", "− Social Security": "$100.00", "− Medicare": "$145.00",
      "− Additional Medicare (0.9%)": "$90.00", "Total withholding": "$2,335.00",
    });
  });

  it("a Medicare-only override keeps Social Security on the employer's annual limit", () => {
    const { saved, override, edited } = save(last(), { medicare_withholding: "150" });
    expect(saved).toMatchObject({ socialSecurityAutomatic: true, medicareAutomatic: false });
    expect(automaticPayrollParts(override.notes)).toEqual({ socialSecurity: true, medicare: false });
    expect(override.ss_withholding).toBe(620); // the schedule's own amount; the limit is re-applied
    expect(edited.ssWithholding).toBe(0);
    expect(edited.payrollTax).toMatchObject({ socialSecurityFixed: false, medicareFixed: true, socialSecurityCeilingApplied: true });
    expect(edited.medicareWithholding).toBe(150);
    expect(edited.taxesWithheld).toBe(2150);
    expect(edited.netAmount).toBe(7850);
  });

  it("a notes-only edit keeps both automatic, and changing both makes both manual", () => {
    const notesOnly = save(last(), {});
    expect(automaticPayrollParts(notesOnly.override.notes)).toEqual({ socialSecurity: true, medicare: true });
    expect([notesOnly.edited.ssWithholding, notesOnly.edited.medicareWithholding, notesOnly.edited.taxesWithheld, notesOnly.edited.netAmount]).toEqual([0, 235, 2235, 7765]);
    const both = save(last(), { ss_withholding: "100", medicare_withholding: "150" });
    expect(automaticPayrollParts(both.override.notes)).toEqual({ socialSecurity: false, medicare: false });
    expect(both.edited.payrollTax).toMatchObject({ fixed: true, additionalMedicare: 0 });
    expect([both.edited.ssWithholding, both.edited.medicareWithholding, both.edited.taxesWithheld]).toEqual([100, 150, 2250]);
  });

  it("an earlier saved manual edit (no marker) stays exactly as saved", () => {
    const legacy = { id: "o1", stream_id: "h", override_date: "2027-12-31", new_date: null, action: "modify", paycheck_amount: 10000,
      federal_withholding: 2000, ss_withholding: 620, medicare_withholding: 145, taxes_withheld: 2765, notes: "Typed in last month" };
    const edited = generate([s], { entries, overrides: [legacy] }).find((r) => r.date === "2027-12-31")!;
    expect([edited.ssWithholding, edited.medicareWithholding, edited.taxesWithheld]).toEqual([620, 145, 2765]);
    expect(edited.payrollTax).toMatchObject({ fixed: true, socialSecurityFixed: true, medicareFixed: true });
    const priced = job(legacy);
    expect([priced.ssWithholding, priced.medicareWithholding, priced.taxesWithheld]).toEqual([620, 145, 2765]);
  });

  it("re-opening a Social Security override and saving again keeps the split", () => {
    const first = save(last(), { ss_withholding: "100" });
    const hydrated = hydrateOverridePayrollTax(first.edited);
    expect(hydrated).toMatchObject({ ss_withholding: "100", medicare_withholding: "235", socialSecurityAutomatic: false, medicareAutomatic: true });
    const again = finalizeOverridePayrollTax({
      entry: first.edited, hydrated, financials: buildOverrideFinancials(form(first.edited, hydrated)), grossAmount: 10000, notes: "Second edit",
    });
    expect(automaticPayrollParts(again.notes)).toEqual({ socialSecurity: false, medicare: true });
    expect(again.financials).toMatchObject({ ss_withholding: 100, medicare_withholding: 145, taxes_withheld: 2245 });
  });

  it("Planner, annual preview, manual conversion and the scheduled job agree", () => {
    for (const over of [{ ss_withholding: "100" }, { medicare_withholding: "150" }, {}]) {
      const { override, edited } = save(last(), over);
      const priced = job(override);
      expect([priced.ssWithholding, priced.medicareWithholding, priced.taxesWithheld]).toEqual([edited.ssWithholding, edited.medicareWithholding, edited.taxesWithheld]);
      const ledger = buildOccurrenceLedgerFields(edited as any);
      expect([ledger.ss_withholding, ledger.medicare_withholding, ledger.deposited_amount]).toEqual([edited.ssWithholding, edited.medicareWithholding, edited.netAmount]);
      const rows = generate([s], { entries, overrides: [override] });
      const preview = buildAnnualFinancialPreview({ taxYear: 2027, filingStatus: "single", paychecks: rows, streams: [s], companies: [{ id: "c1", name: "Hospital", companyType: "w2" }], includeStatuses: ["active", "past_due"] });
      expect(preview.paychecks.find((r) => r.date === "2027-12-31")!.expectedDeposits).toBe(edited.netAmount);
    }
  });
});
