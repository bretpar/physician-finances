/**
 * Tax Savings: contribution totals vs. personally deductible amounts.
 *
 * Employer-funded contributions (employer HSA, employer 401(k) match / profit
 * sharing) count toward plan contribution totals and annual limits, but they
 * are NOT an additional deduction against the individual's taxable income —
 * the employee never paid tax on those dollars in the first place.
 *
 * Every Tax Savings surface must read `contributionTotal` for limit/tracking
 * display and `personalDeduction` for anything labelled as a deduction or
 * tax saving.
 */

export interface RetirementSavingsInput {
  /** Annualized total from standalone (self-directed) retirement contributions. */
  standaloneAnnualizedTotal: number;
  /** Employee-side (`retirement_401k`) amounts recorded on income entries. */
  paycheckEmployeeTotal: number;
  /** The part of `paycheckEmployeeTotal` that reduces taxable income (no Roth). Absent = all of it, as before. */
  paycheckEmployeePretaxTotal?: number;
  /** Employer-side (`employer_retirement_contribution`) amounts on income entries. */
  paycheckEmployerTotal: number;
}

export interface RetirementSavingsSummary {
  standaloneTotal: number;
  employeeTotal: number;
  employerTotal: number;
  /** Everything contributed to retirement plans (used for totals/limits). */
  contributionTotal: number;
  /** Only amounts that reduce the individual's taxable income. */
  personalDeduction: number;
}

const nonNeg = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

export function computeRetirementSavingsSummary(
  input: RetirementSavingsInput,
): RetirementSavingsSummary {
  const standaloneTotal = nonNeg(Number(input.standaloneAnnualizedTotal));
  const employeeTotal = nonNeg(Number(input.paycheckEmployeeTotal));
  const employerTotal = nonNeg(Number(input.paycheckEmployerTotal));

  return {
    standaloneTotal,
    employeeTotal,
    employerTotal,
    contributionTotal: standaloneTotal + employeeTotal + employerTotal,
    // Employer contributions are excluded — they never reduce personal
    // taxable income a second time.
    personalDeduction: standaloneTotal + (input.paycheckEmployeePretaxTotal == null ? employeeTotal : nonNeg(Number(input.paycheckEmployeePretaxTotal))),
  };
}

/**
 * Retirement deduction the tax estimate itself applies for the active income
 * scope: traditional employee deferrals within the annual limit, deductible
 * standalone and IRA contributions, and self-employed employer contributions.
 * Roth, W-2 employer matches, pension deductions and excess amounts never enter
 * that figure. Null while no estimate is available.
 */
export function engineRetirementDeduction(
  debug: { retirementContributions?: number } | null | undefined,
): number | null {
  if (!debug) return null;
  const n = Number(debug.retirementContributions);
  return Number.isFinite(n) ? Math.max(0, n) : null;
}

/** Name of the income scope a Tax Savings figure is based on. */
export function taxSavingsScopeLabel(
  taxMode: "actual" | "forecast",
  yearPosition: "past" | "current" | "future" = "current",
): string {
  if (yearPosition === "past") return "Recorded actuals";
  if (yearPosition === "future") return "Full-year projection";
  return taxMode === "forecast" ? "Planned Income" : "Actual Only";
}
