/**
 * Canonical helper for the "Recommended quarterly estimated tax payment".
 *
 * Single source of truth used by:
 *   - components/dashboard/QuarterlyTracker.tsx       (Tax Overview header + tracker)
 *   - components/dashboard/QuarterlyPaymentCallout.tsx (Dashboard near-deadline callout)
 *   - pages/Dashboard.tsx                              (Financial Score quarter math)
 *   - pages/Taxes.tsx                                  (Tax Overview)
 *
 * Quarter labels, calendar windows, and IRS due dates are sourced from
 * `src/lib/quarters.ts` so every caller agrees on the same Q1–Q4 boundaries.
 *
 * Formula:
 *   recommendedQuarterlyPayment =
 *     max(0, quarterTarget - paidThisQuarter - savedThisQuarter)
 *
 *   paidThisQuarter   = W-2 federal income-tax withholding (`federal_withholding` only)
 *                     + 1099/K-1 federal payroll withholding on income dated this quarter
 *                     + estimated tax payments logged for this applied_quarter
 *                       (getQuarterPayments).
 *   savedThisQuarter  = reserves (paycheck additional_tax_reserve,
 *                     + transaction.actual_withholding, investment actual_tax_saved,
 *                     + manual tax_savings entries) minus any portion already
 *                     converted into estimated tax payments (double-count guard):
 *
 *     savedThisQuarter = max(0, rawSavedThisQuarter - estimatedPaymentsMade)
 *
 * Reserves are NEVER reported as paid.
 */
import {
  getQuarterPaymentsByJurisdiction,
  getCurrentQuarter,
  type QuarterLabel,
  type QuarterNumber,
} from "@/lib/quarters";
import { getFederalIncomeTaxWithheld } from "@/lib/federalWithholding";
import {
  computeCatchUpRecommendation,
  expectedOrdinaryCoverageForEvents,
  deriveBaselineQuarterTarget,

  type CoverageStatus,
} from "@/lib/catchUpRecommendation";
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { isBusinessIncomeType } from "@/lib/ledgerRouting";
import { parseLocalDate } from "@/lib/localDate";
import { additionalFundingNeeded, resolveReserveFunding } from "@/lib/taxReserves";

import type { InvestmentIncomeEntry } from "@/hooks/useInvestmentIncome";

export type QuarterNum = QuarterNumber;

export type DashboardCalloutMode = "none" | "due_soon" | "overdue";

export interface QuarterRecommendationInput {
  annualTaxLiability: number;
  /**
   * Excess Social Security credit of the same estimate (one person, several
   * employers). A federal payment credit: each quarter is credited the same
   * share of it as its share of the annual liability, so the four quarters
   * add up to the credit exactly once. The target itself is unchanged.
   */
  annualExcessSocialSecurityCredit?: number;
  /** Defaults to the current calendar year. */
  year?: number;
  /** Defaults to the current calendar quarter. */
  quarter?: QuarterNum;
  quarterMethod?: "even" | "dynamic";
  incomeEntries?: any[];
  personalEntries?: any[];
  transactions?: any[];
  /**
   * Income-weighting inputs only (dynamic quarter share and the fallback
   * ordinary rate): the canonical counted income of the full-year estimate.
   * Omitted = the saved `transactions` / `personalEntries` are weighted.
   */
  weightTransactions?: any[];
  weightPersonalEntries?: any[];
  investmentEntries?: InvestmentIncomeEntry[];
  /** Used only in dynamic mode to share annual liability across quarters. */
  projectedPaychecks?: Array<{
    date: string;
    grossAmount: number;
    streamId?: string;
    type?: string;
    federalWithholding?: number | null;
    stateWithholding?: number | null;
    taxesWithheld?: number | null;
    ssWithholding?: number | null;
    medicareWithholding?: number | null;
    matchStatus?: string | null;
    isSkipped?: boolean | null;
    /** Canonical ordinary coverage for this occurrence (catch-up disabled). */
    ordinaryCoverage?: number | null;
  }>;
  payments?: Array<{
    quarter?: string;
    applied_quarter?: string;
    applied_tax_year?: number;
    payment_date?: string;
    amount: number | string;
    /** "federal" | "state"; anything else is unclassified and credits no target. */
    jurisdiction?: string | null;
  }>;
  /**
   * State tax (personal + business state) contained in `annualTaxLiability`.
   * Splits the quarter target into a federal and a state part so a payment is
   * credited only against its own jurisdiction. Omitted = the whole target is
   * federal, so state payments credit nothing.
   */
  annualStateTaxLiability?: number;
  /** Optional manual `tax_savings` rows (counted toward "savedFromIncome"). */
  manualSavings?: Array<{ savings_date?: string; amount: number | string }>;
  /**
   * Whether state income tax is part of `annualTaxLiability`. When true, state
   * withholding dated in the quarter counts toward Paid — keeping the target
   * and the credits symmetric. When false (default) state tax is neither in
   * the target nor credited.
   */
  stateIncomeTaxIncludedInTarget?: boolean;
  /**
   * Remaining savings opportunities (paychecks / income events) before the
   * deadline, used to spread any shortfall PROSPECTIVELY. Defaults to 1.
   */
  remainingOpportunities?: number;
  /**
   * Quarter target the user was previously recommended against, when known.
   * Only used to label a gap as "estimate increased" instead of "behind".
   */
  baselineQuarterTarget?: number;
  /**
   * Income entry ids whose recommendation was created by the liability-changing
   * event currently being evaluated. Excluded from the prior-compliance
   * baseline only — no dollar amount, aggregation or source row is affected.
   */
  excludeRecommendationEntryIds?: string[];
  /**
   * Snapshot of this quarter's target taken once the quarter's income period
   * closed. When provided AND the period has ended, the target can no longer
   * increase from later-quarter income (it may still decrease). No other
   * quarterly math changes.
   */
  frozenQuarterTarget?: number | null;

  /**
   * Last date (YYYY-MM-DD) whose recorded reserves count as saved. Actual
   * views pass the report cutoff (today for the running year); forecast views
   * pass the end of the tax year. Omitted = every reserve dated in the quarter.
   */
  reserveCutoff?: string | null;
  /**
   * Last PAYMENT date (YYYY-MM-DD) whose estimated payments are credited and
   * drawn from reserves (see `paymentReportCutoff`). The quarter still comes
   * from the payment's assigned tax year and quarter. Omitted = every payment.
   */
  paymentCutoff?: string | null;

  /** Used for the "due soon / overdue" callout window. Defaults to `new Date()`. */
  now?: Date;
}


export interface QuarterSourceRow {
  key: string;
  label: string;
  /** Real submitted withholding/payments dated this quarter. */
  paid: number;
  /** Reserves earmarked but not yet paid. */
  saved: number;
}

export interface QuarterRecommendation {
  // ── Identifiers ───────────────────────────────────────────────────────────
  /** Canonical quarter label (e.g. "Q2"). Same value as `quarter`. */
  quarterLabel: QuarterLabel;
  /** Backwards-compat alias of quarterLabel. */
  label: QuarterLabel;
  /** Numeric quarter (1-4). */
  quarter: QuarterNum;
  /** Tax year the quarter belongs to. */
  taxYear: number;
  /** Backwards-compat alias of taxYear. */
  year: number;

  // ── Window ────────────────────────────────────────────────────────────────
  /** Start of the calendar quarter (inclusive). */
  start: Date;
  /** End of the calendar quarter (exclusive). */
  end: Date;
  /** IRS estimated-tax due date for the quarter. */
  deadline: Date;
  /** Short display label, e.g. "Jun 15". */
  deadlineLabel: string;

  // ── Money ─────────────────────────────────────────────────────────────────
  quarterTarget: number;
  paidFromWithholding: number;        // W-2 + 1099/K-1 federal withholding
  /** This quarter's share of the excess Social Security credit, counted in Paid. */
  excessSocialSecurityCreditThisQuarter: number;
  /**
   * Estimated payments CREDITED to this quarter's target: federal payments
   * against the federal part, state payments against the state part. State
   * payments never cover federal tax (or the reverse) and unclassified
   * payments cover neither.
   */
  estimatedPaymentsMade: number;
  /** Every payment recorded for this quarter, whatever its jurisdiction. */
  recordedPaymentsThisQuarter: number;
  federalPaymentsThisQuarter: number;
  statePaymentsThisQuarter: number;
  /** Recorded but not marked Federal or State — credited to nothing. */
  unclassifiedPaymentsThisQuarter: number;
  /** Federal/state payments beyond their own part of the target (not credited). */
  uncreditedClassifiedPaymentsThisQuarter: number;
  /** Federal part of `quarterTarget` (income tax, SE tax and other federal tax). */
  quarterFederalTarget: number;
  /** State part of `quarterTarget` (0 when state tax is not in the target). */
  quarterStateTarget: number;
  paidThisQuarter: number;            // paidFromWithholding + excessSocialSecurityCreditThisQuarter + estimatedPaymentsMade
  savedFromIncome: number;            // additional_tax_reserve (W-2 + biz) + actual_withholding + manual tax_savings
  /** Part of savedFromIncome: saved-for-taxes on business payments (`actual_withholding`). */
  savedFromBusinessTransactions: number;
  /** Part of savedFromIncome: `additional_tax_reserve` on W-2 and business income entries. */
  savedFromIncomeReserves: number;
  savedFromInvestments: number;       // investment actual_tax_saved
  manualTaxSavings: number;           // manual tax_savings rows only
  rawSavedThisQuarter: number;        // sum of all reserves before double-count guard
  savedThisQuarter: number;           // reserves still available: resolveReserveFunding (taxReserves.ts)
  progressAmount: number;             // paid + saved
  recommendedQuarterlyPayment: number;
  /**
   * Amount the user should actually submit as an estimated tax payment for the
   * quarter. Subtracts only ACTUAL paid/withheld dollars — saved/reserved cash
   * that has not been submitted is NOT subtracted here (it shows separately as
   * savings progress toward making this payment).
   *
   *   recommendedPaymentToMake = max(0, quarterTarget - paidThisQuarter)
   */
  recommendedPaymentToMake: number;
  /** Forecast only: additional payment after actual and active scheduled withholding; no reserves. */
  projectedAdditionalPayment: number;
  /** Active Planner federal income-tax withholding in this open income period, not Paid. */
  scheduledFederalWithholding: number;
  /** max(0, recommendedPaymentToMake - savedThisQuarter). */
  stillNeedToSave: number;
  coverageRatio: number;              // (paid + saved) / target, 0-1+
  /** @deprecated use coverageRatio. */
  coveragePct: number;

  // ── Deadline display flags ────────────────────────────────────────────────
  daysUntilDue: number;
  isDueSoonWindow: boolean;
  isOverdueWindow: boolean;
  showDashboardPaymentCallout: boolean;
  dashboardCalloutMode: DashboardCalloutMode;

  // ── Per-company breakdown ─────────────────────────────────────────────────
  sourceRows: QuarterSourceRow[];

  // ── Informational payroll taxes (never credited) ──────────────────────────
  /**
   * Employee Social Security + Medicare withheld from W-2 paychecks dated in
   * this quarter. Shown as "already handled" — NEVER counted toward Paid,
   * because the quarter target contains income tax + SE tax (+ state), not
   * employee FICA.
   */
  payrollTaxesHandledThisQuarter: number;
  /** State withholding dated this quarter (credited only when in target). */
  stateWithheldThisQuarter: number;
  /** Whether state withholding was credited toward Paid. */
  stateIncomeTaxIncludedInTarget: boolean;

  // ── Prospective catch-up + status ─────────────────────────────────────────
  /** Signed gap for the quarter: positive = shortfall, negative = surplus. */
  shortfallOrSurplus: number;
  /** Dollars still needed by the deadline (floored at 0). */
  totalShortfallByDeadline: number;
  /** Opportunities the shortfall is spread across (>= 1). */
  remainingOpportunities: number;
  /** Per-opportunity catch-up to add to future recommendations. */
  catchUpPerOpportunity: number;
  /** Ordinary reserves/withholding expected from remaining scheduled events. */
  expectedOrdinaryCoverage: number;
  coverageStatus: CoverageStatus;
  statusHeadline: string;
  statusDetail: string;
  /**
   * Quarter target the user was effectively recommended against (0 when unknown).
   * Exposed so surfaces that recompute catch-up with their own
   * `remainingOpportunities` keep the same "estimate increased" vs "behind"
   * classification instead of falling back to generic catch-up copy.
   */
  baselineQuarterTarget: number;
  /**
   * In-quarter income rows saved while records were unavailable. They carry no
   * recommendation and are left out of compliance — not counted as followed.
   */
  unavailableRecommendationCount: number;

  // ── Legacy duplicate fields kept for older callers ────────────────────────
  /** @deprecated split into paidFromWithholding. */
  w2WithheldThisQuarter: number;
  /** @deprecated split into paidFromWithholding. */
  otherWithheldThisQuarter: number;
  /** @deprecated use estimatedPaymentsMade. */
  estimatedPaymentsThisQuarter: number;
}


const Q_META: Record<QuarterNum, { label: QuarterLabel; deadlineLabel: string }> = {
  1: { label: "Q1", deadlineLabel: "Apr 15" },
  2: { label: "Q2", deadlineLabel: "Jun 15" },
  3: { label: "Q3", deadlineLabel: "Sep 15" },
  4: { label: "Q4", deadlineLabel: "Jan 15" },
};

/**
 * IRS estimated-tax period window for (year, quarter):
 *   Q1: Jan 1 – Mar 31, deadline Apr 15
 *   Q2: Apr 1 – May 31, deadline Jun 15
 *   Q3: Jun 1 – Aug 31, deadline Sep 15
 *   Q4: Sep 1 – Dec 31, deadline Jan 15 of next year
 * Mirrors `getCurrentQuarter` from `src/lib/quarters.ts`.
 */
const round2 = (n: number) => Math.round(n * 100) / 100;

function buildWindow(year: number, quarter: QuarterNum) {
  const meta = Q_META[quarter];
  let start: Date, end: Date, deadline: Date;
  if (quarter === 1) { start = new Date(year, 0, 1); end = new Date(year, 3, 1); deadline = new Date(year, 3, 15); }
  else if (quarter === 2) { start = new Date(year, 3, 1); end = new Date(year, 5, 1); deadline = new Date(year, 5, 15); }
  else if (quarter === 3) { start = new Date(year, 5, 1); end = new Date(year, 8, 1); deadline = new Date(year, 8, 15); }
  else { start = new Date(year, 8, 1); end = new Date(year + 1, 0, 1); deadline = new Date(year + 1, 0, 15); }
  return { start, end, deadline, label: meta.label, deadlineLabel: meta.deadlineLabel };
}

/**
 * Income-weighting amount of one Investments entry. A loss weighs zero: it
 * already lowers the annual liability being shared out, and a negative weight
 * would make the four quarter shares add up to more than the whole year.
 */
export function investmentWeightAmount(entry: { taxable_amount?: number | string | null }): number {
  return Math.max(0, Number(entry.taxable_amount || 0) || 0);
}

export function buildQuarterRecommendation(
  input: QuarterRecommendationInput,
): QuarterRecommendation {
  const now = input.now ?? new Date();
  const current = getCurrentQuarter(now);
  const year = input.year ?? now.getFullYear();
  const quarter = input.quarter ?? current.quarter;

  const {
    annualTaxLiability,
    quarterMethod = "even",
    incomeEntries = [],
    personalEntries = [],
    transactions = [],
    investmentEntries = [],
    projectedPaychecks = [],
    payments = [],
    manualSavings = [],
    stateIncomeTaxIncludedInTarget = false,
  } = input;

  // Income weighting reads the canonical counted income when the shared input
  // supplies it; paid/saved progress below keeps reading the saved records.
  const weightTransactions: any[] = input.weightTransactions ?? transactions;
  const weightPersonalEntries: any[] = input.weightPersonalEntries ?? personalEntries;

  const { start, end, deadline, label, deadlineLabel } = buildWindow(year, quarter);
  // "Today" cutoff (end of today, local) — used so future-dated paychecks /
  // income entries never count as actually paid/withheld.
  const todayCutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const inWin = (iso?: string | null) => {
    if (!iso) return false;
    const d = parseLocalDate(iso);
    if (!d) return false;
    return d >= start && d < end;
  };
  // Reserve / payment cutoffs (see the input docs). Absent = no cutoff.
  const onOrBefore = (iso: unknown, cutoff?: string | null) => !cutoff || String(iso || "").slice(0, 10) <= cutoff;
  const reserveCounts = (iso: unknown) => onOrBefore(iso, input.reserveCutoff);
  const isPast = (iso?: string | null) => {
    if (!iso) return false;
    const d = parseLocalDate(iso);
    if (!d) return false;
    return d < todayCutoff;
  };

  // ── Quarter target ───────────────────────────────────────────────────────
  let quarterTarget: number;
  if (quarterMethod !== "dynamic") {
    quarterTarget = Math.max(0, annualTaxLiability / 4);
  } else {
    const yearStart = new Date(year, 0, 1);
    const yearEnd = new Date(year + 1, 0, 1);
    const inYear = (iso?: string | null) => {
      if (!iso) return false;
      const d = parseLocalDate(iso);
    if (!d) return false;
      return d >= yearStart && d < yearEnd;
    };
    const quarterlyIncome = [0, 0, 0, 0];
    const quarterlyBusinessExpenses = [0, 0, 0, 0];
    const addWeight = (totals: number[], iso: string | null | undefined, amount: number) => {
      if (!inYear(iso)) return;
      const date = parseLocalDate(iso!)!;
      totals[getCurrentQuarter(date).quarter - 1] += amount;
    };
    for (const t of weightTransactions) {
      if (t?.transaction_type !== "income") continue;
      addWeight(quarterlyIncome, t.transaction_date, Math.abs(Number(t.amount) || 0));
    }
    for (const t of transactions) {
      if (t?.transaction_type === "expense" && !isExcludedFromBusiness(t)) {
        addWeight(quarterlyBusinessExpenses, t.transaction_date, Math.abs(Number(t.amount) || 0));
      }
    }
    for (const e of weightPersonalEntries) {
      addWeight(quarterlyIncome, e.income_date, Number(e.gross_amount || e.paycheck_amount || 0));
    }
    for (const p of projectedPaychecks) {
      addWeight(quarterlyIncome, p.date, Number(p.grossAmount || 0));
    }
    for (const e of investmentEntries) {
      addWeight(quarterlyIncome, e.entry_date, investmentWeightAmount(e));
    }
    // Normalize AFTER flooring each quarter: a loss quarter cannot reduce the
    // denominator while contributing zero to the numerator.
    const weights = quarterlyIncome.map((income, i) => Math.max(0, income - quarterlyBusinessExpenses[i]));
    const combinedWeight = weights.reduce((total, weight) => total + weight, 0);
    quarterTarget = combinedWeight > 0
      ? Math.max(0, annualTaxLiability * weights[quarter - 1] / combinedWeight)
      : 0;
  }

  // Closed quarters never grow from later-quarter income.
  if (input.frozenQuarterTarget != null && now >= end) {
    quarterTarget = Math.min(quarterTarget, Math.max(0, Number(input.frozenQuarterTarget)));
  }

  // ── Per-source paid + saved + bucket totals ──────────────────────────────
  const liveTxById = new Map(
    transactions
      .filter((t) => t?.transaction_type === "income" && !isExcludedFromBusiness(t))
      .map((t) => [t.id, t] as const),
  );

  const buckets = new Map<string, QuarterSourceRow>();
  const ensure = (key: string, label: string): QuarterSourceRow => {
    let row = buckets.get(key);
    if (!row) {
      row = { key, label, paid: 0, saved: 0 };
      buckets.set(key, row);
    }
    return row;
  };

  /**
   * Canonical bucket key for an income row. Grouping by the stable
   * `source_id` (the employer/business record) — never by display label —
   * guarantees the SAME employer can't surface as two rows
   * ("Employer" + "Employer (W-2)") just because two code paths formatted
   * the label differently.
   *
   * `scope` namespaces W-2 employers apart from 1099/K-1 businesses. Production
   * defect: a manual 1099 entry whose `source_id` collided with (or was written
   * as) the W-2 employer's source id landed in the W-2 row, so its $2,305
   * reserve showed as W-2 Saved and no 1099 row appeared. A W-2 employer and a
   * business source are distinct canonical entities and must never collapse.
   */
  const bucketKeyFor = (e: any, fallbackName: string, scope: "w2" | "biz") =>
    e?.source_id
      ? `${scope}:source:${e.source_id}`
      : `${scope}:name:${fallbackName.toLowerCase()}`;

  // ── Row-level double-count guard ─────────────────────────────────────────
  // `useIncomeEntries()` selects EVERY `income_entries` row (no
  // `source_bucket` filter), while `usePersonalIncomeEntries()` selects the
  // personal (W-2) subset of the SAME table. Callers pass both lists, so
  // without this guard each W-2 paycheck was aggregated twice: once by the
  // business loop (inflating Paid, Saved and "Other federal withholding
  // paid") and once by the personal loop — the production $1,873 → $3,746
  // defect, with the employer appearing as two rows.
  //
  // Identity is the row id (never the display label). Rows already owned by
  // the personal/W-2 loop are skipped in the business loop entirely.
  const personalEntryIds = new Set(
    personalEntries.map((e: any) => e?.id).filter(Boolean),
  );
  const hasPersonalList = personalEntries.length > 0;
  /**
   * A 1099 / K-1 / S-corp-distribution row is BUSINESS income even when the
   * writer stored it with `source_bucket = 'personal'` (which happens for some
   * filing types). `usePersonalIncomeEntries()` filters those rows OUT of the
   * personal list, so the old `source_bucket === 'personal'` fallback below
   * dropped them from BOTH loops — their reserve (and the linked deposit's
   * `actual_withholding`) never reached `savedThisQuarter` and no 1099 source
   * row appeared. Income type wins over the stored bucket here.
   */
  const isBusinessTypeRow = (e: any) =>
    isBusinessIncomeType(e?.income_type) || isBusinessIncomeType(e?.company_type);
  const isPersonalOwnedRow = (e: any) => {
    if (isBusinessTypeRow(e)) return false;
    if (e?.id && personalEntryIds.has(e.id)) return true;
    // Defensive: a personal-bucket row that (for any reason) isn't in the
    // personal list is still not business income. Only apply when a personal
    // list was supplied, so callers that pass personal rows exclusively via
    // `incomeEntries` keep working.
    return hasPersonalList && e?.source_bucket === "personal";
  };

  /** Row ids already accounted for, so nothing can be counted twice. */
  const accountedRowIds = new Set<string>();

  let otherWithheldThisQuarter = 0;
  // Informational only — employee SS/Medicare are never income-tax credits.
  let payrollTaxesHandledThisQuarter = 0;
  let stateWithheldThisQuarter = 0;
  let businessSavedFromIncome = 0;
  let savedFromBusinessTransactions = 0;
  for (const e of incomeEntries) {
    if (isPersonalOwnedRow(e)) continue;
    if (e?.id && accountedRowIds.has(e.id)) continue;
    // Business/1099 Paid path: an income entry may legitimately have NO linked
    // bank transaction (manual 1099/K-1 entry). Those rows previously fell out
    // of Paid/Saved entirely. Only skip when the entry POINTS AT a transaction
    // that is missing or intentionally excluded from business — that exclusion
    // is deliberate.
    const tx = e.linked_transaction_id
      ? liveTxById.get(e.linked_transaction_id)
      : undefined;
    if (e.linked_transaction_id && !tx) continue;
    if (!inWin(e.income_date)) continue;
    // Paid (actual withholding already submitted) requires the income to
    // have already occurred — future-dated entries don't yet have paid tax.
    // Federal income tax withheld ONLY — SS/Medicare are payroll taxes and are
    // never income-tax credits, so they can never count toward quarterly Paid.
    // State withholding is credited ONLY when state tax is part of the target.
    const businessState = stateIncomeTaxIncludedInTarget
      ? Math.max(0, Number((e as any).state_withholding || 0))
      : 0;
    const paid = isPast(e.income_date)
      ? getFederalIncomeTaxWithheld(e) + businessState
      : 0;
    if (isPast(e.income_date)) stateWithheldThisQuarter += businessState;
    const reserveIn = reserveCounts(e.income_date);
    const saved = reserveIn
      ? Number((tx as any)?.actual_withholding || 0) + Number(e.additional_tax_reserve || 0)
      : 0;
    if (reserveIn) savedFromBusinessTransactions += Number((tx as any)?.actual_withholding || 0);
    if (e?.id) accountedRowIds.add(e.id);
    otherWithheldThisQuarter += paid;
    businessSavedFromIncome += saved;
    if (paid > 0 || saved > 0) {
      const name = (e.company || "Business income").toString().trim() || "Business income";
      const row = ensure(bucketKeyFor(e, name, "biz"), name);
      row.paid += paid;
      row.saved += saved;
    }
  }

  // W-2 federal withholding counted as "Paid" for the displayed quarter must
  // reflect only dollars ACTUALLY withheld from paychecks dated within the
  // quarter window AND on or before today. Future-dated planned paychecks
  // and out-of-window paychecks never count as already-paid here. They may
  // still influence the quarter target via dynamic-share, but never inflate
  // Paid QTD.
  let w2WithheldThisQuarter = 0;
  let w2SavedFromIncome = 0;
  for (const e of personalEntries) {
    // Same row can never be aggregated twice (e.g. duplicated across the
    // business + personal lists, or a repeated list entry).
    if ((e as any)?.id && accountedRowIds.has((e as any).id)) continue;
    if ((e as any)?.id) accountedRowIds.add((e as any).id);
    const inQuarter = inWin(e.income_date);
    // YTD-catchup mirror entries represent withholding accrued from Jan 1
    // through their `period_end` (stored as income_date). Allocate linearly
    // across [jan1, period_end] and credit only the slice that overlaps
    // [quarter_start, min(today, quarter_end)] to this quarter, so future
    // portions of the period never show as paid yet.
    const isYtdCatchup =
      (e as any).origin_type === "ytd_catchup" ||
      (e as any).entry_kind === "ytd_catchup";
    let paid = 0;
    if (isYtdCatchup) {
      const periodEnd = parseLocalDate(e.income_date);
      if (periodEnd && periodEnd.getFullYear() === year) {
        const jan1 = new Date(year, 0, 1);
        const totalMs = Math.max(1, periodEnd.getTime() - jan1.getTime());
        const sliceEnd = Math.min(
          periodEnd.getTime(),
          end.getTime(),
          todayCutoff.getTime(),
        );
        const sliceStart = Math.max(jan1.getTime(), start.getTime());
        const overlapMs = Math.max(0, sliceEnd - sliceStart);
        const ratio = Math.min(1, overlapMs / totalMs);
        paid = Math.max(0, Number(e.federal_withholding || 0)) * ratio;
      }
    } else {
      // Actual W-2 paycheck: count only if it falls in this quarter AND has
      // already occurred (income_date <= today). Federal income tax
      // withholding ONLY — payroll SS/Medicare are not income-tax credits.
      const countAsPaid = inQuarter && isPast(e.income_date);
      paid = countAsPaid ? Math.max(0, Number(e.federal_withholding || 0)) : 0;
      if (countAsPaid) {
        // Symmetry rule: credit state withholding only when state income tax
        // is part of the quarter target.
        const st = Math.max(0, Number((e as any).state_withholding || 0));
        stateWithheldThisQuarter += st;
        if (stateIncomeTaxIncludedInTarget) paid += st;
        payrollTaxesHandledThisQuarter +=
          Math.max(0, Number((e as any).ss_withholding || 0)) +
          Math.max(0, Number((e as any).medicare_withholding || 0));
      }
    }
    const saved = inQuarter && reserveCounts(e.income_date) ? Number(e.additional_tax_reserve || 0) : 0;
    w2WithheldThisQuarter += paid;
    w2SavedFromIncome += saved;
    if (paid > 0 || saved > 0) {
      const name = (e.company || "Personal W-2").toString().trim() || "Personal W-2";
      // Group by the stable source/employer id when present so a W-2 employer
      // that also has business rows shares ONE canonical bucket instead of
      // splitting into "Employer" + "Employer (W-2)".
      const row = ensure(bucketKeyFor(e, name, "w2"), `${name} (W-2)`);
      row.paid += paid;
      row.saved += saved;
    }
  }


  let savedFromInvestments = 0;
  for (const e of investmentEntries) {
    if (!inWin(e.entry_date) || !reserveCounts(e.entry_date)) continue;
    savedFromInvestments += Math.max(0, Number(e.actual_tax_saved ?? 0));
  }
  if (savedFromInvestments > 0) {
    ensure("__investments__", "Investment income").saved += savedFromInvestments;
  }

  let manualTaxSavings = 0;
  for (const s of manualSavings) {
    if (!inWin(s.savings_date) || !reserveCounts(s.savings_date)) continue;
    manualTaxSavings += Math.max(0, Number(s.amount) || 0);
  }
  if (manualTaxSavings > 0) {
    ensure("__manual_tax_savings__", "Manual tax savings").saved += manualTaxSavings;
  }

  // ── Estimated payments, credited by jurisdiction ─────────────────────────
  // The quarter target is one number made of a federal part and a state part.
  // Each payment is credited only against its own part, after that part's own
  // withholding; unclassified payments are credited to neither.
  const countedPayments = input.paymentCutoff
    ? payments.filter((p) => onOrBefore(p.payment_date, input.paymentCutoff))
    : payments;
  const paymentsByJurisdiction = getQuarterPaymentsByJurisdiction(countedPayments, label, year);
  const annualState = Math.max(0, Number(input.annualStateTaxLiability) || 0);
  const stateShare = annualTaxLiability > 0 ? Math.min(1, annualState / annualTaxLiability) : 0;
  const quarterStateTarget = quarterTarget * stateShare;
  const quarterFederalTarget = quarterTarget - quarterStateTarget;
  const stateWithholdingCredited = stateIncomeTaxIncludedInTarget ? stateWithheldThisQuarter : 0;
  // Excess Social Security credit: this quarter's share, federal only.
  const excessSocialSecurityCreditThisQuarter = annualTaxLiability > 0
    ? Math.max(0, Number(input.annualExcessSocialSecurityCredit) || 0) * Math.min(1, quarterTarget / annualTaxLiability)
    : 0;
  if (excessSocialSecurityCreditThisQuarter > 0) {
    ensure("__excess_social_security__", "Extra Social Security credit").paid += excessSocialSecurityCreditThisQuarter;
  }
  const federalWithholdingCredited = Math.max(
    0,
    w2WithheldThisQuarter + otherWithheldThisQuarter - stateWithholdingCredited,
  ) + excessSocialSecurityCreditThisQuarter;
  const creditedStatePayments = Math.min(
    paymentsByJurisdiction.state,
    Math.max(0, quarterStateTarget - stateWithholdingCredited),
  );
  // With no state part in the target, federal payments are credited in full
  // (an overpayment stays visible). With one, the excess cannot cover it.
  const creditedFederalPayments =
    quarterStateTarget > 0.005
      ? Math.min(paymentsByJurisdiction.federal, Math.max(0, quarterFederalTarget - federalWithholdingCredited))
      : paymentsByJurisdiction.federal;
  const estimatedPaymentsMade = creditedFederalPayments + creditedStatePayments;
  const recordedPaymentsThisQuarter = paymentsByJurisdiction.total;
  if (estimatedPaymentsMade > 0) {
    ensure("__estimated_payments__", `${label} estimated payments`).paid += estimatedPaymentsMade;
  }

  // ── Totals ───────────────────────────────────────────────────────────────
  const paidFromWithholding = w2WithheldThisQuarter + otherWithheldThisQuarter;
  const paidThisQuarter = paidFromWithholding + excessSocialSecurityCreditThisQuarter + estimatedPaymentsMade;
  const savedFromIncome = w2SavedFromIncome + businessSavedFromIncome + manualTaxSavings;
  const rawSavedThisQuarter = savedFromIncome + savedFromInvestments;
  // Double-count guard: once a reserve is logged as an estimated payment,
  // don't count those dollars as still-saved.
  // Uses every recorded payment: money already sent is no longer a reserve,
  // whichever jurisdiction it was (or was not) marked for.
  const savedThisQuarter = resolveReserveFunding({ gross: rawSavedThisQuarter, recordedPayments: recordedPaymentsThisQuarter }).available;
  const progressAmount = paidThisQuarter + savedThisQuarter;

  // ── Source-row reconciliation ────────────────────────────────────────────
  // The double-count guard above reduces the headline Saved when reserves are
  // converted into an estimated payment. The estimated payment shows up as its
  // own `paid` row, so `sum(rows.paid) === paidThisQuarter` already holds — but
  // the per-source `saved` values still carry the pre-guard balances, which made
  // the expanded "This Quarter by Source" table over-report Saved by exactly the
  // payment amount.
  //
  // An estimated payment cannot be deterministically attributed to the specific
  // reserve(s) that funded it, so we apply the SAME guard pro-rata across every
  // row that holds saved dollars. That keeps the presentation honest (each source
  // keeps its proportional share) and guarantees the invariants:
  //   sum(rows.paid)  === paidThisQuarter
  //   sum(rows.saved) === savedThisQuarter
  //   sum(rows.paid + rows.saved) === progressAmount
  const rows = Array.from(buckets.values());
  if (rawSavedThisQuarter > 0 && savedThisQuarter < rawSavedThisQuarter) {
    const savedRows = rows.filter((r) => r.saved > 0);
    if (savedThisQuarter <= 0) {
      // Payment absorbed every reserved dollar.
      for (const r of savedRows) r.saved = 0;
    } else {
      const scale = savedThisQuarter / rawSavedThisQuarter;
      let allocated = 0;
      savedRows.forEach((r, i) => {
        if (i === savedRows.length - 1) {
          // Last row absorbs any floating-point residual so the sum is exact.
          r.saved = Math.max(0, savedThisQuarter - allocated);
        } else {
          r.saved = r.saved * scale;
          allocated += r.saved;
        }
      });
    }
  }

  // ── Prospective catch-up + status language ───────────────────────────────
  // Shortfalls are spread across REMAINING opportunities only; past
  // recommendations are never rewritten.
  //
  // When the caller doesn't supply a baseline, derive it from the per-row
  // recommendation snapshots so a target that moved up AFTER the user followed
  // every prior recommendation reads "estimate increased" instead of "behind".
  const complianceRows: Array<{ id?: string | null; recommended: number; satisfied: number }> = [];
  const seenComplianceIds = new Set<string>();
  let unavailableRecommendationCount = 0;
  for (const e of [...incomeEntries, ...personalEntries] as any[]) {
    if (e?.id) {
      if (seenComplianceIds.has(e.id)) continue;
      seenComplianceIds.add(e.id);
    }
    if (!inWin(e?.income_date)) continue;
    // Saved while records were unavailable: no recommendation was ever
    // calculated, so the row is neither followed nor missed — it is left out.
    if (e?.recommendation_status === "unavailable") {
      unavailableRecommendationCount += 1;
      continue;
    }
    const recommended = Math.max(0, Number(e?.dynamic_tax_recommendation || 0));
    if (recommended <= 0) continue;
    const tx = e?.linked_transaction_id ? liveTxById.get(e.linked_transaction_id) : undefined;
    const satisfied =
      Math.max(0, Number(e?.additional_tax_reserve || 0)) +
      Math.max(0, Number((tx as any)?.actual_withholding || 0)) +
      Math.max(0, getFederalIncomeTaxWithheld(e));
    complianceRows.push({ id: e?.id ?? null, recommended, satisfied });
  }
  const baselineQuarterTarget =
    input.baselineQuarterTarget ??
    deriveBaselineQuarterTarget(
      complianceRows,
      progressAmount,
      input.excludeRecommendationEntryIds,
    );


  // Ordinary coverage remaining scheduled events will carry: canonical
  // per-occurrence coverage (attached by the shared input builder). The
  // blended annual rate is only a fallback for occurrences without it.
  let ordinaryRate = 0;
  if (projectedPaychecks.some((p: any) => p?.ordinaryCoverage == null)) {
    const ys = new Date(year, 0, 1);
    const ye = new Date(year + 1, 0, 1);
    const inY = (iso?: string | null) => {
      const d = iso ? parseLocalDate(iso) : null;
      return !!d && d >= ys && d < ye;
    };
    let yInc = 0;
    for (const t of weightTransactions) if (t?.transaction_type === "income" && inY(t.transaction_date)) yInc += Math.abs(Number(t.amount) || 0);
    for (const e of weightPersonalEntries) if (inY(e.income_date)) yInc += Number(e.gross_amount || e.paycheck_amount || 0);
    for (const p of projectedPaychecks) if (inY(p.date)) yInc += Number(p.grossAmount || 0);
    for (const e of investmentEntries) if (inY(e.entry_date)) yInc += investmentWeightAmount(e);
    ordinaryRate = yInc > 0 ? Math.max(0, annualTaxLiability) / yInc : 0;
  }
  const expectedOrdinaryCoverage = expectedOrdinaryCoverageForEvents(
    projectedPaychecks,
    now,
    deadline,
    ordinaryRate,
  );

  const catchUp = computeCatchUpRecommendation({
    quarterTarget,
    coveredSoFar: progressAmount,
    remainingOpportunities: input.remainingOpportunities,
    baselineQuarterTarget,
    expectedOrdinaryCoverage,
  });


  const recommendedQuarterlyPayment = Math.max(
    0,
    quarterTarget - paidThisQuarter - savedThisQuarter,
  );
  // New: amount user should actually submit. Excludes saved/reserved cash —
  // reserves remain in the user's account until they convert them into an
  // estimated payment.
  const recommendedPaymentToMake = Math.max(0, quarterTarget - paidThisQuarter);
  // Keep Paid, due-date callouts, reserves and closed-period calculations actual-only.
  // Planner's resolved occurrence amounts already include paycheck overrides.
  let scheduledFederalWithholding = 0;
  const seenScheduled = new Set<string>();
  if (now < end) {
    for (const p of projectedPaychecks) {
      if (p.matchStatus !== "active" || p.isSkipped || !inWin(p.date) || isPast(p.date)) continue;
      if (p.streamId) {
        const key = `${p.streamId}|${p.type ?? "paycheck"}|${p.date}`;
        if (seenScheduled.has(key)) continue;
        seenScheduled.add(key);
      }
      scheduledFederalWithholding += p.federalWithholding != null
        ? Math.max(0, Number(p.federalWithholding) || 0)
        : getFederalIncomeTaxWithheld({
            taxes_withheld: p.taxesWithheld,
            ss_withholding: p.ssWithholding,
            medicare_withholding: p.medicareWithholding,
          });
    }
  }
  const projectedAdditionalPayment = now >= end
    ? recommendedPaymentToMake
    : Math.max(0, recommendedPaymentToMake - Math.min(
        scheduledFederalWithholding,
        Math.max(0, quarterFederalTarget - federalWithholdingCredited - creditedFederalPayments),
      ));
  const stillNeedToSave = additionalFundingNeeded(recommendedPaymentToMake, savedThisQuarter);
  const coverageRatio = quarterTarget > 0 ? progressAmount / quarterTarget : 1;
  const coveragePct = coverageRatio * 100;

  // ── Deadline / callout windows ───────────────────────────────────────────
  // Dashboard priority rule: an active unpaid payment deadline should override
  // the normal in-progress quarter tracker during the due window. "Covered"
  // here means actually paid (W-2 withholding + estimated payments) — saved
  // reserves are user cash that has NOT yet been submitted, so they must not
  // suppress the payment callout. Otherwise a user with reserves but no
  // actual payment would see the Q3 tracker on Jun 9 instead of the Q2
  // Payment Due card.
  const daysUntilDue = daysUntilDeadline(deadline, now);
  const paidCoverageRatio = quarterTarget > 0 ? paidThisQuarter / quarterTarget : 1;
  const meaningful = recommendedPaymentToMake > 100;
  const notCovered = paidCoverageRatio < 0.95;
  const isDueSoonWindow = daysUntilDue <= 20 && daysUntilDue >= 0 && meaningful && notCovered;
  const isOverdueWindow = daysUntilDue < 0 && daysUntilDue >= -7 && meaningful && notCovered;
  const showDashboardPaymentCallout = isDueSoonWindow || isOverdueWindow;
  const dashboardCalloutMode: DashboardCalloutMode = isOverdueWindow
    ? "overdue"
    : isDueSoonWindow
      ? "due_soon"
      : "none";

  return {
    quarterLabel: label,
    label,
    quarter,
    taxYear: year,
    year,
    start,
    end,
    deadline,
    deadlineLabel,
    quarterTarget,
    paidFromWithholding,
    excessSocialSecurityCreditThisQuarter,
    estimatedPaymentsMade,
    recordedPaymentsThisQuarter,
    federalPaymentsThisQuarter: paymentsByJurisdiction.federal,
    statePaymentsThisQuarter: paymentsByJurisdiction.state,
    unclassifiedPaymentsThisQuarter: paymentsByJurisdiction.unknown,
    uncreditedClassifiedPaymentsThisQuarter: Math.max(
      0,
      paymentsByJurisdiction.federal + paymentsByJurisdiction.state - estimatedPaymentsMade,
    ),
    quarterFederalTarget,
    quarterStateTarget,
    paidThisQuarter,
    savedFromIncome,
    savedFromBusinessTransactions,
    savedFromIncomeReserves: savedFromIncome - manualTaxSavings - savedFromBusinessTransactions,
    savedFromInvestments,
    manualTaxSavings,
    rawSavedThisQuarter,
    savedThisQuarter,
    progressAmount,
    recommendedQuarterlyPayment,
    recommendedPaymentToMake,
    projectedAdditionalPayment,
    scheduledFederalWithholding,
    stillNeedToSave,
    coverageRatio,
    coveragePct,
    daysUntilDue,
    isDueSoonWindow,
    isOverdueWindow,
    showDashboardPaymentCallout,
    dashboardCalloutMode,
    sourceRows: rows,
    w2WithheldThisQuarter,
    otherWithheldThisQuarter,
    payrollTaxesHandledThisQuarter: round2(payrollTaxesHandledThisQuarter),
    stateWithheldThisQuarter: round2(stateWithheldThisQuarter),
    stateIncomeTaxIncludedInTarget,
    shortfallOrSurplus: catchUp.shortfallOrSurplus,
    totalShortfallByDeadline: catchUp.totalShortfallByDeadline,
    remainingOpportunities: catchUp.remainingOpportunities,
    catchUpPerOpportunity: catchUp.quarterlyAdjustmentAmount,
    coverageStatus: catchUp.recommendationStatus,
    statusHeadline: catchUp.statusHeadline,
    statusDetail: catchUp.statusDetail,
    baselineQuarterTarget: round2(baselineQuarterTarget),
    unavailableRecommendationCount,
    expectedOrdinaryCoverage,
    estimatedPaymentsThisQuarter: estimatedPaymentsMade,
  };
}

/** Back-compat alias — older callers used `computeQuarterRecommendation`. */
export const computeQuarterRecommendation = buildQuarterRecommendation;

/** Whole calendar-day delta (deadline - today), positive when in the future. */
export function daysUntilDeadline(deadline: Date, now: Date = new Date()): number {
  const a = new Date(deadline.getFullYear(), deadline.getMonth(), deadline.getDate()).getTime();
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((a - b) / 86_400_000);
}

/**
 * Dashboard rule: show the compact payment callout only between 20 days
 * before the deadline and 7 days after, and only when the recommended
 * payment is meaningful (> $100) and coverage is below 95%.
 *
 * Prefer reading `recommendation.showDashboardPaymentCallout` /
 * `dashboardCalloutMode` directly; this helper is kept for callers that
 * previously consumed the explicit `{ show, overdue }` shape.
 */
export function shouldShowDashboardPaymentCallout(
  rec: Pick<
    QuarterRecommendation,
    "deadline" | "recommendedQuarterlyPayment" | "coverageRatio" | "coveragePct"
  >,
  now: Date = new Date(),
): { show: boolean; overdue: boolean; daysUntilDue: number } {
  const daysUntilDue = daysUntilDeadline(rec.deadline, now);
  const inWindow = daysUntilDue <= 20 && daysUntilDue >= -7;
  const meaningful = rec.recommendedQuarterlyPayment > 100;
  const ratio = rec.coverageRatio ?? (rec.coveragePct ?? 0) / 100;
  const notCovered = ratio < 0.95;
  return {
    show: inWindow && meaningful && notCovered,
    overdue: daysUntilDue < 0,
    daysUntilDue,
  };
}

/**
 * Choose which quarter the Dashboard payment callout should target.
 *
 * The IRS estimated-tax deadline for Q2 is Jun 15, which falls inside the
 * calendar Q3 window (Jun 1 – Aug 31). So on e.g. Jun 9 the calendar quarter
 * is already Q3, but the next relevant payment deadline is Q2's Jun 15.
 *
 * Rule: if the previous quarter's IRS deadline is within the dashboard
 * payment window (≤20 days in the future or ≤7 days past), the active
 * payment target is the previous quarter. Otherwise it is the current
 * calendar quarter.
 */
export function getActivePaymentTarget(now: Date = new Date()): {
  year: number;
  quarter: QuarterNum;
} {
  // Pick the nearest IRS estimated-tax deadline that is still upcoming, or up
  // to 7 days past (grace window so a just-missed deadline still surfaces on
  // the Dashboard). Scan adjacent years so prior-year Q4 (Jan 15) and
  // next-year transitions resolve correctly.
  const baseYear = now.getFullYear();
  let best: { year: number; quarter: QuarterNum } | null = null;
  let bestDays = Infinity;
  for (const yr of [baseYear - 1, baseYear, baseYear + 1]) {
    for (const q of [1, 2, 3, 4] as QuarterNum[]) {
      const w = buildWindow(yr, q);
      const d = daysUntilDeadline(w.deadline, now);
      if (d < -7) continue;
      if (d < bestDays) {
        bestDays = d;
        best = { year: yr, quarter: q };
      }
    }
  }
  if (best) return best;
  const current = getCurrentQuarter(now);
  return { year: baseYear, quarter: current.quarter };
}
