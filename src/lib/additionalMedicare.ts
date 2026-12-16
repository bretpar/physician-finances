/**
 * Additional Medicare Tax (IRC §3101(b)(2) / §1401(b)(2), Form 8959).
 *
 * One calculation for both sides so they can never double count:
 *   Part I  — 0.9% of Medicare wages above the filing-status threshold.
 *   Part II — 0.9% of self-employment income above the threshold REDUCED by
 *             Medicare wages (never below zero).
 *   Part V  — Additional Medicare Tax withheld = Medicare tax withheld minus
 *             1.45% of Medicare wages. It is a credit reported with federal
 *             income tax withholding, separate from ordinary Medicare.
 *
 * Employers withhold the 0.9% on wages they pay above $200,000 regardless of
 * filing status or other jobs (§3102(f)), so withholding and liability differ.
 * Railroad (RRTA) compensation is not modelled.
 */
import { getTaxYearConfig, type FilingStatus } from "./taxBrackets";

export const ADDITIONAL_MEDICARE_TAX_RATE = 0.009;
export const REGULAR_MEDICARE_TAX_RATE = 0.0145;
/** Per-employer wage level where employers must start withholding the 0.9%. */
export const EMPLOYER_ADDITIONAL_MEDICARE_WITHHOLDING_THRESHOLD = 200_000;

const pos = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface AdditionalMedicareTax {
  threshold: number;
  /** Medicare wages above the threshold (Form 8959 line 6). */
  wageTaxableAmount: number;
  /** Part I tax on wages. */
  wageTax: number;
  /** Threshold left for self-employment income after wages (line 11). */
  selfEmploymentThreshold: number;
  /** Self-employment income above the reduced threshold (line 12). */
  selfEmploymentTaxableAmount: number;
  /** Part II tax on self-employment income. */
  selfEmploymentTax: number;
  /** wageTax + selfEmploymentTax. */
  total: number;
}

export function computeAdditionalMedicareTax(input: {
  filingStatus: FilingStatus;
  /** Omitted = legacy default year. */
  taxYear?: number;
  /** Household Medicare wages (gross W-2 minus Section 125). */
  medicareWages: number;
  /** Net self-employment earnings after the 92.35% factor; a loss counts as 0. */
  selfEmploymentBase: number;
}): AdditionalMedicareTax {
  const thresholds = getTaxYearConfig(input.taxYear).additionalMedicareThreshold;
  const threshold = thresholds[input.filingStatus] ?? thresholds.single;
  const wages = pos(input.medicareWages);
  const seBase = pos(input.selfEmploymentBase);
  const wageTaxableAmount = Math.max(0, wages - threshold);
  const selfEmploymentThreshold = Math.max(0, threshold - wages);
  const selfEmploymentTaxableAmount = Math.max(0, seBase - selfEmploymentThreshold);
  const wageTax = wageTaxableAmount * ADDITIONAL_MEDICARE_TAX_RATE;
  const selfEmploymentTax = selfEmploymentTaxableAmount * ADDITIONAL_MEDICARE_TAX_RATE;
  return {
    threshold,
    wageTaxableAmount,
    wageTax,
    selfEmploymentThreshold,
    selfEmploymentTaxableAmount,
    selfEmploymentTax,
    total: wageTax + selfEmploymentTax,
  };
}

export interface EmployerMedicareWages {
  /** Stable employer key (company id, else normalized name). */
  key: string;
  /** Recorded Medicare wages paid by this employer so far. */
  actualWages: number;
  /** Portion of actualWages on paychecks that record Medicare withholding. */
  actualWagesWithMedicareRecorded: number;
  /** Medicare tax recorded as withheld on those paychecks (1.45% + any 0.9%). */
  actualMedicareWithheld: number;
  /** Planned future Medicare wages from this employer. */
  projectedWages: number;
  /**
   * Planned paychecks priced one by one, in pay-date order, before the
   * undated `projectedWages`. A paycheck whose Medicare was typed in carries
   * its own amount above 1.45% (0 when it was set to $0); the others get the
   * statutory 0.9% from this employer's own position.
   */
  projectedPaychecks?: Array<{ date: string; wages: number; manualAdditionalWithheld?: number | null }>;
}

/**
 * Additional Medicare Tax withholding credit, separate from ordinary Medicare.
 *
 * actual    — recorded Medicare withholding above 1.45% of the same wages,
 *             capped per employer at what an employer may withhold
 *             (0.9% of that employer's wages above $200,000).
 * projected — the statutory withholding expected on planned wages:
 *             0.9% of the part of each employer's planned wages that falls
 *             above $200,000 for that employer.
 */
export function computeAdditionalMedicareWithholding(
  employers: ReadonlyArray<EmployerMedicareWages>,
): { actual: number; projected: number } {
  let actual = 0;
  let projected = 0;
  for (const e of employers) {
    const actualWages = pos(e.actualWages);
    const overActual = Math.max(0, actualWages - EMPLOYER_ADDITIONAL_MEDICARE_WITHHOLDING_THRESHOLD);
    const excess = Math.max(
      0,
      pos(e.actualMedicareWithheld) - pos(e.actualWagesWithMedicareRecorded) * REGULAR_MEDICARE_TAX_RATE,
    );
    actual += Math.min(excess, overActual * ADDITIONAL_MEDICARE_TAX_RATE);
    const over = (wages: number) => Math.max(0, wages - EMPLOYER_ADDITIONAL_MEDICARE_WITHHOLDING_THRESHOLD);
    let position = actualWages;
    const dated = [...(e.projectedPaychecks ?? [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    for (const p of dated) {
      const wages = pos(p.wages);
      projected += p.manualAdditionalWithheld == null
        ? (over(position + wages) - over(position)) * ADDITIONAL_MEDICARE_TAX_RATE
        // An entered amount is kept, up to 0.9% of that paycheck's own wages.
        : Math.min(pos(p.manualAdditionalWithheld), wages * ADDITIONAL_MEDICARE_TAX_RATE);
      position += wages;
    }
    projected += (over(position + pos(e.projectedWages)) - over(position)) * ADDITIONAL_MEDICARE_TAX_RATE;
  }
  return { actual: r2(actual), projected: r2(projected) };
}
