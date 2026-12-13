/**
 * How much of a person's traditional employee retirement deferrals may be
 * left out of federal taxable income.
 *
 * Payroll keeps deducting whatever was elected, so saved paychecks, planned
 * deductions and take-home pay are never changed here. Only the TAX exclusion
 * stops at the person's annual elective-deferral limit; anything above it
 * stays in taxable income and is reported as excess (the same excess the
 * Planner warning shows). Each taxpayer has an own limit: spouses are never
 * pooled, and employer contributions never count toward it.
 *
 * Room is used in order: recorded paycheck deferrals, then planned paycheck
 * deferrals, then employee deferrals recorded outside paychecks that share
 * the same limit.
 *
 * Pure. No records are read or written.
 */
import { isRetirementYearSupported } from "./retirementOpportunityEngine";
import { getCatchUpForDateOfBirth, getEmployeeDeferralLimit } from "./retirementContributionRoom";

export type DeferralTaxpayer = "primary" | "spouse";
export type DeferralByTaxpayer = Record<DeferralTaxpayer, number>;

const TAXPAYERS: DeferralTaxpayer[] = ["primary", "spouse"];
const cents = (x: number) => Math.round(x * 100) / 100;
const pos = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? x : 0;
};
const total = (v: DeferralByTaxpayer) => cents(v.primary + v.spouse);

export const emptyDeferrals = (): DeferralByTaxpayer => ({ primary: 0, spouse: 0 });

/**
 * Each taxpayer's elective-deferral limit for the tax year. The primary
 * taxpayer gets the age-based catch-up from the saved birth date; no spouse
 * birth date is stored, so the spouse gets the base limit. A year without
 * published limits is not limited (never substituted from another year).
 */
export function employeeDeferralExclusionLimits(taxYear: number, dateOfBirth?: string | null): DeferralByTaxpayer {
  if (!isRetirementYearSupported(taxYear)) return { primary: Infinity, spouse: Infinity };
  return {
    primary: getEmployeeDeferralLimit(taxYear, getCatchUpForDateOfBirth(taxYear, dateOfBirth ?? null)),
    spouse: getEmployeeDeferralLimit(taxYear),
  };
}

export interface EmployeeDeferralExclusionInput {
  limit: DeferralByTaxpayer;
  /** Recorded paycheck deferrals (confirmed paychecks and year-to-date catch-ups). */
  confirmed: DeferralByTaxpayer;
  /** Planned paycheck deferrals for the rest of the year. Omit for Actual Only. */
  planned?: DeferralByTaxpayer;
  /** Employee deferrals recorded outside paychecks that share this limit. */
  standalone?: DeferralByTaxpayer;
}

export interface EmployeeDeferralExclusion {
  limit: DeferralByTaxpayer;
  /** Amounts as saved or planned. Payroll deductions and cash flow use these. */
  confirmed: DeferralByTaxpayer;
  planned: DeferralByTaxpayer;
  standalone: DeferralByTaxpayer;
  /** Part of each amount that reduces federal taxable income. */
  confirmedExcluded: number;
  plannedExcluded: number;
  standaloneExcluded: number;
  /** Part of each amount above the limit: stays in taxable income. */
  confirmedExcess: number;
  plannedExcess: number;
  standaloneExcess: number;
  /** Total above the limit, per taxpayer and overall. */
  excessByTaxpayer: DeferralByTaxpayer;
  excess: number;
}

export function computeEmployeeDeferralExclusion(input: EmployeeDeferralExclusionInput): EmployeeDeferralExclusion {
  const excluded = { confirmed: emptyDeferrals(), planned: emptyDeferrals(), standalone: emptyDeferrals() };
  const amounts = { confirmed: emptyDeferrals(), planned: emptyDeferrals(), standalone: emptyDeferrals() };
  const excessByTaxpayer = emptyDeferrals();
  for (const t of TAXPAYERS) {
    const limit = input.limit[t];
    let room = Number.isFinite(limit) ? pos(limit) : Infinity;
    for (const part of ["confirmed", "planned", "standalone"] as const) {
      const amount = pos(input[part]?.[t]);
      const allowed = Math.min(amount, room);
      amounts[part][t] = cents(amount);
      excluded[part][t] = cents(allowed);
      excessByTaxpayer[t] = cents(excessByTaxpayer[t] + amount - allowed);
      room -= allowed;
    }
  }
  const excessOf = (part: "confirmed" | "planned" | "standalone") => cents(total(amounts[part]) - total(excluded[part]));
  return {
    limit: input.limit,
    confirmed: amounts.confirmed,
    planned: amounts.planned,
    standalone: amounts.standalone,
    confirmedExcluded: total(excluded.confirmed),
    plannedExcluded: total(excluded.planned),
    standaloneExcluded: total(excluded.standalone),
    confirmedExcess: excessOf("confirmed"),
    plannedExcess: excessOf("planned"),
    standaloneExcess: excessOf("standalone"),
    excessByTaxpayer,
    excess: total(excessByTaxpayer),
  };
}
