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
 * Room is used in order: recorded paycheck deferrals, then employee deferrals
 * recorded on business income (1099 / K-1 records), then planned paycheck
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
  /**
   * Employee deferrals recorded on business income records that share this
   * limit (traditional and Roth together), including money held pending
   * verification. They only use room here: their deduction is the business
   * retirement deduction and is never taken or reduced by this calculation.
   */
  businessLinked?: DeferralByTaxpayer;
  /** Planned paycheck deferrals for the rest of the year. Omit for Actual Only. */
  planned?: DeferralByTaxpayer;
  /** Employee deferrals recorded outside paychecks that share this limit. */
  standalone?: DeferralByTaxpayer;
  /**
   * Roth deferrals that share the same limit. They never reduce taxable
   * income, so they are not part of the amounts above; they use the limit
   * first, which keeps the tax estimate on the cautious side when a person's
   * traditional and Roth deferrals together go past it.
   */
  roth?: DeferralByTaxpayer;
}

export interface EmployeeDeferralExclusion {
  limit: DeferralByTaxpayer;
  /** Amounts as saved or planned. Payroll deductions and cash flow use these. */
  confirmed: DeferralByTaxpayer;
  planned: DeferralByTaxpayer;
  standalone: DeferralByTaxpayer;
  /** Business-linked employee deferrals counted against the limit (room only), and the part above it. */
  businessLinked: DeferralByTaxpayer;
  businessLinkedExcess: number;
  /** Part of each amount that reduces federal taxable income. */
  confirmedExcluded: number;
  plannedExcluded: number;
  standaloneExcluded: number;
  /** Part of each amount above the limit: stays in taxable income. */
  confirmedExcess: number;
  plannedExcess: number;
  standaloneExcess: number;
  /** Total above the limit, per taxpayer and overall (traditional and Roth together). */
  excessByTaxpayer: DeferralByTaxpayer;
  excess: number;
  /** Roth deferrals counted against the limit, and the part of them above it. */
  roth: DeferralByTaxpayer;
  rothExcess: number;
}

export function computeEmployeeDeferralExclusion(input: EmployeeDeferralExclusionInput): EmployeeDeferralExclusion {
  const excluded = { confirmed: emptyDeferrals(), planned: emptyDeferrals(), standalone: emptyDeferrals() };
  const amounts = { confirmed: emptyDeferrals(), planned: emptyDeferrals(), standalone: emptyDeferrals() };
  const excessByTaxpayer = emptyDeferrals();
  const roth = emptyDeferrals();
  const businessLinked = emptyDeferrals();
  let rothExcess = 0;
  let businessLinkedExcess = 0;
  for (const t of TAXPAYERS) {
    const limit = input.limit[t];
    let room = Number.isFinite(limit) ? pos(limit) : Infinity;
    const rothAmount = pos(input.roth?.[t]);
    const rothAllowed = Math.min(rothAmount, room);
    roth[t] = cents(rothAmount);
    rothExcess = cents(rothExcess + rothAmount - rothAllowed);
    excessByTaxpayer[t] = cents(excessByTaxpayer[t] + rothAmount - rothAllowed);
    room -= rothAllowed;
    const usePart = (part: "confirmed" | "planned" | "standalone") => {
      const amount = pos(input[part]?.[t]);
      const allowed = Math.min(amount, room);
      amounts[part][t] = cents(amount);
      excluded[part][t] = cents(allowed);
      excessByTaxpayer[t] = cents(excessByTaxpayer[t] + amount - allowed);
      room -= allowed;
    };
    usePart("confirmed");
    // Recorded on business income: uses room after recorded paychecks, before anything planned.
    const businessAmount = pos(input.businessLinked?.[t]);
    const businessAllowed = Math.min(businessAmount, room);
    businessLinked[t] = cents(businessAmount);
    businessLinkedExcess = cents(businessLinkedExcess + businessAmount - businessAllowed);
    excessByTaxpayer[t] = cents(excessByTaxpayer[t] + businessAmount - businessAllowed);
    room -= businessAllowed;
    usePart("planned");
    usePart("standalone");
  }
  const excessOf = (part: "confirmed" | "planned" | "standalone") => cents(total(amounts[part]) - total(excluded[part]));
  return {
    limit: input.limit,
    confirmed: amounts.confirmed,
    planned: amounts.planned,
    standalone: amounts.standalone,
    businessLinked,
    businessLinkedExcess,
    confirmedExcluded: total(excluded.confirmed),
    plannedExcluded: total(excluded.planned),
    standaloneExcluded: total(excluded.standalone),
    confirmedExcess: excessOf("confirmed"),
    plannedExcess: excessOf("planned"),
    standaloneExcess: excessOf("standalone"),
    excessByTaxpayer,
    excess: total(excessByTaxpayer),
    roth,
    rothExcess,
  };
}
