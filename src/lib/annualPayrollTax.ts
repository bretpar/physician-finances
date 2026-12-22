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
 *     Saved payroll elections are never reduced here: unrelated employers do
 *     not stop each other's contributions, so the projected excess is
 *     reported and a contribution change is recommended separately.
 *
 * Pure and read-only: it never changes a saved paycheck or Planner row.
 * Employers are treated as unrelated (no common-paymaster handling).
 */
import { getTaxYearConfig, type FilingStatus } from "./taxBrackets";
import { getEmployeeDeferralLimit } from "./retirementContributionRoom";
import { walkPayrollTax, payrollTaxpayerOfKey } from "../../supabase/functions/_shared/payrollTaxCore";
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
  /** Employer contributions already recorded this year. Never part of the employee limit. */
  actualEmployerContributions?: number;
}

export interface PlannedPayrollPaycheck {
  /** Caller's own id, returned untouched. */
  id?: string;
  date: string;
  employerKey: string;
  /** Gross minus Section 125 deductions. */
  ficaWages: number;
  /** Planned employee deferral on this paycheck (the saved payroll election). */
  employeeDeferral?: number;
  /** Planned employer contribution on this paycheck. Separate from the employee limit. */
  employerContribution?: number;
  /** Saved per-paycheck Social Security / regular Medicare. Omitted = estimated from wages. */
  savedSocialSecurity?: number | null;
  savedMedicare?: number | null;
  /** Amounts entered for this one paycheck: kept exactly; wages still count toward the limits. */
  fixed?: boolean;
  /** Only one of the two was entered for this paycheck; the other stays calculated. */
  fixedSocialSecurity?: boolean;
  fixedMedicare?: boolean;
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
  /** The saved payroll election, exactly as planned. Never reduced here. */
  employeeDeferral: number;
  /** Part of this paycheck's deferral that goes past the person's annual limit. */
  employeeDeferralOverLimit: number;
  /** True on the paycheck where this employer's Social Security wages reach the base. */
  socialSecurityCeilingReached: boolean;
}

export interface EmployerPayrollSummary {
  key: string;
  name?: string;
  taxpayer: Taxpayer;
  wages: number;
  socialSecurityWages: number;
  /** Social Security wages of recorded paychecks alone (up to the wage base). */
  actualSocialSecurityWages: number;
  /** Recorded so far. */
  actualSocialSecurityWithheld: number;
  /** Expected on planned paychecks. */
  projectedSocialSecurityWithheld: number;
  socialSecurityWithheld: number;
  /**
   * Recorded Social Security above the annual maximum at THIS employer alone.
   * A payroll error the employer must refund — never part of the federal credit.
   */
  socialSecurityOverWithheld: number;
  /** First planned pay date with no (or reduced) Social Security; null = not reached in this plan. */
  socialSecurityStopsOn: string | null;
  medicareWithheld: number;
  additionalMedicareWithheld: number;
}

export interface TaxpayerPayrollSummary {
  taxpayer: Taxpayer;
  employerCount: number;
  socialSecurityWages: number;
  /** This person's Social Security wages on recorded paychecks alone. */
  actualSocialSecurityWages: number;
  socialSecurityWithheld: number;
  /** Recorded so far (each employer counted up to the annual maximum). */
  actualSocialSecurityWithheld: number;
  /** Expected on the paychecks still planned this year. */
  projectedSocialSecurityWithheld: number;
  /** Recorded above the annual maximum at a single employer: a payroll error to correct with that employer, not a credit. */
  singleEmployerOverWithholding: number;
  /** One person's annual maximum: wage base × 6.2%. */
  socialSecurityMaximum: number;
  /** Excess already established by recorded paychecks alone. */
  actualExcessSocialSecurityCredit: number;
  /** Full-year excess across unrelated employers — a federal return credit. */
  anticipatedExcessSocialSecurityCredit: number;
  /** Wage base still open to self-employment earnings after W-2 wages. */
  socialSecurityBaseLeftForSelfEmployment: number;
  /** One person's annual employee limit across all employers (catch-up included when supplied). */
  employeeDeferralLimit: number;
  /** Recorded plus planned employee deferrals at the saved payroll elections. */
  employeeDeferrals: number;
  /** Recorded so far. */
  actualEmployeeDeferrals: number;
  /** Limit not used by recorded and planned deferrals. */
  employeeDeferralRemainingCapacity: number;
  /** Projected excess: planned deferrals above the limit if no election changes. */
  employeeDeferralsOverLimit: number;
  /** First planned pay date whose deferral goes past the limit. */
  employeeDeferralLimitReachedOn: string | null;
  /** Recorded plus planned employer contributions. Separate from the employee limit. */
  employerContributions: number;
}

export interface AnnualPayrollTaxReconciliation {
  taxYear: number;
  socialSecurityWageBase: number;
  paychecks: ReconciledPaycheck[];
  employers: EmployerPayrollSummary[];
  taxpayers: TaxpayerPayrollSummary[];
  /** Household total across both taxpayers. Not a deposit, not a payment. */
  anticipatedExcessSocialSecurityCredit: number;
  /** Household credit already established by recorded paychecks alone. */
  actualExcessSocialSecurityCredit: number;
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
  const recordedDeferrals: Record<Taxpayer, number> = { primary: 0, spouse: 0 };
  const employerMoney: Record<Taxpayer, number> = { primary: 0, spouse: 0 };
  const limitReachedOn: Record<Taxpayer, string | null> = { primary: null, spouse: null };
  const limitFor = (t: Taxpayer) => pos(input.employeeDeferralLimit?.[t] ?? getEmployeeDeferralLimit(input.taxYear));

  const meta = new Map<string, { name?: string; taxpayer: Taxpayer }>();
  for (const b of input.employers ?? []) {
    const taxpayer: Taxpayer = b.taxpayer === "spouse" ? "spouse" : "primary";
    meta.set(b.key, { name: b.name ?? meta.get(b.key)?.name, taxpayer });
    deferred[taxpayer] += pos(b.actualEmployeeDeferrals);
    recordedDeferrals[taxpayer] += pos(b.actualEmployeeDeferrals);
    employerMoney[taxpayer] += pos(b.actualEmployerContributions);
  }
  const taxpayerOf = (key: string): Taxpayer => meta.get(key)?.taxpayer ?? payrollTaxpayerOfKey(key);

  // The one dated walk shared with the Planner and the scheduled conversion job.
  const walk = walkPayrollTax({
    wageBase,
    employers: (input.employers ?? []).map((b) => ({
      key: b.key, actualWages: b.actualWages, actualSocialSecurityWithheld: b.actualSocialSecurityWithheld,
    })),
    paychecks: input.paychecks,
  });

  // Employee deferrals share one annual limit per person across employers.
  // The saved elections are counted as planned; what goes past the limit is
  // reported, never silently removed.
  const ordered = input.paychecks.map((p, i) => ({ p, i })).sort((a, b) => a.p.date.localeCompare(b.p.date) || a.i - b.i);
  const paychecks: ReconciledPaycheck[] = ordered.map(({ p }, i) => {
    const t = taxpayerOf(p.employerKey);
    const wanted = pos(p.employeeDeferral);
    const within = Math.min(wanted, Math.max(0, limitFor(t) - deferred[t]));
    deferred[t] += wanted;
    employerMoney[t] += pos(p.employerContribution);
    if (wanted > 0 && within < wanted && !limitReachedOn[t]) limitReachedOn[t] = p.date;
    return { ...walk.paychecks[i], employeeDeferral: cents(wanted), employeeDeferralOverLimit: cents(wanted - within) };
  });

  // What each employer recorded before the one-employer maximum was applied.
  const recordedSocialSecurity = new Map<string, number>();
  const recordedWages = new Map<string, number>();
  for (const b of input.employers ?? []) {
    recordedSocialSecurity.set(b.key, (recordedSocialSecurity.get(b.key) ?? 0) + pos(b.actualSocialSecurityWithheld));
    recordedWages.set(b.key, (recordedWages.get(b.key) ?? 0) + pos(b.actualWages));
  }
  const employerRows: EmployerPayrollSummary[] = walk.employers.map((e) => ({
    ...e,
    socialSecurityOverWithheld: cents(Math.max(0, (recordedSocialSecurity.get(e.key) ?? 0) - maximum)),
    actualSocialSecurityWages: cents(Math.min(wageBase, recordedWages.get(e.key) ?? 0)),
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
        actualSocialSecurityWages: cents(rows.reduce((s, e) => s + e.actualSocialSecurityWages, 0)),
        socialSecurityWithheld: withheld,
        actualSocialSecurityWithheld: actualWithheld,
        projectedSocialSecurityWithheld: cents(withheld - actualWithheld),
        singleEmployerOverWithholding: cents(rows.reduce((s, e) => s + e.socialSecurityOverWithheld, 0)),
        socialSecurityMaximum: maximum,
        actualExcessSocialSecurityCredit: severalActual ? cents(Math.max(0, actualWithheld - maximum)) : 0,
        anticipatedExcessSocialSecurityCredit: several ? cents(Math.max(0, withheld - maximum)) : 0,
        socialSecurityBaseLeftForSelfEmployment: cents(Math.max(0, wageBase - ssWages)),
        employeeDeferralLimit: limitFor(t),
        employeeDeferrals: cents(deferred[t]),
        actualEmployeeDeferrals: cents(recordedDeferrals[t]),
        employeeDeferralRemainingCapacity: cents(Math.max(0, limitFor(t) - deferred[t])),
        employeeDeferralsOverLimit: cents(Math.max(0, deferred[t] - limitFor(t))),
        employeeDeferralLimitReachedOn: limitReachedOn[t],
        employerContributions: cents(employerMoney[t]),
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
    actualExcessSocialSecurityCredit: cents(taxpayers.reduce((s, t) => s + t.actualExcessSocialSecurityCredit, 0)),
    additionalMedicare: { liability, withheld, balance: cents(liability - withheld) },
  };
}

/**
 * What a W-2 year-to-date summary still adds to its employer's payroll
 * position once the paychecks recorded inside its period are counted on
 * their own: the summary's amounts minus those paychecks', never below zero.
 * Wages and withholding are reduced by the same paychecks, so neither is
 * counted twice and neither is dropped.
 */
export function ytdPayrollResidual(input: {
  /** Summary gross and Section 125 after the same overlap was removed. */
  residualGross: number;
  residualSection125: number;
  summarySocialSecurityWithheld: number;
  summaryMedicareWithheld: number;
  overlappingPaychecks: ReadonlyArray<{ ss_withholding?: unknown; medicare_withholding?: unknown }>;
}): { ficaWages: number; socialSecurityWithheld: number; medicareWithheld: number } {
  const overlap = (key: "ss_withholding" | "medicare_withholding") =>
    input.overlappingPaychecks.reduce((s, e) => s + pos(e[key]), 0);
  return {
    ficaWages: cents(Math.max(0, pos(input.residualGross) - pos(input.residualSection125))),
    socialSecurityWithheld: cents(Math.max(0, pos(input.summarySocialSecurityWithheld) - overlap("ss_withholding"))),
    medicareWithheld: cents(Math.max(0, pos(input.summaryMedicareWithheld) - overlap("medicare_withholding"))),
  };
}

/**
 * Social Security / Medicare typed in for ONE planned paycheck (a saved
 * single-paycheck override). Returned exactly as saved — an explicit $0 is an
 * override too — and `null` when the amount is still the calculated one.
 * Bonuses and totals without a Social Security / Medicare split are not
 * overrides: they carry no entered figure to respect.
 */
export function plannedWithholdingOverrides(p: {
  type?: string;
  stateSeparate?: boolean;
  ssWithholding?: number | null;
  medicareWithholding?: number | null;
  payrollTax?: { socialSecurityFixed?: boolean; medicareFixed?: boolean } | null;
}): { socialSecurity: number | null; medicare: number | null } {
  const entered = p.type !== "bonus" && !!p.stateSeparate && !!p.payrollTax;
  return {
    socialSecurity: entered && p.payrollTax!.socialSecurityFixed ? pos(p.ssWithholding) : null,
    medicare: entered && p.payrollTax!.medicareFixed ? pos(p.medicareWithholding) : null,
  };
}

/**
 * A priced planned W-2 paycheck as the annual reconciliation walks it: the
 * same saved amounts and typed-in flags the Planner's own pass used, so both
 * arrive at one Social Security and Medicare figure per paycheck. Bonuses and
 * totals without a Social Security / Medicare split carry no figure:
 * `classified` is false and the reconciliation estimates them as before.
 */
export function plannedPayrollWalkAmounts(p: {
  type?: string;
  stateSeparate?: boolean;
  payrollTax?: {
    savedSocialSecurity?: number | null; savedMedicare?: number | null;
    socialSecurityFixed?: boolean; medicareFixed?: boolean;
    socialSecurityCalculated?: boolean; medicareCalculated?: boolean;
  } | null;
}): { classified: false } | { classified: true; savedSocialSecurity: number | null; savedMedicare: number | null; fixedSocialSecurity: boolean; fixedMedicare: boolean } {
  const t = p.payrollTax;
  if (p.type === "bonus" || !p.stateSeparate || !t) return { classified: false };
  return {
    classified: true,
    savedSocialSecurity: t.socialSecurityCalculated ? null : pos(t.savedSocialSecurity),
    savedMedicare: t.medicareCalculated ? null : pos(t.savedMedicare),
    fixedSocialSecurity: !!t.socialSecurityFixed,
    fixedMedicare: !!t.medicareFixed,
  };
}

/**
 * The excess Social Security credit as the tax estimate applies it: a federal
 * payment credit of its own, split into the part recorded paychecks already
 * establish and the part still expected from planned paychecks. Each spouse is
 * measured against their own maximum; the two parts always add up to the
 * full-year credit, so it can only be applied once.
 */
export function excessSocialSecurityCredits(
  reconciliation: Pick<AnnualPayrollTaxReconciliation, "actualExcessSocialSecurityCredit" | "anticipatedExcessSocialSecurityCredit"> | null | undefined,
): { actual: number; projected: number } {
  const actual = cents(pos(reconciliation?.actualExcessSocialSecurityCredit));
  return { actual, projected: cents(Math.max(0, pos(reconciliation?.anticipatedExcessSocialSecurityCredit) - actual)) };
}

/* ─── Contribution adjustment recommendation ─── */

export interface DeferralAdjustmentRecommendation {
  taxpayer: Taxpayer;
  employeeDeferralLimit: number;
  /** Recorded plus planned deferrals at the saved elections. */
  projectedDeferrals: number;
  projectedExcess: number;
  /** First pay date the suggested amounts would apply from. */
  effectiveFrom: string;
  /** Excess that paychecks from `effectiveFrom` can no longer absorb (already contributed). */
  unresolvedExcess: number;
  employers: Array<{
    employerKey: string;
    name?: string;
    /** Planned paychecks on or after `effectiveFrom`. */
    paychecks: number;
    /** Average saved election on those paychecks. */
    currentPerPaycheck: number;
    /** Election that keeps the year at the limit when every listed employer changes. */
    suggestedPerPaycheck: number;
  }>;
}

/**
 * A SEPARATE suggestion for a person whose saved elections go past the annual
 * employee limit: lower each employer's election by the same share from a pay
 * date onward. Nothing is applied — the plan keeps the saved elections until
 * the user confirms a dated change on the schedule itself, which is what moves
 * take-home pay, taxable wages and the retirement projection.
 */
export function recommendDeferralAdjustments(
  reconciliation: AnnualPayrollTaxReconciliation,
  options: { effectiveFrom?: string } = {},
): DeferralAdjustmentRecommendation[] {
  const employerByKey = new Map(reconciliation.employers.map((e) => [e.key, e] as const));
  const out: DeferralAdjustmentRecommendation[] = [];
  for (const t of reconciliation.taxpayers) {
    if (t.employeeDeferralsOverLimit <= 0) continue;
    const planned = reconciliation.paychecks.filter((p) =>
      p.employeeDeferral > 0 && (employerByKey.get(p.employerKey)?.taxpayer ?? payrollTaxpayerOfKey(p.employerKey)) === t.taxpayer);
    if (planned.length === 0) continue;
    const firstDate = planned.reduce((d, p) => (p.date < d ? p.date : d), planned[0].date);
    const effectiveFrom = options.effectiveFrom && options.effectiveFrom > firstDate ? options.effectiveFrom : firstDate;
    const adjustable = planned.filter((p) => p.date >= effectiveFrom);
    const adjustableTotal = adjustable.reduce((s, p) => s + p.employeeDeferral, 0);
    if (adjustableTotal <= 0) continue;
    const target = Math.max(0, adjustableTotal - t.employeeDeferralsOverLimit);
    const share = target / adjustableTotal;
    const byEmployer = new Map<string, { total: number; count: number }>();
    for (const p of adjustable) {
      const b = byEmployer.get(p.employerKey) ?? { total: 0, count: 0 };
      b.total += p.employeeDeferral;
      b.count += 1;
      byEmployer.set(p.employerKey, b);
    }
    out.push({
      taxpayer: t.taxpayer,
      employeeDeferralLimit: t.employeeDeferralLimit,
      projectedDeferrals: t.employeeDeferrals,
      projectedExcess: t.employeeDeferralsOverLimit,
      effectiveFrom,
      unresolvedExcess: cents(Math.max(0, t.employeeDeferralsOverLimit - adjustableTotal)),
      employers: [...byEmployer.entries()].map(([employerKey, b]) => {
        const current = b.total / b.count;
        return {
          employerKey,
          name: employerByKey.get(employerKey)?.name,
          paychecks: b.count,
          currentPerPaycheck: cents(current),
          // Rounded down so the suggested year never lands above the limit.
          suggestedPerPaycheck: Math.floor(current * share * 100 + 1e-6) / 100,
        };
      }),
    });
  }
  return out;
}
