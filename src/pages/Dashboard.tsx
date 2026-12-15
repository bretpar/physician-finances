import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { InvestmentIncompleteNotice } from "@/components/tax/InvestmentIncompleteNotice";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useTransactions } from "@/hooks/useTransactions";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { useDashboardSummary } from "@/hooks/useDashboardSummary";
import { useIncomeEntries } from "@/hooks/useIncome";
import { usePersonalIncomeEntries } from "@/hooks/usePersonalIncome";
import { useInvestmentIncomeEntries } from "@/hooks/useInvestmentIncome";
import { getTodayLocalDateString } from "@/lib/localDate";
import { useInvestmentPosition } from "@/hooks/useInvestmentPosition";
import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useW4Calculation } from "@/hooks/useW4Calculation";
import { useTaxPayments } from "@/hooks/useTaxPayments";
import { useTaxSavings } from "@/hooks/useTaxSavings";
import { useCompanies } from "@/contexts/CompanyContext";
import { useProjectedStreams, useProjectedBonuses, generateYearScopedProjectedPaychecks, getMonthlyPlannerBreakdown, useStreamOverrides, usePlannerConversions, fsaConfigsByStream, healthcarePretaxByStream } from "@/hooks/useProjectedIncome";
import { employerMatchFormulaByStream } from "@/lib/employerMatchPaycheck";
import QuarterlyTracker from "@/components/dashboard/QuarterlyTracker";
import { usePlaidItems, useSyncTransactions } from "@/hooks/usePlaid";
import DashboardQuarterlyPaymentCallout from "@/components/dashboard/QuarterlyPaymentCallout";
import FinancialScore from "@/components/dashboard/FinancialScore";
import PaycheckConfetti from "@/components/dashboard/PaycheckConfetti";
import IncomeModeToggle from "@/components/dashboard/IncomeModeToggle";
import AnnualIncomeHero from "@/components/dashboard/AnnualIncomeHero";
import IncomeBreakdownCards from "@/components/dashboard/IncomeBreakdownCards";
import MonthlyIncomeCard, { type MonthBreakdown } from "@/components/dashboard/MonthlyIncomeCard";
import DashboardSkeleton from "@/components/dashboard/DashboardSkeleton";


import { buildQuarterRecommendation } from "@/lib/quarterRecommendation";
import { getCurrentQuarter } from "@/lib/quarters";
import { useQuarterRecommendationInput } from "@/hooks/useQuarterRecommendationInput";
import TaxDataUnavailable from "@/components/tax/TaxDataUnavailable";
import UnclassifiedPaymentsNote from "@/components/tax/UnclassifiedPaymentsNote";
import UnresolvedPaychecksNote from "@/components/tax/UnresolvedPaychecksNote";
import UnconfirmedPayrollNote from "@/components/tax/UnconfirmedPayrollNote";
import { isPersonalIncomeReportable } from "@/lib/personalIncomeReportability";
import { isProvisionalPayroll } from "@/lib/payrollConfirmation";
import { normalizeFilingType } from "@/lib/filingTypes";
import { parseLocalDate } from "@/lib/localDate";

import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { computeBusinessSummary } from "@/lib/businessSummary";
import { useHomeOfficeDeductions } from "@/hooks/useHomeOfficeDeductions";
import { getIncludedHomeOfficeTotal } from "@/lib/homeOfficeDeduction";
import { buildIncomeClassifier } from "@/lib/incomeTransactionClassification";

const fmtWhole = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
import { getSelectedWithholdingProfileRate } from "@/lib/savingsRateSelection";
import { getCanonicalBucketRatePct } from "@/lib/canonicalEventRecommendation";
import { deriveUserTypeFromIncomeStreams } from "@/lib/entitlements";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";
import { Button } from "@/components/ui/button";
import { AnnualSetupInvitation } from "@/components/annual-setup/AnnualSetupEntryPoints";
import { selectW4SummaryPresentation } from "@/lib/w4SummaryPresentation";

import { useMileageYTD, getIrsMileageRate } from "@/hooks/useMileage";
import { useFinancialYear, useSelectedFinancialYear, defaultQuarterForYear, FINANCIAL_YEAR_POSITION_LABEL } from "@/lib/financialYearStore";
import { getActivePaymentTarget } from "@/lib/quarterRecommendation";

export default function Dashboard() {
  const { user } = useAuth();
  const { data: transactions, isLoading: txLoading } = useTransactions();
  const { data: rates, isLoading: ratesLoading } = useTaxSettings();
  const { data: incomeEntries, isLoading: incLoading } = useIncomeEntries();
  const { data: personalEntries, isLoading: piLoading } = usePersonalIncomeEntries();
  const { data: investmentEntries } = useInvestmentIncomeEntries();
  const { data: payments = [] } = useTaxPayments();
  const { data: taxSavings = [] } = useTaxSavings();
  const { actualEstimate, currentPaceEstimate, forecastEstimate, actualDebug, forecastDebug, taxMode, isLoading: estLoading, inputsFailed: estFailed, retryInputs: retryEstimate, ytdMirrorAmounts, ytdMirrorAmountsForecast, confirmedGrossByTransactionId, reconciledYtdSummaries, reconciledYtdSummariesForecast, unresolvedIncomeImports, nonOperatingBusinessIncome } = useTaxEstimate();
  const { companies, closureLookup } = useCompanies();
  const { data: streams } = useProjectedStreams();
  const { data: bonuses } = useProjectedBonuses();
  const { data: overrides } = useStreamOverrides();
  const { data: plannerConversions } = usePlannerConversions();
  // One canonical investment position (realized gains, netted, current tax year).
  const investmentPosition = useInvestmentPosition();
  const isCountedIncome = useMemo(() => {
    const classifier = buildIncomeClassifier(companies || []);
    return (t: any) => classifier.isCounted(t);
  }, [companies]);
  const summary = useDashboardSummary(transactions, rates, incomeEntries, personalEntries, investmentEntries, investmentPosition.actual, isCountedIncome);
  const userType = deriveUserTypeFromIncomeStreams(rates?.householdIncomeStreams);
  const isW2Only = userType === "W2_ONLY";
  const { can: canFeature, isPremium } = useFeatureAccess(userType);
  // Account-level tier label comes from the server-resolved account role only —
  // never from a locked-feature signal or tax_settings.subscription_tier.
  const accountTierLabel = isPremium ? "Premium" : "Free";
  const [showProfileReviewBanner, setShowProfileReviewBanner] = useState(false);
  const [profileFirstName, setProfileFirstName] = useState<string>("");

  // ── Background stale sync: if any connected Plaid item has not had a
  // successful sync in >24h, fire a single silent background sync per browser
  // session. Webhooks + daily 2 AM cron stay primary; this is a fallback.
  const { data: plaidItemsForSync = [] } = usePlaidItems();
  const bgSyncMutation = useSyncTransactions();
  useEffect(() => {
    if (!user) return;
    if (!plaidItemsForSync.length) return;
    const sessionKey = `dashboard:bgSyncFired:${user.id}`;
    if (sessionStorage.getItem(sessionKey)) return;
    const STALE_MS = 24 * 60 * 60 * 1000; // TODO: 12h for premium
    const stale = (plaidItemsForSync as any[]).some((it) => {
      if (it.status !== "active") return false;
      const ts = it.last_successful_sync_at || it.last_synced_at;
      if (!ts) return true;
      return Date.now() - new Date(ts).getTime() > STALE_MS;
    });
    if (!stale) return;
    sessionStorage.setItem(sessionKey, "1");
    bgSyncMutation.mutate({ silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, plaidItemsForSync.length]);

  useEffect(() => {
    const dismissed = localStorage.getItem("paycheckmd-household-income-profile-review-dismissed") === "true" || !!rates?.onboardingBannerDismissed;
    setShowProfileReviewBanner(rates?.onboardingComplete == null && !dismissed);
  }, [rates?.onboardingBannerDismissed, rates?.onboardingComplete]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("profiles")
        .select("first_name")
        .eq("user_id", user.id)
        .maybeSingle();
      if (cancelled) return;
      if (data?.first_name) setProfileFirstName(data.first_name);
    })();
    return () => { cancelled = true; };
  }, [user]);

  // Map business income transactions to the matchable shape so projected
  // paychecks tied to business streams correctly tag converted/matched.
  const businessTxsForMatching = useMemo(() => {
    return (transactions || [])
      .filter((t) => t.transaction_type === "income")
      .map((t) => ({
        id: t.id,
        transaction_date: t.transaction_date,
        vendor: (t as any).vendor ?? "",
        amount: Number(t.amount),
        source_id: (t as any).source_id ?? null,
        status: t.status,
        transaction_type: t.transaction_type,
        origin_type: (t as any).origin_type ?? null,
        origin_planner_conversion_id: (t as any).origin_planner_conversion_id ?? null,
      }));
  }, [transactions]);

  // Planned occurrences are generated for the shared selected financial year.
  const projectionYear = useSelectedFinancialYear();
  // IMPORTANT: pass overrides + planner conversions + business transactions so
  // the chart's "Planned" total uses the same matchStatus tagging as the
  // Income Planner accordion. Without these, converted/skipped/matched
  // occurrences fall back to "active" and inflate chart Planned totals.
  const projectedPaychecks = useMemo(
    () => generateYearScopedProjectedPaychecks(
      streams || [],
      bonuses || [],
      incomeEntries,
      overrides || [],
      plannerConversions || [],
      businessTxsForMatching,
      undefined,
      closureLookup,
      employerMatchFormulaByStream(streams || [], companies),
      fsaConfigsByStream(streams || [], companies),
      projectionYear,
      healthcarePretaxByStream(streams || [], companies), companies as any,
    ),
    [streams, bonuses, incomeEntries, overrides, plannerConversions, businessTxsForMatching, closureLookup, companies, projectionYear],
  );

  const now = useMemo(() => new Date(), []);
  // Every figure below belongs to the shared selected financial year.
  const { year: currentYear, context: financialYear, position: yearPosition, isCurrent: isCurrentYearView } = useFinancialYear();
  // Home office is a tax-only deduction: shown beside recorded expenses, never as one.
  const { data: homeOfficeDeductions = [] } = useHomeOfficeDeductions(currentYear);
  // Month "today" sits in: December for a finished year, January before a year starts.
  const currentMonth = yearPosition === "past" ? 11 : yearPosition === "future" ? 0 : now.getMonth();
  const defaultQuarter = defaultQuarterForYear(financialYear, getCurrentQuarter(now).quarter as 1 | 2 | 3 | 4);
  // The payment that is due now can belong to another tax year (January's
  // Q4 payment is for the year that just ended). Price it from its own year.
  const activePayment = useMemo(() => getActivePaymentTarget(now), [now]);

  // "+ this month" — sum of business income (transactions) + personal income entries dated in current month.
  const earnedThisMonth = useMemo(() => {
    const inMonth = (iso: string) => {
      // Date-only strings must be read as local calendar dates: `new Date
      // ("2026-11-01")` is UTC midnight, i.e. Oct 31 in Pacific time.
      const d = parseLocalDate(iso);
      return !!d && d.getFullYear() === currentYear && d.getMonth() === currentMonth;
    };
    const business = (transactions || [])
      .filter((t) => t.transaction_type === "income" && !isExcludedFromBusiness(t as any) && inMonth(t.transaction_date))
      .reduce((s, t) => s + Math.abs(t.amount), 0);
    const personal = (personalEntries || [])
      .filter((e) => inMonth(e.income_date) && !investmentPosition.fullYear.personalIdsHandled.has(String(e.id)))
      .reduce((s, e) => s + Number(e.gross_amount || 0), 0);
    // Realized gains/losses and dividends — never sale proceeds.
    const investments = investmentPosition.fullYear.records.filter((r) => inMonth(r.date)).reduce((s, r) => s + r.gain, 0);
    return business + personal + investments;
  }, [transactions, personalEntries, investmentPosition, currentMonth, currentYear]);




  // Income consistency: months YTD with at least one income event.
  const { monthsWithIncome, monthsElapsed } = useMemo(() => {
    const elapsed = currentMonth + 1;
    const seen = new Set<number>();
    for (const t of transactions || []) {
      if (t.transaction_type !== "income") continue;
      if (isExcludedFromBusiness(t as any)) continue;
      const d = parseLocalDate(t.transaction_date);
      if (d && d.getFullYear() === currentYear && d.getTime() <= now.getTime()) seen.add(d.getMonth());
    }
    for (const e of personalEntries || []) {
      if (!isPersonalIncomeReportable(e as any)) continue;
      const d = parseLocalDate(e.income_date);
      if (d && d.getFullYear() === currentYear && d.getTime() <= now.getTime()) seen.add(d.getMonth());
    }
    return { monthsWithIncome: seen.size, monthsElapsed: elapsed };
  }, [transactions, personalEntries, currentMonth, currentYear, now]);

  // Activity: transactions in the last 30 days.
  const recentTxCount = useMemo(() => {
    // Last 30 days up to today, inside the selected tax year only: a
    // future-dated record or one from another year is not recent activity.
    const upper = now.getTime();
    const cutoff = upper - 30 * 24 * 60 * 60 * 1000;
    return (transactions || []).filter((t) => {
      const d = parseLocalDate(t.transaction_date);
      if (!d || d.getFullYear() !== currentYear) return false;
      const ts = d.getTime();
      return ts >= cutoff && ts <= upper;
    }).length;
  }, [transactions, currentYear, now]);

  // Recent income for the confetti detector.
  const recentIncome = useMemo(() => {
    const fromTx = (transactions || [])
      .filter((t) => t.transaction_type === "income" && !isExcludedFromBusiness(t as any))
      .map((t) => ({
        id: t.id,
        amount: Math.abs(t.amount),
        date: t.transaction_date,
        createdAt: t.created_at,
        source: "business" as const,
      }));
    const fromPersonal = (personalEntries || []).filter((e) => isPersonalIncomeReportable(e as any)).map((e) => ({
      id: e.id,
      amount: Number(e.gross_amount || 0),
      date: e.income_date,
      createdAt: e.created_at,
      source: "personal" as const,
    }));
    return [...fromTx, ...fromPersonal];
  }, [transactions, personalEntries]);

  const hasIncludedPriorNonW2Income = useMemo(() => {
    return (incomeEntries || []).some((e) => {
      const type = normalizeFilingType(e.income_type);
      return type !== "w2" && type !== "scorp_w2";
    }) || (transactions || []).some((t) => t.transaction_type === "income" && !isExcludedFromBusiness(t as any));
  }, [incomeEntries, transactions]);

  // Hooks below must run unconditionally — keep before any early return to
  // preserve hook order between loading and loaded renders (React error #310).
  // Canonical recommendation input — shared with Tax Overview so Dashboard
  // and Tax Overview cannot drift on `recommendedPaymentToMake`.
  const sharedQrInput = useQuarterRecommendationInput();
  const duePaymentInput = useQuarterRecommendationInput({ taxYear: activePayment.year });
  const { employerW4Recommendations, actionable: w4Actionable, effectiveRows: w4Rows, unresolvedOccurrences: w4Unresolved, projectedHouseholdGross: w4HouseholdGross, status: w4Status } = useW4Calculation();
  const w4Summary = selectW4SummaryPresentation(
    // Per-paycheck W-4 changes only exist for the running year.
    isCurrentYearView && w4Actionable !== false ? employerW4Recommendations : [],
    forecastDebug?.remainingTaxDue ?? 0,
  );
  const manualSavingsRows = sharedQrInput.manualSavings ?? [];
  const quarterRecommendation = useMemo(
    () => buildQuarterRecommendation({ ...sharedQrInput, now, year: currentYear, quarter: defaultQuarter }),
    [sharedQrInput, now, currentYear, defaultQuarter],
  );
  const { data: ytdMileageDashboard = [] } = useMileageYTD(currentYear);

  // A saved record failed to load: every income and tax figure below would be
  // built from an incomplete set, so none is shown — never a misleading $0.
  if (estFailed || sharedQrInput.inputsFailed || duePaymentInput.inputsFailed) {
    return (
      <div className="max-w-3xl mx-auto">
        <TaxDataUnavailable
          subject="Your dashboard figures"
          detail="Some of your saved records couldn't be loaded, so no income, tax or payment amounts are shown."
          onRetry={() => { retryEstimate(); sharedQrInput.retryInputs(); duePaymentInput.retryInputs(); }}
          testId="dashboard-unavailable"
        />
      </div>
    );
  }
  if (txLoading || ratesLoading || incLoading || piLoading || estLoading || sharedQrInput.isLoading || duePaymentInput.isLoading) {
    return <DashboardSkeleton />;
  }

  // ── Choose annual liability based on the user's withholding method ────────
  // - flat_estimate → manual % × actual income base
  // - dynamic_actual → actual-only tax profile
  // - dynamic_planner → forecast/canonical actual + planned tax profile
  const method = rates?.withholdingMethod ?? "dynamic_planner";
  const baseEstimate =
    method === "dynamic_planner" ? (forecastEstimate ?? actualEstimate) : (currentPaceEstimate ?? actualEstimate);
  const profile = getSelectedWithholdingProfileRate({ taxSettings: rates, actualEstimate, currentPaceEstimate, forecastEstimate });
  const personalRate = getCanonicalBucketRatePct({
    estimate: method === "dynamic_planner" ? (forecastEstimate ?? actualEstimate) : (currentPaceEstimate ?? actualEstimate),
    taxSettings: rates,
    bucket: "personal",
    incomeType: "W2",
  });
  const businessRate = getCanonicalBucketRatePct({
    estimate: method === "dynamic_planner" ? (forecastEstimate ?? actualEstimate) : (currentPaceEstimate ?? actualEstimate),
    taxSettings: rates,
    bucket: "business",
    incomeType: "1099",
  });
  const annualTaxLiability = Math.max(0, Number(baseEstimate?.totalTaxLiability || 0));
  const methodLabel = profile.label;
  const effectiveTaxRate = method === "flat_estimate" ? profile.federalProfileRate : profile.canonicalEffectiveTaxRate;

  // ── Hero "Total Annual Income" + 4-card breakdown ─────────────────────────
  // Source the values from the unified tax engine debug breakdowns so they
  // match the Taxes tab exactly. No local recomputation.
  const projection = taxMode === "forecast";
  const activeDebug = projection ? forecastDebug : actualDebug;
  const annualIncomeValue =
    activeDebug?.totalGrossIncome ??
    (projection ? (forecastDebug?.totalGrossIncome ?? 0) : summary.totalIncome);
  // Same figure the tax engine adds to income for this scope.
  const investmentsValue = (projection ? investmentPosition.fullYear : investmentPosition.actual).taxableInvestmentIncome;
  // CANONICAL BUSINESS PROFIT
  // Uses the shared `computeBusinessSummary` so this card cannot drift from
  // the Business Activity page. Includes 1099/Schedule C AND active K-1
  // partnership income (matches Business Activity), plus Schedule-C mileage
  // deduction, plus — when the user is viewing planned/forecast mode —
  // active projected business paychecks and their per-period forecast
  // expenses.
  const businessSummary = computeBusinessSummary({
    transactions: transactions || [],
    mileageEntries: ytdMileageDashboard,
    companies: companies || [],
    projectedPaychecks,
    streams: streams || [],
    includePlanned: projection,
    // Current tax year only; Actual Only stops at today, Full Year keeps
    // future-dated records inside the year (same scope as the tax estimate).
    taxYear: currentYear,
    asOf: projection ? null : getTodayLocalDateString(),
    // Year-to-date summary rows at their reconciled amount (same as the
    // estimate): Actual Only after confirmed receipts, Full Year after all.
    ytdMirrorAmounts: projection ? ytdMirrorAmountsForecast : ytdMirrorAmounts,
    // Merged payments count once, at the confirmed gross the estimate uses.
    confirmedGrossAmounts: confirmedGrossByTransactionId,
    // A summary no ledger row carries still counts, from the summary itself.
    ytdSummaries: projection ? reconciledYtdSummariesForecast : reconciledYtdSummaries,
  });
  const businessProfitValue = businessSummary.profit;
  const w2TotalValue = activeDebug?.w2Income ?? summary.w2Income;
  // Other = non-business other income, plus business income outside Schedule C
  // and K-1 (S-corp distributions, "other" companies), which the tax estimate
  // counts as business income but Business Profit does not show.
  const otherBusinessValue = projection ? nonOperatingBusinessIncome.forecast : nonOperatingBusinessIncome.actual;
  const otherValueRaw = activeDebug
    ? activeDebug.otherIncome - investmentsValue + otherBusinessValue
    : Math.max(0, summary.personalIncome - summary.w2Income - investmentsValue);
  const otherValue = Math.max(0, otherValueRaw);
  // Headline: income after business expenses, before personal deductions and
  // taxes — exactly the four cards below. Display only: the tax estimate keeps
  // its own gross income, net business profit, AGI and taxable income.
  const incomeAfterExpensesValue = businessProfitValue + w2TotalValue + investmentsValue + otherValue;
  const incomeBeforeExpensesValue = incomeAfterExpensesValue + businessSummary.deductions;
  // What the tax estimate counts as gross income for the same view. Any gap is
  // shown as it is, never adjusted away.
  const estimateGrossDifference = activeDebug ? annualIncomeValue - incomeBeforeExpensesValue : 0;
  // Recorded expenses (shown above) versus what the tax estimate deducts for
  // business. The extra is tax-only: home office, vehicle mileage outside the
  // recorded total, and anything else, each stated as it is.
  const estimateBusinessDeductions = activeDebug
    ? Number(activeDebug.grossBusinessIncome || 0) - Number(activeDebug.netBusinessProfit || 0)
    : businessSummary.deductions;
  // The estimate's vehicle (mileage) deduction is its total less its expense line.
  const estimateMileageDeduction = activeDebug ? estimateBusinessDeductions - Number(activeDebug.businessExpenses || 0) : 0;
  const additionalTaxDeductions = estimateBusinessDeductions - businessSummary.deductions;
  const homeOfficeAdditional = getIncludedHomeOfficeTotal(homeOfficeDeductions);
  const vehicleAdditional = activeDebug ? estimateMileageDeduction - businessSummary.mileageDeduction : 0;
  const otherAdditional = additionalTaxDeductions - homeOfficeAdditional - vehicleAdditional;
  const additionalParts = [
    Math.abs(homeOfficeAdditional) >= 1 ? `home office ${fmtWhole(homeOfficeAdditional)}` : null,
    Math.abs(vehicleAdditional) >= 1 ? `vehicle ${fmtWhole(vehicleAdditional)}` : null,
    Math.abs(otherAdditional) >= 1 ? `other ${fmtWhole(otherAdditional)}` : null,
  ].filter(Boolean).join(", ");
  const additionalDeductionsNote = Math.abs(additionalTaxDeductions) >= 1
    ? ` Your tax estimate deducts ${fmtWhole(estimateBusinessDeductions)} for business: the ${fmtWhole(businessSummary.deductions)} recorded here ${additionalTaxDeductions > 0 ? "plus" : "less"} ${fmtWhole(Math.abs(additionalTaxDeductions))} of ${additionalTaxDeductions > 0 ? "additional tax deductions" : "amounts it does not deduct"}${additionalParts ? ` (${additionalParts})` : ""}. Those are not subtracted from this total.`
    : "";

  // ── Monthly income (actual + planned) ─────────────────────────────────────
  const monthlyIncome: MonthBreakdown[] = (() => {
    const months: MonthBreakdown[] = Array.from({ length: 12 }, (_, m) => ({
      month: m,
      actual: 0,
      planned: 0,
    }));
    // Date-only strings (YYYY-MM-DD) are parsed as local calendar dates so a
    // Nov 1 paycheck is November in the user's timezone, not October.
    const inYear = (iso: string) => parseLocalDate(iso)?.getFullYear() === currentYear;
    const monthOf = (iso: string) => parseLocalDate(iso)?.getMonth() ?? -1;
    const isPastOrCurrent = (iso: string) => (parseLocalDate(iso)?.getTime() ?? Infinity) <= now.getTime();

    // Same canonical classification as the tax estimate: unresolved imports are
    // not income, and a year-to-date summary row counts at its reconciled amount.
    const chartClassifier = buildIncomeClassifier(companies || []);
    for (const t of transactions || []) {
      if (t.transaction_type !== "income") continue;
      if (isExcludedFromBusiness(t as any)) continue;
      if (!inYear(t.transaction_date)) continue;
      if (!chartClassifier.isCounted(t as any)) continue;
      // An unconfirmed Planner estimate is still planned income, counted once.
      // A saved record dated after today has not happened yet: it shows as
      // planned until its date (still counted once, record untouched).
      // Year-to-date summary rows: an actual bar uses the Actual Only amount, a
      // planned bar the full-year amount (a later-dated row counts 0 as actual).
      const plannedRow = isProvisionalPayroll(t as any) || !isPastOrCurrent(t.transaction_date);
      months[monthOf(t.transaction_date)][plannedRow ? "planned" : "actual"] += (plannedRow ? ytdMirrorAmountsForecast : ytdMirrorAmounts).get(String(t.id)) ?? confirmedGrossByTransactionId.get(String(t.id)) ?? Math.abs(t.amount);
    }
    for (const e of personalEntries || []) {
      // Shared eligibility: a released or merged bank deposit stays visible for
      // review on the Income page but is never income of its own here.
      if (!isPersonalIncomeReportable(e as any)) continue;
      if (!inYear(e.income_date)) continue;
      if (investmentPosition.fullYear.personalIdsHandled.has(String(e.id))) continue;
      months[monthOf(e.income_date)][isProvisionalPayroll(e as any) || !isPastOrCurrent(e.income_date) ? "planned" : "actual"] += Number(e.gross_amount || 0);
    }
    for (const r of investmentPosition.fullYear.records) {
      if (!inYear(r.date)) continue;
      months[monthOf(r.date)][isPastOrCurrent(r.date) ? "actual" : "planned"] += r.gain;
    }
    // Single source-of-truth for planner monthly totals — matches the
    // Income Planner accordion's "active" filter and excludes converted,
    // matched/suggested, skipped, and past_due occurrences. Prevents
    // double counting against ledger entries summed into `actual` above.
    const plannerByMonth = getMonthlyPlannerBreakdown(projectedPaychecks, currentYear);
    for (let m = 0; m < 12; m++) {
      months[m].planned += plannerByMonth[m].plannedIncome;
    }
    return months;
  })();

  const ytdActualIncome = monthlyIncome.reduce((s, m) => s + m.actual, 0);

  const greeting =
    profileFirstName ||
    user?.user_metadata?.first_name ||
    (user?.email ? user.email.split("@")[0] : "back");

  const taxProgressPct = quarterRecommendation.coverageRatio * 100;
  const remainingTaxThisQuarter = Math.max(
    0,
    quarterRecommendation.quarterTarget - quarterRecommendation.progressAmount,
  );

  return (
    <div className="space-y-6 max-w-3xl mx-auto">
      <AnnualSetupInvitation />
      <header className="px-1 pb-1">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-lg font-medium text-foreground/90">Welcome Back, {greeting}</h1>
          <span
            data-testid="account-tier-label"
            className="rounded-sm border border-border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-normal text-muted-foreground"
          >
            {accountTierLabel}
          </span>
        </div>
        <p className="text-xs text-muted-foreground/80">Here's your money at a glance.</p>
        {!isCurrentYearView && (
          <p data-testid="dashboard-year-label" className="mt-1 text-xs font-medium text-foreground/80">
            {currentYear} · {FINANCIAL_YEAR_POSITION_LABEL[yearPosition]}
          </p>
        )}
      </header>

      <InvestmentIncompleteNotice />

      {showProfileReviewBanner && (
        <section className="rounded-xl border border-border bg-card p-4 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-card-foreground">Review your household income profile. We added income pathways so your dashboard matches your household.</p>
            <div className="flex gap-2">
              <Button asChild size="sm"><Link to="/onboarding" onClick={() => sessionStorage.setItem("paycheckmd-start-setup", "true")}>Start setup</Link></Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  localStorage.setItem("paycheckmd-household-income-profile-review-dismissed", "true");
                  if (rates?.id) void supabase.from("tax_settings").update({ onboarding_banner_dismissed: true } as any).eq("id", rates.id);
                  setShowProfileReviewBanner(false);
                }}
              >
                Dismiss
              </Button>
            </div>
          </div>
        </section>
      )}


      {/* Planned paychecks past their date with nothing recorded: the forecast may be low. */}
      {isCurrentYearView && (w4Status === "ready" || w4Status === "provisional") && (
        <UnresolvedPaychecksNote rows={w4Rows as any[]} occurrences={w4Unresolved} projectedHouseholdGross={w4HouseholdGross} />
      )}

      <UnconfirmedPayrollNote entries={personalEntries as any[]} taxYear={currentYear} />

      <div data-testid="dashboard-summary">

        <AnnualIncomeHero
          amount={incomeAfterExpensesValue}
          title="Total Income After Business Expenses"
          breakdown={[
            { label: "Income before business expenses", amount: incomeBeforeExpensesValue },
            { label: "Recorded business expenses and mileage", amount: -businessSummary.deductions },
            { label: "Income after business expenses", amount: incomeAfterExpensesValue, strong: true },
          ]}
          footnote={
            (Math.abs(estimateGrossDifference) >= 1
              ? `Your tax estimate counts ${fmtWhole(annualIncomeValue)} of income before business expenses, ${fmtWhole(Math.abs(estimateGrossDifference))} ${estimateGrossDifference > 0 ? "more" : "less"} than shown here. That difference is not yet explained by these cards.`
              : "Before personal deductions and taxes. Business income is shown after its recorded expenses.") + additionalDeductionsNote
          }
          modeLabel={
            yearPosition === "past" ? `Income recorded for ${currentYear}`
              : yearPosition === "future" ? `Projected income for ${currentYear}`
              : projection ? "Includes planned/future income" : "Income received so far this year"
          }
          subtext={methodLabel}
          toggle={<IncomeModeToggle alwaysShow={isW2Only} />}
        />
      </div>



      {isW2Only && forecastDebug && (
        <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <p className="text-[11px] uppercase tracking-normal text-muted-foreground">Withholding Progress</p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(forecastDebug.countedCreditsTotal)}
              </p>
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-normal text-muted-foreground">Expected Refund / Amount Due</p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                {forecastDebug.remainingTaxDue > 0
                  ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(forecastDebug.remainingTaxDue)
                  : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Math.max(0, forecastDebug.countedCreditsTotal - forecastDebug.totalEstimatedTax))}
              </p>
            </div>
            <div>
              {w4Summary.kind === "per_paycheck" ? (
                <>
                  <p className="text-[11px] uppercase tracking-normal text-muted-foreground">Recommended extra withholding per paycheck</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-primary">
                    {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(w4Summary.amount)}
                  </p>
                  {w4Summary.employerName && <p className="mt-1 text-xs text-muted-foreground">{w4Summary.employerName}</p>}
                </>
              ) : w4Summary.kind === "review" ? (
                <>
                  <p className="text-[11px] uppercase tracking-normal text-muted-foreground">W-4 recommendations</p>
                  <Link to="/taxes#w4-calculator" className="mt-1 inline-block text-sm font-medium text-primary hover:underline">
                    Review W-4 recommendations
                  </Link>
                </>
              ) : (
                <>
                  <p className="text-[11px] uppercase tracking-normal text-muted-foreground">Remaining estimated annual tax</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-primary">
                    {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(w4Summary.amount)}
                  </p>
                </>
              )}
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            {forecastDebug.remainingTaxDue > 0
              ? w4Summary.kind === "per_paycheck"
                ? `Based on your projected household income, deductions, taxes, and current withholding, you are projected to be short by ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(forecastDebug.remainingTaxDue)}. The W-4 Calculator recommends ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(w4Summary.amount)} in extra withholding per paycheck${w4Summary.employerName ? ` for ${w4Summary.employerName}` : ""}.`
                : w4Summary.kind === "review"
                  ? `Based on your projected household income, deductions, taxes, and current withholding, you are projected to be short by ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(forecastDebug.remainingTaxDue)}. Review the employer-specific recommendations in the W-4 Calculator.`
                  : `Based on your projected household income, deductions, taxes, and current withholding, your remaining estimated annual tax is ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(w4Summary.amount)}.`
              : forecastDebug.countedCreditsTotal > forecastDebug.totalEstimatedTax
                ? `You are projected to have a refund of about ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(forecastDebug.countedCreditsTotal - forecastDebug.totalEstimatedTax)} if your income and withholding stay on track.`
                : "Your current withholding appears to be on track based on your projected household income, deductions, and taxes."}
          </p>
          {hasIncludedPriorNonW2Income && (
            <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              Your current pathway is W2-only. Earlier income from other sources may still be included in your full-year tax projection if it was marked as included.
            </p>
          )}
        </section>
      )}

      {!isW2Only && (() => {
        const selectedYearTracker = () => (
            <QuarterlyTracker
              showPaceStatus={canFeature("quarterlySavingsPace")}
              annualTaxLiability={sharedQrInput.annualTaxLiability}
              federalIncomeTax={sharedQrInput.federalIncomeTax}
              selfEmploymentTax={sharedQrInput.selfEmploymentTax}
              annualStateTaxLiability={sharedQrInput.annualStateTaxLiability}
              payments={sharedQrInput.payments ?? []}
              methodLabel={methodLabel}
              incomeEntries={sharedQrInput.incomeEntries ?? []}
              personalEntries={sharedQrInput.personalEntries ?? []}
              transactions={sharedQrInput.transactions ?? []}
              weightTransactions={sharedQrInput.weightTransactions}
              weightPersonalEntries={sharedQrInput.weightPersonalEntries}
              investmentEntries={sharedQrInput.investmentEntries ?? []}
              companies={companies}
              quarterMethod={sharedQrInput.quarterMethod}
              projectedPaychecks={sharedQrInput.projectedPaychecks}
              personalBucketRate={personalRate}
              businessBucketRate={businessRate}
              effectiveTaxRate={effectiveTaxRate}
              showCompanyBreakdown={false}
              showFooter={false}
              showTaxOverviewCta={false}
              showQuarterNavigation={false}
              linkDeadlineToTaxOverview
              manualSavings={sharedQrInput.manualSavings}
              taxYear={currentYear}
              initialView={{ year: currentYear, quarter: defaultQuarter }}
            />
        );
        // The due-now callout is shown while tracking the running year (even
        // when the payment belongs to the year that just ended) or while
        // viewing the year the payment belongs to. It is always priced from
        // its own tax year's liability, never the selected year's.
        const showDuePayment = isCurrentYearView || currentYear === activePayment.year;
        if (!showDuePayment) return selectedYearTracker();
        return (
          <>
          <UnclassifiedPaymentsNote amount={duePaymentInput.unclassifiedPayments} taxYear={duePaymentInput.taxYear} quarterly />
          <DashboardQuarterlyPaymentCallout
            annualTaxLiability={duePaymentInput.annualTaxLiability}
            annualStateTaxLiability={duePaymentInput.annualStateTaxLiability}
            quarterMethod={duePaymentInput.quarterMethod}
            incomeEntries={duePaymentInput.incomeEntries}
            personalEntries={duePaymentInput.personalEntries}
            transactions={duePaymentInput.transactions}
            weightTransactions={duePaymentInput.weightTransactions}
            weightPersonalEntries={duePaymentInput.weightPersonalEntries}
            investmentEntries={duePaymentInput.investmentEntries}
            projectedPaychecks={duePaymentInput.projectedPaychecks}
            payments={duePaymentInput.payments}
            manualSavings={duePaymentInput.manualSavings}
            fallback={selectedYearTracker}
          />
          </>
        );
      })()}

      {unresolvedIncomeImports.count > 0 && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm" data-testid="unresolved-income-imports">
          <p className="font-medium text-foreground">
            {unresolvedIncomeImports.count === 1 ? "1 imported deposit is" : `${unresolvedIncomeImports.count} imported deposits are`} not counted as income yet ({fmtWhole(unresolvedIncomeImports.amount)})
          </p>
          <p className="mt-1 text-muted-foreground">
            They have no business or income type. Until you review them they are left out of your income, Business Profit and tax estimate.
          </p>
          <Link to="/business-activity?review=needs" className="mt-1 inline-block font-medium text-primary hover:underline">Review in Business Activity</Link>
        </div>
      )}

      <IncomeBreakdownCards
        businessProfit={businessProfitValue}
        w2Total={w2TotalValue}
        investments={investmentsValue}
        other={otherValue}
      />

      <MonthlyIncomeCard
        months={monthlyIncome}
        currentMonth={currentMonth}
        ytdIncome={ytdActualIncome}
      />

      {/* The score rates this year's habits (recent activity, pace); it has no meaning for another year. */}
      {isCurrentYearView && <FinancialScore
        taxProgressPct={taxProgressPct}
        monthsWithIncome={monthsWithIncome}
        monthsElapsed={monthsElapsed}
        recentTxCount={recentTxCount}
        remainingTaxThisQuarter={remainingTaxThisQuarter}
        userId={user?.id}
      />}

      <PaycheckConfetti userId={user?.id} recentIncome={recentIncome} />
    </div>
  );
}
