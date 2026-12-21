/**
 * An ownership change (Self → Spouse) approved in Annual Setup or made when
 * onboarding is run again applies to its tax year only. Fixture: a married
 * couple filing jointly, one person holding two unrelated $150,000 W-2 jobs in
 * 2026 with $30,000 federal withheld: $7,161 excess Social Security credit and
 * $12,757 remaining tax due.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { prefillAnnualSetupDraft, rebaseDraftAfterActivation, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany } from "@/lib/annualSetup";
import { setSetupSourceAction, updateSetupSource } from "@/lib/annualSetupEdits";
import { applyActivationPlanToCompanies, applyActivationPlanToPlanner } from "@/lib/annualSetupPlannerTransfer";
import { ANNUAL_ELECTIONS_KEY, companiesForTaxYear, ownershipChangePatch, resolveElectionRole } from "@/lib/companyYearElections";
import { payrollCompaniesForYear } from "@/hooks/useProjectedIncome";
import { reconcileAnnualPayrollTax, excessSocialSecurityCredits } from "@/lib/annualPayrollTax";
import { computeUnifiedTaxEstimate } from "@/lib/taxCalculationService";

const YEAR = 2027;
const company = (id: string, name: string) => ({
  id, name, companyType: "w2", payFrequency: "biweekly", employeeRole: "primary", currentExtraW4Withholding: 0,
  expectedFederalWithholdingPerPaycheck: null, advancedFieldVisibility: {},
}) as unknown as SetupCompany;
const companies = [company("a", "Hospital A"), company("b", "Clinic B")];
const schedule = (id: string, sourceId: string, name: string): any => ({
  id, user_id: "u", organization_id: null, source_id: sourceId, company: name, company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 5769.23, taxes_withheld: 441.35, federal_withholding: 0, state_withholding: 0, ss_withholding: 357.69, medicare_withholding: 83.66,
  retirement_401k: 0, employer_retirement_contribution: 0, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
});
const schedules = [schedule("sA", "a", "Hospital A"), schedule("sB", "b", "Clinic B")];

/** 2026 figures with each job attributed the way that year reads it. */
function figures(saved: any[], taxYear: number) {
  const view = companiesForTaxYear(saved, taxYear);
  const payroll = reconcileAnnualPayrollTax({
    taxYear, filingStatus: "married_filing_jointly", paychecks: [],
    employers: view.map((c: any) => ({ key: c.id, name: c.name, taxpayer: c.employeeRole === "spouse" ? "spouse" as const : "primary" as const, actualWages: 150_000, actualSocialSecurityWithheld: 9_300 })),
  });
  const credit = excessSocialSecurityCredits(payroll).actual;
  const estimate = computeUnifiedTaxEstimate({
    businessIncome: 0, seEligibleBusinessIncome: 0, businessW2: 0, businessFederalWithheld: 0, businessStateWithheld: 0,
    businessPreTax: 0, businessRetirement: 0, ownerHealthcare: 0, businessStateEligibleGross: 0, businessStateEligibleExpenses: 0,
    businessStateEligibleMileage: 0, businessStateEligibleOwnerAdjustments: 0, personalIncome: 300_000, personalW2: 300_000,
    personalNonW2Income: 0, personalFederalWithheld: 30_000, personalStateWithheld: 0, personalPreTax: 0, personalRetirement: 0,
    netStockGain: 0, businessExpenses: 0, mileageDeduction: 0, annualizedRetirement: 0, txActualWithholding: 0,
    actualEstimatedPaymentsMade: 0, taxSavingsSetAside: 0, remainingPayPeriods: 0, projectedW2Income: 0, projectedSEIncome: 0,
    projectedOtherIncome: 0, projectedFederalWithheld: 0, projectedStateWithheld: 0, projectedPreTax: 0, projectedRetirement: 0,
    projectedHealthInsuranceDeduction: 0, filingStatus: "married_filing_jointly", lastYearTax: 0, ssWageCap: 184_500, taxYear: 2026,
    includeProjectedIncome: false, businessNonW2HsaAboveLine: 0, personalNonW2HsaAboveLine: 0, actualExcessSocialSecurityCredit: credit,
  } as any);
  return { roles: view.map((c: any) => c.employeeRole), credit, remaining: estimate.debug.remainingTaxDue };
}
const FIXTURE_2026 = { roles: ["primary", "primary"], credit: 7_161, remaining: 12_757 };

const at = (iso: string) => { vi.useFakeTimers(); vi.setSystemTime(new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)), 12)); };
afterAll(() => { vi.useRealTimers(); });

function approve(draft: AnnualSetupDraft, streams: any[], saved: any[], today: string) {
  const staged = stageAnnualSetup(draft, { streams: structuredClone(streams), bonuses: [], companies: saved, today });
  expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
  return {
    staged,
    streams: applyActivationPlanToPlanner(staged.plan, { streams: structuredClone(streams), bonuses: [] }).streams as any[],
    companies: applyActivationPlanToCompanies(staged.plan, saved) as any[],
  };
}
/** "Change for 2027" on Clinic B, then the job is set to Spouse. */
const toSpouse = (draft: AnnualSetupDraft, today: string) => {
  const key = draft.sources.find((s) => s.companyId === "b")!.key;
  return updateSetupSource(setSetupSourceAction(draft, key, "modify", today), key, (s) => ({ ...s, taxpayer: "spouse" as const }));
};

describe.each([
  ["approved in December 2026, before the year", "2026-12-21"],
  ["approved in February 2027, during the year", "2027-02-01"],
])("a 2027 change of Clinic B to Spouse, %s", (_label, today) => {
  at(today);
  const draft = toSpouse(prefillAnnualSetupDraft({ targetYear: YEAR, streams: schedules, companies }), today);
  const result = approve(draft, schedules, companies, today);
  const clinic = result.companies.find((c) => c.id === "b");

  it("the fixture before approval: $7,161 credit and $12,757 remaining for 2026", () => {
    expect(figures(companies, 2026)).toEqual(FIXTURE_2026);
  });

  it("2026 keeps its attribution, the $7,161 credit and the $12,757 remaining tax due", () => {
    expect(figures(result.companies, 2026)).toEqual(FIXTURE_2026);
    expect(figures(result.companies, 2025).roles).toEqual(["primary", "primary"]);
  });

  it("the employer's own setting is not rewritten: only a 2027 election carries Spouse", () => {
    expect(result.staged.plan.company_meta.every((m) => m.employee_role == null)).toBe(true);
    expect(clinic.employeeRole).toBe("primary");
    expect(clinic.advancedFieldVisibility[ANNUAL_ELECTIONS_KEY]["2027"]).toMatchObject({ employeeRole: "spouse" });
  });

  it("2027 follows the change, in the estimate's view, the Planner and the daily job", () => {
    expect(companiesForTaxYear(result.companies, 2027).map((c: any) => c.employeeRole)).toEqual(["primary", "spouse"]);
    expect(payrollCompaniesForYear(result.companies, 2027).map((c) => c.employeeRole)).toEqual(["primary", "spouse"]);
    expect(payrollCompaniesForYear(result.companies, 2026).map((c) => c.employeeRole)).toEqual(["primary", "primary"]);
    expect(resolveElectionRole(clinic.advancedFieldVisibility, clinic.employeeRole, 2026)).toBe("primary");
    expect(resolveElectionRole(clinic.advancedFieldVisibility, clinic.employeeRole, 2027)).toBe("spouse");
  });

  it("income schedules: the 2026 schedules are identical and approving again adds none", () => {
    for (const s of schedules) expect(result.streams.find((x) => x.id === s.id)).toMatchObject({ ...s, end_date: result.streams.find((x) => x.id === s.id).end_date });
    const reopened = rebaseDraftAfterActivation(draft, result.staged);
    const again = approve(reopened, result.streams, result.companies, today);
    expect(again.streams).toHaveLength(result.streams.length);
    expect(figures(again.companies, 2026)).toEqual(FIXTURE_2026);
    expect(companiesForTaxYear(again.companies, 2027).map((c: any) => c.employeeRole)).toEqual(["primary", "spouse"]);
  });
});

describe("running onboarding again with an existing employer set to Spouse", () => {
  const row = { employee_role: "primary", advanced_field_visibility: {} };
  it("saves the year's election and leaves the employer's own setting, so 2026 is unchanged", () => {
    const patch = ownershipChangePatch(row, "spouse", 2027);
    expect(patch.employee_role).toBeUndefined();
    const saved = companies.map((c: any) => (c.id === "b" ? { ...c, advancedFieldVisibility: patch.advanced_field_visibility } : c));
    expect(figures(saved, 2026)).toEqual(FIXTURE_2026);
    expect(companiesForTaxYear(saved, 2027).map((c: any) => c.employeeRole)).toEqual(["primary", "spouse"]);
  });
  it("writes nothing when the year already reads that person", () => {
    expect(ownershipChangePatch(row, "primary", 2027)).toEqual({});
    const elected = { employee_role: "primary", advanced_field_visibility: ownershipChangePatch(row, "spouse", 2027).advanced_field_visibility };
    expect(ownershipChangePatch(elected, "spouse", 2028)).toEqual({});
  });
  it("an employer that never had a person recorded gets its own setting", () => {
    expect(ownershipChangePatch({ employee_role: null, advanced_field_visibility: {} }, "primary", 2027)).toEqual({ employee_role: "primary" });
  });
});
