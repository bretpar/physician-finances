/**
 * The draft staged over COPIES of the saved schedules and priced for its
 * year with the Planner's own generator and the shared annual preview. One
 * source for every wizard page, so page 2 and page 3 always show the same
 * paychecks. Saved schedules, paychecks and settings are never changed.
 */
import { useMemo } from "react";
import { useCompanies } from "@/contexts/CompanyContext";
import { useIncomeEntries } from "@/hooks/useIncome";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
  usePlannerConversions, useProjectedBonuses, useProjectedStreams, useStreamOverrides, type ProjectedPaycheck,
} from "@/hooks/useProjectedIncome";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { buildAnnualFinancialPreview, emptyPreviewAmounts, type AnnualFinancialPreview, type PreviewAmounts } from "@/lib/annualFinancialPreview";
import { k1CashRow, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany, type SetupSource } from "@/lib/annualSetup";
import { buildSetupRetirementSummary, type SetupRetirementSummary } from "@/lib/annualSetupRetirement";
import { employeeDeferralExclusionLimits } from "@/lib/employeeDeferralExclusion";
import { employerMatchFormulaByStream } from "@/lib/employerMatchPaycheck";
import { getTodayLocalDateString } from "@/lib/localDate";

/** Recorded (matched, converted), awaiting review and still-planned occurrences: the whole year, each paycheck once. */
export const SETUP_PREVIEW_STATUSES = ["active", "suggested", "matched", "converted"] as const;

export function useStagedSetupYear(draft: AnnualSetupDraft, companies: ReadonlyArray<SetupCompany>) {
  const year = draft.targetYear;
  const { closureLookup } = useCompanies();
  const { data: streams } = useProjectedStreams();
  const { data: bonuses } = useProjectedBonuses();
  const { data: overrides } = useStreamOverrides();
  const { data: conversions } = usePlannerConversions();
  const { data: incomeEntries } = useIncomeEntries();
  const { data: taxSettings } = useTaxSettings();
  const dateOfBirth = (taxSettings as any)?.dateOfBirth ?? null;

  const staged = useMemo(() => {
    const lastRecordedDateByStream: Record<string, string | undefined> = {};
    for (const c of conversions ?? []) {
      if (!c.stream_id || c.bonus_event_id || (!c.income_entry_id && !c.transaction_id)) continue;
      if (!lastRecordedDateByStream[c.stream_id] || c.occurrence_date > lastRecordedDateByStream[c.stream_id]!) lastRecordedDateByStream[c.stream_id] = c.occurrence_date;
    }
    return stageAnnualSetup(draft, { streams: streams ?? [], bonuses: bonuses ?? [], companies, lastRecordedDateByStream });
  }, [draft, streams, bonuses, companies, conversions]);

  const priced = useMemo<{ paychecks: ProjectedPaycheck[]; preview: AnnualFinancialPreview; retirement: SetupRetirementSummary } | null>(() => {
    try {
      const sc = staged.companies as any[];
      const paychecks = generateYearScopedProjectedPaychecks(
        staged.streams, staged.bonuses, (incomeEntries ?? []) as any, overrides ?? [], (conversions ?? []) as any, [],
        employerRetirementReducesByStream(staged.streams, sc), closureLookup, employerMatchFormulaByStream(staged.streams, sc),
        fsaConfigsByStream(staged.streams, sc), year, healthcarePretaxByStream(staged.streams, sc), sc,
      );
      // Your own limit includes the age-based catch-up; a spouse's date of birth is not saved.
      const limits = employeeDeferralExclusionLimits(year, dateOfBirth);
      const preview = buildAnnualFinancialPreview({
        taxYear: year, filingStatus: (draft.taxProfile.filingStatus || "single") as any, paychecks, streams: staged.streams, companies: sc,
        incomeEntries: (incomeEntries ?? []) as any, conversions: (conversions ?? []) as any,
        employeeDeferralLimit: Number.isFinite(limits.primary) ? limits : undefined,
        // Full year: every recorded paycheck (at its saved amounts) plus what is still planned, each once.
        includeStatuses: SETUP_PREVIEW_STATUSES, includeUnlinkedRecorded: true,
      });
      const today = getTodayLocalDateString();
      const retirement = buildSetupRetirementSummary({
        draft, staged, paychecks, preview, incomeEntries: (incomeEntries ?? []) as any,
        sharedLimit: limits, governmental457Limit: limits,
        effectiveFrom: today > `${year}-01-01` ? today : `${year}-01-01`,
      });
      return { paychecks, preview, retirement };
    } catch {
      // The year figures are informational; the per-paycheck figures still show.
      return null;
    }
  }, [staged, incomeEntries, overrides, conversions, closureLookup, year, draft, dateOfBirth]);

  const yearByStream = useMemo(() => {
    const out = new Map<string, PreviewAmounts>();
    if (!priced) return out;
    const sourceByStream = new Map<string, SetupSource>();
    for (const s of draft.sources) for (const id of staged.streamIdsBySource[s.key] ?? []) sourceByStream.set(id, s);
    for (const raw of priced.preview.paychecks) {
      // K-1: cash follows the distribution; the taxable allocation is untouched.
      const row = k1CashRow(raw, sourceByStream.get(raw.streamId));
      const sum = out.get(row.streamId) ?? emptyPreviewAmounts();
      for (const k of Object.keys(sum) as Array<keyof PreviewAmounts>) sum[k] = Math.round((sum[k] + (Number(row[k]) || 0)) * 100) / 100;
      out.set(row.streamId, sum);
    }
    return out;
  }, [priced, draft.sources, staged]);

  /** The year's totals of every schedule one source reads in the staged plan. */
  const yearFor = (source: SetupSource): PreviewAmounts | null => {
    let total: PreviewAmounts | null = null;
    for (const id of staged.streamIdsBySource[source.key] ?? []) {
      const row = yearByStream.get(id);
      if (!row) continue;
      total = total ?? emptyPreviewAmounts();
      for (const k of Object.keys(total) as Array<keyof PreviewAmounts>) total[k] = Math.round((total[k] + row[k]) * 100) / 100;
    }
    return total;
  };

  return { staged, preview: priced?.preview ?? null, retirement: priced?.retirement ?? null, yearFor, incomeEntries: (incomeEntries ?? []) as any[] };
}
