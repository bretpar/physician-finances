/**
 * Student loan interest deduction (IRC §221) — isolated so the phase-out
 * schedule can be expanded/updated without touching the UI or the rest of
 * the tax engine.
 *
 * Rules modeled:
 *  - Maximum deduction of $2,500 of interest paid during the year.
 *  - Phased out ratably over a MAGI range that depends on filing status.
 *  - Not allowed for married filing separately.
 *
 * MAGI here is approximated by AGI computed before this deduction, which is
 * the correct base for the vast majority of returns.
 */

export type StudentLoanFilingStatus =
  | "single"
  | "married_filing_jointly"
  | "married_filing_separately"
  | string;

export const STUDENT_LOAN_INTEREST_MAX = 2500;

type PhaseoutTable = Record<string, { start: number; end: number }>;
// Head of household uses the single-filer range; MFS is ineligible in
// practice, so it keeps the single range as a conservative fallback.
const phaseout = (single: [number, number], joint: [number, number]): PhaseoutTable => ({
  single: { start: single[0], end: single[1] },
  married_filing_jointly: { start: joint[0], end: joint[1] },
  head_of_household: { start: single[0], end: single[1] },
  married_filing_separately: { start: single[0], end: single[1] },
});

/**
 * §221(b)(2)(B) MAGI phase-out ranges by tax year.
 *   2025 — Rev. Proc. 2024-40: $85k–$100k ($170k–$200k joint)
 *   2026 — Rev. Proc. 2025-32 §4.29: $85k–$100k ($175k–$205k joint)
 *   2027 — Rev. Proc. 2026-35 §3.31: $90k–$105k ($180k–$210k joint)
 */
export const STUDENT_LOAN_PHASEOUT_BY_YEAR: Record<number, PhaseoutTable> = {
  2025: phaseout([85_000, 100_000], [170_000, 200_000]),
  2026: phaseout([85_000, 100_000], [175_000, 205_000]),
  2027: phaseout([90_000, 105_000], [180_000, 210_000]),
};
const LEGACY_DEFAULT_YEAR = 2026;
const PHASEOUT_YEARS = Object.keys(STUDENT_LOAN_PHASEOUT_BY_YEAR).map(Number).sort((a, b) => a - b);

/** Phase-out table for a tax year (nearest published year when unpublished). */
export function getStudentLoanPhaseout(taxYear?: number): PhaseoutTable {
  const y = taxYear ?? LEGACY_DEFAULT_YEAR;
  if (STUDENT_LOAN_PHASEOUT_BY_YEAR[y]) return STUDENT_LOAN_PHASEOUT_BY_YEAR[y];
  return STUDENT_LOAN_PHASEOUT_BY_YEAR[y < PHASEOUT_YEARS[0] ? PHASEOUT_YEARS[0] : PHASEOUT_YEARS[PHASEOUT_YEARS.length - 1]];
}

/** Legacy default-year (2026) table, kept for existing imports. */
export const STUDENT_LOAN_PHASEOUT: PhaseoutTable = STUDENT_LOAN_PHASEOUT_BY_YEAR[LEGACY_DEFAULT_YEAR];

export interface StudentLoanInterestDeductionResult {
  /** Interest entered by the user, floored at 0. */
  interestPaid: number;
  /** Interest after the $2,500 statutory cap. */
  cappedInterest: number;
  /** Fraction of the capped interest still allowed after phase-out (0..1). */
  allowedFraction: number;
  /** Final deductible amount used as an above-the-line AGI adjustment. */
  deduction: number;
  /** True when MAGI fully phased out the deduction. */
  phasedOut: boolean;
  /** True when filing status makes the deduction unavailable. */
  ineligibleFilingStatus: boolean;
}

export function computeStudentLoanInterestDeduction(params: {
  interestPaid: number;
  magi: number;
  filingStatus: StudentLoanFilingStatus;
  /** Tax year whose phase-out range applies. Omitted = legacy default year. */
  taxYear?: number;
}): StudentLoanInterestDeductionResult {
  const interestPaid = Math.max(0, Number(params.interestPaid) || 0);
  const cappedInterest = Math.min(interestPaid, STUDENT_LOAN_INTEREST_MAX);

  const ineligibleFilingStatus = params.filingStatus === "married_filing_separately";
  if (ineligibleFilingStatus || cappedInterest <= 0) {
    return {
      interestPaid, cappedInterest, allowedFraction: 0, deduction: 0,
      phasedOut: false, ineligibleFilingStatus,
    };
  }

  const table = getStudentLoanPhaseout(params.taxYear);
  const range = params.filingStatus === "married_filing_jointly"
    ? table.married_filing_jointly
    : table.single;

  const magi = Math.max(0, Number(params.magi) || 0);
  let allowedFraction = 1;
  if (magi >= range.end) allowedFraction = 0;
  else if (magi > range.start) allowedFraction = 1 - (magi - range.start) / (range.end - range.start);

  const deduction = Math.round(cappedInterest * allowedFraction * 100) / 100;
  return {
    interestPaid, cappedInterest, allowedFraction, deduction,
    phasedOut: allowedFraction <= 0,
    ineligibleFilingStatus: false,
  };
}
