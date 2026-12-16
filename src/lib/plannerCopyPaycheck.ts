/**
 * Copy Paycheck (Income Planner).
 *
 * Builds the template for a NEW, independent one-time planned paycheck from an
 * existing projected W-2 occurrence. The template is opened in the regular
 * Planned Income editor and saved through the normal add path, so it gets its
 * own ID and is generated, priced, matched and converted like any other
 * one-time planned paycheck. The original occurrence, its schedule and its
 * single-paycheck edits are never written.
 *
 * Carried over (the occurrence's effective amounts, single-paycheck edits
 * included): employer, gross pay, federal / state withholding, Social Security
 * / Medicare, employee and employer retirement, health insurance, HSA, every
 * FSA type, other pre-tax deductions, the tax reserve, labelled payroll detail
 * (dental, vision, after-tax, retirement classification) and the
 * estimated-vs-manual employer amount. Not carried over: match status,
 * bank links, conversion references or the original date (the user picks one).
 *
 * Pure.
 */
import type { ProjectedIncomeOverride, ProjectedIncomeStream, ProjectedPaycheck } from "@/hooks/useProjectedIncome";
import { isW2CompanyType, plannerEmployerMode, plannerEmployerNotes } from "./employerMatchPaycheck";
import { FSA_KINDS, plannerFsaNotes, readPlannerFsa, type FsaKind } from "./fsaDeductions";
import { deriveOtherPreTax } from "./plannerOccurrenceLedger";
import { occurrencePayrollDetail, stripPayrollDetail, withPayrollDetail } from "../../supabase/functions/_shared/payrollDetailCore";
import { withAutomaticPayrollNote, withAutomaticPayrollParts, withManualPayrollNote } from "../../supabase/functions/_shared/payrollTaxCore";

const cents = (x: number) => Math.round(x * 100) / 100;
const num = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

/** Only projected W-2 paychecks (not bonuses, not skipped dates) can be copied. */
export function canCopyPaycheck(
  entry: Pick<ProjectedPaycheck, "type" | "isSkipped" | "streamCompanyType">,
  stream?: Pick<ProjectedIncomeStream, "company_type"> | null,
): boolean {
  if (entry.type !== "paycheck" || entry.isSkipped) return false;
  return isW2CompanyType(stream?.company_type ?? entry.streamCompanyType ?? "");
}

export type PaycheckCopyTemplate = Pick<
  ProjectedIncomeStream,
  | "company" | "company_type" | "source_id" | "ui_income_subtype"
  | "pay_frequency" | "custom_interval_days" | "start_date" | "end_date"
  | "paycheck_amount" | "taxes_withheld" | "federal_withholding" | "state_withholding"
  | "ss_withholding" | "medicare_withholding" | "retirement_401k" | "employer_retirement_contribution"
  | "healthcare_deduction" | "hsa_contribution" | "pre_tax_deductions" | "additional_tax_reserve"
  | "notes" | "forecast_expense_per_period" | "forecast_expense_notes" | "is_active" | "include_in_tax"
>;

/**
 * `override` is the occurrence's saved single-paycheck edit, when it has one.
 * `start_date` is left empty: the copy has no date until the user picks one.
 */
export function buildPaycheckCopyTemplate(input: {
  entry: ProjectedPaycheck;
  stream: ProjectedIncomeStream;
  override?: ProjectedIncomeOverride | null;
}): PaycheckCopyTemplate {
  const { entry, stream } = input;
  const edit = input.override?.action === "modify" ? input.override : null;

  // Social Security / Medicare: the per-paycheck amounts BEFORE this year's
  // employer limits were applied, so the shared payroll calculation prices the
  // copy at its own pay date (a copy never inherits "limit already reached").
  const shownSs = num(entry.ssWithholding);
  const shownMedicare = num(entry.medicareWithholding);
  const ss = entry.payrollTax ? num(entry.payrollTax.savedSocialSecurity) : shownSs;
  const medicare = entry.payrollTax ? num(entry.payrollTax.savedMedicare) : shownMedicare;
  // Keep the source's treatment as well as its dollars: typed-in amounts stay
  // fixed; automatic amounts follow the statutory limits at the copy's date.
  const socialSecurityAutomatic = !!entry.payrollTax && !(entry.payrollTax.socialSecurityFixed ?? !!entry.payrollTax.fixed);
  const medicareAutomatic = !!entry.payrollTax && !(entry.payrollTax.medicareFixed ?? !!entry.payrollTax.fixed);
  // Total withholding moves by exactly the same difference, so the parts still
  // add up; a total with no breakdown is carried as it is.
  const taxes = Math.max(0, cents(num(entry.taxesWithheld) + (ss - shownSs) + (medicare - shownMedicare)));

  // FSA: the paycheck's own amounts for every FSA type, written as explicit
  // amounts INCLUDED in the pre-tax total (zero included), so the copy keeps
  // them at any date instead of picking up the employer's settings again.
  const preTaxTotal = Math.max(0, num(entry.preTaxDeductions));
  const fsaIncluded: Partial<Record<FsaKind, number>> = entry.fsaDeductions
    ? Object.fromEntries(FSA_KINDS.map((k) => [k, cents(Math.max(0, num(entry.fsaDeductions?.[k])))]))
    : readPlannerFsa(edit ? edit.notes : stream.notes);
  // A detailed single-paycheck edit stores health insurance and HSA inside the
  // pre-tax total; a schedule stores them beside it.
  const otherPreTax = entry.hasDetailedBreakdown
    ? deriveOtherPreTax(preTaxTotal, entry.healthcareDeduction, entry.hsaContribution)
    : preTaxTotal;

  // Employer amount: a typed-in amount stays manual; an estimate stays automatic.
  const employerRow = edit ?? stream;
  const employerMode = plannerEmployerMode(employerRow);
  const employer = employerMode === "manual" ? Math.max(0, num(employerRow.employer_retirement_contribution)) : 0;

  // Notes: the schedule's own text plus the occurrence's labelled settings.
  // Markers that belong to the original edit or its conversion are dropped.
  let notes = stripPayrollDetail(withAutomaticPayrollNote(plannerEmployerNotes(plannerFsaNotes(stream.notes || "", {})), false)).trim();
  notes = withAutomaticPayrollParts(notes, { socialSecurity: socialSecurityAutomatic, medicare: medicareAutomatic });
  if (!socialSecurityAutomatic && !medicareAutomatic) notes = withManualPayrollNote(notes);
  notes = plannerFsaNotes(notes, fsaIncluded);
  notes = plannerEmployerNotes(notes, employerMode);
  notes = withPayrollDetail(notes, entry.payrollDetail ?? occurrencePayrollDetail(stream.notes, edit?.notes, !!edit));

  return {
    company: stream.company,
    company_type: stream.company_type,
    source_id: stream.source_id ?? null,
    ui_income_subtype: stream.ui_income_subtype ?? null,
    pay_frequency: "single",
    custom_interval_days: null,
    start_date: "",
    end_date: null,
    paycheck_amount: num(entry.grossAmount),
    taxes_withheld: taxes,
    federal_withholding: num(entry.federalWithholding),
    state_withholding: num(entry.stateWithholding),
    ss_withholding: cents(ss),
    medicare_withholding: cents(medicare),
    retirement_401k: num(entry.retirement401k),
    employer_retirement_contribution: employer,
    healthcare_deduction: num(entry.healthcareDeduction),
    hsa_contribution: num(entry.hsaContribution),
    pre_tax_deductions: cents(otherPreTax),
    additional_tax_reserve: num(entry.additionalTaxReserve),
    notes,
    forecast_expense_per_period: 0,
    forecast_expense_notes: "",
    is_active: true,
    include_in_tax: true,
  };
}

type VisibilityKey =
  | "taxes_withheld" | "federal_withholding" | "state_withholding" | "ss_withholding" | "medicare_withholding"
  | "retirement_401k" | "healthcare_deduction" | "hsa_contribution" | "pre_tax_deductions" | "additional_tax_reserve";

/** Any saved record carrying the payroll amounts a hidden field could zero. */
export type HiddenAmountSource = Record<VisibilityKey, number | null | undefined>;

/**
 * Saving an existing schedule: field visibility is presentation-only, so an
 * amount whose field is hidden keeps the schedule's saved value. Only a
 * visible field the user edited (or cleared) changes a financial amount.
 */
export function hiddenScheduleAmounts(
  saved: HiddenAmountSource,
  visible: Partial<Record<VisibilityKey, boolean>>,
): Partial<Record<VisibilityKey, number>> {
  return hiddenCopyAmounts(saved, visible);
}

/**
 * Saving a copy: an amount whose editor field the employer's Settings hide
 * could not be edited, so it keeps the copied value instead of being saved as
 * zero. Returns only the fields to put back; visible fields keep what the
 * user left in the editor (zero included).
 */
export function hiddenCopyAmounts(
  template: HiddenAmountSource,
  visible: Partial<Record<VisibilityKey, boolean>>,
): Partial<Record<VisibilityKey, number>> {
  const out: Partial<Record<VisibilityKey, number>> = {};
  const federal = !!visible.federal_withholding;
  if (!federal) out.federal_withholding = Number(template.federal_withholding) || 0;
  if (!federal && !visible.taxes_withheld) out.taxes_withheld = Number(template.taxes_withheld) || 0;
  if (!federal && !visible.ss_withholding) out.ss_withholding = Number(template.ss_withholding) || 0;
  if (!federal && !visible.medicare_withholding) out.medicare_withholding = Number(template.medicare_withholding) || 0;
  if (!visible.state_withholding) out.state_withholding = Number(template.state_withholding) || 0;
  if (!visible.retirement_401k) out.retirement_401k = Number(template.retirement_401k) || 0;
  if (!visible.healthcare_deduction) out.healthcare_deduction = Number(template.healthcare_deduction) || 0;
  if (!visible.hsa_contribution) out.hsa_contribution = Number(template.hsa_contribution) || 0;
  if (!visible.pre_tax_deductions) out.pre_tax_deductions = Number(template.pre_tax_deductions) || 0;
  if (!visible.additional_tax_reserve) out.additional_tax_reserve = Number(template.additional_tax_reserve) || 0;
  return out;
}
