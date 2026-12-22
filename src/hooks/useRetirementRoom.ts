/**
 * The Retirement Planner's contribution room, assembled once.
 *
 * Every surface that states retirement capacity (the Retirement Planner on
 * Tax Savings, the developer AI export in Reports) reads this one result, so
 * they cannot disagree. It only assembles normalized inputs for the canonical
 * engine (`computeRetirementRoomView` → `computeRetirementOpportunity`); it
 * performs no limit or capacity math and writes nothing.
 *
 * The caller passes the tax estimate's own reconciled year-to-date summaries
 * and unconfirmed merged-payment records, so the estimate is not run twice.
 */
import { useMemo } from "react";
import { employerMatchFormulaByStream } from "@/lib/employerMatchPaycheck";
import { readBusinessRelationship } from "@/lib/businessRelationships";
import { readEmployerContributionFormula } from "@/lib/employerContributionFormula";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useTransactions } from "@/hooks/useTransactions";
import { useMileageYTD, getMileageEntryDeduction } from "@/hooks/useMileage";
import { useRetirementContributions, useAnnualizedContributions, annualizeContributionAmount } from "@/hooks/useRetirementContributions";
import { useCompanies } from "@/contexts/CompanyContext";
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { normalizeFilingType } from "@/lib/filingTypes";
import { eligibleIraW2Wages } from "@/lib/iraCompensation";
import { k1ServiceEarnings } from "@/lib/retirementCanonicalInput";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";
import {
  useProjectedStreams, useProjectedBonuses, useStreamOverrides, usePlannerConversionsFull,
  generateYearScopedProjectedPaychecks, healthcarePretaxByStream } from "@/hooks/useProjectedIncome";
import { computeRetirementRoomView } from "@/lib/retirementRoomView";
import { ledgerRetirementAmounts, type ReconciledYtdRetirement } from "@/lib/ytdClassifiedPayroll";
import { aggregatePlannedBusinessExpenses } from "@/lib/plannedBusinessExpenses";
import { reserveUnresolvedForCapacity } from "@/lib/retirementUnresolved";
import type { UncountedRetirementRecord } from "@/lib/taxRecordSelection";

export interface UseRetirementRoomArgs {
  taxYear: number;
  /** Companies as they stood in `taxYear` (`companiesForTaxYear`). */
  companies: ReadonlyArray<any>;
  /** The estimate's full-year reconciled year-to-date summaries. */
  reconciledYtd: ReadonlyArray<ReconciledYtdRetirement>;
  /** Retirement money on unconfirmed merged payment records (held against limits). */
  uncountedRetirementRecords: ReadonlyArray<UncountedRetirementRecord>;
  dateOfBirth?: string | null;
  filingStatus?: string | null;
}

export function useRetirementRoom(args: UseRetirementRoomArgs) {
  const currentYear = args.taxYear;
  const selectedYear = args.taxYear;
  const companies = args.companies as any[];
  const reconciledYtd = args.reconciledYtd as any;
  const uncountedRetirementRecords = args.uncountedRetirementRecords as UncountedRetirementRecord[];
  const { closureLookup } = useCompanies();
  const contributionsQuery = useRetirementContributions();
  const { data: contributions } = contributionsQuery;
  const incomeEntriesQuery = useIncomeEntries();
  const { data: incomeEntries } = incomeEntriesQuery;
  const { data: transactions = [] } = useTransactions();
  const { data: currentYearMileage = [] } = useMileageYTD(selectedYear);
  // Real company pay schedules drive per-paycheck annualization (no blind ×26).
  const payFrequencyByCompany = useMemo(
    () => new Map(companies.map((c) => [c.id, c.payFrequency ?? null])),
    [companies],
  );
  const annualized = useAnnualizedContributions(contributions, selectedYear, payFrequencyByCompany, closureLookup.periods);
  const businessCompanies = useMemo(
    () => companies.filter((c) => ["1099_schedule_c", "k1_partnership", "scorp_distribution"].includes(normalizeFilingType(c.companyType))),
    [companies],
  );
  const { can: canFeature } = useFeatureAccess();
  const hasPlannerAccess = canFeature("scenarioPlanner");

  /* Retirement eligible earnings: ONLY the current tax year's business
     profit (transactions dated in that year; mileage for that year). */
  const retirementProfitByCompany = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of businessCompanies) map.set(c.id, 0);
    for (const tx of transactions) {
      if (isExcludedFromBusiness(tx as any) || !tx.source_id || !map.has(tx.source_id)) continue;
      if (String(tx.transaction_date || "").slice(0, 4) !== String(currentYear)) continue;
      const amount = Math.abs(Number(tx.amount) || 0);
      map.set(tx.source_id, (map.get(tx.source_id) || 0) + (tx.transaction_type === "income" ? amount : tx.transaction_type === "expense" ? -amount : 0));
    }
    for (const e of currentYearMileage) if (e.company_id && map.has(e.company_id)) map.set(e.company_id, (map.get(e.company_id) || 0) - getMileageEntryDeduction(e));
    return map;
  }, [businessCompanies, transactions, currentYearMileage, currentYear]);

  const plannerStreamsQuery = useProjectedStreams();
  const plannerBonusesQuery = useProjectedBonuses();
  const plannerOverridesQuery = useStreamOverrides();
  const plannerConversionsQuery = usePlannerConversionsFull();
  const { data: plannerStreams } = plannerStreamsQuery;
  const { data: plannerBonuses } = plannerBonusesQuery;
  const { data: plannerOverrides } = plannerOverridesQuery;
  const { data: plannerConversions } = plannerConversionsQuery;

  const plannerOccurrences = useMemo(() => {
    if (!hasPlannerAccess || !plannerStreams) return [];
    try {
      return generateYearScopedProjectedPaychecks(
        plannerStreams,
        plannerBonuses || [],
        incomeEntries || [],
        plannerOverrides || [],
        (plannerConversions || []) as any,
        [],
        undefined,
        closureLookup,
        employerMatchFormulaByStream(plannerStreams, companies),
        undefined,
        selectedYear,
        healthcarePretaxByStream(plannerStreams, companies), companies as any,
      );
    } catch {
      return [];
    }
  }, [hasPlannerAccess, plannerStreams, plannerBonuses, incomeEntries, plannerOverrides, plannerConversions, closureLookup, companies, selectedYear]);

  const retirementStandaloneSources = useMemo(() => {
    const todayISO = new Date().toISOString().split("T")[0];
    // Standalone rows, annualized once by the canonical annualizer.
    // Actual = occurrences through today; the rest of the year is Scheduled.
    return (contributions || []).map((c) => {
      const opts = {
        taxYear: currentYear,
        payFrequency: (c.company_id && payFrequencyByCompany.get(c.company_id)) || null,
        closurePeriods: closureLookup.periods,
        companyId: c.company_id ?? null,
      };
      const full = annualizeContributionAmount(c, opts).annual;
      let actual = full;
      if (c.frequency === "one_time") {
        const d = String(c.contribution_date || c.start_date || "");
        if (d > todayISO) actual = 0;
      } else {
        const end = c.end_date && String(c.end_date) < todayISO ? c.end_date : todayISO;
        actual = String(c.start_date || "") > todayISO ? 0 : annualizeContributionAmount({ ...c, end_date: end }, opts).annual;
      }
      return {
        id: c.id,
        companyId: c.company_id,
        accountType: c.account_type,
        contributionType: c.contribution_type,
        annualAmount: actual,
        scheduledAmount: Math.max(0, full - actual),
        contributionDate: c.contribution_date,
      };
    });

  }, [contributions, currentYear, payFrequencyByCompany, closureLookup.periods]);

  /**
   * Retirement room comes ENTIRELY from the canonical engine
   * (`computeRetirementRoomView` → `computeRetirementOpportunity`). This hook
   * only assembles normalized inputs; it performs no limit/capacity math.
   */
  const retirementRoom = useMemo(() => {
    const todayISO = new Date().toISOString().split("T")[0];

    // Recorded paychecks through today are ACTUAL; future-dated ones are scheduled.
    // Money on a merged payment record that is not confirmed is held against
    // the limits (it may have reached the plan) but stays out of deductions.
    const recordedPaychecks = reserveUnresolvedForCapacity((incomeEntries || [])
      .filter((e) => String(e.income_date || "").slice(0, 4) === String(currentYear))
      .map((e: any) => ({
        incomeEntryId: e.id,
        companyId: e.source_id || null,
        employee: ledgerRetirementAmounts(e, reconciledYtd).employee,
        employer: Number(e.employer_retirement_contribution || 0),
        wages: Number(e.paycheck_amount || 0),
        date: e.income_date || null,
        scheduled: String(e.income_date || "") > todayISO,
      })), uncountedRetirementRecords);
    // Future retirement deductions from ACTIVE Planner occurrences only —
    // converted / skipped / matched occurrences are excluded, so a converted
    // paycheck is counted once (as the recorded entry above).
    const scheduledPaychecks = hasPlannerAccess
      ? (plannerOccurrences as any[])
          .filter(
            (p) =>
              p.matchStatus === "active" &&
              p.date && String(p.date).slice(0, 4) === String(currentYear) &&
              String(p.date) > todayISO &&
              p.streamSourceId,
          )
          .map((p) => ({
            incomeEntryId: `planner:${p.streamId}:${p.date}`,
            companyId: p.streamSourceId as string,
            employee: Number(p.retirement401k || 0),
            employer: Number(p.employerRetirementContribution || 0),
            wages: Number(p.grossAmount || 0),
            date: p.date,
            scheduled: true,
          }))
      : [];
    const paycheckSources = [...recordedPaychecks, ...scheduledPaychecks];

    const standaloneSources = retirementStandaloneSources;

    // Remaining ACTIVE planned gross income (matched/converted excluded).
    const remainingPlannedGrossByCompany = new Map<string, number>();
    if (hasPlannerAccess) {
      for (const p of plannerOccurrences as any[]) {
        if (p.matchStatus !== "active") continue;
        if (!p.date || Number(String(p.date).slice(0, 4)) !== currentYear) continue;
        if (String(p.date) < todayISO) continue;
        const key = p.streamSourceId || "";
        if (!key) continue;
        remainingPlannedGrossByCompany.set(
          key,
          (remainingPlannedGrossByCompany.get(key) || 0) + (Number(p.grossAmount) || 0),
        );
      }
    }

    // Remaining planned business expenses reduce projected profit.
    const remainingPlannedExpensesByCompany = new Map<string, number>();
    if (hasPlannerAccess && plannerStreams) {
      const buckets = aggregatePlannedBusinessExpenses(
        (plannerStreams as any[]).map((s) => ({
          id: s.id,
          company: s.company,
          company_type: s.company_type,
          source_id: s.source_id ?? null,
          is_active: s.is_active,
          forecast_expense_per_period: Number(s.forecast_expense_per_period || 0),
        })),
        (plannerOccurrences as any[]).filter((p) => p.date && String(p.date).slice(0, 4) === String(currentYear) && String(p.date) >= todayISO).map((p) => ({
          streamId: p.streamId,
          type: p.type,
          matchStatus: p.matchStatus,
        })),
        companies.map((c) => ({ id: c.id, name: c.name })),
      );
      for (const bucket of buckets.values()) {
        if (!bucket.companyId) continue;
        remainingPlannedExpensesByCompany.set(
          bucket.companyId,
          (remainingPlannedExpensesByCompany.get(bucket.companyId) || 0) + bucket.total,
        );
      }
    }

    /* Eligible taxable compensation for IRA capacity: W-2 wages recorded on
       this year's paychecks plus positive business net profit. Supplied so the
       IRA card can show real remaining room instead of "Unknown"; when there is
       no compensation at all it stays null and the engine keeps it unknown. */
    const wagesTotal = eligibleIraW2Wages(recordedPaychecks, companies);
    // Same-earner W-2 wages for the shared Social Security wage base.
    const earnerOf = (cid: string | null) =>
      companies.find((c) => c.id === cid)?.employeeRole === "spouse" ? "spouse" : "primary";
    const isW2Company = (cid: string | null) => {
      const ft = normalizeFilingType(companies.find((c) => c.id === cid)?.companyType);
      return ft === "w2" || ft === "scorp_w2";
    };
    const actualW2 = new Map<string, number>();
    const projectedW2 = new Map<string, number>();
    for (const p of paycheckSources) {
      if (!isW2Company(p.companyId)) continue;
      const k = earnerOf(p.companyId);
      if (!p.scheduled) actualW2.set(k, (actualW2.get(k) || 0) + p.wages);
      projectedW2.set(k, (projectedW2.get(k) || 0) + p.wages);
    }
    // IRA compensation: only SE-earned business profit (Schedule C, active /
    // guaranteed-payment K-1). Passive K-1 and S-corp distributions never count.
    let profitTotal = 0;
    for (const [cid, v] of retirementProfitByCompany.entries()) {
      const co = companies.find((c) => c.id === cid);
      const ft = normalizeFilingType(co?.companyType);
      const earned = ft === "1099_schedule_c" || (ft === "k1_partnership" && k1ServiceEarnings(co?.k1TaxTreatment ?? null, 1) === 1);
      if (earned && Number(v) > 0) profitTotal += Number(v);
    }
    // IRA money: Actual through today, the rest of the year Scheduled.
    const iraActual = { traditionalContributed: 0, rothContributed: 0 };
    const iraScheduled = { traditionalContributed: 0, rothContributed: 0 };
    for (const r of standaloneSources) {
      const key = r.accountType === "traditional_ira" ? "traditionalContributed" : r.accountType === "roth_ira" ? "rothContributed" : null;
      if (!key) continue;
      iraActual[key] += r.annualAmount;
      iraScheduled[key] += r.scheduledAmount;
    }
    const eligibleTaxableCompensation =
      wagesTotal + profitTotal > 0 ? wagesTotal + profitTotal : null;

    return computeRetirementRoomView({
      taxYear: currentYear,
      eligibleTaxableCompensation,
      dateOfBirth: args.dateOfBirth ?? null,
      filingStatus: (args.filingStatus as any) ?? null,
      // MAGI is not modeled on this page; IRA deductibility stays "unknown"
      // rather than assuming a favorable phaseout result.
      magi: null,
      companies: companies.map((c) => ({
        id: c.id,
        name: c.name,
        companyType: c.companyType,
        payFrequency: payFrequencyByCompany.get(c.id) ?? null,
        employeeRole: c.employeeRole ?? null,
        k1TaxTreatment: c.k1TaxTreatment ?? null,
        retirementRelationship: readBusinessRelationship(c.advancedFieldVisibility),
        employerFormula: readEmployerContributionFormula(c.advancedFieldVisibility),
      })),
      w2WagesByEarner: { actual: actualW2, projected: projectedW2 },
      paychecks: paycheckSources,
      standalone: standaloneSources,
      ira: iraActual,
      iraScheduled,
      actualNetProfitByCompany: retirementProfitByCompany,
      remainingPlannedGrossByCompany,
      remainingPlannedExpensesByCompany,
      includeProjection: hasPlannerAccess,
    });
  }, [
    incomeEntries,
    uncountedRetirementRecords,
    reconciledYtd,
    contributions,
    currentYear,
    annualized.traditionalIraTotal,
    annualized.rothIraTotal,
    companies,
    payFrequencyByCompany,
    retirementProfitByCompany,
    closureLookup.periods,
    retirementStandaloneSources,
    plannerOccurrences,
    plannerStreams,
    hasPlannerAccess,
    args.dateOfBirth,
    args.filingStatus,
  ]);

  return {
    retirementRoom,
    retirementStandaloneSources,
    plannerOccurrences,
    hasPlannerAccess,
    /** Every saved input the room is built from, for the caller's loading / failed gate. */
    inputQueries: [contributionsQuery, incomeEntriesQuery, plannerStreamsQuery, plannerBonusesQuery, plannerOverridesQuery, plannerConversionsQuery],
  };
}
