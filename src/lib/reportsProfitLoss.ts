/**
 * Reports → Profit & Loss for a chosen date range.
 *
 * Everything follows the selected range, never today's calendar year:
 *   • transactions  → lineage-applied rows (confirmed gross), `isExcludedFromBusiness`,
 *                     unreviewed Planner conversions left out (`isAwaitingActualReview`)
 *   • mileage       → monthly records whose month falls in the range, each at the
 *                     rate for its own month and year (`getMileageEntryDeduction`)
 *   • home office   → annual records for the tax years the range touches
 * Amounts keep their sign: a negative expense is a refund or correction and
 * reduces the category; a negative income row is a reversal.
 */
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { isBusinessReportingCompany } from "@/lib/reportingAggregation";
import { buildReportCompanyResolver } from "@/lib/reportsCompany";
import { getMileageEntryDeduction } from "@/hooks/useMileage";
import { mapLegacyCategory } from "@/components/ExpenseCategoryCombobox";
import { getScheduleCMeta } from "@/lib/scheduleC";
import { HOME_OFFICE_REPORT_LABEL } from "@/lib/homeOfficeDeduction";
import { isAwaitingActualReview } from "@/lib/reportsEligibility";
import { applySameYearRefunds } from "@/lib/signedExpense";

type Row = Record<string, any>;
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface ProfitLoss {
  grossIncome: number;
  totalExpenses: number;
  mileageDeduction: number;
  homeOfficeDeduction: number;
  netProfit: number;
  /** Signed category totals (refunds reduce a category and can make it negative). */
  byCategory: Record<string, number>;
  /** Total of refunds / corrections netted against expenses (positive number). */
  expenseCredits: number;
  pendingReview: { count: number; amount: number };
  /** Refunds held out as possible prior-year recoveries — not applied, for review. */
  refundsNeedingReview: { count: number; amount: number };
}

export function buildProfitLoss(args: {
  /** Lineage-applied active transactions (all years). */
  transactions: readonly Row[];
  companies: readonly Row[];
  /** "all" or a company's current name. */
  company?: string;
  from?: string | null;
  to?: string | null;
  /** Mileage records for every year. */
  mileageEntries?: readonly Row[] | null;
  /** Home-office records for every year. */
  homeOfficeDeductions?: readonly Row[] | null;
}): ProfitLoss {
  const { company = "all" } = args;
  const from = args.from || "";
  const to = args.to || "";
  const companies = args.companies as Row[];
  // A record follows its saved company id, so a renamed company keeps its history;
  // the saved name is only used for older records without an id.
  const resolver = buildReportCompanyResolver(companies);
  const allowed = (row: Row) => {
    const c = resolver.companyOf(row);
    return !!c && isBusinessReportingCompany(c as any) && (company === "all" || c.name === company);
  };

  let grossIncome = 0, txExpenses = 0, expenseCredits = 0, pendingCount = 0, pendingAmount = 0;
  const byCategory: Record<string, number> = {};
  const expenseRows: Row[] = [];
  for (const t of args.transactions as Row[]) {
    if (t.transaction_type !== "income" && t.transaction_type !== "expense") continue;
    if (isExcludedFromBusiness(t as any) || !allowed(t)) continue;
    const date = String(t.transaction_date || "").slice(0, 10);
    if ((from && date < from) || (to && date > to)) continue;
    const amount = Number(t.amount) || 0;
    if (isAwaitingActualReview(t)) { pendingCount += 1; pendingAmount += Math.abs(amount); continue; }
    if (t.transaction_type === "income") { grossIncome += amount; continue; }
    expenseRows.push(t);
  }
  // Shared same-year refund rule: a refund reduces its own business and category.
  const signed = applySameYearRefunds(expenseRows);
  for (const t of expenseRows) {
    if (signed.isHeld(t)) continue;
    const amount = signed.amountOf(t);
    txExpenses += amount;
    if (amount < 0) expenseCredits += -amount;
    const cat = mapLegacyCategory(t.category);
    byCategory[cat] = (byCategory[cat] || 0) + amount;
  }

  // Mileage is recorded per month: a month counts when the range touches it.
  const fromMonth = from.slice(0, 7), toMonth = to.slice(0, 7);
  let mileage = 0;
  for (const e of (args.mileageEntries ?? []) as Row[]) {
    if (!allowed({ company_id: e.company_id })) continue;
    const key = `${e.year}-${String(e.month).padStart(2, "0")}`;
    if ((fromMonth && key < fromMonth) || (toMonth && key > toMonth)) continue;
    mileage += getMileageEntryDeduction(e);
  }
  if (mileage > 0) {
    const label = getScheduleCMeta("car_truck").label;
    byCategory[label] = (byCategory[label] || 0) + mileage;
  }

  // Home office is an annual amount, tied to its own tax year.
  const fromYear = from ? Number(from.slice(0, 4)) : -Infinity;
  const toYear = to ? Number(to.slice(0, 4)) : Infinity;
  let homeOffice = 0;
  for (const d of (args.homeOfficeDeductions ?? []) as Row[]) {
    if (!d.include_in_tax_calculation || d.status !== "active" || d.tax_year == null) continue;
    if (Number(d.tax_year) < fromYear || Number(d.tax_year) > toYear) continue;
    if (!allowed({ company_id: d.company_id })) continue;
    homeOffice += Number(d.allowed_amount) || 0;
  }
  if (homeOffice > 0) byCategory[HOME_OFFICE_REPORT_LABEL] = r2(homeOffice);

  for (const k of Object.keys(byCategory)) byCategory[k] = r2(byCategory[k]);
  const totalExpenses = r2(txExpenses + mileage + homeOffice);
  return {
    grossIncome: r2(grossIncome), totalExpenses,
    mileageDeduction: r2(mileage), homeOfficeDeduction: r2(homeOffice),
    netProfit: r2(grossIncome - totalExpenses),
    byCategory, expenseCredits: r2(expenseCredits),
    pendingReview: { count: pendingCount, amount: r2(pendingAmount) },
    refundsNeedingReview: { count: signed.held.length, amount: r2(signed.heldAmount) },
  };
}
