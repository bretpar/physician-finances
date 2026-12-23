/**
 * Classified payroll money in the Income Planner editors (recurring schedule,
 * single-paycheck edit and Copy Paycheck).
 *
 * The Planner saves the same shape as a recorded paycheck: `retirement_401k`
 * is the whole employee elective amount (traditional + Roth) and the Roth
 * part, the mandatory after-tax pension, employer defined-benefit funding and
 * other after-tax deductions live in the notes detail tag. Projection, net pay
 * and both conversions already read that tag, so this module only turns the
 * editor fields into it (through the Personal Income rule) and back.
 *
 * Rules:
 *   • the editor holds every amount whatever the employer's Settings show, so
 *     a hidden amount is saved back unchanged;
 *   • an edit that clears every amount writes an explicit empty tag when the
 *     paycheck or its schedule had one (a cleared amount must not fall back);
 *   • an FSA amount entered while Other Pre-Tax is hidden becomes part of the
 *     saved pre-tax total; the unrelated remainder is kept, never added twice.
 * Pure.
 */
import { FSA_COLUMN, FSA_KINDS, fsaTotal, plannerFsaNotes, type FsaKind } from "./fsaDeductions";
import {
  hasPayrollDetail, mandatoryPensionPreTax, mandatoryPensionTotal, normalizePayrollDetail, otherAfterTaxTotal, postTaxTotal, readPayrollDetail,
  splitEmployeeDeferral, withPayrollDetail, type PayrollDetail,
} from "./payrollDetail";
import { hydratePaycheckClassified, paycheckDetail } from "./personalPaycheckPayload";
import type { RetirementFundingDefaults } from "./paymentCashTreatment";
import type { EmployeeRetirementFunding, EmployerRetirementFunding } from "./payrollDetail";

const pos = (v: unknown) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const cents = (v: number) => Math.round(v * 100) / 100;
const text = (v: unknown) => (pos(v) > 0 ? String(cents(pos(v))) : "");

export interface PlannerClassifiedForm {
  /** Traditional (or unclassified legacy) employee amount; never includes the Roth part. */
  retirement_401k: string;
  retirement_roth: string;
  mandatory_pension: string;
  employer_db_pension: string;
  after_tax_deductions: string;
  /** Funding method the user picked ("" / absent = untouched). Cash only. */
  funding_employee?: EmployeeRetirementFunding | "";
  funding_employer?: EmployerRetirementFunding | "";
  /** 1099 / K-1 health insurance treatment ("" / absent = untouched). Never changes the premium or cash. */
  health_deductible?: HealthDeductibleChoice | "";
}

export type HealthDeductibleChoice = "deductible" | "nondeductible";

export const EMPTY_PLANNER_CLASSIFIED: PlannerClassifiedForm = {
  retirement_401k: "", retirement_roth: "", mandatory_pension: "", employer_db_pension: "", after_tax_deductions: "",
};

/** What the editor opened with: the paycheck's effective employee amount and labelled detail. */
export interface PlannerClassifiedSource {
  /** Whole employee elective amount (traditional + Roth). */
  retirement401k: number;
  detail: PayrollDetail;
  /** The paycheck or its schedule carries a detail tag (so clearing must be explicit). */
  hadTag: boolean;
}

export function plannerClassifiedSource(row: { retirement_401k?: unknown; notes?: string | null } | null | undefined): PlannerClassifiedSource | null {
  if (!row) return null;
  return { retirement401k: pos(row.retirement_401k), detail: readPayrollDetail(row.notes), hadTag: hasPayrollDetail(row.notes) };
}

const sourceNotes = (s: PlannerClassifiedSource | null | undefined) => (s ? withPayrollDetail("", s.detail, s.hadTag) : "");

/** Editor values for a saved schedule, a copied paycheck or one occurrence. */
export function hydratePlannerClassified(source: PlannerClassifiedSource | null | undefined): PlannerClassifiedForm {
  if (!source) return { ...EMPTY_PLANNER_CLASSIFIED };
  const h = hydratePaycheckClassified({ retirement_401k: source.retirement401k, notes: sourceNotes(source) });
  return {
    retirement_401k: text(h.retirement_pretax), retirement_roth: text(h.retirement_roth),
    mandatory_pension: text(h.mandatory_pension), employer_db_pension: text(h.employer_db_pension),
    after_tax_deductions: text(h.after_tax_deductions),
    // Only a saved "nondeductible" is carried; absent = deductible (the existing treatment).
    ...(source.detail.healthNondeductible ? { health_deductible: "nondeductible" as const } : {}),
  };
}

export interface PlannerClassifiedResult {
  /** Saved `retirement_401k`: traditional + Roth. */
  retirement401k: number;
  detail: PayrollDetail;
  /** After-tax money that only lowers the deposit (after-tax pension + other after-tax). */
  postTax: number;
  /**
   * Change of the pre-tax mandatory contribution against what the editor opened
   * with. The editor's Other Pre-Tax total already holds the loaded part, so the
   * saved total is that field plus this change (the amount is in it exactly once).
   */
  preTaxPensionDelta: number;
  /** Put the detail tag on the notes being saved. */
  withNotes: (notes: string | null | undefined) => string;
}

/** Saved amounts for the editor's classified fields. */
export function buildPlannerClassified(
  form: PlannerClassifiedForm,
  source?: PlannerClassifiedSource | null,
  /** Employer amount in the editor, the company's funding defaults (new plans only) and its legacy setting. */
  funding?: { employerAmount?: unknown; defaults?: RetirementFundingDefaults | null; employerReduces?: boolean; /** Company setting, for a plan with no mandatory contribution yet. */ pensionPretax?: boolean; /** A treatment picked in the form itself. */ pensionTaxChoice?: "pretax" | "posttax" },
): PlannerClassifiedResult {
  const detail = normalizePayrollDetail(paycheckDetail(
    {
      retirement_pretax: form.retirement_401k, retirement_roth: form.retirement_roth, mandatory_pension: form.mandatory_pension,
      employer_db_pension: form.employer_db_pension, after_tax_deductions: form.after_tax_deductions,
      funding_employee: form.funding_employee, funding_employer: form.funding_employer,
      ...(funding && "employerAmount" in funding ? { employer_retirement_contribution: String(pos(funding.employerAmount)) } : {}),
    },
    {
      savedNotes: sourceNotes(source), savedRetirement: source?.retirement401k ?? 0,
      fundingDefaults: funding?.defaults, employerReduces: { retirement: !!funding?.employerReduces, hsa: false },
      pensionPretax: funding?.pensionPretax, pensionTaxChoice: funding?.pensionTaxChoice,
    },
  ));
  // The saved treatment is kept unless the editor made a choice.
  if (form.health_deductible === "nondeductible") detail.healthNondeductible = true;
  else if (form.health_deductible === "deductible") delete detail.healthNondeductible;
  return {
    retirement401k: cents(pos(form.retirement_401k) + pos(form.retirement_roth)),
    detail,
    postTax: postTaxTotal(detail),
    preTaxPensionDelta: cents(mandatoryPensionPreTax(detail) - mandatoryPensionPreTax(source?.detail)),
    withNotes: (notes) => withPayrollDetail(notes, detail, !!source?.hadTag),
  };
}

/**
 * Other Pre-Tax total to save while its field is hidden: the unrelated part of
 * the loaded total is kept and the included FSA amounts follow the editor.
 * (A blank FSA field is not "included": the employer default is added later.)
 */
export function preTaxWithIncludedFsa(
  loadedPreTax: unknown,
  loadedIncluded: Partial<Record<FsaKind, number>>,
  nextIncluded: Partial<Record<FsaKind, number>>,
): number {
  const unrelated = Math.max(0, pos(loadedPreTax) - fsaTotal(loadedIncluded));
  return cents(unrelated + fsaTotal(nextIncluded));
}

/** Detail-card lines for the classified money of one projected paycheck. */
export function plannerClassifiedLines(retirement401k: unknown, detail: PayrollDetail | null | undefined) {
  const split = splitEmployeeDeferral(retirement401k, detail);
  const roth = cents(split.sharedRoth + split.gov457Roth);
  return {
    traditional: cents(Math.max(0, pos(retirement401k) - roth)),
    roth,
    pension: mandatoryPensionTotal(detail),
    /** The pension is pre-tax: it is already inside the paycheck's Other Pre-Tax total. */
    pensionPretax: mandatoryPensionPreTax(detail) > 0,
    otherAfterTax: otherAfterTaxTotal(detail),
    employerDb: pos(detail?.employerDb),
  };
}

/** What "Copy a previous paycheck" carries beside the plain amounts of its plan draft. */
export interface PreviousPaycheckPlanSource {
  /** Whole employee elective amount the plan uses (traditional + Roth). */
  retirement_401k: number;
  pre_tax_deductions: number;
  /** Only the labelled payroll detail and the FSA amounts included in the pre-tax total. */
  notes: string;
  classified: PlannerClassifiedForm;
  fsaIncluded: Partial<Record<FsaKind, number>>;
}

type RecordedPaycheck = { retirement_401k?: unknown; pre_tax_deductions?: unknown; notes?: unknown; income_date?: unknown; [key: string]: unknown };

/**
 * Classifications of a recorded paycheck for a recurring plan made from it:
 * the traditional / Roth split, mandatory pension, employer pension funding,
 * other after-tax deductions and the FSA amounts already inside its pre-tax
 * total (so the employer's FSA defaults are not added a second time).
 *
 * `plannedRetirement` is the plan's employee amount. When it differs from the
 * paycheck's own (the usual amount replaced one cut short by the annual
 * limit), the split comes from a same-employer paycheck that recorded that
 * amount; with none, the added part stays unclassified (traditional).
 */
export function previousPaycheckPlanSource(
  paycheck: RecordedPaycheck,
  plannedRetirement: number,
  sameEmployerPaychecks: ReadonlyArray<RecordedPaycheck> = [],
): PreviousPaycheckPlanSource {
  const notes = String(paycheck.notes ?? "");
  const detail: PayrollDetail = { ...readPayrollDetail(notes) };
  const planned = cents(pos(plannedRetirement));
  if (Math.abs(planned - pos(paycheck.retirement_401k)) > 0.005) {
    const usual = [...sameEmployerPaychecks]
      .filter((r) => Math.abs(pos(r.retirement_401k) - planned) <= 0.005)
      .sort((a, b) => String(b.income_date ?? "").localeCompare(String(a.income_date ?? "")))[0];
    if (usual) detail.ret = readPayrollDetail(String(usual.notes ?? "")).ret;
  }
  const fsaIncluded: Partial<Record<FsaKind, number>> = Object.fromEntries(
    FSA_KINDS.filter((k) => pos(paycheck[FSA_COLUMN[k]]) > 0).map((k) => [k, cents(pos(paycheck[FSA_COLUMN[k]]))]),
  );
  const hadTag = hasPayrollDetail(notes);
  return {
    retirement_401k: planned,
    pre_tax_deductions: cents(pos(paycheck.pre_tax_deductions)),
    notes: plannerFsaNotes(withPayrollDetail("", detail, hadTag), fsaIncluded),
    classified: hydratePlannerClassified({ retirement401k: planned, detail, hadTag }),
    fsaIncluded,
  };
}
