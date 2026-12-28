import { isProvisionalPayroll } from "@/lib/payrollConfirmation";
import { readBusinessRelationship } from "@/lib/businessRelationships";
import { applySameYearRefunds, taxDeductibleExpenseAmount } from "@/lib/signedExpense";
import { paycheckSection125 } from "@/lib/w2PayrollTax";
import { computeAdditionalMedicareWithholding, REGULAR_MEDICARE_TAX_RATE, type EmployerMedicareWages } from "@/lib/additionalMedicare";
import { reconcileAnnualPayrollTax, excessSocialSecurityCredits, plannedWithholdingOverrides, plannedPayrollWalkAmounts, ytdPayrollResidual, type AnnualPayrollTaxReconciliation, type PayrollEmployerBaseline, type PlannedPayrollPaycheck } from "@/lib/annualPayrollTax";
import { fsaConfigsByStream, healthcarePretaxByStream } from "@/hooks/useProjectedIncome";
import { employerMatchFormulaByStream } from "@/lib/employerMatchPaycheck";
import { readEmployerContributionFormula } from "@/lib/employerContributionFormula";
import type { FilingStatus } from "@/lib/taxBrackets";
import { closureWindowForYear } from "@/lib/companyClosure";
import { resolveInputReadiness, createSettledHold } from "@/lib/inputReadiness";
import { useMemo, useCallback } from "react";
import { useLocalToday } from "@/lib/localDateStore";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTaxModeStore, type TaxMode as SharedTaxMode } from "@/lib/taxModeStore";
import { useIncomeEntries, useWeightedIncome } from "@/hooks/useIncome";
import { usePersonalIncomeEntries } from "@/hooks/usePersonalIncome";
import { useTransactions, useTransactionHistory } from "@/hooks/useTransactions";
import { useLineageConfirmationsQuery } from "@/hooks/useLineageConfirmations";
import { parseLineageConfirmations } from "@/lib/paymentResolution";
import { resolveLineageForTaxContext, confirmedGrossByTransactionId, confirmedBonusTransactionIds } from "@/lib/lineageContext";
import { useTaxSettings, resolveEffectiveSsWageCap } from "@/hooks/useTaxSettings";
import { useMileageYTD, getMileageEntryDeduction } from "@/hooks/useMileage";
import { useProjectedStreams, useProjectedBonuses, generateYearScopedProjectedPaychecks, getProjectedTotals, useStreamOverrides, usePlannerConversions } from "@/hooks/useProjectedIncome";
import { useStockTransactions } from "@/hooks/useStocks";
import { sumInvestmentActualTaxSaved, useInvestmentIncomeEntries, useInvestmentDuplicateConfirmationsQuery } from "@/hooks/useInvestmentIncome";
import { buildIncomeClassifier } from "@/lib/incomeTransactionClassification";
import { applyYtdMirrorAmounts, buildYtdIdentityKey, isConfirmedRecordedReceipt, isYtdSummaryWithinCutoff, reconcileBusinessYtdSummaries } from "@/lib/ytdBusinessReconciliation";
import { computeInvestmentPosition, carryforwardForYear, personalNetInvestmentIncome, combineNetInvestmentIncome, type InvestmentRecord } from "@/lib/investmentCalculation";
import { isInTaxYear } from "@/lib/taxYearScope";
import { buildTaxYearContext, forecastFromDate, paceAnnualizationFactor, remainingReservePeriods, selectYearResults, type TaxYearContext } from "@/lib/taxYearContext";
import { useSelectedFinancialYear } from "@/lib/financialYearStore";
import { resolvePriorYearTaxInput } from "@/lib/safeHarbor";
import { useRetirementContributions, useAnnualizedContributions, annualizeContributionAmount } from "@/hooks/useRetirementContributions";
import { computeRetirementOpportunity, SELF_EMPLOYED_ENTITIES } from "@/lib/retirementOpportunityEngine";
import { buildRetirementOpportunityInput, dedupeRetirementSources, payrollPlanKindResolver } from "@/lib/retirementCanonicalInput";
import { sumBusinessLinkedEmployeeDeferrals } from "@/lib/businessLinkedDeferrals";
import { useTaxPayments } from "@/hooks/useTaxPayments";
import { useTaxSavings } from "@/hooks/useTaxSavings";
import { useHsaContributions } from "@/hooks/useHsaContributions";
import { useHomeOfficeDeductions } from "@/hooks/useHomeOfficeDeductions";
import { useCompanies } from "@/contexts/CompanyContext";
import { type TaxEstimate } from "@/lib/taxEngine";
import { filterNonOrphanIncomeEntries } from "@/lib/incomeOrphanFilter";
import { computeUnifiedTaxEstimate, type UnifiedTaxInput, type TaxDebugBreakdown } from "@/lib/taxCalculationService";
import { isSETaxableEntity } from "@/lib/k1TaxTreatment";
import { normalizeFilingType, isSelfEmployedFilingType, resolveHealthcarePretaxPayroll, resolveHealthcareTreatment } from "@/lib/filingTypes";
import { aggregateByCategory, classifyPersonalIncome } from "@/lib/incomeClassification";
import { getFederalIncomeTaxWithheld } from "@/lib/federalWithholding";
import { buildOnboardingForecast, type OnboardingForecastRow } from "@/lib/onboardingForecast";
import { readOnboardingPlanMeta } from "@/lib/onboardingIncomePlan";
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import {
  buildMatchableBusinessIncomeTransactions,
  isCanonicalBusinessIncomeTx,
  selectLinkedEnrichmentEntries,
  type CanonicalRecordSelection,
} from "@/lib/taxRecordSelection";

export type RecordSelectionByScope = Partial<Record<"actualOnly" | "actualPlusPlanned", CanonicalRecordSelection>>;
import type { TaxSavingsComponents } from "@/lib/taxSavingsLiability";
import { getIncludedHomeOfficeByCompany, getIncludedHomeOfficeTotal } from "@/lib/homeOfficeDeduction";
import { useYtdCatchupEntries, type YtdCatchupEntry } from "@/hooks/useYtdCatchup";
import {
  computeSavedW2CompanyProjectionAddon,
  ytdCompanyKey,
} from "@/lib/savedW2CompanyProjection";
import { defaultRemainingPaychecks } from "@/components/tax/W4PaycheckAdjustmentCard";
import { registerTaxEstimateConsumer } from "@/lib/taxEngineDiagnostics";
import { resolveApplicableHsaLimit } from "@/lib/hsaLimits";
import { buildEngineItemizedInputs } from "@/lib/saltDeduction";
import { resolveIncomeEarnerFor } from "@/lib/incomeEarner";
import { payrollTaxpayerOfKey } from "../../supabase/functions/_shared/payrollTaxCore";
import { applyAnnualTaxProfile, forecastIncomeForEstimate, remainingForecastIncome, type AnnualSetupAssumptions } from "@/lib/annualSetup";
import { useActiveAnnualSetupAssumptions } from "@/hooks/useAnnualSetup";
import { companiesForTaxYear } from "@/lib/companyYearElections";
import { selfEmployedHealthDeductible, readPayrollDetail, splitEmployeeDeferral } from "@/lib/payrollDetail";
import { ytdDeferralResidual, type YtdDeferralResidual } from "@/lib/ytdClassifiedPayroll";
import type { ProjectedIncomeStream, ProjectedBonusEvent } from "@/hooks/useProjectedIncome";
import { computeEmployeeDeferralExclusion, employeeDeferralExclusionLimits, emptyDeferrals, type EmployeeDeferralExclusion } from "@/lib/employeeDeferralExclusion";
import { validateIncomeLinks, type LinkIssue } from "@/lib/incomeLinkValidation";
import { findUncountedRetirementRecords, type MergeLineageFinding, type UncountedRetirementRecord } from "@/lib/taxRecordSelection";
import { paymentAppliesToTaxYear } from "@/lib/taxPaymentYear";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";
import { excludeIncomeTransactionFromTaxContext, excludeIncomeEntriesLinkedToTransaction, projectWithReplacementScope } from "@/lib/taxRecommendationContext";

export type TaxMode = "actual" | "forecast";

export interface TaxEstimateOptions {
  /** Existing income transaction replaced by the current form draft. */
  excludeTransactionId?: string | null;
  /** Existing Investments entry replaced by the current form draft. */
  excludeInvestmentEntryId?: string | null;
  /**
   * Unsaved Investments draft priced through the full calculation (the
   * "after" side of a before-and-after recommendation). Never saved. Pass a
   * memoized array.
   */
  extraInvestmentRecords?: InvestmentRecord[] | null;
  /**
   * Tax year to calculate. Omitted = the current local calendar year. Records
   * are scoped to this year and its own federal rules apply, so a 2026
   * estimate and a 2027 estimate never share limits or brackets.
   */
  taxYear?: number;
  /**
   * Annual Financial Setup preview: calculate with STAGED Planner schedules,
   * companies and year assumptions in place of the saved ones. Recorded
   * income, payments and every calculation path are unchanged. Nothing is
   * saved. Pass a memoized object.
   */
  planOverride?: {
    streams: ProjectedIncomeStream[];
    bonuses: ProjectedBonusEvent[];
    companies?: any[];
    assumptions?: AnnualSetupAssumptions | null;
  } | null;
}

/**
 * Company-level business-state-tax eligibility (same rule used for income
 * receipts). Expenses are attributed by THEIR company, never by income share.
 */
export function isBusinessStateEligibleCompany(
  c: { id: string; companyType?: string | null; applyBusinessStateTax?: boolean | null } | null | undefined,
  rates: { businessStateTaxApplicationMode?: string | null; businessStateTaxCompanyIds?: string[] } | null | undefined,
): boolean {
  if (!c) return false;
  const f = normalizeFilingType(c.companyType as any);
  if (f !== "1099_schedule_c" && f !== "k1_partnership" && f !== "scorp_distribution") return false;
  if (c.applyBusinessStateTax === false) return false;
  if (rates?.businessStateTaxApplicationMode === "selected" && !(rates.businessStateTaxCompanyIds ?? []).includes(c.id)) return false;
  return true;
}

/** Sum planned expenses keyed by source_id / `name::<company>` for eligible companies. */
export function sumEligiblePlannedBusinessExpenses(
  byCompany: Record<string, number> | null | undefined,
  companies: Array<{ id: string; name: string; companyType?: string | null; applyBusinessStateTax?: boolean | null }>,
  rates: Parameters<typeof isBusinessStateEligibleCompany>[1],
): number {
  let total = 0;
  for (const [key, amt] of Object.entries(byCompany ?? {})) {
    const company = key.startsWith("name::")
      ? companies.find((c) => c.name.trim().toLowerCase() === key.slice(6))
      : companies.find((c) => c.id === key);
    if (isBusinessStateEligibleCompany(company as any, rates)) total += Math.max(0, Number(amt) || 0);
  }
  return total;
}

/**
 * Self-employed health insurance deduction collected from saved business
 * entries: 1099 (Schedule C) AND K-1 partnership owners. Federal income tax
 * only — the annual engine never subtracts it from the SE-tax base. W-2 /
 * S-Corp payroll health is pre-tax payroll, not this deduction. A premium the
 * user marked nondeductible keeps its amount and cash effect but is skipped.
 */
export function sumOwnerHealthcareDeduction(
  entries: Array<{ income_type?: string | null; healthcare_deduction?: number | string | null; notes?: string | null }>,
): number {
  return entries
    .filter((e) => {
      const f = normalizeFilingType(e.income_type as any);
      return (f === "1099_schedule_c" || f === "k1_partnership") && selfEmployedHealthDeductible(readPayrollDetail(e.notes));
    })
    .reduce((s, e) => s + Number(e.healthcare_deduction || 0), 0);
}

const NO_DUPLICATE_KEYS: string[] = [];
const holdSettledBaseInputs = createSettledHold<unknown>();

/** One year-to-date summary and the gross the estimate still counts for it. */
export interface ReconciledYtdSummary {
  id: string;
  bucket: "w2" | "business" | "other";
  companyId: string | null;
  companyName: string;
  periodStart: string;
  periodEnd: string;
  gross: number;
  /** Reconciled amounts the estimate takes from the summary itself (business federal is counted as a payment, so 0 here). */
  federalWithheld: number;
  stateWithheld: number;
  payrollPreTax: number;
  /** Section 125 part of the summary (health, dental/vision, payroll HSA) — inside the pre-tax amounts, never an extra deduction. */
  section125: number;
  hsa: number;
  /** Traditional employee retirement the estimate still takes from the summary (reduces taxable wages). */
  retirement: number;
  /** Roth employee retirement the summary still adds: counts toward the annual limit, never reduces taxable wages. */
  rothRetirement?: number;
  /** Business summaries only: the business expenses saved on the summary. */
  expenses: number;
  /** W-2 summaries: whose wages these are, as saved on the summary (null = follow the employer). */
  ownerPerson?: "primary" | "spouse" | null;
  /** W-2 summaries: Social Security / Medicare withheld left after recorded paychecks in the period replaced their share. */
  socialSecurityWithheld?: number;
  medicareWithheld?: number;
  /** W-2 summaries: Social Security / Medicare wages left after the same overlap. */
  ficaWages?: number;
}

/** K-1 partnership the user marked passive (existing K-1 tax treatment). */
function isPassiveK1Company(company: { companyType?: string | null; k1TaxTreatment?: string | null } | null | undefined): boolean {
  return !!company && normalizeFilingType(company.companyType) === "k1_partnership" && company.k1TaxTreatment === "passive";
}

function uniqueCompanyByName<T extends { name: string }>(companies: T[], name: string): T | undefined {
  const matches = companies.filter((c) => c.name.trim().toLowerCase() === name);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Identity of an unsaved Investments draft, so a held estimate is never reused for another draft. */
const investmentDraftKey = (records?: InvestmentRecord[] | null) =>
  (records ?? []).map((r) => `${r.date}:${r.kind}:${r.gain}`).join(",");

const NO_CONFIRMED_GROSS: ReadonlyMap<string, number> = new Map();

export function useTaxEstimate(options: TaxEstimateOptions = {}): {
  estimate: TaxEstimate | null;
  isLoading: boolean;
  /** A saved input failed to load: no estimate is issued. Never read as zero. */
  inputsFailed: boolean;
  /** Every input loaded; some are being re-read in the background. */
  inputsRefreshing: boolean;
  /** Re-request the inputs that failed. */
  retryInputs: () => void;
  taxMode: TaxMode;
  setTaxMode: (mode: TaxMode) => void;
  actualEstimate: TaxEstimate | null;
  currentPaceEstimate: TaxEstimate | null;
  forecastEstimate: TaxEstimate | null;
  actualDebug: TaxDebugBreakdown | null;
  currentPaceDebug: TaxDebugBreakdown | null;
  forecastDebug: TaxDebugBreakdown | null;
  /** Read-only: the exact canonical inputs supplied to the Actual Only / Actual + Planned calculations. */
  canonicalInputs: { actualOnlyTaxInputs: unknown; includePlannedTaxInputs: unknown } | null;
  recordSelection: RecordSelectionByScope | null;
  mergeLineageFindings: MergeLineageFinding[];
  /** Display only: confirmed gross the estimate counts for a merged payment's surviving bank deposit. */
  confirmedGrossByTransactionId: ReadonlyMap<string, number>;
  linkIssues: LinkIssue[];
  healthcareTreatmentUnsure: string[];
  /** Year-to-date summaries with the gross the estimate counts for each. */
  /** Actual Only: summaries after confirmed, already-received records. */
  reconciledYtdSummaries: ReconciledYtdSummary[];
  /** Full year: summaries after every counted record, projected rows included. */
  reconciledYtdSummariesForecast: ReconciledYtdSummary[];
  /** Actual Only amount each year-to-date mirror row counts for. */
  ytdMirrorAmounts: ReadonlyMap<string, number>;
  /** Full-year amount each mirror row counts for (projected rows also replace it). */
  ytdMirrorAmountsForecast: ReadonlyMap<string, number>;
  /**
   * Canonical income the full-year estimate counts, for the quarterly income
   * weighting only: classified, non-excluded, unmerged ledger income at its
   * reconciled amount, the estimate's own personal rows, and the part of each
   * year-to-date summary no ledger row carries.
   */
  quarterWeightIncome: { transactions: any[]; personalEntries: any[] };
  unresolvedIncomeImports: { count: number; amount: number; transactionIds: string[] };
  nonOperatingBusinessIncome: { actual: number; forecast: number };
  onboardingForecast: OnboardingForecastRow[];
  /** Annual Social Security / Medicare reconciliation by employer and taxpayer (full-year view). Its excess credit is the one the estimate applies. */
  payrollTaxReconciliation: AnnualPayrollTaxReconciliation | null;
  /** The same reconciliation over the Actual Only records. */
  payrollTaxReconciliationActual: AnnualPayrollTaxReconciliation | null;
  /** Employee retirement deferrals: what is excluded from taxable income and what is above each person's limit (Actual Only and Full Year). */
  employeeDeferralExclusion: { actual: EmployeeDeferralExclusion; forecast: EmployeeDeferralExclusion } | null;
  /** Display only: self-employed employer retirement money already inside each scope's deduction. */
  selfEmployedEmployerRetirement: { actual: SelfEmployedEmployerRetirementRow[]; forecast: SelfEmployedEmployerRetirementRow[] };
  /** Display only: employee retirement money recorded outside paychecks, by company. */
  standaloneEmployeeRetirement: { actual: SelfEmployedEmployerRetirementRow[]; forecast: SelfEmployedEmployerRetirementRow[] };
  /** Display only: recorded retirement money the merge selection leaves out (never added anywhere). */
  uncountedRetirementRecords: UncountedRetirementRecord[];
  /** Tax year, local as-of date and whether that year's federal rules are published. */
  taxYearContext: TaxYearContext;
} {
  const [storedTaxMode, setTaxModeRaw] = useTaxModeStore();
  // The shared financial-year selection; an explicit option still wins.
  const selectedFinancialYear = useSelectedFinancialYear();

  const setTaxMode = useCallback((mode: SharedTaxMode) => {
    setTaxModeRaw(mode);
  }, [setTaxModeRaw]);

  const incQ = useIncomeEntries();
  const { data: incomeEntries, isLoading: incLoading } = incQ;
  const piQ = usePersonalIncomeEntries();
  const { data: personalEntries, isLoading: piLoading } = piQ;
  const txQ = useTransactions();
  const { data: transactions, isLoading: txLoading } = txQ;
  // Read-only lineage inputs: full history incl. merged rows + link tables.
  const histQ = useTransactionHistory();
  const { data: transactionHistory, isLoading: histLoading } = histQ;
  const ielQ = useQuery({
    queryKey: ["income-entry-links", "history"],
    queryFn: async () => {
      const { data, error } = await supabase.from("income_entry_links").select("*");
      if (error) throw error;
      return (data || []) as any[];
    },
  });
  const { data: incomeEntryLinks, isLoading: ielLoading } = ielQ;
  const tlrQ = useQuery({
    queryKey: ["transaction-links", "history"],
    queryFn: async () => {
      const { data, error } = await supabase.from("transaction_links").select("*");
      if (error) throw error;
      return (data || []) as any[];
    },
  });
  const { data: transactionLinkRows, isLoading: tlrLoading } = tlrQ;
  const ratesQ = useTaxSettings();
  const { data: ratesRaw, isLoading: ratesLoading } = ratesQ;
  // One explicit tax year + local "today" for every calculation below.
  // Shared local date: re-renders this hook at midnight and on app resume.
  const sharedToday = useLocalToday();
  const taxCtx = buildTaxYearContext({ taxYear: options.taxYear ?? selectedFinancialYear, today: sharedToday });
  const currentYear = taxCtx.taxYear;
  // Planner occurrences are projected inside the calculated year.
  const explicitTaxYear = currentYear;
  // A finished year has only recorded actuals; a year that has not started
  // has only projections. The saved Planned/Actual choice applies to the
  // running year alone.
  const taxMode: TaxMode = taxCtx.position === "past" ? "actual" : taxCtx.position === "future" ? "forecast" : storedTaxMode;
  // Year-specific assumptions from the Annual Financial Setup: the approved
  // setup for this tax year, or the draft being previewed. Other years and
  // the saved Tax Profile are untouched.
  const planOverride = options.planOverride ?? null;
  const activeSetupAssumptions = useActiveAnnualSetupAssumptions(currentYear, !planOverride);
  const setupAssumptions: AnnualSetupAssumptions | null = planOverride ? planOverride.assumptions ?? null : activeSetupAssumptions;
  const priorYearInput = useMemo(() => {
    const tp = planOverride ? setupAssumptions?.taxProfile : null;
    if (tp && (tp.priorYearTax != null || tp.priorYearAgi != null)) {
      return { priorYearTax: tp.priorYearTax, priorYearAgi: tp.priorYearAgi, basis: tp.priorYearBasis };
    }
    return resolvePriorYearTaxInput({ taxYear: currentYear, byYear: ratesRaw?.priorYearTaxInputs, legacyLastYearTax: ratesRaw?.lastYearTax });
  }, [currentYear, ratesRaw?.priorYearTaxInputs, ratesRaw?.lastYearTax, planOverride, setupAssumptions]);
  // The statutory Social Security wage base follows the tax year being calculated.
  const rates = useMemo(
    () => (ratesRaw
      ? applyAnnualTaxProfile(
          { ...ratesRaw, ssWageCap: resolveEffectiveSsWageCap(ratesRaw.ssWageCap, ratesRaw.customSsWageCapEnabled, currentYear) },
          setupAssumptions?.taxProfile,
        )
      : ratesRaw),
    [ratesRaw, currentYear, setupAssumptions],
  );
  const milQ = useMileageYTD(currentYear);
  const { data: mileageEntries, isLoading: milLoading } = milQ;
  const strQ = useProjectedStreams();
  const { data: savedStreams, isLoading: strLoading } = strQ;
  const streams = planOverride ? planOverride.streams : savedStreams;
  const bonQ = useProjectedBonuses();
  const { data: savedBonuses, isLoading: bonLoading } = bonQ;
  const bonuses = planOverride ? planOverride.bonuses : savedBonuses;
  const ovrQ = useStreamOverrides();
  const { data: overrides, isLoading: ovrLoading } = ovrQ;
  const convQ = usePlannerConversions();
  const { data: plannerConversions, isLoading: convLoading } = convQ;
  const stkQ = useStockTransactions();
  const { data: stockTxs, isLoading: stkLoading } = stkQ;
  const invQ = useInvestmentIncomeEntries();
  const { data: investmentEntries, isLoading: invLoading } = invQ;
  const retQ = useRetirementContributions();
  const { data: retirementContribs, isLoading: retLoading } = retQ;
  const tpQ = useTaxPayments();
  const { data: taxPayments = [], isLoading: tpLoading } = tpQ;
  const tsQ = useTaxSavings();
  const { data: taxSavings = [], isLoading: tsLoading } = tsQ;
  const hsaQ = useHsaContributions(currentYear);
  const { data: hsaRows = [], isLoading: hsaLoading } = hsaQ;
  // Single authoritative access decision: the same gate that shows/hides the
  // Itemized Deductions UI also decides whether its saved values may affect
  // the canonical tax calculation.
  const { accessStatus: featureAccessStatus } = useFeatureAccess();
  const itemizedDeductionsAllowed = featureAccessStatus("itemizedDeductions") === "allowed";
  const hoQ = useHomeOfficeDeductions(currentYear);
  const { data: homeOfficeDeductions = [], isLoading: hoLoading } = hoQ;
  const { companies: savedCompanies, closureLookup, loading: companiesLoading, loadFailed: companiesLoadFailed, reload: reloadCompanies } = useCompanies();
  // Employer elections (who works a job, W-4 entries) as they stand in the year being calculated.
  const companies = useMemo(
    () => companiesForTaxYear((planOverride?.companies ?? savedCompanies) as typeof savedCompanies, currentYear),
    [planOverride?.companies, savedCompanies, currentYear],
  );
  const ytdQ = useYtdCatchupEntries();
  const { data: ytdCatchups, isLoading: ytdLoading } = ytdQ;
  // Local calendar date (not UTC) so the year does not roll over early.
  const todayStr = taxCtx.today;

  // ── Reconcile income_entries before any tax math ─────────────────────────
  // Two failure modes we defend against:
  //  1) ORPHANS — an income_entry with a linked_transaction_id pointing at a
  //     transaction that no longer exists (e.g. user deleted the manual income
  //     row in Business Activity but the income_entry was left behind). These
  //     would otherwise inflate Gross Business Income on the Taxes page even
  //     though Business Activity no longer shows them.
  //  2) DUPLICATES — same company + same income_date + same paycheck_amount
  //     appearing twice (e.g. user re-entered after a delete, or a manual
  //     entry + Plaid import both got promoted to income_entries). We keep the
  //     row that's still linked to a live transaction; otherwise we keep one.
  // Raw Plaid transaction ids — `income_entries.linked_transaction_id` may
  // point at a `plaid_transactions.id` for personal Plaid-imported deposits
  // that never got promoted into the canonical `transactions` table. Those
  // are NOT orphans and must not be dropped by the reconciliation below.
  const plaidQ = useQuery({
    queryKey: ["plaid_transaction_ids_for_orphan_check"],
    queryFn: async () => {
      const { data, error } = await supabase.from("plaid_transactions").select("id");
      if (error) throw error;
      return new Set(((data || []) as any[]).map((r) => r.id as string));
    },
    staleTime: 60_000,
  });
  const { data: plaidTxIds, isLoading: plaidLoading } = plaidQ;

  const reconciledIncomeEntries = useMemo(() => {
    if (!incomeEntries) return undefined;
    const liveTxIds = new Set((transactions || []).map((t) => t.id));
    const validPlaidIds = plaidTxIds || new Set<string>();

    // 1) Drop orphans (linked_transaction_id set but neither a live app
    //    transaction nor a raw plaid_transaction row exists for it).
    //    Delegated to the shared helper so the rule is testable in one place
    //    and cannot drift between callers.
    const notOrphans = filterNonOrphanIncomeEntries(incomeEntries, liveTxIds, validPlaidIds);

    // 2) Dedupe by exact (company|date|amount). Prefer the live-linked row.
    const byKey = new Map<string, typeof notOrphans[number]>();
    for (const e of notOrphans) {
      const key = `${e.company || ""}|${e.income_date}|${Number(e.paycheck_amount || 0).toFixed(2)}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, e);
        continue;
      }
      const existingLinked = !!existing.linked_transaction_id && liveTxIds.has(existing.linked_transaction_id);
      const candidateLinked = !!e.linked_transaction_id && liveTxIds.has(e.linked_transaction_id);
      if (candidateLinked && !existingLinked) {
        byKey.set(key, e);
      } else if (candidateLinked === existingLinked) {
        const newer = new Date(e.updated_at || e.created_at) > new Date(existing.updated_at || existing.created_at) ? e : existing;
        byKey.set(key, newer);
      }
    }

    const result = Array.from(byKey.values());

    // Dev-only diagnostic: reconciliation always excludes orphans/dupes as
    // designed, so this noise was not a real integrity error. Gate it to
    // non-production builds so production consoles stay clean while
    // developers still see the counts locally.
    if (
      typeof window !== "undefined" &&
      import.meta.env?.DEV
    ) {
      const orphanCount = incomeEntries.length - notOrphans.length;
      const dupeCount = notOrphans.length - result.length;
      if (orphanCount > 0 || dupeCount > 0) {
        // eslint-disable-next-line no-console
        console.warn("[useTaxEstimate] income_entries reconciliation:", {
          total: incomeEntries.length,
          excludedOrphans: orphanCount,
          excludedDuplicates: dupeCount,
          included: result.length,
          includedBusinessGross: result.reduce((s, e) => s + Number(e.paycheck_amount || 0), 0),
        });
      }
    }
    return result;
  }, [incomeEntries, transactions, plaidTxIds]);

  const weighted = useWeightedIncome(reconciledIncomeEntries);
  const payFrequencyByCompany = useMemo(
    () => new Map((companies || []).map((c) => [c.id, c.payFrequency ?? null])),
    [companies],
  );
  const annualizedRetirement = useAnnualizedContributions(
    retirementContribs,
    currentYear,
    payFrequencyByCompany,
    closureLookup.periods,
  );

  /**
   * SINGLE retirement tax-routing boundary for STANDALONE contribution rows.
   *
   * Paycheck-derived retirement stays on its own path (income_entries →
   * business/personal retirement). Standalone rows are classified exactly once
   * by the canonical engine, which decides what is deductible:
   *   employeePreTaxDeduction        → employee pre-tax deferrals
   *   selfEmployedEmployerDeduction  → Solo 401(k)/SEP employer money
   *   traditionalIraDeduction        → deductible Traditional IRA only
   *   w2EmployerExcluded / rothDeduction → never a personal deduction
   * Disallowed money (e.g. an employee deferral recorded against a SEP) and
   * nondeductible IRA dollars are dropped here, not silently deducted.
   */
  const standaloneRetirementRouting = useMemo(() => {
    const year = currentYear;
    const canonicalCompanies = (companies || []).map((c) => ({
      id: c.id,
      name: c.name,
      companyType: c.companyType,
      payFrequency: c.payFrequency ?? null,
      employeeRole: c.employeeRole ?? null,
        retirementRelationship: readBusinessRelationship(c.advancedFieldVisibility),
        employerFormula: readEmployerContributionFormula(c.advancedFieldVisibility),
    }));
    /* Paycheck-derived retirement, used ONLY as the dedup reference: money
       already deducted through income_entries must never be deducted again
       through a standalone row. */
    const paychecks = (reconciledIncomeEntries || [])
      .filter((e: any) => String(e.income_date || "").slice(0, 4) === String(year))
      .map((e: any) => ({
        incomeEntryId: e.id,
        companyId: e.source_id || null,
        employee: Number(e.retirement_401k || 0),
        employer: Number(e.employer_retirement_contribution || 0),
        wages: Number(e.paycheck_amount || 0),
        date: e.income_date || null,
      }));

    const routingFor = (scope: "actualOnly" | "actualPlusPlanned") => {
      const rows = (retirementContribs || []).filter(
        (c) => scope === "actualPlusPlanned" || String(c.contribution_date || "") <= todayStr,
      );
      const standalone = rows.map((c) => ({
        id: c.id,
        companyId: c.company_id,
        accountType: c.account_type,
        contributionType: c.contribution_type,
        /* Actual/YTD scope must only recognize money already contributed:
           recurring schedules are truncated at today so future occurrences
           never become a current-year deduction. The canonical annualizer
           still owns the occurrence math — only the window is narrowed. */
        annualAmount: annualizeContributionAmount(
          scope === "actualOnly"
            ? {
                ...c,
                end_date:
                  c.end_date && String(c.end_date) < todayStr ? c.end_date : todayStr,
              }
            : c,
          {
            taxYear: year,
            payFrequency: (c.company_id && payFrequencyByCompany.get(c.company_id)) || null,
            closurePeriods: closureLookup.periods,
            companyId: c.company_id ?? null,
          },
        ).annual,
        contributionDate: c.contribution_date,
      }));
      const deduped = dedupeRetirementSources({ paychecks, standalone });
      // Ambiguous look-alikes of payroll money are NOT deducted twice here;
      // the payroll path already carries them.
      const ambiguousIds = new Set(deduped.ambiguous.map((a) => a.standaloneId));
      const built = buildRetirementOpportunityInput({
        taxYear: year,
        companies: canonicalCompanies,
        sources: {
          ...deduped,
          paychecks: [],
          standalone: deduped.standalone.filter((r) => !ambiguousIds.has(r.id)),
        },
        // MAGI is not available at this boundary, so Traditional IRA
        // deductibility stays unknown and routes $0 rather than guessing.
        magi: null,
        ira: {
          traditionalContributed: annualizedRetirement.traditionalIraTotal,
          rothContributed: annualizedRetirement.rothIraTotal,
        },
      });
      const opportunity = computeRetirementOpportunity(built.input);
      return {
        ...opportunity.taxRouting,
        // Display only: the plans behind selfEmployedEmployerDeduction.
        selfEmployedEmployerRows: opportunity.plans
          .filter((p) => SELF_EMPLOYED_ENTITIES.includes(p.entityKind) && p.employerContribution > 0)
          .map((p) => ({ companyId: p.companyId, companyName: p.companyName, amount: p.employerContribution })),
        // Display only: the plans behind employeePreTaxDeduction.
        standaloneEmployeeRows: opportunity.plans
          .filter((p) => p.employeeDeferralCounted > 0)
          .map((p) => ({ companyId: p.companyId, companyName: p.companyName, amount: p.employeeDeferralCounted })),
        // Employee deferrals recorded outside paychecks, per person: they
        // share that person's annual limit with the paycheck deferrals.
        standaloneEmployee402g: {
          primary: opportunity.employee402g.contributed,
          spouse: opportunity.spouseEmployee402g?.contributed ?? 0,
        },
      };
    };

    return {
      actualOnly: routingFor("actualOnly"),
      actualPlusPlanned: routingFor("actualPlusPlanned"),
    };
  }, [currentYear, retirementContribs, reconciledIncomeEntries, companies, payFrequencyByCompany, todayStr, closureLookup, annualizedRetirement.traditionalIraTotal, annualizedRetirement.rothIraTotal]);

  // ── Canonical business income (matches Business Ledger exactly) ──────────
  // The Business Ledger reads `transactions` where status='active'. Tax math
  // MUST use the same set, otherwise a manually deleted transaction can leave
  // the ledger and Tax Overview disagreeing. We classify each active income
  // transaction by its company's filing type (preferred) or its denormalized
  // company_type field (fallback) into:
  //   - W-2 (scorp_w2, w2)             → not subject to SE tax
  //   - SE  (1099_schedule_c, k1)      → subject to SE tax
  //   - other (scorp_distribution etc.)→ ordinary, no SE
  //
  // income_entries is then used ONLY as an enrichment layer for the canonical
  // transactions, providing per-paycheck withholding / retirement / pre-tax
  // / healthcare_deduction values. Income_entries with no live linked transaction
  // contribute nothing — they cannot inflate gross above what the ledger shows.
  // Validate income links BEFORE any estimate/export uses them. Read-only.
  // Merge-lineage mappings the user has explicitly confirmed (Link Review).
  // Stored as review keys only — confirming never edits a financial record.
  const lineageQ = useLineageConfirmationsQuery();
  const { data: lineageConfirmationKeys, isLoading: lineageLoading } = lineageQ;
  // Confirmed duplicate sales change taxable investment income, so this
  // request is a required input like every other one below.
  const invDupQ = useInvestmentDuplicateConfirmationsQuery();
  const investmentDuplicateKeys = invDupQ.data ?? NO_DUPLICATE_KEYS;
  const { confirmedGroupIds: lineageConfirmations } = useMemo(
    () => parseLineageConfirmations(lineageConfirmationKeys),
    [lineageConfirmationKeys],
  );
  const linkIssues = useMemo(
    () => validateIncomeLinks({
      transactions: (transactionHistory ?? transactions ?? []) as any[],
      incomeEntries: (incomeEntries || []) as any[],
      incomeEntryLinks: incomeEntryLinks ?? [],
      transactionLinks: transactionLinkRows ?? [],
      plaidTransactionIds: plaidTxIds,
    }),
    [transactionHistory, transactions, incomeEntries, incomeEntryLinks, transactionLinkRows, plaidTxIds],
  );
  // Companies whose health-insurance premium is designated as pre-tax payroll
  // (Section 125). Their healthcare_deduction reduces W-2 federal taxable
  // wages and Social Security / Medicare wages once — it is never a
  // self-employed health-insurance deduction.
  const isHealthcarePretax = useMemo(() => {
    const ids = new Set(
      (companies || [])
        .filter((c: any) =>
          resolveHealthcarePretaxPayroll(
            normalizeFilingType(c.companyType),
            c.advancedFieldVisibility,
          ),
        )
        .map((c: any) => c.id),
    );
    const names = new Set(
      (companies || [])
        .filter((c: any) => ids.has(c.id))
        .map((c: any) => c.name.toLowerCase().trim()),
    );
    return (e: { source_id?: string | null; company?: string | null }) =>
      (e.source_id != null && ids.has(e.source_id)) ||
      (e.company != null && names.has(e.company.toLowerCase().trim()));
  }, [companies]);

  // Companies whose premium treatment is "Not sure" AND that actually have
  // premiums entered (actual paychecks or active planner streams). Their
  // premiums get no tax exemption, and the estimate is flagged for
  // confirmation — never silently treated as pre-tax.
  const healthcareTreatmentUnsure = useMemo(() => {
    const unsure = (companies || []).filter(
      (c: any) => resolveHealthcareTreatment(normalizeFilingType(c.companyType), c.advancedFieldVisibility) === "unsure",
    );
    if (unsure.length === 0) return [] as string[];
    const ids = new Set(unsure.map((c: any) => c.id));
    const names = new Set(unsure.map((c: any) => c.name.toLowerCase().trim()));
    const matches = (sourceId: string | null | undefined, companyName: string | null | undefined) =>
      (sourceId != null && ids.has(sourceId)) ||
      (companyName != null && names.has(companyName.toLowerCase().trim()));
    const hasActual = (reconciledIncomeEntries || []).some(
      (e: any) => Number(e.healthcare_deduction || 0) > 0 && matches(e.source_id, e.company),
    );
    const hasPlanned = (streams || []).some(
      (s: any) => s.is_active !== false && Number(s.healthcare_deduction || 0) > 0 && matches(s.source_id, s.company),
    );
    return hasActual || hasPlanned ? unsure.map((c: any) => c.name as string) : [];
  }, [companies, reconciledIncomeEntries, streams]);

  // Canonical income classification, shared with Business Profit and reports.
  const incomeClassifier = useMemo(() => buildIncomeClassifier(companies || []), [companies]);
  // Business year-to-date summaries against recorded receipts (all years; each
  // summary is matched inside its own tax year). In-memory only.
  const ytdBusinessReconciliation = useMemo(
    () => reconcileBusinessYtdSummaries({
      catchups: (ytdCatchups || []) as any[],
      transactions: transactions || [],
      companies: companies || [],
      isCountedReceipt: (t) => incomeClassifier.isCounted(t),
      excludeTransactionId: options.excludeTransactionId,
    }),
    [ytdCatchups, transactions, companies, incomeClassifier, options.excludeTransactionId],
  );
  // Actual Only: only confirmed receipts already received replace a summary.
  // An unconfirmed Planner estimate or a future-dated row is projected income
  // and reduces the summary in the full-year view alone, where it is counted.
  const ytdBusinessReconciliationActual = useMemo(
    () => reconcileBusinessYtdSummaries({
      catchups: (ytdCatchups || []) as any[],
      transactions: transactions || [],
      companies: companies || [],
      isCountedReceipt: (t) => incomeClassifier.isCounted(t) && isConfirmedRecordedReceipt(t, todayStr),
      excludeTransactionId: options.excludeTransactionId,
      // One cutoff for receipts, mirror rows and the summary's own period.
      asOf: todayStr,
    }),
    [ytdCatchups, transactions, companies, incomeClassifier, options.excludeTransactionId, todayStr],
  );

  const scopedTaxData = useMemo(() => {
    const makeCanonicalBusiness = (txs: typeof transactions, incomeRows: typeof reconciledIncomeEntries) => {
    const companyById = new Map(companies.map((c) => [c.id, c] as const));
    const companyByName = new Map(companies.map((c) => [c.name.toLowerCase().trim(), c] as const));

    let grossSE = 0;        // companies with SE toggle enabled
    let grossW2Business = 0; // scorp_w2, w2 booked under a business
    let grossOtherBusiness = 0; // scorp_distribution, other
    // Business gross outside Schedule C / K-1 (S-corp distributions, "other"
    // companies): in business income for tax, shown under Other on the Dashboard.
    let grossNonOperatingBusiness = 0;
    // Recorded without a business: ordinary income + net investment income,
    // never business revenue and never self-employment income.
    let taxableInterest = 0;
    let investmentIncome = 0;
    const seEligibleByTx = new Map<string, number>();
    let seEligibleExpenses = 0;
    let businessStateEligibleTxExpenses = 0;
    // Passive K-1 partnership income and its own expenses (k1TaxTreatment
    // "passive" only): ordinary business income that is also net investment
    // income. Never self-employment income.
    let passiveK1Gross = 0;
    let passiveK1Expenses = 0;

    const seEligibleTxIds = new Set<string>();
    const businessStateEligibleByTx = new Map<string, number>();

    // Build eligible-company set for state business tax
    const eligibleCompanyIds = new Set<string>();
    const eligibleCompanyNames = new Set<string>();
    for (const c of companies) {
      const meta = normalizeFilingType(c.companyType);
      const isBusiness = meta === "1099_schedule_c" || meta === "k1_partnership" || meta === "scorp_distribution";
      if (!isBusiness) continue;
      if (c.applyBusinessStateTax === false) continue;
      if (rates?.businessStateTaxApplicationMode === "selected" && !rates.businessStateTaxCompanyIds.includes(c.id)) continue;
      eligibleCompanyIds.add(c.id);
      eligibleCompanyNames.add(c.name.toLowerCase().trim());
    }

    for (const t of txs) {
      if (t.transaction_type !== "income") continue;
      // CANONICAL EXCLUSION RULE: personal / excluded / transfer rows MUST
      // NOT contribute to taxable business income. See businessExclusion.ts.
      if (isExcludedFromBusiness(t as any)) continue;
      // CANONICAL CLASSIFICATION (incomeTransactionClassification.ts): the
      // saved company decides, else the row's own explicit filing type. A row
      // with neither, or unconfirmed bank interest, is an unresolved import and
      // is never assumed to be Schedule C income.
      const classified = incomeClassifier.classify(t as any);
      const amt = Math.abs(Number(t.amount) || 0);
      if (classified.cls === "taxable_interest") { taxableInterest += amt; continue; }
      if (classified.cls === "investment_income") { investmentIncome += amt; continue; }
      if (classified.cls !== "business" && classified.cls !== "w2_business") continue;
      const company = classified.company as (typeof companies)[number] | null;
      const filing = classified.filing!;

      if (filing === "1099_schedule_c" || filing === "k1_partnership") {
        if (isSETaxableEntity({ filingType: filing, k1TaxTreatment: company?.k1TaxTreatment, includeSETaxInRecommendation: company?.includeSETaxInRecommendation })) {
          grossSE += amt;
          seEligibleTxIds.add(t.id);
          seEligibleByTx.set(t.id, amt);
        } else {
          grossOtherBusiness += amt;
          if (isPassiveK1Company(company)) passiveK1Gross += amt;
        }
      } else if (filing === "scorp_w2" || filing === "w2") {
        grossW2Business += amt;
      } else {
        grossOtherBusiness += amt;
        grossNonOperatingBusiness += amt;
      }

      // State business tax eligibility check
      const isBusinessFiling = filing === "1099_schedule_c" || filing === "k1_partnership" || filing === "scorp_distribution";
      if (isBusinessFiling) {
        const eligible = company
          ? eligibleCompanyIds.has(company.id)
          : eligibleCompanyNames.has((t.entity || "").toLowerCase().trim());
        if (eligible) businessStateEligibleByTx.set(t.id, amt);
      }
    }

    // Signed expenses: refunds reduce their own business/category (same-year rule).
    const signedExpenses = applySameYearRefunds(
      (txs as any[]).filter((t) => t.transaction_type === "expense" && !isExcludedFromBusiness(t) && t.entity !== "Unassigned" && t.origin_type !== "ytd_catchup"),
    );
    for (const t of txs) {
      if (t.transaction_type !== "expense") continue;
      if (isExcludedFromBusiness(t as any) || t.entity === "Unassigned") continue;
      // EXCLUDE YTD catch-up expense mirror rows from the SE-eligible expense
      // canonical pass — they're already counted in cu.business.seEligibleExpenses
      // via the catch-up bucket reducer (which scopes SE-eligibility per linked
      // company). Without this filter, an active K-1 catch-up's expenses are
      // double-counted, eroding its SE-taxable net profit by the catch-up
      // amount (and historically also let one entity's catch-up expense leak
      // into another entity's SE base when the mirror's company lookup hit a
      // different active K-1).
      if ((t as any).origin_type === "ytd_catchup") continue;
      const company = (t.source_id && companyById.get(t.source_id)) ||
        (t.entity && companyByName.get(t.entity.toLowerCase().trim()));
      const filing = normalizeFilingType(company?.companyType || t.company_type);
      // STRICT per-entity SE rule: only count this expense in the SE-eligible
      // pool if its OWN linked company is K-1/1099 AND is flagged SE-taxable.
      // If the company can't be resolved we deliberately do NOT count the
      // expense in SE — passive K-1 expenses must never reduce an active K-1's
      // SE-taxable net profit.
      if (!company) continue;
      if (isSETaxableEntity({ filingType: filing, k1TaxTreatment: company.k1TaxTreatment, includeSETaxInRecommendation: company.includeSETaxInRecommendation })) {
        // Deductible amount only (50% meals limit): SE tax and QBI follow it.
        seEligibleExpenses += taxDeductibleExpenseAmount(signedExpenses, t as any);
      }
      if (isPassiveK1Company(company)) passiveK1Expenses += taxDeductibleExpenseAmount(signedExpenses, t as any);
      // Business-state-eligible operating expenses, attributed by the
      // expense's OWN company (same eligibility as receipts). Independent of
      // whether that company currently has income in scope, so excluding an
      // edited income row never drops its business's expenses.
      if (
        (filing === "1099_schedule_c" || filing === "k1_partnership" || filing === "scorp_distribution") &&
        eligibleCompanyIds.has(company.id)
      ) {
        businessStateEligibleTxExpenses += signedExpenses.amountOf(t as any);
      }
    }

    // Enrichment from income_entries — but ONLY for entries linked to a live
    // active transaction. This prevents stale/orphaned income_entries from
    // contributing federal_withholding, retirement, etc.
    const linkedEntries = selectLinkedEnrichmentEntries(incomeRows || [], txs as any);

    // Federal INCOME TAX withheld only — SS/Medicare are payroll taxes, never
    // credits against federal income-tax liability.
    const businessFederalWithheld = linkedEntries.reduce((s, e) => s + getFederalIncomeTaxWithheld(e as any), 0);
    const businessStateWithheld = linkedEntries.reduce((s, e) => s + Number((e as any).state_withholding || 0), 0);
    // Pre-tax = `pre_tax_deductions` field + (W-2-only) payroll HSA on the same paycheck.
    // HSA on K-1 / 1099 / S-Corp distribution entries is NOT Section 125 payroll
    // pre-tax — it's an above-the-line individual HSA deduction. We accumulate
    // those separately so the engine can adjust AGI without reducing the SE-tax base.
    let businessPreTax = 0;
    let businessSection125 = 0;
    let businessNonW2HsaAboveLine = 0;
    let businessW2Hsa = 0;
    let businessW2EmployerHsa = 0;
    for (const e of linkedEntries) {
      const filing = normalizeFilingType((e as any).income_type);
      const isW2 = filing === "w2" || filing === "scorp_w2";
      if (isW2) businessSection125 += paycheckSection125(e as any, isHealthcarePretax(e));
      const hsa = Number((e as any).hsa_contribution || 0);
      const employerHsa = Number((e as any).employer_hsa_contribution || 0);
      businessPreTax += Number(e.pre_tax_deductions || 0) + (isW2 ? hsa : 0);
      // Designated pre-tax payroll health premiums (e.g. VA) reduce W-2
      // taxable wages once. Actual entries store the premium only in
      // healthcare_deduction (the converter splits the aggregate), so adding
      // it here cannot double-count against pre_tax_deductions.
      if (isW2 && isHealthcarePretax(e)) {
        businessPreTax += Number((e as any).healthcare_deduction || 0);
      }
      if (isW2) {
        businessW2Hsa += hsa;
        // Employer HSA is excluded from wages by the employer; it never
        // reduces AGI a second time, but it DOES consume the annual limit.
        businessW2EmployerHsa += employerHsa;
      } else {
        businessNonW2HsaAboveLine += hsa;
      }
    }
    // Employee AND employer (Solo 401(k) profit-sharing) contributions are both
    // above-the-line business retirement deductions for non-W-2 sources. W-2
    // employer contributions are already excluded from wages, so they are not
    // deducted a second time.
    // Roth employee money is never deductible: the same classification
    // paychecks use (unclassified amounts are traditional).
    const deductibleEmployeeRetirement = (e: any) => {
      const split = splitEmployeeDeferral(e.retirement_401k, readPayrollDetail(e.notes as string));
      return split.sharedTraditional + split.gov457Traditional;
    };
    const businessRetirement = linkedEntries.reduce((s, e) => {
      const filing = normalizeFilingType((e as any).income_type);
      const isW2Entry = filing === "w2" || filing === "scorp_w2";
      const employerRetirement = isW2Entry
        ? 0
        : Number((e as any).employer_retirement_contribution || 0);
      return s + deductibleEmployeeRetirement(e) + employerRetirement;
    }, 0);
    // QBI-attributable slice: self-employed/business plan money only. W-2
    // employee deferrals must not reduce unrelated business QBI.
    const businessRetirementQbi = linkedEntries.reduce((s, e) => {
      const filing = normalizeFilingType((e as any).income_type);
      const isW2Entry = filing === "w2" || filing === "scorp_w2";
      if (isW2Entry) return s;
      return s + deductibleEmployeeRetirement(e) + Number((e as any).employer_retirement_contribution || 0);
    }, 0);
    // Display only (Tax Breakdown): the self-employed employer part of
    // `businessRetirement` above, by company. Same rows, same rule.
    const seEmployerRetirementRows = linkedEntries
      .filter((e) => {
        const filing = normalizeFilingType((e as any).income_type);
        return filing !== "w2" && filing !== "scorp_w2" && Number((e as any).employer_retirement_contribution || 0) > 0;
      })
      .map((e) => ({
        companyId: ((e as any).source_id as string | null) || null,
        companyName: String((e as any).company || ""),
        amount: Number((e as any).employer_retirement_contribution || 0),
      }));
    const ownerHealthcare = sumOwnerHealthcareDeduction(linkedEntries as any);

    const businessStateEligibleGross = Array.from(businessStateEligibleByTx.values()).reduce((s, v) => s + v, 0);
    const seEligibleGross = Array.from(seEligibleByTx.values()).reduce((s, v) => s + v, 0);

    return {
      grossSE,
      grossW2Business,
      grossOtherBusiness,
      totalBusinessGross: grossSE + grossW2Business + grossOtherBusiness,
      grossNonOperatingBusiness,
      taxableInterest,
      investmentIncome,
      businessFederalWithheld,
      businessStateWithheld,
      businessPreTax,
      businessSection125,
      businessNonW2HsaAboveLine,
      businessW2Hsa,
      businessW2EmployerHsa,
      businessRetirement,
      businessRetirementQbi,
      // The linked income records behind `businessRetirement` (read-only).
      linkedRetirementEntries: linkedEntries.filter((e) => Number(e.retirement_401k || 0) > 0),
      seEmployerRetirementRows,
      ownerHealthcare,
      businessStateEligibleGross,
      seEligibleGross,
      seEligibleExpenses,
      businessStateEligibleTxExpenses,
      passiveK1Gross,
      passiveK1Expenses,
    };
    };

    // Keep the full transaction set for Planner conversion matching, but
    // exclude the row being edited from the tax aggregate and enrichment.
    const matchingTxs = transactions || [];
    // Shared merge-lineage selection: authoritative gross + deductions once per
    // economic payment where the lineage proves it; ambiguous groups unchanged.
    const lineage = resolveLineageForTaxContext({
      activeTransactions: matchingTxs as any[],
      transactionHistory: transactionHistory as any[] | undefined,
      allIncomeEntries: (incomeEntries || []) as any[],
      countedIncomeEntries: (reconciledIncomeEntries || []) as any[],
      confirmedGroupIds: lineageConfirmations,
      confirmedBonusTransactionIds: confirmedBonusTransactionIds(plannerConversions as any),
    }) as { transactions: any[]; incomeEntries: NonNullable<typeof reconciledIncomeEntries>; findings: MergeLineageFinding[] };
    const replacementContext = excludeIncomeTransactionFromTaxContext(
      lineage.transactions as typeof matchingTxs,
      lineage.incomeEntries,
      options.excludeTransactionId,
    );
    // Tax-year scope: prior- and later-year records stay saved and available
    // for matching/lineage, but never enter this year's estimate.
    const inYear = (d: string | null | undefined) => isInTaxYear(d, currentYear);
    // Unresolved imports stay saved and matchable but are not income anywhere
    // in the estimate (gross, reserves, enrichment) until the user classifies
    // them. Year-to-date mirror rows count at their reconciled remainder.
    const yearTxs = replacementContext.transactions.filter((t) => inYear(t.transaction_date));
    const unresolvedImports = yearTxs.filter((t) => incomeClassifier.classify(t as any).cls === "unresolved_import");
    const unresolvedIds = new Set(unresolvedImports.map((t) => String(t.id)));
    const eligibleYearTxs = yearTxs.filter((t) => !unresolvedIds.has(String(t.id)));
    const allTxs = applyYtdMirrorAmounts(
      eligibleYearTxs as any[],
      ytdBusinessReconciliation.mirrorAmountByTxId,
    ) as typeof yearTxs;
    // Provisional payroll (an unconfirmed Planner estimate saved to a ledger)
    // is projected income: it stays in the full-year inputs exactly once and
    // never enters the actual-only income or withholding totals.
    const provisionalTxIds = new Set(
      allTxs.filter((t) => isProvisionalPayroll(t as any)).map((t) => String(t.id)),
    );
    // Actual Only mirrors carry the remainder after confirmed receipts only.
    const actualTxs = (applyYtdMirrorAmounts(
      eligibleYearTxs as any[],
      ytdBusinessReconciliationActual.mirrorAmountByTxId,
    ) as typeof yearTxs).filter((t) => t.transaction_date <= todayStr && !provisionalTxIds.has(String(t.id)));
    const allIncomeRows = replacementContext.incomeEntries.filter((e) => inYear(e.income_date));
    const actualIncomeRows = allIncomeRows.filter(
      (e) => e.income_date <= todayStr && !provisionalTxIds.has(String((e as any).linked_transaction_id ?? "")),
    );
    // Personal-bucket rows can also belong to the transaction being edited
    // (a Business Activity income row whose income_entry was routed to the
    // personal ledger). Apply the SAME exclusion here, or the edited paycheck
    // stays counted through the personal aggregate and Edit prices a higher
    // effective rate than Add did for identical values.
    const allPersonalRows = excludeIncomeEntriesLinkedToTransaction(
      personalEntries || [],
      options.excludeTransactionId,
    ).filter((e) => e.include_in_tax_estimate !== false && inYear(e.income_date));
    const actualPersonalRows = allPersonalRows.filter((e) => e.income_date <= todayStr && !isProvisionalPayroll(e as any));

    const allStockRows = (stockTxs || []).filter((s) => inYear(s.sale_date));
    const actualStockRows = allStockRows.filter((s) => s.sale_date <= todayStr);
    const allInvestmentRows = (investmentEntries || []).filter((e) => e.id !== options.excludeInvestmentEntryId && inYear(e.entry_date));
    const actualInvestmentRows = allInvestmentRows.filter((s) => s.entry_date <= todayStr);

    return {
      mergeLineageFindings: lineage.findings,
      confirmedGrossByTransactionId: confirmedGrossByTransactionId(lineage.transactions),
      // Display only: retirement money the selection above leaves out.
      uncountedRetirementRecords: findUncountedRetirementRecords({
        allIncomeEntries: (incomeEntries || []) as any[],
        transactionHistory: (transactionHistory ?? []) as any[],
        countedIncomeEntries: lineage.incomeEntries as any[],
        countedTransactions: lineage.transactions,
        taxYear: currentYear,
      }),
      unresolvedIncomeImports: {
        count: unresolvedImports.length,
        amount: unresolvedImports.reduce((sum, t) => sum + Math.abs(Number(t.amount) || 0), 0),
        transactionIds: unresolvedImports.map((t) => String(t.id)),
      },
      actualOnlyTaxInputs: {
        transactions: actualTxs,
        incomeEntries: actualIncomeRows,
        personalEntries: actualPersonalRows,
        stockTransactions: actualStockRows,
        investmentEntries: actualInvestmentRows,
        canonicalBusiness: makeCanonicalBusiness(actualTxs, actualIncomeRows),
        matchingTransactions: matchingTxs,
      },
      includePlannedTaxInputs: {
        transactions: allTxs,
        incomeEntries: allIncomeRows,
        personalEntries: allPersonalRows,
        stockTransactions: allStockRows,
        investmentEntries: allInvestmentRows,
        canonicalBusiness: makeCanonicalBusiness(allTxs, allIncomeRows),
        matchingTransactions: matchingTxs,
      },
    };
  }, [currentYear, transactions, reconciledIncomeEntries, personalEntries, stockTxs, investmentEntries, companies, rates?.businessStateTaxApplicationMode, rates?.businessStateTaxCompanyIds, todayStr, currentYear, options.excludeTransactionId, options.excludeInvestmentEntryId, lineageConfirmations, transactionHistory, incomeEntries, incomeClassifier, ytdBusinessReconciliation, ytdBusinessReconciliationActual, plannerConversions]);

  // Every saved input the calculation reads must have loaded once before any
  // estimate is produced: a Planner override or conversion arriving late used
  // to change an already-displayed recommendation. Background refetches do not
  // set these flags, so unchanged inputs keep a stable result.
  // A failed request is never read as "no records": any failure withholds the
  // estimate (unavailable + retry) instead of calculating with empty inputs.
  const inputQueries = [incQ, piQ, txQ, histQ, ratesQ, milQ, strQ, bonQ, ovrQ, convQ, stkQ, invQ, retQ, tpQ, tsQ, hsaQ, hoQ, ytdQ, ielQ, tlrQ, plaidQ, lineageQ, invDupQ];
  const inputReadiness = resolveInputReadiness(inputQueries, {
    loading: companiesLoading && companies.length === 0,
    failed: companiesLoadFailed,
  });
  const isLoading = inputReadiness.isLoading;
  const inputsFailed = inputReadiness.failed;
  const retryInputs = () => {
    for (const q of inputQueries) if (q.isError) void q.refetch();
    if (companiesLoadFailed) void reloadCompanies?.();
  };

  const liveBaseInputs = useMemo(() => {
    if (isLoading || inputsFailed || !rates || !reconciledIncomeEntries) return null;

    // Aggregate YTD catch-up entries for the current tax year, bucketed by
    // source type. SAFEGUARD against double-counting: for each catch-up entry,
    // subtract any imported income_entries (entry_kind != 'ytd_catchup') whose
    // income_date falls within the catch-up period_start..period_end and whose
    // source bucket matches. Totals are clamped to >= 0.
    const currentYr = currentYear;
    const bucketForFiling = (filing: string | undefined): "w2" | "business" | "other" => {
      const f = (filing || "").toLowerCase();
      if (f === "w2") return "w2";
      if (f === "1099_schedule_c" || f === "k1_partnership" || f === "scorp_distribution") return "business";
      return "other";
    };
    // Built once per scope: Actual Only reconciles business summaries against
    // confirmed receipts only; the full year also counts projected rows.
    // Actual Only uses one eligibility rule for wages and business alike: only
    // confirmed records dated through today replace a summary, and a summary
    // whose period ends after today is projected, not actual, income.
    const provisionalTxIdsForYtd = new Set(
      ((transactions || []) as any[]).filter((t) => isProvisionalPayroll(t)).map((t) => String(t.id)),
    );
    const isActualPaycheck = (e: any) =>
      String(e.income_date || "") <= todayStr
      && !isProvisionalPayroll(e)
      && !provisionalTxIdsForYtd.has(String(e.linked_transaction_id ?? ""));
    const buildCatchups = (recon: typeof ytdBusinessReconciliation, actualOnly: boolean) => {
    const overlapDebug: Array<Record<string, number | string>> = [];
    const countedCatchups: Array<{ companyId: string; date: string; gross: number }> = [];
    // Each year-to-date summary's gross after recorded paychecks/income replaced
    // their share — the exact amount the estimate counts (read by Reports).
    const reconciledYtdSummaries: ReconciledYtdSummary[] = [];
    // Year-to-date catch-up deferrals by owner, for each person's own limit.
    const catchupDeferrals: Array<{ ownerPerson: unknown; companyId: unknown; companyName: unknown; split: YtdDeferralResidual }> = [];
    // ── Which recorded paychecks replace which year-to-date summary ──
    // A paycheck reduces only the summary of its own employer, in the same
    // income bucket and date range, and reduces at most one summary. Linked
    // company IDs decide; a name is used only for records without an ID and
    // only when it points to exactly one saved company (or to none at all).
    const overlapKeyOf = buildYtdIdentityKey(companies);
    const yearCatchups = (ytdCatchups || []).filter((c: YtdCatchupEntry) =>
      c.tax_year === currentYr && (!actualOnly || isYtdSummaryWithinCutoff(c.period_end, todayStr)));
    const overlapByCatchup = new Map<string, any[]>();
    const overlapTxGrossByCatchup = new Map<string, number>();
    {
      const bucketOfCatchup = (c: YtdCatchupEntry) => (c.source_type === "w2" ? "w2" : c.source_type === "1099_k1" ? "business" : "other");
      const ordered = [...yearCatchups].sort((x, y) =>
        String(x.period_start).localeCompare(String(y.period_start))
        || String(x.period_end).localeCompare(String(y.period_end))
        || String(x.id).localeCompare(String(y.id)));
      const keys = ordered.map((c) => overlapKeyOf(c.company_id, c.company_name));
      for (const e of (reconciledIncomeEntries || []) as any[]) {
        if ((e.entry_kind || "regular_paycheck") === "ytd_catchup") continue;
        if (actualOnly && !isActualPaycheck(e)) continue; // projected rows replace nothing in Actual Only
        const d = e.income_date as string | undefined;
        if (!d || Number(String(d).slice(0, 4)) !== currentYr) continue;
        const eKey = overlapKeyOf(e.source_id, e.company);
        if (!eKey) continue;
        const eBucket = bucketForFiling(e.income_type);
        // First matching summary only: overlapping summaries never both take the credit.
        const i = ordered.findIndex((c, idx) =>
          keys[idx] === eKey && d >= c.period_start && d <= c.period_end && bucketOfCatchup(c) === eBucket);
        if (i < 0) continue;
        const list = overlapByCatchup.get(ordered[i].id) || [];
        list.push(e);
        overlapByCatchup.set(ordered[i].id, list);
      }
      // Business summaries: recorded receipts of the same business inside the
      // period replace that much of the summary (reconcileBusinessYtdSummaries).
      // The remainder is counted once: by the ledger mirror row when one
      // exists (re-amounted in scopedTaxData), otherwise by the summary here.
      for (const c of ordered) {
        if (bucketOfCatchup(c) !== "business") continue;
        const residual = recon.residualById.get(String(c.id)) ?? Math.max(0, Number(c.gross_income) || 0);
        overlapTxGrossByCatchup.set(c.id, recon.carriedByMirror.has(String(c.id)) ? 0 : residual);
      }
    }
    const catchupBuckets = yearCatchups
      .reduce(
        (acc, c) => {
          const targetBucket: "w2" | "business" | "other" =
            c.source_type === "w2" ? "w2" : c.source_type === "1099_k1" ? "business" : "other";
          const bucket = acc[targetBucket];

          const overlapping: any[] = overlapByCatchup.get(c.id) || [];
          const sum = (key: string) => overlapping.reduce((s: number, e: any) => s + Number(e[key] || 0), 0);
          const overlapGross = overlapping.reduce((s: number, e: any) => s + Number(e.paycheck_amount || e.gross_amount || 0), 0);
          const overlapFedW = sum("federal_withholding");
          const overlapStateW = sum("state_withholding");
          const overlapPayrollPreTax = sum("pre_tax_deductions");
          const overlapHsa = sum("hsa_contribution");

          // BUSINESS BUCKET ONLY: also subtract overlapping business income
          // transactions (including this catch-up's own synthetic paired
          // transaction) from gross. This prevents double-counting now that
          // business catch-ups are mirrored into the ledger. We deliberately
          // do NOT subtract federal/state from the catch-up's withholding,
          // because the synthetic transaction has no linked income_entry and
          // therefore contributes 0 to canonicalBusiness.businessFederalWithheld
          // — the catch-up's own withholding totals must still flow through.
          // A linked income entry and its transaction are one receipt: business
          // gross is reduced by the transaction only, never by both.
          const businessCounted = targetBucket === "business" ? (overlapTxGrossByCatchup.get(c.id) ?? 0) : 0;
          const overlapTxGross = targetBucket === "business"
            ? Math.max(0, (Number(c.gross_income) || 0) - businessCounted)
            : 0;

          const cGross = targetBucket === "business"
            ? businessCounted
            : Math.max(0, (Number(c.gross_income) || 0) - overlapGross);
          const catchupCompany = c.company_id
            ? companies.find((co) => co.id === c.company_id)
            : companies.filter((co) => co.name.trim().toLowerCase() === String(c.company_name || "").trim().toLowerCase());
          const resolvedCompany = Array.isArray(catchupCompany)
            ? (catchupCompany.length === 1 ? catchupCompany[0] : undefined) : catchupCompany;
          if (resolvedCompany) countedCatchups.push({ companyId: resolvedCompany.id, date: c.period_end, gross: cGross });
          const cFedW = Math.max(0, (Number(c.federal_withholding) || 0) - overlapFedW);
          const cStateW = Math.max(0, (Number(c.state_withholding) || 0) - overlapStateW);
          // Payroll pre-tax (Section 125 — health/dental/other). HSA is tracked
          // separately so it can be classified as W-2 payroll pre-tax or
          // above-the-line based on source.
          const cPayrollPreTaxRaw = (Number(c.healthcare_premiums) || 0)
            + (Number(c.dental_vision) || 0)
            + (Number(c.other_pretax) || 0);
          const cPayrollPreTax = Math.max(0, cPayrollPreTaxRaw - overlapPayrollPreTax);
          const cHsa = Math.max(0, (Number(c.hsa_contribution) || 0) - overlapHsa);
          // Recorded paychecks replace their share of the summary total first; the
          // rest keeps the summary's own traditional / Roth classification.
          const deferralResidual = ytdDeferralResidual(c as any, overlapping);
          const cRetire = deferralResidual.traditional;
          const cSection125 = Math.max(0, Number(c.healthcare_premiums || 0) + Number(c.dental_vision || 0) - overlapping.reduce((sum: number, e: any) => sum + (isHealthcarePretax(e) ? Number(e.healthcare_deduction || 0) : 0), 0));
          reconciledYtdSummaries.push({
            id: c.id, bucket: targetBucket, companyId: resolvedCompany?.id ?? null,
            companyName: resolvedCompany?.name ?? String(c.company_name || ""),
            periodStart: c.period_start, periodEnd: c.period_end, gross: cGross,
            federalWithheld: targetBucket === "business" ? 0 : cFedW, stateWithheld: cStateW,
            payrollPreTax: cPayrollPreTax, section125: targetBucket === "w2" ? cSection125 + cHsa : 0, hsa: cHsa, retirement: cRetire,
            rothRetirement: Math.round((deferralResidual.sharedRoth + deferralResidual.gov457Roth) * 100) / 100,
            expenses: targetBucket === "business" ? Math.max(0, Number((c as any).business_expenses) || 0) : 0,
            ownerPerson: (c as any).owner_person === "spouse" ? "spouse" : (c as any).owner_person === "primary" ? "primary" : null,
            ...(targetBucket === "w2"
              ? ytdPayrollResidual({
                  residualGross: cGross, residualSection125: cSection125 + cHsa,
                  summarySocialSecurityWithheld: Number((c as any).ss_withholding) || 0,
                  summaryMedicareWithheld: Number((c as any).medicare_withholding) || 0,
                  overlappingPaychecks: overlapping,
                })
              : {}),
          });

          if (overlapping.length > 0 || (targetBucket === "business" && recon.receiptsById.has(String(c.id)))) {
            overlapDebug.push({
              catchupId: c.id,
              source: c.source_type,
              period: `${c.period_start}..${c.period_end}`,
              overlappingRows: overlapping.length,
              subtractedGross: overlapGross,
              subtractedTxGross: overlapTxGross,
              subtractedFedW: overlapFedW,
            });
          }

          bucket.gross += cGross;
          // BUSINESS BUCKET: federal withholding entered on a 1099/K-1 YTD
          // catch-up represents "Federal estimated taxes paid YTD" (the form
          // labels it as such). It is mirrored into the `tax_payments` table
          // by `syncCatchupMirror` so it flows through `actualEstimatedPaymentsMade`
          // and shows up in Tax Overview's "Estimated payments made" line +
          // the quarterly payment summary. We must NOT also add it here as
          // business withholding, or every dollar would be credited twice.
          if (targetBucket !== "business") {
            bucket.federalWithheld += cFedW;
          }
          bucket.stateWithheld += cStateW;
          bucket.payrollPreTax += cPayrollPreTax;
          bucket.section125 += cSection125;
          bucket.hsa += cHsa;
          bucket.retirement += cRetire;
          if (targetBucket !== "business" && deferralResidual.total > 0) {
            catchupDeferrals.push({ ownerPerson: (c as any).owner_person, companyId: (c as any).company_id, companyName: (c as any).company_name, split: deferralResidual });
          }
          if (targetBucket === "business") {
            const catchupExpenses = Math.max(0, Number((c as any).business_expenses) || 0);
            bucket.expenses += catchupExpenses;
            // Per-entity SE-eligibility: only catch-ups whose linked company
            // is flagged as SE-taxable (active K-1 / 1099) contribute to the
            // SE-tax base. Passive K-1 catch-ups still flow into bucket.gross
            // and bucket.expenses (ordinary business income) but must NOT
            // pollute the SE base or one entity's expenses would erode
            // another entity's SE-taxable net profit.
            const linkedCompany =
              (c.company_id && companies.find((co) => co.id === c.company_id)) ||
              ((c as any).company_name
                ? companies.find(
                    (co) =>
                      co.name.toLowerCase().trim() ===
                      String((c as any).company_name).toLowerCase().trim(),
                  )
                : undefined);
            const seEligible = linkedCompany
              ? isSETaxableEntity({
                  filingType: normalizeFilingType(linkedCompany.companyType),
                  k1TaxTreatment: linkedCompany.k1TaxTreatment,
                  includeSETaxInRecommendation: linkedCompany.includeSETaxInRecommendation,
                })
              : true;
            if (seEligible) {
              bucket.seEligibleGross += cGross;
              bucket.seEligibleExpenses += catchupExpenses;
            }
            if (isPassiveK1Company(linkedCompany)) {
              bucket.passiveK1Gross += cGross;
              bucket.passiveK1Expenses += catchupExpenses;
            }
            if (isBusinessStateEligibleCompany(linkedCompany as any, rates as any)) {
              bucket.businessStateEligibleExpenses += catchupExpenses;
            }
          }
          return acc;
        },
        {
          w2: { gross: 0, federalWithheld: 0, stateWithheld: 0, payrollPreTax: 0, section125: 0, hsa: 0, retirement: 0, expenses: 0, seEligibleGross: 0, seEligibleExpenses: 0, businessStateEligibleExpenses: 0, passiveK1Gross: 0, passiveK1Expenses: 0 },
          business: { gross: 0, federalWithheld: 0, stateWithheld: 0, payrollPreTax: 0, section125: 0, hsa: 0, retirement: 0, expenses: 0, seEligibleGross: 0, seEligibleExpenses: 0, businessStateEligibleExpenses: 0, passiveK1Gross: 0, passiveK1Expenses: 0 },
          other: { gross: 0, federalWithheld: 0, stateWithheld: 0, payrollPreTax: 0, section125: 0, hsa: 0, retirement: 0, expenses: 0, seEligibleGross: 0, seEligibleExpenses: 0, businessStateEligibleExpenses: 0, passiveK1Gross: 0, passiveK1Expenses: 0 },
        },
      );
      return { catchupBuckets, countedCatchups, catchupDeferrals, reconciledYtdSummaries, overlapDebug };
    };
    const catchupsByScope = {
      actualOnly: buildCatchups(ytdBusinessReconciliationActual, true),
      actualPlusPlanned: buildCatchups(ytdBusinessReconciliation, false),
    };
    const overlapDebug = catchupsByScope.actualPlusPlanned.overlapDebug;

    if (
      overlapDebug.length > 0 &&
      typeof window !== "undefined" &&
      import.meta.env?.MODE !== "production"
    ) {
      // eslint-disable-next-line no-console
      console.warn("[useTaxEstimate] YTD catch-up overlap detected — catch-up totals reduced to prevent double-counting:", overlapDebug);
    }

    const selection: RecordSelectionByScope = {};
    // Plan kind of each company's payroll / income-record retirement money (canonical rule).
    const payrollPlanKindOf = payrollPlanKindResolver(
      companies.map((c) => ({ id: c.id, companyType: c.companyType })),
      (retirementContribs || []).map((c) => ({ companyId: c.company_id, accountType: c.account_type })),
    );
    const buildInput = (
      scope: typeof scopedTaxData.actualOnlyTaxInputs,
      incomeScope: "actualOnly" | "actualPlusPlanned",
    ): Omit<UnifiedTaxInput, "includeProjectedIncome"> & { nonOperatingBusinessIncome: number; onboardingForecast: OnboardingForecastRow[]; payrollTaxReconciliation: AnnualPayrollTaxReconciliation; employeeDeferralExclusion: EmployeeDeferralExclusion; governmental457Exclusion: EmployeeDeferralExclusion; forecastIncomeAddOn: ReturnType<typeof remainingForecastIncome>; selfEmployedEmployerRetirementRows: SelfEmployedEmployerRetirementRow[]; standaloneEmployeeRetirementRows: SelfEmployedEmployerRetirementRow[]; taxSavingsComponents: TaxSavingsComponents } => {
      const incomeEntriesClean = scope.incomeEntries;
      const { catchupBuckets, countedCatchups, catchupDeferrals, reconciledYtdSummaries: scopeYtdSummaries } = catchupsByScope[incomeScope];
      // W-2 year-to-date summaries at what is left after recorded paychecks in
      // their period replaced their share: wages and withholding count once.
      const w2YtdResiduals = scopeYtdSummaries.filter((s) => s.bucket === "w2").map((s) => ({
        companyId: s.companyId, companyName: s.companyName, ownerPerson: s.ownerPerson ?? null,
        ficaWages: Math.max(0, s.ficaWages ?? 0),
        socialSecurityWithheld: Math.max(0, s.socialSecurityWithheld ?? 0),
      }));
      const personal = scope.personalEntries;

      // Canonical investment position: realized gains (never proceeds), netted
      // across holding periods, tax-year scoped, loss-limited. It owns the
      // capital-sale Personal Income rows so they are not counted twice.
      const investmentPosition = computeInvestmentPosition({
        investmentEntries: scope.investmentEntries,
        stockTransactions: scope.stockTransactions,
        personalEntries: personal,
        taxYear: currentYear,
        asOf: incomeScope === "actualOnly" ? todayStr : null,
        filingStatus: rates.filingStatus,
        carryforward: carryforwardForYear(rates, currentYear),
        confirmedDuplicateKeys: investmentDuplicateKeys,
        extraRecords: options.extraInvestmentRecords ?? undefined,
      });
      const buckets = aggregateByCategory(personal.filter((e) => !investmentPosition.personalIdsHandled.has(String(e.id))));
      const personalW2 = buckets.w2;
      const personalOrdinary = buckets.ordinary;
      const personalCapGains = buckets.capital_gains;
      const personalRental = buckets.rental;
      const personalLosses = buckets.loss;
      // Federal INCOME TAX withheld only — W-2 SS/Medicare are settled through
      // payroll and must never reduce income-tax liability / projected shortage.
      // Unconfirmed Planner estimates saved to a ledger are ANTICIPATED
      // withholding, never taxes actually paid: their gross stays in income
      // exactly once, their withholding moves to the projected credit.
      const confirmedPersonal = personal.filter((e) => !isProvisionalPayroll(e as any));
      const provisionalPersonal = personal.filter((e) => isProvisionalPayroll(e as any));
      const provisionalBusinessEntries = selectLinkedEnrichmentEntries(
        scope.incomeEntries || [],
        scope.transactions.filter((t) => isProvisionalPayroll(t as any)) as any,
      );
      const provisionalFederalWithheld =
        provisionalPersonal.reduce((s, e) => s + getFederalIncomeTaxWithheld(e as any), 0) +
        provisionalBusinessEntries.reduce((s, e) => s + getFederalIncomeTaxWithheld(e as any), 0);
      const provisionalBusinessStateWithheld = provisionalBusinessEntries.reduce((s, e) => s + Number((e as any).state_withholding || 0), 0);
      const provisionalBusinessFederalWithheld = provisionalBusinessEntries.reduce((s, e) => s + getFederalIncomeTaxWithheld(e as any), 0);
      const provisionalStateWithheld =
        provisionalPersonal.reduce((s, e) => s + Number((e as any).state_withholding || 0), 0) + provisionalBusinessStateWithheld;
      const personalFederalWithheld = confirmedPersonal.reduce((s, e) => s + getFederalIncomeTaxWithheld(e as any), 0);
      const personalStateWithheld = confirmedPersonal.reduce((s, e) => s + Number((e as any).state_withholding || 0), 0);
      const scopedHsaRows = (hsaRows || []).filter((r) =>
        r.source_type === "individual" && (incomeScope === "actualPlusPlanned" || r.contribution_date <= todayStr),
      );
      const individualHsaTotal = scopedHsaRows.reduce((s, r) => s + Number(r.amount || 0), 0);
      // Split HSA on personal entries by classification:
      //   • W-2 personal income → HSA is Section 125 payroll pre-tax
      //   • everything else (ordinary, capital gains, rental, etc.) → above-the-line
      // Individual / manual HSA contributions are always above-the-line.
      let personalHsaW2Pretax = 0;
      let personalHsaAboveLine = 0;
      let personalW2EmployerHsa = 0;
      for (const e of personal) {
        const cat = classifyPersonalIncome(e as any);
        const hsa = Number((e as any).hsa_contribution || 0);
        const employerHsa = Number((e as any).employer_hsa_contribution || 0);
        if (cat === "w2") {
          personalHsaW2Pretax += hsa;
          personalW2EmployerHsa += employerHsa;
        } else {
          personalHsaAboveLine += hsa;
        }
      }
      // Designated pre-tax payroll health premiums (e.g. VA) reduce W-2
      // taxable wages once; entries store the premium only in
      // healthcare_deduction, so this cannot double-count pre_tax_deductions.
      const personalHealthcarePretax = personal.reduce(
        (s, e) =>
          s + (classifyPersonalIncome(e as any) === "w2" && isHealthcarePretax(e as any)
            ? Number((e as any).healthcare_deduction || 0)
            : 0),
        0,
      );
      const personalPreTax = personal.reduce(
        (s, e) => s + Number(e.pre_tax_deductions || 0),
        0,
      ) + personalHsaW2Pretax + personalHealthcarePretax;
      const personalSection125 = personal.reduce((sum, e) => sum + (classifyPersonalIncome(e as any) === "w2" ? paycheckSection125(e as any, isHealthcarePretax(e as any)) : 0), 0);
      const personalNonW2HsaAboveLine = personalHsaAboveLine + individualHsaTotal;
      // Roth deferrals never reduce taxable income; everything else keeps its
      // existing treatment (unclassified amounts are traditional).
      const deferralSplitOf = (amount: unknown, notes: unknown) => splitEmployeeDeferral(amount, readPayrollDetail(notes as string));
      const personalRetirement = personal.reduce((s, e) => {
        const split = deferralSplitOf(e.retirement_401k, (e as any).notes);
        return s + split.sharedTraditional + split.gov457Traditional;
      }, 0);

      // Interest and investment income recorded on the ledger without a business:
      // ordinary income and net investment income, never business revenue.
      const ledgerNonBusinessIncome = scope.canonicalBusiness.taxableInterest + scope.canonicalBusiness.investmentIncome;
      const totalPersonalIncome = personalW2 + personalOrdinary + personalCapGains + personalRental - personalLosses + ledgerNonBusinessIncome;
      const personalNonW2Income = Math.max(0, personalOrdinary + personalCapGains + personalRental - personalLosses) + ledgerNonBusinessIncome;

      // Ordinary slice: net short-term gain + ordinary dividends − allowed
      // capital-loss deduction (can be negative, up to the annual limit).
      const netStockGain = investmentPosition.ordinaryInvestmentIncome;
      // Preferential slice: net long-term gain + qualified dividends.
      const longTermCapitalGains = investmentPosition.preferentialInvestmentIncome;

      // Deductible expenses for AGI: recorded amounts less the known
      // deductibility adjustments Reports applies (50% meals limit). Review
      // flags never disallow anything. Recorded totals are untouched.
      const businessExpenseRows = scope.transactions
        .filter((t) => t.transaction_type === "expense" && !isExcludedFromBusiness(t as any) && t.entity !== "Unassigned")
        // Exclude YTD catch-up expense mirror rows — cu.business.expenses
        // already feeds the tax math; the mirror exists only so Business
        // Activity shows the deduction in the ledger.
        .filter((t) => (t as any).origin_type !== "ytd_catchup") as any[];
      const signedBusinessExpenses = applySameYearRefunds(businessExpenseRows);
      const businessExpenses = businessExpenseRows.reduce((sum, t) => sum + taxDeductibleExpenseAmount(signedBusinessExpenses, t), 0);
      const homeOfficeByCompany = getIncludedHomeOfficeByCompany(homeOfficeDeductions);
      const homeOfficeDeduction = getIncludedHomeOfficeTotal(homeOfficeDeductions);
      let seEligibleHomeOfficeDeduction = 0;
      let businessStateEligibleHomeOfficeDeduction = 0;
      for (const [companyId, amount] of homeOfficeByCompany.entries()) {
        const company = companies.find((c) => c.id === companyId);
        const filing = normalizeFilingType(company?.companyType);
        if (isSETaxableEntity({ filingType: filing, k1TaxTreatment: company?.k1TaxTreatment, includeSETaxInRecommendation: company?.includeSETaxInRecommendation })) {
          seEligibleHomeOfficeDeduction += amount;
        }
        if (company && (filing === "1099_schedule_c" || filing === "k1_partnership" || filing === "scorp_distribution")) {
          const eligible = company.applyBusinessStateTax !== false
            && (rates.businessStateTaxApplicationMode !== "selected" || rates.businessStateTaxCompanyIds.includes(company.id));
          if (eligible) businessStateEligibleHomeOfficeDeduction += amount;
        }
      }

      const totalMiles = (mileageEntries || []).reduce((s, e) => s + Number(e.miles), 0);
      const mileageDeduction = (mileageEntries || []).reduce(
        (s, e) => s + getMileageEntryDeduction(e),
        0,
      );

      const txActualWithholding = scope.transactions
        .filter((t) => t.transaction_type === "income" && !isExcludedFromBusiness(t as any))
        .reduce((s, t) => s + Number(t.actual_withholding || 0), 0);

      // Reserve periods follow the selected tax year's as-of date, not the
      // calendar month the page happens to be opened in.
      const receivedEntries = incomeEntriesClean.filter((e) => e.status === "received");
      const remainingPayPeriods = remainingReservePeriods(taxCtx, receivedEntries.length);

      // Only payments APPLIED to this tax year count (a January payment applied
      // to last year's Q4 is not a current-year credit, and vice versa).
      const quarterlyPaid = taxPayments
        .filter((p) => paymentAppliesToTaxYear(p, currentYear))
        .filter((p) => incomeScope === "actualPlusPlanned" || p.payment_date <= todayStr)
        .reduce((s, p) => s + Number(p.amount), 0);
      const manualSavingsTotal = taxSavings
        .filter((e) => isInTaxYear(e.savings_date, currentYear))
        .filter((e) => incomeScope === "actualPlusPlanned" || e.savings_date <= todayStr)
        .reduce((s, e) => s + Number(e.amount), 0);
      // Per-entry "Additional Tax Reserve" the user marked on income entries
      // is money they manually set aside for taxes (not actual withholding).
      // Roll it into the same non-counted savings bucket so the tax estimator
      // shows it as money already reserved. This must NEVER be added to
      // federal/state/SS/Medicare withholding totals.
      const personalEntryReserves = personal.reduce(
        (s, e) => s + Math.max(0, Number((e as any).additional_tax_reserve || 0)),
        0,
      );
      const businessEntryReserves = incomeEntriesClean.reduce(
        (s, e) =>
          s + (e.linked_transaction_id ? Math.max(0, Number((e as any).additional_tax_reserve || 0)) : 0),
        0,
      );
      // Per-entry actual tax saved on investment income entries (user-entered).
      const investmentActualSaved = sumInvestmentActualTaxSaved(
        (scope.investmentEntries || []).filter((e) => incomeScope === "actualPlusPlanned" || e.entry_date <= todayStr),
      );
      const savingsTotal = manualSavingsTotal + personalEntryReserves + businessEntryReserves + investmentActualSaved;

      // Build the matchable business-income set: active income transactions
      // not excluded from business reports. Pass these (with overrides and
      // planner conversions) so generateProjectedPaychecks can flag converted/
      // matched occurrences and getProjectedTotals excludes them — preventing
      // double-counting of converted planner rows alongside their ledger twin.
      // Year-scoped by each occurrence's final date (same set the W-4 uses).
      // Edit mode: the record being edited is released from the matching
      // inputs too, so the occurrence it was recorded from stays in its own
      // pricing forecast (preview, save and reopen price from one income set).
      const projectedPaychecks = projectWithReplacementScope(
        {
          incomeEntries: incomeEntriesClean,
          transactions: scope.matchingTransactions as any[],
          plannerConversions: plannerConversions || [],
        },
        options.excludeTransactionId,
        (matching) =>
          generateYearScopedProjectedPaychecks(
            streams || [],
            bonuses || [],
            matching.incomeEntries,
            overrides || [],
            matching.plannerConversions,
            buildMatchableBusinessIncomeTransactions(matching.transactions as any),
            undefined,
            closureLookup,
            employerMatchFormulaByStream(streams || [], companies),
            fsaConfigsByStream(streams || [], companies),
            explicitTaxYear,
            healthcarePretaxByStream(streams || [], companies), companies as any,
          ),
      );
      const projTotals = getProjectedTotals(projectedPaychecks, streams || [], companies || []);
      selection[incomeScope] = {
        businessIncomeTransactions: scope.transactions.filter((t) => isCanonicalBusinessIncomeTx(t as any)),
        linkedEnrichmentEntries: selectLinkedEnrichmentEntries(scope.incomeEntries, scope.transactions as any),
        personalEntries: personal,
        projectedPaychecks,
      };

      if (typeof window !== "undefined" && import.meta.env?.DEV && incomeScope === "actualPlusPlanned") {
        const byStatus = projectedPaychecks.reduce<Record<string, { count: number; gross: number }>>((acc, p) => {
          const s = p.matchStatus;
          if (!acc[s]) acc[s] = { count: 0, gross: 0 };
          acc[s].count += 1;
          acc[s].gross += Number(p.grossAmount || 0);
          return acc;
        }, {});
        const actualLedgerIncome =
          (scope.canonicalBusiness.totalBusinessGross || 0) +
          personal.reduce((s, e) => s + Number(e.paycheck_amount || 0), 0);
        const projectedActive = byStatus.active?.gross || 0;
        // eslint-disable-next-line no-console
        console.table({
          "actual ledger income": actualLedgerIncome,
          "projected active income": projectedActive,
          "excluded converted planner": byStatus.converted?.gross || 0,
          "excluded matched planner": byStatus.matched?.gross || 0,
          "excluded suggested planner": byStatus.suggested?.gross || 0,
          "excluded past_due planner": byStatus.past_due?.gross || 0,
          "excluded skipped planner": byStatus.skipped?.gross || 0,
          "TOTAL expected income": actualLedgerIncome + projectedActive,
        });
      }
      // Forecast business expenses are user-entered assumptions on 1099 / K-1 streams
      // that reduce projected SE gross to net business profit. Only counted in the
      // "actual + planned" forecast — actual transactions own the expense side in
      // actual-only mode.
      const forecastBusinessExpenses = incomeScope === "actualPlusPlanned"
        ? Number(projTotals.forecastBusinessExpenses || 0)
        : 0;
      const canonicalBusiness = scope.canonicalBusiness;
      const businessIncome = canonicalBusiness.grossSE + canonicalBusiness.grossOtherBusiness;
      const seEligibleBusinessIncome = canonicalBusiness.grossSE;
      const businessW2 = canonicalBusiness.grossW2Business;
      const businessFederalWithheld = Math.max(0, canonicalBusiness.businessFederalWithheld - provisionalBusinessFederalWithheld);
      const businessStateWithheld = Math.max(0, canonicalBusiness.businessStateWithheld - provisionalBusinessStateWithheld);
      const businessPreTax = canonicalBusiness.businessPreTax;
      const businessNonW2HsaAboveLine = canonicalBusiness.businessNonW2HsaAboveLine;
      const businessRetirement = canonicalBusiness.businessRetirement;
      const ownerHealthcare = canonicalBusiness.ownerHealthcare;
      const businessStateEligibleGross = canonicalBusiness.businessStateEligibleGross;
      const totalBG = canonicalBusiness.totalBusinessGross || 0;
      const eligibleRatio = totalBG > 0 ? businessStateEligibleGross / totalBG : 0;
      const seEligibleRatio = totalBG > 0 ? (canonicalBusiness.seEligibleGross || 0) / totalBG : 0;
      const companyById = new Map(companies.map((c) => [c.id, c] as const));
      const streamById = new Map((streams || []).map((s) => [s.id, s] as const));
      const projectedSEIncome = projectedPaychecks.reduce((sum, p) => {
        if (p.matchStatus !== "active") return sum;
        const stream = streamById.get(p.streamId);
        const company = stream?.source_id ? companyById.get(stream.source_id) : undefined;
        const filing = normalizeFilingType(company?.companyType || stream?.company_type || p.streamCompanyType);
        return isSETaxableEntity({ filingType: filing, k1TaxTreatment: company?.k1TaxTreatment, includeSETaxInRecommendation: company?.includeSETaxInRecommendation })
          ? sum + p.grossAmount
          : sum;
      }, 0);

      // ── YTD catch-up injection ─────────────────────────────────────────────
      // Catch-up entries represent prior-period actuals from a paystub. They
      // ALWAYS apply (in both actualOnly and actualPlusPlanned scopes) because
      // they describe income already earned this tax year before the user
      // started tracking in PaycheckMD. They are NOT projected income.
      const cu = catchupBuckets;
      const cuW2Gross = cu.w2.gross;
      const cuBizGross = cu.business.gross;
      const cuOtherGross = cu.other.gross;
      const cuFedW = cu.w2.federalWithheld + cu.business.federalWithheld + cu.other.federalWithheld;
      const cuStateW = cu.w2.stateWithheld + cu.business.stateWithheld + cu.other.stateWithheld;

      // ── Saved W-2 company projection addon ────────────────────────────────
      // Saved Settings → Companies entries with projectedAnnualGross /
      // expectedFederalWithholdingPerPaycheck should feed the W-2 forecast
      // even when no projected_income_stream exists. We avoid double-counting
      // by (1) skipping companies already covered by an active W-2 stream
      // (by source_id) and (2) subtracting per-company YTD already in
      // `personalW2` from the saved annual gross.
      const w2StreamSourceIds = new Set<string>();
      for (const s of streams || []) {
        if (!s.is_active) continue;
        const ft = normalizeFilingType(s.company_type);
        if (ft !== "w2" && ft !== "scorp_w2") continue;
        if (s.source_id) w2StreamSourceIds.add(s.source_id);
      }
      const ytdGrossByCompanyKey = new Map<string, number>();
      for (const e of personal as any[]) {
        const cat = classifyPersonalIncome(e as any);
        if (cat !== "w2") continue;
        const key = ytdCompanyKey((e as any).company);
        if (!key) continue;
        ytdGrossByCompanyKey.set(
          key,
          (ytdGrossByCompanyKey.get(key) || 0) + Number((e as any).paycheck_amount || 0),
        );
      }
      // Remaining paychecks are counted in the selected tax year: the whole
      // year when it has not started, none once it is finished.
      const forecastFrom = forecastFromDate(taxCtx);
      const forecastFromDay = forecastFrom ? new Date(`${todayStr}T00:00:00`) : null;
      const savedW2Addon =
        incomeScope === "actualPlusPlanned" && forecastFromDay
          ? computeSavedW2CompanyProjectionAddon({
              // Onboarding history has its own bounded forecast path. Do not
              // restore deleted/stopped plans via the ordinary annual addon.
              companies: companies.filter((c) => readOnboardingPlanMeta(c.advancedFieldVisibility)?.taxYear !== currentYear).map((c) => ({
                id: c.id,
                name: c.name,
                companyType: c.companyType,
                payFrequency: c.payFrequency,
                projectedAnnualGross: c.projectedAnnualGross ?? null,
                expectedFederalWithholdingPerPaycheck:
                  c.expectedFederalWithholdingPerPaycheck ?? null,
              })),
              coveredCompanyIds: w2StreamSourceIds,
              ytdGrossByCompanyKey,
              remainingPaychecksFor: (f) => defaultRemainingPaychecks(f || "biweekly", forecastFromDay, currentYear),
              closureWindowFor: (id) => closureWindowForYear(closureLookup.periods, id, todayStr, currentYear),
            })
          : { futureGross: 0, futureFederalWithheld: 0, perCompany: [] };
      const onboardingForecast = incomeScope === "actualPlusPlanned" ? buildOnboardingForecast({
        companies, streams: streams || [], paychecks: projectedPaychecks, taxYear: currentYear,
        countedIncome: [
          ...personal.map((e) => ({ source_id: e.source_id, company: e.company, date: e.income_date, gross: Number(e.paycheck_amount || 0) })),
          ...selection[incomeScope]?.businessIncomeTransactions.map((t) => ({ source_id: t.source_id, vendor: t.vendor, date: t.transaction_date, gross: Math.abs(Number(t.amount) || 0) })) || [],
        ],
        catchups: countedCatchups,
      }) : [];
      const onboardingW2Gross = onboardingForecast.reduce((sum, row) => sum + row.historical, 0);

      // ─── HSA annual-limit cap ────────────────────────────────────────────
      // Cap the above-the-line HSA deduction so (payroll W-2 HSA + employer +
      // allowed above-line) never exceeds the applicable annual limit. Payroll
      // W-2 HSA already reduced W-2 wages upstream — we do NOT invert that; we
      // just cap the above-line bucket. If payroll alone ≥ limit, above-line
      // deductible drops to 0 and no negative deduction is introduced.
      // See src/lib/hsaLimits.ts + src/lib/hsaComputation.ts.
      const w2SectionHsa =
        personalHsaW2Pretax +
        personalW2EmployerHsa +
        (canonicalBusiness.businessW2Hsa || 0) +
        (canonicalBusiness.businessW2EmployerHsa || 0) +
        cu.w2.hsa;
      const rawPersonalAboveLine = personalNonW2HsaAboveLine + cu.other.hsa;
      const rawBusinessAboveLine = businessNonW2HsaAboveLine + cu.business.hsa;
      const totalAboveLineRaw = rawPersonalAboveLine + rawBusinessAboveLine;
      const applicableHsaLimit = resolveApplicableHsaLimit(
        currentYear,
        (rates.hsaCoverageType as "individual" | "family") || "individual",
        !!rates.hsaAge55Catchup,
        (rates as any).hsaCoveragePeriods,
      );
      const roomForAboveLine = Math.max(0, applicableHsaLimit - w2SectionHsa);
      const cappedAboveLineTotal = Math.min(totalAboveLineRaw, roomForAboveLine);
      const aboveLineReduction = totalAboveLineRaw - cappedAboveLineTotal;
      // Take reduction from personal first, then business — the engine sums
      // them, so the split is presentation-only.
      const reducePersonal = Math.min(aboveLineReduction, rawPersonalAboveLine);
      const reduceBusiness = aboveLineReduction - reducePersonal;
      const cappedPersonalNonW2Hsa = Math.max(0, rawPersonalAboveLine - reducePersonal);
      const cappedBusinessNonW2Hsa = Math.max(0, rawBusinessAboveLine - reduceBusiness);

      // ── Per-earner Social Security wage base ─────────────────────────────
      // Spouse-owned W-2 wages (companies.employee_role = "spouse", resolved by
      // stable source id first) never consume the SE earner's wage base.
      const earnerCompanies = companies.map((c) => ({ id: c.id, name: c.name, employeeRole: (c as any).employeeRole ?? null }));
      let spouseW2FicaWages = 0;
      for (const e of personal as any[]) {
        if (classifyPersonalIncome(e) !== "w2") continue;
        const earner = resolveIncomeEarnerFor({ sourceId: e.source_id, companyName: e.company }, earnerCompanies);
        if (earner !== "spouse") continue;
        spouseW2FicaWages += Math.max(0, Number(e.paycheck_amount || 0) - paycheckSection125(e, isHealthcarePretax(e)));
      }
      for (const c of w2YtdResiduals) {
        const earner = c.ownerPerson === "spouse"
          ? "spouse"
          : resolveIncomeEarnerFor({ sourceId: c.companyId, companyName: c.companyName }, earnerCompanies);
        if (earner !== "spouse") continue;
        spouseW2FicaWages += c.ficaWages;
      }
      let projectedSpouseW2FicaWages = 0;
      for (const p of projectedPaychecks) {
        if (p.matchStatus !== "active") continue;
        const stream = streamById.get(p.streamId);
        const filing = normalizeFilingType(stream?.company_type || p.streamCompanyType);
        if (filing !== "w2") continue;
        const earner = resolveIncomeEarnerFor({ sourceId: stream?.source_id, companyName: stream?.company }, earnerCompanies);
        if (earner !== "spouse") continue;
        projectedSpouseW2FicaWages += Math.max(0, p.grossAmount - getProjectedTotals([p], streams || [], companies).section125Deductions);
      }
      // ── Additional Medicare Tax withholding (Form 8959 Part V) ───────────
      // Per employer, because employers withhold the 0.9% on their own wages
      // above $200,000. Kept apart from ordinary Medicare and income tax.
      const medicareEmployers = new Map<string, EmployerMedicareWages>();
      const medicareEmployer = (key: string) => {
        let row = medicareEmployers.get(key);
        if (!row) { row = { key, actualWages: 0, actualWagesWithMedicareRecorded: 0, actualMedicareWithheld: 0, projectedWages: 0 }; medicareEmployers.set(key, row); }
        return row;
      };
      // Name first (resolved from the saved company) so a paycheck without a
      // company id still joins the same employer as its Planner stream.
      // Each person has their own wage count: a spouse at the same employer
      // is a separate accumulator, never merged by the employer's name.
      const employerKey = (sourceId: unknown, name: unknown, taxpayer?: "primary" | "spouse") => {
        const base = String((sourceId ? companyById.get(String(sourceId))?.name : "") || name || sourceId || "unknown").trim().toLowerCase();
        const who = taxpayer ?? resolveIncomeEarnerFor({ sourceId: (sourceId as string) ?? null, companyName: (name as string) ?? null }, earnerCompanies);
        return who === "spouse" ? `${base}::spouse` : base;
      };
      // ── Annual Social Security reconciliation (same employers, same wages) ─
      // Per employer and per taxpayer, in pay-date order: each employer stops
      // at the wage base on its own, so several employers can over-withhold.
      const payrollEmployers = new Map<string, PayrollEmployerBaseline>();
      const payrollEmployer = (key: string, taxpayer: "primary" | "spouse", name: unknown) => {
        let row = payrollEmployers.get(key);
        if (!row) { row = { key, name: String(name || key), taxpayer, actualWages: 0, actualSocialSecurityWithheld: 0 }; payrollEmployers.set(key, row); }
        return row;
      };
      const plannedPayroll: PlannedPayrollPaycheck[] = [];
      const earnerOf = (sourceId: unknown, name: unknown) =>
        resolveIncomeEarnerFor({ sourceId: (sourceId as string) ?? null, companyName: (name as string) ?? null }, earnerCompanies);
      for (const e of personal as any[]) {
        if (classifyPersonalIncome(e) !== "w2") continue;
        const wages = Math.max(0, Number(e.paycheck_amount || 0) - paycheckSection125(e, isHealthcarePretax(e)));
        const row = medicareEmployer(employerKey(e.source_id, e.company));
        const payrollRow = payrollEmployer(row.key, earnerOf(e.source_id, e.company), e.company);
        // Unconfirmed estimate: projected wages, no recorded Medicare credit.
        if (isProvisionalPayroll(e)) {
          row.projectedWages += wages;
          plannedPayroll.push({ date: String(e.income_date), employerKey: row.key, ficaWages: wages });
          continue;
        }
        row.actualWages += wages;
        payrollRow.actualWages! += wages;
        payrollRow.actualSocialSecurityWithheld! += Math.max(0, Number(e.ss_withholding || 0));
        const medicare = Number(e.medicare_withholding || 0);
        if (medicare > 0) { row.actualWagesWithMedicareRecorded += wages; row.actualMedicareWithheld += medicare; }
      }
      // Year-to-date summaries add only what recorded paychecks in the same
      // period have not already counted (wages and Social Security alike), on
      // that employer's and that person's own accumulator.
      for (const c of w2YtdResiduals) {
        const key = employerKey(c.companyId, c.companyName, c.ownerPerson === "spouse" ? "spouse" : undefined);
        medicareEmployer(key).actualWages += c.ficaWages;
        const payrollRow = payrollEmployer(key, c.ownerPerson === "spouse" ? "spouse" : earnerOf(c.companyId, c.companyName), c.companyName);
        payrollRow.actualWages! += c.ficaWages;
        payrollRow.actualSocialSecurityWithheld! += c.socialSecurityWithheld;
      }
      // Planned paychecks belong to the full-year reconciliation only: the
      // recorded one carries recorded wages and withholding, nothing scheduled.
      for (const p of incomeScope === "actualPlusPlanned" ? projectedPaychecks : []) {
        if (p.matchStatus !== "active") continue;
        const stream = streamById.get(p.streamId);
        // S-corporation owner wages are W-2 wages of that corporation.
        const projectedFiling = normalizeFilingType(stream?.company_type || p.streamCompanyType);
        if (projectedFiling !== "w2" && projectedFiling !== "scorp_w2") continue;
        const plannedWages = Math.max(0, p.grossAmount - getProjectedTotals([p], streams || [], companies).section125Deductions);
        const plannedKey = employerKey(stream?.source_id, stream?.company);
        // Amounts typed in for this one paycheck are kept exactly, $0 included.
        const override = plannedWithholdingOverrides(p);
        // The Planner's own pass priced this paycheck; the reconciliation walks the same saved amounts.
        const walked = plannedPayrollWalkAmounts(p);
        const medicareRow = medicareEmployer(plannedKey);
        (medicareRow.projectedPaychecks ??= []).push({
          date: p.date,
          wages: plannedWages,
          manualAdditionalWithheld: override.medicare != null
            ? Math.max(0, override.medicare - plannedWages * REGULAR_MEDICARE_TAX_RATE)
            // A schedule that saves Social Security but no Medicare has none on its paychecks.
            : walked.classified && walked.savedMedicare === 0 ? 0 : null,
        });
        payrollEmployer(plannedKey, earnerOf(stream?.source_id, stream?.company), stream?.company);
        plannedPayroll.push({
          date: p.date, employerKey: plannedKey, ficaWages: plannedWages,
          ...(walked.classified ? {
            savedSocialSecurity: walked.savedSocialSecurity, savedMedicare: walked.savedMedicare,
            fixedSocialSecurity: walked.fixedSocialSecurity, fixedMedicare: walked.fixedMedicare,
          } : {}),
        });
      }
      // Employers forecast from Settings only (no Planner stream): the same
      // remaining wages the household liability already counts. Companies with
      // an active W-2 stream are excluded upstream, so nothing is counted twice.
      for (const c of savedW2Addon.perCompany) {
        medicareEmployer(employerKey(c.companyId, c.companyName)).projectedWages += Math.max(0, c.futureGross);
        payrollEmployer(employerKey(c.companyId, c.companyName), earnerOf(c.companyId, c.companyName), c.companyName);
        plannedPayroll.push({ date: `${currentYear}-12-31`, employerKey: employerKey(c.companyId, c.companyName), ficaWages: Math.max(0, c.futureGross) });
      }
      for (const row of onboardingForecast) {
        if (row.bucket !== "w2") continue;
        medicareEmployer(employerKey(row.companyId, row.companyName)).projectedWages += Math.max(0, row.historical);
        payrollEmployer(employerKey(row.companyId, row.companyName), earnerOf(row.companyId, row.companyName), row.companyName);
        plannedPayroll.push({ date: `${currentYear}-12-31`, employerKey: employerKey(row.companyId, row.companyName), ficaWages: Math.max(0, row.historical) });
      }
      // The excess Social Security credit from this one reconciliation is the
      // only source of the federal payment credit below: liability, wages and
      // each paycheck's own withholding are unchanged.
      const payrollTaxReconciliation = reconcileAnnualPayrollTax({
        taxYear: currentYear,
        filingStatus: rates.filingStatus as FilingStatus,
        employers: [...payrollEmployers.values()],
        paychecks: plannedPayroll,
      });
      const additionalMedicareWithholding = computeAdditionalMedicareWithholding([...medicareEmployers.values()]);
      const excessSocialSecurity = excessSocialSecurityCredits(payrollTaxReconciliation);

      // ── Employee retirement deferrals: tax exclusion per person ──────────
      // Payroll deducts what was elected, but only the amount up to each
      // person's annual limit leaves federal taxable income. The rest stays
      // taxable (it is not added to wages, only not subtracted). Saved and
      // planned paycheck amounts are untouched.
      const confirmedDeferrals = emptyDeferrals();
      const rothDeferrals = emptyDeferrals();
      // Governmental 457(b) has its own annual limit, separate from 401(k)/403(b).
      const confirmed457 = emptyDeferrals();
      const planned457 = emptyDeferrals();
      const roth457 = emptyDeferrals();
      let plannedRothTotal = 0;
      for (const e of personal as any[]) {
        const amount = Number(e.retirement_401k || 0);
        if (!(amount > 0)) continue;
        const who = earnerOf(e.source_id, e.company);
        const split = deferralSplitOf(amount, e.notes);
        confirmedDeferrals[who] += split.sharedTraditional;
        rothDeferrals[who] += split.sharedRoth;
        confirmed457[who] += split.gov457Traditional;
        roth457[who] += split.gov457Roth;
      }
      for (const c of catchupDeferrals) {
        const who = c.ownerPerson === "spouse" ? "spouse" : earnerOf(c.companyId, c.companyName);
        confirmedDeferrals[who] += c.split.sharedTraditional;
        rothDeferrals[who] += c.split.sharedRoth;
        confirmed457[who] += c.split.gov457Traditional;
        roth457[who] += c.split.gov457Roth;
      }
      const plannedDeferrals = emptyDeferrals();
      for (const p of projectedPaychecks) {
        // Same paychecks `getProjectedTotals` counts.
        if (p.matchStatus !== "active" || !(Number(p.retirement401k) > 0)) continue;
        const stream = streamById.get(p.streamId);
        const who = p.payrollTax?.employerKey
          ? payrollTaxpayerOfKey(p.payrollTax.employerKey)
          : earnerOf(stream?.source_id ?? p.streamSourceId, stream?.company ?? p.label);
        const split = splitEmployeeDeferral(p.retirement401k, p.payrollDetail);
        plannedDeferrals[who] += split.sharedTraditional;
        planned457[who] += split.gov457Traditional;
        if (incomeScope === "actualPlusPlanned") {
          rothDeferrals[who] += split.sharedRoth;
          roth457[who] += split.gov457Roth;
          plannedRothTotal += split.sharedRoth + split.gov457Roth;
        }
      }
      // Employee deferrals recorded on business income share the same limit.
      // Their deduction stays in the business retirement deduction; here they
      // only use room, once, and never when already counted as a paycheck.
      const businessLinkedDeferrals = sumBusinessLinkedEmployeeDeferrals({
        linkedEntries: canonicalBusiness.linkedRetirementEntries as any[],
        paycheckEntryIds: new Set((personal as any[]).map((e) => String(e.id))),
        unresolved: scopedTaxData.uncountedRetirementRecords,
        asOf: incomeScope === "actualOnly" ? todayStr : null,
        planKindOf: payrollPlanKindOf,
        earnerOf,
      });
      const employeeDeferralExclusion = computeEmployeeDeferralExclusion({
        limit: employeeDeferralExclusionLimits(currentYear, (rates as any)?.dateOfBirth ?? null),
        confirmed: confirmedDeferrals,
        businessLinked: businessLinkedDeferrals,
        planned: incomeScope === "actualPlusPlanned" ? plannedDeferrals : undefined,
        standalone: standaloneRetirementRouting[incomeScope].standaloneEmployee402g,
        roth: rothDeferrals,
      });
      const governmental457Exclusion = computeEmployeeDeferralExclusion({
        limit: employeeDeferralExclusionLimits(currentYear, (rates as any)?.dateOfBirth ?? null),
        confirmed: confirmed457,
        planned: incomeScope === "actualPlusPlanned" ? planned457 : undefined,
        roth: roth457,
      });
      // Anticipated income from the Annual Financial Setup that is not recorded
      // yet. It counts only in the setup's own preview (planOverride): an
      // approved plan never adds it to Dashboard, Tax Overview or W-4 figures.
      const forecastIncomeAddOn = remainingForecastIncome({
        forecast: incomeScope === "actualPlusPlanned" ? forecastIncomeForEstimate(setupAssumptions, { scenario: !!planOverride }) : null,
        taxYear: currentYear,
        today: todayStr,
        // Recorded ordinary investment income of every kind replaces the forecast:
        // net short-term gains and ordinary dividends, plus taxable interest and
        // dividends recorded as Personal Income or on the ledger. A capital loss
        // never lowers the interest already recorded.
        recordedOrdinaryInvestment: Math.max(0, netStockGain) + personalNetInvestmentIncome(personal) + ledgerNonBusinessIncome,
        recordedPreferentialInvestment: longTermCapitalGains,
      });

      // Personal Income dividends and taxable interest are already in ordinary
      // income (personalOrdinary); here they only join the §1411 base.
      // Passive K-1 partnership income is net investment income (§1411) as well
      // as ordinary business income. Counted once per source: recorded receipts
      // and the reconciled year-to-date remainder, plus still-active Planner
      // occurrences in the full-year view, less that partnership's own
      // expenses. A net passive loss does not offset other investment income.
      // Self-employment treatment is unchanged.
      const plannedPassiveK1 = (byCompany: Record<string, number> | undefined) =>
        incomeScope === "actualPlusPlanned"
          ? Object.entries(byCompany || {}).reduce((sum, [key, amount]) => {
              const company = key.startsWith("name::")
                ? uniqueCompanyByName(companies, key.slice("name::".length))
                : companyById.get(key);
              return isPassiveK1Company(company) ? sum + (Number(amount) || 0) : sum;
            }, 0)
          : 0;
      const passiveK1NetIncome = Math.max(
        0,
        canonicalBusiness.passiveK1Gross + cu.business.passiveK1Gross + plannedPassiveK1((projTotals as any).forecastBusinessGrossByCompany)
          - canonicalBusiness.passiveK1Expenses - cu.business.passiveK1Expenses - plannedPassiveK1((projTotals as any).forecastBusinessExpensesByCompany),
      );
      // Signed components first, one floor at the end: an allowed capital loss
      // offsets interest, dividends and other investment income.
      const netInvestmentIncome = combineNetInvestmentIncome([
        investmentPosition.netInvestmentIncomeSigned, personalCapGains, personalRental,
        personalNetInvestmentIncome(personal), ledgerNonBusinessIncome,
        forecastIncomeAddOn.ordinaryInvestment, forecastIncomeAddOn.preferentialInvestment,
        passiveK1NetIncome,
      ]);

      return {
        onboardingForecast,
        payrollTaxReconciliation,
        employeeDeferralExclusion,
        governmental457Exclusion,
        forecastIncomeAddOn,
        spouseW2FicaWages,
        projectedSpouseW2FicaWages: projectedSpouseW2FicaWages + onboardingForecast.filter((row) =>
          resolveIncomeEarnerFor({ sourceId: row.companyId, companyName: row.companyName }, earnerCompanies) === "spouse"
        ).reduce((sum, row) => sum + row.historical, 0),
        netInvestmentIncome,
        businessIncome: businessIncome + cuBizGross,
        seEligibleBusinessIncome: seEligibleBusinessIncome + cu.business.seEligibleGross,
        seEligibleBusinessExpenses: canonicalBusiness.seEligibleExpenses + seEligibleHomeOfficeDeduction + forecastBusinessExpenses + cu.business.seEligibleExpenses,
        seEligibleMileageDeduction: mileageDeduction * seEligibleRatio,
        businessW2,
        businessFederalWithheld: businessFederalWithheld + cu.business.federalWithheld,
        businessStateWithheld: businessStateWithheld + cu.business.stateWithheld,
        businessPreTax: businessPreTax + cu.business.payrollPreTax,
        businessSection125: canonicalBusiness.businessSection125,
        personalSection125: personalSection125 + cu.w2.section125 + cu.w2.hsa,
        projectedSection125: projTotals.section125Deductions,
        businessNonW2HsaAboveLine: cappedBusinessNonW2Hsa,
        // Standalone SELF-EMPLOYED employer plan money (employer Solo 401(k),
        // SEP) is routed through the business/employer retirement path. W-2
        // employer contributions are excluded: they are never a personal
        // deduction and must not enter businessRetirement.
        businessRetirement:
          businessRetirement + cu.business.retirement +
          standaloneRetirementRouting[incomeScope].selfEmployedEmployerDeduction,
        // QBI slice: standalone self-employed employer plan money is
        // business-classified, so it belongs here too; W-2 deferrals never do.
        businessRetirementQbi:
          canonicalBusiness.businessRetirementQbi +
          standaloneRetirementRouting[incomeScope].selfEmployedEmployerDeduction,
        // Display only (never read by the engine): the self-employed employer
        // money inside businessRetirement above, by company.
        selfEmployedEmployerRetirementRows: [
          ...(canonicalBusiness.seEmployerRetirementRows ?? []),
          ...(standaloneRetirementRouting[incomeScope].selfEmployedEmployerRows ?? []),
          // Scheduled employer money inside projectedRetirement above.
          ...(incomeScope === "actualPlusPlanned"
            ? Object.entries(((projTotals as any).seEmployerRetirementByCompany || {}) as Record<string, number>)
                .filter(([, amount]) => Number(amount) > 0)
                .map(([key, amount]) => {
                  const byName = key.startsWith("name::");
                  const company = byName ? uniqueCompanyByName(companies, key.slice("name::".length)) : companyById.get(key);
                  return { companyId: company?.id ?? (byName ? null : key), companyName: String(company?.name ?? (byName ? key.slice("name::".length) : "")), amount: Number(amount) };
                })
            : []),
        ],
        // Display only: employee money recorded outside paychecks, by company,
        // before any annual-limit excess is taken off.
        standaloneEmployeeRetirementRows: standaloneRetirementRouting[incomeScope].standaloneEmployeeRows ?? [],
        // Display only (never read by the engine): the parts of the totals in
        // this input that belong to one Tax Savings strategy, so a liability
        // comparison can leave exactly that strategy out.
        taxSavingsComponents: {
          homeOffice: homeOfficeDeduction,
          seEligibleHomeOffice: seEligibleHomeOfficeDeduction,
          payrollHsaPersonal: personalHsaW2Pretax + cu.w2.hsa,
          payrollHsaBusiness: canonicalBusiness.businessW2Hsa || 0,
          payrollHsaProjected: projTotals.w2HsaContribution,
          // The same year, coverage and employer money the above-the-line cap
          // above uses, so Tax Savings applies one eligibility rule.
          hsaEligibility: {
            taxYear: currentYear,
            coverage: (rates.hsaCoverageType as "individual" | "family") || "individual",
            catchUpEligible: !!rates.hsaAge55Catchup,
            coveragePeriods: (rates as any).hsaCoveragePeriods ?? null,
            employer: personalW2EmployerHsa + (canonicalBusiness.businessW2EmployerHsa || 0),
          },
        },
        ownerHealthcare,
        // Forecast: add active planned business receipts for state-tax-eligible
        // companies only (company toggle + application mode + filing type).
        businessStateEligibleGross: businessStateEligibleGross + cuBizGross +
          (incomeScope === "actualPlusPlanned"
            ? sumEligiblePlannedBusinessExpenses((projTotals as any).forecastBusinessGrossByCompany, companies as any, rates as any)
            : 0),
        businessStateEligibleExpenses: canonicalBusiness.businessStateEligibleTxExpenses + businessStateEligibleHomeOfficeDeduction + // Planned + catch-up expenses attributed by their OWN company's
          // eligibility, so a replacement baseline with $0 income keeps them.
          (incomeScope === "actualPlusPlanned"
            ? sumEligiblePlannedBusinessExpenses((projTotals as any).forecastBusinessExpensesByCompany, companies as any, rates as any)
            : 0) +
          cu.business.businessStateEligibleExpenses,
        businessStateEligibleMileage: mileageDeduction * eligibleRatio,
        businessStateEligibleOwnerAdjustments: (ownerHealthcare + businessRetirement) * eligibleRatio,

        personalIncome: totalPersonalIncome + cuW2Gross + cuOtherGross,
        personalW2: personalW2 + cuW2Gross,
        personalNonW2Income: personalNonW2Income + cuOtherGross,
        personalFederalWithheld: personalFederalWithheld + cu.w2.federalWithheld + cu.other.federalWithheld,
        personalStateWithheld: personalStateWithheld + cu.w2.stateWithheld + cu.other.stateWithheld,
        // W-2 catch-up HSA stays in W-2 payroll pre-tax (Section 125).
        // "Other" catch-up HSA + payroll items go to non-W-2 above-line HSA
        // (HSA) and personalPreTax (non-HSA payroll fields) respectively.
        personalPreTax: personalPreTax + cu.w2.payrollPreTax + cu.w2.hsa + cu.other.payrollPreTax,
        personalNonW2HsaAboveLine: cappedPersonalNonW2Hsa,
        // Only the part within each person's annual limit is excluded.
        personalRetirement: Math.max(0, personalRetirement + cu.w2.retirement + cu.other.retirement - employeeDeferralExclusion.confirmedExcess - governmental457Exclusion.confirmedExcess),
        netStockGain: netStockGain + forecastIncomeAddOn.ordinaryInvestment,
        longTermCapitalGains: longTermCapitalGains + forecastIncomeAddOn.preferentialInvestment,
        businessExpenses: businessExpenses + homeOfficeDeduction + forecastBusinessExpenses + cu.business.expenses,
        mileageDeduction,
        // EMPLOYEE pre-tax plan money only, classified by the canonical engine.
        // Employer money goes through businessRetirement; Roth is never
        // deductible; Traditional IRA needs MAGI, so it routes $0 here.
        annualizedRetirement:
          Math.max(0, standaloneRetirementRouting[incomeScope].employeePreTaxDeduction - employeeDeferralExclusion.standaloneExcess) +
          standaloneRetirementRouting[incomeScope].traditionalIraDeduction,
        txActualWithholding,
        actualAdditionalMedicareWithheld: additionalMedicareWithholding.actual,
        projectedAdditionalMedicareWithheld: additionalMedicareWithholding.projected,
        actualExcessSocialSecurityCredit: excessSocialSecurity.actual,
        projectedExcessSocialSecurityCredit: excessSocialSecurity.projected,
        actualEstimatedPaymentsMade: quarterlyPaid,
        taxSavingsSetAside: savingsTotal,
        remainingPayPeriods,
        projectedW2Income: projTotals.w2Income + savedW2Addon.futureGross + onboardingW2Gross,
        projectedSEIncome,
        projectedOtherIncome: projTotals.otherIncome + Math.max(0, projTotals.seIncome - projectedSEIncome) + forecastIncomeAddOn.otherIncome,
        // The part of projectedOtherIncome that is not business income. The rest
        // (passive K-1, S-corp distributions) reaches AGI through business income only.
        projectedNonBusinessOtherIncome: forecastIncomeAddOn.otherIncome,
        // Display only: business gross outside Schedule C / K-1, which the
        // Dashboard shows under Other rather than Business Profit.
        nonOperatingBusinessIncome: canonicalBusiness.grossNonOperatingBusiness + (incomeScope === "actualPlusPlanned" ? projTotals.otherIncome : 0),
        projectedFederalWithheld: projTotals.federalWithheld + savedW2Addon.futureFederalWithheld + provisionalFederalWithheld,
        projectedStateWithheld: projTotals.stateWithheld + provisionalStateWithheld,
        projectedPreTax: projTotals.preTaxDeductions,
        // Scheduled self-employed employer money (1099 / K-1 only, never a W-2
        // match) is deductible once; it is not an employee deferral, so the
        // employee-limit excess never reduces it.
        projectedRetirement: Math.max(0, projTotals.retirement401k - plannedRothTotal - employeeDeferralExclusion.plannedExcess - governmental457Exclusion.plannedExcess)
          + (incomeScope === "actualPlusPlanned" ? Number((projTotals as any).seEmployerRetirement || 0) : 0),
        projectedSeRetirement: (projTotals as any).retirement401kSe ?? 0,
        projectedHealthInsuranceDeduction: projTotals.healthInsuranceDeduction,
        filingStatus: rates.filingStatus as FilingStatus,
        // Prior-year figures for THIS tax year's safe-harbor test.
        lastYearTax: priorYearInput.priorYearTax ?? 0,
        priorYearAgi: priorYearInput.priorYearAgi,
        standardDeductionOverride: rates.standardDeductionOverride,
        ssWageCap: rates.ssWageCap,
        taxYear: currentYear,
        // Legacy flat itemized settings still flow through; the canonical engine
        // enforces max(standard, itemized) so these can never lower the deduction.
        deductionType: rates.deductionType,
        itemizedDeductionAmount: rates.itemizedDeductionAmount,
        // SALT detail only — no MAGI is computed here. The engine phases the
        // SALT cap down against its own canonical AGI for this mode.
        itemizedInputs: buildEngineItemizedInputs({
          rates,
          hasFeatureAccess: itemizedDeductionsAllowed,
          stateWithheldEstimate:
            personalStateWithheld + cu.w2.stateWithheld + cu.other.stateWithheld
            + businessStateWithheld + cu.business.stateWithheld + provisionalStateWithheld
            + (incomeScope === "actualPlusPlanned" ? projTotals.stateWithheld : 0),
        }),

        // This setting is expected annual interest, not verified recorded
        // payments. No recorded student-loan-interest source is available here.
        studentLoanInterestPaid: incomeScope === "actualPlusPlanned"
          ? (rates as any).studentLoanInterestAnnual ?? 0
          : 0,
        qualifyingChildrenCount: rates.qualifyingChildrenCount,
        otherDependentsCount: rates.otherDependentsCount,
        withholdingOverrideType: rates.withholdingOverrideType,
        withholdingOverridePercent: rates.withholdingOverridePercent,
        withholdingOverrideAmount: rates.withholdingOverrideAmount,
        withholdingMethod: rates.withholdingMethod,
        manualEffectiveTaxRate: rates.manualEffectiveTaxRate,
        stateIncomeTaxEnabled: rates.stateIncomeTaxEnabled,
        personalStateTaxMode: rates.personalStateTaxMode,
        personalStateTaxRate: rates.personalStateTaxRate,
        personalStateTaxAnnualEstimate: rates.personalStateTaxAnnualEstimate,
        businessStateTaxEnabled: rates.businessStateTaxEnabled,
        businessStateTaxRate: rates.businessStateTaxRate,
        businessStateTaxBase: rates.businessStateTaxBase,
      };
    };

    const actualOnlyTaxInputs = buildInput(scopedTaxData.actualOnlyTaxInputs, "actualOnly");
    const includePlannedTaxInputs = buildInput(scopedTaxData.includePlannedTaxInputs, "actualPlusPlanned");
    return {
      actualOnlyTaxInputs, includePlannedTaxInputs, selection,
      reconciledYtdSummaries: catchupsByScope.actualOnly.reconciledYtdSummaries,
      reconciledYtdSummariesForecast: catchupsByScope.actualPlusPlanned.reconciledYtdSummaries,
    };
    // `overrides` and `plannerConversions` MUST stay in this list: they feed
  // generateProjectedPaychecks inside buildInput. Omitting them froze the
  // headline Projected Income / Projected Taxes numbers after an occurrence
  // edit or a planner conversion.
}, [isLoading, inputsFailed, currentYear, explicitTaxYear, taxCtx.position, priorYearInput, investmentDuplicateKeys, rates, reconciledIncomeEntries, scopedTaxData, hsaRows, todayStr, mileageEntries, taxPayments, taxSavings, streams, bonuses, overrides, plannerConversions, companies, isHealthcarePretax, annualizedRetirement, standaloneRetirementRouting, retirementContribs, homeOfficeDeductions, ytdCatchups, itemizedDeductionsAllowed, closureLookup, options.excludeTransactionId, options.extraInvestmentRecords, setupAssumptions, ytdBusinessReconciliation, ytdBusinessReconciliationActual]);

  // While saved records are re-read in the background, every figure below keeps
  // coming from the last fully loaded set, so an estimate never passes through
  // a half-refreshed state (see createSettledHold).
  const scopedBaseInputs = holdSettledBaseInputs(
    `${currentYear}|${options.excludeTransactionId ?? ""}|${options.excludeInvestmentEntryId ?? ""}|${investmentDraftKey(options.extraInvestmentRecords)}`,
    liveBaseInputs,
    inputReadiness,
  ) as typeof liveBaseInputs;

  const quarterWeightIncome = useMemo(() => {
    const scope = scopedTaxData?.includePlannedTaxInputs;
    const summaries = (scopedBaseInputs?.reconciledYtdSummariesForecast ?? []) as ReconciledYtdSummary[];
    return {
      transactions: ((scope?.transactions || []) as any[]).filter(
        (t) => t.transaction_type === "income" && incomeClassifier.isCounted(t),
      ),
      personalEntries: [
        ...((scope?.personalEntries || []) as any[]),
        ...summaries.filter((s) => s.gross > 0).map((s) => ({
          id: `ytd-summary:${s.id}`, income_date: s.periodEnd, gross_amount: s.gross, paycheck_amount: s.gross,
        })),
      ],
    };
  }, [scopedTaxData, scopedBaseInputs, incomeClassifier]);

  const actualResult = useMemo(() => {
    if (!scopedBaseInputs) return null;
    return computeUnifiedTaxEstimate({ ...scopedBaseInputs.actualOnlyTaxInputs, includeProjectedIncome: false });
  }, [scopedBaseInputs]);

  const paceFromActuals = useMemo(() => {
    if (!scopedBaseInputs) return null;
    // A finished year is already a full year; only the running year is
    // annualized, from its own as-of month.
    const annualizationFactor = paceAnnualizationFactor(taxCtx);
    const actual = scopedBaseInputs.actualOnlyTaxInputs;
    // SALT is recomputed by the engine against the ANNUALIZED canonical AGI.
    // The YTD-withholding-derived state income tax estimate is annualized too;
    // a saved annual estimate is already annual and is left alone.
    const paceItemizedInputs = actual.itemizedInputs
      ? {
          ...actual.itemizedInputs,
          stateIncomeTaxEstimate:
            (rates?.personalStateTaxAnnualEstimate ?? 0) > 0
              ? actual.itemizedInputs.stateIncomeTaxEstimate
              : actual.itemizedInputs.stateIncomeTaxEstimate * annualizationFactor,
        }
      : undefined;

    return computeUnifiedTaxEstimate({
      ...actual,
      itemizedInputs: paceItemizedInputs,

      businessIncome: actual.businessIncome * annualizationFactor,
      seEligibleBusinessIncome: actual.seEligibleBusinessIncome * annualizationFactor,
      seEligibleBusinessExpenses: (actual.seEligibleBusinessExpenses ?? actual.businessExpenses) * annualizationFactor,
      seEligibleMileageDeduction: (actual.seEligibleMileageDeduction ?? actual.mileageDeduction) * annualizationFactor,
      businessW2: actual.businessW2 * annualizationFactor,
      businessPreTax: actual.businessPreTax * annualizationFactor,
      businessSection125: (actual.businessSection125 ?? 0) * annualizationFactor,
      personalSection125: (actual.personalSection125 ?? 0) * annualizationFactor,
      businessNonW2HsaAboveLine: (actual.businessNonW2HsaAboveLine ?? 0) * annualizationFactor,
      businessRetirement: actual.businessRetirement * annualizationFactor,
      ownerHealthcare: actual.ownerHealthcare * annualizationFactor,
      businessStateEligibleGross: actual.businessStateEligibleGross * annualizationFactor,
      businessStateEligibleExpenses: actual.businessStateEligibleExpenses * annualizationFactor,
      businessStateEligibleMileage: actual.businessStateEligibleMileage * annualizationFactor,
      businessStateEligibleOwnerAdjustments: actual.businessStateEligibleOwnerAdjustments * annualizationFactor,
      personalIncome: actual.personalIncome * annualizationFactor,
      personalW2: actual.personalW2 * annualizationFactor,
      personalNonW2Income: actual.personalNonW2Income * annualizationFactor,
      personalPreTax: actual.personalPreTax * annualizationFactor,
      personalNonW2HsaAboveLine: (actual.personalNonW2HsaAboveLine ?? 0) * annualizationFactor,
      // Annualized pace still stops at each person's annual limit.
      personalRetirement: computeEmployeeDeferralExclusion({
        limit: actual.employeeDeferralExclusion.limit,
        confirmed: {
          primary: actual.employeeDeferralExclusion.confirmed.primary * annualizationFactor,
          spouse: actual.employeeDeferralExclusion.confirmed.spouse * annualizationFactor,
        },
        // Recorded on business income: annualized like the business deduction it belongs to.
        businessLinked: {
          primary: actual.employeeDeferralExclusion.businessLinked.primary * annualizationFactor,
          spouse: actual.employeeDeferralExclusion.businessLinked.spouse * annualizationFactor,
        },
        roth: {
          primary: actual.employeeDeferralExclusion.roth.primary * annualizationFactor,
          spouse: actual.employeeDeferralExclusion.roth.spouse * annualizationFactor,
        },
      }).confirmedExcluded + computeEmployeeDeferralExclusion({
        limit: actual.governmental457Exclusion.limit,
        confirmed: {
          primary: actual.governmental457Exclusion.confirmed.primary * annualizationFactor,
          spouse: actual.governmental457Exclusion.confirmed.spouse * annualizationFactor,
        },
        roth: {
          primary: actual.governmental457Exclusion.roth.primary * annualizationFactor,
          spouse: actual.governmental457Exclusion.roth.spouse * annualizationFactor,
        },
      }).confirmedExcluded,
      netStockGain: actual.netStockGain * annualizationFactor,
      businessExpenses: actual.businessExpenses * annualizationFactor,
      mileageDeduction: actual.mileageDeduction * annualizationFactor,
      annualizedRetirement: actual.annualizedRetirement * annualizationFactor,
      includeProjectedIncome: false,
      rateSourceLabel: "actual/YTD income pace",
    });
  }, [scopedBaseInputs, rates?.personalStateTaxAnnualEstimate, taxCtx.position, taxCtx.today]);

  const plannedResult = useMemo(() => {
    if (!scopedBaseInputs) return null;
    return computeUnifiedTaxEstimate({ ...scopedBaseInputs.includePlannedTaxInputs, includeProjectedIncome: true });
  }, [scopedBaseInputs]);

  // Year position decides which figures are meaningful (see selectYearResults):
  // a finished year reports recorded actuals everywhere, and a year that has
  // not started uses the full-year projection instead of a $0 pace.
  const { currentPaceResult, forecastResult } = selectYearResults(taxCtx.position, {
    actual: actualResult, pace: paceFromActuals, planned: plannedResult,
  });

  const actualEstimate = actualResult?.estimate ?? null;
  const currentPaceEstimate = currentPaceResult?.estimate ?? null;
  const forecastEstimate = forecastResult?.estimate ?? null;
  const estimate = taxMode === "forecast" ? forecastEstimate : actualEstimate;

  const actualDebug = actualResult?.debug ?? null;
  const currentPaceDebug = currentPaceResult?.debug ?? null;
  const forecastDebug = forecastResult?.debug ?? null;

  // Dev-only: record which debug object identity this consumer sees. When
  // localStorage["debug:taxEngine"] === "1", assertSingleEstimateInstance
  // will warn if two callers hold different identities for the same scope.
  registerTaxEstimateConsumer("useTaxEstimate", "actual", actualDebug);
  registerTaxEstimateConsumer("useTaxEstimate", "currentPace", currentPaceDebug);
  registerTaxEstimateConsumer("useTaxEstimate", "forecast", forecastDebug);

  return {
    estimate, isLoading, inputsFailed, inputsRefreshing: inputReadiness.refreshing, retryInputs, taxMode, setTaxMode,
    actualEstimate, currentPaceEstimate, forecastEstimate,
    actualDebug,
    currentPaceDebug,
    forecastDebug,
    canonicalInputs: scopedBaseInputs
      ? { actualOnlyTaxInputs: scopedBaseInputs.actualOnlyTaxInputs, includePlannedTaxInputs: scopedBaseInputs.includePlannedTaxInputs }
      : null,
    /** Read-only: the exact records each canonical scope selected. */
    recordSelection: (scopedBaseInputs?.selection ?? null) as RecordSelectionByScope | null,
    mergeLineageFindings: scopedTaxData?.mergeLineageFindings ?? [],
    /** Display only: recorded retirement money left out by the merge selection (never added anywhere). */
    // Only once every input has loaded: before merge confirmations arrive,
    // confirmed payments would briefly look unverified.
    uncountedRetirementRecords: isLoading || inputsFailed ? NO_UNCOUNTED_RETIREMENT : scopedTaxData?.uncountedRetirementRecords ?? NO_UNCOUNTED_RETIREMENT,
    /** Display only: employee retirement money recorded outside paychecks, by company. */
    standaloneEmployeeRetirement: {
      actual: ((scopedBaseInputs?.actualOnlyTaxInputs as any)?.standaloneEmployeeRetirementRows ?? NO_SE_EMPLOYER_ROWS) as SelfEmployedEmployerRetirementRow[],
      forecast: ((scopedBaseInputs?.includePlannedTaxInputs as any)?.standaloneEmployeeRetirementRows ?? NO_SE_EMPLOYER_ROWS) as SelfEmployedEmployerRetirementRow[],
    },
    confirmedGrossByTransactionId: scopedTaxData?.confirmedGrossByTransactionId ?? NO_CONFIRMED_GROSS,
    linkIssues,
    /** Company names whose health-premium treatment is "Not sure" with
     *  premiums present — the estimate excludes any exemption and needs
     *  the user to confirm the treatment in Settings. */
    healthcareTreatmentUnsure,
    onboardingForecast: scopedBaseInputs?.includePlannedTaxInputs.onboardingForecast ?? [],
    /** Year-to-date summaries with the gross the estimate counts for each, after
     *  recorded paychecks and business income replaced their share. */
    reconciledYtdSummaries: (scopedBaseInputs?.reconciledYtdSummaries ?? []) as ReconciledYtdSummary[],
    reconciledYtdSummariesForecast: (scopedBaseInputs?.reconciledYtdSummariesForecast ?? []) as ReconciledYtdSummary[],
    quarterWeightIncome,
    /** Year-to-date mirror rows at the amount they count for (shared with Business Profit and reports). */
    ytdMirrorAmounts: ytdBusinessReconciliationActual.mirrorAmountByTxId,
    ytdMirrorAmountsForecast: ytdBusinessReconciliation.mirrorAmountByTxId,
    /** Imported deposits nobody has classified: saved, not counted as income anywhere. */
    unresolvedIncomeImports: scopedTaxData?.unresolvedIncomeImports ?? { count: 0, amount: 0, transactionIds: [] },
    /** Business gross outside Schedule C / K-1 per scope (Dashboard "Other"). */
    nonOperatingBusinessIncome: {
      actual: scopedBaseInputs?.actualOnlyTaxInputs.nonOperatingBusinessIncome ?? 0,
      forecast: scopedBaseInputs?.includePlannedTaxInputs.nonOperatingBusinessIncome ?? 0,
    },
    /** Annual Social Security / Medicare reconciliation by employer and taxpayer. Its excess Social
     *  Security credit is applied once, as a federal payment credit, in the estimates above. */
    payrollTaxReconciliation: scopedBaseInputs?.includePlannedTaxInputs.payrollTaxReconciliation ?? null,
    payrollTaxReconciliationActual: scopedBaseInputs?.actualOnlyTaxInputs.payrollTaxReconciliation ?? null,
    /** Employee deferrals excluded from taxable income and the amount above each person's limit.
     *  Payroll deductions are unchanged; only the tax exclusion stops at the limit. */
    employeeDeferralExclusion: scopedBaseInputs
      ? {
          actual: scopedBaseInputs.actualOnlyTaxInputs.employeeDeferralExclusion,
          forecast: scopedBaseInputs.includePlannedTaxInputs.employeeDeferralExclusion,
        }
      : null,
    /** Display only: self-employed employer retirement money already inside each scope's deduction. */
    selfEmployedEmployerRetirement: {
      actual: ((scopedBaseInputs?.actualOnlyTaxInputs as any)?.selfEmployedEmployerRetirementRows ?? NO_SE_EMPLOYER_ROWS) as SelfEmployedEmployerRetirementRow[],
      forecast: ((scopedBaseInputs?.includePlannedTaxInputs as any)?.selfEmployedEmployerRetirementRows ?? NO_SE_EMPLOYER_ROWS) as SelfEmployedEmployerRetirementRow[],
    },
    taxYearContext: taxCtx,
  };
}

const NO_SE_EMPLOYER_ROWS: SelfEmployedEmployerRetirementRow[] = [];
const NO_UNCOUNTED_RETIREMENT: UncountedRetirementRecord[] = [];

export interface SelfEmployedEmployerRetirementRow {
  companyId: string | null;
  companyName: string;
  amount: number;
}
