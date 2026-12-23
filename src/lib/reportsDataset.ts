/**
 * Canonical actuals dataset for Reports → Annual Tax Summary, the tax-prep
 * PDF and the CSV export.
 *
 * Not a tax calculation. It selects recorded activity for one tax year up to
 * a reporting cutoff and arranges it; every rule is reused:
 *   • business exclusion        → `isExcludedFromBusiness` (transfers, excluded, personal)
 *   • authoritative gross       → `resolveLineageForTaxContext` / `applyMergeLineageGross`
 *   • business vs passive K-1   → `reportingAggregation`
 *   • expense categories        → Schedule C catalog identifiers (`resolveScheduleCCategory`)
 *   • mileage dollars           → `getMileageEntryDeduction`
 * Saved records are never changed; lineage gross is an in-memory copy.
 */
import { buildReportCompanyResolver } from "@/lib/reportsCompany";
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { buildIncomeClassifier } from "@/lib/incomeTransactionClassification";
import { applyYtdMirrorAmounts } from "@/lib/ytdBusinessReconciliation";
import { resolveLineageForTaxContext } from "@/lib/lineageContext";
import { selectLinkedEnrichmentEntries, type MergeLineageFinding } from "@/lib/taxRecordSelection";
import { isActiveK1Company, isBusinessReportingCompany, isPassiveK1Company } from "@/lib/reportingAggregation";
import { SCHEDULE_C_CATEGORIES, resolveScheduleCCategory, type ScheduleCCategory } from "@/lib/scheduleC";
import { HOME_OFFICE_REPORT_LABEL } from "@/lib/homeOfficeDeduction";
import { getMileageEntryDeduction } from "@/hooks/useMileage";
import { inReportPeriod, isAwaitingActualReview } from "@/lib/reportsEligibility";
import { applySameYearRefunds, HELD_REFUND_NOTE, knownNondeductibleShare } from "@/lib/signedExpense";
import { paymentAppliesToTaxYear } from "@/lib/taxPaymentYear";
import { buildQuarterRecommendation, type QuarterRecommendationInput } from "@/lib/quarterRecommendation";
import { additionalFundingNeeded, summarizeTaxReserves, type TaxReserveSummary } from "@/lib/taxReserves";
import { buildPaymentsByJurisdiction, type PaymentsByJurisdiction } from "@/lib/federalCoverage";

type Row = Record<string, any>;
const r2 = (n: number) => Math.round(n * 100) / 100;
const abs = (v: unknown) => Math.abs(Number(v) || 0);

export interface ReportCategoryRow {
  id: string;
  label: string;
  /** Recorded expense amount. */
  amount: number;
  /** Portion whose deductibility is established from the records. */
  deductible: number;
  /** Portion not deductible under a general rule (e.g. the 50% meals limit). */
  adjustment: number;
  /** Portion whose treatment is uncertain — left for accountant review, not deducted. */
  review: number;
  note?: string;
}

export interface ReportReconciliationRow {
  key: "recorded_income" | "recorded_expenses" | "recorded_profit" | "deductible" | "adjustments" | "review" | "tax_adjusted_profit";
  label: string;
  amount: number;
  emphasis?: boolean;
}

export interface ReportBusinessGroup {
  grossReceipts: number;
  categories: ReportCategoryRow[];
  /** Recorded expenses, including standard mileage and home office once each. */
  totalExpenses: number;
  /** Supported deductible expenses. */
  deductibleExpenses: number;
  /** Deductibility adjustments: recorded but not deductible under a general rule. */
  adjustmentExpenses: number;
  /** Uncertain amounts needing accountant review (not deducted in the tax-adjusted figure). */
  reviewExpenses: number;
  /** Gross less recorded expenses (same basis as the in-app estimate). */
  netProfit: number;
  /** Estimated tax-adjusted profit: gross less only the supported deductible expenses. */
  taxAdjustedProfit: number;
  /** Same figure, kept under its earlier name. */
  netProfitDeductibleOnly: number;
  /** Recorded → tax-adjusted reconciliation rows, shared by preview, PDF and CSV. */
  reconciliation: ReportReconciliationRow[];
  mileage: number;
  homeOffice: number;
}

export interface ReportWorksheet extends ReportBusinessGroup {
  entity: string;
  companyId: string;
  kind: "schedule_c" | "k1_active";
  type: "1099 / Schedule C" | "K-1 (Active)";
  flags: string[];
}

export interface ReportAppendixRow {
  date: string;
  vendor: string;
  category: string;
  amount: number;
  type: "income" | "expense";
  entity: string;
  /** Set on refunds: whether the refund was applied or held for review. */
  note?: string;
}

export interface ReportsDataset {
  taxYear: number;
  cutoff: string;
  /** Lineage-applied active transactions, all years (for date-range reports). */
  lineageTransactions: Row[];
  /** Report-eligible transactions for the year, company filter applied. */
  eligibleTransactions: Row[];
  /** Business income entries linked to an eligible income transaction. */
  enrichmentEntries: Row[];
  /** Schedule C (1099) businesses only — never K-1. */
  scheduleC: ReportBusinessGroup;
  /** Active K-1 partnerships, reported separately from Schedule C. */
  k1Active: ReportBusinessGroup;
  worksheets: ReportWorksheet[];
  passiveK1Rows: Array<{ entity: string; income: number }>;
  appendix: ReportAppendixRow[];
  pendingReview: { count: number; amount: number };
  /** Expense refunds applied against same-year expenses (positive total). */
  expenseRefundsApplied: number;
  /** Refunds held out as possible prior-year recoveries — not applied, for review. */
  refundsNeedingReview: { count: number; amount: number };
  lineageFindings: MergeLineageFinding[];
  /** Plain-language disclosures for the report (basis, exclusions, review items). */
  notes: string[];
}

export interface ReportsDatasetArgs {
  taxYear: number;
  /** YYYY-MM-DD; defaults to Dec 31 of the tax year. */
  cutoff?: string | null;
  /** "all" or a company name. */
  companyFilter?: string;
  /** Active transactions. */
  transactions: readonly Row[];
  /** Every transaction incl. merged rows — read only, for merge lineage. */
  transactionHistory?: readonly Row[] | null;
  incomeEntries?: readonly Row[] | null;
  lineageConfirmedGroupIds?: ReadonlySet<string>;
  companies: readonly Row[];
  mileageEntries?: readonly Row[] | null;
  homeOfficeDeductions?: readonly Row[] | null;
  /** Year-to-date mirror rows at the amount they count for (`useTaxEstimate().ytdMirrorAmounts`). */
  ytdMirrorAmounts?: ReadonlyMap<string, number> | null;
  /**
   * Canonical reconciled year-to-date summaries for this tax year
   * (`useTaxEstimate().reconciledYtdSummaries`). A business summary's receipts
   * and expenses are reported from the summary itself whenever no ledger row
   * carries them, so the report does not depend on those ledger rows existing.
   */
  ytdSummaries?: ReadonlyArray<ReportYtdSummary> | null;
}

export interface ReportYtdSummary {
  id: string;
  bucket: "w2" | "business" | "other";
  companyId: string | null;
  companyName: string;
  periodEnd: string;
  /** Receipts the summary itself still carries (0 when a ledger row carries them). */
  gross: number;
  /** Business expenses saved on the summary. */
  expenses?: number;
}

/** `origin_type` of the in-memory rows that stand for a year-to-date summary. */
export const YTD_SUMMARY_ROW_ORIGIN = "ytd_summary";
export const isYtdSummaryReportRow = (row: { origin_type?: string | null } | null | undefined) =>
  row?.origin_type === YTD_SUMMARY_ROW_ORIGIN;

/**
 * In-memory report rows for business year-to-date summaries, dated at the
 * summary's period end. Receipts: only the reconciled amount the summary still
 * carries. Expenses: only when no active ledger row was created for them.
 * Nothing is saved, created or repaired.
 */
function ytdSummaryReportRows(summaries: ReadonlyArray<ReportYtdSummary> | null | undefined, activeTransactions: readonly Row[], companies: readonly Row[]): Row[] {
  if (!summaries || summaries.length === 0) return [];
  const withExpenseRow = new Set<string>();
  for (const t of activeTransactions) {
    if (t.transaction_type === "expense" && t.origin_ytd_catchup_id) withExpenseRow.add(String(t.origin_ytd_catchup_id));
  }
  const rows: Row[] = [];
  for (const s of summaries) {
    if (s.bucket !== "business") continue;
    const named = companies.filter((c) => String(c.name || "").trim().toLowerCase() === String(s.companyName || "").trim().toLowerCase());
    const company = (s.companyId && companies.find((c) => String(c.id) === String(s.companyId))) || (named.length === 1 ? named[0] : undefined);
    if (!company) continue; // cannot be placed on a business worksheet
    const base = {
      transaction_date: s.periodEnd, entity: company.name, source_id: company.id, company_type: company.companyType,
      account_source: "Year-to-date summary", status: "active", excluded_from_reports: false, needs_review: false,
      origin_type: YTD_SUMMARY_ROW_ORIGIN,
    };
    const gross = Number(s.gross) || 0;
    if (gross > 0) rows.push({ ...base, id: `ytd-summary:${s.id}:income`, transaction_type: "income", amount: gross, category: "Income", vendor: `Year-to-date summary: ${company.name}` });
    const expenses = Number(s.expenses) || 0;
    if (expenses > 0 && !withExpenseRow.has(String(s.id))) rows.push({ ...base, id: `ytd-summary:${s.id}:expense`, transaction_type: "expense", amount: expenses, category: "Professional expenses", vendor: `Year-to-date summary expenses: ${company.name}` });
  }
  return rows;
}

const HOME_OFFICE_ID = "home_office";
const money = (n: number) => `$${r2(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

interface Bucket { recorded: number; deductible: number; adjustment: number; review: number; notes: Set<string> }
const newBucket = (): Bucket => ({ recorded: 0, deductible: 0, adjustment: 0, review: 0, notes: new Set<string>() });

function finishGroup(gross: number, buckets: Map<string, Bucket>, mileage: number, homeOffice: number): ReportBusinessGroup {
  const row = (id: string, label: string): ReportCategoryRow => {
    const b = buckets.get(id);
    return {
      id, label,
      amount: r2(b?.recorded ?? 0), deductible: r2(b?.deductible ?? 0), adjustment: r2(b?.adjustment ?? 0), review: r2(b?.review ?? 0),
      ...(b && b.notes.size ? { note: [...b.notes].join(" ") } : {}),
    };
  };
  const categories = SCHEDULE_C_CATEGORIES.map((c) => row(c.value, c.label));
  if ((buckets.get(HOME_OFFICE_ID)?.recorded ?? 0) > 0) categories.push(row(HOME_OFFICE_ID, HOME_OFFICE_REPORT_LABEL));
  const totalExpenses = r2(categories.reduce((s, c) => s + c.amount, 0));
  const deductibleExpenses = r2(categories.reduce((s, c) => s + c.deductible, 0));
  const adjustmentExpenses = r2(categories.reduce((s, c) => s + c.adjustment, 0));
  const reviewExpenses = r2(totalExpenses - deductibleExpenses - adjustmentExpenses);
  const netProfit = r2(gross - totalExpenses);
  const taxAdjustedProfit = r2(gross - deductibleExpenses);
  return {
    grossReceipts: r2(gross), categories, totalExpenses, deductibleExpenses, adjustmentExpenses, reviewExpenses,
    netProfit, taxAdjustedProfit, netProfitDeductibleOnly: taxAdjustedProfit,
    reconciliation: [
      { key: "recorded_income", label: "Recorded business income", amount: r2(gross) },
      { key: "recorded_expenses", label: "Recorded expenses", amount: totalExpenses },
      { key: "recorded_profit", label: "Recorded business profit", amount: netProfit, emphasis: true },
      { key: "deductible", label: "Supported deductible expenses", amount: deductibleExpenses },
      { key: "adjustments", label: "Deductibility adjustments (recorded, not deductible)", amount: adjustmentExpenses },
      { key: "review", label: "Amounts requiring accountant review (not deducted below)", amount: reviewExpenses },
      { key: "tax_adjusted_profit", label: "Estimated tax-adjusted business profit", amount: taxAdjustedProfit, emphasis: true },
    ],
    mileage: r2(mileage), homeOffice: r2(homeOffice),
  };
}

function combine(sheets: ReportWorksheet[]): ReportBusinessGroup {
  if (sheets.length === 0) return finishGroup(0, new Map(), 0, 0);
  const buckets = new Map<string, Bucket>();
  for (const w of sheets) for (const c of w.categories) {
    const b = buckets.get(c.id) ?? newBucket();
    b.recorded += c.amount; b.deductible += c.deductible; b.adjustment += c.adjustment; b.review += c.review;
    if (c.note) b.notes.add(c.note);
    buckets.set(c.id, b);
  }
  return finishGroup(sheets.reduce((s, w) => s + w.grossReceipts, 0), buckets, sheets.reduce((s, w) => s + w.mileage, 0), sheets.reduce((s, w) => s + w.homeOffice, 0));
}

export const MEALS_NOTE = "Business meals are generally 50% deductible. The other 50% is treated as not deductible because no exception is documented in the records.";
export const ESTIMATE_BASIS_NOTE = "The in-app tax estimate applies the deductibility adjustments shown here (such as the 50% meals limit). Amounts listed for accountant review are still deducted in the estimate until they are resolved.";
export const EQUIPMENT_NOTE = "Includes equipment purchases that may need to be capitalized and depreciated rather than deducted as supplies.";
export const VEHICLE_NOTE = "Standard mileage and recorded vehicle expenses are both present. Only the mileage amount is treated as established; recorded vehicle costs need review (parking and tolls may still qualify; fuel, repairs and insurance cannot be claimed with standard mileage for the same use).";

export function buildReportsDataset(args: ReportsDatasetArgs): ReportsDataset {
  const { taxYear, companyFilter = "all" } = args;
  const cutoff = args.cutoff || `${taxYear}-12-31`;
  const companies = args.companies as Row[];
  const byId = new Map(companies.map((c) => [String(c.id), c]));
  // Saved company id first, saved name only for older records (reportsCompany.ts).
  const resolver = buildReportCompanyResolver(companies);
  const companyOf = (t: Row): Row | undefined => resolver.companyOf(t);

  const active = (args.transactions as Row[]).filter((t) => !t.status || t.status === "active");
  const entriesAll = ((args.incomeEntries ?? []) as Row[]);
  const lineage = resolveLineageForTaxContext({
    activeTransactions: active,
    transactionHistory: (args.transactionHistory ?? undefined) as Row[] | undefined,
    allIncomeEntries: entriesAll,
    countedIncomeEntries: entriesAll.filter((e) => e.status !== "merged"),
    confirmedGroupIds: args.lineageConfirmedGroupIds,
  });

  // Canonical classification shared with the tax estimate and Business Profit:
  // unresolved imports and unconfirmed bank interest are not income, and a
  // year-to-date summary row counts at its reconciled amount.
  const classifier = buildIncomeClassifier(companies as any[]);
  let unresolvedCount = 0, unresolvedAmount = 0;
  const ledgerCountable = applyYtdMirrorAmounts(
    (lineage.transactions as Row[]).filter((t) => {
      if (classifier.classify(t).cls !== "unresolved_import") return true;
      if (inReportPeriod(t.transaction_date, taxYear, cutoff)) { unresolvedCount += 1; unresolvedAmount += abs(t.amount); }
      return false;
    }) as any[],
    args.ytdMirrorAmounts,
  ) as Row[];
  // Year-to-date summary receipts and expenses no ledger row carries: reported
  // once from the summary, with the same date rules as every other row.
  const summaryRows = ytdSummaryReportRows(args.ytdSummaries, active, companies);
  const countable = summaryRows.length > 0 ? [...ledgerCountable, ...summaryRows] : ledgerCountable;

  const eligible: Row[] = [];
  let pendingCount = 0, pendingAmount = 0;
  for (const t of countable) {
    if (isExcludedFromBusiness(t)) continue; // transfers, report-excluded, personal
    if (!inReportPeriod(t.transaction_date, taxYear, cutoff)) continue;
    if (!resolver.matches(t, companyFilter)) continue;
    if (isAwaitingActualReview(t)) { pendingCount += 1; pendingAmount += abs(t.amount); continue; }
    eligible.push(t);
  }

  // Standard mileage (month/year rows) and home office, per company.
  const cutoffYear = Number(cutoff.slice(0, 4));
  const cutoffMonth = Number(cutoff.slice(5, 7));
  const mileageBy = new Map<string, number>();
  for (const e of (args.mileageEntries ?? []) as Row[]) {
    if (Number(e.year) !== taxYear || !e.company_id) continue;
    if (taxYear === cutoffYear && Number(e.month) > cutoffMonth) continue;
    mileageBy.set(String(e.company_id), (mileageBy.get(String(e.company_id)) || 0) + getMileageEntryDeduction(e));
  }
  const homeBy = new Map<string, number>();
  for (const d of (args.homeOfficeDeductions ?? []) as Row[]) {
    if (!d.include_in_tax_calculation || d.status !== "active" || !d.company_id) continue;
    if (d.tax_year != null && Number(d.tax_year) !== taxYear) continue;
    homeBy.set(String(d.company_id), (homeBy.get(String(d.company_id)) || 0) + (Number(d.allowed_amount) || 0));
  }

  // Signed expenses: a negative expense is a refund of its own business and
  // category (same-year rule); refunds that do not fit are held for review.
  const signed = applySameYearRefunds(eligible.filter((t) => t.transaction_type === "expense" && !!companyOf(t) && isBusinessReportingCompany(companyOf(t) as any)));
  const txBy = new Map<string, Row[]>();
  const passive = new Map<string, number>();
  for (const t of eligible) {
    const c = companyOf(t);
    if (!c) continue;
    if (t.transaction_type === "income" && isPassiveK1Company(c as any)) passive.set(c.name, (passive.get(c.name) || 0) + abs(t.amount));
    if (!isBusinessReportingCompany(c as any)) continue;
    const list = txBy.get(String(c.id)) ?? [];
    list.push(t);
    txBy.set(String(c.id), list);
  }

  const notes: string[] = [];
  let unmapped = 0;
  const worksheets: ReportWorksheet[] = [];
  for (const c of companies) {
    if (!isBusinessReportingCompany(c as any) || (companyFilter !== "all" && c.name !== companyFilter)) continue;
    const txs = txBy.get(String(c.id)) ?? [];
    const mileage = mileageBy.get(String(c.id)) || 0;
    const homeOffice = homeBy.get(String(c.id)) || 0;
    // Businesses with only mileage or home-office activity still get a worksheet.
    if (txs.length === 0 && mileage <= 0 && homeOffice <= 0) continue;

    const buckets = new Map<string, Bucket>();
    const bucket = (id: string) => {
      let b = buckets.get(id);
      if (!b) { b = newBucket(); buckets.set(id, b); }
      return b;
    };
    const flags: string[] = [];
    let gross = 0, vehicleTx = 0;
    for (const t of txs) {
      if (t.transaction_type === "income") { gross += abs(t.amount); continue; }
      if (t.transaction_type !== "expense" || signed.isHeld(t)) continue;
      // Signed: a refund carries the same category treatment as the expense it reverses.
      const amt = signed.amountOf(t);
      let id: ScheduleCCategory | null = resolveScheduleCCategory(t.category);
      if (!id) { id = "other"; unmapped += 1; }
      const b = bucket(id);
      b.recorded += amt;
      if (id === "car_truck") { vehicleTx += amt; continue; }
      if (/equipment/i.test(String(t.category || ""))) { b.review += amt; b.notes.add(EQUIPMENT_NOTE); continue; }
      const nd = knownNondeductibleShare(t.category);
      if (nd > 0) { b.deductible += amt * (1 - nd); b.adjustment += amt * nd; b.notes.add(MEALS_NOTE); continue; }
      b.deductible += amt;
    }
    if (mileage > 0 || vehicleTx > 0) {
      const b = bucket("car_truck");
      b.recorded += mileage;
      if (mileage > 0 && vehicleTx > 0) {
        b.deductible += mileage; b.review += vehicleTx; b.notes.add(VEHICLE_NOTE);
        flags.push(`${c.name}: ${money(mileage)} standard mileage and ${money(vehicleTx)} recorded vehicle expenses — vehicle method needs review.`);
      } else {
        b.deductible += mileage + vehicleTx;
      }
    }
    if (homeOffice > 0) { const b = bucket(HOME_OFFICE_ID); b.recorded += homeOffice; b.deductible += homeOffice; }
    if ((buckets.get("meals")?.adjustment ?? 0) > 0) flags.push(`${c.name}: ${money(buckets.get("meals")!.adjustment)} of recorded meals is not deductible under the general 50% limit.`);
    if ((buckets.get("supplies")?.review ?? 0) > 0) flags.push(`${c.name}: ${money(buckets.get("supplies")!.review)} of equipment may need to be capitalized.`);

    const k1 = isActiveK1Company(c as any);
    worksheets.push({
      ...finishGroup(gross, buckets, mileage, homeOffice),
      entity: c.name, companyId: String(c.id),
      kind: k1 ? "k1_active" : "schedule_c",
      type: k1 ? "K-1 (Active)" : "1099 / Schedule C",
      flags,
    });
  }
  worksheets.sort((a, b) => b.grossReceipts - a.grossReceipts || a.entity.localeCompare(b.entity));

  const liveIncomeIds = new Set(eligible.filter((t) => t.transaction_type === "income").map((t) => t.id));
  const enrichmentEntries = selectLinkedEnrichmentEntries(lineage.incomeEntries as any[], lineage.transactions as any[])
    .filter((e: Row) => liveIncomeIds.has(e.linked_transaction_id));

  const appendix: ReportAppendixRow[] = eligible
    .filter((t) => t.transaction_type === "income" || t.transaction_type === "expense")
    .sort((a, b) => String(a.transaction_date).localeCompare(String(b.transaction_date)))
    .map((t) => {
      const id = t.transaction_type === "expense" ? resolveScheduleCCategory(t.category) ?? "other" : null;
      return {
        date: t.transaction_date,
        vendor: t.vendor || "—",
        category: (id ? SCHEDULE_C_CATEGORIES.find((c) => c.value === id)!.label : (t.category || "Income"))
          + (signed.isHeld(t) ? " — refund not applied (needs review)" : ""),
        // Expenses keep their sign: a refund is listed as a negative expense.
        amount: t.transaction_type === "expense" ? r2(Number(t.amount) || 0) : abs(t.amount),
        type: t.transaction_type,
        ...(t.transaction_type === "expense" && Number(t.amount) < 0
          ? { note: signed.isHeld(t) ? "Refund not applied — possible prior-year recovery, needs review" : "Refund — reduces this expense category" }
          : {}),
        entity: companyOf(t)?.name || t.entity || "Unassigned",
      };
    });

  notes.push(`Recorded activity only, dated ${taxYear}-01-01 through ${cutoff}. Planned income, planned expenses, transfers, report-excluded and merged or duplicate records are not included.`);
  if (unresolvedCount > 0) notes.push(`${unresolvedCount} imported ${unresolvedCount === 1 ? "deposit" : "deposits"} (${money(unresolvedAmount)}) with no business or income type ${unresolvedCount === 1 ? "is" : "are"} not included until reviewed in Business Activity.`);
  const reportedSummaryRows = eligible.filter(isYtdSummaryReportRow);
  if (reportedSummaryRows.length > 0) notes.push(`Includes ${money(reportedSummaryRows.filter((t) => t.transaction_type === "income").reduce((s, t) => s + abs(t.amount), 0))} of income and ${money(reportedSummaryRows.filter((t) => t.transaction_type === "expense").reduce((s, t) => s + abs(t.amount), 0))} of expenses from year-to-date summaries that have no ledger entry, dated at the end of the summary period.`);
  if (pendingCount > 0) notes.push(`${pendingCount} automatically converted Planner ${pendingCount === 1 ? "record" : "records"} (${money(pendingAmount)}) still awaiting review in the ledger ${pendingCount === 1 ? "is" : "are"} not included until confirmed as actual.`);
  const applied = lineage.findings.filter((f) => f.status === "authoritative_gross_applied");
  if (applied.length > 0) notes.push(`${applied.length} merged ${applied.length === 1 ? "payment uses" : "payments use"} the gross income saved on the payment record instead of the net bank deposit, counted once.`);
  const unresolved = lineage.findings.filter((f) => f.status !== "authoritative_gross_applied");
  if (unresolved.length > 0) notes.push(`${unresolved.length} merged ${unresolved.length === 1 ? "payment is" : "payments are"} reported at the bank-deposit amount because the gross amount is not yet confirmed (see Link Review).`);
  if (unmapped > 0) notes.push(`${unmapped} ${unmapped === 1 ? "expense has" : "expenses have"} a category label outside the standard list and ${unmapped === 1 ? "is" : "are"} shown under Other expenses.`);
  if (signed.appliedRefunds > 0) notes.push(`${money(signed.appliedRefunds)} of expense refunds reduce the expense category they were recorded under and follow that category's treatment.`);
  if (signed.held.length > 0) notes.push(HELD_REFUND_NOTE(signed.held.length, money(signed.heldAmount)));
  for (const w of worksheets) notes.push(...w.flags);
  if (worksheets.some((w) => w.adjustmentExpenses > 0 || w.reviewExpenses > 0)) notes.push(ESTIMATE_BASIS_NOTE);

  return {
    taxYear, cutoff,
    lineageTransactions: countable,
    eligibleTransactions: eligible,
    enrichmentEntries,
    scheduleC: combine(worksheets.filter((w) => w.kind === "schedule_c")),
    k1Active: combine(worksheets.filter((w) => w.kind === "k1_active")),
    worksheets,
    passiveK1Rows: [...passive.entries()].map(([entity, income]) => ({ entity, income: r2(income) })).sort((a, b) => b.income - a.income),
    appendix,
    pendingReview: { count: pendingCount, amount: r2(pendingAmount) },
    expenseRefundsApplied: r2(signed.appliedRefunds),
    refundsNeedingReview: { count: signed.held.length, amount: r2(signed.heldAmount) },
    lineageFindings: lineage.findings,
    notes,
  };
}

// ── Tax liability vs. payments vs. reserves ───────────────────────────────
export interface ReportsTaxSummary {
  /** False when no in-app estimate exists for the year (liability unknown, not zero). */
  available: boolean;
  /** GROSS liability, before any withholding or payment: federal + SE + NIIT + gross state. */
  totalLiability: number | null;
  federal: number | null;
  selfEmployment: number | null;
  niit: number | null;
  /** Gross state liability, before state withholding. */
  state: number | null;
  federalWithheld: number | null;
  /** Excess Social Security withheld across several employers: a federal payment credit of its own, subtracted once. */
  excessSocialSecurityCredit: number | null;
  stateWithheld: number | null;
  /** Federal + state withholding credited (each exactly once). */
  withheld: number | null;
  /** State withholding beyond the state tax of its own category (personal or business) — not credited against any other tax. */
  stateWithholdingNotCredited: number | null;
  /** Estimated payments applied to the tax year — all jurisdictions combined. */
  paymentsMade: number;
  /** Portions of paymentsMade by recorded jurisdiction (unclassified is never assumed federal). */
  paymentsFederal: number;
  paymentsState: number;
  paymentsUnclassified: number;
  /** Engine remaining liability (after withholding and federal credits) − estimated payments. */
  remaining: number | null;
  /** Every reserve recorded for the year (set aside, not paid), before any payment drew on it. */
  reserveSaved: number;
  /** Part of reserveSaved already sent as estimated payments (those payments are in paymentsMade). */
  reserveUsedForPayments: number;
  /** reserveSaved − reserveUsedForPayments: money still set aside. */
  reserveAvailable: number;
  /** Additional funding needed: remaining balance not covered by available reserves. */
  fundingGap: number | null;
}

/**
 * The canonical engine outputs the report reads (a subset of `TaxEstimate`,
 * from the Actual Only estimate of the report's tax year).
 */
export interface ReportsEngineEstimate {
  federalTax: number;
  additionalMedicareWageTax?: number;
  seTax: { total: number };
  niit: number;
  personalStateTaxGross?: number;
  businessStateTaxGross?: number;
  /** State withholding the engine credited, each capped at its own category's tax. */
  personalStateWithheldCredited?: number;
  businessStateWithheldCredited?: number;
  /** Engine liability, already net of the state withholding credited above. */
  totalTaxLiability: number;
  federalWithheld: number;
  additionalMedicareWithheld?: number;
  excessSocialSecurityCredit?: number;
  stateWithheld: number;
  /** Engine liability after withholding, federal credits and recorded estimated payments. */
  remainingLiability: number;
}

/**
 * Presents the engine's figures; it calculates no tax of its own. The gross
 * liability is the engine liability with the state withholding it credited
 * added back, and the remaining balance is the engine's remaining liability
 * (already net of recorded estimated payments). Personal state withholding therefore
 * never offsets business state tax (or the reverse), exactly as in the engine.
 */
export function buildReportsTaxSummary(args: {
  estimate?: ReportsEngineEstimate | null;
  paymentsMade: number;
  /** Split of paymentsMade; when omitted the whole amount is unclassified. */
  paymentsByJurisdiction?: { federal: number; state: number; unknown: number } | null;
  /** Gross recorded reserves. */
  reserveSaved: number;
  /** Reserves still available (shared reserve calculation); omitted = no payment drew on them. */
  reserveAvailable?: number;
}): ReportsTaxSummary {
  const paymentsMade = r2(args.paymentsMade || 0);
  const split = args.paymentsByJurisdiction;
  const paymentsFederal = r2(split?.federal || 0), paymentsState = r2(split?.state || 0);
  const paymentsUnclassified = split ? r2(split.unknown || 0) : paymentsMade;
  const reserveSaved = r2(args.reserveSaved || 0);
  const reserveAvailable = r2(Math.min(reserveSaved, Math.max(0, args.reserveAvailable ?? reserveSaved)));
  const reserves = { reserveSaved, reserveAvailable, reserveUsedForPayments: r2(reserveSaved - reserveAvailable) };
  const e = args.estimate;
  if (!e) {
    return { available: false, totalLiability: null, federal: null, selfEmployment: null, niit: null, state: null, federalWithheld: null, excessSocialSecurityCredit: null, stateWithheld: null, withheld: null, stateWithholdingNotCredited: null, paymentsMade, paymentsFederal, paymentsState, paymentsUnclassified, remaining: null, ...reserves, fundingGap: null };
  }
  // Additional Medicare Tax on wages and its withholding stay inside the federal rows.
  const federal = r2((e.federalTax || 0) + (e.additionalMedicareWageTax || 0));
  const federalWithheld = r2((e.federalWithheld || 0) + (e.additionalMedicareWithheld || 0));
  const stateWithheld = r2(e.stateWithheld || 0);
  const stateCredited = (e.personalStateWithheldCredited || 0) + (e.businessStateWithheldCredited || 0);
  const remaining = r2(Math.max(0, e.remainingLiability || 0));
  return {
    available: true,
    totalLiability: r2((e.totalTaxLiability || 0) + stateCredited),
    federal, selfEmployment: r2(e.seTax?.total || 0), niit: r2(e.niit || 0),
    state: r2((e.personalStateTaxGross || 0) + (e.businessStateTaxGross || 0)),
    federalWithheld, excessSocialSecurityCredit: r2(e.excessSocialSecurityCredit || 0), stateWithheld,
    withheld: r2(federalWithheld + stateCredited), stateWithholdingNotCredited: r2(Math.max(0, stateWithheld - stateCredited)),
    paymentsMade, paymentsFederal, paymentsState, paymentsUnclassified, remaining, ...reserves,
    fundingGap: r2(additionalFundingNeeded(remaining, reserveAvailable)),
  };
}

// ── Recorded tax reserves for the report year ─────────────────────────────
type ReserveRecords = Pick<QuarterRecommendationInput, "incomeEntries" | "personalEntries" | "transactions" | "investmentEntries" | "manualSavings" | "payments">;
/**
 * Reserves recorded for `taxYear` through the report cutoff, from the shared
 * quarterly selection (one quarter at a time, so each payment only draws on
 * its own quarter's reserves). `paymentCutoff` is the payment cutoff
 * (see paymentReportCutoff). Liability plays no part in this figure.
 */
export function buildReportsTaxReserves(records: ReserveRecords, taxYear: number, cutoff: string, paymentCutoff: string): TaxReserveSummary {
  const through = (date: unknown) => String(date || "").slice(0, 10) <= cutoff;
  const scoped = {
    incomeEntries: (records.incomeEntries || []).filter((e: any) => through(e.income_date)),
    personalEntries: (records.personalEntries || []).filter((e: any) => through(e.income_date)),
    transactions: records.transactions || [],
    investmentEntries: (records.investmentEntries || []).filter((e: any) => through(e.entry_date)),
    manualSavings: (records.manualSavings || []).filter((s: any) => through(s.savings_date)),
    payments: (records.payments || []).filter((p: any) => String(p.payment_date || "").slice(0, 10) <= paymentCutoff),
  };
  return summarizeTaxReserves(([1, 2, 3, 4] as const).map((quarter) =>
    buildQuarterRecommendation({ ...scoped, annualTaxLiability: 0, year: taxYear, quarter })));
}

// ── Recorded estimated tax payments (annual and quarterly share one rule) ──
export interface ReportsEstimatedPayments {
  total: number;
  byQuarter: Record<"Q1" | "Q2" | "Q3" | "Q4", number>;
  /** Recorded for the year but with no quarter assigned. */
  unassignedQuarter: number;
  count: number;
  /** Same payments split by recorded jurisdiction. */
  byJurisdiction: PaymentsByJurisdiction;
}
/** Shown only when some recorded payments have no jurisdiction. */
export const unclassifiedPaymentsNote = (amount: number, count: number) =>
  `${count} recorded estimated ${count === 1 ? "payment" : "payments"} ($${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) ${count === 1 ? "is" : "are"} not classified as federal or state. ${count === 1 ? "It is" : "They are"} in the combined payment total but not counted as federal or state; classify ${count === 1 ? "it" : "them"} on Tax Overview before relying on a federal figure.`;
export const HOUSEHOLD_ESTIMATE_NOTE = (company: string) => `A company filter (${company}) is selected, but the tax estimate, withholding, estimated payments and reserves are household-wide and are not limited to that company.`;

/**
 * Reporting cutoff for estimated tax payments: recorded through today.
 * Deliberately NOT the income cutoff. A payment belongs to the tax year it
 * is APPLIED to, so a January payment for last year's Q4 is dated after that
 * year's Dec 31 income cutoff and still counts — once — in that year.
 */
export function paymentReportCutoff(today: string): string {
  return today;
}

/**
 * Estimated payments only — payroll withholding and reserves are never included.
 * `cutoff` is the PAYMENT cutoff (see paymentReportCutoff), compared with the
 * payment date; the tax year comes only from the applied year.
 */
export function buildRecordedEstimatedPayments(payments: readonly Row[], taxYear: number, cutoff: string): ReportsEstimatedPayments {
  const byQuarter = { Q1: 0, Q2: 0, Q3: 0, Q4: 0 };
  let total = 0, unassignedQuarter = 0, count = 0;
  for (const p of payments) {
    if (!paymentAppliesToTaxYear(p as any, taxYear)) continue;
    if (String(p.payment_date || "").slice(0, 10) > cutoff) continue;
    const amount = Number(p.amount) || 0;
    const q = String(p.applied_quarter || p.quarter || "") as keyof typeof byQuarter;
    total += amount; count += 1;
    if (q in byQuarter) byQuarter[q] += amount; else unassignedQuarter += amount;
  }
  const byJurisdiction = buildPaymentsByJurisdiction(payments as any, taxYear, cutoff);
  return { byJurisdiction, total: r2(total), byQuarter: { Q1: r2(byQuarter.Q1), Q2: r2(byQuarter.Q2), Q3: r2(byQuarter.Q3), Q4: r2(byQuarter.Q4) }, unassignedQuarter: r2(unassignedQuarter), count };
}
