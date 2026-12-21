/**
 * Classified retirement and pension money on a W-2 year-to-date summary.
 *
 * The summary keeps the paycheck shape: `retirement_401k` is the whole
 * employee elective amount (traditional + Roth) and the Roth part, the
 * mandatory after-tax pension and employer pension funding live in the
 * labelled detail tag of the summary's notes (no extra columns). A summary
 * with no tag is a legacy summary: all of it is traditional, exactly as
 * before. General after-tax deductions stay in `post_tax_deductions`, never
 * in the tag, so they are not subtracted twice.
 *
 * Reconciliation with recorded paychecks: the paychecks inside the summary's
 * period replace their share of the summary TOTAL first (so no dollar is
 * counted twice), and what is left is classified by what the summary says
 * its Roth and 457(b) parts were, less the same parts already recorded.
 * Pure.
 */
import {
  mandatoryPensionAfterTax, mandatoryPensionPreTax, normalizePayrollDetail, readPayrollDetail, splitEmployeeDeferral, withPayrollDetail,
  type DeferralSplit, type PayrollDetail,
} from "./payrollDetail";
import { isInTaxYear } from "./taxYearScope";
import { buildPlannerClassified, hydratePlannerClassified, plannerClassifiedSource } from "./plannerPaycheckDetail";

const pos = (v: unknown) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const cents = (v: number) => Math.round(v * 100) / 100;

type YtdRow = { retirement_401k?: unknown; notes?: string | null };

export interface YtdClassifiedForm {
  /** Traditional (or unclassified legacy) elective contributions; never includes the Roth part. */
  traditional: string;
  roth: string;
  /** Mandatory employee retirement / pension contributions for the period. */
  pension: string;
  /** Their tax treatment. Absent = keep the summary's saved treatment (post-tax when it has none). */
  pensionTax?: "pretax" | "posttax";
  /** Employer pension funding for the period (informational). */
  employerDb: string;
}

/** Form values for a saved summary (a new one starts empty). */
export function hydrateYtdClassified(entry?: YtdRow | null): YtdClassifiedForm {
  const h = hydratePlannerClassified(plannerClassifiedSource(entry));
  const detail = readPayrollDetail(entry?.notes);
  return {
    traditional: h.retirement_401k, roth: h.retirement_roth, pension: h.mandatory_pension, employerDb: h.employer_db_pension,
    // Only a summary that records a contribution has a treatment of its own.
    ...(pos(detail.pension) > 0 ? { pensionTax: detail.pensionPretax ? "pretax" as const : "posttax" as const } : {}),
  };
}

/**
 * "Other pre-tax" field of a saved summary. A pre-tax mandatory contribution
 * is part of the saved `other_pretax` total (so every calculation already
 * counts it once) but has its own field in the form.
 */
export function hydrateYtdOtherPretax(entry?: (YtdRow & { other_pretax?: unknown }) | null): number {
  return cents(Math.max(0, pos(entry?.other_pretax) - mandatoryPensionPreTax(readPayrollDetail(entry?.notes))));
}

/** Saved `retirement_401k` (traditional + Roth) and notes (with the detail tag) of a summary. */
export function buildYtdClassified(form: YtdClassifiedForm, entry?: YtdRow | null): {
  retirement_401k: number; notes: string;
  /** Pre-tax mandatory contribution: add it to the form's Other pre-tax amount to get the saved `other_pretax`. */
  preTaxPension: number;
} {
  const built = buildPlannerClassified({
    retirement_401k: form.traditional, retirement_roth: form.roth, mandatory_pension: form.pension,
    employer_db_pension: form.employerDb, after_tax_deductions: "",
  }, plannerClassifiedSource(entry), form.pensionTax ? { pensionTaxChoice: form.pensionTax } : undefined);
  return { retirement_401k: built.retirement401k, notes: built.withNotes(entry?.notes), preTaxPension: mandatoryPensionPreTax(built.detail) };
}

/** The classification a summary carries (retirement split, pension, employer pension funding). */
export function ytdSummaryDetail(entry: YtdRow | null | undefined): PayrollDetail {
  const d = readPayrollDetail(entry?.notes);
  return normalizePayrollDetail({ ret: d.ret, pension: d.pension, pensionPretax: d.pensionPretax, pension415: d.pension415, employerDb: d.employerDb });
}

/** Notes of the summary's ledger copy: its label plus the same classification. */
export function ytdMirrorNotes(label: string, entry: YtdRow | null | undefined): string {
  return withPayrollDetail(label, ytdSummaryDetail(entry));
}

/** Mandatory after-tax pension on the summary: lowers the deposit, never taxable wages or elective deferrals. */
export function ytdSummaryPension(entry: YtdRow | null | undefined): number {
  // A pre-tax contribution is already inside the summary's pre-tax total, never subtracted twice.
  return mandatoryPensionAfterTax(ytdSummaryDetail(entry));
}

export interface YtdDeferralResidual extends DeferralSplit {
  /** Everything the summary still adds (traditional + Roth, every plan). */
  total: number;
  /** The part that reduces federal taxable wages (traditional, shared limit and 457(b)). */
  traditional: number;
}

/**
 * What a summary's employee retirement amount still adds once the paychecks
 * recorded inside its period are counted on their own.
 */
export function ytdDeferralResidual(summary: YtdRow, overlappingPaychecks: ReadonlyArray<YtdRow> = []): YtdDeferralResidual {
  const own = splitEmployeeDeferral(summary.retirement_401k, readPayrollDetail(summary.notes));
  const recorded = { sharedRoth: 0, gov457Roth: 0, gov457Traditional: 0, total: 0 };
  for (const e of overlappingPaychecks) {
    const s = splitEmployeeDeferral(e.retirement_401k, readPayrollDetail(e.notes));
    recorded.sharedRoth += s.sharedRoth;
    recorded.gov457Roth += s.gov457Roth;
    recorded.gov457Traditional += s.gov457Traditional;
    recorded.total += pos(e.retirement_401k);
  }
  let left = cents(Math.max(0, pos(summary.retirement_401k) - recorded.total));
  const total = left;
  const take = (key: "sharedRoth" | "gov457Roth" | "gov457Traditional") => {
    const v = cents(Math.min(left, Math.max(0, own[key] - recorded[key])));
    left = cents(left - v);
    return v;
  };
  const sharedRoth = take("sharedRoth");
  const gov457Roth = take("gov457Roth");
  const gov457Traditional = take("gov457Traditional");
  return {
    sharedTraditional: left, sharedRoth, gov457Traditional, gov457Roth,
    unclassified: cents(Math.min(left, own.unclassified)),
    total, traditional: cents(left + gov457Traditional),
  };
}

/** A reconciled summary as the tax estimate counts it (`useTaxEstimate().reconciledYtdSummariesForecast`). */
export interface ReconciledYtdRetirement { id: string; retirement: number; rothRetirement?: number }

/**
 * Employee retirement money one ledger row adds, for views that read the
 * ledger (Retirement Planner). A year-to-date summary's ledger copy counts
 * only what the estimate still takes from its summary after the paychecks
 * recorded inside the period, so no dollar is counted twice; every other row
 * counts as saved. `pretax` is the part that reduces taxable income (never Roth).
 */
export function ledgerRetirementAmounts(
  entry: YtdRow & { linked_ytd_catchup_id?: unknown },
  summaries: ReadonlyArray<ReconciledYtdRetirement> = [],
): { employee: number; pretax: number } {
  const summary = entry.linked_ytd_catchup_id ? summaries.find((s) => String(s.id) === String(entry.linked_ytd_catchup_id)) : undefined;
  if (summary) return { employee: cents(pos(summary.retirement) + pos(summary.rothRetirement)), pretax: cents(pos(summary.retirement)) };
  const split = splitEmployeeDeferral(entry.retirement_401k, readPayrollDetail(entry.notes));
  return { employee: pos(entry.retirement_401k), pretax: cents(split.sharedTraditional + split.gov457Traditional) };
}

/** A year-to-date summary's ledger copy whose summary the tax estimate counts (so its reconciled remainder is known). */
export function isReconciledYtdLedgerCopy(
  entry: { linked_ytd_catchup_id?: unknown },
  summaries: ReadonlyArray<ReconciledYtdRetirement> = [],
): boolean {
  return !!entry.linked_ytd_catchup_id && summaries.some((s) => String(s.id) === String(entry.linked_ytd_catchup_id));
}

/** Ledger rows carrying retirement money dated in one financial year (Tax Savings retirement deduction). */
export function retirementLedgerEntriesForYear<T extends { income_date?: string | null; retirement_401k?: unknown; employer_retirement_contribution?: unknown }>(
  entries: ReadonlyArray<T> | null | undefined,
  taxYear: number,
): T[] {
  return (entries ?? []).filter(
    (e) => isInTaxYear(e.income_date, taxYear) && (pos(e.retirement_401k) > 0 || pos(e.employer_retirement_contribution) > 0),
  );
}
