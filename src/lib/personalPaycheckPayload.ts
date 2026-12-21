/**
 * Money part of a Personal Income paycheck: one place turns the Add / Edit
 * form into the saved amounts, so the preview and the save can never differ.
 *
 * Rules:
 *   • Net Received: an amount the user typed is kept exactly (zero included);
 *     a blank field falls back to the SAME calculated net the form previews
 *     (`computeEstimatedNet`), which subtracts the mandatory pension and other
 *     after-tax deductions.
 *   • `retirement_401k` stays the row's whole employee elective amount
 *     (traditional + Roth). The Roth part, the mandatory after-tax pension,
 *     employer defined-benefit funding and other after-tax deductions live in
 *     the notes detail tag (see `payrollDetailCore`).
 *   • Field visibility is presentation only: a hidden field's amount is
 *     whatever was loaded, so it is saved back unchanged. The form always
 *     holds the traditional and the Roth amount apart, whether or not the
 *     employer's Settings show the Roth field, so switching employers never
 *     turns Roth money into traditional money (or the reverse).
 *   • Existing plan-specific classifications are kept; nothing reclassifies a
 *     legacy (untagged) amount.
 * Pure.
 */
import { computeEstimatedNet, type EstimatedNetInput } from "./estimatedNet";
import { fsaTotal } from "./fsaDeductions";
import {
  RETIREMENT_KINDS, classifyPaycheck, hasPayrollDetail, isRothKind, mandatoryPensionPreTax, postTaxTotal, readPayrollDetail,
  splitEmployeeDeferral, stripPayrollDetail, withPayrollDetail,
  type PaycheckClassification, type PayrollDetail, type RetirementKind,
} from "./payrollDetail";

const num = (v: unknown) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : 0;
};
const pos = (v: unknown) => Math.max(0, num(v));
const cents = (v: number) => Math.round(v * 100) / 100;

import { resolveFormFunding, type RetirementFundingDefaults } from "./paymentCashTreatment";
import type { EmployeeRetirementFunding, EmployerRetirementFunding } from "./payrollDetail";

export interface PaycheckMoneyForm {
  gross_amount: string;
  net_received: string;
  federal_withholding: string;
  state_withholding: string;
  ss_withholding: string;
  medicare_withholding: string;
  total_federal_payroll_taxes: string;
  /** Traditional (or unclassified legacy) employee amount; never includes the Roth part. */
  retirement_pretax: string;
  /** Roth employee amount, kept whether or not its field is shown. */
  retirement_roth: string;
  mandatory_pension: string;
  employer_db_pension: string;
  after_tax_deductions: string;
  deductions_pre_tax: string;
  fsa_health: string;
  fsa_dependent_care: string;
  fsa_limited_purpose: string;
  healthcare_deduction: string;
  hsa_contribution: string;
  employer_hsa_contribution: string;
  employer_retirement_contribution: string;
  /** Visible notes text (no detail tag). */
  notes: string;
  /** Funding method the user picked ("" / absent = untouched). Cash only. */
  funding_employee?: EmployeeRetirementFunding | "";
  funding_employer?: EmployerRetirementFunding | "";
}

export interface PaycheckMoneyContext {
  stateIncomeTaxEnabled: boolean;
  employerReduces?: { retirement: boolean; hsa: boolean };
  healthcarePretax?: boolean;
  /** Notes of the saved row being edited (carry its detail tag); null/undefined for a new paycheck. */
  savedNotes?: string | null;
  /** `retirement_401k` of the saved row being edited. */
  savedRetirement?: number | null;
  /** Company funding defaults: pass ONLY for a new paycheck (never applied to a saved one). */
  fundingDefaults?: RetirementFundingDefaults | null;
  /**
   * Company setting: the mandatory retirement / pension contribution is pre-tax.
   * Used only when the saved payment carries no mandatory contribution of its own
   * (a saved one keeps the treatment recorded with it).
   */
  pensionPretax?: boolean;
  /** A treatment the user picked in the form itself (year-to-date catch-up): it wins over the saved one. */
  pensionTaxChoice?: "pretax" | "posttax";
}

const ROTH_COUNTERPART: Partial<Record<RetirementKind, RetirementKind>> = {
  traditional_401k: "roth_401k",
  traditional_tsp: "roth_tsp",
  traditional_403b: "roth_403b",
  gov_457b: "roth_gov_457b",
  solo_401k_employee: "roth_solo_401k_employee",
};

/** Spread `total` over `kinds` in proportion to their saved amounts (cents exact). */
function distribute(total: number, kinds: RetirementKind[], saved: Partial<Record<RetirementKind, number>>, out: Partial<Record<RetirementKind, number>>) {
  const base = kinds.reduce((s, k) => s + pos(saved[k]), 0);
  if (total <= 0 || base <= 0) return;
  let left = cents(total);
  kinds.forEach((k, i) => {
    const v = i === kinds.length - 1 ? left : cents((total * pos(saved[k])) / base);
    left = cents(left - v);
    if (v > 0) out[k] = cents(v);
  });
}

/**
 * Classification after an edit of the traditional and Roth amounts. Saved
 * plan kinds are kept: a new Roth amount takes the Roth version of the row's
 * one saved plan (Roth 401(k) when the plan is not known); a traditional
 * amount that was fully classified follows the edit, and a partly classified
 * one only shrinks when the entered amount is smaller.
 */
export function reclassifyRetirement(
  saved: Partial<Record<RetirementKind, number>> | undefined,
  traditional: number,
  roth: number,
  savedTotal: number,
): Partial<Record<RetirementKind, number>> | undefined {
  const ret = saved ?? {};
  const tradKinds = RETIREMENT_KINDS.filter((k) => !isRothKind(k) && pos(ret[k]) > 0);
  const rothKinds = RETIREMENT_KINDS.filter((k) => isRothKind(k) && pos(ret[k]) > 0);
  const out: Partial<Record<RetirementKind, number>> = {};
  if (roth > 0) {
    if (rothKinds.length === 0) {
      out[(tradKinds.length === 1 && ROTH_COUNTERPART[tradKinds[0]]) || "roth_401k"] = cents(roth);
    } else distribute(roth, rothKinds, ret, out);
  }
  if (tradKinds.length) {
    const split = splitEmployeeDeferral(savedTotal, { ret });
    const fullyClassified = split.unclassified <= 0.005;
    const classified = cents(split.sharedTraditional + split.gov457Traditional - split.unclassified);
    distribute(fullyClassified ? traditional : Math.min(traditional, classified), tradKinds, ret, out);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Form values for the classified fields of a saved row. */
export function hydratePaycheckClassified(
  row: { retirement_401k?: unknown; notes?: string | null },
): Pick<PaycheckMoneyForm, "retirement_pretax" | "retirement_roth" | "mandatory_pension" | "employer_db_pension" | "after_tax_deductions" | "notes"> {
  const detail = readPayrollDetail(row.notes);
  const total = pos(row.retirement_401k);
  const split = splitEmployeeDeferral(total, detail);
  const roth = cents(split.sharedRoth + split.gov457Roth);
  return {
    retirement_pretax: String(cents(Math.max(0, total - roth))),
    retirement_roth: String(roth),
    mandatory_pension: String(detail.pension ?? 0),
    employer_db_pension: String(detail.employerDb ?? 0),
    after_tax_deductions: String(detail.postTax ?? 0),
    notes: stripPayrollDetail(row.notes),
  };
}

/** The row's whole employee elective amount (traditional + Roth). */
export function paycheckRetirementTotal(form: PaycheckMoneyForm, _ctx?: PaycheckMoneyContext): number {
  return cents(pos(form.retirement_pretax) + pos(form.retirement_roth));
}

/** The detail tag content the form saves. */
export function paycheckDetail(
  form: Pick<PaycheckMoneyForm, "retirement_pretax" | "retirement_roth" | "mandatory_pension" | "employer_db_pension" | "after_tax_deductions">
    & Partial<Pick<PaycheckMoneyForm, "funding_employee" | "funding_employer" | "employer_retirement_contribution">>,
  ctx: Pick<PaycheckMoneyContext, "savedNotes" | "savedRetirement" | "fundingDefaults" | "employerReduces" | "pensionPretax" | "pensionTaxChoice">,
): PayrollDetail {
  const base = readPayrollDetail(ctx.savedNotes);
  const next: PayrollDetail = { ...base, pension: pos(form.mandatory_pension), employerDb: pos(form.employer_db_pension), postTax: pos(form.after_tax_deductions) };
  // Tax treatment of the mandatory contribution: the saved payment's own, else the company setting.
  const pensionPretax = ctx.pensionTaxChoice ? ctx.pensionTaxChoice === "pretax"
    : pos(base.pension) > 0 ? base.pensionPretax === true : !!ctx.pensionPretax;
  if (pos(next.pension) > 0 && pensionPretax) next.pensionPretax = true; else delete next.pensionPretax;
  // Funding methods: the user's pick, else the saved one, else (new paycheck only) the company default.
  const fund = resolveFormFunding({
    chosen: { employee: form.funding_employee, employer: form.funding_employer },
    saved: base.fund, defaults: ctx.fundingDefaults, employerReduces: !!ctx.employerReduces?.retirement,
    employeeAmount: pos(form.retirement_pretax) + pos(form.retirement_roth),
    employerAmount: pos(form.employer_retirement_contribution),
  }).toSave;
  // An amount cleared in an editor that does not carry the employer field keeps its saved method.
  const kept = { ...(fund ?? {}), ...(form.employer_retirement_contribution === undefined && base.fund?.er && !fund?.er ? { er: base.fund.er } : {}) };
  if (kept.ee || kept.er) next.fund = kept; else delete next.fund;
  // Independent of which fields the employer's Settings show.
  next.ret = reclassifyRetirement(base.ret, pos(form.retirement_pretax), pos(form.retirement_roth), pos(ctx.savedRetirement));
  return next;
}

const fsaOf = (form: PaycheckMoneyForm) =>
  fsaTotal({ health: pos(form.fsa_health), dependent_care: pos(form.fsa_dependent_care), limited_purpose: pos(form.fsa_limited_purpose) });

/**
 * The pre-tax mandatory retirement / pension contribution as the form would
 * save it. The form's Other Pre-Tax field never holds it (`hydrateOtherPreTax`
 * removes the saved part), so it joins the saved pre-tax total exactly once
 * and editing either field leaves the other alone.
 */
export function paycheckPreTaxPension(form: PaycheckMoneyForm, ctx: PaycheckMoneyContext): number {
  return mandatoryPensionPreTax(paycheckDetail(form, ctx));
}

/** "Other pre-tax" field value of a saved row: its pre-tax total without the labelled FSA and pre-tax mandatory amounts. */
export function hydrateOtherPreTax(row: { pre_tax_deductions?: unknown; fsa_health?: unknown; fsa_dependent_care?: unknown; fsa_limited_purpose?: unknown; notes?: string | null }): number {
  const fsa = fsaTotal({ health: pos(row.fsa_health), dependent_care: pos(row.fsa_dependent_care), limited_purpose: pos(row.fsa_limited_purpose) });
  return cents(Math.max(0, pos(row.pre_tax_deductions) - fsa - mandatoryPensionPreTax(readPayrollDetail(row.notes))));
}

/** The paycheck's saved Other Pre-Tax total: the field, the labelled FSA amounts and the pre-tax mandatory contribution. */
const otherPreTaxOf = (form: PaycheckMoneyForm, ctx: PaycheckMoneyContext) =>
  cents(pos(form.deductions_pre_tax) + fsaOf(form) + paycheckPreTaxPension(form, ctx));

/** Inputs of the one net calculation the preview and the save fallback share. */
export function paycheckNetInput(form: PaycheckMoneyForm, ctx: PaycheckMoneyContext): EstimatedNetInput {
  return {
    gross: pos(form.gross_amount),
    federal: pos(form.federal_withholding),
    ss: pos(form.ss_withholding),
    medicare: pos(form.medicare_withholding),
    aggregateFederalPayrollTaxes: pos(form.total_federal_payroll_taxes),
    state: ctx.stateIncomeTaxEnabled ? pos(form.state_withholding) : 0,
    retirement: paycheckRetirementTotal(form, ctx),
    otherPreTax: otherPreTaxOf(form, ctx),
    healthcare: pos(form.healthcare_deduction),
    hsa: pos(form.hsa_contribution),
    employerRetirement: pos(form.employer_retirement_contribution),
    employerRetirementReducesPaycheck: !!ctx.employerReduces?.retirement,
    employerHsa: pos(form.employer_hsa_contribution),
    employerHsaReducesPaycheck: !!ctx.employerReduces?.hsa,
    retirementFunding: paycheckDetail(form, ctx).fund,
    postTax: postTaxTotal(paycheckDetail(form, ctx)),
  };
}

/** Calculated net the form previews and a blank Net Received saves. */
export function paycheckCalculatedNet(form: PaycheckMoneyForm, ctx: PaycheckMoneyContext): number {
  return cents(computeEstimatedNet(paycheckNetInput(form, ctx)));
}

/** Net Received to save: the typed amount (zero included), else the calculated net. */
export function resolvePaycheckNet(form: PaycheckMoneyForm, ctx: PaycheckMoneyContext): number {
  const raw = String(form.net_received ?? "").trim();
  const entered = raw === "" ? NaN : Number(raw);
  if (Number.isFinite(entered) && entered >= 0) return cents(entered);
  return paycheckCalculatedNet(form, ctx);
}

/** Money columns and notes of the saved paycheck. */
export function buildPaycheckMoneyPayload(form: PaycheckMoneyForm, ctx: PaycheckMoneyContext) {
  const gross = num(form.gross_amount);
  return {
    gross_amount: gross,
    paycheck_amount: gross,
    deposited_amount: resolvePaycheckNet(form, ctx),
    taxes_withheld: num(form.total_federal_payroll_taxes),
    federal_withholding: num(form.federal_withholding),
    ss_withholding: num(form.ss_withholding),
    medicare_withholding: num(form.medicare_withholding),
    state_withholding: ctx.stateIncomeTaxEnabled ? num(form.state_withholding) : 0,
    retirement_401k: paycheckRetirementTotal(form, ctx),
    // FSA amounts are a labelled part of the pre-tax total (engines read only the total).
    // A pre-tax mandatory retirement / pension contribution is a labelled part of it too.
    pre_tax_deductions: num(form.deductions_pre_tax) + fsaOf(form) + paycheckPreTaxPension(form, ctx),
    fsa_health: num(form.fsa_health),
    fsa_dependent_care: num(form.fsa_dependent_care),
    fsa_limited_purpose: num(form.fsa_limited_purpose),
    healthcare_deduction: num(form.healthcare_deduction),
    hsa_contribution: num(form.hsa_contribution),
    employer_hsa_contribution: num(form.employer_hsa_contribution),
    employer_retirement_contribution: num(form.employer_retirement_contribution),
    notes: withPayrollDetail(form.notes, paycheckDetail(form, ctx), hasPayrollDetail(ctx.savedNotes)),
  };
}

/** Wages and classified retirement of the paycheck as the form would save it. */
export function paycheckClassification(form: PaycheckMoneyForm, ctx: PaycheckMoneyContext): PaycheckClassification {
  const net = paycheckNetInput(form, ctx);
  return classifyPaycheck({
    gross: net.gross,
    retirement: net.retirement,
    preTaxDeductions: net.otherPreTax,
    fsa: fsaOf(form),
    healthcare: net.healthcare,
    healthcarePretax: !!ctx.healthcarePretax,
    hsa: net.hsa,
    withholding: computeWithholding(net),
    employerRetirement: net.employerRetirement,
    employerRetirementReducesPaycheck: net.employerRetirementReducesPaycheck,
    employerHsa: net.employerHsa,
    employerHsaReducesPaycheck: net.employerHsaReducesPaycheck,
    detail: paycheckDetail(form, ctx),
  });
}

function computeWithholding(net: EstimatedNetInput): number {
  const detailed = net.federal + net.ss + net.medicare;
  return (detailed > 0 ? detailed : Math.max(0, net.aggregateFederalPayrollTaxes)) + net.state;
}

/** Traditional elective deferrals only: the part that lowers federal taxable wages. */
export function paycheckTraditionalRetirement(form: PaycheckMoneyForm, ctx: PaycheckMoneyContext): number {
  const r = paycheckClassification(form, ctx).retirement;
  return cents(r.traditionalElective + r.governmental457Traditional);
}
