/**
 * Extra payroll detail carried with a recurring schedule, a single-paycheck
 * edit and a recorded paycheck, shared by the app and the scheduled
 * conversion job. It is a labelled breakdown stored in the row's notes:
 *
 *   [paycheckmd-detail:{"dental":40,"vision":8,"postTax":25,"ret":{"roth_401k":500}}]
 *
 * Rules (same idea as the FSA breakdown):
 *   • pre-tax dental and vision are INCLUDED in the row's Other Pre-Tax total
 *     (never an additional subtraction) and are Section 125 amounts, so they
 *     leave Social Security and Medicare wages;
 *   • after-tax deductions (general after-tax, and dental or vision marked
 *     after-tax) are in no other field: they only lower the net deposit and
 *     never change taxable wages;
 *   • the retirement breakdown classifies the row's employee retirement
 *     amount. Whatever is not classified keeps the legacy interpretation
 *     (traditional, counted against the shared employee deferral limit).
 *
 *   • a mandatory employee retirement / pension contribution (`pension`) is
 *     never an elective deferral. After-tax by default (e.g. FERS): in no
 *     other field, it lowers the net deposit only, never taxable wages. With
 *     `pensionPretax` (e.g. TRS) it is INCLUDED in the row's Other Pre-Tax
 *     total like FSA: it lowers federal taxable wages and the deposit through
 *     that total, is never a Section 125 amount (Social Security and Medicare
 *     wages are unchanged) and is never subtracted a second time. Whether it
 *     is an annual addition under §415 is plan-specific (`pension415`);
 *     absent means not verified, never "exempt";
 *   • employer defined-benefit pension funding (`employerDb`) is in no other
 *     field: informational only, never employee cash and never part of the
 *     row's employer defined-contribution amount.
 *
 *   • `fund` records HOW each retirement amount was funded, cash only: an
 *     employee amount is taken from the deposit ("deducted", the default) or
 *     paid by the user after the deposit arrives ("after"); an employer amount
 *     is taken from the deposit ("deducted"), paid by the user after the
 *     deposit ("after") or paid by the employer on top of pay ("addition").
 *     It never changes classification, deductibility or limits. A side with
 *     no method keeps the legacy behaviour (employee: deducted; employer: the
 *     company's "reduces my paycheck" setting).
 *
 *   • `healthNondeductible` marks a 1099 / K-1 health insurance premium the
 *     user says is NOT eligible for the self-employed health insurance
 *     deduction. The premium amount and its cash effect are unchanged; only
 *     the AGI deduction is skipped. Absent = deductible (the legacy
 *     treatment). It never applies to W-2 payroll premiums.
 *
 * A row with no tag is a legacy row and behaves exactly as before; nothing
 * here reclassifies a saved amount.
 * Pure: no imports, no I/O.
 */

export type RetirementKind =
  | "traditional_401k" | "roth_401k"
  | "traditional_tsp" | "roth_tsp"
  | "traditional_403b" | "roth_403b"
  | "gov_457b" | "roth_gov_457b"
  | "solo_401k_employee" | "roth_solo_401k_employee";

export const RETIREMENT_KINDS: RetirementKind[] = [
  "traditional_401k", "roth_401k", "traditional_tsp", "roth_tsp", "traditional_403b", "roth_403b",
  "gov_457b", "roth_gov_457b", "solo_401k_employee", "roth_solo_401k_employee",
];

export const RETIREMENT_KIND_LABELS: Record<RetirementKind, string> = {
  traditional_401k: "Traditional 401(k)",
  roth_401k: "Roth 401(k)",
  traditional_tsp: "Traditional TSP",
  roth_tsp: "Roth TSP",
  traditional_403b: "Traditional 403(b)",
  roth_403b: "Roth 403(b)",
  gov_457b: "Governmental 457(b)",
  roth_gov_457b: "Roth governmental 457(b)",
  solo_401k_employee: "Solo 401(k) employee contribution",
  roth_solo_401k_employee: "Roth Solo 401(k) employee contribution",
};

const ROTH_KINDS = new Set<RetirementKind>(["roth_401k", "roth_tsp", "roth_403b", "roth_gov_457b", "roth_solo_401k_employee"]);
const GOV_457_KINDS = new Set<RetirementKind>(["gov_457b", "roth_gov_457b"]);
export const isRothKind = (k: RetirementKind) => ROTH_KINDS.has(k);
export const isGovernmental457Kind = (k: RetirementKind) => GOV_457_KINDS.has(k);

export interface PayrollDetail {
  dental?: number;
  vision?: number;
  /** false = dental and vision are taken after tax. Default: pre-tax (Section 125). */
  dentalVisionPretax?: boolean;
  /** General after-tax deductions per paycheck (not dental or vision). */
  postTax?: number;
  /** Classification of the row's employee retirement amount. */
  ret?: Partial<Record<RetirementKind, number>>;
  /** Mandatory employee retirement / pension contribution per paycheck. */
  pension?: number;
  /** true = `pension` is pre-tax and INCLUDED in the row's Other Pre-Tax total. Absent = after-tax (in no other field). */
  pensionPretax?: boolean;
  /**
   * Plan-specific §415 treatment of `pension`: "counts" = an annual addition,
   * "excluded" = confirmed not one. Absent = not verified (never assumed exempt).
   */
  pension415?: Pension415Treatment;
  /** Employer defined-benefit pension funding per paycheck (informational; in no other field). */
  employerDb?: number;
  /** How the retirement amounts were funded (cash only; see header). */
  fund?: RetirementFunding;
  /** true = the 1099 / K-1 health insurance premium is not deductible. Absent = deductible. */
  healthNondeductible?: boolean;
}

/** The self-employed health insurance premium of this row counts toward the AGI deduction. */
export function selfEmployedHealthDeductible(d: PayrollDetail | null | undefined): boolean {
  return !(d && d.healthNondeductible === true);
}

export type EmployeeRetirementFunding = "deducted" | "after";
export type EmployerRetirementFunding = "deducted" | "after" | "addition";
export interface RetirementFunding {
  ee?: EmployeeRetirementFunding;
  er?: EmployerRetirementFunding;
}

export function normalizeRetirementFunding(raw: unknown): RetirementFunding | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const out: RetirementFunding = {};
  if (r.ee === "deducted" || r.ee === "after") out.ee = r.ee;
  if (r.er === "deducted" || r.er === "after" || r.er === "addition") out.er = r.er;
  return out.ee || out.er ? out : undefined;
}

export interface RetirementCashSplit {
  employeeFunding: EmployeeRetirementFunding;
  employerFunding: EmployerRetirementFunding;
  /** Taken out before the bank deposit. */
  employeeFromDeposit: number;
  employerFromDeposit: number;
  fromDeposit: number;
  /** Paid by the user from cash already received: never part of the expected deposit. */
  afterDeposit: number;
}

/**
 * The ONE rule for how retirement amounts affect cash: what comes out of the
 * expected bank deposit and what the user funds afterwards. Amounts and
 * classification are untouched. `employerReducesByDefault` is the company's
 * existing "reduces my paycheck" setting, used only when the payment has no
 * employer method of its own.
 */
export function retirementCashSplit(input: {
  employee?: unknown; employer?: unknown;
  funding?: RetirementFunding | null; employerReducesByDefault?: boolean;
}): RetirementCashSplit {
  const employee = pos(input.employee), employer = pos(input.employer);
  const ee = input.funding?.ee ?? "deducted";
  const er = input.funding?.er ?? (input.employerReducesByDefault ? "deducted" : "addition");
  const employeeFromDeposit = ee === "after" ? 0 : employee;
  const employerFromDeposit = er === "deducted" ? employer : 0;
  return {
    employeeFunding: ee, employerFunding: er, employeeFromDeposit, employerFromDeposit,
    fromDeposit: pos(employeeFromDeposit + employerFromDeposit),
    afterDeposit: pos((ee === "after" ? employee : 0) + (er === "after" ? employer : 0)),
  };
}

export type Pension415Treatment = "counts" | "excluded";

const TAG = /\n?\[paycheckmd-detail:(\{[^\n]*\})\]/g;
const ONE = /\[paycheckmd-detail:(\{[^\n]*\})\]/;
const pos = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};

/** True when the notes carry a detail tag at all (an empty tag means "explicitly none"). */
export function hasPayrollDetail(notes?: string | null): boolean {
  return ONE.test(String(notes ?? ""));
}

export function normalizePayrollDetail(raw: unknown): PayrollDetail {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: PayrollDetail = {};
  if (pos(r.dental) > 0) out.dental = pos(r.dental);
  if (pos(r.vision) > 0) out.vision = pos(r.vision);
  if (r.dentalVisionPretax === false && (out.dental || out.vision)) out.dentalVisionPretax = false;
  if (pos(r.postTax) > 0) out.postTax = pos(r.postTax);
  if (pos(r.pension) > 0) {
    out.pension = pos(r.pension);
    if (r.pensionPretax === true) out.pensionPretax = true;
    if (r.pension415 === "counts" || r.pension415 === "excluded") out.pension415 = r.pension415;
  }
  if (pos(r.employerDb) > 0) out.employerDb = pos(r.employerDb);
  const fund = normalizeRetirementFunding(r.fund);
  if (fund) out.fund = fund;
  if (r.healthNondeductible === true) out.healthNondeductible = true;
  if (r.ret && typeof r.ret === "object") {
    const ret: Partial<Record<RetirementKind, number>> = {};
    for (const k of RETIREMENT_KINDS) {
      const v = pos((r.ret as Record<string, unknown>)[k]);
      if (v > 0) ret[k] = v;
    }
    if (Object.keys(ret).length) out.ret = ret;
  }
  return out;
}

export function readPayrollDetail(notes?: string | null): PayrollDetail {
  const match = ONE.exec(String(notes ?? ""));
  if (!match) return {};
  try { return normalizePayrollDetail(JSON.parse(match[1])); } catch { return {}; }
}

/** Notes without the tag (what a notes text box should show). */
export function stripPayrollDetail(notes?: string | null): string {
  return String(notes ?? "").replace(TAG, "");
}

/** Replace the tag. `keepEmpty` writes an explicit empty tag (an edit that removed every amount). */
export function withPayrollDetail(notes: string | null | undefined, detail: PayrollDetail | null | undefined, keepEmpty = false): string {
  const text = stripPayrollDetail(notes);
  const d = normalizePayrollDetail(detail);
  if (Object.keys(d).length === 0) return keepEmpty ? `${text}\n[paycheckmd-detail:{}]` : text;
  return `${text}\n[paycheckmd-detail:${JSON.stringify(d)}]`;
}

/** Carry a row's existing tag onto notes rebuilt by an editor that does not edit the detail. */
export function carryPayrollDetail(nextNotes: string | null | undefined, previousNotes: string | null | undefined): string {
  if (!hasPayrollDetail(previousNotes)) return stripPayrollDetail(nextNotes);
  return withPayrollDetail(nextNotes, readPayrollDetail(previousNotes), true);
}

/**
 * Detail that applies to one occurrence: the single-paycheck edit's own tag
 * when it has one, otherwise the schedule's (an edit made by a form that does
 * not know about the detail must not silently drop it).
 */
export function occurrencePayrollDetail(streamNotes?: string | null, overrideNotes?: string | null, modified = false): PayrollDetail {
  if (modified && hasPayrollDetail(overrideNotes)) return readPayrollDetail(overrideNotes);
  return readPayrollDetail(streamNotes);
}

/** Other after-tax deductions (general after-tax, and dental or vision marked after-tax). */
export function otherAfterTaxTotal(d: PayrollDetail | null | undefined): number {
  if (!d) return 0;
  return pos(pos(d.postTax) + (d.dentalVisionPretax === false ? pos(d.dental) + pos(d.vision) : 0));
}

/** Mandatory employee retirement / pension contribution, either tax treatment. Never an elective deferral. */
export function mandatoryPensionTotal(d: PayrollDetail | null | undefined): number {
  return d ? pos(d.pension) : 0;
}

/** Pre-tax mandatory contribution: already INSIDE the row's Other Pre-Tax total (never Section 125). */
export function mandatoryPensionPreTax(d: PayrollDetail | null | undefined): number {
  return d && d.pensionPretax === true ? pos(d.pension) : 0;
}

/** After-tax mandatory contribution: in no other field, lowers the deposit only. */
export function mandatoryPensionAfterTax(d: PayrollDetail | null | undefined): number {
  return d && d.pensionPretax !== true ? pos(d.pension) : 0;
}

/** All after-tax money in no other field (other after-tax + after-tax mandatory pension): lowers the deposit only. */
export function postTaxTotal(d: PayrollDetail | null | undefined): number {
  return pos(otherAfterTaxTotal(d) + mandatoryPensionAfterTax(d));
}

/** Pre-tax dental and vision: part of Other Pre-Tax and Section 125 (FICA-exempt). */
export function section125Detail(d: PayrollDetail | null | undefined): number {
  if (!d || d.dentalVisionPretax === false) return 0;
  return pos(pos(d.dental) + pos(d.vision));
}

export interface DeferralSplit {
  /** Traditional money sharing the employee elective-deferral limit (401(k), 403(b), Solo 401(k) and anything unclassified). */
  sharedTraditional: number;
  /** Roth money sharing the same limit. Never reduces taxable income. */
  sharedRoth: number;
  /** Governmental 457(b): its own separate limit. */
  gov457Traditional: number;
  gov457Roth: number;
  /** Part of the amount with no classification (legacy interpretation: shared traditional). */
  unclassified: number;
}

/**
 * Split one row's employee retirement amount by tax treatment. Classified
 * amounts above the row's total are scaled down; the unclassified remainder
 * keeps the legacy treatment.
 */
export function splitEmployeeDeferral(amount: unknown, detail?: PayrollDetail | null): DeferralSplit {
  const total = pos(amount);
  const ret = detail?.ret ?? {};
  const classified = RETIREMENT_KINDS.reduce((s, k) => s + pos(ret[k]), 0);
  const scale = classified > total && classified > 0 ? total / classified : 1;
  const out: DeferralSplit = { sharedTraditional: 0, sharedRoth: 0, gov457Traditional: 0, gov457Roth: 0, unclassified: 0 };
  for (const k of RETIREMENT_KINDS) {
    const v = pos(ret[k]) * scale;
    if (v <= 0) continue;
    if (isGovernmental457Kind(k)) out[isRothKind(k) ? "gov457Roth" : "gov457Traditional"] += v;
    else out[isRothKind(k) ? "sharedRoth" : "sharedTraditional"] += v;
  }
  out.unclassified = Math.max(0, total - Math.min(total, classified));
  out.sharedTraditional += out.unclassified;
  for (const k of Object.keys(out) as Array<keyof DeferralSplit>) out[k] = Math.round(out[k] * 100) / 100;
  return out;
}

/**
 * Section 125 amount of one paycheck (leaves Social Security and Medicare
 * wages): classified FSA and pre-tax dental/vision, limited to the row's
 * Other Pre-Tax total, plus payroll HSA and a pre-tax health premium.
 * Unrestricted Other Pre-Tax is never assumed to be Section 125.
 */
export function section125Amount(input: {
  preTaxDeductions?: unknown; fsa?: unknown; hsa?: unknown; healthcare?: unknown;
  healthcarePretax?: boolean; detail?: PayrollDetail | null;
}): number {
  const classified = pos(input.fsa) + section125Detail(input.detail);
  return Math.min(pos(input.preTaxDeductions), classified) + pos(input.hsa) + (input.healthcarePretax ? pos(input.healthcare) : 0);
}

export interface PaycheckClassificationInput {
  gross: unknown;
  /** The row's employee elective retirement amount (traditional + Roth, every plan). */
  retirement?: unknown;
  /** The row's Other Pre-Tax total. FSA and pre-tax dental/vision are INCLUDED in it. */
  preTaxDeductions?: unknown;
  /** Classified FSA amounts inside `preTaxDeductions`. */
  fsa?: unknown;
  healthcare?: unknown;
  /** Health premium is taken pre-tax (employer setting). Default: after-tax. */
  healthcarePretax?: boolean;
  /** Employee payroll HSA (Section 125). */
  hsa?: unknown;
  /** All tax withheld from the paycheck (federal income tax, Social Security, Medicare, state). */
  withholding?: unknown;
  /** The row's employer defined-contribution amount (match, profit sharing, agency TSP). */
  employerRetirement?: unknown;
  /** Employer setting: the employer contribution is funded from the employee's compensation. */
  employerRetirementReducesPaycheck?: boolean;
  employerHsa?: unknown;
  employerHsaReducesPaycheck?: boolean;
  detail?: PayrollDetail | null;
}

export interface PaycheckClassification {
  gross: number;
  /** Gross − Other Pre-Tax − payroll HSA − pre-tax health premium − traditional elective deferrals. */
  federalTaxableWages: number;
  /** Gross − Section 125 amounts. Retirement and after-tax money never reduce it. */
  ficaWages: number;
  section125: number;
  /** Employee money leaving the paycheck other than tax (pre-tax and after-tax). */
  employeeCashDeductions: number;
  /** Employer contributions funded from the employee's compensation (per employer setting). */
  employerFundedFromCompensation: number;
  /** Gross − withholding − employee cash deductions − employer amounts funded from compensation. */
  calculatedNetPay: number;
  /** Other after-tax deductions (not pension). */
  otherAfterTax: number;
  retirement: {
    /** Traditional elective deferrals sharing the employee limit (401(k), 403(b), TSP, Solo, unclassified). */
    traditionalElective: number;
    /** Roth elective deferrals sharing the same limit. */
    rothElective: number;
    /** Governmental 457(b): its own separate limit. */
    governmental457Traditional: number;
    governmental457Roth: number;
    /** Part of the employee amount with no classification (inside traditionalElective). */
    unclassified: number;
    /** Every employee elective deferral in the row. Mandatory pension is never in it. */
    employeeElectiveTotal: number;
    /** Mandatory after-tax employee pension contribution. */
    mandatoryPensionAfterTax: number;
    /** Mandatory pre-tax employee contribution (inside Other Pre-Tax; lowers federal wages, not FICA wages). */
    mandatoryPensionPreTax: number;
    /** Plan-specific §415 treatment of the pension contribution. */
    pension415: Pension415Treatment | "unverified" | null;
    /** Pension amount recorded as an annual addition by the plan ("counts" only). */
    pensionAnnualAdditions: number;
    /** Employer defined-contribution funding (uses defined-contribution capacity). */
    employerDefinedContribution: number;
    /** Employer defined-benefit funding (informational: no defined-contribution capacity, no employee cash). */
    employerDefinedBenefit: number;
  };
}

/**
 * One paycheck's wages, cash deductions, net pay and classified retirement
 * money. The single rule every surface should read; it never caps, scales to
 * a limit or reclassifies a saved amount.
 */
export function classifyPaycheck(input: PaycheckClassificationInput): PaycheckClassification {
  const cents = (v: number) => Math.round(v * 100) / 100;
  const detail = input.detail ?? null;
  const gross = pos(input.gross);
  const preTax = pos(input.preTaxDeductions);
  const healthcare = pos(input.healthcare);
  const hsa = pos(input.hsa);
  const employeeElective = pos(input.retirement);
  const split = splitEmployeeDeferral(employeeElective, detail);
  const traditional = split.sharedTraditional + split.gov457Traditional;
  const section125 = section125Amount({
    preTaxDeductions: preTax, fsa: input.fsa, hsa, healthcare, healthcarePretax: input.healthcarePretax, detail,
  });
  // The pre-tax part is already inside `preTax`; only the after-tax part is its own deduction.
  const pensionAll = mandatoryPensionTotal(detail);
  const pension = mandatoryPensionAfterTax(detail);
  const otherAfterTax = otherAfterTaxTotal(detail);
  const employerDc = pos(input.employerRetirement);
  const cash = retirementCashSplit({
    employee: employeeElective, employer: employerDc, funding: detail?.fund,
    employerReducesByDefault: input.employerRetirementReducesPaycheck,
  });
  const employerFunded = cash.employerFromDeposit
    + (input.employerHsaReducesPaycheck ? pos(input.employerHsa) : 0);
  const employeeCashDeductions = cash.employeeFromDeposit + preTax + healthcare + hsa + pension + otherAfterTax;
  return {
    gross,
    federalTaxableWages: cents(Math.max(0, gross - preTax - hsa - (input.healthcarePretax ? healthcare : 0) - traditional)),
    ficaWages: cents(Math.max(0, gross - section125)),
    section125: cents(section125),
    employeeCashDeductions: cents(employeeCashDeductions),
    employerFundedFromCompensation: cents(employerFunded),
    calculatedNetPay: cents(Math.max(0, gross - pos(input.withholding) - employeeCashDeductions - employerFunded)),
    otherAfterTax,
    retirement: {
      traditionalElective: split.sharedTraditional,
      rothElective: split.sharedRoth,
      governmental457Traditional: split.gov457Traditional,
      governmental457Roth: split.gov457Roth,
      unclassified: split.unclassified,
      employeeElectiveTotal: employeeElective,
      mandatoryPensionAfterTax: pension,
      mandatoryPensionPreTax: mandatoryPensionPreTax(detail),
      pension415: pensionAll > 0 ? (detail?.pension415 ?? "unverified") : null,
      pensionAnnualAdditions: detail?.pension415 === "counts" ? pensionAll : 0,
      employerDefinedContribution: employerDc,
      employerDefinedBenefit: detail ? pos(detail.employerDb) : 0,
    },
  };
}
