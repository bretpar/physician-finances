/**
 * Tax Savings as liability comparisons.
 *
 * Every figure is the household's federal liability (income tax after credits,
 * NIIT, self-employment tax, Additional Medicare Tax; before withholding,
 * estimated payments and reserves) from the canonical engine, run with and
 * without a deduction. Nothing here re-derives a tax rule: a strategy is left
 * out by removing its own amounts from the engine input, so brackets, SALT,
 * QBI, NIIT, self-employment tax and income-dependent credits all respond.
 */
import { computeUnifiedTaxEstimate, type UnifiedTaxInput } from "@/lib/taxCalculationService";
import { federalLiabilityOf } from "@/lib/investmentTaxRecommendation";
import { computeHsaContributionSummary } from "@/lib/hsaComputation";
import type { HsaCoverageType, HsaCoveragePeriod } from "@/lib/hsaLimits";

export type TaxSavingsStrategy = "mileage" | "home-office" | "retirement" | "hsa" | "student-loan-interest";

export const TAX_SAVINGS_STRATEGIES: TaxSavingsStrategy[] = [
  "mileage", "home-office", "retirement", "hsa", "student-loan-interest",
];

/** Strategy-owned parts of the engine input totals (display only; set by useTaxEstimate). */
export interface TaxSavingsComponents {
  homeOffice: number;
  seEligibleHomeOffice: number;
  payrollHsaPersonal: number;
  payrollHsaBusiness: number;
  payrollHsaProjected: number;
  /**
   * Year, coverage and employer HSA money that set the household's annual HSA
   * limit. Absent = no eligibility information, amounts are taken as entered.
   */
  hsaEligibility?: {
    taxYear: number;
    coverage: HsaCoverageType;
    catchUpEligible: boolean;
    coveragePeriods?: HsaCoveragePeriod[] | null;
    employer: number;
  } | null;
}

export type TaxSavingsInput = UnifiedTaxInput & { taxSavingsComponents?: Partial<TaxSavingsComponents> | null };

export interface SavingsFigure {
  /** Amount the estimate actually deducts. */
  deductible: number;
  /** Federal liability without it minus federal liability with it. */
  savings: number;
}

export interface TaxSavingsAnalysis {
  /** Federal liability of the estimate as it stands. */
  liability: number;
  strategies: Record<TaxSavingsStrategy, SavingsFigure>;
  deduction: {
    type: "standard" | "itemized";
    applied: SavingsFigure;
    standard: SavingsFigure;
    /** Null when no itemized deductions are part of the estimate. */
    itemized: SavingsFigure | null;
    /** Extra saved by itemizing instead of taking the standard deduction (0 when standard applies). */
    additionalFromItemizing: number;
  };
  headline: {
    /** No deductions at all versus the estimate as it stands. */
    total: number;
    /** The standard deduction alone. */
    standardBaseline: number;
    /** Everything beyond the standard deduction, compared together. */
    activeStrategies: number;
  };
}

const pos = (n: unknown) => Math.max(0, Number(n) || 0);
const cents = (n: number) => Math.round(n * 100) / 100;
const saved = (without: number, withIt: number) => Math.max(0, cents(without - withIt));

/**
 * The engine input behind the estimate the page is showing: planned income
 * only in the full-year view of a year that is not over.
 */
export function resolveTaxSavingsInput(
  /** `useTaxEstimate().canonicalInputs`: the engine inputs of both income scopes. */
  canonicalInputs: { actualOnlyTaxInputs: unknown; includePlannedTaxInputs: unknown } | null | undefined,
  taxMode: "actual" | "forecast",
  yearPosition: "past" | "current" | "future" = "current",
): TaxSavingsInput | null {
  if (!canonicalInputs) return null;
  const planned = taxMode === "forecast" && yearPosition !== "past";
  return planned
    ? { ...(canonicalInputs.includePlannedTaxInputs as TaxSavingsInput), includeProjectedIncome: true }
    : { ...(canonicalInputs.actualOnlyTaxInputs as TaxSavingsInput), includeProjectedIncome: false };
}

/**
 * HSA money that is a real tax benefit, by where the estimate deducts it.
 * Recorded payroll, planned payroll (full-year view only), employer and
 * above-the-line contributions go through the canonical HSA summary once, so
 * the total never exceeds the household's annual limit: payroll fills the
 * limit first, above-the-line money only the room payroll and employer leave.
 */
export function eligibleHsaParts(input: TaxSavingsInput): {
  personalPayroll: number; businessPayroll: number; projectedPayroll: number; aboveLine: number; total: number;
} {
  const c = input.taxSavingsComponents ?? {};
  const personal = Math.min(pos(c.payrollHsaPersonal), pos(input.personalPreTax));
  const business = Math.min(pos(c.payrollHsaBusiness), pos(input.businessPreTax));
  const projected = input.includeProjectedIncome ? Math.min(pos(c.payrollHsaProjected), pos(input.projectedPreTax)) : 0;
  const aboveLine = pos(input.personalNonW2HsaAboveLine) + pos(input.businessNonW2HsaAboveLine);
  const rule = c.hsaEligibility;
  let payrollAllowed = personal + business + projected;
  let aboveLineAllowed = aboveLine;
  if (rule) {
    const summary = computeHsaContributionSummary({
      taxYear: rule.taxYear, coverage: rule.coverage, catchUpEligible: rule.catchUpEligible,
      coveragePeriods: rule.coveragePeriods,
      contributions: [
        { amount: payrollAllowed, contribution_type: "employee_payroll" },
        { amount: aboveLine, contribution_type: "individual" },
        { amount: pos(rule.employer), contribution_type: "employer" },
      ],
    });
    payrollAllowed = summary.deductiblePayroll;
    aboveLineAllowed = summary.deductibleIndividual;
  }
  // Recorded payroll uses the limit before planned payroll does.
  const personalPayroll = Math.min(personal, payrollAllowed);
  const businessPayroll = Math.min(business, payrollAllowed - personalPayroll);
  const projectedPayroll = Math.min(projected, payrollAllowed - personalPayroll - businessPayroll);
  return {
    personalPayroll, businessPayroll, projectedPayroll, aboveLine: aboveLineAllowed,
    total: cents(personalPayroll + businessPayroll + projectedPayroll + aboveLineAllowed),
  };
}

/** The same household with one strategy's deduction removed. */
export function withoutStrategy(input: TaxSavingsInput, strategy: TaxSavingsStrategy): TaxSavingsInput {
  const c = input.taxSavingsComponents ?? {};
  switch (strategy) {
    case "mileage":
      return {
        ...input,
        mileageDeduction: 0,
        seEligibleMileageDeduction: 0,
        businessStateEligibleMileage: 0,
      };
    case "home-office": {
      const total = Math.min(pos(c.homeOffice), pos(input.businessExpenses));
      const seEligible = Math.min(pos(c.seEligibleHomeOffice), total);
      return {
        ...input,
        businessExpenses: input.businessExpenses - total,
        seEligibleBusinessExpenses: input.seEligibleBusinessExpenses == null
          ? undefined
          : Math.max(0, input.seEligibleBusinessExpenses - seEligible),
      };
    }
    case "retirement":
      return {
        ...input,
        businessRetirement: 0,
        businessRetirementQbi: 0,
        personalRetirement: 0,
        annualizedRetirement: 0,
        projectedRetirement: 0,
        projectedSeRetirement: 0,
      };
    case "hsa": {
      // Only the eligible part is removed: money over the limit, or contributed
      // while not eligible, is not a saving and stays as the estimate has it.
      const e = eligibleHsaParts(input);
      const personalAboveLine = Math.min(pos(input.personalNonW2HsaAboveLine), e.aboveLine);
      const businessAboveLine = Math.min(pos(input.businessNonW2HsaAboveLine), e.aboveLine - personalAboveLine);
      return {
        ...input,
        personalNonW2HsaAboveLine: pos(input.personalNonW2HsaAboveLine) - personalAboveLine,
        businessNonW2HsaAboveLine: pos(input.businessNonW2HsaAboveLine) - businessAboveLine,
        personalPreTax: input.personalPreTax - e.personalPayroll,
        personalSection125: Math.max(0, pos(input.personalSection125) - e.personalPayroll),
        businessPreTax: input.businessPreTax - e.businessPayroll,
        businessSection125: Math.max(0, pos(input.businessSection125) - e.businessPayroll),
        projectedPreTax: input.projectedPreTax - e.projectedPayroll,
        projectedSection125: Math.max(0, pos(input.projectedSection125) - e.projectedPayroll),
      };
    }
    case "student-loan-interest":
      return { ...input, studentLoanInterestPaid: 0 };
  }
}

/** No itemized deductions: the standard deduction alone. */
const standardOnly = (input: TaxSavingsInput): TaxSavingsInput => ({
  ...input, deductionType: "standard", itemizedDeductionAmount: 0, itemizedInputs: undefined,
});
/** Itemized deductions whatever their size (the engine's greater-of rule, against a $0 standard). */
const itemizedOnly = (input: TaxSavingsInput): TaxSavingsInput => ({ ...input, standardDeductionOverride: 0 });
/** Neither deduction. */
const noDeduction = (input: TaxSavingsInput): TaxSavingsInput => ({ ...standardOnly(input), standardDeductionOverride: 0 });

/**
 * Deductible amount and federal tax saved for each strategy, for the standard
 * and itemized deductions, and for everything together. Separate figures are
 * each measured against the full estimate, so they overlap where deductions
 * interact and need not add up to the combined total.
 */
export function analyzeTaxSavings(input: TaxSavingsInput): TaxSavingsAnalysis {
  const run = (i: TaxSavingsInput) => {
    const result = computeUnifiedTaxEstimate(i);
    return { ...result, liability: federalLiabilityOf(result.estimate) };
  };
  const current = run(input);
  const c = input.taxSavingsComponents ?? {};

  const deductibleOf: Record<TaxSavingsStrategy, number> = {
    mileage: pos(input.mileageDeduction),
    "home-office": Math.min(pos(c.homeOffice), pos(input.businessExpenses)),
    retirement: pos(current.debug.retirementContributions),
    hsa: eligibleHsaParts(input).total,
    "student-loan-interest": pos(current.estimate.studentLoanInterestDeduction),
  };
  const strategies = {} as Record<TaxSavingsStrategy, SavingsFigure>;
  for (const s of TAX_SAVINGS_STRATEGIES) {
    strategies[s] = {
      deductible: cents(deductibleOf[s]),
      savings: deductibleOf[s] > 0 ? saved(run(withoutStrategy(input, s)).liability, current.liability) : 0,
    };
  }

  const none = run(noDeduction(input));
  const std = run(standardOnly(input));
  const item = run(itemizedOnly(input));
  const itemizedTotal = pos(item.estimate.deductionApplied);

  const bare = TAX_SAVINGS_STRATEGIES.reduce(withoutStrategy, input);
  const bareNone = run(noDeduction(bare)).liability;
  const bareStandard = run(standardOnly(bare)).liability;
  const total = saved(bareNone, current.liability);
  const standardBaseline = Math.min(total, saved(bareNone, bareStandard));

  return {
    liability: cents(current.liability),
    strategies,
    deduction: {
      type: current.estimate.deductionType,
      applied: { deductible: cents(pos(current.estimate.deductionApplied)), savings: saved(none.liability, current.liability) },
      standard: { deductible: cents(pos(std.estimate.deductionApplied)), savings: saved(none.liability, std.liability) },
      itemized: itemizedTotal > 0 ? { deductible: cents(itemizedTotal), savings: saved(none.liability, item.liability) } : null,
      additionalFromItemizing: current.estimate.deductionType === "itemized" ? saved(std.liability, current.liability) : 0,
    },
    headline: { total, standardBaseline, activeStrategies: cents(total - standardBaseline) },
  };
}
