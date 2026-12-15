/**
 * Canonical Business Summary
 *
 * Single source of truth for "Business Revenue / Business Deductions /
 * Business Profit" totals shown across the app.
 *
 * Consumers:
 *  - Dashboard (Business Profit card in IncomeBreakdownCards, DashboardMetrics
 *    YTD + forecast Business Profit)
 *  - Business Activity page (hero card + Revenue/Deductions row)
 *  - Any other summary card that displays "Business Profit"
 *
 * Rules (must match everywhere so the two pages cannot drift):
 *  1. A transaction counts toward business only when its assigned company has
 *     `companyType` in {`1099_schedule_c`, `k1_partnership`}, OR it is a
 *     YTD-catchup mirror row (`origin_type='ytd_catchup'`) whose `company_type`
 *     is in that set.
 *  2. Rows are excluded per `isExcludedFromBusiness` (personal, transfers,
 *     `excluded_from_reports`); income rows additionally go through the
 *     canonical `buildIncomeClassifier` (unresolved imports and unconfirmed
 *     bank interest are never business revenue).
 *  3. Deductions = business expense transactions + Schedule-C mileage
 *     deduction (only mileage entries on Schedule-C companies).
 *  4. Profit = Revenue − Deductions.
 *
 * Planned mode (`includePlanned=true`) additionally sums active projected
 * paychecks on business streams and adds their per-period forecast expenses
 * from the stream.
 */

import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { getMileageEntryDeduction } from "@/hooks/useMileage";
import { isInTaxYear } from "@/lib/taxYearScope";
import { applySameYearRefunds } from "@/lib/signedExpense";
import { buildIncomeClassifier } from "@/lib/incomeTransactionClassification";
import { isProvisionalPayroll } from "@/lib/payrollConfirmation";

export const BUSINESS_COMPANY_TYPES: ReadonlySet<string> = new Set([
  "1099_schedule_c",
  "k1_partnership",
]);
export const SCHEDULE_C_COMPANY_TYPE = "1099_schedule_c";

export interface BusinessSummary {
  revenue: number;
  txExpenses: number;
  mileageDeduction: number;
  deductions: number; // txExpenses + mileageDeduction
  profit: number;     // revenue − deductions
  /** Expense refunds held out as possible prior-year recoveries (not applied). */
  refundsNeedingReview: number;
  /** Merged payments counted at their confirmed gross instead of the bank deposit. */
  confirmedGrossPayments: number;
  /** Revenue those payments add over their bank deposits (already in `revenue`). */
  confirmedGrossOverDeposits: number;
}

export interface BusinessSummaryCompany {
  id: string;
  companyType: string;
  name?: string;
}

export interface BusinessSummaryInputs {
  /** Transactions already filtered by any user-facing filters (search, date range, etc.). */
  transactions: readonly any[];
  mileageEntries?: readonly any[];
  companies: readonly BusinessSummaryCompany[];
  projectedPaychecks?: readonly any[];
  streams?: readonly any[];
  /** Company filter: undefined or "all" = every business company. */
  companyFilter?: string;
  /** When true, adds active planner paychecks + per-period forecast expenses. */
  includePlanned?: boolean;
  /**
   * Tax-year scope for transactions (mileage is passed in already year-scoped). When set, only
   * records dated inside this year count; prior/later years stay saved but out.
   */
  taxYear?: number;
  /**
   * Actual scope: recorded activity is cut off at this date and unconfirmed
   * Planner estimates are left out. Works with or without `taxYear`.
   */
  asOf?: string | null;
  /**
   * Year-to-date summary mirror rows at the amount they count for after
   * recorded receipts replaced their share (`reconcileBusinessYtdSummaries`).
   * Without it a mirror counts at its saved amount.
   */
  ytdMirrorAmounts?: ReadonlyMap<string, number> | null;
  /**
   * Confirmed gross for merged payments whose surviving row is the bank
   * deposit (`confirmedGrossByTransactionId`, from the canonical merge
   * lineage). The row counts once, at this amount; without an entry it counts
   * at its saved amount.
   */
  confirmedGrossAmounts?: ReadonlyMap<string, number> | null;
  /**
   * Reconciled year-to-date summaries (`useTaxEstimate().reconciledYtdSummaries`).
   * A business summary reports a gross here only when no ledger row carries
   * it, so revenue is the same whether its mirror exists or how it is dated.
   */
  ytdSummaries?: ReadonlyArray<{
    bucket: "w2" | "business" | "other";
    companyId: string | null;
    periodEnd: string;
    gross: number;
  }> | null;
}

function companyPasses(sourceId: string | null | undefined, filter?: string): boolean {
  if (!filter || filter === "all") return true;
  return (sourceId || "") === filter;
}

export function computeBusinessSummary({
  transactions,
  mileageEntries = [],
  companies,
  projectedPaychecks = [],
  streams = [],
  companyFilter,
  includePlanned = false,
  taxYear,
  asOf,
  ytdMirrorAmounts,
  confirmedGrossAmounts,
  ytdSummaries,
}: BusinessSummaryInputs): BusinessSummary {
  const inScope = (date: string | null | undefined): boolean => {
    if (asOf && String(date ?? "").slice(0, 10) > asOf) return false;
    return taxYear == null || isInTaxYear(date, taxYear);
  };
  const businessCompanyIds = new Set<string>();
  const scheduleCCompanyIds = new Set<string>();
  for (const c of companies) {
    if (BUSINESS_COMPANY_TYPES.has(c.companyType)) businessCompanyIds.add(c.id);
    if (c.companyType === SCHEDULE_C_COMPANY_TYPE) scheduleCCompanyIds.add(c.id);
  }

  const businessStreamIds = new Set<string>();
  const forecastExpenseByStreamId = new Map<string, number>();
  for (const s of streams) {
    const t = String((s as any).company_type || "").toLowerCase();
    if (BUSINESS_COMPANY_TYPES.has(t) || t === "1099") businessStreamIds.add((s as any).id);
    forecastExpenseByStreamId.set(
      (s as any).id,
      Number((s as any).forecast_expense_per_period || 0),
    );
  }

  // Income rows go through the canonical classification shared with the tax
  // estimate: unresolved imports, unconfirmed bank interest and rows that are
  // not business income are out here exactly as they are out there.
  const classifier = buildIncomeClassifier(
    companies.map((c) => ({ id: c.id, name: c.name ?? "", companyType: c.companyType })),
  );
  const isBusinessRow = (t: any): boolean => {
    if (!t) return false;
    if (isExcludedFromBusiness(t)) return false;
    let sourceId = t.source_id as string | null | undefined;
    if (t.transaction_type === "income") {
      const c = classifier.classify(t);
      if (c.cls !== "business" || !c.filing || !BUSINESS_COMPANY_TYPES.has(c.filing)) return false;
      sourceId = c.company?.id ?? sourceId;
    } else {
      const bySource = !!sourceId && businessCompanyIds.has(sourceId);
      const byCatchup =
        t.origin_type === "ytd_catchup" &&
        BUSINESS_COMPANY_TYPES.has(String(t.company_type || ""));
      if (!bySource && !byCatchup) return false;
    }
    if (!companyPasses(sourceId, companyFilter)) return false;
    return true;
  };

  let revenue = 0;
  let confirmedGrossPayments = 0;
  let confirmedGrossOverDeposits = 0;
  const expenseRows: any[] = [];
  for (const t of transactions) {
    if (!isBusinessRow(t)) continue;
    if (!inScope(t.transaction_date)) continue;
    // Actual scope (`asOf`): an unconfirmed Planner estimate is projected
    // income, exactly as in the Actual Only tax estimate.
    if (asOf && t.transaction_type === "income" && isProvisionalPayroll(t)) continue;
    if (t.transaction_type === "income") {
      const counted = ytdMirrorAmounts?.get(String(t.id));
      const saved = Math.abs(Number(t.amount) || 0);
      // A merged payment's surviving deposit counts once, at the confirmed
      // gross the estimate uses (never both, never the larger by guess).
      const confirmedGross = counted === undefined ? confirmedGrossAmounts?.get(String(t.id)) : undefined;
      if (confirmedGross !== undefined) {
        confirmedGrossPayments += 1;
        confirmedGrossOverDeposits += confirmedGross - saved;
      }
      revenue += counted !== undefined ? counted : confirmedGross !== undefined ? confirmedGross : saved;
    }
    else if (t.transaction_type === "expense") expenseRows.push(t);
  }
  // Year-to-date summaries with no countable ledger row carry their own
  // remainder (0 whenever a ledger row above already carries it).
  for (const s of ytdSummaries || []) {
    if (s.bucket !== "business" || !(Number(s.gross) > 0)) continue;
    if (!s.companyId || !businessCompanyIds.has(s.companyId)) continue;
    if (!companyPasses(s.companyId, companyFilter)) continue;
    if (!inScope(s.periodEnd)) continue;
    revenue += Number(s.gross);
  }
  // Signed: a negative expense is a refund and reduces its category (same-year rule).
  const signed = applySameYearRefunds(expenseRows);
  let txExpenses = signed.total;

  let mileageDeduction = 0;
  for (const m of mileageEntries) {
    const cid = (m as any).company_id as string | null | undefined;
    if (!cid || !scheduleCCompanyIds.has(cid)) continue;
    if (!companyPasses(cid, companyFilter)) continue;
    mileageDeduction += getMileageEntryDeduction(m as any);
  }

  if (includePlanned) {
    for (const p of projectedPaychecks) {
      if ((p as any).matchStatus !== "active") continue;
      const sid = (p as any).streamSourceId as string | null | undefined;
      const streamId = (p as any).streamId as string | undefined;
      const isBiz =
        (!!sid && businessCompanyIds.has(sid)) ||
        (!!streamId && businessStreamIds.has(streamId));
      if (!isBiz) continue;
      if (companyFilter && companyFilter !== "all" && (sid || "") !== companyFilter) continue;
      revenue += Number((p as any).grossAmount || 0);
      if (streamId) txExpenses += Number(forecastExpenseByStreamId.get(streamId) || 0);
    }
  }

  const deductions = txExpenses + mileageDeduction;
  return {
    revenue,
    txExpenses,
    mileageDeduction,
    deductions,
    profit: revenue - deductions,
    refundsNeedingReview: signed.heldAmount,
    confirmedGrossPayments,
    confirmedGrossOverDeposits,
  };
}
