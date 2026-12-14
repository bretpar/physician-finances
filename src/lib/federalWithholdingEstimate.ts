/**
 * Employer federal income tax withholding for one paycheck, the way an
 * automated payroll system figures it: IRS Publication 15-T, Worksheet 1A
 * (Percentage Method Tables for Automated Payroll Systems), for a Form W-4
 * from 2020 or later.
 *
 * Tax-year-aware and never substituted: a year is supported only when it is
 * listed in `PUB_15T_YEARS`, whose line 1(g) amounts were read from that
 * year's publication. The annual rate schedules are built the way the
 * publication builds them, from the SAME year's standard deduction and
 * ordinary brackets already in `getTaxYearConfig(year)`:
 *
 *   standard schedule   0% up to (standard deduction − line 1g), then the
 *                       filing status's brackets on top;
 *   Step 2 checkbox     0% up to half the standard deduction, then the
 *                       brackets at half width.
 *
 * (`phase4AnnualSetup.test.ts` checks the result against the published 2026
 * and 2027 tables row by row.)
 *
 * This is each employer's own withholding on its own pay. It is never the
 * household marginal rate. State withholding is not estimated here.
 * Pure.
 */
import { getTaxYearConfig, isTaxYearSupported, type Bracket, type FilingStatus } from "./taxBrackets";

export type W4FilingStatus = "single" | "married_filing_jointly" | "head_of_household";

export interface W4Elections {
  /** Form W-4 Step 1(c). Single also covers married filing separately. */
  filingStatus: W4FilingStatus;
  /** Step 2(c) box: two jobs, or a working spouse. */
  step2Checked: boolean;
  /** Step 3: annual credits for dependents (dollars). */
  step3Credits: number;
  /** Step 4(a): other annual income. */
  step4aOtherIncome: number;
  /** Step 4(b): annual deductions beyond the standard deduction. */
  step4bDeductions: number;
}

export const W4_ELECTIONS_KEY = "w4_elections";

/** Line 1(g) of Worksheet 1A, by publication year. Add a year only from that year's Publication 15-T. */
export const PUB_15T_YEARS: Record<number, { line1gMarriedJointly: number; line1gOther: number; source: string }> = {
  2026: { line1gMarriedJointly: 12900, line1gOther: 8600, source: "IRS Publication 15-T (2026), Worksheet 1A" },
  2027: { line1gMarriedJointly: 12900, line1gOther: 8600, source: "IRS Publication 15-T (2027), Worksheet 1A" },
};

export function isFederalWithholdingEstimateSupported(taxYear: number): boolean {
  return !!PUB_15T_YEARS[taxYear] && isTaxYearSupported(taxYear);
}

const pos = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const cents = (n: number) => Math.round(n * 100) / 100;

export function defaultW4Elections(filingStatus?: FilingStatus | string | null): W4Elections {
  return { filingStatus: w4FilingStatusFor(filingStatus), step2Checked: false, step3Credits: 0, step4aOtherIncome: 0, step4bDeductions: 0 };
}

export function w4FilingStatusFor(filingStatus?: FilingStatus | string | null): W4FilingStatus {
  if (filingStatus === "married_filing_jointly") return "married_filing_jointly";
  if (filingStatus === "head_of_household") return "head_of_household";
  return "single";
}

/** Saved Form W-4 entries for one employer, from the company's settings. Null = never entered. */
export function readW4Elections(meta: unknown): W4Elections | null {
  const raw = meta && typeof meta === "object" ? (meta as Record<string, unknown>)[W4_ELECTIONS_KEY] : null;
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  return {
    filingStatus: w4FilingStatusFor(r.filingStatus as string),
    step2Checked: r.step2Checked === true,
    step3Credits: pos(r.step3Credits),
    step4aOtherIncome: pos(r.step4aOtherIncome),
    step4bDeductions: pos(r.step4bDeductions),
  };
}

/** Pay periods per year (Publication 15-T Table 3). Null = this cadence has no periodic withholding. */
export function payPeriodsPerYear(payFrequency: string, customIntervalDays?: number | null): number | null {
  switch (payFrequency) {
    case "weekly": return 52;
    case "biweekly": return 26;
    case "semimonthly": return 24;
    case "monthly": return 12;
    case "quarterly": return 4;
    case "annual": return 1;
    case "custom": {
      const days = Number(customIntervalDays || 14);
      return days > 0 ? Math.max(1, Math.round(365 / days)) : null;
    }
    default: return null;
  }
}

export interface WithholdingScheduleRow { atLeast: number; lessThan: number; tentative: number; rate: number }

/** The annual percentage-method schedule for one year, status and Step 2 choice. Null for an unsupported year. */
export function annualWithholdingSchedule(taxYear: number, status: W4FilingStatus, step2Checked: boolean): WithholdingScheduleRow[] | null {
  const pub = PUB_15T_YEARS[taxYear];
  if (!pub || !isTaxYearSupported(taxYear)) return null;
  const cfg = getTaxYearConfig(taxYear);
  const brackets: Bracket[] = cfg.ordinaryBrackets[status];
  const standardDeduction = cfg.standardDeduction[status];
  const line1g = status === "married_filing_jointly" ? pub.line1gMarriedJointly : pub.line1gOther;
  const zeroBand = step2Checked ? standardDeduction / 2 : standardDeduction - line1g;
  const width = step2Checked ? 0.5 : 1;
  const rows: WithholdingScheduleRow[] = [{ atLeast: 0, lessThan: Math.round(zeroBand), tentative: 0, rate: 0 }];
  let tentative = 0;
  for (const b of brackets) {
    const start = zeroBand + b.min * width;
    const end = Number.isFinite(b.max) ? zeroBand + b.max * width : Infinity;
    rows.push({ atLeast: Math.round(start), lessThan: Number.isFinite(end) ? Math.round(end) : Infinity, tentative: cents(tentative), rate: b.rate });
    if (Number.isFinite(end)) tentative += (end - start) * b.rate;
  }
  return rows;
}

export interface FederalWithholdingEstimateInput {
  taxYear: number;
  /** Wages subject to federal income tax this pay period (gross less pre-tax deductions). */
  taxableWagesPerPeriod: number;
  payFrequency: string;
  customIntervalDays?: number | null;
  w4: W4Elections;
  /** Form W-4 Step 4(c): extra withholding per pay period. */
  step4cExtraPerPeriod?: number;
}

export type FederalWithholdingEstimate =
  | {
      supported: true;
      /** Line 4b: the amount to withhold this pay period. */
      perPaycheck: number;
      /** Line 3c: before the Step 4(c) extra amount. */
      beforeExtra: number;
      payPeriods: number;
      adjustedAnnualWage: number;
      tentativeAnnual: number;
      source: string;
    }
  | { supported: false; reason: string };

/** Worksheet 1A, lines 1a–4b. */
export function estimateFederalWithholding(input: FederalWithholdingEstimateInput): FederalWithholdingEstimate {
  const pub = PUB_15T_YEARS[input.taxYear];
  if (!pub || !isTaxYearSupported(input.taxYear)) {
    return { supported: false, reason: `The IRS withholding tables for ${input.taxYear} are not available in PaycheckMD yet.` };
  }
  const periods = payPeriodsPerYear(input.payFrequency, input.customIntervalDays);
  if (!periods) return { supported: false, reason: "Withholding is only estimated for pay on a regular schedule." };
  const schedule = annualWithholdingSchedule(input.taxYear, input.w4.filingStatus, input.w4.step2Checked)!;
  const line1c = pos(input.taxableWagesPerPeriod) * periods;
  const line1e = line1c + pos(input.w4.step4aOtherIncome);
  const line1g = input.w4.step2Checked ? 0 : input.w4.filingStatus === "married_filing_jointly" ? pub.line1gMarriedJointly : pub.line1gOther;
  const adjustedAnnualWage = Math.max(0, line1e - (pos(input.w4.step4bDeductions) + line1g));
  const row = [...schedule].reverse().find((r) => adjustedAnnualWage >= r.atLeast) ?? schedule[0];
  const tentativeAnnual = row.tentative + (adjustedAnnualWage - row.atLeast) * row.rate;
  const line2h = tentativeAnnual / periods;
  const beforeExtra = Math.max(0, line2h - pos(input.w4.step3Credits) / periods);
  return {
    supported: true,
    perPaycheck: cents(beforeExtra + pos(input.step4cExtraPerPeriod)),
    beforeExtra: cents(beforeExtra),
    payPeriods: periods,
    adjustedAnnualWage: cents(adjustedAnnualWage),
    tentativeAnnual: cents(tentativeAnnual),
    source: pub.source,
  };
}
