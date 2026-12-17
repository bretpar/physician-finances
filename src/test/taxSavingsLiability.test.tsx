/**
 * Tax Savings final phase: savings are federal-liability comparisons on the
 * canonical engine (with and without a deduction), never deduction × rate.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { Accordion } from "@/components/ui/accordion";
import { Car } from "lucide-react";
import { computeUnifiedTaxEstimate, type UnifiedTaxInput } from "@/lib/taxCalculationService";
import { federalLiabilityOf } from "@/lib/investmentTaxRecommendation";
import {
  analyzeTaxSavings, resolveTaxSavingsInput, withoutStrategy, type TaxSavingsInput,
} from "@/lib/taxSavingsLiability";
import { ActiveStrategyRow } from "@/components/tax-savings/OpportunityCard";
import { DeductionComparison } from "@/components/tax-savings/DeductionComparison";

function baseInput(overrides: Partial<TaxSavingsInput> = {}): TaxSavingsInput {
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
    projectedHealthInsuranceDeduction: 0, filingStatus: "married_filing_jointly", lastYearTax: 0,
    ssWageCap: 184_500, includeProjectedIncome: false, businessNonW2HsaAboveLine: 0,
    personalNonW2HsaAboveLine: 0, taxYear: 2026,
    ...overrides,
  } as TaxSavingsInput;
}
const liability = (i: UnifiedTaxInput) => federalLiabilityOf(computeUnifiedTaxEstimate(i).estimate);
const itemizedInputs = {
  propertyTax: 30_000, stateIncomeTaxMode: "manual" as const, stateIncomeTaxEstimate: 0, stateIncomeTaxManual: 0,
  salesTaxBase: 0, salesTaxLargePurchases: 0, personalPropertyTax: 0, forceSalesTaxElection: false,
  otherItemizedDeductions: 0, mortgageInterest: 20_000, mortgageBalance: null,
};

/** A physician household: wages, a Schedule C practice, deductions of every kind. */
const household = (overrides: Partial<TaxSavingsInput> = {}) => baseInput({
  personalIncome: 260_000, personalW2: 260_000, personalRetirement: 20_000,
  personalPreTax: 4_000, personalSection125: 4_000,
  businessIncome: 120_000, seEligibleBusinessIncome: 120_000,
  businessExpenses: 13_000, seEligibleBusinessExpenses: 13_000,
  mileageDeduction: 3_000, seEligibleMileageDeduction: 3_000,
  businessRetirement: 12_000, businessRetirementQbi: 12_000,
  personalNonW2HsaAboveLine: 2_000, studentLoanInterestPaid: 2_500,
  taxSavingsComponents: {
    homeOffice: 1_500, seEligibleHomeOffice: 1_500,
    payrollHsaPersonal: 4_000, payrollHsaBusiness: 0, payrollHsaProjected: 1_000,
  },
  projectedW2Income: 40_000, projectedRetirement: 3_000, projectedPreTax: 1_000, projectedSection125: 1_000,
  ...overrides,
});

describe("liability comparison per strategy", () => {
  const input = household();
  const a = analyzeTaxSavings(input);
  const now = liability(input);

  it("each strategy's savings is the engine's liability without it minus with it", () => {
    for (const s of ["mileage", "home-office", "retirement", "hsa"] as const) {
      expect(a.strategies[s].savings).toBeCloseTo(liability(withoutStrategy(input, s)) - now, 2);
      expect(a.strategies[s].savings).toBeGreaterThan(0);
    }
    expect(a.liability).toBeCloseTo(now, 2);
  });

  it("deductible amounts are the amounts the engine deducts", () => {
    const { debug } = computeUnifiedTaxEstimate(input);
    expect(a.strategies.retirement.deductible).toBe(debug.retirementContributions);
    expect(a.strategies.retirement.deductible).toBe(32_000);
    expect(a.strategies.mileage.deductible).toBe(3_000);
    expect(a.strategies["home-office"].deductible).toBe(1_500);
    // Above-the-line HSA plus payroll HSA already recorded; planned payroll HSA only in the full-year view.
    expect(a.strategies.hsa.deductible).toBe(6_000);
  });

  it("a business deduction saves more than deduction × marginal income-tax rate (self-employment tax and QBI move too)", () => {
    const { estimate } = computeUnifiedTaxEstimate(input);
    const approximation = 3_000 * (estimate.marginalRate / 100);
    expect(a.strategies.mileage.savings).not.toBeCloseTo(approximation, 0);
    const without = computeUnifiedTaxEstimate(withoutStrategy(input, "mileage")).estimate;
    expect(without.seTax.total).toBeGreaterThan(estimate.seTax.total);
  });

  it("retirement savings span brackets instead of using one rate", () => {
    // $32,000 of retirement deductions straddle the 24% / 32% boundary for this household.
    const { estimate } = computeUnifiedTaxEstimate(input);
    const flat = a.strategies.retirement.deductible * (estimate.marginalRate / 100);
    expect(Math.abs(a.strategies.retirement.savings - flat)).toBeGreaterThan(1);
  });

  it("a phased-out deduction reports $0 deductible and $0 saved", () => {
    // Student loan interest is fully phased out at this income.
    expect(a.strategies["student-loan-interest"]).toEqual({ deductible: 0, savings: 0 });
    const eligible = analyzeTaxSavings(baseInput({ personalIncome: 60_000, personalW2: 60_000, filingStatus: "single", studentLoanInterestPaid: 2_500 }));
    expect(eligible.strategies["student-loan-interest"].deductible).toBe(2_500);
    expect(eligible.strategies["student-loan-interest"].savings).toBeCloseTo(2_500 * 0.12, 2);
  });

  it("includes NIIT and income-dependent credits in the comparison", () => {
    const withInvestments = household({
      personalNonW2Income: 0, longTermCapitalGains: 40_000, netInvestmentIncome: 40_000, qualifyingChildrenCount: 2,
      personalIncome: 330_000, personalW2: 330_000,
    });
    const r = analyzeTaxSavings(withInvestments);
    const before = computeUnifiedTaxEstimate(withoutStrategy(withInvestments, "retirement")).estimate;
    const after = computeUnifiedTaxEstimate(withInvestments).estimate;
    // Removing the deduction raises MAGI: more NIIT and a smaller child credit, both inside the saving.
    expect(before.niit).toBeGreaterThanOrEqual(after.niit);
    expect(before.taxCredits).toBeLessThanOrEqual(after.taxCredits);
    expect(r.strategies.retirement.savings).toBeCloseTo(federalLiabilityOf(before) - federalLiabilityOf(after), 2);
  });

  it("is measured before withholding, estimated payments and reserves", () => {
    const paid = analyzeTaxSavings(household({
      personalFederalWithheld: 60_000, actualEstimatedPaymentsMade: 20_000, taxSavingsSetAside: 9_000, txActualWithholding: 5_000,
    }));
    expect(paid.headline).toEqual(a.headline);
    expect(paid.strategies).toEqual(a.strategies);
  });
});

describe("HSA eligibility and annual limit (2026 self-only limit $4,400)", () => {
  // Single filer in the 22% bracket; payroll HSA is the part the estimate does not cap itself.
  const rule = (extra: Record<string, unknown> = {}) => ({
    taxYear: 2026, coverage: "individual" as const, catchUpEligible: false, coveragePeriods: null, employer: 0, ...extra,
  });
  const worker = (payroll: number, planned: number, eligibility: ReturnType<typeof rule> | null, more: Partial<TaxSavingsInput> = {}) => baseInput({
    filingStatus: "single", personalIncome: 90_000, personalW2: 90_000,
    personalPreTax: payroll, personalSection125: payroll,
    projectedPreTax: planned, projectedSection125: planned,
    taxSavingsComponents: {
      homeOffice: 0, seEligibleHomeOffice: 0, payrollHsaPersonal: payroll, payrollHsaBusiness: 0,
      payrollHsaProjected: planned, hsaEligibility: eligibility,
    },
    ...more,
  });

  it("$6,000 contribution against a $4,400 limit saves $968, not $1,320", () => {
    expect(analyzeTaxSavings(worker(6_000, 0, null)).strategies.hsa.savings).toBeCloseTo(1_320, 2); // uncapped figure
    const a = analyzeTaxSavings(worker(6_000, 0, rule()));
    expect(a.strategies.hsa.deductible).toBe(4_400);
    expect(a.strategies.hsa.savings).toBeCloseTo(968, 2);
  });

  it("a $1,000 contribution in a year with no eligible coverage saves $0, not $220", () => {
    expect(analyzeTaxSavings(worker(1_000, 0, null)).strategies.hsa.savings).toBeCloseTo(220, 2);
    const notEligible = rule({ coveragePeriods: [{ start: "2026-01-01", end: "2026-12-31", tier: "employee_only", hsaEligible: false }] });
    const a = analyzeTaxSavings(worker(1_000, 0, notEligible));
    expect(a.strategies.hsa).toEqual({ deductible: 0, savings: 0 });
    expect(a.headline.activeStrategies).toBe(0);
  });

  it("$4,000 recorded + $2,000 planned against a $4,400 limit saves $968, not $1,320", () => {
    const planned = { includeProjectedIncome: true };
    expect(analyzeTaxSavings(worker(4_000, 2_000, null, planned)).strategies.hsa.savings).toBeCloseTo(1_320, 2);
    const a = analyzeTaxSavings(worker(4_000, 2_000, rule(), planned));
    expect(a.strategies.hsa.deductible).toBe(4_400);
    expect(a.strategies.hsa.savings).toBeCloseTo(968, 2);
    // Actual Only: the planned $2,000 is not counted, the recorded $4,000 is within the limit.
    const actual = analyzeTaxSavings(worker(4_000, 2_000, rule()));
    expect(actual.strategies.hsa.deductible).toBe(4_000);
    expect(actual.strategies.hsa.savings).toBeCloseTo(880, 2);
  });

  it("the combined headline carries the same capped amount", () => {
    expect(analyzeTaxSavings(worker(6_000, 0, rule())).headline.activeStrategies).toBeCloseTo(968, 2);
    expect(analyzeTaxSavings(worker(4_000, 2_000, rule(), { includeProjectedIncome: true })).headline.activeStrategies).toBeCloseTo(968, 2);
  });

  it("payroll, employer and individual money share one limit, each dollar counted once", () => {
    // $3,000 payroll + $1,000 employer leave $400 of room for a $2,000 individual contribution.
    const a = analyzeTaxSavings(worker(3_000, 0, rule({ employer: 1_000 }), { personalNonW2HsaAboveLine: 2_000 }));
    expect(a.strategies.hsa.deductible).toBe(3_400);
    expect(a.strategies.hsa.savings).toBeCloseTo(3_400 * 0.22, 2);
  });

  it("contributions within the limit are unchanged", () => {
    const a = analyzeTaxSavings(worker(3_000, 0, rule(), { personalNonW2HsaAboveLine: 1_000 }));
    expect(a.strategies.hsa.deductible).toBe(4_000);
    expect(a.strategies.hsa.savings).toBeCloseTo(880, 2);
  });

  it("the tax estimate itself is untouched: only the savings comparison stops at the limit", () => {
    const input = worker(6_000, 0, rule());
    expect(analyzeTaxSavings(input).liability).toBeCloseTo(liability(input), 2);
    expect(liability(input)).toBeCloseTo(liability(worker(6_000, 0, null)), 2);
  });

  it("the estimate passes the eligibility rule it already uses for the above-the-line cap", () => {
    const src = readFileSync("src/hooks/useTaxEstimate.ts", "utf8");
    expect(src).toContain("hsaEligibility: {");
    expect(src).toContain("employer: personalW2EmployerHsa + (canonicalBusiness.businessW2EmployerHsa || 0)");
  });
});

describe("standard versus itemized deductions", () => {
  it("shows the standard deduction even when nothing is itemized", () => {
    const a = analyzeTaxSavings(household());
    expect(a.deduction.type).toBe("standard");
    expect(a.deduction.itemized).toBeNull();
    expect(a.deduction.standard.deductible).toBe(computeUnifiedTaxEstimate(household()).estimate.standardDeduction);
    expect(a.deduction.standard.savings).toBeGreaterThan(0);
    expect(a.deduction.applied).toEqual(a.deduction.standard);
    expect(a.deduction.additionalFromItemizing).toBe(0);
  });

  it("when itemizing wins, the applied figures are the itemized ones and the extra is itemized minus standard savings", () => {
    const input = household({ itemizedInputs });
    const a = analyzeTaxSavings(input);
    const { estimate } = computeUnifiedTaxEstimate(input);
    expect(estimate.deductionType).toBe("itemized");
    expect(a.deduction.type).toBe("itemized");
    expect(a.deduction.applied.deductible).toBe(estimate.deductionApplied);
    expect(a.deduction.itemized).toEqual(a.deduction.applied);
    expect(a.deduction.standard.deductible).toBe(estimate.standardDeduction);
    expect(a.deduction.itemized!.savings).toBeGreaterThan(a.deduction.standard.savings);
    expect(a.deduction.additionalFromItemizing).toBeCloseTo(a.deduction.itemized!.savings - a.deduction.standard.savings, 2);
    expect(a.deduction.additionalFromItemizing).toBeGreaterThan(0);
  });

  it("when the standard deduction is larger it stays applied, and the smaller itemized total is still compared", () => {
    const input = household({ itemizedInputs: { ...itemizedInputs, propertyTax: 6_000, mortgageInterest: 4_000 } });
    const a = analyzeTaxSavings(input);
    expect(a.deduction.type).toBe("standard");
    expect(a.deduction.applied).toEqual(a.deduction.standard);
    expect(a.deduction.itemized!.deductible).toBe(10_000);
    expect(a.deduction.itemized!.savings).toBeLessThan(a.deduction.standard.savings);
    expect(a.deduction.additionalFromItemizing).toBe(0);
  });

  it("keeps the engine's SALT limit: the itemized amount is the engine's, not the entered taxes", () => {
    const a = analyzeTaxSavings(household({ itemizedInputs: { ...itemizedInputs, propertyTax: 90_000 } }));
    const engine = computeUnifiedTaxEstimate(household({ itemizedInputs: { ...itemizedInputs, propertyTax: 90_000 } })).estimate;
    expect(a.deduction.itemized!.deductible).toBe(engine.deductionApplied);
    expect(a.deduction.itemized!.deductible).toBeLessThan(110_000);
  });
});

describe("combined headline", () => {
  const input = household({ itemizedInputs });
  const a = analyzeTaxSavings(input);

  it("total = no deductions at all versus the estimate; baseline = the standard deduction alone", () => {
    const bare = baseInput({
      personalIncome: 260_000, personalW2: 260_000, businessIncome: 120_000, seEligibleBusinessIncome: 120_000,
      businessExpenses: 11_500, seEligibleBusinessExpenses: 11_500,
      projectedW2Income: 40_000, projectedSection125: 0,
    });
    const nothing = liability({ ...bare, standardDeductionOverride: 0 });
    expect(a.headline.total).toBeCloseTo(nothing - liability(input), 2);
    expect(a.headline.standardBaseline).toBeCloseTo(nothing - liability(bare), 2);
    expect(a.headline.activeStrategies).toBeCloseTo(liability(bare) - liability(input), 2);
    expect(a.headline.standardBaseline + a.headline.activeStrategies).toBeCloseTo(a.headline.total, 2);
  });

  it("is not the sum of the individual cards: interacting deductions are counted once", () => {
    // Retirement keeps this household's income low enough to deduct student loan
    // interest, so removing either one alone also changes the other's value.
    const r = analyzeTaxSavings(baseInput({
      filingStatus: "single", personalIncome: 98_000, personalW2: 98_000, personalRetirement: 12_000, studentLoanInterestPaid: 2_500,
    }));
    expect(r.strategies["student-loan-interest"].deductible).toBeGreaterThan(0);
    const cards = Object.values(r.strategies).reduce((s, f) => s + f.savings, 0);
    expect(cards).toBeGreaterThan(r.headline.activeStrategies + 1);
    expect(r.headline.standardBaseline + r.headline.activeStrategies).toBeCloseTo(r.headline.total, 2);
  });

  it("the standard deduction is a baseline, never part of active-strategy savings", () => {
    const none = analyzeTaxSavings(baseInput({ personalIncome: 200_000, personalW2: 200_000 }));
    expect(none.headline.activeStrategies).toBe(0);
    expect(none.headline.standardBaseline).toBeGreaterThan(0);
    expect(none.headline.total).toBe(none.headline.standardBaseline);
  });
});

describe("income scope", () => {
  const canonical = { actualOnlyTaxInputs: household(), includePlannedTaxInputs: household({ personalRetirement: 21_000 }) };

  it("Actual Only uses the actual inputs without planned income; Planned Income uses the planned inputs with it", () => {
    const actual = resolveTaxSavingsInput(canonical, "actual", "current")!;
    const planned = resolveTaxSavingsInput(canonical, "forecast", "current")!;
    expect(actual.includeProjectedIncome).toBe(false);
    expect(planned.includeProjectedIncome).toBe(true);
    expect(analyzeTaxSavings(actual).strategies.retirement.deductible).toBe(32_000);
    // Planned deferrals and planned payroll HSA join only the full-year view.
    expect(analyzeTaxSavings(planned).strategies.retirement.deductible).toBe(36_000);
    expect(analyzeTaxSavings(actual).strategies.hsa.deductible).toBe(6_000);
    expect(analyzeTaxSavings(planned).strategies.hsa.deductible).toBe(7_000);
    expect(analyzeTaxSavings(planned).liability).toBeCloseTo(liability(planned), 2);
  });

  it("a finished year uses recorded actuals in either view", () => {
    expect(resolveTaxSavingsInput(canonical, "forecast", "past")!.includeProjectedIncome).toBe(false);
  });

  it("returns null, not a zero analysis, while the estimate's inputs are unavailable", () => {
    expect(resolveTaxSavingsInput(null, "actual")).toBeNull();
  });
});

describe("presentation", () => {
  const row = (props: Partial<Parameters<typeof ActiveStrategyRow>[0]>) => render(
    <Accordion type="single" collapsible>
      <ActiveStrategyRow value="mileage" icon={Car} label="Mileage" taxSavings={1_234} deductionAmount={5_000} isOpen={false} {...props} />
    </Accordion>,
  );

  it("a collapsed card shows both labelled amounts, savings emphasized", () => {
    row({});
    expect(screen.getByText("Deductible amount")).toBeInTheDocument();
    expect(screen.getByText("Estimated tax savings")).toBeInTheDocument();
    expect(screen.getByTestId("strategy-deductible-mileage")).toHaveTextContent("$5,000");
    expect(screen.getByTestId("strategy-savings-mileage")).toHaveTextContent("$1,234");
    expect(screen.getByText("$1,234").className).toContain("emerald");
    expect(screen.getByText("$5,000").className).not.toContain("emerald");
  });

  it("shows a loading or unavailable state instead of $0", () => {
    const { unmount } = row({ taxSavings: null, deductionAmount: null, figureState: "loading" });
    expect(screen.getAllByText("Calculating…")).toHaveLength(2);
    expect(screen.queryByText("$0")).toBeNull();
    unmount();
    row({ taxSavings: null, deductionAmount: null, figureState: "unavailable" });
    expect(screen.getAllByText("Unavailable")).toHaveLength(2);
    expect(screen.queryByText("$0")).toBeNull();
  });

  it("a calculated $0 is still shown as $0", () => {
    row({ taxSavings: 0, deductionAmount: 0 });
    expect(screen.getAllByText("$0")).toHaveLength(2);
  });

  it("the comparison marks the applied deduction and shows the extra from itemizing", () => {
    const a = analyzeTaxSavings(household({ itemizedInputs }));
    render(<DeductionComparison deduction={a.deduction} state="ready" itemizedAvailable />);
    expect(screen.getByTestId("deduction-compare-itemized")).toHaveTextContent("Applied");
    expect(screen.getByTestId("deduction-compare-standard")).not.toHaveTextContent("Applied");
    expect(screen.getByTestId("deduction-itemizing-extra")).toHaveTextContent(
      new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(a.deduction.additionalFromItemizing),
    );
  });

  it("the comparison always shows the standard deduction, with no itemized entries", () => {
    const a = analyzeTaxSavings(household());
    render(<DeductionComparison deduction={a.deduction} state="ready" itemizedAvailable />);
    expect(screen.getByTestId("deduction-compare-standard")).toHaveTextContent("Applied");
    expect(screen.getByTestId("deduction-compare-itemized")).toHaveTextContent("No itemized deductions entered yet.");
  });

  it("the page uses the comparison, the new card name and the combined headline", () => {
    const page = readFileSync("src/pages/Mileage.tsx", "utf8");
    expect(page).toContain('label: "Standard & Itemized Deductions"');
    expect(page).not.toContain("Itemized Deductions (SALT)");
    expect(page).not.toContain("marginalRatePct");
    expect(page).toContain("analyzeTaxSavings(input)");
    expect(page).toContain("Standard deduction baseline");
    expect(page).toContain("Additional savings from active strategies");
    expect(page).toContain("may not add exactly to the combined total");
  });
});
