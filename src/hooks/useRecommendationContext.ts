/**
 * ONE context for per-entry tax recommendations (the form preview and the
 * saved snapshot), so identical paycheck and household inputs always price
 * the same way:
 *
 *  - The entry is priced from the tax year of its OWN date — never from the
 *    year the page header happens to show.
 *  - The quarterly catch-up is priced from the active payment target's own
 *    tax year and reaches only entries dated in that year.
 *  - No recommendation exists while a saved input is still loading or failed
 *    to load: a failed request is never zero income, payments or reserves.
 */
import { useMemo } from "react";
import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { useQuarterRecommendationInput, type RecommendationInputStatus } from "@/hooks/useQuarterRecommendationInput";
import { buildQuarterRecommendation, getActivePaymentTarget } from "@/lib/quarterRecommendation";
import {
  computeCatchUpRecommendation,
  withCatchUpExplanation,
  countRemainingOpportunities,
  type CatchUpResult,
} from "@/lib/catchUpRecommendation";
import { currentTaxYear } from "@/lib/taxYearContext";

export interface RecommendationContextOptions {
  /** Edit mode: the saved record replaced by the draft being priced. */
  excludeTransactionId?: string | null;
  /** Tax year of the entry's own date. Omitted = the current local year. */
  taxYear?: number | null;
}

/** Status shared by every per-entry recommendation surface. */
export function resolveRecommendationStatus(parts: {
  estimateLoading: boolean;
  estimateFailed: boolean;
  settingsLoading: boolean;
  settingsFailed: boolean;
  quarterStatus: RecommendationInputStatus;
}): RecommendationInputStatus {
  if (parts.estimateFailed || parts.settingsFailed || parts.quarterStatus === "unavailable") return "unavailable";
  if (parts.estimateLoading || parts.settingsLoading || parts.quarterStatus === "calculating") return "calculating";
  return "ready";
}

/** The catch-up reaches an entry only when it is dated in the quarter's own tax year. */
export function catchUpAppliesToEntryYear(entryTaxYear: number, targetTaxYear: number): boolean {
  return entryTaxYear === targetTaxYear;
}

export function useRecommendationContext(options: RecommendationContextOptions = {}) {
  const entryTaxYear = options.taxYear ?? currentTaxYear();
  const target = getActivePaymentTarget();
  const estimate = useTaxEstimate({
    excludeTransactionId: options.excludeTransactionId,
    taxYear: entryTaxYear,
  });
  const settingsQ = useTaxSettings();
  const quarterInput = useQuarterRecommendationInput({
    excludeTransactionId: options.excludeTransactionId,
    taxYear: target.year,
  });

  const status = resolveRecommendationStatus({
    estimateLoading: !!estimate.isLoading,
    estimateFailed: !!estimate.inputsFailed,
    settingsLoading: !!settingsQ.isLoading,
    settingsFailed: !!settingsQ.isError,
    quarterStatus: quarterInput.status,
  });
  const retry = () => {
    estimate.retryInputs?.();
    quarterInput.retryInputs?.();
    if (settingsQ.isError) void settingsQ.refetch?.();
  };

  const buildCatchUp = useMemo(() => {
    return (opts: { excludeRecommendationEntryIds?: string[]; additionalQuarterTarget?: number } = {}): CatchUpResult => {
      const extra = Math.max(0, opts.additionalQuarterTarget ?? 0);
      const quarterRec = buildQuarterRecommendation({
        ...quarterInput,
        year: target.year,
        quarter: target.quarter,
        ...(opts.excludeRecommendationEntryIds?.length
          ? { excludeRecommendationEntryIds: opts.excludeRecommendationEntryIds }
          : {}),
      });
      const remainingOpportunities = countRemainingOpportunities(
        quarterInput.projectedPaychecks,
        new Date(),
        quarterRec.deadline,
      );
      const result = computeCatchUpRecommendation({
        quarterTarget: quarterRec.quarterTarget + extra,
        coveredSoFar: quarterRec.progressAmount,
        remainingOpportunities,
        expectedOrdinaryCoverage: quarterRec.expectedOrdinaryCoverage,
        // Without the baseline, "estimate increased" can never be classified.
        baselineQuarterTarget: quarterRec.baselineQuarterTarget,
      });
      return extra > 0
        ? withCatchUpExplanation(result, quarterRec, quarterRec.quarterTarget + extra)
        : withCatchUpExplanation(result, quarterRec);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quarterInput, target.year, target.quarter]);

  /** Live quarter shortfall spread across the paychecks still ahead (prospective only). */
  const catchUpContext = useMemo<CatchUpResult>(() => buildCatchUp(), [buildCatchUp]);

  /** Catch-up dollars this entry may carry: 0 outside the quarter's tax year or before inputs are ready. */
  const entryCatchUpAmount =
    status === "ready" && catchUpAppliesToEntryYear(entryTaxYear, target.year)
      ? Math.max(0, catchUpContext.quarterlyAdjustmentAmount)
      : 0;

  return {
    ...estimate,
    settings: settingsQ.data,
    quarterInput,
    catchUpContext,
    buildCatchUp,
    entryCatchUpAmount,
    entryTaxYear,
    status,
    retry,
    /** Payments this year not marked Federal or State (see federalCoverage.ts). */
    unclassifiedPayments: Number(quarterInput.unclassifiedPayments) || 0,
    unclassifiedPaymentsTaxYear: quarterInput.taxYear ?? target.year,
  };
}
