/**
 * Changing who works a job (self or spouse) applies to the selected tax year
 * only. Fixture: a married couple filing jointly, one person holding two
 * unrelated W-2 jobs of $150,000 each in 2026 with $30,000 federal withheld:
 * $7,161 excess Social Security credit and $12,757 remaining tax due.
 */
import { describe, it, expect } from "vitest";
import { ANNUAL_ELECTIONS_KEY, companiesForTaxYear, companyForTaxYear, directYearElectionMeta } from "@/lib/companyYearElections";
import { payrollCompaniesForYear } from "@/hooks/useProjectedIncome";
import { resolveElectionRole } from "../../supabase/functions/_shared/companyYearElectionsCore";
import { reconcileAnnualPayrollTax, excessSocialSecurityCredits } from "@/lib/annualPayrollTax";
import { computeUnifiedTaxEstimate } from "@/lib/taxCalculationService";

type Employer = { id: string; name: string; employeeRole: "primary" | "spouse" | null; currentExtraW4Withholding: number; advancedFieldVisibility: Record<string, unknown> };
const legacy = (): Employer[] => [
  { id: "a", name: "Hospital A", employeeRole: "primary", currentExtraW4Withholding: 0, advancedFieldVisibility: {} },
  { id: "b", name: "Clinic B", employeeRole: "primary", currentExtraW4Withholding: 75, advancedFieldVisibility: {} },
];

/** The year's figures, with each job attributed the way that year reads it. */
function yearFigures(saved: Employer[], taxYear: number) {
  const companies = companiesForTaxYear(saved, taxYear);
  const payroll = reconcileAnnualPayrollTax({
    taxYear, filingStatus: "married_filing_jointly",
    employers: companies.map((c) => ({
      key: c.id, name: c.name, taxpayer: c.employeeRole === "spouse" ? "spouse" as const : "primary" as const,
      actualWages: 150_000, actualSocialSecurityWithheld: 9_300,
    })),
    paychecks: [],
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
  return { roles: companies.map((c) => c.employeeRole), credit, remaining: estimate.debug.remainingTaxDue };
}

/** Clinic B is changed to Spouse for 2027, the way Settings saves it. */
function changeOwnership(saved: Employer[], taxYear = 2027): Employer[] {
  return saved.map((c) => (c.id === "b"
    ? { ...c, advancedFieldVisibility: directYearElectionMeta(c, { employeeRole: "spouse" }, taxYear)! }
    : c));
}

describe("changing an employer's taxpayer in 2027", () => {
  it("the fixture before the change: $7,161 credit and $12,757 remaining for 2026", () => {
    expect(yearFigures(legacy(), 2026)).toEqual({ roles: ["primary", "primary"], credit: 7_161, remaining: 12_757 });
  });

  it("2026 keeps its attribution, the $7,161 credit and the $12,757 remaining tax due", () => {
    const after = changeOwnership(legacy());
    expect(yearFigures(after, 2026)).toEqual({ roles: ["primary", "primary"], credit: 7_161, remaining: 12_757 });
    expect(yearFigures(after, 2025).roles).toEqual(["primary", "primary"]);
  });

  it("2027 and later years follow the change", () => {
    const after = changeOwnership(legacy());
    expect(companiesForTaxYear(after, 2027).map((c) => c.employeeRole)).toEqual(["primary", "spouse"]);
    expect(companiesForTaxYear(after, 2028).map((c) => c.employeeRole)).toEqual(["primary", "spouse"]);
    // Each person now has one job, so no excess is withheld from 2027 on.
    expect(yearFigures(after, 2027).credit).toBe(0);
  });

  it("a legacy employer keeps its saved value: only a 2027 election is written", () => {
    const b = changeOwnership(legacy())[1];
    expect(b.employeeRole).toBe("primary");
    expect(b.advancedFieldVisibility[ANNUAL_ELECTIONS_KEY]).toEqual({ "2027": { effectiveFrom: "2027-01-01", employeeRole: "spouse" } });
  });

  it("the edit is made from the running year's view and still leaves 2026 alone", () => {
    const shown = companyForTaxYear(changeOwnership(legacy())[1], 2027);
    expect(shown.employeeRole).toBe("spouse");
    // Changed back to Self for 2028 from the screen that shows Spouse.
    const next = { ...legacy()[1], advancedFieldVisibility: directYearElectionMeta(shown, { employeeRole: "primary" }, 2028)! };
    expect([2026, 2027, 2028].map((y) => companyForTaxYear(next, y).employeeRole)).toEqual(["primary", "spouse", "primary"]);
  });

  it("Planner paychecks and the daily job read the same year's attribution; withholding elections are kept", () => {
    const after = changeOwnership(legacy());
    expect(payrollCompaniesForYear(after as any, 2026).map((c) => c.employeeRole)).toEqual(["primary", "primary"]);
    expect(payrollCompaniesForYear(after as any, 2027).map((c) => c.employeeRole)).toEqual(["primary", "spouse"]);
    expect(resolveElectionRole(after[1].advancedFieldVisibility, after[1].employeeRole, 2026)).toBe("primary");
    expect(resolveElectionRole(after[1].advancedFieldVisibility, after[1].employeeRole, 2027)).toBe("spouse");
    expect(companyForTaxYear(after[1], 2026).currentExtraW4Withholding).toBe(75);
    expect(companyForTaxYear(after[1], 2027).currentExtraW4Withholding).toBe(75);
  });
});
