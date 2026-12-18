import { currentTaxYear } from "@/lib/taxYearContext";
import { companiesForTaxYear } from "@/lib/companyYearElections";
/**
 * useW4Calculation
 *
 * Shared W-4 annual gap calculation. Extracted from W4PaycheckAdjustmentCard
 * so both the W-4 Calculator card and the Personal Income paycheck guide can
 * use the SAME annual-gap value without duplicating logic. The Personal
 * Income page uses it to decide whether to surface "no extra W-4 withholding
 * recommended" vs a W-4-style per-paycheck extra.
 *
 * Returns the same `effectiveRows`, `allocations`, `signedAnnualGap`,
 * `remainingW4Gap` (= floored at 0), and `totalExtraThroughYearEnd` that the
 * W-4 card already shows; PersonalIncome only consumes the summary fields.
 */
import { closureWindowForYear } from "@/lib/companyClosure";
import { getTodayLocalDateString } from "@/lib/localDate";
import { useMemo, useRef } from "react";
import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useTaxSettings, useUpdateTaxSettings } from "@/hooks/useTaxSettings";
import { useTaxPayments } from "@/hooks/useTaxPayments";
import { buildPaymentsByJurisdiction } from "@/lib/federalCoverage";
import { isRemainingPlannerOccurrence, resolveRemainingPaychecks, classifyPlannerOccurrence, type UnresolvedPlannerOccurrence } from "@/lib/w4PlannerScope";
import { useCompanies } from "@/contexts/CompanyContext";
import {
  useProjectedStreams,
  useProjectedBonuses,
  useStreamOverrides,
  usePlannerConversions,
  generateYearScopedProjectedPaychecks,
  type ProjectedIncomeStream,
} from "@/hooks/useProjectedIncome";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useTransactions } from "@/hooks/useTransactions";
import { getFederalIncomeTaxWithheld } from "@/lib/federalWithholding";
import { getCanonicalBucketRatePct, buildAllocationFromEstimate } from "@/lib/canonicalEventRecommendation";
import {
  buildFederalFundingPlan,
  payrollWithholdingCapacity,
  type FederalFundingPlan,
} from "@/lib/sourceFundingPlan";
import {
  buildW4Reconciliation,
  type W4Reconciliation,
} from "@/lib/w4Reconciliation";


import { normalizeFilingType, isW2FilingType } from "@/lib/filingTypes";
import { buildAnnualW4Plan, type AnnualW4Plan } from "@/lib/w4AnnualPlan";
import {
  buildEmployerW4Recommendations,
  allocateStableW4Targets,
  summarizeW4Allocation,
  resolveCurrentExtraW4,
  W4_PRACTICAL_WITHHOLDING_SHARE,
  type W4AllocationSummary,
  type EmployerW4Recommendation,
} from "@/lib/w4CurrentWithholding";
import {
  buildYtdFallbackEmployerRows,
  buildCompanyOnlyEmployerRows,
  computeAllocations,
  defaultRemainingPaychecks,
  detectFrequencyFromDates,
  groupW2StreamsByEmployer,
  isYtdCatchupEntry,
  normalizeEmployerName,
  paychecksFromLastDate,
  type Allocation,
  type W4GapInputs,
} from "@/components/tax/W4PaycheckAdjustmentCard";

function isW2Stream(s: ProjectedIncomeStream): boolean {
  const ft = normalizeFilingType(s.company_type);
  return ft === "w2" || ft === "scorp_w2";
}

export interface W4CalculationResult {
  effectiveRows: any[];
  /** Planned paychecks this year that still need a record, a confirmed match or a skip. Display only. */
  unresolvedOccurrences: UnresolvedPlannerOccurrence[];
  allocations: Allocation[];
  signedAnnualGap: number;
  remainingW4Gap: number;
  totalExtraThroughYearEnd: number;
  totalRemainingW2Gross: number;
  w4GapInputs: W4GapInputs;
  /** True when there's enough W-2 data (saved companies, streams, or YTD) to compute a recommendation. */
  hasW2Data: boolean;
  countPlannedNonW2Reserves: boolean;
  setCountPlannedNonW2Reserves: (v: boolean) => void;
  projectedHouseholdGross: number;
  projectedFederalWithholding: number;
  annualTaxGap: number;
  annualTaxSurplus: number;
  /** Canonical annual allocation the W-4 gap is derived from. */
  allocation: ReturnType<typeof buildAllocationFromEstimate>;
  /** Federal-only funding plan. `payroll.remainingGap` === `remainingW4Gap`. */
  federalFunding: FederalFundingPlan;
  /** Explicit election: fund federal business tax through W-2 withholding. */
  fundBusinessTaxThroughPayroll: boolean;
  setFundBusinessTaxThroughPayroll: (v: boolean) => void;
  /** Per-employer targets reconciled to the household payroll funding target. */
  allocationSummary: W4AllocationSummary;
  /** Recorded estimated payments that are NOT federal credits (shown, never counted). */
  excludedStatePayments: number;
  excludedUnclassifiedPayments: number;
  /** Federal business tax that business reserves must still fund (0 when funded through payroll). */
  businessRemainingNeed: number;
  /** Display-only: remaining business gross × canonical bucket rate. */
  projectedPlannedFutureBusinessReserves: number;
  /** Per-employer recommendation net of that employer's current W-4 extra. */
  employerW4Recommendations: EmployerW4Recommendation<any>[];
  /** Projected FEDERAL liability for the year (income tax, SE tax, NIIT, Additional Medicare). */
  projectedTotalTax: number;
  /** Canonical reconciliation — the exact rows the card must render. */
  reconciliation: W4Reconciliation;
  /** Federal income tax withheld to date. Never state, never FICA. */
  taxesAlreadyWithheld: number;
  actualTaxSavedOrPaid: number;
  estimatedPaymentsMade: number;
  /** Projected future W-2 withholding EXCLUDING current Step 4(c). */
  projectedFutureBaselineW2Withholding: number;
  /** Current Step 4(c) across all remaining paychecks (counted once). */
  currentExtraW4FutureWithholding: number;
  /** Business reserves credited toward the gap (0 when the toggle is off). */
  plannedFutureBusinessReservesCounted: number;
  /** Total future W-2 federal withholding required (Step-4(c)-invariant). */
  requiredFutureW2Withholding: number;
  /** True when the household has 1099/K-1/business income. */
  hasNonW2Income: boolean;
  /** True while any saved input is still loading — show "calculating", never an amount. */
  isCalculating: boolean;
  /** True when payments applied to this year are not yet marked Federal or State. */
  provisional: boolean;
  /** False while calculating, unavailable or provisional: W-4 instructions must not be shown as final. */
  actionable: boolean;
  /** A saved input failed to load: no recommendation, show unavailable + retry. */
  unavailable: boolean;
  /** One readiness state shared by the W-4 Calculator and the Income paycheck guide. */
  status: "calculating" | "unavailable" | "provisional" | "ready";
  /** Re-request the inputs that failed. */
  retry: () => void;
  /** Tax year this calculation (and its payment warning) is about. */
  taxYear: number;
  /** Sustainable full-year Step 4(c) plan. Ignores what has already been withheld, paid or saved. */
  annualPlan: AnnualW4Plan;
}


export function useW4Calculation(options?: { taxYear?: number }): W4CalculationResult {
  // Default: the current year (catch-up, paycheck guides). Annual Planning may ask for an upcoming year.
  const taxYear = options?.taxYear ?? currentTaxYear();
  const { actualEstimate, currentPaceEstimate, forecastEstimate, forecastDebug, actualDebug, currentPaceDebug, onboardingForecast, isLoading: estimateLoading, inputsFailed, inputsRefreshing, retryInputs } = useTaxEstimate({ taxYear });
  const settledRef = useRef<W4CalculationResult | null>(null);
  const { data: settings, isLoading: settingsLoading } = useTaxSettings();
  const updateSettings = useUpdateTaxSettings();
  const { data: taxPayments, isLoading: paymentsLoading } = useTaxPayments();
  const { data: streams, isLoading: streamsLoading } = useProjectedStreams();
  const { data: bonuses, isLoading: bonusesLoading } = useProjectedBonuses();
  const { data: overrides, isLoading: overridesLoading } = useStreamOverrides();
  const { data: plannerConversions, isLoading: conversionsLoading } = usePlannerConversions();
  const { data: incomeEntries, isLoading: incomeLoading } = useIncomeEntries();
  const { data: transactions, isLoading: transactionsLoading } = useTransactions();
  const { companies: savedCompanies, closureLookup, loading: companiesLoading } = useCompanies();
  // Step 4(c) and the other W-4 entries as they stand in the year being calculated.
  const companies = useMemo(() => companiesForTaxYear(savedCompanies, taxYear), [savedCompanies, taxYear]);
  // No amount is actionable until every saved input has loaded once.
  const isCalculating = !!(estimateLoading || settingsLoading || paymentsLoading || streamsLoading || bonusesLoading
    || overridesLoading || conversionsLoading || incomeLoading || transactionsLoading
    || (companiesLoading && companies.length === 0));
  // Every query above is also an input of the estimate, so its readiness
  // covers them: a failed request is "unknown", never zero.
  const unavailable = !!inputsFailed;

  // The annual estimate selected by the user's withholding method. Single
  // source for BOTH the canonical allocation and every rate below.
  // The W-4 funds the REST OF THE YEAR, so the canonical allocation must come
  // from the SAME actual+planned forecast bundle as `selectedDebug` below.
  // Mixing bundles (allocation from current-pace, liability from forecast) made
  // the gap/targets go stale when planned 1099/K-1 income changed.
  const selectedEstimate =
    forecastEstimate ??
    ((settings?.withholdingMethod ?? "dynamic_planner") === "dynamic_planner"
      ? actualEstimate
      : (currentPaceEstimate ?? actualEstimate));

  // Canonical annual allocation: how much of the annual liability each source
  // owes. The W-4 gap below is derived from the W-2 slice of THIS, never from a
  // household residual.
  const allocation = useMemo(
    () => buildAllocationFromEstimate(selectedEstimate),
    [selectedEstimate],
  );

  // Display-only business reserve rate (used for the projected-reserve line).
  const businessReserveRate = getCanonicalBucketRatePct({
    estimate: selectedEstimate,
    taxSettings: settings,
    bucket: "business",
    incomeType: "1099",
  });

  // Local calendar day — a UTC date would roll over hours early in the evening.
  const todayStr = getTodayLocalDateString();

  // Whether the household has non-W-2 income (drives the business-reserve
  // toggle visibility on the card).
  const hasNonW2Income = useMemo(() => {
    const streamHasNonW2 = (streams || []).some((s) => {
      if (!s.is_active) return false;
      const ft = normalizeFilingType(s.company_type);
      return ft !== "w2" && ft !== "scorp_w2";
    });
    if (streamHasNonW2) return true;
    return (companies || []).some((c) => {
      const ft = normalizeFilingType(c.companyType);
      return ft !== "w2" && ft !== "scorp_w2";
    });
  }, [streams, companies]);


  const allProjected = useMemo(
    () =>
      generateYearScopedProjectedPaychecks(
        streams || [],
        bonuses || [],
        incomeEntries || [],
        overrides || [],
        plannerConversions || [],
        (transactions || []).map((t) => ({
          id: t.id,
          transaction_date: t.transaction_date,
          vendor: t.vendor || "",
          amount: Number(t.amount) || 0,
          source_id: (t as any).source_id ?? null,
          status: t.status,
          transaction_type: t.transaction_type,
        })),
        undefined,
        closureLookup,
        undefined,
        undefined,
        taxYear,
      ),
    [streams, bonuses, incomeEntries, overrides, plannerConversions, transactions, closureLookup, taxYear],
  );

  // ONE year-scoped occurrence set for remaining wages, withholding and
  // paycheck counts (same "active" rule as the tax forecast).
  const remainingOccurrences = useMemo(
    () => allProjected.filter((p) => isRemainingPlannerOccurrence(p, taxYear)),
    [allProjected, taxYear],
  );

  const detectionBySourceId = useMemo(() => {
    const year = String(taxYear);
    const bySource = new Map<string, string[]>();
    for (const e of incomeEntries || []) {
      const sid = (e as any).source_id as string | null;
      if (!sid) continue;
      const d = e.income_date;
      if (!d || !d.startsWith(year)) continue;
      if (!bySource.has(sid)) bySource.set(sid, []);
      bySource.get(sid)!.push(d);
    }
    const out = new Map<string, { frequency: string | null; lastDate: string | null }>();
    for (const [sid, dates] of bySource) {
      out.set(sid, detectFrequencyFromDates(dates));
    }
    return out;
  }, [incomeEntries, taxYear]);

  const employerRows = useMemo(() => {
    const w2Streams = (streams || []).filter((s) => s.is_active && isW2Stream(s));
    const futureDatesByStream = new Map<string, Set<string>>();
    for (const p of remainingOccurrences) {
      if (p.type !== "paycheck") continue;
      if (!futureDatesByStream.has(p.streamId)) futureDatesByStream.set(p.streamId, new Set());
      futureDatesByStream.get(p.streamId)!.add(p.date);
    }
    const groups = groupW2StreamsByEmployer(w2Streams, futureDatesByStream);

    return groups.map((g) => {
      let det: { frequency: string | null; lastDate: string | null } | null = null;
      for (const sid of g.uniqueSourceIds) {
        const d = detectionBySourceId.get(sid);
        if (d && (d.frequency || d.lastDate)) { det = d; break; }
      }
      if (!det) det = detectionBySourceId.get(g.primaryStreamId) ?? null;

      let remainingPaychecks = 0;
      let remainingGross = 0;
      let expectedNormalWithholding = 0;
      const includedSet = new Set(g.includedStreamIds);
      const seenPaycheckDates = new Set<string>();
      for (const p of remainingOccurrences) {
        if (!includedSet.has(p.streamId)) continue;
        if (p.type === "paycheck") {
          if (seenPaycheckDates.has(p.date)) continue;
          seenPaycheckDates.add(p.date);
          remainingPaychecks += 1;
        }
        remainingGross += Number(p.grossAmount || 0);
        // FEDERAL INCOME TAX ONLY. `taxesWithheld` is the canonical total
        // federal payroll tax (fed + SS + Medicare); crediting SS/Medicare
        // against the income-tax-only W-2 allocated responsibility would
        // understate the W-4 gap.
        expectedNormalWithholding += getFederalIncomeTaxWithheld({
          taxes_withheld: p.taxesWithheld,
          federal_withholding: p.federalWithholding,
          ss_withholding: p.ssWithholding,
          medicare_withholding: p.medicareWithholding,
        });
      }

      // ── Annual Planning only; the catch-up totals above are left as they are. ──
      const fedOf = (p: (typeof allProjected)[number]) => getFederalIncomeTaxWithheld({
        taxes_withheld: p.taxesWithheld,
        federal_withholding: p.federalWithholding,
        ss_withholding: p.ssWithholding,
        medicare_withholding: p.medicareWithholding,
      });
      const sigOf = (p: (typeof allProjected)[number]) =>
        `${p.date}|${Math.round(Number(p.grossAmount || 0) * 100)}|${Math.round(fedOf(p) * 100)}`;
      // A second, different paycheck on a pay date (for example supplemental
      // pay) that the loop above skipped. An identical copy stays skipped.
      let annualExtraRemainingGross = 0;
      {
        const dates = new Set<string>();
        const sigs = new Set<string>();
        for (const p of remainingOccurrences) {
          if (!includedSet.has(p.streamId) || p.type !== "paycheck") continue;
          const sig = sigOf(p);
          if (!dates.has(p.date)) { dates.add(p.date); sigs.add(sig); continue; }
          if (sigs.has(sig)) continue;
          sigs.add(sig);
          annualExtraRemainingGross += Number(p.grossAmount || 0);
        }
      }
      // The year's whole schedule, whatever has since been recorded: planned
      // values stay on completed occurrences, so this does not move with history.
      let plannerYearPaychecks = 0;
      let plannerYearPaycheckGross = 0;
      let plannerYearFedWithholding = 0;
      {
        const dates = new Set<string>();
        const sigs = new Set<string>();
        for (const p of allProjected) {
          if (!includedSet.has(p.streamId)) continue;
          const state = classifyPlannerOccurrence(p, taxYear);
          if (state === "skipped" || state === "outside_year") continue;
          if (p.type === "paycheck") {
            const sig = sigOf(p);
            if (dates.has(p.date) && sigs.has(sig)) continue;
            sigs.add(sig);
            if (!dates.has(p.date)) { dates.add(p.date); plannerYearPaychecks += 1; }
            plannerYearPaycheckGross += Number(p.grossAmount || 0);
          }
          plannerYearFedWithholding += fedOf(p);
        }
      }

      // Planned paychecks that are neither remaining nor completed: received
      // and awaiting confirmation (already counted through the recorded
      // paycheck) vs. date passed with nothing recorded (counted nowhere yet).
      let awaitingRecordPaychecks = 0;
      let awaitingRecordGross = 0;
      let receivedUnconfirmedPaychecks = 0;
      const unresolvedOccurrences: UnresolvedPlannerOccurrence[] = [];
      for (const p of allProjected) {
        if (!includedSet.has(p.streamId)) continue;
        const state = classifyPlannerOccurrence(p, taxYear);
        if (state === "awaiting_record") {
          awaitingRecordPaychecks += 1;
          awaitingRecordGross += Number(p.grossAmount || 0);
        } else if (state === "received_unconfirmed") {
          receivedUnconfirmedPaychecks += 1;
        }
        if (state === "awaiting_record" || state === "received_unconfirmed") {
          unresolvedOccurrences.push({
            streamId: p.streamId,
            date: p.date,
            employer: g.company || p.label,
            grossAmount: Number(p.grossAmount || 0),
            state,
            isBonus: p.type === "bonus",
            suggestedIncomeId: p.suggestedIncomeId,
            suggestedTransactionId: p.suggestedTransactionId,
            suggestedBucket: p.suggestedBucket,
          });
        }
      }

      return {
        unresolvedOccurrences,
        annualExtraRemainingGross,
        plannerYearPaychecks,
        plannerYearPaycheckGross,
        plannerYearFedWithholding,
        awaitingRecordPaychecks,
        awaitingRecordGross,
        receivedUnconfirmedPaychecks,
        streamId: g.employerKey,
        employerKey: g.employerKey,
        company: g.company,
        payFrequency: g.payFrequency,
        detectedFrequency: det?.frequency ?? null,
        lastPaycheckDate: det?.lastDate ?? null,
        remainingPaychecks,
        remainingGross,
        expectedNormalWithholding,
        streamIds: g.includedStreamIds,
        droppedStreamIds: g.droppedStreamIds,
        uniqueSourceIds: g.uniqueSourceIds,
        overlapDateCount: g.overlapDateCount,
      };
    });
  }, [streams, remainingOccurrences, allProjected, taxYear, detectionBySourceId]);

  const ytdFallbackRows = useMemo(() => {
    if (employerRows.length > 0) return [];
    return buildYtdFallbackEmployerRows(incomeEntries as any, taxYear === currentTaxYear() ? new Date() : new Date(taxYear, 0, 1));
  }, [employerRows, incomeEntries, taxYear]);

  const companyOnlyRows = useMemo(() => {
    const baseRows = employerRows.length > 0 ? employerRows : ytdFallbackRows;
    const existingKeys = new Set<string>();
    for (const r of baseRows) {
      const k = `emp:${normalizeEmployerName(r.company)}|w2`;
      existingKeys.add(k);
    }
    return buildCompanyOnlyEmployerRows(
      companies.map((c) => ({ name: c.name, companyType: c.companyType, payFrequency: c.payFrequency })),
      existingKeys,
    );
  }, [companies, employerRows, ytdFallbackRows]);

  const sourceRows = [
    ...(employerRows.length > 0 ? employerRows : ytdFallbackRows),
    ...companyOnlyRows,
  ];

  // Explicit, saved election (default off). Business tax is funded by business
  // reserves unless the user chooses to fund it through payroll withholding.
  const fundBusinessTaxThroughPayroll = settings?.fundBusinessTaxThroughPayroll === true;
  const setFundBusinessTaxThroughPayroll = (next: boolean) => {
    if (!settings?.id) return;
    updateSettings.mutate({ id: settings.id, fundBusinessTaxThroughPayroll: next } as any);
  };
  // Legacy name kept for existing consumers: "count business reserves" is the
  // inverse of the election.
  const countPlannedNonW2Reserves = !fundBusinessTaxThroughPayroll;
  const handleToggleChange = (next: boolean) => setFundBusinessTaxThroughPayroll(!next);

  // Genuinely FUTURE, still-unconverted Planner non-W-2 gross. Derived from the
  // Planner occurrence ledger (not forecast-minus-actual) so an occurrence that
  // has been converted into an actual Business Activity transaction — or matched
  // to one — stops qualifying as a future reserve immediately, using the very
  // same occurrence state that prevents planned-vs-actual double counting.
  const futureBusinessGross = useMemo(() => {
    const nonW2StreamIds = new Set(
      (streams || [])
        .filter((s) => !isW2Stream(s))
        .map((s) => s.id),
    );
    let total = 0;
    for (const p of remainingOccurrences) {
      if (!nonW2StreamIds.has(p.streamId)) continue;
      total += Number(p.grossAmount || 0);
    }
    return Math.max(0, total);
  }, [remainingOccurrences, streams]);
  const projectedPlannedFutureBusinessReserves =
    futureBusinessGross * (businessReserveRate / 100);



  const companyByEmployerKey = useMemo(() => {
    const map = new Map<string, {
      id: string;
      payFrequency: string | null;
      remainingOverride: number | null;
      projectedAnnualGross: number | null;
      expectedFederalWithholdingPerPaycheck: number | null;
      currentExtraW4Withholding: number;
    }>();
    for (const c of companies) {
      const ft = normalizeFilingType(c.companyType);
      if (ft !== "w2" && ft !== "scorp_w2") continue;
      const key = `emp:${normalizeEmployerName(c.name)}|w2`;
      const prev = map.get(key);
      const next = {
        id: c.id,
        payFrequency: c.payFrequency,
        remainingOverride: c.remainingPaychecksOverride,
        projectedAnnualGross: c.projectedAnnualGross ?? null,
        expectedFederalWithholdingPerPaycheck: c.expectedFederalWithholdingPerPaycheck ?? null,
        currentExtraW4Withholding: resolveCurrentExtraW4(c.currentExtraW4Withholding),
      };
      if (
        !prev ||
        (!prev.payFrequency && next.payFrequency) ||
        (prev.projectedAnnualGross == null && next.projectedAnnualGross != null) ||
        (prev.expectedFederalWithholdingPerPaycheck == null && next.expectedFederalWithholdingPerPaycheck != null)
      ) {
        map.set(key, next);
      }
    }
    return map;
  }, [companies]);

  const ytdByEmployerKey = useMemo(() => {
    const year = String(taxYear);
    const map = new Map<
      string,
      { gross: number; withheld: number; fedIncomeTax: number; paycheckCount: number; catchupGross: number; recurringGross: number }
    >();
    for (const e of incomeEntries || []) {
      if (typeof e.income_type !== "string" || !isW2FilingType(e.income_type)) continue;
      const d = (e as any).income_date as string | undefined;
      if (!d || !d.startsWith(year)) continue;
      const key = `emp:${normalizeEmployerName((e as any).company)}|w2`;
      const prev =
        map.get(key) || { gross: 0, withheld: 0, fedIncomeTax: 0, paycheckCount: 0, catchupGross: 0, recurringGross: 0 };
      prev.gross += Number((e as any).paycheck_amount) || 0;
      prev.withheld += Number((e as any).taxes_withheld) || 0;
      // Display-only "recent actual" context (federal income tax only).
      if (!isYtdCatchupEntry(e as any)) {
        prev.fedIncomeTax += getFederalIncomeTaxWithheld(e as any);
        prev.paycheckCount += 1;
        prev.recurringGross += Number((e as any).paycheck_amount) || 0;
      } else {
        prev.catchupGross += Number((e as any).paycheck_amount) || 0;
      }
      map.set(key, prev);
    }
    return map;
  }, [incomeEntries, taxYear]);

  // Earlier-year W-2 pay the liability forecast still carries as a setup
  // estimate. Already reduced by recorded pay, so actuals are not counted twice.
  const onboardingGrossByEmployerKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of onboardingForecast || []) {
      if (row.bucket !== "w2" || !(row.historical > 0)) continue;
      const key = `emp:${normalizeEmployerName(row.companyName)}|w2`;
      map.set(key, (map.get(key) || 0) + row.historical);
    }
    return map;
  }, [onboardingForecast]);

  const effectiveRows = useMemo(() => {
    return sourceRows.map((r) => {
      const lookupKey = `emp:${normalizeEmployerName(r.company)}|w2`;
      const settings = companyByEmployerKey.get(r.streamId) || companyByEmployerKey.get(lookupKey);
      const autoFrequency = r.detectedFrequency ?? r.payFrequency;
      const frequency = settings?.payFrequency || autoFrequency;
      const detectedPaychecks = r.remainingPaychecks;
      const isYtdFallback = Boolean((r as any).__isYtdFallback);

      // A Planner stream with at least ONE scheduled paycheck left this year
      // is authoritative; saved Settings estimates and frequency-derived counts
      // are fallbacks only. The user's explicit override still wins.
      const paycheckCount = resolveRemainingPaychecks({
        override: settings?.remainingOverride,
        plannerPaychecks: detectedPaychecks,
        plannerGross: r.remainingGross,
        hasPlannerStream: !isYtdFallback && Array.isArray((r as any).streamIds) && (r as any).streamIds.length > 0,
        awaitingRecordPaychecks: Number((r as any).awaitingRecordPaychecks) || 0,
        lastPaycheckDate: r.lastPaycheckDate,
        hasSavedFrequency: !!settings?.payFrequency,
        fromLastPaycheckDate: () => paychecksFromLastDate(frequency, r.lastPaycheckDate as string),
        fromFrequency: () => defaultRemainingPaychecks(frequency, new Date(), taxYear),
      });
      const hasRecurringPlannerStream = paycheckCount.plannerAuthoritative;

      // Company closure: saved-target / YTD-average projections only cover the
      // company's open days left this year (stream-based ones are already
      // closure-filtered by the generator).
      const closureWin = settings?.id && !hasRecurringPlannerStream
        ? closureWindowForYear(closureLookup.periods, settings.id, getTodayLocalDateString(), taxYear)
        : null;
      const baseRemainingPaychecks = paycheckCount.value;
      const remainingPaychecks = closureWin
        ? (closureWin.remainingDays > 0 ? Math.floor((baseRemainingPaychecks * closureWin.openRemainingDays) / closureWin.remainingDays) : 0)
        : baseRemainingPaychecks;

      const savedAnnualGross = hasRecurringPlannerStream ? null : (settings?.projectedAnnualGross ?? null);
      const savedFedPerPaycheck = hasRecurringPlannerStream ? null : (settings?.expectedFederalWithholdingPerPaycheck ?? null);

      const ytd =
        ytdByEmployerKey.get(lookupKey) || {
          gross: 0,
          withheld: 0,
          fedIncomeTax: 0,
          paycheckCount: 0,
          catchupGross: 0,
          recurringGross: 0,
        };

      let remainingGross: number;
      let expectedNormalWithholding: number;

      if (savedAnnualGross != null) {
        remainingGross = Math.max(0, savedAnnualGross - ytd.gross);
        if (closureWin) remainingGross = Math.min(remainingGross, (savedAnnualGross * closureWin.openRemainingDays) / Math.max(1, closureWin.yearDays));
      }
      else if (isYtdFallback) remainingGross = ((r as any).__ytdAvgGross || 0) * remainingPaychecks;
      else {
        const ratio = detectedPaychecks > 0 ? remainingPaychecks / detectedPaychecks : 0;
        remainingGross = detectedPaychecks > 0 ? r.remainingGross * ratio : r.remainingGross;
      }

      // Employer-specific extra W-4 withholding already on file. This is NOT
      // folded into the baseline projection used to size the gap — doing so
      // made the user's own setting shrink the target it was measured against
      // (a moving target / feedback loop). The baseline stays the employer's
      // normal payroll withholding; the current extra is tracked separately and
      // subtracted ONCE at the end to show the still-uncovered shortfall.
      const currentExtraW4PerPaycheck = resolveCurrentExtraW4(settings?.currentExtraW4Withholding);

      let rawFutureFederalWithholding: number;
      if (savedFedPerPaycheck != null) rawFutureFederalWithholding = savedFedPerPaycheck * remainingPaychecks;
      else if (isYtdFallback) rawFutureFederalWithholding = ((r as any).__ytdAvgWithheld || 0) * remainingPaychecks;
      else rawFutureFederalWithholding = r.expectedNormalWithholding;

      // The stored per-paycheck federal withholding (planner stream, saved
      // company setting, or YTD average) is the employer's ACTUAL current
      // withholding — it already contains any Step 4(c) extra on file. The
      // baseline must be pre-4(c), otherwise the same extra is counted twice
      // (once here, once as `currentExtraW4FutureWithholding`).
      expectedNormalWithholding = Math.max(
        0,
        rawFutureFederalWithholding -
          currentExtraW4PerPaycheck * Math.max(0, remainingPaychecks),
      );


      const hasSavedFutureSettings =
        savedAnnualGross != null ||
        (savedFedPerPaycheck != null && !!settings?.payFrequency);
      const hasStreamProjection = !isYtdFallback && detectedPaychecks > 0;

      return {
        ...r,
        payFrequency: frequency,
        remainingPaychecks,
        remainingGross,
        expectedNormalWithholding,
        currentExtraW4PerPaycheck,
        companyId: settings?.id ?? null,
        missingSettings: !settings?.payFrequency,
        isYtdFallback,
        usedSavedSettings: savedAnnualGross != null || savedFedPerPaycheck != null,
        hasYtdData: (Number((r as any).__ytdGrossTotal) || ytd.gross || 0) > 0
          || (Number((r as any).__ytdWithheldTotal) || ytd.withheld || 0) > 0
          || detectedPaychecks > 0,
        hasFutureProjection:
          hasSavedFutureSettings || hasStreamProjection || remainingGross > 0 || paycheckCount.verifiedZero || paycheckCount.awaitingRecordOnly,
        // Planner schedule exists and holds no eligible paycheck this year.
        plannerVerifiedZero: paycheckCount.verifiedZero,
        // No future paycheck, but planned ones are still waiting to be recorded.
        plannerAwaitingRecordOnly: paycheckCount.awaitingRecordOnly,
        hasStreamProjection,
        settingsOnlyFuture: hasSavedFutureSettings && !hasStreamProjection,
        hasRecurringPlannerStream,
        // Explicit user override vs calculated count (display only).
        remainingPaychecksOverridden: paycheckCount.overridden,
        calculatedRemainingPaychecks: paycheckCount.calculated,
        remainingPaychecksSource: paycheckCount.calculatedSource,
        // Which existing source drives this employer's future paycheck data.
        projectionSource: (hasRecurringPlannerStream
          ? "planner"
          : hasSavedFutureSettings
            ? "settings"
            : hasStreamProjection
              ? "planner"
              : "history") as "planner" | "settings" | "history",
        ytdGrossTotal: Number((r as any).__ytdGrossTotal) || ytd.gross || 0,
        ytdWithheldTotal: Number((r as any).__ytdWithheldTotal) || ytd.withheld || 0,
        // Override-visibility disclosure (display only — no math impact).
        savedFedPerPaycheckOverride: savedFedPerPaycheck,
        savedAnnualGrossOverride: savedAnnualGross,
        recentActualFedPerPaycheck:
          ytd.paycheckCount > 0 ? ytd.fedIncomeTax / ytd.paycheckCount : null,
        recentActualGrossPerPaycheck:
          ytd.paycheckCount > 0 && ytd.gross > 0 ? ytd.gross / ytd.paycheckCount : null,
        recurringGrossPerPaycheck:
          ytd.paycheckCount > 0 && ytd.recurringGross > 0 ? ytd.recurringGross / ytd.paycheckCount : null,
        // Full-year inputs for Annual Planning (display + `buildAnnualW4Plan`).
        recordedPaychecks: ytd.paycheckCount,
        recordedGross: ytd.gross,
        recordedCatchupGross: ytd.catchupGross,
        savedFedPerPaycheckSetting: settings?.expectedFederalWithholdingPerPaycheck ?? null,
        // Remaining gross including a distinct same-date paycheck, scaled like `remainingGross`.
        annualRemainingGross: remainingGross + (savedAnnualGross == null && !isYtdFallback
          ? (Number((r as any).annualExtraRemainingGross) || 0) * (detectedPaychecks > 0 ? remainingPaychecks / detectedPaychecks : 1)
          : 0),
        onboardingHistoricalGross: onboardingGrossByEmployerKey.get(lookupKey) || 0,
      };
    });
  }, [sourceRows, companyByEmployerKey, ytdByEmployerKey, onboardingGrossByEmployerKey, closureLookup, taxYear]);

  const totalRemainingW2Gross = effectiveRows.reduce((s, r) => s + r.remainingGross, 0);

  // The debug bundle MUST come from the SAME estimate the user's withholding
  // method selects (and that Tax Overview shows), otherwise planned income
  // changes never move the W-4 recommendation.
  // The W-4 funds the REST OF THE YEAR, so it must consume the actual+planned
  // forecast bundle (the same one the Income Planner uses) — otherwise adding a
  // recurring 1099/K-1 planned stream never moves the W-4 gap or targets.
  const selectedDebug =
    forecastDebug ??
    ((settings?.withholdingMethod ?? "dynamic_planner") === "dynamic_planner"
      ? actualDebug
      : (currentPaceDebug ?? actualDebug));

  // FEDERAL withholding only. State withholding is already netted against
  // state tax inside the engine and is never a federal credit.
  const taxesAlreadyWithheld = Number(selectedDebug?.actualFederalWithheld ?? 0);
  // Cash set aside but NOT paid: manual tax-savings entries + per-entry
  // additional reserves, and amounts saved on business income records.
  const householdCashReserved = Number(selectedDebug?.taxSavingsSetAside ?? 0);
  const businessCashReserved = Number((selectedDebug as any)?.taxReserves ?? 0);
  const actualTaxSavedOrPaid = householdCashReserved + businessCashReserved;

  // Estimated payments: only those recorded as FEDERAL, applied to this tax
  // year and already paid. State and unclassified payments are shown as
  // excluded, never inferred to be federal.
  const paymentsByJurisdiction = useMemo(
    () => buildPaymentsByJurisdiction((taxPayments || []) as any[], taxYear, todayStr),
    [taxPayments, taxYear, todayStr],
  );
  const estPaymentsAlreadyMade = paymentsByJurisdiction.federal;

  // Baseline future W-2 withholding — payroll only, excludes any extra the user
  // already has on their W-4 (that is applied once, below).
  const expectedFutureNormalW2Withholding = effectiveRows.reduce(
    (s, r) => s + (Number(r.expectedNormalWithholding) || 0),
    0,
  );
  const currentExtraW4FutureWithholding = effectiveRows.reduce(
    (s, r) =>
      s +
      resolveCurrentExtraW4((r as any).currentExtraW4PerPaycheck) *
        Math.max(0, Number(r.remainingPaychecks) || 0),
    0,
  );

  // ── FEDERAL funding plan (single source for the W-4 ask) ────────────────
  // Progressive household tax is computed on combined income by the shared
  // engine; the plan only splits that liability between the payroll channel
  // (W-2 + other income) and the business channel, and never moves unfunded
  // business tax into Step 4(c) unless the user elected it.
  const federalFunding: FederalFundingPlan = buildFederalFundingPlan({
    allocation,
    federalIncomeTax: Number(selectedEstimate?.federalTax ?? 0),
    selfEmploymentTax: Number(selectedEstimate?.seTax?.total ?? 0),
    netInvestmentIncomeTax: Number(selectedEstimate?.niit ?? 0),
    additionalMedicareWageTax: Number(selectedEstimate?.additionalMedicareWageTax ?? 0),
    actualFederalWithheld: taxesAlreadyWithheld,
    actualAdditionalMedicareWithheld: Number(selectedDebug?.actualAdditionalMedicareWithheld ?? 0),
    projectedAdditionalMedicareWithheld: Number(selectedDebug?.projectedAdditionalMedicareWithheld ?? 0),
    actualExcessSocialSecurityCredit: Number(selectedDebug?.actualExcessSocialSecurityCredit ?? 0),
    projectedExcessSocialSecurityCredit: Number(selectedDebug?.projectedExcessSocialSecurityCredit ?? 0),
    futureBaselineW2Withholding: expectedFutureNormalW2Withholding,
    futureCurrentStep4c: currentExtraW4FutureWithholding,
    federalEstimatedPayments: estPaymentsAlreadyMade,
    businessCashReserved,
    householdCashReserved,
    anticipatedFutureBusinessReserves: projectedPlannedFutureBusinessReserves,
    personalStateTaxGross: Number(selectedEstimate?.personalStateTaxGross ?? 0),
    businessStateTaxGross: Number(selectedEstimate?.businessStateTaxGross ?? 0),
    fundBusinessThroughPayroll: fundBusinessTaxThroughPayroll,
    // Room the remaining eligible paychecks have for extra withholding; 0 when none is left.
    payrollAdditionalCapacity: payrollWithholdingCapacity(effectiveRows as any[], W4_PRACTICAL_WITHHOLDING_SHARE),
  });

  const projectedTotalTax = federalFunding.liability.total;
  const businessRemainingNeed = federalFunding.business.reserveNeed;
  const plannedFutureBusinessReservesCounted = federalFunding.business.anticipatedFutureReserves;

  // ── Canonical reconciliation (single formula, no plug values) ────────────
  // Every row is a FEDERAL credit against the payroll-funded obligation.
  const reconciliation = buildW4Reconciliation({
    projectedTotalTax: federalFunding.payroll.obligation,
    actualW2WithholdingYtd: federalFunding.payroll.actualFederalWithheld,
    futureBaselineW2Withholding: federalFunding.payroll.futureBaselineW2Withholding,
    futureCurrentStep4c: federalFunding.payroll.futureCurrentStep4c,
    actualSavedReserves: federalFunding.payroll.cashReservedCredit,
    estimatedPaymentsMade: federalFunding.payroll.estimatedPaymentCredit,
    eligibleFutureBusinessReserves: 0,
    otherCredits: [
      ...(federalFunding.payroll.additionalMedicareWithheld > 0
        ? [{
            key: "additionalMedicareWithheld",
            label: "Additional Medicare Tax withheld by employers",
            amount: federalFunding.payroll.additionalMedicareWithheld,
          }]
        : []),
      ...(federalFunding.payroll.excessSocialSecurityCredit > 0
        ? [{
            key: "excessSocialSecurityCredit",
            label: "Extra Social Security credited on your federal return",
            amount: federalFunding.payroll.excessSocialSecurityCredit,
          }]
        : []),
    ],
  });

  const signedAnnualGap = reconciliation.signedRemainingGap;
  const remainingW4Gap = reconciliation.remainingGap;

  // Terms of the same formula, kept for existing consumers and unit tests:
  // computeSignedW4Gap(w4GapInputs) === signedAnnualGap.
  const w4GapInputs: W4GapInputs = {
    projectedAnnualFederalTax: federalFunding.payroll.obligation,
    actualWithheldYtd:
      federalFunding.payroll.actualFederalWithheld + federalFunding.payroll.additionalMedicareWithheld + federalFunding.payroll.excessSocialSecurityCredit,
    projectedFutureFederalW2Withholding:
      expectedFutureNormalW2Withholding + currentExtraW4FutureWithholding,
    actualTaxSavedOrPaid: federalFunding.payroll.cashReservedCredit,
    estimatedPaymentsMade: federalFunding.payroll.estimatedPaymentCredit,
    plannedFutureNonW2ReservesCounted: 0,
  };


  const projectedHouseholdGross = Number(selectedDebug?.totalGrossIncome ?? 0);
  const projectedFederalWithholding =
    Number(selectedDebug?.actualFederalWithheld ?? 0) +
    expectedFutureNormalW2Withholding +
    currentExtraW4FutureWithholding;
  const annualTaxGap = Math.max(0, signedAnnualGap);
  const annualTaxSurplus = Math.max(0, -signedAnnualGap);


  // Total federal income tax the W-2 source must still withhold this year.
  // Step-4(c)-invariant by construction (see buildFederalFundingPlan), so employer
  // targets cannot be re-weighted by what any employer currently has on file.
  const requiredFutureW2Withholding = reconciliation.requiredFutureW2Withholding;


  // Each employer takes a gross-weighted share of the shared requirement and
  // subtracts only ITS OWN baseline payroll withholding → stable targets.
  const stableTargets = useMemo(
    () => allocateStableW4Targets(effectiveRows as any[], requiredFutureW2Withholding),
    [effectiveRows, requiredFutureW2Withholding],
  );
  const allocationSummary = useMemo(
    () => summarizeW4Allocation(effectiveRows as any[], stableTargets, requiredFutureW2Withholding),
    [effectiveRows, stableTargets, requiredFutureW2Withholding],
  );
  const allocations = useMemo(
    () => {
      const stable = stableTargets;
      return effectiveRows
        .filter((r: any) => Math.max(0, Number(r.remainingPaychecks) || 0) > 0)
        .map((r: any) => {
          const t = stable.find((s) => s.streamId === r.streamId);
          const step4cPerPaycheck = t?.step4cPerPaycheck ?? 0;
          return {
            ...r,
            exactPerPaycheck: t?.exactPerPaycheck ?? 0,
            exactEmployerGap:
              (t?.exactPerPaycheck ?? 0) * Math.max(0, Number(r.remainingPaychecks) || 0),
            step4cPerPaycheck,
            capacityFlag: t?.capacityFlag ?? "ok",
            baselineOverwithholding: t?.baselineOverwithholding ?? 0,
            employerGap: step4cPerPaycheck * Math.max(0, Number(r.remainingPaychecks) || 0),
          };
        }) as Allocation[];
    },
    [effectiveRows, stableTargets],
  );

  const totalExtraThroughYearEnd = allocations.reduce(
    (s, a) => s + a.step4cPerPaycheck * a.remainingPaychecks,
    0,
  );

  const employerW4Recommendations = buildEmployerW4Recommendations(
    effectiveRows as any[],
    allocations,
  );


  // ── Annual Planning: the same liability, funding split and employer
  // allocation, sized on each employer's FULL-YEAR pay and paycheck count with
  // no credit for (and no shortfall from) what has already happened. ──
  const annualPlan = useMemo(
    () => buildAnnualW4Plan({
      taxYear,
      employers: (effectiveRows as any[]).map((r) => ({
        streamId: r.streamId,
        company: r.company,
        companyId: r.companyId ?? null,
        remainingPaychecks: r.remainingPaychecks,
        remainingGross: r.annualRemainingGross ?? r.remainingGross,
        expectedNormalWithholding: r.expectedNormalWithholding,
        plannerYearPaychecks: r.plannerYearPaychecks,
        plannerYearPaycheckGross: r.plannerYearPaycheckGross,
        plannerYearFedWithholding: r.plannerYearFedWithholding,
        onboardingHistoricalGross: r.onboardingHistoricalGross,
        currentExtraW4PerPaycheck: r.currentExtraW4PerPaycheck,
        recordedPaychecks: r.recordedPaychecks,
        recordedGross: r.recordedGross,
        recordedCatchupGross: r.recordedCatchupGross,
        recentActualGrossPerPaycheck: r.recurringGrossPerPaycheck,
        recentActualFedPerPaycheck: r.recentActualFedPerPaycheck,
        savedFedPerPaycheck: r.savedFedPerPaycheckSetting,
        awaitingRecordPaychecks: r.awaitingRecordPaychecks,
        awaitingRecordGross: r.awaitingRecordGross,
      })),
      allocation: selectedEstimate ? allocation : null,
      hasEstimate: !!selectedEstimate,
      federalIncomeTax: Number(selectedEstimate?.federalTax ?? 0),
      selfEmploymentTax: Number(selectedEstimate?.seTax?.total ?? 0),
      netInvestmentIncomeTax: Number(selectedEstimate?.niit ?? 0),
      additionalMedicareWageTax: Number(selectedEstimate?.additionalMedicareWageTax ?? 0),
      annualAdditionalMedicareWithheld:
        Number(selectedDebug?.actualAdditionalMedicareWithheld ?? 0) + Number(selectedDebug?.projectedAdditionalMedicareWithheld ?? 0),
      annualExcessSocialSecurityCredit:
        Number(selectedDebug?.actualExcessSocialSecurityCredit ?? 0) + Number(selectedDebug?.projectedExcessSocialSecurityCredit ?? 0),
      personalStateTaxGross: Number(selectedEstimate?.personalStateTaxGross ?? 0),
      businessStateTaxGross: Number(selectedEstimate?.businessStateTaxGross ?? 0),
      fundBusinessThroughPayroll: fundBusinessTaxThroughPayroll,
    }),
    [taxYear, effectiveRows, selectedEstimate, allocation, selectedDebug, fundBusinessTaxThroughPayroll],
  );

  const unclassified = paymentsByJurisdiction.unknown > 0.005;
  const result: W4CalculationResult = {
    effectiveRows,
    unresolvedOccurrences: sourceRows
      .flatMap((r) => ((r as any).unresolvedOccurrences as UnresolvedPlannerOccurrence[] | undefined) || [])
      .sort((x, y) => x.date.localeCompare(y.date)),
    allocations,
    employerW4Recommendations,
    signedAnnualGap,
    remainingW4Gap,
    totalExtraThroughYearEnd,
    totalRemainingW2Gross,
    w4GapInputs,
    hasW2Data: effectiveRows.length > 0,
    countPlannedNonW2Reserves,
    setCountPlannedNonW2Reserves: handleToggleChange,
    projectedHouseholdGross,
    projectedFederalWithholding,
    annualTaxGap,
    annualTaxSurplus,
    allocation,
    federalFunding,
    fundBusinessTaxThroughPayroll,
    setFundBusinessTaxThroughPayroll,
    allocationSummary,
    excludedStatePayments: paymentsByJurisdiction.state,
    excludedUnclassifiedPayments: paymentsByJurisdiction.unknown,
    businessRemainingNeed,
    projectedPlannedFutureBusinessReserves,
    // ── Canonical reconciliation values (single source for the card's
    // "Calculation details" rows — the card must never recompute these). ──
    projectedTotalTax,
    reconciliation,
    taxesAlreadyWithheld,
    actualTaxSavedOrPaid,
    estimatedPaymentsMade: estPaymentsAlreadyMade,
    projectedFutureBaselineW2Withholding: expectedFutureNormalW2Withholding,
    currentExtraW4FutureWithholding,
    plannedFutureBusinessReservesCounted,
    requiredFutureW2Withholding,
    hasNonW2Income,
    isCalculating,
    provisional: !isCalculating && !unavailable && unclassified,
    actionable: !isCalculating && !unavailable && !unclassified,
    unavailable,
    status: unavailable ? "unavailable" : isCalculating ? "calculating" : unclassified ? "provisional" : "ready",
    retry: retryInputs,
    taxYear,
    annualPlan,
  };

  // Background refresh: related records are re-read one request at a time, so
  // a calculation made halfway through mixes new and old inputs. Keep the last
  // fully loaded result until every request has returned successfully.
  const settled = !isCalculating && !unavailable && !inputsRefreshing;
  if (settled) settledRef.current = result;
  else if (unavailable) settledRef.current = null;
  if (inputsRefreshing && !unavailable && !isCalculating && settledRef.current && settledRef.current.taxYear === taxYear) {
    return { ...settledRef.current, setFundBusinessTaxThroughPayroll, setCountPlannedNonW2Reserves: handleToggleChange, retry: retryInputs };
  }
  return result;
}
