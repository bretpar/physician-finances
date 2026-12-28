import { useState, useMemo, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CheckCircle2, Sparkles, Compass, ChevronDown, ChevronLeft, ChevronRight, Info } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { computeQuarterPace } from "@/lib/quarterPaceStatus";
import { useCountUp } from "@/hooks/useCountUp";
import { type QuarterLabel, getCurrentQuarter } from "@/lib/quarters";
import type { TaxPayment } from "@/hooks/useTaxPayments";
import { type InvestmentIncomeEntry } from "@/hooks/useInvestmentIncome";
import { buildQuarterRecommendation, getActivePaymentTarget } from "@/lib/quarterRecommendation";
import { useQuarterDashboardState, findQuarterState } from "@/hooks/useQuarterDashboardState";
import { isW2FilingType } from "@/lib/filingTypes";
import { useLocalToday } from "@/lib/localDateStore";

/** Per-company current-quarter row split into paid (real withholdings) vs saved (reserves). */
export interface CompanyQuarterRow {
  key: string;
  label: string;
  paid: number;
  saved: number;
}

interface QuarterlyTrackerProps {
  annualTaxLiability: number;
  /** Excess Social Security credit of the same estimate; each quarter is credited its share once. */
  annualExcessSocialSecurityCredit?: number;
  /** Federal income tax portion of the active tax estimate. Used to split the quarter target into income-tax vs SE-tax components. */
  federalIncomeTax?: number;
  /** Self-employment tax portion of the active tax estimate. */
  selfEmploymentTax?: number;
  /** State tax inside `annualTaxLiability` — splits payment credits by jurisdiction. */
  annualStateTaxLiability?: number;
  /** All tax payments — filtered internally by the displayed quarter + year. */
  payments: TaxPayment[];
  methodLabel?: string;
  /** Raw inputs — filtered by the displayed quarter window inside the tracker. */
  incomeEntries: any[];
  personalEntries: any[];
  transactions: any[];
  /** Canonical counted income for the income-weighted target (shared quarter input). */
  weightTransactions?: any[];
  weightPersonalEntries?: any[];
  /** Investment income entries — `actual_tax_saved` counts as Saved (user reserve), never as Paid. */
  investmentEntries?: InvestmentIncomeEntry[];
  companies: { id: string; name: string; companyType?: string }[];
  /** "even" = annual / 4. "dynamic" = share-based on actual + planned income in this quarter. */
  quarterMethod?: "even" | "dynamic";
  /** Projected paychecks (date + grossAmount). Used only when quarterMethod="dynamic". */
  projectedPaychecks?: Array<{ date: string; grossAmount: number }>;
  /** Personal-bucket withholding target rate (percent, 0–100). Footer display. */
  personalBucketRate?: number;
  /** Business-bucket reserve target rate (percent, 0–100). Footer display. */
  businessBucketRate?: number;
  /** @deprecated kept for backward-compat; use personal/business rates instead. */
  effectiveTaxRate?: number;
  showCompanyBreakdown?: boolean;
  showFooter?: boolean;
  showTaxOverviewCta?: boolean;
  showQuarterNavigation?: boolean;
  linkDeadlineToTaxOverview?: boolean;
  breakdownTitle?: string;
  /** When true, render the "Recommended quarterly payment" header card with the
   *  full quarter-target / paid / saved / remaining breakdown. Tax Overview. */
  showRecommendedPayment?: boolean;
  /** Optional CTA shown inside the recommended-payment card. */
  onLogPayment?: (target: { year: number; quarter: 1 | 2 | 3 | 4 }) => void;
  /**
   * Tax year the supplied annual liability belongs to. When set, the tracker
   * stays inside that year: a quarter is never priced from another year's
   * liability. Change the financial year to see another year's quarters.
   */
  taxYear?: number;
  /** Reserve / payment-date cutoffs from the shared quarter input. */
  reserveCutoff?: string | null;
  paymentCutoff?: string | null;
  /** Manual `tax_savings` rows; counted as Saved (not Paid) by the canonical
   *  recommendation helper. */
  manualSavings?: Array<{ savings_date?: string; amount: number | string }>;
  /** Optional override for the initial displayed quarter. When omitted, the
   *  tracker uses `getActivePaymentTarget(now)` (which prefers an in-window
   *  payment deadline like Q2-on-Jun-11). Pass `getCurrentQuarter(now)` to
   *  force the IRS estimated-tax income period instead — used by the
   *  Dashboard fallback when the Q-payment callout is hidden. */
  /** Gated by `quarterlySavingsPace` at the call site. */
  showPaceStatus?: boolean;
  initialView?: { year: number; quarter: 1 | 2 | 3 | 4 };
}

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

const clampPct = (value: number) => Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));

const Q_META: Record<1 | 2 | 3 | 4, { label: string; deadlineLabel: string }> = {
  1: { label: "Q1", deadlineLabel: "Apr 15" },
  2: { label: "Q2", deadlineLabel: "Jun 15" },
  3: { label: "Q3", deadlineLabel: "Sep 15" },
  4: { label: "Q4", deadlineLabel: "Jan 15" },
};

/** Build a quarter info object for an arbitrary (year, quarter) pair.
 *  Windows are IRS estimated-tax periods:
 *    Q1: Jan 1 – Mar 31  (deadline Apr 15)
 *    Q2: Apr 1 – May 31  (deadline Jun 15)
 *    Q3: Jun 1 – Aug 31  (deadline Sep 15)
 *    Q4: Sep 1 – Dec 31  (deadline Jan 15 next year)
 *  All date filtering uses [start, end).
 */
function buildQuarter(year: number, quarter: 1 | 2 | 3 | 4) {
  const meta = Q_META[quarter];
  let start: Date;
  let end: Date; // exclusive
  let deadline: Date;
  if (quarter === 1) {
    start = new Date(year, 0, 1);
    end = new Date(year, 3, 1);
    deadline = new Date(year, 3, 15);
  } else if (quarter === 2) {
    start = new Date(year, 3, 1);
    end = new Date(year, 5, 1);
    deadline = new Date(year, 5, 15);
  } else if (quarter === 3) {
    start = new Date(year, 5, 1);
    end = new Date(year, 8, 1);
    deadline = new Date(year, 8, 15);
  } else {
    start = new Date(year, 8, 1);
    end = new Date(year + 1, 0, 1);
    deadline = new Date(year + 1, 0, 15);
  }
  return { quarter, year, label: meta.label, deadlineLabel: meta.deadlineLabel, deadline, start, end };
}

function stepQuarter(year: number, quarter: 1 | 2 | 3 | 4, dir: -1 | 1): { year: number; quarter: 1 | 2 | 3 | 4 } {
  let q = quarter + dir;
  let y = year;
  if (q < 1) { q = 4; y -= 1; }
  if (q > 4) { q = 1; y += 1; }
  return { year: y, quarter: q as 1 | 2 | 3 | 4 };
}

function InfoTip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={label}
            className="inline-flex items-center justify-center text-muted-foreground hover:text-foreground"
          >
            <Info className="h-3.5 w-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs text-xs">
          {children}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Owning year/quarter for "today" using `getActivePaymentTarget` so the
 *  Tax Overview tracker stays aligned with the Dashboard's Q2 Payment Due
 *  card during the 20-day-before / 7-day-after due window. On e.g. Jun 9
 *  this returns Q2 (deadline Jun 15), not the calendar Q3 income period.
 *  After Jun 22 it falls back to the current income period (Q3). */
function currentOwningYear(): { year: number; quarter: 1 | 2 | 3 | 4 } {
  const now = new Date();
  const target = getActivePaymentTarget(now);
  return { year: target.year, quarter: target.quarter as 1 | 2 | 3 | 4 };
}

export default function QuarterlyTracker({
  annualTaxLiability,
  annualExcessSocialSecurityCredit,
  federalIncomeTax,
  selfEmploymentTax,
  annualStateTaxLiability,
  payments,
  methodLabel,
  incomeEntries,
  personalEntries,
  transactions,
  weightTransactions,
  weightPersonalEntries,
  investmentEntries = [],
  companies,
  quarterMethod = "even",
  projectedPaychecks = [],
  personalBucketRate,
  businessBucketRate,
  effectiveTaxRate,
  showCompanyBreakdown = true,
  showFooter = true,
  showTaxOverviewCta = false,
  showQuarterNavigation = true,
  linkDeadlineToTaxOverview = false,
  breakdownTitle = "This quarter by company",
  showRecommendedPayment = false,
  onLogPayment,
  manualSavings = [],
  initialView,
  showPaceStatus = true,
  taxYear,
  reserveCutoff,
  paymentCutoff,
}: QuarterlyTrackerProps) {
  // Shared local date: pace and "today" markers follow midnight / resume.
  const sharedToday = useLocalToday();
  const navigate = useNavigate();
  const initial = useMemo(
    () => initialView ?? currentOwningYear(),
    [initialView?.year, initialView?.quarter],
  );
  const [view, setView] = useState<{ year: number; quarter: 1 | 2 | 3 | 4 }>(initial);
  // Follow a change of financial year / default quarter from the page.
  useEffect(() => { setView(initial); }, [initial]);

  const q = useMemo(() => buildQuarter(view.year, view.quarter), [view]);
  const isCurrentQuarter = view.quarter === initial.quarter && view.year === initial.year;

  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  // ── Canonical recommendation (single source of truth) ─────────────────
  // Quarter target, paid, saved, progress, recommended payment, and source
  // rows all come from `buildQuarterRecommendation` so this component
  // cannot drift from Dashboard / Tax Overview.
  // Closed-quarter targets are frozen so later-quarter income cannot
  // retroactively increase them — same source as the Dashboard callout.
  const { data: quarterStates } = useQuarterDashboardState();
  const frozenTarget =
    findQuarterState(quarterStates, view.year, view.quarter)?.frozen_quarter_target ?? null;

  const recommendation = useMemo(
    () =>
      buildQuarterRecommendation({
        annualTaxLiability,
        annualExcessSocialSecurityCredit,
        year: view.year,
        quarter: view.quarter,
        quarterMethod,
        incomeEntries,
        personalEntries,
        transactions,
        weightTransactions,
        weightPersonalEntries,
        investmentEntries,
        projectedPaychecks,
        payments,
        manualSavings,
        annualStateTaxLiability,
        frozenQuarterTarget: frozenTarget,
        reserveCutoff,
        paymentCutoff,
      }),
    [sharedToday, reserveCutoff, paymentCutoff, annualStateTaxLiability, annualTaxLiability, annualExcessSocialSecurityCredit, view.year, view.quarter, quarterMethod, incomeEntries, personalEntries, transactions, weightTransactions, weightPersonalEntries, investmentEntries, projectedPaychecks, payments, manualSavings, frozenTarget],
  );

  const quarterTarget = recommendation.quarterTarget;
  const paidThisQuarter = recommendation.paidThisQuarter;
  const savedThisQuarter = recommendation.savedThisQuarter;
  const progressAmount = recommendation.progressAmount;
  const remainingThisQuarter = Math.max(0, quarterTarget - progressAmount);

  // ── Quarter target breakdown (federal income tax vs SE tax) ─────────────
  // Pro-rate the annual tax components by the quarter target. When the estimate
  // doesn't provide a breakdown, hide the sub-rows so the UI never guesses.
  const targetBreakdown = useMemo(() => {
    const fed = Math.max(0, federalIncomeTax ?? 0);
    const se = Math.max(0, selfEmploymentTax ?? 0);
    const total = fed + se;
    if (total <= 0) return { federalIncomeTax: 0, selfEmploymentTax: 0, hasBreakdown: false };
    return {
      federalIncomeTax: quarterTarget * (fed / total),
      selfEmploymentTax: quarterTarget * (se / total),
      hasBreakdown: true,
    };
  }, [federalIncomeTax, selfEmploymentTax, quarterTarget]);

  // ── W-2 payroll taxes already handled (SS + Medicare) — informational only
  // These are deliberately excluded from Paid / Saved / quarterly target.
  const payrollTaxesHandled = useMemo(() => {
    const start = q.start;
    const end = q.end;
    const inWin = (iso?: string | null) => {
      if (!iso) return false;
      const d = new Date(iso);
      return d >= start && d < end;
    };
    let ss = 0;
    let medicare = 0;
    for (const e of personalEntries) {
      if (!inWin(e.income_date)) continue;
      if (!isW2FilingType(e.income_type)) continue;
      ss += Number(e.ss_withholding || 0);
      medicare += Number(e.medicare_withholding || 0);
    }
    return { ss, medicare, hasAny: ss > 0 || medicare > 0 };
  }, [personalEntries, q.start, q.end]);

  // ── Pace math (vs today's expected, not full target) ──────────────────────
  // Today marker depends ONLY on the current date and quarter window — not on
  // tax/payment/savings data. Normalize to local noon to avoid TZ off-by-one.
  const { quarterProgress, isFutureQuarter, isPastQuarter } = useMemo(() => {
    const raw = new Date();
    const today = new Date(raw.getFullYear(), raw.getMonth(), raw.getDate(), 12, 0, 0);
    const start = new Date(q.start.getFullYear(), q.start.getMonth(), q.start.getDate(), 12, 0, 0);
    const end = new Date(q.end.getFullYear(), q.end.getMonth(), q.end.getDate(), 12, 0, 0);
    const totalMs = Math.max(1, end.getTime() - start.getTime());
    const elapsedMs = today.getTime() - start.getTime();
    const progress = Math.max(0, Math.min(1, elapsedMs / totalMs));
    return {
      quarterProgress: progress,
      isFutureQuarter: today < start,
      isPastQuarter: today >= end,
    };
  }, [q.start, q.end, sharedToday]);
  const now = new Date();
  // Shared pace status — same helper the dashboard banner and insights use so
  // messaging can never contradict. Compares against TODAY's recommended
  // set-aside, not the full quarterly target.
  const pace = computeQuarterPace({
    quarterTarget,
    progressAmount,
    start: q.start,
    end: q.end,
    daysUntilDue: recommendation.daysUntilDue,
    quarterLabel: q.label,
    deadlineLabel: recommendation.deadlineLabel,
    now,
  });
  const expectedByNow = pace.recommendedToDate;
  const paceDiff = progressAmount - expectedByNow;
  const tolerance = Math.max(expectedByNow * 0.1, 250);

  type Tone = "ok" | "ahead" | "soft" | "behind";
  let tone: Tone;
  let message: string;
  if (quarterTarget === 0) {
    tone = "ok";
    message = "No estimated tax target this quarter.";
  } else if (isFutureQuarter) {
    tone = "soft";
    message = `${q.label} hasn't started yet — nothing due today.`;
  } else if (isPastQuarter) {
    tone = progressAmount + tolerance >= quarterTarget ? "ok" : "behind";
    message = progressAmount + tolerance >= quarterTarget
      ? `${q.label} complete.`
      : `${q.label} ended ${fmt(Math.max(0, quarterTarget - progressAmount))} short.`;
  } else if (pace.status === "ahead") {
    tone = "ahead";
    message = pace.detail || pace.headline;
  } else if (pace.status === "on_track") {
    tone = "ok";
    message = pace.detail || pace.headline;
  } else if (pace.status === "slightly_behind") {
    tone = "soft";
    message = pace.detail || pace.headline;
  } else if (pace.status === "not_applicable" || pace.status === "future") {
    tone = "soft";
    message = pace.headline;
  } else {
    tone = "behind";
    message = `${pace.headline} ${pace.detail}`.trim();
  }

  const toneStyles = {
    ok:     { ring: "border-border",                          text: "text-foreground",       accent: "text-primary",  Icon: CheckCircle2 },
    ahead:  { ring: "border-success/40 bg-success/[0.04]",    text: "text-success",          accent: "text-success",  Icon: Sparkles },
    soft:   { ring: "border-border",                          text: "text-muted-foreground", accent: "text-primary",  Icon: Compass },
    behind: { ring: "border-warning/40 bg-warning/[0.04]",    text: "text-warning",          accent: "text-warning",  Icon: Compass },
  }[tone];
  const { Icon } = toneStyles;

  // Bar percentages — capped at quarter target.
  const paidPct = clampPct(quarterTarget > 0 ? (paidThisQuarter / quarterTarget) * 100 : 0);
  const savedPct = Math.min(100 - paidPct, clampPct(quarterTarget > 0 ? (savedThisQuarter / quarterTarget) * 100 : 0));
  const expectedPct = clampPct(quarterProgress * 100);
  const animPaidPct = clampPct(useCountUp(paidPct, 1100));
  const animSavedPct = Math.min(100 - animPaidPct, clampPct(useCountUp(savedPct, 1100)));
  // Today marker renders immediately — no animation, no waiting on data.
  const showTodayMarker = !isFutureQuarter && !isPastQuarter && expectedPct > 0 && expectedPct < 100;

  // Source rows come directly from the canonical helper (single source of
  // truth). Sort by combined paid+saved so the largest contributors lead.
  const rows = [...recommendation.sourceRows].sort(
    (a, b) => (b.paid + b.saved) - (a.paid + a.saved),
  );
  const hasAny = rows.some((r) => r.paid > 0 || r.saved > 0);

  const prevTarget = stepQuarter(view.year, view.quarter, -1);
  const nextTarget = stepQuarter(view.year, view.quarter, 1);
  const canGoPrev = taxYear == null || prevTarget.year === taxYear;
  const canGoNext = taxYear == null || nextTarget.year === taxYear;
  const goPrev = () => { if (canGoPrev) setView(prevTarget); };
  const goNext = () => { if (canGoNext) setView(nextTarget); };

  return (
    <Card
      className={cn("border-2 transition-colors relative", toneStyles.ring)}
      // Deterministic sync markers for tests: the tracker only renders once its
      // quarter window and totals are resolved, so waiting on this element (and
      // reading these attributes) never depends on loading/animation timing.
      data-testid="quarterly-tracker"
      data-quarter={q.label}
      data-quarter-year={q.year}
      data-quarter-target={Math.round(quarterTarget)}
      data-quarter-paid={Math.round(paidThisQuarter)}
      data-quarter-payments={Math.round(recommendation.estimatedPaymentsMade ?? 0)}
    >
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold flex items-center gap-2 min-w-0">
            <Icon className={cn("h-5 w-5 shrink-0", toneStyles.accent)} />
            <span className="min-w-0 break-words">{q.label} {q.year} Tax Progress</span>
          </CardTitle>
          {linkDeadlineToTaxOverview ? (
            <button
              type="button"
              onClick={() => navigate("/taxes#quarterly-estimator")}
              className="shrink-0 text-xs text-muted-foreground underline underline-offset-4 transition-all duration-200 hover:-translate-y-0.5 hover:text-foreground active:translate-y-0 active:scale-95"
            >
              Due {q.deadlineLabel}
            </button>
          ) : (
            <span className="text-xs text-muted-foreground shrink-0">Due {q.deadlineLabel}</span>
          )}
        </div>
      </CardHeader>
      <CardContent className={cn("space-y-4", showQuarterNavigation ? "pb-10" : "pb-4")}>
        {showRecommendedPayment && (
          <div className="rounded-lg border-2 border-primary/30 bg-primary/[0.04] p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground/80 font-medium">
                    Recommended Quarterly Payment
                  </p>
                  <TooltipProvider delayDuration={150}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label="About recommended quarterly payment"
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <Info className="h-3.5 w-3.5" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-xs text-xs">
                        Amount to submit for {recommendation.quarterLabel} after W-2 withholding, other actual withholding, and estimated payments already made.{isFutureQuarter ? " Includes scheduled Planner withholding." : ""} Saved reserves are not subtracted.
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </div>
                <p className="mt-1 text-3xl sm:text-4xl font-bold tabular-nums text-primary whitespace-nowrap">
                  {fmt(isFutureQuarter ? recommendation.projectedAdditionalPayment : recommendation.recommendedPaymentToMake)}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  Due date: {recommendation.deadlineLabel}, {q.deadline.getFullYear()} · {recommendation.taxYear} tax year
                </p>
              </div>
            </div>
            {onLogPayment && (
              <Button type="button" onClick={() => onLogPayment({ year: view.year, quarter: view.quarter })} className="w-full sm:w-auto">
                Log {recommendation.quarterLabel} Payment
              </Button>
            )}
          </div>
        )}
        {/* Primary numbers */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <p className="text-[10px] sm:text-[11px] uppercase tracking-wide text-muted-foreground/70 font-medium break-words">
                Covered so far
              </p>
              <InfoTip label="About covered so far">
                Covered so far includes federal income tax withheld from W-2 paychecks, estimated tax payments already made, and tax savings you've set aside.
              </InfoTip>
            </div>
            <p className="mt-1 text-2xl sm:text-3xl font-bold tabular-nums text-foreground whitespace-nowrap">
              {fmt(progressAmount)}
            </p>
          </div>
          <div className="min-w-0">
            <p className="text-[10px] sm:text-[11px] uppercase tracking-wide text-muted-foreground/70 font-medium break-words">
              Suggested by today
            </p>
            <p className={cn("mt-1 text-2xl sm:text-3xl font-bold tabular-nums whitespace-nowrap", toneStyles.accent)}>
              {fmt(expectedByNow)}
            </p>
          </div>
        </div>

        {/* Pace bar with today's marker */}
        <div className="space-y-1.5">
          <div className="relative h-3 w-full overflow-hidden rounded-full bg-secondary flex">
            <div
              className="h-full bg-primary transition-[width] duration-700 ease-out"
              style={{ width: `${animPaidPct}%` }}
            />
            <div
              className="h-full bg-primary/40 transition-[width] duration-700 ease-out"
              style={{ width: `${animSavedPct}%` }}
            />
            {showTodayMarker && (
              <div
                className="absolute top-[-2px] bottom-[-2px] w-0.5 bg-foreground/70 rounded-sm"
                style={{ left: `${expectedPct}%` }}
                aria-label="Today's expected pace"
                title={`Today's pace: ${fmt(expectedByNow)}`}
              />
            )}
          </div>
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-sm bg-primary" />
              Paid
              <InfoTip label="About paid">
                <div className="mb-1 font-semibold">Total - {fmt(paidThisQuarter)}</div>
                Federal income tax already withheld from W-2 paychecks plus estimated tax payments already submitted.
                {recommendation.excessSocialSecurityCreditThisQuarter > 0.005 && (
                  <> Includes {fmt(recommendation.excessSocialSecurityCreditThisQuarter)} of extra Social Security withheld across your employers, which comes back as a credit on your federal return.</>
                )}
              </InfoTip>
            </span>
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-sm bg-primary/40" />
              Saved
              <InfoTip label="About saved">
                <div className="mb-1 font-semibold">Total - {fmt(savedThisQuarter)}</div>
                Money you've reserved for taxes but have not yet submitted as an estimated payment.
              </InfoTip>
            </span>
            <span className="flex items-center gap-1"><span className="h-2.5 w-0.5 bg-foreground/70 rounded-sm" />Today</span>
          </div>
        </div>

        {/* Compact status callout — pacing guidance is a gated planning feature */}
        {showPaceStatus && (
        <div className={cn("flex items-center gap-2 text-sm", toneStyles.text)}>
          <Icon className={cn("h-4 w-4 shrink-0", toneStyles.accent)} />
          <span className="min-w-0 break-words">
            {showRecommendedPayment && quarterTarget > 0 && progressAmount >= quarterTarget
              ? `${q.label} complete`
              : showRecommendedPayment && quarterTarget > 0 && progressAmount >= expectedByNow
                ? `On track for ${q.label}`
                : message}
          </span>
        </div>
        )}

        {/* Quarterly payment details (collapsible) */}
        {showRecommendedPayment && (
          <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
            <div className="overflow-hidden rounded-lg border bg-card/50">
              <CollapsibleTrigger className="w-full px-3 py-2 flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-muted-foreground hover:bg-accent/30 transition-colors rounded-lg">
                <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", detailsOpen && "rotate-180")} />
                <span>Quarterly payment details</span>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="divide-y divide-border border-t text-sm">
                  {/* Tax target group */}
                  <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <span className="flex items-center gap-1 font-medium text-foreground min-w-0 break-words">
                      {q.label} tax target
                      <InfoTip label="About tax target">
                        Your target includes estimated federal income tax and, when applicable, self-employment tax from 1099/self-employed income.
                      </InfoTip>
                    </span>
                    <span className="font-semibold tabular-nums text-foreground shrink-0">{fmt(recommendation.quarterTarget)}</span>
                  </div>
                  {targetBreakdown.hasBreakdown && (
                    <>
                      <div className="flex items-center justify-between gap-3 px-3 py-2 pl-6">
                        <span className="text-foreground/80 min-w-0 break-words">Federal income tax</span>
                        <span className="font-medium tabular-nums text-foreground/80 shrink-0">{fmt(targetBreakdown.federalIncomeTax)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 px-3 py-2 pl-6">
                        <span className="text-foreground/80 min-w-0 break-words">Self-employment tax</span>
                        <span className="font-medium tabular-nums text-foreground/80 shrink-0">{fmt(targetBreakdown.selfEmploymentTax)}</span>
                      </div>
                    </>
                  )}

                  {/* Covered so far group */}
                  <div className="flex items-center justify-between gap-3 px-3 py-2.5 bg-muted/20">
                    <span className="flex items-center gap-1 font-medium text-foreground min-w-0 break-words">
                      Covered so far
                      <InfoTip label="About covered so far">
                        Covered so far includes federal income tax withheld from W-2 paychecks, estimated tax payments already made, and tax savings you've set aside.
                      </InfoTip>
                    </span>
                    <span className="font-semibold tabular-nums text-foreground shrink-0">{fmt(progressAmount)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3 px-3 py-2 pl-6">
                    <span className="text-foreground/80 min-w-0 break-words">W-2 federal withholding</span>
                    <span className="font-medium tabular-nums text-foreground/80 shrink-0">{fmt(recommendation.w2WithheldThisQuarter)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3 px-3 py-2 pl-6">
                    <span className="text-foreground/80 min-w-0 break-words">Estimated tax payments</span>
                    <span className="font-medium tabular-nums text-foreground/80 shrink-0">{fmt(recommendation.estimatedPaymentsMade)}</span>
                  </div>
                  {recommendation.unclassifiedPaymentsThisQuarter > 0.005 && (
                    <div className="flex items-center justify-between gap-3 px-3 py-2 pl-6" data-testid="quarter-unclassified-payments">
                      <span className="text-muted-foreground min-w-0 break-words">Payments not marked Federal or State (not counted)</span>
                      <span className="tabular-nums text-muted-foreground shrink-0">{fmt(recommendation.unclassifiedPaymentsThisQuarter)}</span>
                    </div>
                  )}
                  {recommendation.uncreditedClassifiedPaymentsThisQuarter > 0.005 && (
                    <div className="flex items-center justify-between gap-3 px-3 py-2 pl-6" data-testid="quarter-uncredited-payments">
                      <span className="text-muted-foreground min-w-0 break-words">Federal or State payments beyond their own share (not counted)</span>
                      <span className="tabular-nums text-muted-foreground shrink-0">{fmt(recommendation.uncreditedClassifiedPaymentsThisQuarter)}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3 px-3 py-2 pl-6">
                    <span className="text-foreground/80 min-w-0 break-words">Tax savings set aside</span>
                    <span className="font-medium tabular-nums text-foreground/80 shrink-0">{fmt(recommendation.savedThisQuarter)}</span>
                  </div>
                  {recommendation.otherWithheldThisQuarter > 0 && (
                    <div className="flex items-center justify-between gap-3 px-3 py-2 pl-6">
                      <span className="text-foreground/80 min-w-0 break-words">Other federal withholding paid</span>
                      <span className="font-medium tabular-nums text-foreground/80 shrink-0">{fmt(recommendation.otherWithheldThisQuarter)}</span>
                    </div>
                  )}

                  {/* Payroll taxes handled — informational, does not affect target or covered */}
                  {payrollTaxesHandled.hasAny && (
                    <>
                      <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                        <span className="flex items-center gap-1 font-medium text-foreground min-w-0 break-words">
                          Payroll taxes already handled
                          <InfoTip label="About payroll taxes already handled">
                            Social Security and Medicare withheld from W-2 paychecks are already paid through payroll. They are tracked here for reference but do not reduce your estimated quarterly tax payment.
                          </InfoTip>
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3 px-3 py-2 pl-6">
                        <span className="text-foreground/80 min-w-0 break-words">Social Security withheld</span>
                        <span className="font-medium tabular-nums text-foreground/80 shrink-0">{fmt(payrollTaxesHandled.ss)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 px-3 py-2 pl-6">
                        <span className="text-foreground/80 min-w-0 break-words">Medicare withheld</span>
                        <span className="font-medium tabular-nums text-foreground/80 shrink-0">{fmt(payrollTaxesHandled.medicare)}</span>
                      </div>
                    </>
                  )}

                  {/* Bottom-line recommendation */}
                  <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <span className="text-foreground/90 min-w-0 break-words">Recommended payment remaining</span>
                    <span className="font-semibold tabular-nums text-foreground shrink-0">{fmt(recommendation.stillNeedToSave)}</span>
                  </div>
                </div>
              </CollapsibleContent>
            </div>
          </Collapsible>
        )}


        {showTaxOverviewCta && (
          <Button
            type="button"
            variant="outline"
            className="w-full sm:w-auto"
            onClick={() => navigate("/taxes#quarterly-estimator")}
          >
            View Tax Overview
          </Button>
        )}

        {/* Per-company breakdown */}
        {showCompanyBreakdown && <Collapsible open={breakdownOpen} onOpenChange={setBreakdownOpen}>
          <div className="overflow-hidden rounded-lg border bg-card/50">
            <CollapsibleTrigger className="w-full min-w-0 px-3 py-2 grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto] items-start sm:items-center gap-1 sm:gap-x-3 text-[11px] uppercase tracking-wide text-muted-foreground hover:bg-accent/30 transition-colors rounded-lg">
              <span className="flex min-w-0 items-center gap-1.5 text-left">
                <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", breakdownOpen && "rotate-180")} />
              <span className="min-w-0 break-words">{breakdownTitle}</span>
              </span>
              <span className="hidden text-right w-24 sm:block">
                Federal tax paid
                <InfoTip label="About federal tax paid">
                  Social Security and Medicare payroll taxes are handled separately and are not credited toward this estimated-tax payment.
                </InfoTip>
              </span>
              <span className="hidden text-center w-3 sm:block">·</span>
              <span className="hidden text-right w-20 sm:block">Saved</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="divide-y divide-border border-t">
                {!hasAny ? (
                  <div className="px-3 py-3 text-sm text-muted-foreground">
                    Nothing tracked yet for {q.label} {view.year}.
                  </div>
                ) : (
                  rows.map((r) => {
                    const empty = r.paid === 0 && r.saved === 0;
                    return (
                      <div
                        key={r.key}
                        className="px-3 py-2.5 grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto] items-start sm:items-center gap-2 sm:gap-x-3 text-sm"
                      >
                        <span className={cn("min-w-0 break-words leading-snug", empty && "text-muted-foreground")}>{r.label}</span>
                        <div className="grid grid-cols-2 gap-2 sm:contents">
                          <span className={cn("rounded-md bg-muted/40 px-2 py-1 text-left tabular-nums sm:w-20 sm:bg-transparent sm:p-0 sm:text-right", r.paid === 0 ? "text-muted-foreground" : "text-foreground font-medium")}>
                            <span className="block text-[10px] uppercase tracking-wide text-muted-foreground sm:hidden">Federal tax paid</span>
                            {fmt(r.paid)}
                          </span>
                          <span className="hidden text-muted-foreground text-center w-3 sm:block">·</span>
                          <span className={cn("rounded-md bg-muted/40 px-2 py-1 text-left tabular-nums sm:w-20 sm:bg-transparent sm:p-0 sm:text-right", r.saved === 0 ? "text-muted-foreground" : "text-foreground font-medium")}>
                            <span className="block text-[10px] uppercase tracking-wide text-muted-foreground sm:hidden">Saved</span>
                            {fmt(r.saved)}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </CollapsibleContent>
          </div>
        </Collapsible>}

        {/* Single footer line — quarterly target context + bucket-aware rates */}
        {showFooter && <p className="text-[11px] sm:text-xs text-muted-foreground leading-relaxed">
          Quarterly target based on Current + Planned income
          {(typeof personalBucketRate === "number" && Number.isFinite(personalBucketRate)) ||
          (typeof businessBucketRate === "number" && Number.isFinite(businessBucketRate)) ? (
            <>
              {" "}· Personal:{" "}
              <span className="text-foreground/80 font-medium tabular-nums">
                {(personalBucketRate ?? 0).toFixed(1)}%
              </span>{" "}
              · Business:{" "}
              <span className="text-foreground/80 font-medium tabular-nums">
                {(businessBucketRate ?? 0).toFixed(1)}%
              </span>
            </>
          ) : typeof effectiveTaxRate === "number" && Number.isFinite(effectiveTaxRate) ? (
            <> · Effective Tax Rate: <span className="text-foreground/80 font-medium tabular-nums">{effectiveTaxRate.toFixed(1)}%</span></>
          ) : null}
        </p>}

        {/* Quarter navigation affordance */}
        {showQuarterNavigation && <div className="absolute bottom-2 right-2 flex items-center gap-0.5 text-muted-foreground">
          <button
            type="button"
            onClick={goPrev}
            disabled={!canGoPrev}
            className="h-7 w-7 inline-flex items-center justify-center rounded-md hover:bg-accent/50 hover:text-foreground transition-colors disabled:opacity-30 disabled:pointer-events-none"
            aria-label="Previous quarter"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          {!isCurrentQuarter && (
            <span className="text-[10px] tabular-nums px-1">{q.label} {view.year}</span>
          )}
          <button
            type="button"
            onClick={goNext}
            disabled={!canGoNext}
            className="h-7 w-7 inline-flex items-center justify-center rounded-md hover:bg-accent/50 hover:text-foreground transition-colors disabled:opacity-30 disabled:pointer-events-none"
            aria-label="Next quarter"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>}
      </CardContent>
    </Card>
  );
}
