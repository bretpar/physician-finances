/**
 * Three ways to set up a recurring W-2 paycheck in the Income Planner. Each
 * returns the same draft, which fills the existing paycheck breakdown editor:
 *
 *   previous paycheck   — copy a confirmed paycheck, except amounts that were
 *                         only low because an annual limit had been reached;
 *   gross per paycheck  — expected gross each pay date;
 *   annual compensation — annual pay spread over the year's real pay dates.
 *
 * Every amount says where it came from, so confirmed figures are never
 * mistaken for estimates. Pure: nothing is saved here.
 */
import { getEmployeeDeferralLimit } from "./retirementContributionRoom";
import { isProvisionalPayroll } from "./payrollConfirmation";
import { paycheckSection125 } from "./w2PayrollTax";
import { fullYearPayDates, type PaySchedule } from "./paySchedule";
import { EMPLOYEE_SOCIAL_SECURITY_RATE } from "./annualPayrollTax";
import { REGULAR_MEDICARE_TAX_RATE } from "./additionalMedicare";

export type PaycheckPlanMethod = "previous_paycheck" | "gross_per_paycheck" | "annual_compensation";

/** fixed = dollars per paycheck, percent = % of gross, auto = statutory calculation. */
export type PayrollFieldMode = "fixed" | "percent" | "auto";
export interface PayrollFieldSpec { mode: PayrollFieldMode; value?: number }

/** confirmed = taken from a confirmed paycheck; entered = typed by the user; estimate = calculated. */
export type AmountProvenance = "confirmed" | "entered" | "estimate";

export type PlanFieldKey =
  | "federal_withholding" | "state_withholding" | "ss_withholding" | "medicare_withholding"
  | "retirement_401k" | "employer_retirement_contribution"
  | "healthcare_deduction" | "hsa_contribution" | "pre_tax_deductions";

export interface PlanAmount { amount: number; provenance: AmountProvenance }

export interface PaycheckPlanDraft {
  method: PaycheckPlanMethod;
  grossPerPaycheck: number;
  grossProvenance: AmountProvenance;
  /** Pay dates in the plan year (annual method only). */
  payDateCount?: number;
  fields: Partial<Record<PlanFieldKey, PlanAmount>>;
  /** Plain-language reasons an amount was not copied as recorded. */
  notes: string[];
}

const pos = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const cents = (n: number) => Math.round(n * 100) / 100;

/** Fields that have a statutory per-paycheck calculation. */
const AUTO_RATE: Partial<Record<PlanFieldKey, number>> = {
  ss_withholding: EMPLOYEE_SOCIAL_SECURITY_RATE,
  medicare_withholding: REGULAR_MEDICARE_TAX_RATE,
};

/**
 * One payroll field for one paycheck. `auto` exists only for Social Security
 * and Medicare (annual ceilings are applied later by the annual payroll-tax
 * reconciliation); other fields return null so nothing is invented.
 */
export function resolvePayrollField(
  key: PlanFieldKey,
  spec: PayrollFieldSpec | undefined,
  gross: number,
  ficaWages: number,
): PlanAmount | null {
  if (!spec) return null;
  if (spec.mode === "fixed") return { amount: cents(pos(spec.value)), provenance: "entered" };
  if (spec.mode === "percent") return { amount: cents(pos(gross) * pos(spec.value) / 100), provenance: "estimate" };
  const rate = AUTO_RATE[key];
  return rate == null ? null : { amount: cents(pos(ficaWages) * rate), provenance: "estimate" };
}

export interface PlanFieldSpecs extends Partial<Record<PlanFieldKey, PayrollFieldSpec>> {
  /** Section 125 amount inside pre_tax_deductions (FSA), excluded from FICA wages. */
  section125InPreTax?: number;
  /** True when this employer's health premium is designated pre-tax. */
  healthcarePretax?: boolean;
}

function buildFields(gross: number, specs: PlanFieldSpecs): Partial<Record<PlanFieldKey, PlanAmount>> {
  const out: Partial<Record<PlanFieldKey, PlanAmount>> = {};
  const order: PlanFieldKey[] = [
    "hsa_contribution", "healthcare_deduction", "pre_tax_deductions", "retirement_401k",
    "employer_retirement_contribution", "federal_withholding", "state_withholding",
  ];
  for (const k of order) {
    const v = resolvePayrollField(k, specs[k], gross, gross);
    if (v) out[k] = v;
  }
  const section125 =
    (out.hsa_contribution?.amount ?? 0) +
    Math.min(pos(specs.section125InPreTax), out.pre_tax_deductions?.amount ?? 0) +
    (specs.healthcarePretax ? out.healthcare_deduction?.amount ?? 0 : 0);
  const ficaWages = Math.max(0, gross - section125);
  for (const k of ["ss_withholding", "medicare_withholding"] as PlanFieldKey[]) {
    const v = resolvePayrollField(k, specs[k] ?? { mode: "auto" }, gross, ficaWages);
    if (v) out[k] = v;
  }
  return out;
}

/** Method 2 — expected gross each pay date. */
export function planFromGrossPerPaycheck(input: { grossPerPaycheck: number; fields?: PlanFieldSpecs }): PaycheckPlanDraft {
  const gross = cents(pos(input.grossPerPaycheck));
  return { method: "gross_per_paycheck", grossPerPaycheck: gross, grossProvenance: "entered", fields: buildFields(gross, input.fields ?? {}), notes: [] };
}

/**
 * Method 3 — annual compensation spread over the pay dates this schedule has
 * in the plan year on its real cadence (a biweekly schedule can have 26 or 27).
 * A mid-year start still divides by the whole year's dates: annual pay is annual.
 */
export function planFromAnnualCompensation(input: {
  annualCompensation: number;
  schedule: PaySchedule;
  taxYear: number;
  fields?: PlanFieldSpecs;
}): PaycheckPlanDraft | null {
  const count = fullYearPayDates(input.schedule, input.taxYear).length;
  if (count === 0) return null;
  const gross = cents(pos(input.annualCompensation) / count);
  return {
    method: "annual_compensation", grossPerPaycheck: gross, grossProvenance: "estimate", payDateCount: count,
    fields: buildFields(gross, input.fields ?? {}),
    notes: [`${count} pay date${count === 1 ? "" : "s"} in ${input.taxYear}.`],
  };
}

export interface ConfirmedPaycheckRow {
  id?: string;
  income_date: string;
  paycheck_amount?: number | null;
  federal_withholding?: number | null;
  state_withholding?: number | null;
  ss_withholding?: number | null;
  medicare_withholding?: number | null;
  retirement_401k?: number | null;
  employer_retirement_contribution?: number | null;
  healthcare_deduction?: number | null;
  hsa_contribution?: number | null;
  pre_tax_deductions?: number | null;
  fsa_health?: number | null;
  fsa_dependent_care?: number | null;
  fsa_limited_purpose?: number | null;
  [key: string]: unknown;
}

/** Only confirmed paychecks can be used as a template; unconfirmed estimates cannot. */
export function isRepresentativePaycheck(row: ConfirmedPaycheckRow): boolean {
  return pos(row.paycheck_amount) > 0 && !isProvisionalPayroll(row as any);
}

/**
 * Method 1 — prefill from a confirmed paycheck.
 *
 * Amounts are copied as recorded except where the paycheck itself shows an
 * annual limit was already reached:
 *   • Social Security below 6.2% of that paycheck's wages (wage base reached)
 *     → the full 6.2% is planned instead;
 *   • Medicare above 1.45% (the 0.9% Additional Medicare was being withheld)
 *     → regular 1.45% is planned; the annual reconciliation adds the 0.9%;
 *   • a deferral lower than this employer's usual one once the year's
 *     deferral limit had been reached → the usual deferral is planned.
 */
export function planFromPreviousPaycheck(input: {
  paycheck: ConfirmedPaycheckRow;
  /** Other confirmed paychecks from the same employer and year (used to find the usual deferral). */
  sameEmployerPaychecks?: ReadonlyArray<ConfirmedPaycheckRow>;
  healthcarePretax?: boolean;
}): PaycheckPlanDraft | null {
  const p = input.paycheck;
  if (!isRepresentativePaycheck(p)) return null;
  const gross = cents(pos(p.paycheck_amount));
  const notes: string[] = [];
  const confirmed = (v: unknown): PlanAmount => ({ amount: cents(pos(v)), provenance: "confirmed" });
  const fields: Partial<Record<PlanFieldKey, PlanAmount>> = {
    federal_withholding: confirmed(p.federal_withholding),
    state_withholding: confirmed(p.state_withholding),
    healthcare_deduction: confirmed(p.healthcare_deduction),
    hsa_contribution: confirmed(p.hsa_contribution),
    pre_tax_deductions: confirmed(p.pre_tax_deductions),
    employer_retirement_contribution: confirmed(p.employer_retirement_contribution),
  };

  const ficaWages = Math.max(0, gross - paycheckSection125(p as any, !!input.healthcarePretax));
  const fullSs = cents(ficaWages * EMPLOYEE_SOCIAL_SECURITY_RATE);
  const recordedSs = pos(p.ss_withholding);
  const recordedMedicare = pos(p.medicare_withholding);
  // Only reason about payroll taxes the paycheck actually itemised.
  const itemised = recordedSs > 0 || recordedMedicare > 0;
  if (itemised && recordedSs < fullSs - 0.02) {
    fields.ss_withholding = { amount: fullSs, provenance: "estimate" };
    notes.push("Social Security had stopped or dropped on this paycheck because the annual limit was reached. A new year starts again at 6.2%.");
  } else {
    fields.ss_withholding = confirmed(recordedSs);
  }
  const regularMedicare = cents(ficaWages * REGULAR_MEDICARE_TAX_RATE);
  if (recordedMedicare > regularMedicare + 0.02) {
    fields.medicare_withholding = { amount: regularMedicare, provenance: "estimate" };
    notes.push("This paycheck included the extra 0.9% Medicare tax on high wages. The plan starts at the regular 1.45%.");
  } else {
    fields.medicare_withholding = confirmed(recordedMedicare);
  }

  const year = Number(String(p.income_date).slice(0, 4));
  const peers = (input.sameEmployerPaychecks ?? [])
    .filter((r) => isRepresentativePaycheck(r) && String(r.income_date).slice(0, 4) === String(year));
  const recordedDeferral = cents(pos(p.retirement_401k));
  const counts = new Map<number, number>();
  for (const r of peers) {
    const d = cents(pos(r.retirement_401k));
    if (d > 0) counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  const usual = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0;
  const deferredThroughPaycheck = peers
    .filter((r) => r.income_date <= p.income_date && r.id !== p.id)
    .reduce((s, r) => s + pos(r.retirement_401k), 0) + recordedDeferral;
  const limitReached = Number.isFinite(year) && deferredThroughPaycheck >= getEmployeeDeferralLimit(year) - 1;
  if (usual > recordedDeferral && limitReached) {
    fields.retirement_401k = { amount: usual, provenance: "estimate" };
    notes.push("The retirement contribution was lower on this paycheck because the annual limit was reached. The plan uses the usual amount.");
  } else {
    fields.retirement_401k = confirmed(recordedDeferral);
  }

  return { method: "previous_paycheck", grossPerPaycheck: gross, grossProvenance: "confirmed", fields, notes };
}


type PayrollTaxFields = {
  paycheck_amount?: number | null;
  taxes_withheld?: number | null;
  federal_withholding?: number | null;
  ss_withholding?: number | null;
  medicare_withholding?: number | null;
  hsa_contribution?: number | null;
  healthcare_deduction?: number | null;
  pre_tax_deductions?: number | null;
};

/**
 * When pay changes on a schedule, keep AUTOMATIC Social Security and Medicare
 * in step with the new wages. An amount is automatic only when the previous
 * schedule's saved figure was exactly the standard rate on its wages (gross,
 * or gross less its pre-tax payroll items) and the user left it unchanged.
 * Anything the user typed is returned untouched. The combined federal total
 * moves by the same difference.
 */
export function rescaleAutomaticPayrollTax(previous: PayrollTaxFields, next: PayrollTaxFields): Partial<PayrollTaxFields> {
  const oldGross = pos(previous.paycheck_amount);
  const newGross = pos(next.paycheck_amount);
  if (oldGross <= 0 || newGross <= 0 || Math.abs(oldGross - newGross) < 0.005) return {};
  const parts: Array<keyof PayrollTaxFields> = ["hsa_contribution", "healthcare_deduction", "pre_tax_deductions"];
  const wages = (row: PayrollTaxFields, mask: number) =>
    Math.max(0, pos(row.paycheck_amount) - parts.reduce((s, k, i) => s + (mask & (1 << i) ? pos(row[k]) : 0), 0));
  const rescale = (field: "ss_withholding" | "medicare_withholding", rate: number): number | null => {
    const saved = pos(previous[field]);
    if (saved <= 0 || Math.abs(pos(next[field]) - saved) > 0.005) return null;
    for (let mask = 0; mask < 8; mask++) {
      if (Math.abs(saved - wages(previous, mask) * rate) <= 0.011) return cents(wages(next, mask) * rate);
    }
    return null;
  };
  const ss = rescale("ss_withholding", EMPLOYEE_SOCIAL_SECURITY_RATE);
  const medicare = rescale("medicare_withholding", REGULAR_MEDICARE_TAX_RATE);
  if (ss == null && medicare == null) return {};
  const out: Partial<PayrollTaxFields> = {};
  let change = 0;
  if (ss != null) { out.ss_withholding = ss; change += ss - pos(next.ss_withholding); }
  if (medicare != null) { out.medicare_withholding = medicare; change += medicare - pos(next.medicare_withholding); }
  // The saved total is federal + Social Security + Medicare; keep it consistent.
  const components = pos(next.federal_withholding) + pos(next.ss_withholding) + pos(next.medicare_withholding);
  if (Math.abs(pos(next.taxes_withheld) - components) < 0.011) out.taxes_withheld = cents(pos(next.taxes_withheld) + change);
  return out;
}
