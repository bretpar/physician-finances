/**
 * Canonical builder for `buildQuarterRecommendation` inputs.
 *
 * Both the Dashboard Q-payment callout AND the Tax Overview QuarterlyTracker
 * must call `buildQuarterRecommendation` with identical inputs so the
 * "Recommended quarterly payment" amount cannot drift between screens.
 *
 * This hook produces the canonical input object — everything except `year`
 * and `quarter` (which the consumer chooses based on `getActivePaymentTarget`
 * or the user-selected view).
 *
 * Root cause of the historical $251 drift between Dashboard ($10,197) and
 * Tax Overview ($10,448): each screen built `projectedPaychecks` from a
 * different argument set (Dashboard included overrides + planner
 * conversions + business txs; Taxes did not). Those projected paychecks
 * feed `quarterTarget` in dynamic mode, producing different totals. Going
 * through this single builder removes that class of bug entirely.
 */
import { useOptionalCompanies } from "@/contexts/CompanyContext";
import { useMemo } from "react";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useTransactions } from "@/hooks/useTransactions";
import { useIncomeEntries } from "@/hooks/useIncome";
import { usePersonalIncomeEntries } from "@/hooks/usePersonalIncome";
import { useInvestmentIncomeEntries } from "@/hooks/useInvestmentIncome";
import { useTaxPayments, type TaxPayment } from "@/hooks/useTaxPayments";
import { useTaxSavings } from "@/hooks/useTaxSavings";
import {
  useProjectedStreams,
  useProjectedBonuses,
  useStreamOverrides,
  usePlannerConversions,
  generateYearScopedProjectedPaychecks,
  fsaConfigsByStream, healthcarePretaxByStream } from "@/hooks/useProjectedIncome";
import type { QuarterRecommendationInput } from "@/lib/quarterRecommendation";
import { excludeIncomeEntriesLinkedToTransaction, projectWithReplacementScope } from "@/lib/taxRecommendationContext";
import { computeFutureOccurrenceOrdinaryCoverage } from "@/lib/canonicalEventRecommendation";
import { createSettledHold, type InputReadiness } from "@/lib/inputReadiness";
import { buildPaymentsByJurisdiction } from "@/lib/federalCoverage";
import { useLineageAppliedRecords } from "@/hooks/useConfirmedGrossAmounts";
import { quarterCutoffs } from "@/lib/quarterCutoffs";

export type RecommendationInputStatus = "calculating" | "unavailable" | "ready";
const holdSettledQuarterInput = createSettledHold<QuarterRecommendationSharedInput>();

export interface QuarterRecommendationInputOptions {
  /**
   * Edit mode: the transaction currently being edited. Its row (and every
   * income_entry linked to it, including prior `dynamic_tax_recommendation`
   * snapshots) is removed from the quarterly progress/catch-up context so the
   * saved event is priced once as the replacement draft — never double counted.
   * Create mode passes nothing and is unchanged.
   */
  excludeTransactionId?: string | null;
  /**
   * Tax year whose liability, rules and Planner occurrences feed the quarter
   * target. Omitted = the shared selected financial year. A quarter must
   * always be priced from its own tax year (2026 Q4 from 2026, never 2027).
   */
  taxYear?: number;
}

export interface QuarterRecommendationSharedInput
  extends Omit<QuarterRecommendationInput, "year" | "quarter" | "payments"> {
  /** Annual liability selected from the active tax-mode estimate. */
  annualTaxLiability: number;
  /** Federal income tax portion of the active tax-mode estimate. */
  federalIncomeTax: number;
  /** Self-employment tax portion of the active tax-mode estimate. */
  selfEmploymentTax: number;
  /** State tax (personal + business state) inside `annualTaxLiability`. */
  annualStateTaxLiability: number;
  /** Full TaxPayment rows so consumers like QuarterlyTracker keep their typed shape. */
  payments: TaxPayment[];
  /** Tax year these inputs were calculated for. */
  taxYear: number;
  /** Reserve cutoff of the selected Actual Only / Forecast view. */
  reserveCutoff: string;
  /** Payment-date cutoff, the same rule as Reports. */
  paymentCutoff: string;
  /** True when state income tax is part of the annual liability/target. */
  stateIncomeTaxIncludedInTarget: boolean;
  isLoading: boolean;
  /**
   * A saved record failed to load. Every figure here would be built from an
   * incomplete set, so consumers show the unavailable/retry state instead of
   * an amount — a failed request is never zero income, payments or reserves.
   */
  inputsFailed: boolean;
  /** "ready" only when every saved input loaded successfully. */
  status: RecommendationInputStatus;
  retryInputs: () => void;
  /** Payments applied to this tax year that are not marked Federal or State. */
  unclassifiedPayments: number;
}

/**
 * Returns the canonical input object for `buildQuarterRecommendation`.
 * Consumers add `{ year, quarter }` themselves — typically via
 * `getActivePaymentTarget(now)` on the Dashboard or the user-selected
 * tracker view in Tax Overview.
 */
export function useQuarterRecommendationInput(
  options: QuarterRecommendationInputOptions = {},
): QuarterRecommendationSharedInput {
  const excludeTransactionId = options.excludeTransactionId ?? null;
  const { data: rates, isLoading: ratesLoading } = useTaxSettings();
  const {
    actualEstimate,
    currentPaceEstimate,
    forecastEstimate,
    isLoading: estLoading,
    inputsFailed,
    inputsRefreshing,
    retryInputs,
    taxYearContext,
    quarterWeightIncome,
    taxMode,
  } = useTaxEstimate({ excludeTransactionId, taxYear: options.taxYear });
  const taxYear = taxYearContext.taxYear;
  const { data: transactions, isLoading: txLoading } = useTransactions();
  const { data: incomeEntries, isLoading: incLoading } = useIncomeEntries();
  const { data: personalEntries, isLoading: piLoading } = usePersonalIncomeEntries();
  const { data: investmentEntries } = useInvestmentIncomeEntries();
  const { data: payments = [] } = useTaxPayments();
  const { data: taxSavings = [] } = useTaxSavings();
  const { data: streams } = useProjectedStreams();
  const { data: bonuses } = useProjectedBonuses();
  const { data: overrides } = useStreamOverrides();
  const { data: plannerConversions } = usePlannerConversions();

  // Match Dashboard's full-fidelity projected paychecks: include overrides
  // + planner conversions + business income txs so converted/skipped
  // occurrences don't double-count toward Planned. Tax Overview previously
  // omitted these args, producing a different quarterTarget.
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
        created_at: (t as any).created_at ?? null,
      }));
  }, [transactions]);

  const companyContext = useOptionalCompanies();
  const closureLookup = companyContext?.closureLookup;
  const companies = companyContext?.companies;
  const projectedPaychecks = useMemo(
    () =>
      // Same replacement scope as the estimate: the record being edited does
      // not hold its planned occurrence out of the quarter context.
      projectWithReplacementScope(
        {
          incomeEntries: incomeEntries || [],
          transactions: businessTxsForMatching,
          plannerConversions: plannerConversions || [],
        },
        excludeTransactionId,
        (matching) =>
          // Year decided by each occurrence's final date after overrides.
          generateYearScopedProjectedPaychecks(
            streams || [],
            bonuses || [],
            matching.incomeEntries,
            overrides || [],
            matching.plannerConversions,
            matching.transactions,
            undefined,
            closureLookup,
            undefined,
            fsaConfigsByStream(streams || [], companies || []),
            taxYear,
            healthcarePretaxByStream(streams || [], companies || []), (companies || []) as any,
          ),
      ),
    [streams, bonuses, incomeEntries, overrides, plannerConversions, businessTxsForMatching, closureLookup, companies, taxYear, excludeTransactionId],
  );

  const manualSavings = useMemo(
    () => taxSavings.map((s) => ({ savings_date: s.savings_date, amount: Number(s.amount) })),
    [taxSavings],
  );

  // Choose annual liability by withholding method — identical formula for
  // Dashboard and Tax Overview.
  const method = rates?.withholdingMethod ?? "dynamic_planner";
  const baseEstimate =
    method === "dynamic_planner"
      ? forecastEstimate ?? actualEstimate
      : currentPaceEstimate ?? actualEstimate;
  const annualTaxLiability = Math.max(0, Number(baseEstimate?.totalTaxLiability || 0));
  const annualExcessSocialSecurityCredit = Math.max(0, Number(baseEstimate?.excessSocialSecurityCredit || 0));
  const federalIncomeTax = Math.max(0, Number(baseEstimate?.federalTax || 0));
  const selfEmploymentTax = Math.max(0, Number(baseEstimate?.seTax?.total || 0));
  const annualStateTaxLiability = Math.max(0, Number(baseEstimate?.stateTax || 0));
  const quarterMethod = rates?.quarterlyTrackerMethod ?? "even";
  const stateIncomeTaxIncludedInTarget = !!rates?.stateIncomeTaxEnabled;

  // Canonical ordinary coverage per occurrence (catch-up disabled) so future
  // catch-up credits what each remaining paycheck will really carry.
  const projectedWithCoverage = useMemo(
    () =>
      projectedPaychecks.map((p) => ({
        ...p,
        ordinaryCoverage: computeFutureOccurrenceOrdinaryCoverage({
          estimate: baseEstimate,
          taxSettings: rates as any,
          occurrence: p,
          stateTaxIncludedInTarget: stateIncomeTaxIncludedInTarget,
          w2FundingMethod: (rates as any)?.w2PaycheckRecMethod ?? "annual_w4",
          filingStatus: (rates as any)?.filingStatus ?? undefined,
        }),
      })),
    [projectedPaychecks, baseEstimate, rates, stateIncomeTaxIncludedInTarget],
  );

  // Edit mode (replacement semantics): remove the transaction being edited and
  // every income entry linked to it from the quarter progress context. The
  // saved event must not count toward Paid/Saved progress or the prior
  // compliance baseline while its draft replacement is being priced.
  // Paid / Saved progress reads each merged payment once, from its own record
  // (its saved-for-taxes amount and reserves), not from the linked deposit row.
  const lineageRecords = useLineageAppliedRecords();
  const progressTransactions = (lineageRecords?.transactions ?? transactions) as typeof transactions;
  const progressIncomeEntries = (lineageRecords?.incomeEntries ?? incomeEntries) as typeof incomeEntries;
  const scopedTransactions = useMemo(
    () =>
      excludeTransactionId
        ? (progressTransactions || []).filter((t) => t.id !== excludeTransactionId)
        : progressTransactions || [],
    [progressTransactions, excludeTransactionId],
  );
  const scopedIncomeEntries = useMemo(
    () => excludeIncomeEntriesLinkedToTransaction(progressIncomeEntries || [], excludeTransactionId),
    [progressIncomeEntries, excludeTransactionId],
  );
  const scopedPersonalEntries = useMemo(
    () => excludeIncomeEntriesLinkedToTransaction(personalEntries || [], excludeTransactionId),
    [personalEntries, excludeTransactionId],
  );
  const scopedInvestmentEntries = useMemo(
    () => excludeIncomeEntriesLinkedToTransaction(investmentEntries || [], excludeTransactionId),
    [investmentEntries, excludeTransactionId],
  );

  // Every request above is also an input of the estimate, so its readiness
  // covers them all.
  const isLoading = ratesLoading || estLoading || txLoading || incLoading || piLoading;
  const status: RecommendationInputStatus = inputsFailed ? "unavailable" : isLoading ? "calculating" : "ready";
  const unclassifiedPayments = useMemo(
    () => buildPaymentsByJurisdiction(payments as any[], taxYear, taxYearContext.today).unknown,
    [payments, taxYear, taxYearContext.today],
  );
  const readiness: InputReadiness = {
    status: inputsFailed ? "failed" : isLoading ? "loading" : "ready",
    isLoading,
    failed: inputsFailed,
    refreshing: inputsRefreshing,
  };

  const cutoffs = quarterCutoffs({ taxYear, today: taxYearContext.today, forecast: taxMode === "forecast" });
  const live: QuarterRecommendationSharedInput = {
    ...cutoffs,
    annualTaxLiability,
    annualExcessSocialSecurityCredit,
    federalIncomeTax,
    selfEmploymentTax,
    annualStateTaxLiability,
    quarterMethod,
    incomeEntries: scopedIncomeEntries,
    personalEntries: scopedPersonalEntries,
    transactions: scopedTransactions,
    // Weighting uses what the estimate counts: no unresolved imports,
    // transfers, excluded or merged rows; summaries at their reconciled amount.
    weightTransactions: quarterWeightIncome.transactions,
    weightPersonalEntries: quarterWeightIncome.personalEntries,
    investmentEntries: scopedInvestmentEntries,
    projectedPaychecks: projectedWithCoverage,
    payments,
    taxYear,
    manualSavings,
    // Symmetry: state withholding may only be credited toward quarterly Paid
    // when state income tax is actually part of the target.
    stateIncomeTaxIncludedInTarget,
    isLoading,
    inputsFailed,
    status,
    retryInputs,
    unclassifiedPayments,
  };
  // Hold the last fully loaded set while records refresh in the background.
  const held = holdSettledQuarterInput(`${taxYear}|${excludeTransactionId ?? ""}`, live, readiness) ?? live;
  // Cutoffs follow the view and the date shown now, never a held copy.
  return held === live ? live : { ...held, retryInputs, ...cutoffs };
}
