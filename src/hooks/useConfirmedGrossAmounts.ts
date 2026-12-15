import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTransactions, useTransactionHistory } from "@/hooks/useTransactions";
import { useIncomeEntries } from "@/hooks/useIncome";
import { resolveLineageForTaxContext, confirmedGrossByTransactionId } from "@/lib/lineageContext";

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
  const { data: keys } = useQuery({
    queryKey: ["link-review-dismissals", "lineage"],
    queryFn: async () => {
      const { data, error } = await supabase.from("link_review_dismissals").select("item_key").like("item_key", "lineage-confirm:%");
      if (error) throw error;
      return (data ?? []).map((r) => r.item_key as string);
    },
  });
  return useMemo(() => {
    if (!transactions || !incomeEntries) return EMPTY;
    const lineage = resolveLineageForTaxContext({
      activeTransactions: transactions as any[],
      transactionHistory: transactionHistory as any[] | undefined,
      allIncomeEntries: incomeEntries as any[],
      countedIncomeEntries: [],
      confirmedGroupIds: new Set((keys ?? []).map((k) => k.slice("lineage-confirm:".length))),
    });
    return confirmedGrossByTransactionId(lineage.transactions as any[]);
  }, [transactions, transactionHistory, incomeEntries, keys]);
}
