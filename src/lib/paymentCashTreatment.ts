/**
 * How a saved payment's retirement amounts affect the CASH expected in the
 * bank. Classification and saved amounts never change here; this only decides
 * what is subtracted from gross when working out the expected net deposit.
 *
 *  - Employer retirement / employer HSA reduce the deposit only when the
 *    company's existing Income Entry Setting "… reduces my paycheck" is on
 *    (`resolveEmployerPaycheckReduction`). No second setting exists.
 *  - Employee retirement reduces the deposit when it was withheld from the
 *    payment (the default). A payment whose notes carry the
 *    `[paycheckmd-retirement:separate]` marker paid it separately: the saved
 *    amount stays on the payment, it just is not expected to be missing from
 *    the deposit.
 *  - A payment's own funding methods (`fund` in its payroll detail tag) win
 *    over both: they are the payment's saved treatment, so a later change to
 *    company defaults never reinterprets it. A payment without them is a
 *    legacy payment and behaves exactly as above.
 */
import { normalizeFilingType, resolveEmployerPaycheckReduction, type FilingType } from "./filingTypes";
import {
  readPayrollDetail, withPayrollDetail, hasPayrollDetail,
  type EmployeeRetirementFunding, type EmployerRetirementFunding, type RetirementFunding,
} from "./payrollDetail";

export interface PaymentCashTreatment {
  employerRetirementReducesPaycheck: boolean;
  employerHsaReducesPaycheck: boolean;
  /** Employee retirement was paid separately, not withheld from this payment. */
  retirementMadeSeparately: boolean;
  /** The payment's own saved funding methods (absent = legacy payment). */
  funding?: RetirementFunding;
}

/* ─── Funding method: labels, company defaults, payment notes ─── */

export const EMPLOYEE_FUNDING_LABELS: Record<EmployeeRetirementFunding, string> = {
  deducted: "Payroll deduction (taken out of my pay)",
  after: "Funded separately (I contribute after I'm paid)",
};
export const EMPLOYER_FUNDING_LABELS: Record<EmployerRetirementFunding, string> = {
  deducted: "Payroll deduction (reduces my pay)",
  after: "Funded separately (contributed after I'm paid)",
  addition: "Paid by employer in addition to my pay",
};

/** Company default keys, stored beside the existing "reduces my paycheck" setting. */
export const EMPLOYEE_RETIREMENT_FUNDING_KEY = "employee_retirement_funding" as const;
export const EMPLOYER_RETIREMENT_FUNDING_KEY = "employer_retirement_funding" as const;

export interface RetirementFundingDefaults {
  employee: EmployeeRetirementFunding;
  employer: EmployerRetirementFunding;
}

/**
 * Company defaults applied to NEW payments only. The employer default extends
 * the existing "reduces my paycheck" setting (on = deducted, off = in addition
 * to pay); "after deposit" is the one value that setting could not express.
 */
export function resolveRetirementFundingDefaults(
  filingType: FilingType,
  saved: Record<string, unknown> | null | undefined,
): RetirementFundingDefaults {
  const s = saved || {};
  const reduces = resolveEmployerPaycheckReduction(filingType, s as any).retirement;
  const er = s[EMPLOYER_RETIREMENT_FUNDING_KEY];
  return {
    employee: s[EMPLOYEE_RETIREMENT_FUNDING_KEY] === "after" ? "after" : "deducted",
    employer: er === "after" && !reduces ? "after" : reduces ? "deducted" : "addition",
  };
}

/** Company settings patch for a chosen employer default (keeps the existing setting in step). */
export function employerFundingSettingsPatch(method: EmployerRetirementFunding): Record<string, unknown> {
  return { employer_retirement_reduces_paycheck: method === "deducted", [EMPLOYER_RETIREMENT_FUNDING_KEY]: method };
}

/** A payment's own funding methods, from its notes (legacy "made separately" marker included). */
export function readRetirementFunding(notes?: string | null): RetirementFunding | undefined {
  const fund = readPayrollDetail(notes).fund;
  const ee = fund?.ee ?? (isRetirementMadeSeparately(notes) ? "after" : undefined);
  const out: RetirementFunding = { ...(ee ? { ee } : {}), ...(fund?.er ? { er: fund.er } : {}) };
  return out.ee || out.er ? out : undefined;
}

/** Notes carrying the given funding methods (other payroll detail kept; legacy marker replaced). */
export function withRetirementFunding(notes: string | null | undefined, funding: RetirementFunding | null | undefined): string {
  const text = stripRetirementSeparate(notes);
  const { fund: _old, ...rest } = readPayrollDetail(text);
  const next = funding && (funding.ee || funding.er) ? { ...rest, fund: funding } : rest;
  return withPayrollDetail(text, next, hasPayrollDetail(text));
}

/**
 * Funding methods a form shows and saves. `chosen` holds what the user picked
 * ("" = untouched). A new payment takes the company defaults; an existing
 * payment keeps its saved methods, and a legacy one keeps the legacy behaviour
 * until the user picks a method.
 */
export function resolveFormFunding(input: {
  chosen: { employee?: EmployeeRetirementFunding | ""; employer?: EmployerRetirementFunding | "" };
  saved?: RetirementFunding | null;
  /** Company defaults: pass ONLY for a new payment. */
  defaults?: RetirementFundingDefaults | null;
  /** The company's existing "reduces my paycheck" setting (legacy employer behaviour). */
  employerReduces?: boolean;
  employeeAmount?: number;
  employerAmount?: number;
}): { effective: Required<RetirementFunding>; toSave: RetirementFunding | undefined } {
  const ee = input.chosen.employee || input.saved?.ee || undefined;
  const er = input.chosen.employer || input.saved?.er || undefined;
  const effective: Required<RetirementFunding> = {
    ee: ee ?? input.defaults?.employee ?? "deducted",
    er: er ?? input.defaults?.employer ?? (input.employerReduces ? "deducted" : "addition"),
  };
  const toSave: RetirementFunding = {};
  const eeSave = ee ?? (input.defaults && effective.ee === "after" ? "after" : undefined);
  const erSave = er ?? (input.defaults ? effective.er : undefined);
  if (eeSave && (Number(input.employeeAmount) || 0) > 0) toSave.ee = eeSave;
  if (erSave && (Number(input.employerAmount) || 0) > 0) toSave.er = erSave;
  return { effective, toSave: toSave.ee || toSave.er ? toSave : undefined };
}

export const NO_CASH_REDUCTION: PaymentCashTreatment = {
  employerRetirementReducesPaycheck: false,
  employerHsaReducesPaycheck: false,
  retirementMadeSeparately: false,
};

const TAG = /\n?\[paycheckmd-retirement:separate\]/g;

export function isRetirementMadeSeparately(notes?: string | null): boolean {
  return /\[paycheckmd-retirement:separate\]/.test(String(notes ?? ""));
}

/** Notes without the marker (what a notes text box should show). */
export function stripRetirementSeparate(notes?: string | null): string {
  return String(notes ?? "").replace(TAG, "");
}

export function withRetirementSeparate(notes: string | null | undefined, separate: boolean): string {
  const text = stripRetirementSeparate(notes);
  return separate ? `${text}\n[paycheckmd-retirement:separate]` : text;
}

interface CompanyLike {
  id: string;
  name?: string | null;
  companyType?: string | null;
  advancedFieldVisibility?: Record<string, boolean> | null;
}

type RecordLike = Record<string, any> | null | undefined;

/**
 * Cash treatment of one saved payment: its company's existing setting plus the
 * payment's own "made separately" marker. `fallback` is the ledger row of a
 * business payment (company and notes when the income record has none).
 */
export function resolvePaymentCashTreatment(
  record: RecordLike,
  companies: ReadonlyArray<CompanyLike> | null | undefined,
  fallback?: RecordLike,
): PaymentCashTreatment {
  const sourceId = record?.source_id || fallback?.source_id || null;
  const name = String(record?.company || fallback?.entity || "").trim().toLowerCase();
  const company = (companies || []).find((c) => sourceId && c.id === sourceId)
    ?? (name ? (companies || []).find((c) => String(c.name || "").trim().toLowerCase() === name) : undefined);
  const filingType = normalizeFilingType(record?.income_type || fallback?.company_type || company?.companyType || "1099_schedule_c");
  const reduces = company
    ? resolveEmployerPaycheckReduction(filingType, company.advancedFieldVisibility as any)
    : { retirement: false, hsa: false };
  // Only a saved method in the detail tag is the payment's own; the legacy
  // "made separately" marker keeps its legacy meaning.
  const own = readPayrollDetail(record?.notes).fund, other = readPayrollDetail(fallback?.notes).fund;
  const funding: RetirementFunding = {
    ...((own?.ee ?? other?.ee) ? { ee: own?.ee ?? other?.ee } : {}),
    ...((own?.er ?? other?.er) ? { er: own?.er ?? other?.er } : {}),
  };
  return {
    employerRetirementReducesPaycheck: reduces.retirement,
    employerHsaReducesPaycheck: reduces.hsa,
    retirementMadeSeparately: funding.ee
      ? funding.ee === "after"
      : isRetirementMadeSeparately(record?.notes) || isRetirementMadeSeparately(fallback?.notes),
    ...(funding.ee || funding.er ? { funding } : {}),
  };
}

export type CashTreatmentOf = (record: RecordLike, fallback?: RecordLike) => PaymentCashTreatment;

export const cashTreatmentResolver = (companies: ReadonlyArray<CompanyLike> | null | undefined): CashTreatmentOf =>
  (record, fallback) => resolvePaymentCashTreatment(record, companies, fallback);
