/**
 * One resolver for which paycheck deduction and retirement fields an
 * employer's Settings show. Shared by the Personal Income paycheck form, the
 * Planner schedule editor and the Planner single-paycheck editor, so the
 * three never drift apart.
 *
 * Rules:
 *   • Every field follows its OWN setting. FSA types come from the employer's
 *     FSA settings and never depend on Other Pre-Tax; the employer retirement
 *     field never depends on the employee field.
 *   • A disabled field stays hidden whatever amount is saved and whatever
 *     match formula exists.
 *   • Presentation only: hidden amounts are kept and keep their treatment.
 * Pure.
 */
import { FSA_KINDS, readFsaConfigs, type FsaKind } from "./fsaDeductions";
import { isW2FilingType, resolveAdvancedVisibility, type FilingType, type ToggleKey } from "./filingTypes";

/** Fields that live in the paycheck's deduction / retirement area. */
export const PAYCHECK_DEDUCTION_FIELDS: ToggleKey[] = [
  "retirement_401k", "roth_retirement", "mandatory_pension", "employer_retirement_contribution",
  "employer_db_pension", "healthcare_deduction", "hsa_contribution", "employer_hsa_contribution",
  "pre_tax_deductions", "after_tax_deductions",
];

/** The deduction / retirement fields the Planner editors offer. */
export const PLANNER_DEDUCTION_FIELDS: ToggleKey[] = [
  "retirement_401k", "roth_retirement", "mandatory_pension", "employer_retirement_contribution", "employer_db_pension",
  "healthcare_deduction", "hsa_contribution", "pre_tax_deductions", "after_tax_deductions",
];

export interface PaycheckFieldVisibility {
  /** The employer's raw settings (what saving uses). */
  fields: Record<ToggleKey, boolean>;
  /** Whether a field is shown. */
  show: (key: ToggleKey) => boolean;
  /** FSA types the employer has turned on (W-2 payroll only). */
  fsaKinds: FsaKind[];
  /** Any deduction / retirement field or FSA type is shown. */
  anyDeduction: boolean;
  /** Any of `keys` is shown, or any FSA type when `withFsa` (default true). */
  showsAny: (keys: ToggleKey[], withFsa?: boolean) => boolean;
}

export function resolvePaycheckFieldVisibility(args: {
  filingType: FilingType;
  /** The company's saved `advanced_field_visibility` (undefined when no company is linked). */
  advancedFieldVisibility?: unknown;
  /** Non-payroll business draw: payroll health insurance / HSA deductions never apply. */
  businessDraw?: boolean;
}): PaycheckFieldVisibility {
  const fields = resolveAdvancedVisibility(args.filingType, args.advancedFieldVisibility as Record<string, boolean> | null | undefined);
  const show = (key: ToggleKey) => {
    if (!fields[key]) return false;
    if (args.businessDraw && (key === "healthcare_deduction" || key === "hsa_contribution")) return false;
    return true;
  };
  const cfg = isW2FilingType(args.filingType) ? readFsaConfigs(args.advancedFieldVisibility) : {};
  const fsaKinds = FSA_KINDS.filter((k) => !!cfg[k]?.enabled);
  const showsAny = (keys: ToggleKey[], withFsa = true) => (withFsa && fsaKinds.length > 0) || keys.some(show);
  return { fields, show, fsaKinds, anyDeduction: showsAny(PAYCHECK_DEDUCTION_FIELDS), showsAny };
}
