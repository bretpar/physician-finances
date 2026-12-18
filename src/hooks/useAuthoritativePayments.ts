import { useMemo } from "react";
import { useTransactions, useTransactionHistory } from "@/hooks/useTransactions";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useLineageConfirmationsQuery } from "@/hooks/useLineageConfirmations";
import { resolveLineageForTaxContext } from "@/lib/lineageContext";
import { parseLineageConfirmations } from "@/lib/paymentResolution";
import { buildAuthoritativePayments, type AuthoritativePayment } from "@/lib/authoritativePayment";
import type { MergeLineageFinding } from "@/lib/taxRecordSelection";

const EMPTY: ReadonlyMap<string, AuthoritativePayment> = new Map();
const NO_FINDINGS: MergeLineageFinding[] = [];

/** Merge-lineage findings from the same inputs and saved confirmations as the tax estimate. Read only. */
export function useMergeLineageFindings(): { findings: MergeLineageFinding[]; ready: boolean } {
  const { data: transactions } = useTransactions();
  const { data: transactionHistory } = useTransactionHistory();
  const { data: incomeEntries } = useIncomeEntries();
  const { data: rows } = useLineageConfirmationsQuery();
  return useMemo(() => {
    if (!transactions || !transactionHistory || !incomeEntries || !rows) return { findings: NO_FINDINGS, ready: false };
    const lineage = resolveLineageForTaxContext({
      activeTransactions: transactions as any[],
      transactionHistory: transactionHistory as any[],
      allIncomeEntries: incomeEntries as any[],
      countedIncomeEntries: [],
      ...parseLineageConfirmations(rows),
    });
    return { findings: lineage.findings, ready: true };
  }, [transactions, transactionHistory, incomeEntries, rows]);
}

/** Payments shown on a linked deposit's ledger row, keyed by that row's id. */
export function useAuthoritativePayments(): ReadonlyMap<string, AuthoritativePayment> {
  const { data: transactionHistory } = useTransactionHistory();
  const { data: incomeEntries } = useIncomeEntries();
  const { findings, ready } = useMergeLineageFindings();
  return useMemo(
    () => (ready ? buildAuthoritativePayments(findings, incomeEntries as any[], transactionHistory as any[]) : EMPTY),
    [ready, findings, incomeEntries, transactionHistory],
  );
}
