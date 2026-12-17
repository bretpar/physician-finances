import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { computeUnifiedTaxEstimate, type UnifiedTaxInput } from "@/lib/taxCalculationService";
import {
  buildTaxBreakdownReconciliation,
  engineReconciliationFields,
  splitRetirementDeduction,
  type ReconciliationInput,
} from "@/lib/taxBreakdownReconciliation";
import AgiReconciliationPanel from "@/components/tax-breakdown/AgiReconciliationPanel";
import TaxSummary from "@/components/tax-breakdown/TaxSummary";
import type { TaxBreakdownResult } from "@/hooks/useTaxBreakdown";

function input(overrides: Partial<UnifiedTaxInput> = {}): UnifiedTaxInput {
  return {
    businessIncome: 0, seEligibleBusinessIncome: 0, businessW2: 0, businessFederalWithheld: 0,
    businessStateWithheld: 0, businessPreTax: 0, businessRetirement: 0, ownerHealthcare: 0,
    businessStateEligibleGross: 0, businessStateEligibleExpenses: 0, businessStateEligibleMileage: 0,
    businessStateEligibleOwnerAdjustments: 0, personalIncome: 0, personalW2: 0, personalNonW2Income: 0,
    personalFederalWithheld: 0, personalStateWithheld: 0, personalPreTax: 0, personalRetirement: 0,
    netStockGain: 0, businessExpenses: 0, mileageDeduction: 0, annualizedRetirement: 0,
    txActualWithholding: 0, actualEstimatedPaymentsMade: 0, taxSavingsSetAside: 0, remainingPayPeriods: 12,
    projectedW2Income: 0, projectedSEIncome: 0, projectedOtherIncome: 0, projectedFederalWithheld: 0,
    projectedStateWithheld: 0, projectedPreTax: 0, projectedRetirement: 0,
    projectedHealthInsuranceDeduction: 0, filingStatus: "single", lastYearTax: 0, ssWageCap: 168600,
    includeProjectedIncome: false,
    ...overrides,
  };
}

// W-2 wages with payroll pre-tax, a Schedule C business with expenses and a
// Solo 401(k) (employee $10,000 + employer $8,000), gains, payments and credits.
const mixed = (includeProjectedIncome: boolean, extra: Partial<UnifiedTaxInput> = {}) => input({
  includeProjectedIncome,
  personalIncome: 90_000, personalW2: 90_000, personalPreTax: 6_500, personalRetirement: 5_000,
  personalFederalWithheld: 11_000, personalStateWithheld: 900,
  businessIncome: 80_000, seEligibleBusinessIncome: 80_000, businessExpenses: 12_000, mileageDeduction: 1_400,
  businessRetirement: 18_000, businessRetirementQbi: 18_000, ownerHealthcare: 4_800,
  netStockGain: 3_000, longTermCapitalGains: 20_000, netInvestmentIncome: 23_000,
  studentLoanInterestPaid: 2_500, actualEstimatedPaymentsMade: 6_000,
  actualExcessSocialSecurityCredit: 300, actualAdditionalMedicareWithheld: 120,
  projectedW2Income: 30_000, projectedPreTax: 2_000, projectedRetirement: 1_500,
  projectedFederalWithheld: 3_500, projectedSEIncome: 15_000,
  ...extra,
} as Partial<UnifiedTaxInput>);

function toReconInput(
  includeProjected: boolean,
  retirementDetail?: ReconciliationInput["retirementDetail"],
  extra: Partial<UnifiedTaxInput> = {},
): ReconciliationInput {
  const { estimate, debug } = computeUnifiedTaxEstimate(mixed(includeProjected, extra));
  return {
    ...engineReconciliationFields(debug),
    totalReturnIncomeBeforeAdjustments: debug.totalReturnIncomeBeforeAdjustments,
    w2PreTaxDeductions: debug.w2PreTaxDeductions,
    w2TaxableIncomeBase: debug.w2TaxableIncomeBase,
    preTaxDeductions: debug.preTaxDeductions,
    retirement401k: debug.retirementContributions,
    healthInsuranceDeduction: debug.healthInsuranceDeduction,
    studentLoanInterestDeduction: debug.studentLoanInterestDeduction,
    seDeductibleHalf: debug.halfSETaxDeduction,
    agi: debug.agi,
    deductionApplied: debug.deductionApplied,
    totalTaxableIncome: debug.totalTaxableIncome,
    federalTaxBeforeCredits: debug.federalTaxBeforeCredits,
    federalTaxAfterCredits: debug.federalIncomeTax,
    seTax: { total: debug.selfEmploymentTax },
    additionalMedicareWageTax: debug.additionalMedicareWageTax,
    niit: estimate.niit,
    personalStateTax: debug.personalStateTax,
    businessStateTax: debug.businessStateTax,
    totalEstimatedTax: debug.totalEstimatedTax,
    federalWithheldPaid: debug.federalWithheld,
    estimatedPaymentsMade: debug.estimatedPaymentsMade,
    additionalMedicareWithheld:
      (debug.actualAdditionalMedicareWithheld ?? 0) + (debug.projectedAdditionalMedicareWithheld ?? 0),
    excessSocialSecurityCredit:
      (debug.actualExcessSocialSecurityCredit ?? 0) + (debug.projectedExcessSocialSecurityCredit ?? 0),
    countedCreditsTotal: debug.countedCreditsTotal,
    remainingTaxDue: debug.remainingTaxDue,
    retirementDetail,
  };
}

describe.each([
  ["Actual Only", false],
  ["Planned Income", true],
])("Tax Breakdown rows reconcile to the engine — %s", (_label, includeProjected) => {
  const d = toReconInput(includeProjected);
  const r = buildTaxBreakdownReconciliation(d);

  it("every displayed chain adds up to its engine total", () => {
    for (const [name, residual] of Object.entries(r.residuals)) {
      expect(Math.abs(residual), name).toBeLessThan(0.01);
    }
  });

  it("includes W-2 payroll pre-tax deductions between gross income and AGI", () => {
    const expected = includeProjected ? 8_500 : 6_500;
    expect(r.w2PreTax).toBeCloseTo(expected, 2);
    expect(r.grossIncome - r.businessExpenses - r.w2PreTax - r.adjustments).toBeCloseTo(d.agi, 2);
  });

  it("shows the QBI deduction between the standard deduction and taxable income", () => {
    expect(d.qbiDeduction).toBeGreaterThan(0);
    expect(r.qbiUsed).toBeCloseTo(d.qbiDeduction!, 2);
    expect(d.agi - r.deductionUsed - r.qbiUsed).toBeCloseTo(d.totalTaxableIncome, 2);
  });

  it("counts every payment credit, and NIIT and Additional Medicare Tax at higher income", () => {
    expect(d.excessSocialSecurityCredit).toBe(300);
    expect(d.additionalMedicareWithheld).toBe(120);
    const high = toReconInput(includeProjected, undefined, { personalIncome: 290_000, personalW2: 290_000 });
    expect(high.niit).toBeGreaterThan(0);
    expect(high.additionalMedicareWageTax).toBeGreaterThan(0);
    const residuals = buildTaxBreakdownReconciliation(high).residuals;
    for (const [name, residual] of Object.entries(residuals)) {
      expect(Math.abs(residual), name).toBeLessThan(0.01);
    }
  });
});

describe("retirement deduction detail", () => {
  const detail = {
    selfEmployedEmployer: [{ companyName: "Locums LLC", amount: 8_000 }],
    employeeByCompany: [
      { companyName: "VA Hospital", amount: 5_000 },
      { companyName: "Locums LLC", amount: 10_000 },
      { companyName: "No plan", amount: 0 },
    ],
  };

  it("splits the engine total into employee and self-employed employer money by company", () => {
    const s = splitRetirementDeduction({ retirement401k: 23_000, retirementDetail: detail });
    expect(s.employee).toBe(15_000);
    expect(s.selfEmployedEmployer).toBe(8_000);
    expect(s.employee + s.selfEmployedEmployer).toBe(s.total);
    expect(s.employeeCompanies).toEqual([
      { companyName: "VA Hospital", amount: 5_000 },
      { companyName: "Locums LLC", amount: 10_000 },
    ]);
    expect(s.employeeOther).toBe(0);
  });

  it("keeps company lines adding up when a limit or outside contribution changes the total", () => {
    const s = splitRetirementDeduction({ retirement401k: 22_000, retirementDetail: detail });
    expect(s.employee).toBe(14_000);
    expect(s.employeeCompanies.reduce((t, c) => t + c.amount, 0) + s.employeeOther).toBe(s.employee);
  });

  it("never shows more employer money than the engine deducted", () => {
    const s = splitRetirementDeduction({ retirement401k: 5_000, retirementDetail: detail });
    expect(s.selfEmployedEmployer).toBe(5_000);
    expect(s.employee).toBe(0);
  });

  it("renders the gross-income rows and the retirement split in the panel", () => {
    const d = toReconInput(true, detail);
    const data = {
      ...d, mode: "forecast", plannedRetirement: 1_500, deductionSourceBreakdown: "",
      actualHealthInsuranceDeduction: 4_800, projectedHealthInsuranceDeduction: 0,
      seTax: { netSEIncome: 0, seBase: 0, total: d.seTax!.total },
    } as unknown as TaxBreakdownResult;
    render(<AgiReconciliationPanel data={data} />);
    expect(screen.getByText("Total gross income")).toBeInTheDocument();
    expect(screen.getByText("W-2 payroll pre-tax deductions")).toBeInTheDocument();
    expect(screen.getByText("Business expenses")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Retirement contributions"));
    expect(screen.getByText("Deductible employee retirement contributions")).toBeInTheDocument();
    expect(screen.getByText("Deductible self-employed employer contributions")).toBeInTheDocument();
    expect(screen.getAllByText("Locums LLC")).toHaveLength(2);
    expect(screen.getByText("VA Hospital")).toBeInTheDocument();
  });

  it("shows business expenses, W-2 pre-tax, health insurance and QBI in the audit summary", () => {
    const d = toReconInput(false);
    const data = {
      ...d, mode: "actual", plannedTotalIncome: 0, deductionType: "standard",
      totalBusinessRevenue: 0, totalBusinessExpenses: 0, totalBusinessProfit: 0, totalW2Income: 0,
      totalShortTermGains: 0, totalLongTermGains: 0, totalOtherIncome: 0, totalGrossIncome: 0,
      ordinaryBracketCalc: { total: 0, lines: [] }, ltcgBracketCalc: { total: 0, lines: [] },
      qualifyingChildrenCount: 0, otherDependentsCount: 0, effectiveRate: 0, marginalRate: 0,
      withholdingOverrideType: "none",
      seTax: { total: d.seTax!.total },
    } as unknown as TaxBreakdownResult;
    render(<TaxSummary data={data} />);
    for (const label of [
      "Business expenses", "W-2 payroll pre-tax deductions", "Health insurance deduction",
      "Qualified business income deduction",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });
});
