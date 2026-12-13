/**
 * Annual payroll-tax reconciliation for one tax year.
 *
 * Walks paychecks in date order with the year's own rules and answers what a
 * per-paycheck figure cannot:
 *   • each employer stops withholding Social Security at the annual wage base,
 *     counted separately per employer (an employer ignores other jobs);
 *   • one taxpayer with several unrelated employers can have more than the
 *     annual maximum withheld in total — the difference is a credit on the
 *     federal return (Schedule 3), never extra take-home pay;
 *   • regular Medicare has no ceiling; each employer adds the 0.9% only on its
 *     own wages above $200,000, and the household liability is settled
 *     separately on Form 8959 (`computeAdditionalMedicareTax`);
 *   • W-2 Social Security wages use up the wage base before self-employment;
 *   • employee deferrals share one annual limit per person across employers.
 *
 * Pure and read-only: it never changes a saved paycheck or Planner row.
 * Employers are treated as unrelated (no common-paymaster handling).
 */
import { getTaxYearConfig, type FilingStatus } from "./taxBrackets";
import { getEmployeeDeferralLimit } from "./retirementContributionRoom";
import { walkPayrollTax } from "../../supabase/functions/_shared/payrollTaxCore";
import {
  computeAdditionalMedicareTax,
  ADDITIONAL_MEDICARE_TAX_RATE,
  REGULAR_MEDICARE_TAX_RATE,
  EMPLOYER_ADDITIONAL_MEDICARE_WITHHOLDING_THRESHOLD,
} from "./additionalMedicare";

export const EMPLOYEE_SOCIAL_SECURITY_RATE = 0.062;

export type Taxpayer = "primary" | "spouse";

const pos = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const cents = (n: number) => Math.round(n * 100) / 100;

export interface PayrollEmployerBaseline {
  /** Stable employer key (company id, else normalized name). */
  key: string;
  name?: string;
  taxpayer?: Taxpayer;
  /** Recorded Social Security / Medicare wages already paid this year (gross minus Section 125). */
  actualWages?: number;
  /** Social Security actually recorded as withheld on those paychecks. */
  actualSocialSecurityWithheld?: number;
  /** Employee deferrals already recorded this year. */
  actualEmployeeDeferrals?: number;
}

export interface PlannedPayrollPaycheck {
  /** Caller's own id, returned untouched. */
  id?: string;
  date: string;
  employerKey: string;
  /** Gross minus Section 125 deductions. */
  ficaWages: number;
  /** Planned employee deferral on this paycheck. */
  employeeDeferral?: number;
  /** Saved per-paycheck Social Security / regular Medicare. Omitted = estimated from wages. */
  savedSocialSecurity?: number | null;
  savedMedicare?: number | null;
  /** Amounts entered for this one paycheck: kept exactly; wages still count toward the limits. */
  fixed?: boolean;
}

export interface ReconciledPaycheck {
  id?: string;
  date: string;
  employerKey: string;
  ficaWages: number;
  socialSecurityWages: number;
  socialSecurity: number;
  medicare: number;
  additionalMedicare: number;
  /** Deferral after the shared annual limit. */
  employeeDeferral: number;
  /** True on the paycheck where this employer's Social Security wages reach the base. */
  socialSecurityCeilingReached: boolean;
}

export interface EmployerPayrollSummary {
  key: string;
  name?: string;
  taxpayer: Taxpayer;
  wages: number;
  socialSecurityWages: number;
  /** Recorded so far. */
  actualSocialSecurityWithheld: number;
  /** Expected on planned paychecks. */
  projectedSocialSecurityWithheld: number;
  socialSecurityWithheld: number;
  /** First planned pay date with no (or reduced) Social Security; null = not reached in this plan. */
  socialSecurityStopsOn: string | null;
  medicareWithheld: number;
  additionalMedicareWithheld: number;
}

export interface TaxpayerPayrollSummary {
  taxpayer: Taxpayer;
  employerCount: number;
  socialSecurityWages: number;
  socialSecurityWithheld: number;
  /** One person's annual maximum: wage base × 6.2%. */
  socialSecurityMaximum: number;
  /** Excess already established by recorded paychecks alone. */
  actualExcessSocialSecurityCredit: number;
  /** Full-year excess across unrelated employers — a federal return credit. */
  anticipatedExcessSocialSecurityCredit: number;
  /** Wage base still open to self-employment earnings after W-2 wages. */
  socialSecurityBaseLeftForSelfEmployment: number;
  employeeDeferralLimit: number;
  employeeDeferrals: number;
  /** Planned deferrals dropped because the shared limit was reached. */
  employeeDeferralsOverLimit: number;
  employeeDeferralLimitReachedOn: string | null;
}

export interface AnnualPayrollTaxReconciliation {
  taxYear: number;
  socialSecurityWageBase: number;
  paychecks: ReconciledPaycheck[];
  employers: EmployerPayrollSummary[];
  taxpayers: TaxpayerPayrollSummary[];
  /** Household total across both taxpayers. Not a deposit, not a payment. */
  anticipatedExcessSocialSecurityCredit: number;
  additionalMedicare: {
    /** Household liability on wages and self-employment (Form 8959). */
    liability: number;
    /** What employers are expected to withhold under the per-employer $200,000 rule. */
    withheld: number;
    /** liability − withheld: positive = owed with the return, negative = credit. */
    balance: number;
  };
}

export function reconcileAnnualPayrollTax(input: {
  taxYear: number;
  filingStatus: FilingStatus;
  employers?: ReadonlyArray<PayrollEmployerBaseline>;
  paychecks: ReadonlyArray<PlannedPayrollPaycheck>;
  /** Household net self-employment earnings (after the 92.35% factor). */
  selfEmploymentBase?: number;
  /** Per-person deferral limit including any catch-up; defaults to the year's base limit. */
  employeeDeferralLimit?: Partial<Record<Taxpayer, number>>;
}): AnnualPayrollTaxReconciliation {
  const wageBase = pos(getTaxYearConfig(input.taxYear).ssWageBase);
  const maximum = cents(wageBase * EMPLOYEE_SOCIAL_SECURITY_RATE);

  const deferred: Record<Taxpayer, number> = { primary: 0, spouse: 0 };
  const dropped: Record<Taxpayer, number> = { primary: 0, spouse: 0 };
  const limitReachedOn: Record<Taxpayer, string | null> = { primary: null, spouse: null };
  const limitFor = (t: Taxpayer) => pos(input.employeeDeferralLimit?.[t] ?? getEmployeeDeferralLimit(input.taxYear));

  const meta = new Map<string, { name?: string; taxpayer: Taxpayer }>();
  for (const b of input.employers ?? []) {
    const taxpayer: Taxpayer = b.taxpayer === "spouse" ? "spouse" : "primary";
    meta.set(b.key, { name: b.name ?? meta.get(b.key)?.name, taxpayer });
    deferred[taxpayer] += pos(b.actualEmployeeDeferrals);
  }
  const taxpayerOf = (key: string): Taxpayer => meta.get(key)?.taxpayer ?? "primary";

  // The one dated walk shared with the Planner and the scheduled conversion job.
  const walk = walkPayrollTax({
    wageBase,
    employers: (input.employers ?? []).map((b) => ({
      key: b.key, actualWages: b.actualWages, actualSocialSecurityWithheld: b.actualSocialSecurityWithheld,
    })),
    paychecks: input.paychecks,
  });

  // Employee deferrals share one annual limit per person across employers.
  const ordered = input.paychecks.map((p, i) => ({ p, i })).sort((a, b) => a.p.date.localeCompare(b.p.date) || a.i - b.i);
  const paychecks: ReconciledPaycheck[] = ordered.map(({ p }, i) => {
    const t = taxpayerOf(p.employerKey);
    const wanted = pos(p.employeeDeferral);
    const allowed = Math.min(wanted, Math.max(0, limitFor(t) - deferred[t]));
    deferred[t] += allowed;
    dropped[t] += wanted - allowed;
    if (wanted > 0 && allowed < wanted && !limitReachedOn[t]) limitReachedOn[t] = p.date;
    return { ...walk.paychecks[i], employeeDeferral: cents(allowed) };
  });

  const employerRows: EmployerPayrollSummary[] = walk.employers.map((e) => ({
    ...e,
    name: meta.get(e.key)?.name,
    taxpayer: taxpayerOf(e.key),
    wages: cents(e.wages),
    socialSecurityWages: cents(e.socialSecurityWages),
    socialSecurityWithheld: cents(e.actualSocialSecurityWithheld + e.projectedSocialSecurityWithheld),
  }));

  const taxpayers: TaxpayerPayrollSummary[] = (["primary", "spouse"] as Taxpayer[])
    .map((t) => {
      const rows = employerRows.filter((e) => e.taxpayer === t);
      const withheld = cents(rows.reduce((s, e) => s + e.socialSecurityWithheld, 0));
      const actualWithheld = cents(rows.reduce((s, e) => s + e.actualSocialSecurityWithheld, 0));
      const ssWages = cents(rows.reduce((s, e) => s + e.socialSecurityWages, 0));
      // The credit exists only with two or more employers.
      const several = rows.filter((e) => e.socialSecurityWithheld > 0).length > 1;
      const severalActual = rows.filter((e) => e.actualSocialSecurityWithheld > 0).length > 1;
      return {
        taxpayer: t,
        employerCount: rows.length,
        socialSecurityWages: ssWages,
        socialSecurityWithheld: withheld,
        socialSecurityMaximum: maximum,
        actualExcessSocialSecurityCredit: severalActual ? cents(Math.max(0, actualWithheld - maximum)) : 0,
        anticipatedExcessSocialSecurityCredit: several ? cents(Math.max(0, withheld - maximum)) : 0,
        socialSecurityBaseLeftForSelfEmployment: cents(Math.max(0, wageBase - ssWages)),
        employeeDeferralLimit: limitFor(t),
        employeeDeferrals: cents(deferred[t]),
        employeeDeferralsOverLimit: cents(dropped[t]),
        employeeDeferralLimitReachedOn: limitReachedOn[t],
      };
    })
    .filter((t) => t.employerCount > 0);

  const medicareWages = employerRows.reduce((s, e) => s + e.wages, 0);
  const liability = cents(computeAdditionalMedicareTax({
    filingStatus: input.filingStatus,
    taxYear: input.taxYear,
    medicareWages,
    selfEmploymentBase: pos(input.selfEmploymentBase),
  }).total);
  // Recorded wages above $200,000 at one employer were withheld on as well.
  const withheld = cents(employerRows.reduce(
    (s, e) => s + Math.max(0, e.wages - EMPLOYER_ADDITIONAL_MEDICARE_WITHHOLDING_THRESHOLD) * ADDITIONAL_MEDICARE_TAX_RATE, 0));

  return {
    taxYear: input.taxYear,
    socialSecurityWageBase: wageBase,
    paychecks,
    employers: employerRows,
    taxpayers,
    anticipatedExcessSocialSecurityCredit: cents(taxpayers.reduce((s, t) => s + t.anticipatedExcessSocialSecurityCredit, 0)),
    additionalMedicare: { liability, withheld, balance: cents(liability - withheld) },
  };
}
