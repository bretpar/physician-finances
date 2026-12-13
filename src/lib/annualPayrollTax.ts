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

  type EmployerState = EmployerPayrollSummary & { ssWagesSoFar: number; wagesSoFar: number; plannedSsWages: number };
  const employers = new Map<string, EmployerState>();
  const employer = (key: string): EmployerState => {
    let e = employers.get(key);
    if (!e) {
      e = {
        key, taxpayer: "primary", wages: 0, socialSecurityWages: 0,
        actualSocialSecurityWithheld: 0, projectedSocialSecurityWithheld: 0, socialSecurityWithheld: 0,
        socialSecurityStopsOn: null, medicareWithheld: 0, additionalMedicareWithheld: 0,
        ssWagesSoFar: 0, wagesSoFar: 0, plannedSsWages: 0,
      };
      employers.set(key, e);
    }
    return e;
  };

  const deferred: Record<Taxpayer, number> = { primary: 0, spouse: 0 };
  const dropped: Record<Taxpayer, number> = { primary: 0, spouse: 0 };
  const limitReachedOn: Record<Taxpayer, string | null> = { primary: null, spouse: null };
  const limitFor = (t: Taxpayer) => pos(input.employeeDeferralLimit?.[t] ?? getEmployeeDeferralLimit(input.taxYear));

  for (const b of input.employers ?? []) {
    const e = employer(b.key);
    e.name = b.name ?? e.name;
    e.taxpayer = b.taxpayer === "spouse" ? "spouse" : "primary";
    const wages = pos(b.actualWages);
    e.wagesSoFar += wages;
    e.ssWagesSoFar = Math.min(wageBase, e.ssWagesSoFar + wages);
    // An employer may not keep more than the annual maximum; anything above
    // it is that employer's error to refund, not a return credit.
    e.actualSocialSecurityWithheld = Math.min(maximum, e.actualSocialSecurityWithheld + pos(b.actualSocialSecurityWithheld));
    deferred[e.taxpayer] += pos(b.actualEmployeeDeferrals);
  }

  const ordered = [...input.paychecks].sort((a, b) => a.date.localeCompare(b.date));
  const paychecks: ReconciledPaycheck[] = [];
  for (const p of ordered) {
    const e = employer(p.employerKey);
    const wages = pos(p.ficaWages);
    const ssWages = Math.min(wages, Math.max(0, wageBase - e.ssWagesSoFar));
    // Never push one employer past the annual maximum it may withhold.
    // Cumulative rounding: planned withholding always sums to 6.2% of planned wages.
    const ss = Math.max(0, Math.min(
      cents((e.plannedSsWages + ssWages) * EMPLOYEE_SOCIAL_SECURITY_RATE) - e.projectedSocialSecurityWithheld,
      cents(maximum - e.actualSocialSecurityWithheld - e.projectedSocialSecurityWithheld),
    ));
    e.plannedSsWages += ssWages;
    const overBefore = Math.max(0, e.wagesSoFar - EMPLOYER_ADDITIONAL_MEDICARE_WITHHOLDING_THRESHOLD);
    const overAfter = Math.max(0, e.wagesSoFar + wages - EMPLOYER_ADDITIONAL_MEDICARE_WITHHOLDING_THRESHOLD);
    const additionalMedicare = cents(cents(overAfter * ADDITIONAL_MEDICARE_TAX_RATE) - cents(overBefore * ADDITIONAL_MEDICARE_TAX_RATE));
    const medicare = cents(wages * REGULAR_MEDICARE_TAX_RATE);

    const limit = limitFor(e.taxpayer);
    const wanted = pos(p.employeeDeferral);
    const allowed = Math.min(wanted, Math.max(0, limit - deferred[e.taxpayer]));
    deferred[e.taxpayer] += allowed;
    dropped[e.taxpayer] += wanted - allowed;
    if (wanted > 0 && allowed < wanted && !limitReachedOn[e.taxpayer]) limitReachedOn[e.taxpayer] = p.date;

    const reachedNow = wages > 0 && ssWages < wages;
    if (reachedNow && !e.socialSecurityStopsOn) e.socialSecurityStopsOn = p.date;
    e.ssWagesSoFar += ssWages;
    e.wagesSoFar += wages;
    e.projectedSocialSecurityWithheld = cents(e.projectedSocialSecurityWithheld + ss);

    e.medicareWithheld = cents(e.medicareWithheld + medicare);
    e.additionalMedicareWithheld = cents(e.additionalMedicareWithheld + additionalMedicare);

    paychecks.push({
      id: p.id, date: p.date, employerKey: p.employerKey, ficaWages: wages,
      socialSecurityWages: ssWages, socialSecurity: cents(ss), medicare, additionalMedicare,
      employeeDeferral: cents(allowed), socialSecurityCeilingReached: reachedNow,
    });
  }

  const employerRows: EmployerPayrollSummary[] = [...employers.values()].map(({ ssWagesSoFar, wagesSoFar, plannedSsWages, ...e }) => ({
    ...e,
    wages: cents(wagesSoFar),
    socialSecurityWages: cents(ssWagesSoFar),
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
