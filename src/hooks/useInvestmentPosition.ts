import { useMemo } from "react";
import { useInvestmentIncomeEntries, useInvestmentDuplicateConfirmations } from "@/hooks/useInvestmentIncome";
import { useStockTransactions } from "@/hooks/useStocks";
import { usePersonalIncomeEntries } from "@/hooks/usePersonalIncome";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { isPersonalIncomeReportable } from "@/lib/personalIncomeReportability";
import { getTodayLocalDateString } from "@/lib/localDate";
import { useSelectedFinancialYear } from "@/lib/financialYearStore";
import { computeInvestmentPosition, carryforwardForYear, type InvestmentRecord } from "@/lib/investmentCalculation";

/**
 * Shared investment position for displays (Dashboard, Investments, Tax
 * Breakdown). Same pure calculation and same inputs as useTaxEstimate, so
 * every screen reconciles for the same date scope.
 */
export function useInvestmentPosition(options: { excludeInvestmentEntryId?: string | null; extraRecords?: InvestmentRecord[] } = {}) {
  const { data: investmentEntries, isLoading: a } = useInvestmentIncomeEntries();
  const { data: stockTransactions, isLoading: b } = useStockTransactions();
  const { data: personalEntries, isLoading: c } = usePersonalIncomeEntries();
  const { data: settings } = useTaxSettings();
  const confirmedDuplicateKeys = useInvestmentDuplicateConfirmations();
  const today = getTodayLocalDateString();
  // Shared selected financial year (the current year unless the user changed it).
  const taxYear = useSelectedFinancialYear();
  const { excludeInvestmentEntryId, extraRecords } = options;

  return useMemo(() => {
    const base = {
      investmentEntries,
      stockTransactions,
      personalEntries: (personalEntries || []).filter((e) => isPersonalIncomeReportable(e as any) && e.include_in_tax_estimate !== false),
      taxYear,
      filingStatus: settings?.filingStatus,
      carryforward: carryforwardForYear(settings, taxYear),
      confirmedDuplicateKeys,
      excludeInvestmentEntryId,
      extraRecords,
    };
    return {
      taxYear,
      /** Recorded through today. */
      actual: computeInvestmentPosition({ ...base, asOf: today }),
      /** Whole tax year, including future-dated entries. */
      fullYear: computeInvestmentPosition({ ...base, asOf: null }),
      isLoading: a || b || c,
    };
  }, [investmentEntries, stockTransactions, personalEntries, settings, confirmedDuplicateKeys, excludeInvestmentEntryId, extraRecords, taxYear, today, a, b, c]);
}
