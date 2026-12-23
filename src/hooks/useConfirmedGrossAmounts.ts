import { useMemo } from "react";
import { useLineageConfirmationsQuery } from "@/hooks/useLineageConfirmations";
import { parseLineageConfirmations } from "@/lib/paymentResolution";
import { useTransactions, useTransactionHistory } from "@/hooks/useTransactions";
import { useIncomeEntries } from "@/hooks/useIncome";
import { resolveLineageForTaxContext, confirmedGrossByTransactionId, confirmedBonusTransactionIds } from "@/lib/lineageContext";
import { usePlannerConversions } from "@/hooks/useProjectedIncome";

const EMPTY: ReadonlyMap<string, number> = new Map();

/**
 * Display only: the confirmed gross each merged payment's surviving bank
 * deposit counts for, from the same merge-lineage selection and the same
 * inputs as the tax estimate (shared query keys). For pages that show business
 * revenue without running the estimate. Reads only; no record is changed.
 */
export function useConfirmedGrossAmounts(): ReadonlyMap<string, number> {
  const { data: transactions } = useTransactions();
  const { data: transactionHistory } = useTransactionHistory();
  const { data: incomeEntries } = useIncomeEntries();
  const { data: rows } = useLineageConfirmationsQuery();
  const { data: conversions } = usePlannerConversions();
  return useMemo(() => {
    if (!transactions || !incomeEntries) return EMPTY;
    const lineage = resolveLineageForTaxContext({
      activeTransactions: transactions as any[],
      transactionHistory: transactionHistory as any[] | undefined,
      allIncomeEntries: incomeEntries as any[],
      countedIncomeEntries: [],
      ...parseLineageConfirmations(rows),
      confirmedBonusTransactionIds: confirmedBonusTransactionIds(conversions as any),
    });
    return confirmedGrossByTransactionId(lineage.transactions as any[]);
  }, [transactions, transactionHistory, incomeEntries, rows, conversions]);
}

/**
 * The saved business ledger rows and income entries with the canonical merge
 * lineage applied (in-memory copies): a payment merged behind a linked deposit
 * is represented once, by its own record and its own saved-for-taxes amount.
 * For progress views that read saved records directly (quarterly Paid/Saved).
 * Null until the inputs have loaded. Reads only; no record is changed.
 */
export function useLineageAppliedRecords(): { transactions: any[]; incomeEntries: any[] } | null {
  const { data: transactions } = useTransactions();
  const { data: transactionHistory } = useTransactionHistory();
  const { data: incomeEntries } = useIncomeEntries();
  const { data: rows } = useLineageConfirmationsQuery();
  const { data: conversions } = usePlannerConversions();
  return useMemo(() => {
    if (!transactions || !incomeEntries) return null;
    const lineage = resolveLineageForTaxContext({
      activeTransactions: transactions as any[],
      transactionHistory: transactionHistory as any[] | undefined,
      allIncomeEntries: incomeEntries as any[],
      countedIncomeEntries: incomeEntries as any[],
      ...parseLineageConfirmations(rows),
      confirmedBonusTransactionIds: confirmedBonusTransactionIds(conversions as any),
    });
    return { transactions: lineage.transactions as any[], incomeEntries: lineage.incomeEntries as any[] };
  }, [transactions, transactionHistory, incomeEntries, rows, conversions]);
}
