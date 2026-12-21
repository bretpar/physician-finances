/**
 * Reports → Annual Tax Summary income section.
 *
 * Not a separate income calculation: it only arranges the canonical outputs
 * into the report's rows for the selected tax year —
 *   • Personal Income → `classifyPersonalIncome` (same buckets as the tax
 *     estimate; ordinary losses reduce the total),
 *   • investments → `computeInvestmentPosition` (all ledgers incl. legacy
 *     Stocks, confirmed duplicates counted once, capital-loss limit),
 *   • tax-year filter → `isInTaxYear`.
 * Scope is recorded activity in the tax year up to the reporting cutoff
 * (no Planner projections, no conversions still awaiting review).
 */
import { buildReportCompanyResolver } from "@/lib/reportsCompany";
import { classifyPersonalIncome } from "@/lib/incomeClassification";
import { computeInvestmentPosition, type InvestmentPosition } from "@/lib/investmentCalculation";
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { buildIncomeClassifier } from "@/lib/incomeTransactionClassification";
import { isActiveK1Company, isPassiveK1Company } from "@/lib/reportingAggregation";
import { inReportPeriod, isAwaitingActualReview } from "@/lib/reportsEligibility";
import { isYtdSummaryWithinCutoff } from "@/lib/ytdBusinessReconciliation";

export interface ReportsIncomeSummary {
  w2: number;
  income1099: number;
  k1: number;
  k1Active: number;
  k1Passive: number;
  /** Net taxable capital result (gains netted, loss limited) — never proceeds. */
  investment: number;
  interest: number;
  dividend: number;
  /** Ordinary Personal Income losses, as a positive amount subtracted from the total. */
  ordinaryLosses: number;
  total: number;
  investmentPosition: InvestmentPosition;
}

export interface ReportsIncomeSummaryArgs {
  taxYear: number;
  /** "all" or a company name. */
  companyFilter?: string;
  /** Reporting cutoff (YYYY-MM-DD). Omitted = the whole tax year. */
  cutoff?: string | null;
  /** True when `transactions` is the report dataset's already-filtered set. */
  transactionsPrefiltered?: boolean;
  transactions: readonly any[];
  personalEntries: readonly any[];
  investmentEntries?: readonly any[] | null;
  stockTransactions?: readonly any[] | null;
  companies: readonly any[];
  filingStatus?: string;
  carryforward?: { short?: number; long?: number } | null;
  confirmedDuplicateKeys?: Iterable<string> | null;
  /**
   * Year-to-date summaries for this tax year with the gross the canonical
   * estimate counts for each (`useTaxEstimate().reconciledYtdSummaries`):
   * already reduced by the recorded paychecks and business income that
   * replaced them, so nothing here is counted twice.
   */
  /**
   * Year-to-date mirror rows at the amount they count for
   * (`useTaxEstimate().ytdMirrorAmounts`); a mirror never counts at its saved
   * amount once recorded income has replaced part of its summary.
   */
  ytdMirrorAmounts?: ReadonlyMap<string, number> | null;
  ytdSummaries?: ReadonlyArray<{
    bucket: "w2" | "business" | "other";
    companyId: string | null;
    companyName: string;
    periodStart: string;
    periodEnd: string;
    gross: number;
  }> | null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function buildReportsIncomeSummary(args: ReportsIncomeSummaryArgs): ReportsIncomeSummary {
  const { taxYear, companyFilter = "all", cutoff = null } = args;
  const companyByName = new Map(args.companies.map((c: any) => [c.name, c]));
  const companyById = new Map(args.companies.map((c: any) => [String(c.id), c]));
  const resolver = buildReportCompanyResolver(args.companies as any[]);

  let bizW2 = 0, biz1099 = 0, k1Active = 0, k1Passive = 0, bizOther = 0, ledgerInterest = 0;
  // Same canonical classification as the tax estimate and Business Profit.
  const classifier = buildIncomeClassifier(args.companies as any[]);
  for (const t of args.transactions) {
    if (t.transaction_type !== "income") continue;
    if (isExcludedFromBusiness(t)) continue;
    if (t.status && t.status !== "active") continue;
    if (!inReportPeriod(t.transaction_date, taxYear, cutoff)) continue;
    if (isAwaitingActualReview(t)) continue;
    if (!args.transactionsPrefiltered && !resolver.matches(t, companyFilter)) continue;
    const mirrorAmount = args.ytdMirrorAmounts?.get(String(t.id));
    const amt = mirrorAmount !== undefined ? mirrorAmount : Math.abs(Number(t.amount) || 0);
    const classified = classifier.classify(t);
    if (classified.cls === "unresolved_import") continue; // not income until classified
    if (classified.cls === "taxable_interest") { ledgerInterest += amt; continue; }
    const c: any = classified.company || (t.source_id && companyById.get(String(t.source_id))) || companyByName.get(t.entity || "");
    const ct = c?.companyType ?? (classified.filing === "1099_schedule_c" || classified.filing === "k1_partnership" ? classified.filing : undefined);
    if (ct === "w2" || ct === "scorp_w2") bizW2 += amt;
    else if (ct === "1099_schedule_c") biz1099 += amt;
    else if (ct === "k1_partnership") {
      if (isPassiveK1Company(c)) k1Passive += amt;
      else if (isActiveK1Company(c)) k1Active += amt;
    } else bizOther += amt;
  }

  // Same Personal Income rows the tax estimate counts.
  const personal = args.personalEntries.filter(
    (e) => e.include_in_tax_estimate !== false && !isAwaitingActualReview(e) && resolver.matches(e, companyFilter),
  );
  const investmentPosition = computeInvestmentPosition({
    investmentEntries: args.investmentEntries as any[],
    stockTransactions: args.stockTransactions as any[],
    personalEntries: personal as any[],
    taxYear,
    asOf: cutoff,
    filingStatus: args.filingStatus,
    carryforward: args.carryforward,
    confirmedDuplicateKeys: args.confirmedDuplicateKeys,
  });

  let perW2 = 0, perOrdinary = 0, interest = ledgerInterest, dividend = 0, ordinaryLosses = 0;
  for (const e of personal) {
    if (!inReportPeriod(e.income_date, taxYear, cutoff)) continue;
    if (investmentPosition.personalIdsHandled.has(String(e.id))) continue; // owned by the investment position
    const amt = Number(e.gross_amount || 0);
    const cat = classifyPersonalIncome(e);
    if (cat === "loss") { ordinaryLosses += Math.abs(amt); continue; }
    const subtype = String(e.ui_income_subtype || "").toLowerCase();
    if (subtype === "interest") interest += amt;
    else if (subtype === "dividend" || subtype === "dividends") dividend += amt;
    else if (cat === "w2") perW2 += amt;
    else perOrdinary += amt;
  }

  // Reconciled year-to-date summaries: recorded income earned before itemized
  // tracking began. Amounts arrive already net of the records that replaced them.
  let ytdW2 = 0, ytdOrdinary = 0;
  for (const s of args.ytdSummaries || []) {
    const gross = Number(s.gross) || 0;
    if (gross <= 0) continue;
    // A summary whose period runs past the cutoff is not reported as recorded
    // income: nothing saved says how much of it was earned by the cutoff.
    if (!isYtdSummaryWithinCutoff(s.periodEnd, cutoff)) continue;
    const c: any = (s.companyId && companyById.get(String(s.companyId))) || companyByName.get(s.companyName || "");
    if (companyFilter !== "all" && (c?.name ?? s.companyName) !== companyFilter) continue;
    if (s.bucket === "w2") ytdW2 += gross;
    else if (s.bucket === "other") ytdOrdinary += gross;
    else {
      const ct = c?.companyType;
      if (ct === "k1_partnership") {
        if (isPassiveK1Company(c)) k1Passive += gross;
        else if (isActiveK1Company(c)) k1Active += gross;
        else ytdOrdinary += gross;
      } else ytdOrdinary += gross;
    }
  }

  const w2 = bizW2 + perW2 + ytdW2;
  const income1099 = biz1099 + perOrdinary + bizOther + ytdOrdinary;
  const k1 = k1Active + k1Passive;
  const dividendTotal = dividend + investmentPosition.dividends;
  // Net gains less the allowed capital-loss deduction (dividends shown on their own row).
  const investment = r2(investmentPosition.taxableInvestmentIncome - investmentPosition.dividends);
  const total = r2(w2 + income1099 + k1 + investment + interest + dividendTotal - ordinaryLosses);

  return { w2, income1099, k1, k1Active, k1Passive, investment, interest, dividend: dividendTotal, ordinaryLosses, total, investmentPosition };
}
