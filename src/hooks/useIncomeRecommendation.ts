/**
 * Smart Income Recommendation Engine
 * 
 * Calculates per-entry tax reserve guidance for income entries.
 *
 * This intentionally does NOT spread annual or quarterly shortfalls across
 * future paychecks. Each recommendation answers: based on this entry's taxable
 * base and selected effective tax rate, how much extra should be saved after
 * taxes already withheld on this entry?
 */

import type { K1TaxTreatment } from "@/lib/k1TaxTreatment";
import { useMemo } from "react";
import { isW2FilingType } from "@/lib/filingTypes";
import { computeCanonicalEventRecommendation } from "@/lib/canonicalEventRecommendation";
import type { EventTaxTarget } from "@/lib/taxAllocation";
import { useRecommendationContext } from "@/hooks/useRecommendationContext";
import type { CatchUpResult, CoverageStatus } from "@/lib/catchUpRecommendation";

export type RecommendationStatus = "ahead" | "on_track" | "behind";
export type RecommendationConfidence = "high" | "estimated" | "low";

export interface IncomeRecommendation {
  /** Base tax estimate for this specific paycheck */
  baseTaxEstimate: number;
  /** Per-entry tax target before subtracting taxes already withheld */
  dynamicTaxRecommendation: number;
  /** Prospective catch-up folded into this paycheck's recommendation. */
  quarterlyAdjustmentAmount: number;
  /** Employee SS+Medicare removed from the credit (never offsets income tax). */
  ficaExcludedFromCredits: number;
  /** Detailed 5-value coverage status for this quarter. */
  coverageStatus: CoverageStatus;
  /** Short status label. */
  statusHeadline: string;
  /** Plain-language explanation (distinguishes a moved estimate from undersaving). */
  statusDetail: string;
  /** Quarter-level catch-up context. */
  catchUp: CatchUpResult;
  /** Per-entry tax target before subtracting taxes already withheld */
  totalSuggestedReserve: number;
  /** User's status for next estimated payment */
  recommendationStatus: RecommendationStatus;
  /** Shortfall (positive) or surplus (negative) for next estimated payment */
  shortfallOrSurplus: number;
  /** Total shortfall needed by the next deadline (always exact) */
  totalShortfallByDeadline: number;
  /** Recommended additional tax reserve per income event */
  recommendedAdditionalReserve: number;
  /** Number of projected income events before deadline (0 if using fallback) */
  projectedEventsBeforeDeadline: number;
  /** Whether recommendation is based on projected income or a fallback */
  confidence: RecommendationConfidence;
  /** Human-readable explanation of how the spread was calculated */
  spreadExplanation: string;
  /** Effective tax rate used */
  effectiveRate: number;
  /** Method label */
  methodLabel: string;
  /** Whether dynamic features are enabled */
  isDynamicEnabled: boolean;
  /** Next quarterly deadline label */
  nextDeadlineLabel: string;
  /** This event's share of the canonical annual liability (before coverage). */
  eventTaxTarget: number;
  /** Component split of that share (federal / state / SE / business state). */
  allocatedEventTax: EventTaxTarget;
  /** True when a W-2 deficit is delivered via the annual W-4 instead of savings. */
  fundedByAnnualW4: boolean;
  /** State withholding actually credited (capped at this event's state tax). */
  creditedStateWithholding: number;
  /** Federal income-tax withholding credited (FICA excluded). */
  creditedFederalWithholding: number;
  /** Federal part of this event assigned to paycheck withholding (payroll election); 0 otherwise. */
  fundedThroughPayroll: number;
}

interface RecommendationInput {
  grossIncome: number;
  incomeType: string;
  incomeBucket?: "personal" | "business";
  federalWithheld: number;
  stateWithheld: number;
  retirement401k: number;
  /** Employer Solo 401(k) — federal deduction only, never reduces SE tax base. */
  employerRetirement401k?: number;
  preTaxDeductions: number;
  /** HSA / SE health insurance — federal deduction only, never the SE base. */
  federalOnlyDeductions?: number;
  /** Employee SS+Medicare included in `federalWithheld`; excluded from credit. */
  ficaWithheldNotCredited?: number;
  /** Whether state income tax is part of the target (gates the state credit). */
  stateTaxIncludedInTarget?: boolean;
  /** Explicit catch-up; omit for the live quarterly shortfall, 0 to opt out. */
  catchUpAmount?: number;
  companyId?: string | null;
  applyBusinessStateTax?: boolean | null;
  includeSETaxInRecommendation?: boolean | null;
  /** Canonical K-1 treatment — source of truth for K-1 SE-tax eligibility. */
  k1TaxTreatment?: K1TaxTreatment | null;
  /** False for historical events — they never receive future catch-up dollars. */
  isFutureOpportunity?: boolean;
  /** Explicit SE-tax override (K-1 active/passive), same as the preview hook. */
  isSelfEmploymentTaxable?: boolean | null;
}

export interface IncomeRecommendationOptions {
  /** Existing transaction replaced by the edit — same context as the preview. */
  excludeTransactionId?: string | null;
  /** Tax year of the entry's own date; omitted = the current local year. */
  taxYear?: number | null;
}

// getNextQuarterDeadline now lives in src/lib/quarters.ts (shared helper).

export function useIncomeRecommendation(options: IncomeRecommendationOptions = {}) {
  // Same context as the form preview (useWithholdingRecommendation): entry
  // priced from its own tax year, one catch-up calculation, one readiness.
  const ctx = useRecommendationContext(options);
  const { actualEstimate, currentPaceEstimate, forecastEstimate, actualDebug, currentPaceDebug, forecastDebug, settings, catchUpContext, buildCatchUp, entryCatchUpAmount, status } = ctx;
  const isLoading = status === "calculating";

  /**
   * Same quarter status as `catchUpContext`, but with the recommendation that
   * the just-saved income event generated excluded from the prior-compliance
   * baseline. Without this, a brand-new (not yet acted on) recommendation makes
   * "estimate increased" unreachable and the UI falls back to generic copy.
   */
  const getCatchUpExcludingEntry = useMemo(() => {
    return (
      incomeEntryId?: string | null,
      opts?: { additionalQuarterTarget?: number },
    ): CatchUpResult => {
      const extra = Math.max(0, opts?.additionalQuarterTarget ?? 0);
      if (!incomeEntryId && extra <= 0) return catchUpContext;
      // The caller runs immediately after saving the new income event, so the
      // cached quarter data still predates it. `additionalQuarterTarget` adds
      // the brand-new event's tax target so the moved target is visible here.
      return buildCatchUp({
        excludeRecommendationEntryIds: incomeEntryId ? [incomeEntryId] : undefined,
        additionalQuarterTarget: extra,
      });
    };
  }, [buildCatchUp, catchUpContext]);


  const getRecommendation = useMemo(() => {
    return (input: RecommendationInput): IncomeRecommendation | null => {
      const {
        grossIncome,
        incomeType,
        incomeBucket,
        federalWithheld,
        stateWithheld,
        retirement401k,
        preTaxDeductions,
        companyId,
        applyBusinessStateTax,
        includeSETaxInRecommendation,
        k1TaxTreatment,
      } = input;

      // No recommendation from inputs that are still loading or failed to load.
      if (status !== "ready") return null;
      if (!settings || grossIncome <= 0) return null;

      const isW2 = isW2FilingType(incomeType);
      const resolvedBucket = incomeBucket ?? (isW2 ? "personal" : "business");
      const withholdingMethod = settings.withholdingMethod || "dynamic_planner";
      // Same estimate/debug selection as useWithholdingRecommendation (the
      // preview), so preview and save price the event in one context.
      const isFlat = withholdingMethod === "flat_estimate";
      const estimate = isFlat
        ? (forecastEstimate ?? currentPaceEstimate ?? actualEstimate)
        : withholdingMethod === "dynamic_planner"
          ? forecastEstimate
          : (currentPaceEstimate ?? actualEstimate);
      const debug = isFlat
        ? (forecastDebug ?? currentPaceDebug ?? actualDebug)
        : withholdingMethod === "dynamic_planner"
          ? forecastDebug
          : (currentPaceDebug ?? actualDebug);
      if (!isFlat && !estimate) return null;

      // FICA is never an income-tax credit; state counts only when it is part
      // of the target.
      const ficaExcludedFromCredits = Math.max(0, Number(input.ficaWithheldNotCredited) || 0);
      const creditedFederal = Math.max(0, federalWithheld - ficaExcludedFromCredits);
      const creditedState = input.stateTaxIncludedInTarget === false ? 0 : stateWithheld;

      const requestedCatchUp =
        input.catchUpAmount != null
          ? Math.max(0, input.catchUpAmount)
          : entryCatchUpAmount;

      // ONE canonical source of truth, shared with useWithholdingRecommendation.
      const canonical = computeCanonicalEventRecommendation({
        estimate: estimate ?? actualEstimate,
        taxSettings: settings,
        incomeType,
        incomeBucket: resolvedBucket,
        grossIncome,
        retirement401k,
        employerRetirement401k: input.employerRetirement401k,
        preTaxDeductions,
        federalOnlyDeductions: input.federalOnlyDeductions,
        // State withholding credits only this event's state tax (capped).
        stateWithholding: creditedState,
        companyId,
        applyBusinessStateTax,
        includeSETaxInRecommendation,
        k1TaxTreatment,
        isSelfEmploymentTaxable: input.isSelfEmploymentTaxable,
        actualEstimate,
        filingStatus: (settings as any)?.filingStatus ?? undefined,
        creditedWithholding: creditedFederal,
        catchUpAmount: requestedCatchUp,
        isFutureOpportunity: input.isFutureOpportunity,
        w2FundingMethod: (settings as any)?.w2PaycheckRecMethod ?? "annual_w4",
        annualRemainingTax: isFlat ? undefined : Number(debug?.remainingTaxDue ?? 0),
        forceFlatRatePct: isFlat ? undefined : null,
      });
      if (!canonical) return null;

      const baseTaxEstimate = canonical.eventTaxTarget;
      const quarterlyAdjustmentAmount = canonical.catchUpApplied;
      const recommendationStatus: RecommendationStatus = catchUpContext.legacyStatus;
      const spreadExplanation =
        quarterlyAdjustmentAmount > 0
          ? `This paycheck plus a catch-up share of this quarter's shortfall, spread across your remaining ${catchUpContext.remainingOpportunities} paycheck(s)`
          : "Based on this paycheck only";

      return {
        baseTaxEstimate,
        dynamicTaxRecommendation: baseTaxEstimate,
        quarterlyAdjustmentAmount,
        totalSuggestedReserve: canonical.totalSuggestedReserve,
        recommendationStatus,
        shortfallOrSurplus: catchUpContext.shortfallOrSurplus,
        totalShortfallByDeadline: catchUpContext.totalShortfallByDeadline,
        recommendedAdditionalReserve: canonical.recommendedWithholding,
        ficaExcludedFromCredits,
        coverageStatus: catchUpContext.recommendationStatus,
        statusHeadline: catchUpContext.statusHeadline,
        statusDetail: catchUpContext.statusDetail,
        catchUp: catchUpContext,
        eventTaxTarget: canonical.eventTaxTarget,
        allocatedEventTax: canonical.target,
        fundedByAnnualW4: canonical.fundedByAnnualW4,
        creditedStateWithholding: canonical.creditedStateWithholding,
        creditedFederalWithholding: canonical.creditedFederalWithholding,
        fundedThroughPayroll: canonical.fundedThroughPayroll,
        projectedEventsBeforeDeadline: catchUpContext.remainingOpportunities,
        confidence: "high",
        spreadExplanation,
        effectiveRate: canonical.rateBreakdown.rate,
        methodLabel: canonical.methodLabel,
        isDynamicEnabled: quarterlyAdjustmentAmount > 0,
        nextDeadlineLabel: "this paycheck",
      };
    };
  }, [actualEstimate, currentPaceEstimate, forecastEstimate, actualDebug, currentPaceDebug, forecastDebug, settings, catchUpContext, entryCatchUpAmount, status]);

  return {
    getRecommendation, getCatchUpExcludingEntry, isLoading,
    /** "ready" only when every saved input loaded successfully. */
    status,
    retry: ctx.retry,
    unclassifiedPayments: ctx.unclassifiedPayments,
  };
}

/** Stored when no recommendation could be calculated at save time. */
export const RECOMMENDATION_STATUS_UNAVAILABLE = "unavailable" as const;
export type RecommendationSnapshotStatus = RecommendationStatus | typeof RECOMMENDATION_STATUS_UNAVAILABLE;

/** True for a saved row whose recommendation was never calculated. */
export function isUnavailableRecommendationSnapshot(
  row: { recommendation_status?: string | null } | null | undefined,
): boolean {
  return row?.recommendation_status === RECOMMENDATION_STATUS_UNAVAILABLE;
}

/**
 * Recommendation fields stored with a saved income entry.
 *
 * The record itself can always be saved. When no recommendation could be
 * calculated because saved records were still loading or failed to load:
 *  - an EDIT keeps the values already saved on the record (nothing is written);
 *  - a NEW record stores the explicit `unavailable` status — never a
 *    calculated $0 / on_track, which would read as "nothing to set aside".
 * A calculated recommendation, including a genuine $0, is stored as is.
 */
export function recommendationSnapshotFields(
  rec: IncomeRecommendation | null,
  opts: { keepSaved: boolean; unavailable?: boolean },
): {
  base_tax_estimate?: number;
  dynamic_tax_recommendation?: number;
  quarterly_adjustment_amount?: number;
  recommendation_status?: RecommendationSnapshotStatus;
} {
  if (!rec && opts.keepSaved) return {};
  if (!rec && opts.unavailable) {
    return {
      base_tax_estimate: 0,
      dynamic_tax_recommendation: 0,
      quarterly_adjustment_amount: 0,
      recommendation_status: RECOMMENDATION_STATUS_UNAVAILABLE,
    };
  }
  return {
    base_tax_estimate: rec?.baseTaxEstimate || 0,
    dynamic_tax_recommendation: rec?.dynamicTaxRecommendation || 0,
    quarterly_adjustment_amount: rec?.quarterlyAdjustmentAmount || 0,
    recommendation_status: rec?.recommendationStatus || "on_track",
  };
}
