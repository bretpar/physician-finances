import { useFinancialYear } from "@/lib/financialYearStore";
import { useLineageConfirmationsQuery } from "@/hooks/useLineageConfirmations";
import { parseLineageConfirmations } from "@/lib/paymentResolution";
import { useQuarterDashboardState, findQuarterState } from "@/hooks/useQuarterDashboardState";
import { carryforwardForYear } from "@/lib/investmentCalculation";
import { buildReportsIncomeSummary } from "@/lib/reportsIncomeSummary";
import { useStockTransactions } from "@/hooks/useStocks";
import { useState, useMemo } from "react";
import { companiesForTaxYear } from "@/lib/companyYearElections";
import { useTransactions, useTransactionHistory } from "@/hooks/useTransactions";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { buildReportsDataset, isYtdSummaryReportRow, buildReportsTaxSummary, buildReportsTaxReserves, buildRecordedEstimatedPayments, paymentReportCutoff, unclassifiedPaymentsNote, HOUSEHOLD_ESTIMATE_NOTE } from "@/lib/reportsDataset";
import { reportCutoff, inReportPeriod, isAwaitingActualReview } from "@/lib/reportsEligibility";
import { getTodayLocalDateString } from "@/lib/localDate";
import { useLocalToday } from "@/lib/localDateStore";
import { useIncomeEntries } from "@/hooks/useIncome";
import { usePersonalIncomeEntries } from "@/hooks/usePersonalIncome";
import { useInvestmentIncomeEntries, useInvestmentDuplicateConfirmations } from "@/hooks/useInvestmentIncome";
import { useRetirementContributions } from "@/hooks/useRetirementContributions";
import { useTaxPayments } from "@/hooks/useTaxPayments";
import { useTaxSavings } from "@/hooks/useTaxSavings";
import { useCompanies } from "@/contexts/CompanyContext";
import { buildReportCompanyResolver } from "@/lib/reportsCompany";
import { useMileageYTD, useMileageEntries } from "@/hooks/useMileage";
import { buildProfitLoss } from "@/lib/reportsProfitLoss";
import { buildReportsRetirement } from "@/lib/reportsRetirement";
import { useHsaContributions } from "@/hooks/useHsaContributions";
import { computeHsaContributionSummary } from "@/lib/hsaComputation";
import { useHomeOfficeDeductions } from "@/hooks/useHomeOfficeDeductions";
import { useTaxEstimate, sumOwnerHealthcareDeduction } from "@/hooks/useTaxEstimate";
import { useProjectedStreams } from "@/hooks/useProjectedIncome";
import { useRetirementRoom } from "@/hooks/useRetirementRoom";
import { resolveRetirementReadiness, retirementInputState } from "@/lib/retirementReadiness";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { useQuarterRecommendationInput } from "@/hooks/useQuarterRecommendationInput";
import { buildQuarterRecommendation } from "@/lib/quarterRecommendation";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/DateField";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { Download, FileText, Building2, ChevronDown } from "lucide-react";
import { resolveInputReadiness } from "@/lib/inputReadiness";
import TaxDataUnavailable from "@/components/tax/TaxDataUnavailable";
import { exportTaxPrepPdf, pct, FILING_STATUS_LABEL, type TransactionRow } from "@/lib/taxPrepPdf";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { escapeCsvCell } from "@/lib/csv";
import { useAccountRole } from "@/hooks/useAccountRole";
import { useAuth } from "@/contexts/AuthContext";
import { aiSnapshotBlockReason, aiSnapshotFilename, buildAiFinancialSnapshot, buildSnapshotEmployerIncome, buildSnapshotPlanner } from "@/lib/aiFinancialSnapshot";

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

type QuickRange = "this_month" | "last_month" | "qtd" | "ytd" | "custom";

function getDateRange(quick: QuickRange): { from: string; to: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const pad = (n: number) => String(n).padStart(2, "0");

  switch (quick) {
    case "this_month":
      return { from: `${y}-${pad(m + 1)}-01`, to: now.toISOString().split("T")[0] };
    case "last_month": {
      const lm = m === 0 ? 11 : m - 1;
      const ly = m === 0 ? y - 1 : y;
      const lastDay = new Date(ly, lm + 1, 0).getDate();
      return { from: `${ly}-${pad(lm + 1)}-01`, to: `${ly}-${pad(lm + 1)}-${pad(lastDay)}` };
    }
    case "qtd": {
      const qStart = Math.floor(m / 3) * 3;
      return { from: `${y}-${pad(qStart + 1)}-01`, to: now.toISOString().split("T")[0] };
    }
    case "ytd":
      return { from: `${y}-01-01`, to: now.toISOString().split("T")[0] };
    default:
      return { from: `${y}-01-01`, to: now.toISOString().split("T")[0] };
  }
}

export default function Reports() {
  const txQ = useTransactions();
  const { data: transactions = [] } = txQ;
  const incQ = useIncomeEntries();
  const { data: incomeEntries = [] } = incQ;
  const piQ = usePersonalIncomeEntries();
  const { data: personalEntries = [] } = piQ;
  const invQ = useInvestmentIncomeEntries();
  const { data: investmentEntries = [] } = invQ;
  const stkQ = useStockTransactions();
  const { data: stockTransactions = [] } = stkQ;
  const investmentDuplicateKeys = useInvestmentDuplicateConfirmations();
  const retQ = useRetirementContributions();
  const { data: retirementContribs = [] } = retQ;
  const histQ = useTransactionHistory();
  const { data: transactionHistory } = histQ;
  const payQ = useTaxPayments();
  const { data: taxPayments = [] } = payQ;
  const savQ = useTaxSavings();
  const { data: taxSavings = [] } = savQ;
  const { companies: savedCompanies, closureLookup, loadFailed: companiesLoadFailed, reload: reloadCompanies } = useCompanies();

  // Annual Tax Summary selection — declared first because the selected year
  // (not the calendar year) drives every record source below.
  const currentYear = new Date().getFullYear();
  const today = useLocalToday();
  // The Tax Year control here reads and writes the shared financial year, so
  // the report, PDF and CSV always describe the same year as the other pages.
  const { year: sharedYear, setYear: setSharedYear } = useFinancialYear();
  const taxYear = String(sharedYear);
  const setTaxYear = (v: string) => setSharedYear(Number(v));
  const [taxCompany, setTaxCompany] = useState("all");
  const [includeAppendix, setIncludeAppendix] = useState(false);
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false);
  const [scheduleCOpen, setScheduleCOpen] = useState(false);
  const taxYearNum = Number(taxYear) || currentYear;
  // Employers as they stood in the selected year: who works each job follows that year's election.
  const companies = useMemo(() => companiesForTaxYear(savedCompanies, taxYearNum), [savedCompanies, taxYearNum]);
  /** Reports cover recorded activity up to today (current year) or Dec 31 (past years). */
  const cutoff = reportCutoff(taxYearNum, today);

  // Profit & Loss tab: every year, so the chosen date range (not today) picks the records.
  const allMilQ = useMileageEntries();
  const { data: allMileage = [] } = allMilQ;
  const allHoQ = useHomeOfficeDeductions();
  const { data: allHomeOffice = [] } = allHoQ;
  const repMilQ = useMileageYTD(taxYearNum);
  const { data: reportMileage = [] } = repMilQ;
  const hsaQ = useHsaContributions(taxYearNum);
  const { data: hsaRows = [] } = hsaQ;
  const hoQ = useHomeOfficeDeductions(taxYearNum);
  const { data: homeOfficeDeductions = [] } = hoQ;
  // Recorded-actuals estimate for the SELECTED year, from that year's rules.
  const { actualEstimate: yearActualEstimate, currentPaceEstimate, forecastEstimate, payrollTaxReconciliation, payrollTaxReconciliationActual, recordSelection, reconciledYtdSummariesForecast, isLoading: taxEstimateLoading, taxYearContext, reconciledYtdSummaries, ytdMirrorAmounts, uncountedRetirementRecords, inputsFailed: estimateInputsFailed, retryInputs: retryEstimateInputs } = useTaxEstimate({ taxYear: taxYearNum });
  // No estimate is shown for a year whose federal rules are not in the app.
  const actualEstimate = taxYearContext.rulesSupported ? yearActualEstimate : null;
  const settingsQ = useTaxSettings();
  const { data: taxSettings } = settingsQ;
  const quarterInputBase = useQuarterRecommendationInput({ taxYear: taxYearNum });
  const quarterStatesQ = useQuarterDashboardState();
  const { data: quarterStates } = quarterStatesQ;

  // ── Readiness (same rule as the tax pages) ───────────────────────────────
  // A request that failed is not "no records": a failed payment request must
  // never print as $0 paid. Each report is shown and exported only when every
  // record it reads has loaded successfully.
  const plQueries = [txQ, incQ, histQ, allMilQ, allHoQ];
  const taxQueries = [...plQueries, piQ, invQ, stkQ, retQ, payQ, savQ, repMilQ, hsaQ, hoQ, settingsQ, quarterStatesQ];
  const plReadiness = resolveInputReadiness(plQueries, { failed: companiesLoadFailed });
  const taxReadiness = resolveInputReadiness(taxQueries, {
    failed: companiesLoadFailed || !!estimateInputsFailed || quarterInputBase.inputsFailed,
    loading: taxEstimateLoading || quarterInputBase.isLoading,
  });
  const plExportReady = plReadiness.status === "ready";
  const taxExportReady = taxReadiness.status === "ready";
  const retryReportInputs = () => {
    for (const q of taxQueries) if (q.isError) void q.refetch();
    retryEstimateInputs?.();
    quarterInputBase.retryInputs?.();
    if (companiesLoadFailed) void reloadCompanies();
  };


  // Merge-lineage mappings confirmed in Link Review (same keys the tax estimate reads).
  const { data: lineageRows } = useLineageConfirmationsQuery();
  const { confirmedGroupIds: lineageConfirmations } = useMemo(() => parseLineageConfirmations(lineageRows), [lineageRows]);

  // Records follow their saved company id, so a renamed company keeps its history.
  const companyResolver = useMemo(() => buildReportCompanyResolver(companies as any[]), [companies]);

  // One recorded-actuals dataset for the summary, worksheets, PDF and CSV.
  const dataset = useMemo(
    () =>
      buildReportsDataset({
        taxYear: taxYearNum,
        cutoff,
        companyFilter: taxCompany,
        transactions,
        transactionHistory,
        incomeEntries,
        lineageConfirmedGroupIds: lineageConfirmations,
        companies,
        mileageEntries: reportMileage,
        homeOfficeDeductions,
        ytdMirrorAmounts,
        ytdSummaries: reconciledYtdSummaries,
      }),
    [taxYearNum, cutoff, taxCompany, transactions, transactionHistory, incomeEntries, lineageConfirmations, companies, reportMileage, homeOfficeDeductions, ytdMirrorAmounts, reconciledYtdSummaries],
  );
  /** Active transactions with the confirmed gross applied (in memory only). */
  const reportTransactions = dataset.lineageTransactions as typeof transactions;

  // P&L state
  const [plCompany, setPlCompany] = useState("all");
  const [quickRange, setQuickRange] = useState<QuickRange>("ytd");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");

  const dateRange = useMemo(() => {
    if (quickRange === "custom") return { from: customFrom, to: customTo };
    return getDateRange(quickRange);
  }, [quickRange, customFrom, customTo]);

  // ──── P&L Computation — selected range drives transactions, mileage and home office ────
  const plData = useMemo(
    () =>
      buildProfitLoss({
        transactions: reportTransactions,
        companies,
        company: plCompany,
        from: dateRange.from,
        to: dateRange.to,
        mileageEntries: allMileage,
        homeOfficeDeductions: allHomeOffice,
      }),
    [reportTransactions, companies, plCompany, dateRange, allMileage, allHomeOffice],
  );

  // ──── Recorded retirement contributions (payroll + standalone, counted once) ────
  const retirement = useMemo(
    () =>
      buildReportsRetirement({
        taxYear: taxYearNum,
        cutoff,
        companyFilter: taxCompany,
        companies,
        paychecks: [...personalEntries, ...dataset.enrichmentEntries],
        contributions: retirementContribs,
        closurePeriods: closureLookup.periods,
        ytdSummaries: reconciledYtdSummaries,
        uncountedRecords: uncountedRetirementRecords,
      }),
    [taxYearNum, cutoff, taxCompany, companies, personalEntries, dataset.enrichmentEntries, retirementContribs, closureLookup.periods, reconciledYtdSummaries, uncountedRetirementRecords],
  );

  // ──── Annual Tax Summary — business figures come only from the dataset ────
  const sched = dataset.scheduleC;
  const k1Active = dataset.k1Active;

  // ──── Income Summary (Section 1) ────
  // Arranges the canonical Personal Income classification and the canonical
  // investment position into report rows — no independent income math here.
  const incomeFull = useMemo(
    () =>
      buildReportsIncomeSummary({
        taxYear: taxYearNum,
        cutoff,
        companyFilter: taxCompany,
        // Ledger rows only: the summaries are passed below, so they count once.
        transactions: dataset.eligibleTransactions.filter((t) => !isYtdSummaryReportRow(t)),
        transactionsPrefiltered: true,
        personalEntries,
        investmentEntries,
        stockTransactions,
        companies,
        filingStatus: taxSettings?.filingStatus,
        carryforward: carryforwardForYear(taxSettings, taxYearNum),
        confirmedDuplicateKeys: investmentDuplicateKeys,
        // Canonical reconciled year-to-date income (same amounts as the estimate).
        ytdSummaries: reconciledYtdSummaries,
        ytdMirrorAmounts,
      }),
    [reconciledYtdSummaries, ytdMirrorAmounts, dataset.eligibleTransactions, personalEntries, investmentEntries, stockTransactions, investmentDuplicateKeys, taxSettings, taxYearNum, cutoff, taxCompany, companies],
  );
  const incomeSummary = useMemo(() => {
    const { investmentPosition: _position, ...rows } = incomeFull;
    return rows;
  }, [incomeFull]);

  // ──── Investment detail — straight from the canonical investment position ────
  const investments = useMemo(() => {
    const p = incomeFull.investmentPosition;
    return {
      shortTerm: p.shortTermRealized,
      longTerm: p.longTermRealized,
      interest: incomeFull.interest,
      dividends: incomeFull.dividend,
      qualifiedDividends: p.qualifiedDividends,
      capitalLossDeduction: p.capitalLossDeduction,
      capitalLossCarryforward: p.capitalLossCarryforward,
      warnings: p.ambiguities.map((a) => a.message),
    };
  }, [incomeFull]);

  // ──── Owner-level adjustments (Section 3) ────
  const deductions = useMemo(() => {
    // HSA rows are already limited to the selected tax year; future-dated rows are not recorded yet.
    const hsaRowsForYear = hsaRows.filter((r) => String(r.contribution_date) <= today);
    const hsaSummary = computeHsaContributionSummary({
      taxYear: taxYearNum,
      coverage: (taxSettings?.hsaCoverageType as "individual" | "family") || "individual",
      catchUpEligible: !!taxSettings?.hsaAge55Catchup,
      coveragePeriods: taxSettings?.hsaCoveragePeriods,
      contributions: hsaRowsForYear.map((r) => ({
        amount: Number(r.amount) || 0,
        source_type: r.source_type,
        contribution_type: (r as any).contribution_type,
      })),
    });
    // Self-employed health insurance: recorded on 1099 / K-1 income only.
    const selfEmployedHealth = sumOwnerHealthcareDeduction(dataset.enrichmentEntries as any[]);
    // Payroll premiums are already out of W-2 wages — informational.
    const payrollHealthPremiums = personalEntries
      .filter((e: any) => e.include_in_tax_estimate !== false && !isAwaitingActualReview(e) && inReportPeriod(e.income_date, taxYearNum, cutoff))
      .filter((e: any) => companyResolver.matches(e, taxCompany))
      .reduce((s, e) => s + Number((e as any).healthcare_deduction || 0), 0);
    // Standalone employee plan contributions come from the same deduplicated
    // records as the retirement section: paycheck-linked mirrors are excluded,
    // possible duplicates stay as review items. They are recorded amounts, not
    // established deductions, so they are never added to the total below.
    const retirement401k = retirement.standaloneEmployee.recorded;
    const retirementScheduleDerived = retirement.standaloneEmployee.scheduleDerived;
    const retirementReview = retirement.standaloneEmployee.possibleDuplicate;
    return {
      hsa: hsaSummary.total,
      hsaEmployeePayroll: hsaSummary.payrollEmployee,
      hsaEmployer: hsaSummary.employer,
      hsaIndividual: hsaSummary.individual,
      hsaDeductible: hsaSummary.deductibleTotal,
      hsaExcess: hsaSummary.excess,
      hsaLimit: hsaSummary.applicableLimit,
      healthcare: selfEmployedHealth,
      payrollHealthPremiums,
      // Already inside business expenses — shown for reference, never added again.
      mileage: sched.mileage + k1Active.mileage,
      homeOffice: sched.homeOffice + k1Active.homeOffice,
      retirement401k,
      retirementScheduleDerived,
      retirementReview,
      ownerLevelTotal: hsaSummary.deductibleTotal + selfEmployedHealth,
    };
  }, [hsaRows, today, personalEntries, dataset.enrichmentEntries, sched, k1Active, retirement.standaloneEmployee, taxYearNum, cutoff, taxCompany, companyResolver, taxSettings?.hsaCoverageType, taxSettings?.hsaAge55Catchup, taxSettings?.hsaCoveragePeriods]);

  // Recorded estimated payments: one rule (applied tax year + reporting cutoff)
  // for the annual total and the quarterly rows. Withholding is never included.
  // Payments use their own cutoff (today), separate from the income cutoff: a
  // January payment applied to last year's Q4 is dated after that year's
  // Dec 31 income cutoff and must still be counted once, in that year.
  const recordedPayments = useMemo(() => buildRecordedEstimatedPayments(taxPayments as any[], taxYearNum, paymentReportCutoff(today)), [taxPayments, taxYearNum, today]);

  // Shared reserve calculation for the year (also read by the developer snapshot).
  const taxReserves = useMemo(() => buildReportsTaxReserves(quarterInputBase, taxYearNum, cutoff, paymentReportCutoff(today)), [quarterInputBase, taxYearNum, cutoff, today]);

  // ──── Tax Summary (Section 4) ────
  // Liability, actual credits and saved reserves are three different things.
  const taxSummary = useMemo(() => {
    // Recorded activity only: the Actual Only estimate, never the Planner forecast.
    const est = actualEstimate;
    const paymentsMade = recordedPayments.total;
    // Shared reserve calculation (same selection and funding rule as the quarterly tracker).
    const reserves = taxReserves;
    return buildReportsTaxSummary({
      // Engine outputs as they are: the summary adds no tax calculation of its own.
      estimate: est,
      paymentsMade,
      paymentsByJurisdiction: recordedPayments.byJurisdiction,
      reserveSaved: reserves.gross,
      reserveAvailable: reserves.available,
    });
  }, [actualEstimate, taxReserves, recordedPayments]);

  // ──── Quarterly (Section 5) ────
  const quarterly = useMemo(() => {
    const paidIn = (q: number) => recordedPayments.byQuarter[`Q${q}` as "Q1" | "Q2" | "Q3" | "Q4"] as number | undefined;
    if (!actualEstimate) {
      // No estimate for this year: payments applied to each quarter only.
      return [1, 2, 3, 4].map((q) => ({
        quarter: `Q${q}` as "Q1" | "Q2" | "Q3" | "Q4",
        recommended: undefined as number | undefined,
        paid: paidIn(q),
        federalWithheld: undefined as number | undefined,
        remaining: undefined as number | undefined,
      }));
    }
    return [1, 2, 3, 4].map((q) => {
      const rec = buildQuarterRecommendation({
        year: taxYearNum,
        quarter: q as 1 | 2 | 3 | 4,
        annualTaxLiability: quarterInputBase.annualTaxLiability,
        annualExcessSocialSecurityCredit: quarterInputBase.annualExcessSocialSecurityCredit,
        annualStateTaxLiability: quarterInputBase.annualStateTaxLiability,
        quarterMethod: quarterInputBase.quarterMethod,
        incomeEntries: quarterInputBase.incomeEntries,
        personalEntries: quarterInputBase.personalEntries,
        transactions: quarterInputBase.transactions,
        weightTransactions: quarterInputBase.weightTransactions,
        weightPersonalEntries: quarterInputBase.weightPersonalEntries,
        investmentEntries: quarterInputBase.investmentEntries,
        projectedPaychecks: quarterInputBase.projectedPaychecks,
        payments: quarterInputBase.payments,
        paymentCutoff: quarterInputBase.paymentCutoff,
        manualSavings: quarterInputBase.manualSavings,
        // A closed quarter keeps its saved target where one exists.
        frozenQuarterTarget: findQuarterState(quarterStates, taxYearNum, q)?.frozen_quarter_target ?? null,
      });
      return {
        quarter: `Q${q}` as "Q1" | "Q2" | "Q3" | "Q4",
        recommended: rec.projectedAdditionalPayment as number | undefined,
        scheduledFederalWithheld: rec.scheduledFederalWithholding,
        // Estimated payments only. Payroll withholding is shown in its own column.
        paid: paidIn(q),
        federalWithheld: rec.paidFromWithholding as number | undefined,
        remaining: rec.recommendedPaymentToMake as number | undefined,
      };
    });
  }, [taxYearNum, actualEstimate, quarterInputBase, recordedPayments, quarterStates]);

  // Disclosures shown identically in the preview, PDF and CSV.
  const taxDisclosures = useMemo(() => [
    ...(recordedPayments.byJurisdiction.unknown > 0 ? [unclassifiedPaymentsNote(recordedPayments.byJurisdiction.unknown, recordedPayments.byJurisdiction.unknownCount)] : []),
    ...(recordedPayments.unassignedQuarter > 0 ? [`${fmt(recordedPayments.unassignedQuarter)} of recorded estimated payments has no quarter assigned; it is in the annual total but not in a quarter row.`] : []),
    ...((taxSummary.stateWithholdingNotCredited ?? 0) > 0 ? [`${fmt(taxSummary.stateWithholdingNotCredited!)} of state withholding exceeds the state tax it applies to and is not credited against other state or federal tax.`] : []),
    ...(taxCompany !== "all" ? [HOUSEHOLD_ESTIMATE_NOTE(taxCompany)] : []),
  ], [recordedPayments, taxSummary.stateWithholdingNotCredited, taxCompany]);

  // ──── Shared Export Payload (CSV + PDF + QA preview) ────
  // Reuses the exact same computed objects already shown on the page so we
  // never recompute totals for exports.
  const exportPayload = useMemo(() => {
    const companyLabel = taxCompany === "all" ? "All Companies" : taxCompany;
    const est = actualEstimate;
    const reportNotes = [
      ...dataset.notes,
      ...(taxSummary.available ? [] : [`No in-app tax estimate exists for ${taxYear}: liability and withholding are shown as not available, not as $0.`]),
      ...taxDisclosures,
      ...investments.warnings,
    ];
    return {
      taxYear,
      companyLabel,
      filingStatus: taxSettings?.filingStatus,
      taxableIncome: est?.taxableIncome,
      /** Percent units, exactly as the tax engine emits them. */
      effectiveRatePercent: est?.effectiveRate,
      income: incomeSummary,
      business: sched,
      k1Business: k1Active,
      deductions,
      retirement,
      tax: taxSummary,
      quarters: quarterly,
      investments,
      reportNotes,
      businessEntityRows: dataset.worksheets.map((w) => ({
        entity: w.entity,
        type: w.type,
        income: w.grossReceipts,
        expenses: w.totalExpenses,
        net: w.netProfit,
      })),
      businessWorksheets: dataset.worksheets,
      passiveK1Rows: dataset.passiveK1Rows,
    };
  }, [taxCompany, taxYear, taxYearNum, dataset, sched, k1Active, incomeSummary, deductions, retirement, taxSummary, quarterly, investments, taxSettings, currentYear, actualEstimate, taxDisclosures]);

  function logExportPayload(kind: "csv" | "pdf") {
    if (!import.meta.env.DEV) return;
    // eslint-disable-next-line no-console
    console.info(`[Reports] Export ${kind.toUpperCase()} payload`, {
      taxYear: exportPayload.taxYear,
      company: exportPayload.companyLabel,
      income: exportPayload.income,
      cutoff,
      businessGrossReceipts: exportPayload.business.grossReceipts,
      businessExpenses: exportPayload.business.totalExpenses,
      businessNetProfit: exportPayload.business.netProfit,
      businessEntityRows: exportPayload.businessEntityRows,
      passiveK1Rows: exportPayload.passiveK1Rows,
    });
  }

  // ──── CSV Export (existing logic, reorganized) ────
  function exportPLCSV() {
    if (!plExportReady) return;
    const companyLabel = plCompany === "all" ? "All Companies" : plCompany;
    let csv = `Profit & Loss Report\nCompany,${escapeCsvCell(companyLabel)}\nDate Range,${dateRange.from} to ${dateRange.to}\n\n`;
    csv += `Gross Income,${plData.grossIncome}\nTotal Expenses,${plData.totalExpenses}\nNet Profit/Loss,${plData.netProfit}\n\n`;
    csv += `Category,Amount\n`;
    for (const [cat, amt] of Object.entries(plData.byCategory).sort((a, b) => a[0].localeCompare(b[0]))) {
      if (amt !== 0) csv += `${escapeCsvCell(cat)},${amt}\n`;
    }
    if (plData.expenseCredits > 0) csv += `\nRefunds and corrections netted against expenses,${plData.expenseCredits}\n`;
    if (plData.pendingReview.count > 0) csv += `Automatically converted Planner records awaiting review (not included),${plData.pendingReview.amount}\n`;
    if (plData.refundsNeedingReview.count > 0) csv += `Expense refunds not applied — possible prior-year recoveries (needs review),${plData.refundsNeedingReview.amount}\n`;
    downloadBlob(csv, "profit-loss-report.csv");
  }

  function exportTaxCSV() {
    if (!taxExportReady) return;
    logExportPayload("csv");
    const { companyLabel, income, business, k1Business, deductions: ded, retirement: ret, tax, quarters, investments: inv, reportNotes, businessWorksheets } = exportPayload;
    const na = (n: number | null | undefined) => (n === null || n === undefined ? "Not available" : n);
    const q = (t: string) => escapeCsvCell(t);
    const categoryBlock = (g: (typeof businessWorksheets)[number] | typeof business) => {
      let out = `Category,Recorded,Supported Deductible,Not Deductible (adjustment),Needs Review\n`;
      for (const c of g.categories) {
        if (c.amount <= 0) continue;
        out += `${q(c.label)},${c.amount},${c.deductible},${c.adjustment},${c.review}\n`;
      }
      out += `Total Expenses,${g.totalExpenses},${g.deductibleExpenses},${g.adjustmentExpenses},${g.reviewExpenses}\n`;
      out += `RECORDED VS TAX-ADJUSTED PROFIT (reporting estimate; not applied in the in-app tax estimate)\n`;
      for (const r of g.reconciliation) out += `${q(r.label)},${r.amount}\n`;
      return out + `\n`;
    };
    let csv = `Annual Tax Summary\nCompany,${q(companyLabel)}\nTax Year,${taxYear}\nBasis,Recorded activity only\nPeriod,${taxYear}-01-01 to ${cutoff}\n\n`;
    csv += `INCOME SUMMARY\nW-2 Income,${income.w2}\n1099 Income,${income.income1099}\nK-1 Income (Active),${income.k1Active}\nK-1 Income (Passive),${income.k1Passive}\nK-1 Income (Total),${income.k1}\nInvestment (cap gains),${income.investment}\nInterest Income,${income.interest}\nDividend Income,${income.dividend}\nOrdinary Losses (Personal Income),${-income.ordinaryLosses}\nTotal Gross Income,${income.total}\n\n`;
    csv += `SCHEDULE C (1099 businesses only)\nGross Receipts/Sales,${business.grossReceipts}\n` + categoryBlock(business);
    csv += `ACTIVE K-1 PARTNERSHIPS (not Schedule C)\nActive K-1 Income,${k1Business.grossReceipts}\n` + categoryBlock(k1Business);
    for (const w of businessWorksheets) {
      csv += `WORKSHEET,${q(w.entity)},${q(w.type)}\n${w.kind === "k1_active" ? "Active K-1 Income" : "Gross Receipts/Sales"},${w.grossReceipts}\n` + categoryBlock(w);
    }
    csv += `OWNER-LEVEL ADJUSTMENTS\nHSA Contributions (total),${ded.hsa}\nHSA Deductible,${ded.hsaDeductible}\nHSA Excess,${ded.hsaExcess}\nHSA Annual Limit,${ded.hsaLimit}\nSelf-Employed Health Insurance Recorded,${ded.healthcare}\nOwner-Level Adjustments Recorded (HSA deductible + self-employed health),${ded.ownerLevelTotal}\n`;
    csv += `STANDALONE EMPLOYEE PLAN CONTRIBUTIONS (recorded; deductibility not established; not in the total above; paycheck-linked records excluded)\nDated Records,${ded.retirement401k}\nFrom Recurring Schedules (deposits not confirmed),${ded.retirementScheduleDerived}\nPossible Payroll Duplicates (unresolved review item),${ded.retirementReview}\n`;
    csv += `Standard Mileage (already in business expenses),${ded.mileage}\nHome Office (already in business expenses),${ded.homeOffice}\nPre-Tax Payroll Health Premiums (already excluded from W-2 wages),${ded.payrollHealthPremiums}\n\n`;
    csv += `TAX SUMMARY${taxCompany === "all" ? "" : " (household-wide; not limited to the selected company)"}\nFederal Income Tax Estimate,${na(tax.federal)}\nSelf-Employment Tax Estimate,${na(tax.selfEmployment)}\nNet Investment Income Tax Estimate,${na(tax.niit)}\nState Tax Estimate (before withholding),${na(tax.state)}\nEstimated Tax Liability (before withholding and payments),${na(tax.totalLiability)}\nActual Federal Withholding,${na(tax.federalWithheld)}\nExcess Social Security Credit (several employers),${na(tax.excessSocialSecurityCredit)}\nActual State Withholding,${na(tax.stateWithheld)}\nActual Estimated Tax Payments (federal + state + not classified),${tax.paymentsMade}\nEstimated Payments - Federal,${tax.paymentsFederal}\nEstimated Payments - State,${tax.paymentsState}\nEstimated Payments - Not Classified (not counted as federal or state),${tax.paymentsUnclassified}\nEstimated Remaining Balance After Withholding and Payments,${na(tax.remaining)}\nTax Reserves Recorded,${tax.reserveSaved}\nReserves Already Sent as Estimated Payments,${tax.reserveUsedForPayments}\nTax Reserves Available (set aside; not paid),${tax.reserveAvailable}\nAdditional Funding Needed After Available Reserves,${na(tax.fundingGap)}\n\n`;
    csv += `INVESTMENTS\nShort-Term Realized Gain/Loss,${inv.shortTerm}\nLong-Term Realized Gain/Loss,${inv.longTerm}\nInterest,${inv.interest}\nDividends,${inv.dividends}\nQualified Dividends,${inv.qualifiedDividends}\nCapital-Loss Deduction Used,${inv.capitalLossDeduction}\nEstimated Capital-Loss Carryforward (not saved automatically),${inv.capitalLossCarryforward}\n\n`;
    csv += `RETIREMENT CONTRIBUTIONS RECORDED (payroll and standalone; counted once)\n`;
    if (ret.lines.length === 0) csv += `No retirement contributions recorded for this period\n`;
    else {
      csv += `Owner,Contribution,Tax Treatment,Amount\n`;
      for (const l of ret.lines) csv += `${q(l.earnerLabel)},${q(l.label)},${q(l.treatment)},${l.amount}\n`;
      csv += `Employee Contributions Total,,,${ret.employeeTotal}\nOf Which Pre-Tax (traditional),,,${ret.employeePretaxTotal}\nOf Which Roth (not deducted),,,${ret.employeeRothTotal}\nEmployer Contributions Total,,,${ret.employerTotal}\nIRA Contributions Total,,,${ret.iraTotal}\n`;
      if (ret.reviewTotal > 0) csv += `Needs Review (not in totals),,,${ret.reviewTotal}\n`;
    }
    for (const n of ret.notes) csv += `${q(n)}\n`;
    csv += `\nRECORDED ESTIMATED TAX PAYMENTS BY QUARTER (estimated payments only; payroll withholding shown separately)\nQuarter,Estimated Payments Recorded,Federal Payroll Withholding (not an estimated payment)\n`;
    for (const row of quarters) csv += `${row.quarter},${row.paid ?? "Not available"},${row.federalWithheld ?? "Not available"}\n`;
    csv += `\nPLANNING ESTIMATE ONLY (forecast-based; not a recorded payment or actual activity)\nQuarter,Suggested Payment\n`;
    for (const row of quarters) csv += `${row.quarter},${row.recommended ?? "Not available"}\n`;
    csv += `\nREPORT BASIS AND REVIEW ITEMS\n`;
    for (const n of reportNotes) csv += `${q(n)}\n`;
    downloadBlob(csv, `tax-summary-${taxYear}.csv`);
  }

  function exportTaxPDF() {
    if (!taxExportReady) return;
    // Open the review modal first so users can verify summary values
    // before the file is downloaded. Actual download happens in
    // confirmExportTaxPDF.
    setPdfPreviewOpen(true);
  }

  function confirmExportTaxPDF() {
    if (taxEstimateLoading || !taxExportReady) return;
    logExportPayload("pdf");
    // Appendix uses the same eligible records as every total above.
    const appendixTxs: TransactionRow[] | undefined = includeAppendix ? dataset.appendix : undefined;
    // Always generate against the current exportPayload with a fresh
    // export id + timestamp so no stale blob / URL / filename is reused.
    exportTaxPrepPdf({
      taxYear: exportPayload.taxYear,
      companyLabel: exportPayload.companyLabel,
      filingStatus: exportPayload.filingStatus,
      taxableIncome: exportPayload.taxableIncome,
      effectiveRatePercent: exportPayload.effectiveRatePercent,
      income: exportPayload.income,
      business: exportPayload.business,
      k1Business: exportPayload.k1Business,
      businessEntityRows: exportPayload.businessEntityRows,
      businessWorksheets: exportPayload.businessWorksheets,
      passiveK1Rows: exportPayload.passiveK1Rows,
      deductions: exportPayload.deductions,
      retirement: exportPayload.retirement,
      tax: exportPayload.tax,
      quarters: exportPayload.quarters,
      investments: exportPayload.investments,
      reportNotes: exportPayload.reportNotes,
      includeAppendix,
      transactions: appendixTxs,
      generatedAt: new Date(),
    });
    setPdfPreviewOpen(false);
  }

  // ──── Developer-only: Export for AI Analysis ────
  // Arranges the settled figures above into one anonymized, versioned JSON file.
  const { isDeveloper } = useAccountRole();
  const { user } = useAuth();
  const { data: plannerStreams } = useProjectedStreams();
  // Retirement capacity is the Retirement Planner's own result, never rebuilt here.
  const { retirementRoom, inputQueries: retirementRoomQueries } = useRetirementRoom({
    taxYear: taxYearNum, companies, reconciledYtd: reconciledYtdSummariesForecast, uncountedRetirementRecords,
    dateOfBirth: taxSettings?.dateOfBirth ?? null, filingStatus: taxSettings?.filingStatus ?? null,
  });
  const retirementRoomReadiness = resolveRetirementReadiness(retirementRoomQueries.map(retirementInputState));
  const aiExportBlocked = aiSnapshotBlockReason({ isDeveloper, readiness: taxReadiness.status, refreshing: taxReadiness.refreshing, companyFilter: taxCompany });
  function exportAiSnapshot() {
    if (aiExportBlocked) return;
    const generatedAt = new Date().toISOString();
    const rulesSupported = taxYearContext.rulesSupported;
    const snapshot = buildAiFinancialSnapshot({
      generatedAt,
      taxYear: taxYearNum,
      cutoff,
      yearPosition: taxYearContext.position,
      rulesSupported,
      filingStatus: taxSettings?.filingStatus,
      actualEstimate,
      currentPaceEstimate: rulesSupported ? currentPaceEstimate : null,
      forecastEstimate: rulesSupported ? forecastEstimate : null,
      income: incomeSummary,
      investments,
      dataset,
      deductions,
      retirement,
      taxSummary,
      recordedPayments,
      reserves: taxReserves,
      quarters: quarterly,
      payrollActual: rulesSupported ? payrollTaxReconciliationActual : null,
      payrollForecast: rulesSupported ? payrollTaxReconciliation : null,
      employerIncome: {
        recorded: buildSnapshotEmployerIncome(recordSelection?.actualOnly, reconciledYtdSummaries, companies, false),
        forecast: buildSnapshotEmployerIncome(recordSelection?.actualPlusPlanned, reconciledYtdSummariesForecast, companies, taxYearContext.position !== "past"),
      },
      retirementRoom: retirementRoomReadiness.status === "ready" && !retirementRoomReadiness.refreshing ? retirementRoom : null,
      retirementRoomUnavailableReason: retirementRoomReadiness.failed ? "retirement_planner_inputs_failed_to_load" : "retirement_planner_inputs_still_loading",
      planner: buildSnapshotPlanner(recordSelection?.actualPlusPlanned, plannerStreams, companies, taxYearNum),
      dateOfBirth: taxSettings?.dateOfBirth,
      companyRoles: new Map((companies as any[]).map((c) => [String(c.id), c.employeeRole])),
      companies: (savedCompanies as any[]).map((c) => ({ id: c.id, name: c.name })),
      householdKey: user?.id ?? null,
    });
    downloadBlob(JSON.stringify(snapshot, null, 2), aiSnapshotFilename(taxYearNum, generatedAt), "application/json");
  }

  function downloadBlob(content: string, filename: string, type = "text/csv") {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // One option per company (current name); a saved name is listed only when it matches no company.
  const companyNames = useMemo(() => companyResolver.options(transactions), [companyResolver, transactions]);

  // Every year that has any saved record — not only business transactions.
  const years = useMemo(() => {
    const yrs = new Set<string>([String(currentYear), taxYear]);
    const add = (d: unknown) => {
      const y = String(d ?? "").slice(0, 4);
      if (/^(19|20)\d\d$/.test(y)) yrs.add(y);
    };
    transactions.forEach((t) => add(t.transaction_date));
    incomeEntries.forEach((e) => add(e.income_date));
    personalEntries.forEach((e) => add(e.income_date));
    investmentEntries.forEach((e: any) => add(e.entry_date));
    stockTransactions.forEach((e: any) => add(e.sale_date));
    taxPayments.forEach((p) => add(p.applied_tax_year ?? p.payment_date));
    taxSavings.forEach((e) => add(e.savings_date));
    retirementContribs.forEach((c) => add(c.contribution_date || c.start_date));
    return [...yrs].sort().reverse();
  }, [transactions, incomeEntries, personalEntries, investmentEntries, stockTransactions, taxPayments, taxSavings, retirementContribs, currentYear, taxYear]);

  const fmtNA = (n: number | null | undefined) => (n === null || n === undefined ? "Not available" : fmt(n));

  // ── Small UI helpers ──
  const SummaryCard = ({
    label,
    value,
    accent,
  }: {
    label: string;
    value: string;
    accent?: "primary" | "success" | "destructive" | "muted";
  }) => {
    const color =
      accent === "success"
        ? "text-emerald-600 dark:text-emerald-400"
        : accent === "destructive"
          ? "text-destructive"
          : accent === "primary"
            ? "text-primary"
            : "text-foreground";
    return (
      <div className="rounded-xl border border-border bg-card p-4">
        <p className="text-xs text-muted-foreground mb-1">{label}</p>
        <p className={`text-lg font-semibold tabular-nums ${color}`}>{value}</p>
      </div>
    );
  };

  const CategoryLine = ({
    row,
    dimZero,
  }: {
    row: { label: string; amount: number; adjustment?: number; review?: number; note?: string };
    dimZero?: boolean;
  }) => (
    <div className={`px-4 py-1.5 ${dimZero && row.amount === 0 ? "opacity-50" : ""}`}>
      <div className="flex justify-between gap-3">
        <span className="text-sm">{row.label}</span>
        <span className="text-sm tabular-nums">{row.amount > 0 ? fmt(row.amount) : "—"}</span>
      </div>
      {(row.adjustment ?? 0) > 0 && (
        <p className="text-[11px] text-muted-foreground mt-0.5">
          {fmt(row.adjustment!)} not deductible. {row.note}
        </p>
      )}
      {(row.review ?? 0) > 0 && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5">
          {fmt(row.review!)} needs accountant review. {row.note}
        </p>
      )}
    </div>
  );

  /** Recorded vs tax-adjusted profit — shown only when the two differ or review items exist. */
  const Reconciliation = ({ group }: { group: { adjustmentExpenses: number; reviewExpenses: number; reconciliation: Array<{ key: string; label: string; amount: number; emphasis?: boolean }> } }) =>
    group.adjustmentExpenses > 0 || group.reviewExpenses > 0 ? (
      <div className="rounded-lg border border-border bg-muted/20 px-4 py-3" data-testid="profit-reconciliation">
        <p className="text-xs font-semibold text-foreground mb-1">Recorded vs. tax-adjusted profit</p>
        {group.reconciliation.map((r) => (
          <div key={r.key} className="flex justify-between gap-3 py-1">
            <span className={`text-xs ${r.emphasis ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{r.label}</span>
            <span className={`text-xs tabular-nums ${r.emphasis ? "font-semibold" : ""}`}>{fmt(r.amount)}</span>
          </div>
        ))}
        <p className="text-[11px] text-muted-foreground mt-1">
          Reporting estimate only. The in-app tax estimate still uses recorded profit and does not apply these adjustments. Review amounts are not assumed deductible.
        </p>
      </div>
    ) : null;

  const SectionCard = ({
    title,
    subtitle,
    children,
  }: {
    title: string;
    subtitle?: string;
    children: React.ReactNode;
  }) => (
    <section className="rounded-xl border border-border bg-card overflow-hidden">
      <div className="px-5 py-3 border-b border-border bg-muted/30">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {subtitle && <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );

  const KVRow = ({
    label,
    value,
    bold,
    accent,
  }: {
    label: string;
    value: string;
    bold?: boolean;
    accent?: "success" | "destructive" | "muted";
  }) => {
    const color =
      accent === "success"
        ? "text-emerald-600 dark:text-emerald-400"
        : accent === "destructive"
          ? "text-destructive"
          : accent === "muted"
            ? "text-muted-foreground"
            : "text-foreground";
    return (
      <div className="flex justify-between py-2 border-b border-border last:border-0">
        <span className={`text-sm ${bold ? "font-semibold" : ""} text-foreground`}>{label}</span>
        <span className={`text-sm tabular-nums ${bold ? "font-bold" : ""} ${color}`}>{value}</span>
      </div>
    );
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <h1 className="text-xl font-semibold text-foreground">Reports</h1>

      <Tabs defaultValue="pnl" className="space-y-4">
        <TabsList className="max-w-full justify-start overflow-x-auto overflow-y-hidden">
          <TabsTrigger value="pnl" className="gap-1.5">
            <FileText className="h-3.5 w-3.5" /> Profit & Loss
          </TabsTrigger>
          <TabsTrigger value="tax" className="gap-1.5">
            <Building2 className="h-3.5 w-3.5" /> Annual Tax Summary
          </TabsTrigger>
        </TabsList>

        {/* ══════════ PROFIT & LOSS ══════════ */}
        <TabsContent value="pnl" className="space-y-4">
          {/* Filters */}
          <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-end">
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Company</label>
              <Select value={plCompany} onValueChange={setPlCompany}>
                <SelectTrigger className="w-[180px] h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Companies</SelectItem>
                  {companyNames.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Period</label>
              <div className="flex gap-1 rounded-lg border border-border p-0.5 bg-muted/30">
                {([
                  ["this_month", "This Month"],
                  ["last_month", "Last Month"],
                  ["qtd", "QTD"],
                  ["ytd", "YTD"],
                  ["custom", "Custom"],
                ] as const).map(([val, label]) => (
                  <button
                    key={val}
                    onClick={() => setQuickRange(val)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                      quickRange === val ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {quickRange === "custom" && (
              <div className="flex gap-2 items-center">
                <DateField value={customFrom} onChange={setCustomFrom} className="w-[150px]" />
                <span className="text-xs text-muted-foreground">to</span>
                <DateField value={customTo} onChange={setCustomTo} className="w-[150px]" />
              </div>
            )}
            <Button variant="outline" size="sm" className="gap-1.5 ml-auto" onClick={exportPLCSV} disabled={!plExportReady} data-testid="pl-export-csv">
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
          </div>

          {plReadiness.failed ? (
            <TaxDataUnavailable
              subject="This report"
              detail="Some of your saved records couldn't be loaded, so no totals are shown and the export is turned off."
              onRetry={retryReportInputs}
              testId="reports-pl-unavailable"
            />
          ) : (<>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <SummaryCard label="Gross Income" value={fmt(plData.grossIncome)} />
            <SummaryCard label="Total Expenses" value={fmt(plData.totalExpenses)} />
            <SummaryCard
              label="Net Profit / Loss"
              value={fmt(plData.netProfit)}
              accent={plData.netProfit >= 0 ? "success" : "destructive"}
            />
          </div>

          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="px-4 py-3 border-b border-border bg-muted/40">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                Expense Breakdown by Category
              </p>
            </div>
            <div className="divide-y divide-border">
              {Object.entries(plData.byCategory)
                .filter(([, amt]) => amt !== 0)
                .sort((a, b) => b[1] - a[1])
                .map(([cat, amt]) => (
                  <div key={cat} className="flex justify-between px-4 py-2.5">
                    <span className="text-sm text-foreground">{cat}</span>
                    <span className="text-sm font-medium text-foreground tabular-nums">{fmt(amt)}</span>
                  </div>
                ))}
              {Object.values(plData.byCategory).every((v) => v === 0) && (
                <div className="px-4 py-8 text-center text-muted-foreground text-sm">No expenses in this period</div>
              )}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Mileage and home office follow the selected period: mileage is counted for each month the period touches, at that month's rate; home office is the annual amount for the tax year.
            {plData.expenseCredits > 0 && <> Refunds and corrections of {fmt(plData.expenseCredits)} are netted against expenses.</>}
            {plData.pendingReview.count > 0 && <> {plData.pendingReview.count} automatically converted Planner {plData.pendingReview.count === 1 ? "record" : "records"} ({fmt(plData.pendingReview.amount)}) awaiting review {plData.pendingReview.count === 1 ? "is" : "are"} not included.</>}
            {plData.refundsNeedingReview.count > 0 && <> {plData.refundsNeedingReview.count} expense {plData.refundsNeedingReview.count === 1 ? "refund" : "refunds"} ({fmt(plData.refundsNeedingReview.amount)}) larger than the same-year expenses in that category {plData.refundsNeedingReview.count === 1 ? "is" : "are"} not applied and {plData.refundsNeedingReview.count === 1 ? "needs" : "need"} review.</>}
          </p>
          </>)}
        </TabsContent>

        {/* ══════════ ANNUAL TAX SUMMARY ══════════ */}
        <TabsContent value="tax" className="space-y-5">
          {/* Filters + Export dropdown */}
          <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-end">
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Company</label>
              <Select value={taxCompany} onValueChange={setTaxCompany}>
                <SelectTrigger className="w-[180px] h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Companies</SelectItem>
                  {companyNames.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Tax Year</label>
              <Select value={taxYear} onValueChange={setTaxYear}>
                <SelectTrigger className="w-[100px] h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {years.map((y) => <SelectItem key={y} value={y}>{y}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="gap-1.5 ml-auto" disabled={!taxExportReady} data-testid="tax-export-menu">
                  <Download className="h-3.5 w-3.5" /> Export <ChevronDown className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel className="text-xs">Export Format</DropdownMenuLabel>
                <DropdownMenuItem onClick={exportTaxCSV}>
                  <FileText className="h-3.5 w-3.5 mr-2" /> CSV Export
                </DropdownMenuItem>
                <DropdownMenuItem onClick={exportTaxPDF}>
                  <FileText className="h-3.5 w-3.5 mr-2" /> Tax Prep PDF
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuCheckboxItem
                  checked={includeAppendix}
                  onCheckedChange={(v) => setIncludeAppendix(!!v)}
                  onSelect={(e) => e.preventDefault()}
                >
                  Include detailed transaction appendix
                </DropdownMenuCheckboxItem>
                {isDeveloper && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel className="text-xs">Developer</DropdownMenuLabel>
                    <DropdownMenuItem onClick={exportAiSnapshot} disabled={!!aiExportBlocked} data-testid="export-ai-snapshot">
                      <FileText className="h-3.5 w-3.5 mr-2" /> Export for AI Analysis
                    </DropdownMenuItem>
                    {aiExportBlocked && <p className="px-2 pb-1.5 text-[11px] text-muted-foreground">{aiExportBlocked}</p>}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {taxReadiness.failed ? (
            <TaxDataUnavailable
              subject="This report"
              detail="Some of your saved records, such as tax payments, couldn't be loaded. No amounts are shown and exports are turned off, so a failed load never appears as $0."
              onRetry={retryReportInputs}
              testId="reports-tax-unavailable"
            />
          ) : (<>
          {/* Top-level summary cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <SummaryCard label="Total Gross Income" value={fmt(incomeSummary.total)} accent="primary" />
            <SummaryCard label="Schedule C Net Profit" value={fmt(sched.netProfit)} accent={sched.netProfit >= 0 ? "success" : "destructive"} />
            <SummaryCard label="Estimated Tax Liability" value={fmtNA(taxSummary.totalLiability)} />
            <SummaryCard label="Remaining After Payments" value={fmtNA(taxSummary.remaining)} accent={(taxSummary.remaining ?? 0) > 0 ? "destructive" : "success"} />
          </div>
          <p className="text-xs text-muted-foreground" data-testid="report-basis">
            Recorded activity only, {taxYear}-01-01 through {cutoff}. Planned income and expenses are not included.
            {dataset.pendingReview.count > 0 && (
              <> {dataset.pendingReview.count} automatically converted {dataset.pendingReview.count === 1 ? "record" : "records"} ({fmt(dataset.pendingReview.amount)}) awaiting review {dataset.pendingReview.count === 1 ? "is" : "are"} left out until confirmed.</>
            )}
          </p>

          {/* Section 1 — Income Summary */}
          <SectionCard title="1. Income Summary" subtitle={`Recorded income for ${taxYear}`}>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8">
              <KVRow label="W-2 Income" value={fmt(incomeSummary.w2)} />
              <KVRow label="1099 Income" value={fmt(incomeSummary.income1099)} />
              <KVRow label="K-1 Income (Active)" value={fmt(incomeSummary.k1Active)} />
              <KVRow label="K-1 Income (Passive)" value={fmt(incomeSummary.k1Passive)} />
              <KVRow label="Investment Income (capital gains)" value={fmt(incomeSummary.investment)} />
              <KVRow label="Interest Income" value={fmt(incomeSummary.interest)} />
              <KVRow label="Dividend Income" value={fmt(incomeSummary.dividend)} />
              {incomeSummary.ordinaryLosses > 0 && (
                <KVRow label="Ordinary Losses (Personal Income)" value={fmt(-incomeSummary.ordinaryLosses)} />
              )}
            </div>
            <div className="mt-3 pt-3 border-t border-border flex justify-between">
              <span className="text-sm font-semibold text-foreground">Total Gross Income</span>
              <span className="text-base font-bold text-primary tabular-nums">{fmt(incomeSummary.total)}</span>
            </div>
          </SectionCard>

          {/* Section 2 — Business Summary (Schedule C, collapsible) */}
          <SectionCard title="2. Business Summary" subtitle="Schedule C (1099) businesses only — active K-1 partnerships are listed separately below">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
              <SummaryCard label="Gross Receipts" value={fmt(sched.grossReceipts)} />
              <SummaryCard label="Total Expenses" value={fmt(sched.totalExpenses)} />
              <SummaryCard
                label="Net Profit / Loss"
                value={fmt(sched.netProfit)}
                accent={sched.netProfit >= 0 ? "success" : "destructive"}
              />
            </div>
            <div className="mb-3"><Reconciliation group={sched} /></div>
            <Collapsible open={scheduleCOpen} onOpenChange={setScheduleCOpen}>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="gap-1.5 text-xs">
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${scheduleCOpen ? "rotate-180" : ""}`}
                  />
                  {scheduleCOpen ? "Hide" : "Show"} Schedule C Worksheet
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-3">
                <div className="rounded-lg border border-border overflow-hidden">
                  <div className="px-4 py-2 bg-muted/30 border-b border-border">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Part I — Income
                    </p>
                  </div>
                  <div className="divide-y divide-border">
                    <div className="flex justify-between px-4 py-2">
                      <span className="text-sm">1. Gross receipts or sales</span>
                      <span className="text-sm font-semibold tabular-nums">{fmt(sched.grossReceipts)}</span>
                    </div>
                  </div>
                  <div className="px-4 py-2 bg-muted/30 border-y border-border">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Part II — Expenses
                    </p>
                  </div>
                  <div className="divide-y divide-border">
                    {sched.categories.map((c) => (
                      <CategoryLine key={c.id} row={c} dimZero />
                    ))}
                  </div>
                  <div className="divide-y divide-border border-t border-border bg-muted/10">
                    <div className="flex justify-between px-4 py-2">
                      <span className="text-sm font-semibold">Total Expenses</span>
                      <span className="text-sm font-bold tabular-nums">{fmt(sched.totalExpenses)}</span>
                    </div>
                    <div className="flex justify-between px-4 py-2.5">
                      <span className="text-sm font-bold">Net Profit / Loss</span>
                      <span
                        className={`text-base font-bold tabular-nums ${
                          sched.netProfit >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"
                        }`}
                      >
                        {fmt(sched.netProfit)}
                      </span>
                    </div>
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </SectionCard>

          {/* Section 2b — Business Worksheets by Entity */}
          {exportPayload.businessWorksheets.length > 0 && (
            <SectionCard
              title="2b. Business Worksheets by Entity"
              subtitle="One worksheet per business. Schedule C and active K-1 are kept separate; mileage and home office appear once, inside expenses."
            >
              <div className="space-y-4">
                {exportPayload.businessWorksheets.map((w) => {
                  const isK1 = (w.type || "").toLowerCase().includes("k-1");
                  return (
                    <div key={w.entity} className="rounded-lg border border-border overflow-hidden">
                      <div className="px-4 py-2.5 bg-muted/40 border-b border-border flex items-center justify-between flex-wrap gap-2">
                        <div>
                          <p className="text-sm font-semibold text-foreground">{w.entity}</p>
                          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">
                            {isK1 ? "Active K-1 Expense Summary" : "Schedule C Worksheet"} · {w.type}
                          </p>
                        </div>
                        <div className="flex gap-4 text-xs">
                          <span className="text-muted-foreground">
                            {isK1 ? "K-1 Income" : "Gross Receipts"}:{" "}
                            <span className="font-semibold text-foreground tabular-nums">{fmt(w.grossReceipts)}</span>
                          </span>
                          <span className="text-muted-foreground">
                            Net:{" "}
                            <span
                              className={`font-semibold tabular-nums ${
                                w.netProfit >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"
                              }`}
                            >
                              {fmt(w.netProfit)}
                            </span>
                          </span>
                        </div>
                      </div>
                      <div className="divide-y divide-border">
                        {w.categories.filter((c) => c.amount > 0).length === 0 ? (
                          <div className="px-4 py-3 text-xs text-muted-foreground">
                            No expenses recorded for this entity in {taxYear}.
                          </div>
                        ) : (
                          w.categories
                            .filter((c) => c.amount > 0)
                            .map((c) => <CategoryLine key={c.label} row={c} />)
                        )}
                      </div>
                      <div className="divide-y divide-border border-t border-border bg-muted/10">
                        <div className="flex justify-between px-4 py-2">
                          <span className="text-sm font-semibold">Total Expenses</span>
                          <span className="text-sm font-bold tabular-nums">{fmt(w.totalExpenses)}</span>
                        </div>
                        <div className="flex justify-between px-4 py-2.5">
                          <span className="text-sm font-bold">Net Profit / Loss</span>
                          <span
                            className={`text-base font-bold tabular-nums ${
                              w.netProfit >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"
                            }`}
                          >
                            {fmt(w.netProfit)}
                          </span>
                        </div>
                      </div>
                      <div className="p-3 empty:hidden"><Reconciliation group={w} /></div>
                    </div>
                  );
                })}
              </div>
            </SectionCard>
          )}



          {/* Section 2c — Active K-1 (never part of Schedule C) */}
          {(k1Active.grossReceipts !== 0 || k1Active.totalExpenses !== 0) && (
            <SectionCard title="2c. Active K-1 Partnerships" subtitle="Reported separately from Schedule C">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <SummaryCard label="Active K-1 Income" value={fmt(k1Active.grossReceipts)} />
                <SummaryCard label="Recorded Expenses" value={fmt(k1Active.totalExpenses)} />
                <SummaryCard label="Net" value={fmt(k1Active.netProfit)} accent={k1Active.netProfit >= 0 ? "success" : "destructive"} />
              </div>
              <div className="mt-3 empty:hidden"><Reconciliation group={k1Active} /></div>
            </SectionCard>
          )}

          {/* Section 3 — Owner-level adjustments */}
          <SectionCard title="3. Owner-Level Adjustments" subtitle="Claimed on your personal return — separate from business operating expenses">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8">
              <KVRow label="HSA Contributions (total)" value={fmt(deductions.hsa)} />
              <KVRow label="HSA — Employee (payroll)" value={fmt(deductions.hsaEmployeePayroll)} />
              <KVRow label="HSA — Employer contribution" value={fmt(deductions.hsaEmployer)} />
              <KVRow label="HSA — Individual" value={fmt(deductions.hsaIndividual)} />
              <KVRow label={`HSA Deductible (limit ${fmt(deductions.hsaLimit)})`} value={fmt(deductions.hsaDeductible)} />
              {deductions.hsaExcess > 0 && (
                <KVRow label="HSA Excess (non-deductible)" value={fmt(deductions.hsaExcess)} />
              )}
              <KVRow label="Self-Employed Health Insurance Recorded" value={fmt(deductions.healthcare)} />
            </div>
            <div className="mt-3 pt-3 border-t border-border flex justify-between">
              <span className="text-sm font-semibold text-foreground">Owner-Level Adjustments Recorded</span>
              <span className="text-base font-bold text-foreground tabular-nums">{fmt(deductions.ownerLevelTotal)}</span>
            </div>
            <div className="mt-4 rounded-lg bg-muted/30 px-3 py-2" data-testid="owner-level-retirement">
              <p className="text-xs text-muted-foreground mb-1">
                Standalone employee plan contributions (not through payroll) — recorded amounts whose deductibility is not established, so they are not in the total above. Records linked to a paycheck are counted on the paycheck only.
              </p>
              <KVRow label="Dated records" value={fmt(deductions.retirement401k)} accent="muted" />
              {deductions.retirementScheduleDerived > 0 && (
                <KVRow label="From recurring schedules (deposits not confirmed)" value={fmt(deductions.retirementScheduleDerived)} accent="muted" />
              )}
              {deductions.retirementReview > 0 && (
                <KVRow label="Possible payroll duplicates (needs review)" value={fmt(deductions.retirementReview)} accent="muted" />
              )}
            </div>
            <div className="mt-4 rounded-lg bg-muted/30 px-3 py-2">
              <p className="text-xs text-muted-foreground mb-1">
                Shown for reference only — already counted elsewhere, so not added to the total above.
              </p>
              <KVRow label="Standard mileage (in business expenses)" value={fmt(deductions.mileage)} accent="muted" />
              <KVRow label="Home office (in business expenses)" value={fmt(deductions.homeOffice)} accent="muted" />
              <KVRow label="Pre-tax payroll health premiums (already out of W-2 wages)" value={fmt(deductions.payrollHealthPremiums)} accent="muted" />
            </div>
          </SectionCard>

          {/* Section 4 — Tax Summary */}
          <SectionCard title="4. Tax Summary" subtitle="Estimate from recorded activity, actual payments, and money set aside">
            {!taxSummary.available ? (
              <p className="text-sm text-muted-foreground mb-2">
                PaycheckMD does not have the federal tax rules for {taxYear}, so no tax estimate is calculated for it.
                Estimated payments and saved reserves are shown; other amounts are marked not available.
              </p>
            ) : null}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8">
              <KVRow label="Federal Income Tax Estimate" value={fmtNA(taxSummary.federal)} />
              <KVRow label="Self-Employment Tax Estimate" value={fmtNA(taxSummary.selfEmployment)} />
              {(taxSummary.niit ?? 0) > 0 && <KVRow label="Net Investment Income Tax Estimate" value={fmtNA(taxSummary.niit)} />}
              <KVRow label="State Tax Estimate (before withholding)" value={fmtNA(taxSummary.state)} />
              <KVRow label="Estimated Tax Liability (before withholding and payments)" value={fmtNA(taxSummary.totalLiability)} bold />
              <KVRow label="Actual Federal Withholding" value={fmtNA(taxSummary.federalWithheld)} accent="success" />
              {(taxSummary.excessSocialSecurityCredit ?? 0) > 0 && <KVRow label="Excess Social Security Credit (several employers)" value={fmtNA(taxSummary.excessSocialSecurityCredit)} accent="success" />}
              <KVRow label="Actual State Withholding" value={fmtNA(taxSummary.stateWithheld)} accent="success" />
              <KVRow label="Actual Estimated Tax Payments (all recorded)" value={fmt(taxSummary.paymentsMade)} accent="success" />
              <KVRow label="— Federal estimated payments" value={fmt(taxSummary.paymentsFederal)} />
              <KVRow label="— State estimated payments" value={fmt(taxSummary.paymentsState)} />
              {taxSummary.paymentsUnclassified > 0 && <KVRow label="— Not classified (federal or state unknown)" value={fmt(taxSummary.paymentsUnclassified)} />}
              <KVRow label="Estimated Remaining Balance After Payments" value={fmtNA(taxSummary.remaining)} bold accent={(taxSummary.remaining ?? 0) > 0 ? "destructive" : "success"} />
              <KVRow label="Tax Reserves Recorded (set aside for taxes)" value={fmt(taxSummary.reserveSaved)} />
              {taxSummary.reserveUsedForPayments > 0 && <KVRow label="— Already sent as estimated payments" value={fmt(taxSummary.reserveUsedForPayments)} />}
              <KVRow label="Tax Reserves Available (set aside, not paid)" value={fmt(taxSummary.reserveAvailable)} />
              <KVRow label="Additional Funding Needed After Available Reserves" value={fmtNA(taxSummary.fundingGap)} bold accent={(taxSummary.fundingGap ?? 0) > 0 ? "destructive" : "success"} />
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              The remaining balance uses all recorded payments together. Payments not classified as federal or state are shown separately and are not counted as either.
            </p>
          </SectionCard>

          {/* Section 4b — Investments */}
          <SectionCard title="4b. Investment Summary" subtitle="Realized results, income and capital-loss treatment">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8">
              <KVRow label="Short-Term Realized Gain / Loss" value={fmt(investments.shortTerm)} />
              <KVRow label="Long-Term Realized Gain / Loss" value={fmt(investments.longTerm)} />
              <KVRow label="Interest" value={fmt(investments.interest)} />
              <KVRow label="Dividends" value={fmt(investments.dividends)} />
              <KVRow label="Capital-Loss Deduction Used" value={fmt(investments.capitalLossDeduction)} />
              <KVRow label="Estimated Capital-Loss Carryforward" value={fmt(investments.capitalLossCarryforward)} />
            </div>
            {investments.capitalLossCarryforward > 0 && (
              <p className="text-xs text-muted-foreground mt-2">The carryforward is an estimate and is not saved for next year automatically.</p>
            )}
            {investments.warnings.length > 0 && (
              <ul className="mt-3 space-y-1 text-xs text-amber-700 dark:text-amber-400 list-disc pl-4">
                {investments.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            )}
          </SectionCard>

          {/* Review items */}
          {dataset.notes.length > 1 && (
            <SectionCard title="Items for Accountant Review" subtitle="How this report was built and what still needs a decision">
              <ul className="space-y-1 text-xs text-muted-foreground list-disc pl-4" data-testid="report-review-items">
                {dataset.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </SectionCard>
          )}

          {/* Retirement contributions recorded */}
          <SectionCard title="Retirement Contributions Recorded" subtitle={`Payroll and standalone contributions through ${cutoff}, counted once — no projections or unaccepted match estimates`}>
            {retirement.lines.length === 0 ? (
              <p className="text-sm text-muted-foreground">No retirement contributions recorded for this period.</p>
            ) : (
              <div data-testid="report-retirement">
                {retirement.lines.map((l, i) => (
                  <div key={i} className="flex justify-between gap-3 py-2 border-b border-border">
                    <div>
                      <p className="text-sm text-foreground">{l.earnerLabel} — {l.label}</p>
                      <p className="text-[11px] text-muted-foreground">{l.treatment}</p>
                    </div>
                    <span className="text-sm tabular-nums">{fmt(l.amount)}</span>
                  </div>
                ))}
                <KVRow label="Employee contributions" value={fmt(retirement.employeeTotal)} bold />
                {retirement.employeeRothTotal > 0 && <KVRow label="Of which Roth (not deducted)" value={fmt(retirement.employeeRothTotal)} accent="muted" />}
                <KVRow label="Employer contributions" value={fmt(retirement.employerTotal)} bold />
                <KVRow label="IRA contributions" value={fmt(retirement.iraTotal)} bold />
                {retirement.reviewTotal > 0 && <KVRow label="Needs review (not in totals)" value={fmt(retirement.reviewTotal)} accent="muted" />}
              </div>
            )}
            <ul className="mt-3 space-y-1 text-xs text-muted-foreground list-disc pl-4">
              {retirement.notes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
          </SectionCard>

          {/* Section 5 — Quarterly Tax Summary */}
          <SectionCard title="5. Quarterly Estimated Taxes" subtitle="Recorded payments, with a separate forecast-based planning estimate">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-xs text-muted-foreground uppercase tracking-wide">
                    <th className="text-left py-2 font-medium">Quarter</th>
                    <th className="text-right py-2 font-medium normal-case">Estimated payments recorded</th>
                    <th className="text-right py-2 font-medium normal-case">Federal payroll withholding</th>
                    <th className="text-right py-2 font-medium normal-case">Planning estimate*</th>
                  </tr>
                </thead>
                <tbody>
                  {quarterly.map((q) => (
                    <tr key={q.quarter} className="border-b border-border last:border-0">
                      <td className="py-2.5 font-medium text-foreground">{q.quarter}</td>
                      <td className="py-2.5 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                        {q.paid !== undefined ? fmt(q.paid) : "Not available"}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-muted-foreground">
                        {q.federalWithheld !== undefined ? fmt(q.federalWithheld) : "Not available"}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-muted-foreground">
                        {q.recommended !== undefined ? fmt(q.recommended) : "Not available"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              Payroll withholding is shown for reference and is never counted as an estimated payment.
            </p>
            {taxDisclosures.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs text-amber-700 dark:text-amber-400 list-disc pl-4" data-testid="report-tax-disclosures">
                {taxDisclosures.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            )}
            <p className="text-xs text-muted-foreground mt-2">
              *Planning estimate: a suggested payment based on the income forecast, including planned income. It is not a recorded payment and not part of your actual financial activity.
            </p>
          </SectionCard>

          {/* QA — Export Preview (dev only or ?qa=1 / localStorage qa-export-preview=1) */}
          {(import.meta.env.DEV ||
            (typeof window !== "undefined" &&
              (window.localStorage.getItem("qa-export-preview") === "1" ||
                new URLSearchParams(window.location.search).get("qa") === "1"))) && (
            <Collapsible>
              <div className="rounded-lg border border-dashed border-amber-400/60 bg-amber-50/40 dark:bg-amber-950/20">
                <CollapsibleTrigger className="w-full flex items-center justify-between px-4 py-2.5 text-xs font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-100/40 dark:hover:bg-amber-900/20 rounded-t-lg">
                  <span>QA · Export Preview (exact CSV / PDF payload)</span>
                  <ChevronDown className="h-3.5 w-3.5" />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="px-4 py-3 space-y-3 text-xs">
                    <div className="text-muted-foreground">
                      Company: <span className="font-mono">{exportPayload.companyLabel}</span> · Year:{" "}
                      <span className="font-mono">{exportPayload.taxYear}</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1">
                      <KVRow label="W-2 Income" value={fmt(exportPayload.income.w2)} />
                      <KVRow label="1099 Income" value={fmt(exportPayload.income.income1099)} />
                      <KVRow label="Active K-1 Income" value={fmt(exportPayload.income.k1Active ?? 0)} />
                      <KVRow label="Passive K-1 Income" value={fmt(exportPayload.income.k1Passive ?? 0)} />
                      <KVRow label="Total Gross Income" value={fmt(exportPayload.income.total)} bold />
                      <KVRow label="Business Gross Receipts" value={fmt(exportPayload.business.grossReceipts)} />
                      <KVRow label="Business Expenses" value={fmt(exportPayload.business.totalExpenses)} />
                      <KVRow label="Business Net Profit" value={fmt(exportPayload.business.netProfit)} bold />
                    </div>
                    <div>
                      <div className="font-medium mb-1">Business entities (1099 + active K-1)</div>
                      {exportPayload.businessEntityRows.length === 0 ? (
                        <div className="text-muted-foreground">— none —</div>
                      ) : (
                        <table className="w-full text-xs font-mono">
                          <thead className="text-muted-foreground">
                            <tr><th className="text-left">Entity</th><th className="text-right">Income</th><th className="text-right">Expenses</th><th className="text-right">Net</th></tr>
                          </thead>
                          <tbody>
                            {exportPayload.businessEntityRows.map((r) => (
                              <tr key={r.entity}><td>{r.entity}</td><td className="text-right">{fmt(r.income)}</td><td className="text-right">{fmt(r.expenses)}</td><td className="text-right">{fmt(r.net)}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                    <div>
                      <div className="font-medium mb-1">Passive K-1 entities (excluded from business profit)</div>
                      {exportPayload.passiveK1Rows.length === 0 ? (
                        <div className="text-muted-foreground">— none —</div>
                      ) : (
                        <table className="w-full text-xs font-mono">
                          <thead className="text-muted-foreground">
                            <tr><th className="text-left">Entity</th><th className="text-right">Income</th></tr>
                          </thead>
                          <tbody>
                            {exportPayload.passiveK1Rows.map((r) => (
                              <tr key={r.entity}><td>{r.entity}</td><td className="text-right">{fmt(r.income)}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </div>
                </CollapsibleContent>
              </div>
            </Collapsible>
          )}



          <p className="text-xs text-muted-foreground text-center">
            Tax-prep worksheet for reference — not an official IRS form. Use alongside Schedule C and your tax pro when filing.
            {taxSettings?.stateIncomeTaxEnabled === false && (
              <> · State tax not enabled in Tax Profile.</>
            )}
          </p>
          </>)}
        </TabsContent>
      </Tabs>

      {/* Review Tax Prep PDF — preview the Page 1 summary cards before download */}
      <Dialog open={pdfPreviewOpen} onOpenChange={setPdfPreviewOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Review Tax Prep PDF</DialogTitle>
            <DialogDescription>
              These are the summary values that will appear on Page 1 of your Tax Prep PDF.
              Review them before downloading.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {[
              { label: "Tax Year", value: exportPayload.taxYear },
              {
                label: "Filing Status",
                value: exportPayload.filingStatus
                  ? FILING_STATUS_LABEL[exportPayload.filingStatus] ?? exportPayload.filingStatus
                  : "—",
              },
              { label: "Total Gross Income", value: fmt(exportPayload.income.total), emphasis: true },
              {
                label: "Total Taxable Income",
                value:
                  exportPayload.taxableIncome !== undefined
                    ? fmt(exportPayload.taxableIncome)
                    : "—",
              },
              {
                label: "Effective Tax Rate",
                value:
                  exportPayload.effectiveRatePercent !== undefined
                    ? pct(exportPayload.effectiveRatePercent)
                    : "—",
              },
              {
                label: "Estimated Annual Tax Liability",
                value: fmtNA(exportPayload.tax.totalLiability),
                emphasis: true,
              },
              { label: "Actual Withholding", value: fmtNA(exportPayload.tax.withheld) },
              ...((exportPayload.tax.excessSocialSecurityCredit ?? 0) > 0
                ? [{ label: "Excess Social Security Credit", value: fmtNA(exportPayload.tax.excessSocialSecurityCredit) }]
                : []),
              { label: "Estimated Payments Made (federal + state + not classified)", value: fmt(exportPayload.tax.paymentsMade) },
              {
                label: "Remaining Balance After Payments",
                value: fmtNA(exportPayload.tax.remaining),
                emphasis: true,
              },
            ].map((c) => (
              <div
                key={c.label}
                className={`rounded-md border p-3 ${c.emphasis ? "bg-muted/50" : "bg-background"}`}
              >
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  {c.label}
                </div>
                <div className={`mt-1 font-semibold ${c.emphasis ? "text-base" : "text-sm"}`}>
                  {c.value}
                </div>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPdfPreviewOpen(false)}>
              Cancel
            </Button>
            <Button onClick={confirmExportTaxPDF} disabled={taxEstimateLoading || !taxExportReady}>
              <Download className="h-3.5 w-3.5 mr-1.5" />
              {taxEstimateLoading ? "Loading latest data…" : "Download PDF"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
