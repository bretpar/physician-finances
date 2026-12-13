/**
 * Planned (not yet recorded) Income Planner paychecks and bonuses that a
 * combined bank deposit may pay. Read-only: it reuses the Planner's own
 * year-scoped occurrence set and the Planner's own "record income" payload,
 * so recording a bonus here creates exactly what the Planner would.
 */
import { useCallback, useMemo } from "react";
import { useCompanies } from "@/contexts/CompanyContext";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useTransactions } from "@/hooks/useTransactions";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks,
  resolveOccurrenceDetail, useManualPlannerConvert, usePlannerConversions, useProjectedBonuses,
  useProjectedStreams, useStreamOverrides, type ProjectedPaycheck, healthcarePretaxByStream } from "@/hooks/useProjectedIncome";
import { employerMatchFormulaByStream } from "@/lib/employerMatchPaycheck";

export type ManualConvertInput = Parameters<ReturnType<typeof useManualPlannerConvert>["mutateAsync"]>[0];

export interface PlannedAllocationCandidate {
  key: string;
  occurrence: ProjectedPaycheck;
  date: string;
  label: string;
  isBonus: boolean;
  /** Planner estimate — not payroll-confirmed. */
  estimatedGross: number;
  /** Planner estimate of the net deposit. */
  expectedNet: number;
}

const BUSINESS_TYPES = new Set(["1099", "k1", "1099_schedule_c", "k1_partnership", "scorp_distribution"]);

export function usePlannerAllocationCandidates(year: number | null) {
  const { companies, closureLookup } = useCompanies();
  const { data: streams } = useProjectedStreams();
  const { data: bonuses } = useProjectedBonuses();
  const { data: overrides } = useStreamOverrides();
  const { data: plannerConversions } = usePlannerConversions();
  const { data: incomeEntries } = useIncomeEntries();
  const { data: transactions } = useTransactions();

  const candidates = useMemo<PlannedAllocationCandidate[]>(() => {
    if (!year || !streams || !bonuses) return [];
    const businessTxs = (transactions || [])
      .filter((t) => t.transaction_type === "income")
      .map((t) => ({
        id: t.id,
        transaction_date: t.transaction_date,
        vendor: t.vendor,
        amount: Number(t.amount),
        source_id: t.source_id,
        status: t.status,
        transaction_type: t.transaction_type,
        origin_type: (t as any).origin_type ?? null,
        origin_planner_conversion_id: (t as any).origin_planner_conversion_id ?? null,
      }));
    // Same occurrence set the Income Planner shows for this year.
    const all = generateYearScopedProjectedPaychecks(
      streams, bonuses, (incomeEntries || []) as any, overrides || [], plannerConversions || [], businessTxs as any,
      employerRetirementReducesByStream(streams, companies), closureLookup,
      employerMatchFormulaByStream(streams, companies), fsaConfigsByStream(streams, companies), year,
      healthcarePretaxByStream(streams, companies), companies as any,
    );
    return all
      .filter((p) => !p.isSkipped && (p.matchStatus === "past_due" || p.matchStatus === "active" || p.matchStatus === "suggested"))
      .filter((p) => !BUSINESS_TYPES.has(String(p.streamCompanyType || "").toLowerCase()))
      .map((p) => ({
        key: `planned:${p.bonusEventId ? `bonus:${p.bonusEventId}` : `${p.streamId}:${p.date}`}`,
        occurrence: p,
        date: p.date,
        label: p.label,
        isBonus: p.type === "bonus",
        estimatedGross: Number(p.grossAmount) || 0,
        expectedNet: Math.max(0, Number(p.netAmount) || 0),
      }));
  }, [year, streams, bonuses, overrides, plannerConversions, incomeEntries, transactions, companies, closureLookup]);

  /** The Planner's own "record income" payload for a Personal Income paycheck. */
  const buildConvertInput = useCallback((p: ProjectedPaycheck): ManualConvertInput => {
    const stream = (streams || []).find((s) => s.id === p.streamId);
    const override = (overrides || []).find(
      (o) => o.stream_id === p.streamId && (o.override_date === p.date || o.new_date === p.date),
    );
    const detail = stream ? resolveOccurrenceDetail(stream, override) : null;
    return {
      streamId: p.streamId,
      bonusEventId: p.bonusEventId ?? null,
      occurrenceDate: p.date,
      ledgerBucket: "personal",
      label: p.label,
      sourceId: p.streamSourceId ?? null,
      incomeType: p.streamCompanyType || "w2",
      uiIncomeSubtype: p.streamCompanyType ?? null,
      grossAmount: p.grossAmount,
      taxesWithheld: p.taxesWithheld,
      preTaxDeductions: p.preTaxDeductions,
      fsaDeductions: p.fsaDeductions,
      hasDetailedBreakdown: Boolean(detail?.hasDetailedBreakdown),
      stateSeparate: Boolean(p.stateSeparate ?? detail?.stateSeparate),
      existingTransactionId: null,
      retirement401k: p.retirement401k,
      // A formula estimate is never saved as an actual employer contribution here.
      employerRetirementContribution: p.employerMatchEstimated ? 0 : Number(p.employerRetirementContribution ?? 0),
      employerMatchEstimated: !!p.employerMatchEstimated,
      employerRetirementReducesPaycheck: stream
        ? !!employerRetirementReducesByStream([stream], companies)[stream.id]
        : false,
      healthcareDeduction: p.healthcareDeduction,
      hsaContribution: p.hsaContribution,
      federalWithholding: Number(detail?.federalWithholding ?? stream?.federal_withholding ?? 0),
      stateWithholding: Number(detail?.stateWithholding ?? stream?.state_withholding ?? 0),
      ssWithholding: Number(detail?.ssWithholding ?? stream?.ss_withholding ?? 0),
      medicareWithholding: Number(detail?.medicareWithholding ?? stream?.medicare_withholding ?? 0),
      additionalTaxReserve: Number(detail?.additionalTaxReserve ?? stream?.additional_tax_reserve ?? 0),
      isBonus: p.type === "bonus",
    };
  }, [streams, overrides, companies]);

  return { candidates, buildConvertInput };
}
