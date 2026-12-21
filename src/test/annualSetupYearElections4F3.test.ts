/**
 * Phase 4F.3: year-specific tax settings and employer elections. A 2027 plan
 * approved in December 2026 leaves 2026 as it is; January 2027 follows it.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
} from "@/hooks/useProjectedIncome";
import {
  annualSetupAssumptions, applyAnnualTaxProfile, prefillAnnualSetupDraft, rebaseDraftAfterActivation, stageAnnualSetup,
  type AnnualSetupDraft, type SetupCompany,
} from "@/lib/annualSetup";
import { updateSetupSource } from "@/lib/annualSetupEdits";
import { approvedAssumptionsForYear, plannedPaymentsCreateNoRecords, prepareAnnualSetupApproval } from "@/lib/annualSetupApproval";
import { applyActivationPlanToCompanies, applyActivationPlanToPlanner } from "@/lib/annualSetupPlannerTransfer";
import { ANNUAL_ELECTIONS_KEY, companiesForTaxYear, companyForTaxYear, dropElectionFields } from "@/lib/companyYearElections";
import { readW4Elections, W4_ELECTIONS_KEY } from "@/lib/federalWithholdingEstimate";

const DECEMBER = "2026-12-18";
const savedW4 = { filingStatus: "single", step2Checked: false, step3Credits: 0, step4aOtherIncome: 0, step4bDeductions: 0 };
const company: SetupCompany = {
  id: "cA", name: "Hospital A", companyType: "w2", payFrequency: "biweekly", employeeRole: "primary", currentExtraW4Withholding: 100,
  advancedFieldVisibility: { [W4_ELECTIONS_KEY]: savedW4 },
};
const hospital: any = {
  id: "sA", user_id: "u", organization_id: null, source_id: "cA", company: "Hospital A", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 20000, taxes_withheld: 6530, federal_withholding: 5000, state_withholding: 0, ss_withholding: 1240, medicare_withholding: 290,
  retirement_401k: 900, employer_retirement_contribution: 500, pre_tax_deductions: 0, healthcare_deduction: 200, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
};
const taxSettings = { filingStatus: "single", qualifyingChildrenCount: 0, otherDependentsCount: 0, deductionType: "standard" };

function draft2027(): AnnualSetupDraft {
  let draft = prefillAnnualSetupDraft({ targetYear: 2027, streams: [hospital], companies: [company], taxSettings });
  draft = updateSetupSource(draft, draft.sources[0].key, (s) => ({
    ...s, action: "modify" as const, effectiveDate: "2027-01-01", grossPerPaycheck: 22000,
    taxpayer: "spouse" as const, step4cExtra: 250, w4: { ...s.w4, filingStatus: "married_filing_jointly" as const, step3Credits: 4000 },
    // Federal withholding is estimated from the Form W-4 entries, not typed in.
    fields: { ...s.fields, federal: { mode: "auto" as const, amount: 0 } },
  }));
  return {
    ...draft,
    taxProfile: { ...draft.taxProfile, filingStatus: "married_filing_jointly", qualifyingChildrenCount: 2, deductionType: "itemized", itemizedDeductionAmount: 41000, priorYearTax: 88000, priorYearAgi: 510000, priorYearBasis: "estimated" },
    forecastIncome: { ...draft.forecastIncome, interest: 5000 },
    plannedPayments: [{ id: "pp1", date: "2027-04-15", amount: 6000 } as any],
  };
}
const paychecksOf = (streams: any[], sc: any[], year: number) =>
  generateYearScopedProjectedPaychecks(
    streams, [], [], [], [], [], employerRetirementReducesByStream(streams, sc), null, undefined,
    fsaConfigsByStream(streams, sc), year, healthcarePretaxByStream(streams, sc), sc,
  );
const figures = (list: any[]) => list.map((p) => [p.streamId, p.date, p.grossAmount, p.taxesWithheld, p.federalWithholding, p.ssWithholding, p.medicareWithholding, p.netAmount, p.payrollTax?.employerKey]);

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 18, 12)); });
afterAll(() => { vi.useRealTimers(); });

describe("Phase 4F.3: a 2027 plan approved in December 2026", () => {
  const draft = draft2027();
  const staged = stageAnnualSetup(draft, { streams: [structuredClone(hospital)], bonuses: [], companies: [company], today: DECEMBER });
  const key = draft.sources[0].key;
  // What the saved records look like after approval.
  const approvedCompanies = applyActivationPlanToCompanies(staged.plan, [company]);
  const approvedPlanner = applyActivationPlanToPlanner(staged.plan, { streams: [structuredClone(hospital)], bonuses: [] });
  const approved = approvedCompanies[0];

  it("saves the elections for 2027 and leaves the employer's own values untouched", () => {
    const meta = staged.plan.company_meta.find((m) => m.id === "cA")!;
    expect(meta.employee_role).toBeUndefined();
    expect(meta.current_extra_w4_withholding).toBeUndefined();
    expect(meta.patch[W4_ELECTIONS_KEY]).toBeUndefined();
    expect((meta.patch[ANNUAL_ELECTIONS_KEY] as any)["2027"]).toMatchObject({
      effectiveFrom: "2027-01-01", employeeRole: "spouse", extraW4: 250, w4: { filingStatus: "married_filing_jointly", step3Credits: 4000 },
    });
    expect(approved.employeeRole).toBe("primary");
    expect(approved.currentExtraW4Withholding).toBe(100);
    expect(readW4Elections(approved.advancedFieldVisibility)).toMatchObject(savedW4);
  });

  it("2026: employer attribution, withholding entries and every paycheck are unchanged", () => {
    const in2026 = companyForTaxYear(approved, 2026);
    expect(in2026.employeeRole).toBe("primary");
    expect(in2026.currentExtraW4Withholding).toBe(100);
    expect(readW4Elections(in2026.advancedFieldVisibility)).toMatchObject(savedW4);
    const before = paychecksOf([hospital], [company], 2026);
    const after = paychecksOf(approvedPlanner.streams, approvedCompanies, 2026);
    expect(before.length).toBeGreaterThan(20);
    expect(figures(after)).toEqual(figures(before));
    expect(new Set(after.map((p: any) => p.payrollTax?.employerKey)).size).toBe(1);
    expect(String(after[0].payrollTax?.employerKey)).not.toContain("spouse");
  });

  it("2026: the tax profile, anticipated income and safe-harbor figures of the 2027 plan are not used", () => {
    const row = { target_year: 2027, status: "active", active_inputs: rebaseDraftAfterActivation(draft, staged, () => "x") };
    expect(approvedAssumptionsForYear(row, 2026)).toBeNull();
    expect(approvedAssumptionsForYear({ ...row, status: "draft" }, 2027)).toBeNull();
    const rates = { filingStatus: "single", qualifyingChildrenCount: 0, otherDependentsCount: 0, deductionType: "standard", itemizedDeductionAmount: 0, stateOfResidence: "WA" };
    expect(applyAnnualTaxProfile(rates, approvedAssumptionsForYear(row, 2026)?.taxProfile)).toBe(rates);
    // Safe-harbor figures are filed under the plan's own year by the activation function.
    expect(staged.plan.prior_year_tax_input).toEqual({ priorYearTax: 88000, priorYearAgi: 510000, basis: "estimated" });
    const sql = readFileSync("supabase/pending-migrations/0012_annual_financial_setup.sql", "utf8");
    expect(sql).toContain("jsonb_build_object(_setup.target_year::text, _plan->'prior_year_tax_input')");
  });

  it("2027: the approved filing status, dependents, deduction and anticipated income apply", () => {
    const row = { target_year: 2027, status: "active", active_inputs: rebaseDraftAfterActivation(draft, staged, () => "x") };
    const assumptions = approvedAssumptionsForYear(row, 2027)!;
    expect(assumptions).toEqual(annualSetupAssumptions(draft));
    const rates = applyAnnualTaxProfile({ filingStatus: "single", qualifyingChildrenCount: 0, otherDependentsCount: 0, deductionType: "standard", itemizedDeductionAmount: 0, stateOfResidence: "WA" }, assumptions.taxProfile);
    expect(rates).toMatchObject({ filingStatus: "married_filing_jointly", qualifyingChildrenCount: 2, deductionType: "itemized", itemizedDeductionAmount: 41000 });
    expect(assumptions.forecastIncome.interest).toBe(5000);
  });

  it("January 2027: paychecks follow the approved W-4 entries, extra withholding and taxpayer", () => {
    const in2027 = companiesForTaxYear(approvedCompanies, 2027)[0];
    expect(in2027.employeeRole).toBe("spouse");
    expect(in2027.currentExtraW4Withholding).toBe(250);
    expect(readW4Elections(in2027.advancedFieldVisibility)).toMatchObject({ filingStatus: "married_filing_jointly", step3Credits: 4000 });

    const january = paychecksOf(approvedPlanner.streams, approvedCompanies, 2027).filter((p: any) => p.date.startsWith("2027-01") && p.type === "paycheck");
    expect(january.map((p: any) => p.date)).toEqual(["2027-01-08", "2027-01-22"]);
    const planned = staged.paychecks[key];
    for (const p of january as any[]) {
      expect(p.grossAmount).toBe(22000);
      expect(p.federalWithholding).toBe(planned.federal);
      expect(String(p.payrollTax?.employerKey)).toContain("spouse");
    }
    // The same pay with the saved 2026 entries withholds a different amount: the approved entries are what January uses.
    const unchangedEntries = updateSetupSource(draft, key, (s) => ({ ...s, taxpayer: "primary" as const, step4cExtra: 100, w4: savedW4 as any }));
    const other = stageAnnualSetup(unchangedEntries, { streams: [structuredClone(hospital)], bonuses: [], companies: [company], today: DECEMBER });
    expect(other.paychecks[key].federal).not.toBe(planned.federal);
    // The new schedule is the spouse's from its first pay date; the 2026 schedule keeps its own.
    expect(approvedPlanner.streams.find((s) => s.id === staged.streamIdBySource[key])!.ui_income_subtype).toBe("w2_partner");
    expect(approvedPlanner.streams.find((s) => s.id === "sA")!.ui_income_subtype).toBe("w2_user");
  });

  it("planned estimated payments stay projections: no payment record is created", () => {
    expect(plannedPaymentsCreateNoRecords(staged.plan)).toBe(true);
    expect(JSON.stringify(staged.plan)).not.toContain("pp1");
    expect(rebaseDraftAfterActivation(draft, staged, () => "x").plannedPayments).toEqual(draft.plannedPayments);
    expect(readFileSync("supabase/pending-migrations/0012_annual_financial_setup.sql", "utf8")).not.toMatch(/tax_payments|tax_savings|income_entries/);
  });

  it("approval preparation accepts the dated plan and stays switched off", () => {
    const record = { id: "setup-0001", target_year: 2027, status: "draft" as const, revision: 3, draft_inputs: JSON.parse(JSON.stringify(draft)) };
    const p = prepareAnnualSetupApproval({ record, reviewedRevision: 3, draft, staged, baseline: { version: 1 }, savedStreams: [hospital], today: DECEMBER });
    expect(p.blockers).toEqual([]);
    expect(p.canActivate).toBe(false);
  });

  it("reopening the 2027 setup after approval starts from the approved elections", () => {
    const again = prefillAnnualSetupDraft({ targetYear: 2027, streams: approvedPlanner.streams, companies: approvedCompanies, taxSettings });
    const source = again.sources.find((s) => s.streamId === staged.streamIdBySource[key])!;
    expect(source).toMatchObject({ taxpayer: "spouse", step4cExtra: 250 });
    expect(source.w4).toMatchObject({ filingStatus: "married_filing_jointly", step3Credits: 4000 });
  });
});

describe("Phase 4F.3: election timing", () => {
  it("a plan approved during its own year saves its W-4 values for that year only", () => {
    const draft = draft2027();
    const staged = stageAnnualSetup(draft, { streams: [structuredClone(hospital)], bonuses: [], companies: [company], today: "2027-02-01" });
    const meta = staged.plan.company_meta.find((m) => m.id === "cA")!;
    // Who works the job is saved for 2027 only: the employer's own setting (what earlier years read) is not rewritten.
    expect(meta.employee_role).toBeUndefined();
    expect((meta.patch[ANNUAL_ELECTIONS_KEY] as any)["2027"]).toMatchObject({ employeeRole: "spouse" });
    // The employer's own Form W-4 entries and Step 4(c) amount (what earlier years read) are not rewritten.
    expect(meta.current_extra_w4_withholding).toBeUndefined();
    expect(meta.patch[W4_ELECTIONS_KEY]).toBeUndefined();
    expect((meta.patch[ANNUAL_ELECTIONS_KEY] as any)["2027"]).toMatchObject({ extraW4: 250, w4: { filingStatus: "married_filing_jointly" } });
    const [after] = applyActivationPlanToCompanies(staged.plan, [company]);
    expect(companyForTaxYear(after, 2027).currentExtraW4Withholding).toBe(250);
    expect(companyForTaxYear(after, 2026).currentExtraW4Withholding).toBe(100);
    expect(readW4Elections(companyForTaxYear(after, 2026).advancedFieldVisibility)).toMatchObject(savedW4);
  });

  it("a direct change after the election began replaces it, and a later year's election is kept", () => {
    const meta = { [ANNUAL_ELECTIONS_KEY]: { "2027": { employeeRole: "spouse", extraW4: 250 }, "2028": { extraW4: 400 } } };
    const remaining = dropElectionFields(meta, ["extraW4"], 2027)!;
    expect(remaining).toEqual({ "2027": { employeeRole: "spouse" }, "2028": { extraW4: 400 } });
    const edited = companyForTaxYear({ employeeRole: "primary", currentExtraW4Withholding: 50, advancedFieldVisibility: { [ANNUAL_ELECTIONS_KEY]: remaining } }, 2027);
    expect(edited).toMatchObject({ employeeRole: "spouse", currentExtraW4Withholding: 50 });
  });

  it("showing one year over another always starts from the saved values", () => {
    const meta = { [ANNUAL_ELECTIONS_KEY]: { "2027": { employeeRole: "spouse", extraW4: 250 } } };
    const saved = { employeeRole: "primary", currentExtraW4Withholding: 100, advancedFieldVisibility: meta };
    const back = companyForTaxYear(companyForTaxYear(saved, 2027), 2026);
    expect(back).toMatchObject({ employeeRole: "primary", currentExtraW4Withholding: 100 });
    expect(companyForTaxYear(saved, 2028)).toMatchObject({ employeeRole: "spouse", currentExtraW4Withholding: 250 });
  });
});
