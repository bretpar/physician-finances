import { IncomeLinkIssuesBanner } from "@/components/IncomeLinkIssuesBanner";
import { useState, useMemo, useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { format } from "date-fns";
import {
  Info, Plus, Pencil, Trash2, CalendarIcon, ExternalLink, ChevronDown,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import TaxBreakdown from "@/components/tax-breakdown/TaxBreakdown";
import W4PaycheckAdjustmentCard from "@/components/tax/W4PaycheckAdjustmentCard";
import { InvestmentIncompleteNotice } from "@/components/tax/InvestmentIncompleteNotice";
import { cn } from "@/lib/utils";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useW4Calculation } from "@/hooks/useW4Calculation";
import { useRepairYtdCatchupMirrors } from "@/hooks/useYtdCatchup";
import { useCanonicalWithholding } from "@/hooks/useCanonicalWithholding";
import TaxDebugPanel from "@/components/TaxDebugPanel";

import { useTaxSavings, useAddTaxSaving, useUpdateTaxSaving, useDeleteTaxSaving } from "@/hooks/useTaxSavings";
import { useTaxPayments, useAddTaxPayment, useUpdateTaxPayment, useDeleteTaxPayment } from "@/hooks/useTaxPayments";
import { useTransactions } from "@/hooks/useTransactions";
import { useIncomeEntries } from "@/hooks/useIncome";
import { usePersonalIncomeEntries } from "@/hooks/usePersonalIncome";
import { useInvestmentIncomeEntries } from "@/hooks/useInvestmentIncome";
import { useCompanies } from "@/contexts/CompanyContext";
import { useProjectedStreams, useProjectedBonuses, generateProjectedPaychecks } from "@/hooks/useProjectedIncome";
import QuarterlyTracker from "@/components/dashboard/QuarterlyTracker";
import { useQuarterRecommendationInput } from "@/hooks/useQuarterRecommendationInput";
import { getActivePaymentTarget } from "@/lib/quarterRecommendation";
import { getSelectedWithholdingProfileRate } from "@/lib/savingsRateSelection";
import { getCanonicalBucketRatePct } from "@/lib/canonicalEventRecommendation";
import { getDisplayedEffectiveRatePct } from "@/lib/effectiveTaxRateDisplay";
import { deriveUserTypeFromIncomeStreams } from "@/lib/entitlements";
import { normalizeFilingType } from "@/lib/filingTypes";
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";
import { selectW4SummaryPresentation } from "@/lib/w4SummaryPresentation";
import { reviewYearFromSearch, REVIEW_YEAR_PARAM } from "@/lib/reviewPaymentsLink";
import { setSelectedFinancialYear, useFinancialYear, defaultQuarterForYear, financialYearOptions, FINANCIAL_YEAR_POSITION_LABEL } from "@/lib/financialYearStore";
import { getCurrentQuarter } from "@/lib/quarters";
import { paymentAppliesToTaxYear } from "@/lib/taxPaymentYear";
import { defaultPaymentApplication } from "@/lib/taxPaymentApplication";
import SafeHarborCard from "@/components/tax/SafeHarborCard";
import TaxDataUnavailable from "@/components/tax/TaxDataUnavailable";
import UnclassifiedPaymentsNote from "@/components/tax/UnclassifiedPaymentsNote";
import UnresolvedPaychecksNote from "@/components/tax/UnresolvedPaychecksNote";
import UnconfirmedPayrollNote from "@/components/tax/UnconfirmedPayrollNote";
import { buildFederalCoverage, buildPaymentsByJurisdiction, unreviewedDraftFederalWithholding, PAYMENT_JURISDICTION_LABEL, type PaymentJurisdiction } from "@/lib/federalCoverage";

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

const PAYMENT_QUARTERS = [
  { key: "Q1", label: "Q1", dueLabel: "Apr 15" },
  { key: "Q2", label: "Q2", dueLabel: "Jun 15" },
  { key: "Q3", label: "Q3", dueLabel: "Sep 15" },
  { key: "Q4", label: "Q4", dueLabel: "Jan 15" },
];

export default function Taxes() {
  // Idempotent repair: restore any YTD catch-up rows whose ledger mirror
  // was lost to a previous timeout. Safe no-op when everything is intact.
  useRepairYtdCatchupMirrors();
  const { year: selectedYear, context: financialYear, position: yearPosition, isCurrent: isCurrentYearView } = useFinancialYear();
  const { data: rates, isLoading: ratesLoading } = useTaxSettings();
  const { estimate, isLoading: estLoading, inputsFailed: estFailed, retryInputs: retryEstimate, taxMode, setTaxMode, actualEstimate, currentPaceEstimate, forecastEstimate, actualDebug, currentPaceDebug, forecastDebug, linkIssues, healthcareTreatmentUnsure } = useTaxEstimate();
  // CANONICAL withholding — single source of truth shared with Paychecks and Withholding Guide.
  const canonicalWithholding = useCanonicalWithholding("Taxes");
  const { data: savings = [] } = useTaxSavings();
  const { data: payments = [] } = useTaxPayments();
  const { data: transactions, isLoading: txLoading } = useTransactions();
  const { data: incomeEntries, isLoading: incLoading } = useIncomeEntries();
  const { data: personalEntries, isLoading: piLoading } = usePersonalIncomeEntries();
  const { data: investmentEntries, isLoading: investmentLoading } = useInvestmentIncomeEntries();
  const { companies, closureLookup } = useCompanies();
  const { data: streams } = useProjectedStreams();
  const { data: bonuses } = useProjectedBonuses();

  const addSaving = useAddTaxSaving();
  const updateSaving = useUpdateTaxSaving();
  const deleteSaving = useDeleteTaxSaving();
  const addPayment = useAddTaxPayment();
  const updatePayment = useUpdateTaxPayment();
  const deletePayment = useDeleteTaxPayment();

  // Savings form
  const [savingsOpen, setSavingsOpen] = useState(false);
  const [savingsEditId, setSavingsEditId] = useState<string | null>(null);
  const [savingsDate, setSavingsDate] = useState<Date>(new Date());
  const [savingsAmount, setSavingsAmount] = useState("");
  const [savingsSource, setSavingsSource] = useState("manual");
  const [savingsNotes, setSavingsNotes] = useState("");
  const [savingsDeleteId, setSavingsDeleteId] = useState<string | null>(null);

  // Payment form
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentEditId, setPaymentEditId] = useState<string | null>(null);
  const [paymentDate, setPaymentDate] = useState<Date>(new Date());
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentQuarter, setPaymentQuarter] = useState("Q1");
  /** Tax year the payment is applied to — explicit, never inferred on save. */
  const [paymentAppliedYear, setPaymentAppliedYear] = useState<number>(selectedYear);
  /** Empty until chosen: a new payment is never classified for the user. */
  const [paymentJurisdiction, setPaymentJurisdiction] = useState<PaymentJurisdiction | "">("");
  const [paymentNotes, setPaymentNotes] = useState("");
  const [paymentDeleteId, setPaymentDeleteId] = useState<string | null>(null);

  const [showHow, setShowHow] = useState(false);
  const [showCalcDetails, setShowCalcDetails] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");

  const isLoading = ratesLoading || estLoading || txLoading || incLoading || piLoading || investmentLoading;

  const location = useLocation();
  const navigate = useNavigate();

  // Entitlement gates for the Premium sections inside this Free page.
  const { can: canFeature } = useFeatureAccess();
  const canW4 = canFeature("w4Calculator");
  const canAdvancedOverview = canFeature("advancedTaxOverview");
  const canQuarterlyPlanner = canFeature("quarterlyTaxPlanner");
  const canForecastMode = canFeature("incomePlannerForecastMode");
  const accessibleTabs = useMemo(
    () => ["overview", ...(canAdvancedOverview ? ["breakdown"] : []), ...(canW4 ? ["w4-calculator"] : [])],
    [canAdvancedOverview, canW4],
  );

  // Planned-income (forecast) mode is Premium; a locked account must not keep a
  // forecast view that was selected earlier.
  useEffect(() => {
    if (!canForecastMode && taxMode === "forecast") setTaxMode("actual");
  }, [canForecastMode, taxMode, setTaxMode]);

  // Keep the active tab accessible — a Premium tab must never leave the page
  // rendering an unselected tab list with no content.
  useEffect(() => {
    if (!accessibleTabs.includes(activeTab)) setActiveTab("overview");
  }, [accessibleTabs, activeTab]);

  // Activate a specific tab via URL hash (e.g. /taxes#w4-calculator).
  useEffect(() => {
    const hash = location.hash.replace("#", "");
    if (["overview", "breakdown", "w4-calculator"].includes(hash)) {
      // Deep links fall back to the first accessible tab when the requested
      // tab is Premium-locked for this account.
      setActiveTab(accessibleTabs.includes(hash) ? hash : "overview");
      return;
    }
    // Deep link to a section inside the overview tab (e.g. notification CTAs
    // pointing at /taxes#quarterly-estimator).
    if (hash) {
      setActiveTab("overview");
      requestAnimationFrame(() => {
        document.getElementById(hash)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }, [location.hash, accessibleTabs]);

  // "Review payments" names the tax year its warning is about: open that
  // year's payment list whatever year the header had selected.
  useEffect(() => {
    const reviewYear = reviewYearFromSearch(location.search);
    if (reviewYear == null) return;
    setSelectedFinancialYear(reviewYear);
    setActiveTab("overview");
    setPendingScrollId("payment-history");
    const params = new URLSearchParams(location.search);
    params.delete(REVIEW_YEAR_PARAM);
    const rest = params.toString();
    navigate({ pathname: location.pathname, search: rest ? `?${rest}` : "", hash: location.hash }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);

  // The year switch can briefly show the loading state, so scroll once the
  // payment list is actually on the page.
  const [pendingScrollId, setPendingScrollId] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingScrollId || isLoading || activeTab !== "overview") return;
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById(pendingScrollId);
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      setPendingScrollId(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingScrollId, isLoading, activeTab, selectedYear]);

  // Prefill the Log Payment dialog when navigated from the Dashboard
  // callout (e.g. /taxes?logPayment=Q2&amount=15000&year=2026#quarterly-estimator).
  useEffect(() => {
    if (!location.search) return;
    const params = new URLSearchParams(location.search);
    const q = params.get("logPayment");
    if (!q) return;
    setPaymentEditId(null);
    setPaymentDate(new Date());
    setPaymentQuarter(q);
    // The callout names the tax year the payment is for (e.g. a January
    // payment for last year's Q4); fall back to the quarter that is due now.
    const linkYear = Number(params.get("year"));
    setPaymentAppliedYear(Number.isInteger(linkYear) && linkYear > 1900 ? linkYear : getActivePaymentTarget(new Date()).year);
    const amt = params.get("amount");
    if (amt) setPaymentAmount(amt);
    setPaymentNotes("");
    setPaymentOpen(true);
    // Strip the query so the dialog doesn't re-open on revisits.
    navigate({ pathname: location.pathname, hash: location.hash }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);


  const e = estimate;
  const debug = taxMode === "actual" ? actualDebug : forecastDebug;
  const isW2Only = deriveUserTypeFromIncomeStreams(rates?.householdIncomeStreams) === "W2_ONLY";
  const hasIncludedPriorNonW2Income = useMemo(() => {
    return (incomeEntries || []).some((entry) => {
      const type = normalizeFilingType(entry.income_type);
      return type !== "w2" && type !== "scorp_w2";
    }) || (transactions || []).some((t) => t.transaction_type === "income" && !isExcludedFromBusiness(t as any));
  }, [incomeEntries, transactions]);

  // Use the unified debug breakdown as the source of truth so UI matches engine.
  const estimatedOwed = debug?.totalEstimatedTax ?? e?.totalTaxLiability ?? 0;
  const totalGrossIncome = e?.totalIncome ?? ((e?.w2Income ?? 0) + (e?.grossBusinessIncome ?? 0) + (e?.otherIncome ?? 0));
  const overviewProfile = getSelectedWithholdingProfileRate({
    taxSettings: rates,
    actualEstimate,
    currentPaceEstimate,
    forecastEstimate: taxMode === "actual" ? (currentPaceEstimate ?? actualEstimate) : forecastEstimate,
  });
  const overviewEffectiveRate = getDisplayedEffectiveRatePct({
    taxSettings: rates,
    modeEstimate: e,
    profile: overviewProfile,
  });
  const estPaymentsMade = debug?.estimatedPaymentsMade ?? 0;
  const totalCovered = debug?.countedCreditsTotal ?? 0;
  const remainingTax = debug?.remainingTaxDue ?? Math.max(0, estimatedOwed - totalCovered);
  const projectedPaychecks = useMemo(
    () =>
      generateProjectedPaychecks(streams || [], bonuses || [], incomeEntries, undefined, undefined, undefined, undefined, closureLookup).map((p) => ({
        date: p.date,
        grossAmount: Number(p.grossAmount || 0),
      })),
    [streams, bonuses, incomeEntries, closureLookup],
  );
  const method = rates?.withholdingMethod ?? "dynamic_planner";
  const trackerEstimate = method === "dynamic_planner" ? (forecastEstimate ?? actualEstimate) : (currentPaceEstimate ?? actualEstimate);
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
  const annualTaxLiability = Math.max(0, Number(trackerEstimate?.totalTaxLiability || 0));
  const trackerEffectiveTaxRate = method === "flat_estimate" ? overviewProfile.federalProfileRate : overviewProfile.canonicalEffectiveTaxRate;
  // Shared input builder — keeps Tax Overview QuarterlyTracker aligned with
  // the Dashboard Q-payment callout. See useQuarterRecommendationInput.
  const sharedQrInput = useQuarterRecommendationInput();
  const { employerW4Recommendations, actionable: w4Actionable, effectiveRows: w4Rows, unresolvedOccurrences: w4Unresolved, projectedHouseholdGross: w4HouseholdGross, status: w4Status } = useW4Calculation();
  const w4Summary = selectW4SummaryPresentation(
    // No per-paycheck W-4 change while calculating or while payments are unmarked.
    taxMode === "forecast" && isCurrentYearView && w4Actionable !== false ? employerW4Recommendations : [],
    remainingTax,
  );


  // Quarter the tracker opens on, always inside the selected tax year: the
  // payment that is due now when it belongs to this year, otherwise today's
  // quarter (running year), Q4 (finished year) or Q1 (year not started).
  const trackerInitialView = useMemo(() => {
    const active = getActivePaymentTarget(new Date());
    if (active.year === selectedYear) return { year: selectedYear, quarter: active.quarter as 1 | 2 | 3 | 4 };
    return { year: selectedYear, quarter: defaultQuarterForYear(financialYear, getCurrentQuarter(new Date()).quarter as 1 | 2 | 3 | 4) };
  }, [selectedYear, financialYear]);
  // Payments are listed under the tax year they are applied to.
  const yearPayments = useMemo(() => payments.filter((p) => paymentAppliesToTaxYear(p, selectedYear)), [payments, selectedYear]);
  const otherYearPaymentCount = payments.length - yearPayments.length;
  // Actual federal coverage for the safe-harbor check: reviewed recorded
  // federal withholding + payments marked Federal, through today.
  const federalCoverage = useMemo(() => {
    const today = financialYear.today;
    return buildFederalCoverage({
      // Additional Medicare Tax withheld is a federal withholding credit (Form 8959 Part V).
      // Excess Social Security already established by recorded paychecks is a federal payment credit as well.
      actualFederalWithheld: Number(actualDebug?.actualFederalWithheld || 0) + Number(actualDebug?.actualAdditionalMedicareWithheld || 0) + Number(actualDebug?.actualExcessSocialSecurityCredit || 0),
      unreviewedDraftFederalWithheld: unreviewedDraftFederalWithholding([...(incomeEntries || []), ...(personalEntries || [])] as any[], selectedYear, today),
      payments: buildPaymentsByJurisdiction(payments, selectedYear, today),
      projectedFederalWithheld: yearPosition === "past" ? 0 : Number(forecastDebug?.projectedFederalWithheld || 0),
    });
  }, [actualDebug, forecastDebug, incomeEntries, personalEntries, payments, selectedYear, yearPosition, financialYear.today]);

  const resetSavingsForm = () => { setSavingsDate(new Date()); setSavingsAmount(""); setSavingsSource("manual"); setSavingsNotes(""); setSavingsEditId(null); };
  const resetPaymentForm = () => {
    // Default to the currently active estimated-tax quarter (matches the
    // quarter that QuarterlyTracker is showing). Previously this hard-coded
    // Q1 so the dialog always opened on the wrong quarter mid-year.
    const next = defaultPaymentApplication({ selectedYear, yearPosition, activeTarget: getActivePaymentTarget(new Date()) });
    setPaymentDate(new Date());
    setPaymentAmount("");
    setPaymentQuarter(`Q${next.quarter}`);
    setPaymentAppliedYear(next.year);
    setPaymentNotes("");
    setPaymentJurisdiction("");
    setPaymentEditId(null);
  };

  const handleSavingsSubmit = () => {
    const amt = Number(savingsAmount);
    if (!amt || amt <= 0) return;
    const payload = { savings_date: format(savingsDate, "yyyy-MM-dd"), amount: amt, source: savingsSource, notes: savingsNotes };
    if (savingsEditId) {
      updateSaving.mutate({ id: savingsEditId, ...payload }, { onSuccess: () => { setSavingsOpen(false); resetSavingsForm(); } });
    } else {
      addSaving.mutate(payload, { onSuccess: () => { setSavingsOpen(false); resetSavingsForm(); } });
    }
  };

  const handlePaymentSubmit = () => {
    const amt = Number(paymentAmount);
    if (!amt || amt <= 0 || !paymentJurisdiction) return;
    // Applied quarter and year are saved explicitly on create and on edit; the
    // payment date is kept as entered and never decides the tax year.
    const payload = {
      payment_date: format(paymentDate, "yyyy-MM-dd"),
      amount: amt,
      quarter: paymentQuarter,
      applied_quarter: paymentQuarter,
      applied_tax_year: paymentAppliedYear,
      jurisdiction: paymentJurisdiction,
      notes: paymentNotes,
    };
    if (paymentEditId) {
      updatePayment.mutate({ id: paymentEditId, ...payload }, { onSuccess: () => { setPaymentOpen(false); resetPaymentForm(); } });
    } else {
      addPayment.mutate(payload, { onSuccess: () => { setPaymentOpen(false); resetPaymentForm(); } });
    }
  };

  // A saved record failed to load: no liability, remaining balance or payment
  // recommendation is shown — a failed request is never $0.
  if (estFailed || sharedQrInput.inputsFailed) {
    return (
      <div className="max-w-4xl mx-auto">
        <TaxDataUnavailable
          subject="Your tax figures"
          detail="Some of your saved records couldn't be loaded, so no tax estimate, remaining balance or payment recommendation is shown."
          onRetry={() => { retryEstimate(); sharedQrInput.retryInputs(); }}
          testId="taxes-unavailable"
        />
      </div>
    );
  }
  if (isLoading || sharedQrInput.isLoading) {
    return <div className="flex items-center justify-center py-20"><p className="text-muted-foreground">Loading…</p></div>;
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
        <TabsList className="max-w-full justify-start overflow-x-auto overflow-y-hidden">
          <TabsTrigger value="overview">Tax Overview</TabsTrigger>
          {canAdvancedOverview && <TabsTrigger value="breakdown">Tax Breakdown</TabsTrigger>}
          {canW4 && <TabsTrigger value="w4-calculator">W-4 Calculator</TabsTrigger>}
        </TabsList>

        {canAdvancedOverview && (
        <TabsContent value="breakdown" className="mt-0">
          <TaxBreakdown />
        </TabsContent>
        )}

        {canW4 && (
        <TabsContent value="w4-calculator" className="space-y-6 mt-0">
          <div>
            <h1 className="text-xl font-semibold text-foreground">W-4 Calculator</h1>
            <p className="text-sm text-muted-foreground">
              See what to enter for extra withholding on each W-4: a steady amount for the
              whole year, or a temporary catch-up for the paychecks left this year.
            </p>
          </div>
          <InvestmentIncompleteNotice />
          {!isCurrentYearView && (
            <p data-testid="w4-current-year-note" className="rounded-lg border border-border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
              {yearPosition === "future"
                ? `Annual Planning shows ${selectedYear}. Current-Year Catch-Up always works on this year's remaining paychecks.`
                : `The W-4 Calculator works on the current year. It is not affected by viewing ${selectedYear}.`}
            </p>
          )}
          <W4PaycheckAdjustmentCard />
        </TabsContent>
        )}

        <TabsContent value="overview" className="space-y-6 mt-0">
          {/* Planned paychecks past their date with nothing recorded: the forecast may be low. */}
          {isCurrentYearView && (w4Status === "ready" || w4Status === "provisional") && (
            <UnresolvedPaychecksNote rows={w4Rows as any[]} occurrences={w4Unresolved} projectedHouseholdGross={w4HouseholdGross} />
          )}
          <UnconfirmedPayrollNote entries={personalEntries as any[]} taxYear={selectedYear} />
      <IncomeLinkIssuesBanner issues={linkIssues} />
      <InvestmentIncompleteNotice />
      {healthcareTreatmentUnsure.length > 0 && (
        <div
          data-testid="healthcare-treatment-unsure-notice"
          className="rounded-lg border border-amber-300/60 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Health-insurance premiums for {healthcareTreatmentUnsure.join(", ")} are marked
          "Not sure". No tax exemption is applied yet — confirm whether they're pre-tax or
          post-tax in Settings → company → Advanced tax settings.
        </div>
      )}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Tax Overview</h1>
          <p className="text-sm text-muted-foreground">
            {isW2Only ? "Household income, withholding, and projected refund or amount due" : "Current vs forecasted tax estimates"}
          </p>
        </div>
        {isCurrentYearView ? (
        <div className="flex items-center gap-1 rounded-lg border border-border p-1 bg-muted/30">
          {canForecastMode && <button
            onClick={() => setTaxMode("forecast")}
            className={cn(
              "px-3 py-1.5 text-sm font-medium rounded-md transition-colors",
              taxMode === "forecast"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            Planned Income
          </button>}
          <button
            onClick={() => setTaxMode("actual")}
            className={cn(
              "px-3 py-1.5 text-sm font-medium rounded-md transition-colors",
              taxMode === "actual"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            Actual Only
          </button>
        </div>
        ) : (
          <span data-testid="tax-year-position" className="rounded-lg border border-border bg-muted/30 px-3 py-1.5 text-sm font-medium text-muted-foreground">
            {selectedYear} · {FINANCIAL_YEAR_POSITION_LABEL[yearPosition]}
          </span>
        )}
      </div>

      <div data-testid="tax-overview-summary" className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center gap-2">
              <p className="text-sm font-medium text-muted-foreground">Total Gross Income</p>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type="button" className="text-muted-foreground hover:text-foreground" aria-label="What's included?">
                      <Info className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    Gross income fed into the tax engine before any deductions. Includes W-2, 1099, K-1, personal income entries, dividends, capital gains, rental, and YTD catch-ups. In Planned Income mode it also adds future planned paychecks — that's the same number shown as "Expected Annual Income" on the Dashboard. Switch to "Actual Only" to see just what's been received so far.
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
            <p className="mt-2 text-3xl font-bold tabular-nums text-foreground">{fmt(totalGrossIncome)}</p>
            <p className="mt-2 text-xs text-muted-foreground">Before deductions</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center gap-2">
              <p className="text-sm font-medium text-muted-foreground">Total Taxable Income</p>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type="button" className="text-muted-foreground hover:text-foreground" aria-label="What's subtracted?">
                      <Info className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    Taxable income after the standard or itemized deduction, pre-tax payroll items (401(k), HSA, health premiums), business expenses, mileage, home-office deduction, and the deductible half of SE tax. This is why it's lower than Total Gross Income — and why neither matches the Dashboard's gross "Expected Annual Income" exactly.
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
            <p className="mt-2 text-3xl font-bold tabular-nums text-foreground">{fmt(e?.taxableIncome ?? 0)}</p>
            <p className="mt-2 text-xs text-muted-foreground">After eligible deductions</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center gap-2">
              <p className="text-sm font-medium text-muted-foreground">Effective Tax Rate</p>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type="button" className="text-muted-foreground hover:text-foreground">
                      <Info className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    {isW2Only
                      ? "This is the shared household rate used for paycheck withholding guidance."
                      : "This is the effective tax rate used to estimate extra tax savings needed from W-2 paychecks. Business income may also have additional self-employment or business taxes calculated separately."}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
            <p className="mt-2 text-3xl font-bold tabular-nums text-primary">{overviewEffectiveRate.toFixed(1)}%</p>
            <p className="mt-2 text-xs text-muted-foreground">Used for W-2 savings guidance</p>
          </CardContent>
        </Card>
      </div>

      {/* Tax Calculation Details moved below the quarterly tracker */}

      {isW2Only && debug && (
        <Card>
          <CardContent className="p-5 space-y-3">
            <h2 className="text-lg font-semibold text-foreground">{yearPosition === "past" ? `${selectedYear} Refund / Balance Due` : "Projected Refund / Amount Due"}</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <div><p className="text-xs text-muted-foreground">Estimated total tax</p><p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{fmt(debug.totalEstimatedTax)}</p></div>
              <div><p className="text-xs text-muted-foreground">Withholding and payments</p><p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{fmt(debug.countedCreditsTotal)}</p></div>
              <div>
                {w4Summary.kind === "per_paycheck" ? (
                  <>
                    <p className="text-xs text-muted-foreground">Recommended extra withholding per paycheck</p>
                    <p className="mt-1 text-xl font-semibold tabular-nums text-primary">{fmt(w4Summary.amount)}</p>
                    {w4Summary.employerName && <p className="mt-1 text-xs text-muted-foreground">{w4Summary.employerName}</p>}
                  </>
                ) : w4Summary.kind === "review" ? (
                  <>
                    <p className="text-xs text-muted-foreground">W-4 recommendations</p>
                    <Button variant="link" className="h-auto p-0 mt-1" onClick={() => setActiveTab("w4-calculator")}>
                      Review W-4 recommendations
                    </Button>
                  </>
                ) : (
                  <>
                    <p className="text-xs text-muted-foreground">Remaining estimated annual tax</p>
                    <p className="mt-1 text-xl font-semibold tabular-nums text-primary">{fmt(w4Summary.amount)}</p>
                  </>
                )}
              </div>
            </div>
            <p className="text-sm text-muted-foreground">
              {debug.remainingTaxDue > 0
                ? `Based on your projected household income, deductions, taxes, and current withholding, you are projected to be short by ${fmt(debug.remainingTaxDue)}.`
                : debug.countedCreditsTotal > debug.totalEstimatedTax
                  ? `You are projected to have a refund of about ${fmt(debug.countedCreditsTotal - debug.totalEstimatedTax)} if your income and withholding stay on track.`
                  : "Your current withholding appears to be on track based on your projected household income, deductions, and taxes."}
            </p>
            {hasIncludedPriorNonW2Income && (
              <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                Earlier income from other sources is labeled as included prior income and remains part of the full-year projection when marked included.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {!isW2Only && !canQuarterlyPlanner && (
        <section id="quarterly-estimator" className="scroll-mt-6">
          <Card data-testid="quarterly-planner-locked">
            <CardContent className="p-5 space-y-1">
              <p className="text-sm font-medium text-foreground">Quarterly tax planning</p>
              <p className="text-xs text-muted-foreground">
                Quarter targets, pace tracking, and recommended payments are Premium features.
              </p>
            </CardContent>
          </Card>
        </section>
      )}

      {!isW2Only && canQuarterlyPlanner && <section id="quarterly-estimator" className="scroll-mt-6 space-y-3">
        <UnclassifiedPaymentsNote amount={sharedQrInput.unclassifiedPayments} taxYear={sharedQrInput.taxYear} quarterly />
        <QuarterlyTracker
          showPaceStatus={canFeature("quarterlySavingsPace")}
          annualTaxLiability={sharedQrInput.annualTaxLiability}
          annualExcessSocialSecurityCredit={sharedQrInput.annualExcessSocialSecurityCredit}
          federalIncomeTax={sharedQrInput.federalIncomeTax}
          selfEmploymentTax={sharedQrInput.selfEmploymentTax}
          annualStateTaxLiability={sharedQrInput.annualStateTaxLiability}
          payments={sharedQrInput.payments ?? []}
          methodLabel={overviewProfile.label}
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
          effectiveTaxRate={trackerEffectiveTaxRate}
          breakdownTitle="This quarter by source"
          manualSavings={sharedQrInput.manualSavings}
          showRecommendedPayment
          taxYear={selectedYear}
          reserveCutoff={sharedQrInput.reserveCutoff}
          paymentCutoff={sharedQrInput.paymentCutoff}
          initialView={trackerInitialView}
          onLogPayment={(target) => {
            // Log against the quarter and tax year being shown.
            resetPaymentForm();
            setPaymentQuarter(`Q${target.quarter}`);
            setPaymentAppliedYear(target.year);
            setPaymentOpen(true);
          }}
        />
      </section>}

      {e && debug && financialYear.rulesSupported && (
        <SafeHarborCard
          taxYear={selectedYear}
          currentYearFederalTax={Math.max(0, (e.federalTax || 0) + (e.seTax?.total || 0) + (e.niit || 0) + (e.additionalMedicareWageTax || 0))}
          coverage={federalCoverage}
          currentYearIsFinished={yearPosition === "past"}
        />
      )}

      {/* ── Tax Calculation Details (compact, after the quarterly widget) ── */}
      {canAdvancedOverview && <Collapsible open={showCalcDetails} onOpenChange={setShowCalcDetails}>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="text-muted-foreground gap-1">
            <ChevronDown className={cn("h-4 w-4 transition-transform", showCalcDetails && "rotate-180")} />
            Tax calculation details
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-2">
          {e && debug && (
            <Card>
              <CardContent className="pt-4 pb-4 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Federal tax after credits</span>
                  <span className="font-medium tabular-nums">{fmt(debug.federalIncomeTax)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Self-employment tax</span>
                  <span className="font-medium tabular-nums">{fmt(debug.selfEmploymentTax)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">State tax</span>
                  <span className="font-medium tabular-nums">{fmt(debug.stateTax)}</span>
                </div>
                <div className="border-t border-border my-1.5" />
                <div className="flex justify-between font-semibold">
                  <span>Total estimated tax</span>
                  <span className="tabular-nums">{fmt(debug.totalEstimatedTax)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Tax payments / withholding counted</span>
                  <span className="font-medium tabular-nums">−{fmt(debug.countedCreditsTotal)}</span>
                </div>
                <div className="border-t border-border my-1.5" />
                <div className="flex justify-between font-semibold">
                  <span>{yearPosition === "past" ? `${selectedYear} balance after withholding and payments` : "Remaining projected tax"}</span>
                  <span className={cn("tabular-nums", remainingTax > 0 ? "text-destructive" : "text-primary")}>{fmt(remainingTax)}</span>
                </div>
              </CardContent>
            </Card>
          )}
        </CollapsibleContent>
      </Collapsible>}

      {/* ── Actions ── */}
      {!isW2Only && <div className="space-y-2">
        <div className="flex gap-3 flex-wrap">
          <Button onClick={() => { resetPaymentForm(); setPaymentOpen(true); }} className="gap-2">
            <Plus className="h-4 w-4" /> Log tax payment
          </Button>
          <Button variant="outline" size="sm" asChild>
            <a href="https://www.irs.gov/payments/direct-pay" target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-4 w-4 mr-2" /> Pay IRS
            </a>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground max-w-2xl">
          Tax payments are amounts actually paid to the IRS or state. Money you have only saved is not counted as paid until you log a tax payment.
        </p>
      </div>}

      {/* ── How we calculated this ── */}
      <Collapsible open={showHow} onOpenChange={setShowHow}>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="text-muted-foreground gap-1">
            <ChevronDown className={cn("h-4 w-4 transition-transform", showHow && "rotate-180")} />
            How we calculated this
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Card className="mt-2">
            <CardContent className="pt-4 pb-4 space-y-3 text-sm text-muted-foreground">
              <p>
                We estimate your annual income using actual income plus planned income when enabled. Then we subtract deductions, apply federal/state/self-employment tax rules, subtract taxes already paid, and calculate your recommended quarterly payment or remaining tax need.
              </p>
              {canAdvancedOverview && (
                <Button variant="outline" size="sm" onClick={() => setActiveTab("breakdown")}>
                  View full tax breakdown
                </Button>
              )}
            </CardContent>
          </Card>
        </CollapsibleContent>
      </Collapsible>

      {import.meta.env.DEV && (taxMode === "actual" ? actualDebug : forecastDebug) && (
        <TaxDebugPanel
          debug={(taxMode === "actual" ? actualDebug : forecastDebug)!}
          label={taxMode === "forecast" ? "Income Planner — Tax Calculation Debug" : "Taxes Tab — Actual Calculation Debug"}
        />
      )}
      {savings.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Tax Savings Log</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Notes</TableHead>
                  <TableHead className="w-[80px]" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {savings.map((sv) => (
                  <TableRow key={sv.id}>
                    <TableCell>{format(new Date(sv.savings_date + "T00:00:00"), "MMM d, yyyy")}</TableCell>
                    <TableCell className="text-right font-medium">{fmt(Number(sv.amount))}</TableCell>
                    <TableCell className="text-muted-foreground truncate max-w-[200px]">{sv.notes}</TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <Button variant="ghost" size="icon" onClick={() => {
                          setSavingsEditId(sv.id);
                          setSavingsDate(new Date(sv.savings_date + "T00:00:00"));
                          setSavingsAmount(String(sv.amount));
                          setSavingsSource(sv.source);
                          setSavingsNotes(sv.notes || "");
                          setSavingsOpen(true);
                        }}><Pencil className="h-4 w-4" /></Button>
                        <Button variant="ghost" size="icon" onClick={() => setSavingsDeleteId(sv.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* ── Payment History ── */}
      {payments.length > 0 && (
        <Card data-testid="payment-history" id="payment-history" className="scroll-mt-6">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Payments applied to {selectedYear}</CardTitle>
            {otherYearPaymentCount > 0 && (
              <p className="text-xs text-muted-foreground">
                {otherYearPaymentCount} payment{otherYearPaymentCount === 1 ? "" : "s"} applied to other tax years {otherYearPaymentCount === 1 ? "is" : "are"} listed under those years.
              </p>
            )}
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Applied to</TableHead>
                  <TableHead>Paid to</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Notes</TableHead>
                  <TableHead className="w-[80px]" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {yearPayments.length === 0 && (
                  <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">No payments applied to {selectedYear}.</TableCell></TableRow>
                )}
                {yearPayments.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>{format(new Date(p.payment_date + "T00:00:00"), "MMM d, yyyy")}</TableCell>
                    <TableCell>{p.applied_quarter || p.quarter} {p.applied_tax_year}</TableCell>
                    <TableCell className={p.jurisdiction === "unknown" ? "text-amber-700 dark:text-amber-400" : undefined}>{PAYMENT_JURISDICTION_LABEL[p.jurisdiction]}</TableCell>
                    <TableCell className="text-right font-medium">{fmt(Number(p.amount))}</TableCell>
                    <TableCell className="text-muted-foreground truncate max-w-[200px]">{p.notes}</TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <Button variant="ghost" size="icon" onClick={() => {
                          setPaymentEditId(p.id);
                          setPaymentDate(new Date(p.payment_date + "T00:00:00"));
                          setPaymentAmount(String(p.amount));
                          setPaymentQuarter(p.applied_quarter || p.quarter);
                          setPaymentAppliedYear(p.applied_tax_year);
                          setPaymentJurisdiction(p.jurisdiction);
                          setPaymentNotes(p.notes || "");
                          setPaymentOpen(true);
                        }}><Pencil className="h-4 w-4" /></Button>
                        <Button variant="ghost" size="icon" onClick={() => setPaymentDeleteId(p.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* ═══════ Dialogs ═══════ */}
      <Dialog open={savingsOpen} onOpenChange={(v) => { if (!v) resetSavingsForm(); setSavingsOpen(v); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{savingsEditId ? "Edit" : "Add"} Tax Savings</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Date *</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="w-full justify-start text-left font-normal">
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {format(savingsDate, "PPP")}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar mode="single" selected={savingsDate} onSelect={(d) => d && setSavingsDate(d)} initialFocus className="p-3 pointer-events-auto" />
                </PopoverContent>
              </Popover>
            </div>
            <div>
              <Label>Amount *</Label>
              <Input type="number" min="0" step="0.01" value={savingsAmount} onChange={(ev) => setSavingsAmount(ev.target.value)} placeholder="0.00" />
            </div>
            <div>
              <Label>Notes</Label>
              <Input value={savingsNotes} onChange={(ev) => setSavingsNotes(ev.target.value)} placeholder="Optional" />
            </div>
            <Button className="w-full" onClick={handleSavingsSubmit} disabled={addSaving.isPending || updateSaving.isPending}>
              {savingsEditId ? "Update" : "Save"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={paymentOpen} onOpenChange={(v) => { if (!v) resetPaymentForm(); setPaymentOpen(v); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{paymentEditId ? "Edit" : "Log"} Tax Payment</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Date *</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="w-full justify-start text-left font-normal">
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {format(paymentDate, "PPP")}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar mode="single" selected={paymentDate} onSelect={(d) => d && setPaymentDate(d)} initialFocus className="p-3 pointer-events-auto" />
                </PopoverContent>
              </Popover>
            </div>
            <div>
              <Label>Amount *</Label>
              <Input type="number" min="0" step="0.01" value={paymentAmount} onChange={(ev) => setPaymentAmount(ev.target.value)} placeholder="0.00" />
            </div>
            <div>
              <Label>Applied tax year *</Label>
              <Select value={String(paymentAppliedYear)} onValueChange={(v) => setPaymentAppliedYear(Number(v))}>
                <SelectTrigger aria-label="Applied tax year"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {financialYearOptions(undefined, [paymentAppliedYear, selectedYear]).map((y) => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Applied quarter *</Label>
              <Select value={paymentQuarter} onValueChange={setPaymentQuarter}>
                <SelectTrigger aria-label="Applied quarter"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PAYMENT_QUARTERS.map((q) => (
                    <SelectItem key={q.key} value={q.key}>
                      {q.label} {paymentAppliedYear} — Due {q.dueLabel}, {q.key === "Q4" ? paymentAppliedYear + 1 : paymentAppliedYear}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                The payment counts toward {paymentQuarter} of the {paymentAppliedYear} tax year, whatever date it was paid.
              </p>
            </div>
            <div>
              <Label>Paid to *</Label>
              <Select value={paymentJurisdiction} onValueChange={(v) => setPaymentJurisdiction(v as PaymentJurisdiction)}>
                <SelectTrigger aria-label="Paid to"><SelectValue placeholder="Choose federal or state" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="federal">Federal (IRS)</SelectItem>
                  <SelectItem value="state">State</SelectItem>
                  <SelectItem value="unknown">Not sure yet</SelectItem>
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                Only payments marked Federal count toward the federal safe-harbor check.
              </p>
            </div>
            <div>
              <Label>Notes</Label>
              <Input value={paymentNotes} onChange={(ev) => setPaymentNotes(ev.target.value)} placeholder="Optional" />
            </div>
            <Button className="w-full" onClick={handlePaymentSubmit} disabled={!paymentJurisdiction || addPayment.isPending || updatePayment.isPending}>
              {paymentEditId ? "Update" : "Save"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!savingsDeleteId} onOpenChange={(v) => { if (!v) setSavingsDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete this savings entry?</AlertDialogTitle><AlertDialogDescription>This cannot be undone.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (savingsDeleteId) deleteSaving.mutate(savingsDeleteId); setSavingsDeleteId(null); }}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!paymentDeleteId} onOpenChange={(v) => { if (!v) setPaymentDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete this payment?</AlertDialogTitle><AlertDialogDescription>This cannot be undone.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (paymentDeleteId) deletePayment.mutate(paymentDeleteId); setPaymentDeleteId(null); }}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
        </TabsContent>
      </Tabs>
    </div>
  );
}
