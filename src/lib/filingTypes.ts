/**
 * Filing Type Registry
 *
 * Single source of truth for the 6 supported tax filing types.
 * Used by Settings, Add/Edit Income forms, and the tax engine.
 */

export type FilingType =
  | "1099_schedule_c"
  | "k1_partnership"
  | "scorp_w2"
  | "scorp_distribution"
  | "w2"
  | "other";

export interface FilingTypeMeta {
  value: FilingType;
  label: string;
  shortLabel: string;
  /** True if income is reported on a W-2 (employer already withholds FICA) */
  isW2: boolean;
  /** True if subject to self-employment tax (Schedule SE) */
  isSelfEmployed: boolean;
  /** Which advanced field set to render */
  advancedFieldSet:
    | "1099"
    | "k1"
    | "scorp_w2"
    | "scorp_distribution"
    | "w2"
    | "other";
}

export const FILING_TYPES: FilingTypeMeta[] = [
  {
    value: "1099_schedule_c",
    label: "1099 / Schedule C",
    shortLabel: "1099",
    isW2: false,
    isSelfEmployed: true,
    advancedFieldSet: "1099",
  },
  {
    value: "k1_partnership",
    label: "K-1 Partnership",
    shortLabel: "K-1",
    isW2: false,
    isSelfEmployed: true,
    advancedFieldSet: "k1",
  },
  {
    value: "scorp_w2",
    label: "S-Corp W-2 Wages",
    shortLabel: "S-Corp W-2",
    isW2: true,
    isSelfEmployed: false,
    advancedFieldSet: "scorp_w2",
  },
  {
    value: "scorp_distribution",
    label: "S-Corp Distribution",
    shortLabel: "S-Corp Dist.",
    // Distributions are not subject to SE tax; treated as ordinary income.
    isW2: false,
    isSelfEmployed: false,
    advancedFieldSet: "scorp_distribution",
  },
  {
    value: "w2",
    label: "W-2 Employee",
    shortLabel: "W-2",
    isW2: true,
    isSelfEmployed: false,
    advancedFieldSet: "w2",
  },
  {
    value: "other",
    label: "Other",
    shortLabel: "Other",
    isW2: false,
    isSelfEmployed: false,
    advancedFieldSet: "other",
  },
];

const META_BY_VALUE = new Map(FILING_TYPES.map((t) => [t.value, t]));

/**
 * Map any historical or unknown filing-type string to a known FilingType.
 * Keeps the app robust if old strings still flow through.
 */
export function normalizeFilingType(raw: string | null | undefined): FilingType {
  if (!raw) return "1099_schedule_c";
  const v = raw.toLowerCase().trim();
  if (META_BY_VALUE.has(v as FilingType)) return v as FilingType;
  // Legacy mappings
  if (v === "1099") return "1099_schedule_c";
  if (v === "w2" || v === "w2_user" || v === "w2_partner") return "w2";
  if (v === "k1") return "k1_partnership";
  return "other";
}

export function getFilingMeta(raw: string | null | undefined): FilingTypeMeta {
  return META_BY_VALUE.get(normalizeFilingType(raw))!;
}

export function isW2FilingType(raw: string | null | undefined): boolean {
  return getFilingMeta(raw).isW2;
}

export function isSelfEmployedFilingType(raw: string | null | undefined): boolean {
  return getFilingMeta(raw).isSelfEmployed;
}

/**
 * Canonical income_type values accepted by the database constraint for
 * NEW saves. The DB also still accepts legacy values for historical rows,
 * but every new INSERT/UPDATE should funnel through this set.
 */
export type CanonicalIncomeType = "w2" | "1099" | "k1" | "other";

/**
 * Map any UI/legacy income type string to one of the 4 canonical
 * income_type values that pass the income_entries_income_type_check
 * constraint. Never store display labels or company names here.
 */
export function toCanonicalIncomeType(
  raw: string | null | undefined,
): CanonicalIncomeType {
  if (!raw) return "other";
  const v = raw.toLowerCase().trim();
  if (v === "w2" || v === "w2_user" || v === "w2_partner" || v === "scorp_w2") {
    return "w2";
  }
  if (v === "1099" || v === "1099_schedule_c") return "1099";
  if (v === "k1" || v === "k1_partnership") return "k1";
  // dividend / interest / rental / capital gains / loss / scorp_distribution / other_income → "other"
  return "other";
}

/* ─── Advanced field configuration per filing type ───
 * Determines which inputs the Income form renders inside the Advanced section.
 * `relevantKeys` lists which IncomeFormState fields are used; the rest are
 * cleared on company change before saving so they don't pollute tax math.
 */

export type IncomeFieldKey =
  | "net_received"
  | "taxes_withheld"
  | "federal_withholding"
  | "state_withholding"
  | "ss_withholding"
  | "medicare_withholding"
  | "pre_tax_deductions"
  | "retirement_401k"
  | "employer_retirement_contribution"
  | "roth_retirement"
  | "mandatory_pension"
  | "employer_db_pension"
  | "after_tax_deductions"
  | "healthcare_deduction"
  | "hsa_contribution"
  | "employer_hsa_contribution"
  | "actual_withholding"
  | "additional_tax_reserve"
  | "guaranteed_payment"
  | "is_distribution";

export const ADVANCED_FIELDS_BY_TYPE: Record<FilingType, IncomeFieldKey[]> = {
  "1099_schedule_c": [
    "net_received",
    "taxes_withheld",
    "actual_withholding",
    "additional_tax_reserve",
    "retirement_401k",
    "employer_retirement_contribution",
    "healthcare_deduction",
    "hsa_contribution",
    "employer_hsa_contribution",
  ],
  "k1_partnership": [
    "net_received",
    "taxes_withheld",
    "healthcare_deduction",
    "hsa_contribution",
    "employer_hsa_contribution",
    "retirement_401k",
    "employer_retirement_contribution",
    "pre_tax_deductions",
    "guaranteed_payment",
    "is_distribution",
    "actual_withholding",
    "additional_tax_reserve",
  ],
  "scorp_w2": [
    "net_received",
    "federal_withholding",
    "state_withholding",
    "ss_withholding",
    "medicare_withholding",
    "retirement_401k",
    "roth_retirement",
    "employer_retirement_contribution",
    "mandatory_pension",
    "employer_db_pension",
    "healthcare_deduction",
    "hsa_contribution",
    "employer_hsa_contribution",
    "pre_tax_deductions",
    "after_tax_deductions",
  ],
  "scorp_distribution": [
    "net_received",
    "actual_withholding",
    "additional_tax_reserve",
    "healthcare_deduction",
    "hsa_contribution",
    "employer_hsa_contribution",
  ],
  "w2": [
    "net_received",
    "federal_withholding",
    "state_withholding",
    "ss_withholding",
    "medicare_withholding",
    "retirement_401k",
    "roth_retirement",
    "employer_retirement_contribution",
    "mandatory_pension",
    "employer_db_pension",
    "healthcare_deduction",
    "hsa_contribution",
    "employer_hsa_contribution",
    "pre_tax_deductions",
    "after_tax_deductions",
  ],
  "other": [
    "net_received",
    "taxes_withheld",
    "actual_withholding",
    "additional_tax_reserve",
    "healthcare_deduction",
    "hsa_contribution",
    "employer_hsa_contribution",
  ],
};

/* ─── Per-company toggle catalog ───
 * The Settings > Companies > Advanced tax settings section lets users
 * toggle which optional fields appear in the Add/Edit Income form for
 * that company. The available toggles depend on the company's filing
 * type. Each toggle maps to one IncomeFieldKey (or the "notes" pseudo-key).
 */

export type ToggleKey = IncomeFieldKey | "notes";

export interface ToggleOption {
  key: ToggleKey;
  label: string;
}

export const TOGGLE_OPTIONS_BY_TYPE: Record<FilingType, ToggleOption[]> = {
  "1099_schedule_c": [
    { key: "net_received", label: "Net received" },
    { key: "taxes_withheld", label: "Taxes actually withheld" },
    { key: "actual_withholding", label: "Amount you're saving for taxes" },
    { key: "retirement_401k", label: "Employee retirement contribution" },
    { key: "employer_retirement_contribution", label: "Employer retirement contribution" },
    { key: "healthcare_deduction", label: "Health insurance / Healthcare deduction" },
    { key: "hsa_contribution", label: "Employee HSA contribution" },
    { key: "employer_hsa_contribution", label: "Employer HSA contribution" },
    { key: "notes", label: "Notes" },
  ],
  "k1_partnership": [
    { key: "net_received", label: "Net received" },
    { key: "taxes_withheld", label: "Taxes actually withheld" },
    { key: "healthcare_deduction", label: "Partner health insurance deduction" },
    { key: "hsa_contribution", label: "Employee HSA contribution" },
    { key: "employer_hsa_contribution", label: "Employer HSA contribution" },
    { key: "retirement_401k", label: "Employee retirement contribution" },
    { key: "employer_retirement_contribution", label: "Employer retirement contribution" },
    { key: "pre_tax_deductions", label: "Other partner deductions" },
    { key: "guaranteed_payment", label: "Guaranteed payment" },
    { key: "is_distribution", label: "Distribution amount" },
    { key: "actual_withholding", label: "Amount you're saving for taxes" },
    { key: "notes", label: "Notes" },
  ],
  "scorp_w2": [
    { key: "net_received", label: "Net received" },
    { key: "federal_withholding", label: "Federal tax withheld" },
    { key: "state_withholding", label: "State tax withheld" },
    { key: "ss_withholding", label: "Social Security tax withheld" },
    { key: "medicare_withholding", label: "Medicare tax withheld" },
    { key: "retirement_401k", label: "Employee retirement contribution" },
    { key: "roth_retirement", label: "Roth retirement contribution (post-tax)" },
    { key: "employer_retirement_contribution", label: "Employer retirement contribution" },
    { key: "mandatory_pension", label: "Mandatory employee retirement / pension contribution" },
    { key: "employer_db_pension", label: "Employer pension funding (defined benefit)" },
    { key: "healthcare_deduction", label: "Health insurance / Healthcare deduction" },
    { key: "hsa_contribution", label: "Employee HSA contribution" },
    { key: "employer_hsa_contribution", label: "Employer HSA contribution" },
    { key: "pre_tax_deductions", label: "Other pre-tax deductions" },
    { key: "after_tax_deductions", label: "Other post-tax deductions" },
    { key: "notes", label: "Notes" },
  ],
  "scorp_distribution": [
    { key: "net_received", label: "Distribution amount" },
    { key: "taxes_withheld", label: "Taxes actually withheld" },
    { key: "actual_withholding", label: "Amount you're saving for taxes" },
    { key: "healthcare_deduction", label: "Health insurance / Healthcare deduction" },
    { key: "hsa_contribution", label: "Employee HSA contribution" },
    { key: "employer_hsa_contribution", label: "Employer HSA contribution" },
    { key: "notes", label: "Notes" },
  ],
  "w2": [
    { key: "net_received", label: "Net received" },
    { key: "federal_withholding", label: "Federal tax withheld" },
    { key: "state_withholding", label: "State tax withheld" },
    { key: "ss_withholding", label: "Social Security tax withheld" },
    { key: "medicare_withholding", label: "Medicare tax withheld" },
    { key: "retirement_401k", label: "Employee retirement contribution" },
    { key: "roth_retirement", label: "Roth retirement contribution (post-tax)" },
    { key: "employer_retirement_contribution", label: "Employer retirement contribution" },
    { key: "mandatory_pension", label: "Mandatory employee retirement / pension contribution" },
    { key: "employer_db_pension", label: "Employer pension funding (defined benefit)" },
    { key: "healthcare_deduction", label: "Health insurance / Healthcare deduction" },
    { key: "hsa_contribution", label: "Employee HSA contribution" },
    { key: "employer_hsa_contribution", label: "Employer HSA contribution" },
    { key: "pre_tax_deductions", label: "Other pre-tax deductions" },
    { key: "after_tax_deductions", label: "Other post-tax deductions" },
    { key: "notes", label: "Notes" },
  ],
  "other": [
    { key: "net_received", label: "Net received" },
    { key: "taxes_withheld", label: "Taxes actually withheld" },
    { key: "actual_withholding", label: "Amount you're saving for taxes" },
    { key: "healthcare_deduction", label: "Health insurance / Healthcare deduction" },
    { key: "hsa_contribution", label: "Employee HSA contribution" },
    { key: "employer_hsa_contribution", label: "Employer HSA contribution" },
    { key: "notes", label: "Notes" },
  ],
};

export const DEFAULT_TOGGLES_BY_TYPE: Record<FilingType, ToggleKey[]> = {
  "1099_schedule_c": ["net_received", "actual_withholding", "notes"],
  "k1_partnership": [
    "net_received",
    "healthcare_deduction",
    "retirement_401k",
    "pre_tax_deductions",
    "actual_withholding",
    "notes",
  ],
  "scorp_w2": [
    "net_received",
    "federal_withholding",
    "state_withholding",
    "retirement_401k",
    "healthcare_deduction",
    "pre_tax_deductions",
    "notes",
  ],
  "scorp_distribution": ["net_received", "actual_withholding", "notes"],
  "w2": [
    "net_received",
    "federal_withholding",
    "state_withholding",
    "retirement_401k",
    "healthcare_deduction",
    "pre_tax_deductions",
    "notes",
  ],
  "other": ["net_received", "notes"],
};

/** Resolve the effective toggle visibility map for a company.
 *  Migrates legacy `owner_healthcare` key → `healthcare_deduction`.
 */
export function resolveAdvancedVisibility(
  filingType: FilingType,
  saved: Record<string, boolean> | null | undefined,
): Record<ToggleKey, boolean> {
  const options = TOGGLE_OPTIONS_BY_TYPE[filingType];
  const defaults = new Set(DEFAULT_TOGGLES_BY_TYPE[filingType]);
  const out = {} as Record<ToggleKey, boolean>;
  // Legacy migration: owner_healthcare → healthcare_deduction
  const normalizedSaved: Record<string, boolean> = { ...(saved || {}) };
  if (
    normalizedSaved.owner_healthcare !== undefined &&
    normalizedSaved.healthcare_deduction === undefined
  ) {
    normalizedSaved.healthcare_deduction = normalizedSaved.owner_healthcare;
  }
  for (const opt of options) {
    if (Object.prototype.hasOwnProperty.call(normalizedSaved, opt.key)) {
      out[opt.key] = !!normalizedSaved[opt.key];
    } else {
      out[opt.key] = defaults.has(opt.key);
    }
  }
  return out;
}

/* ─── Employer contribution paycheck treatment (per company) ───
 * Employer retirement / HSA contributions are ALWAYS classified as employer
 * contributions. Some employers (e.g. Vituity) nonetheless fund them out of
 * the physician's compensation, so the amount really does reduce the net
 * amount received. These two per-company settings control CASH FLOW ONLY —
 * never classification and never tax treatment.
 * Stored alongside the field-visibility toggles in
 * companies.advanced_field_visibility. Both default to OFF.
 */
export const EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY =
  "employer_retirement_reduces_paycheck" as const;
export const EMPLOYER_HSA_REDUCES_PAYCHECK_KEY =
  "employer_hsa_reduces_paycheck" as const;

export interface EmployerPaycheckReduction {
  retirement: boolean;
  hsa: boolean;
}

/** Resolve the paycheck-reduction settings for a company.
 *  A child setting is only effective while its parent contribution field is
 *  enabled — disabling the parent hides the child toggle and neutralizes it.
 */
export function resolveEmployerPaycheckReduction(
  filingType: FilingType,
  saved: Record<string, boolean> | null | undefined,
): EmployerPaycheckReduction {
  const visibility = resolveAdvancedVisibility(filingType, saved);
  const s = saved || {};
  return {
    retirement:
      !!visibility.employer_retirement_contribution &&
      s[EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY] === true,
    hsa:
      !!visibility.employer_hsa_contribution &&
      s[EMPLOYER_HSA_REDUCES_PAYCHECK_KEY] === true,
  };
}

/* ─── Mandatory employee retirement / pension contribution treatment (per company) ───
 * "pretax" (e.g. TRS): lowers federal taxable wages, never Social Security or
 * Medicare wages. "posttax" (e.g. FERS, and every company saved before this
 * setting existed): lowers the deposit only. Applies to NEW payments; a saved
 * payment keeps the treatment recorded with it. Never an elective deferral.
 */
export const MANDATORY_PENSION_TAX_KEY = "mandatory_pension_tax" as const;
export type MandatoryPensionTax = "pretax" | "posttax";
export function resolveMandatoryPensionTax(saved: Record<string, unknown> | null | undefined): MandatoryPensionTax {
  return (saved || {})[MANDATORY_PENSION_TAX_KEY] === "pretax" ? "pretax" : "posttax";
}

/* ─── W-2 health-insurance premium treatment (per company) ───
 * Some employers (e.g. the VA) take health-insurance premiums out of pay
 * BEFORE tax (Section 125 cafeteria plan): the premium reduces federal
 * taxable wages AND Social Security / Medicare wages. Others deduct premiums
 * post-tax. This per-company designation records that the company's
 * `healthcare_deduction` field is a pre-tax payroll premium. It affects
 * W-2 / S-Corp-W-2 companies only and never reclassifies the premium as a
 * self-employed health-insurance deduction. Stored alongside the
 * field-visibility toggles in companies.advanced_field_visibility. Defaults
 * to OFF — we never assume all W-2 premiums are pre-tax.
 */
export const HEALTHCARE_PRETAX_PAYROLL_KEY =
  "healthcare_pretax_payroll" as const;

/** Treatment of a W-2 company's health-insurance premium.
 *  - "pretax": Section 125 payroll benefit — reduces federal taxable wages
 *    and Social Security / Medicare wages (applied once).
 *  - "posttax": reduces take-home pay only, never taxable wages.
 *  - "unsure": no exemption is applied; the estimate is flagged as needing
 *    confirmation. Never silently treated as pre-tax.
 *  Stored value is one of the three strings; a legacy boolean `true` reads
 *  as "pretax". Anything else (absent, false, unknown) reads as "posttax".
 */
export type HealthcarePremiumTreatment = "pretax" | "posttax" | "unsure";

export function resolveHealthcareTreatment(
  filingType: FilingType,
  saved: Record<string, unknown> | null | undefined,
): HealthcarePremiumTreatment {
  const ft = normalizeFilingType(filingType);
  if (ft !== "w2" && ft !== "scorp_w2") return "posttax";
  const visibility = resolveAdvancedVisibility(ft, saved as Record<string, boolean>);
  if (!visibility.healthcare_deduction) return "posttax";
  const raw = (saved || {})[HEALTHCARE_PRETAX_PAYROLL_KEY];
  if (raw === true || raw === "pretax") return "pretax";
  if (raw === "unsure") return "unsure";
  return "posttax";
}

/** Resolve whether a company's healthcare premium is pre-tax payroll.
 *  Effective only for W-2 / S-Corp-W-2 companies while the healthcare field
 *  is enabled — disabling the field neutralizes the designation.
 */
export function resolveHealthcarePretaxPayroll(
  filingType: FilingType,
  saved: Record<string, unknown> | null | undefined,
): boolean {
  return resolveHealthcareTreatment(filingType, saved) === "pretax";
}

/**
 * When global HSA tracking is on, W-2 paycheck forms always show the existing
 * employee/employer HSA payroll fields (display only — saved per-company
 * visibility is not mutated). Off → per-company behavior is unchanged.
 */
export function withHsaTrackingVisibility(
  filingType: FilingType,
  fields: Record<ToggleKey, boolean>,
  hsaTrackingEnabled: boolean,
): Record<ToggleKey, boolean> {
  if (!hsaTrackingEnabled || !isW2FilingType(filingType)) return fields;
  const options = (TOGGLE_OPTIONS_BY_TYPE[filingType] ?? []).map((o) => o.key as string);
  const out = { ...fields };
  for (const key of ["hsa_contribution", "employer_hsa_contribution"] as const) {
    if (options.includes(key)) out[key as ToggleKey] = true;
  }
  return out;
}
