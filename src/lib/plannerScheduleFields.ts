/**
 * Which deduction and contribution fields the Income Planner's recurring
 * paycheck editor shows, and how its FSA amounts sit inside the saved pre-tax
 * total. Same rule as Annual Setup Page 2: a field is shown when the employer's
 * Company Settings enable it, or when the schedule already carries an amount
 * for it (for example one carried forward from the previous year's plan).
 *
 * Presentation and editor arithmetic only: nothing is calculated here, and a
 * shown field saves through the existing schedule payload. Pure.
 */
import { FSA_KINDS, fsaTotal, readPlannerFsa, type FsaKind } from "./fsaDeductions";
import type { ToggleKey } from "./filingTypes";
import { PLANNER_DEDUCTION_FIELDS, type PaycheckFieldVisibility } from "./paycheckFieldVisibility";
import { mandatoryPensionPreTax } from "./payrollDetail";
import { hydratePlannerClassified, plannerClassifiedSource } from "./plannerPaycheckDetail";

const pos = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const cents = (n: number) => Math.round(n * 100) / 100;

export interface PlannerScheduleSaved {
  retirement_401k?: unknown;
  employer_retirement_contribution?: unknown;
  healthcare_deduction?: unknown;
  hsa_contribution?: unknown;
  pre_tax_deductions?: unknown;
  notes?: string | null;
}

export interface PlannerScheduleFields {
  /** Employer settings plus the fields this schedule carries (what the editor shows and saves). */
  fields: Record<ToggleKey, boolean>;
  /** Fields shown only because the schedule carries an amount. */
  carried: ToggleKey[];
  /** FSA types shown: enabled for the employer, or carried by the schedule. */
  fsaKinds: FsaKind[];
}

/** "Other pre-tax" as shown: the saved total without its pre-tax pension and FSA parts. */
export function plannerOtherPreTax(total: unknown, pensionPreTax: unknown, included: Partial<Record<FsaKind, number>>): number {
  return cents(Math.max(0, pos(total) - pos(pensionPreTax) - fsaTotal(included)));
}

/** The saved pre-tax total: other pre-tax, the pre-tax pension and each entered FSA amount, once. */
export function plannerPreTaxTotal(other: unknown, pensionPreTax: unknown, included: Partial<Record<FsaKind, number>>): number {
  return cents(pos(other) + pos(pensionPreTax) + fsaTotal(included));
}

export function resolvePlannerScheduleFields(args: {
  visibility: PaycheckFieldVisibility;
  /** The saved schedule being edited (null for a new one). */
  saved?: PlannerScheduleSaved | null;
  isW2: boolean;
}): PlannerScheduleFields {
  const { visibility, saved } = args;
  if (!saved) return { fields: visibility.fields, carried: [], fsaKinds: args.isW2 ? visibility.fsaKinds : [] };
  const source = plannerClassifiedSource(saved);
  const h = hydratePlannerClassified(source);
  const savedFsa = readPlannerFsa(saved.notes);
  const amounts: Partial<Record<ToggleKey, number>> = {
    retirement_401k: pos(h.retirement_401k),
    roth_retirement: pos(h.retirement_roth),
    mandatory_pension: pos(h.mandatory_pension),
    employer_retirement_contribution: pos(saved.employer_retirement_contribution),
    employer_db_pension: pos(h.employer_db_pension),
    healthcare_deduction: pos(saved.healthcare_deduction),
    hsa_contribution: pos(saved.hsa_contribution),
    pre_tax_deductions: plannerOtherPreTax(saved.pre_tax_deductions, mandatoryPensionPreTax(source?.detail), savedFsa),
    after_tax_deductions: pos(h.after_tax_deductions),
  };
  // Only a field the settings turn off is "carried"; rules that hide an enabled field stay in force.
  const carried = PLANNER_DEDUCTION_FIELDS.filter((k) => !visibility.fields[k] && (amounts[k] ?? 0) > 0);
  const fields = carried.length ? { ...visibility.fields, ...Object.fromEntries(carried.map((k) => [k, true])) } : visibility.fields;
  const fsaKinds = args.isW2 ? FSA_KINDS.filter((k) => visibility.fsaKinds.includes(k) || pos(savedFsa[k]) > 0) : [];
  return { fields: fields as Record<ToggleKey, boolean>, carried, fsaKinds };
}
