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
 */
import { normalizeFilingType, resolveEmployerPaycheckReduction } from "./filingTypes";

export interface PaymentCashTreatment {
  employerRetirementReducesPaycheck: boolean;
  employerHsaReducesPaycheck: boolean;
  /** Employee retirement was paid separately, not withheld from this payment. */
  retirementMadeSeparately: boolean;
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
  return {
    employerRetirementReducesPaycheck: reduces.retirement,
    employerHsaReducesPaycheck: reduces.hsa,
    retirementMadeSeparately: isRetirementMadeSeparately(record?.notes) || isRetirementMadeSeparately(fallback?.notes),
  };
}

export type CashTreatmentOf = (record: RecordLike, fallback?: RecordLike) => PaymentCashTreatment;

export const cashTreatmentResolver = (companies: ReadonlyArray<CompanyLike> | null | undefined): CashTreatmentOf =>
  (record, fallback) => resolvePaymentCashTreatment(record, companies, fallback);
