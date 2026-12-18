import { useMemo } from "react";
import { useTransactions, useTransactionHistory } from "@/hooks/useTransactions";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useLineageConfirmationsQuery, useSavePaymentResolution, useUndoPaymentResolution } from "@/hooks/useLineageConfirmations";
import { resolveLineageForTaxContext } from "@/lib/lineageContext";
import { buildConflictReview, buildPaymentResolution, parseLineageConfirmations, type PaymentReview } from "@/lib/paymentResolution";
import ReviewPaymentDialog from "@/components/ReviewPaymentDialog";

/**
 * Payments with two income records, keyed by link group, from the same merge
 * lineage and the same saved answers the tax estimate uses. Read only.
 */
export function usePaymentConflictReviews(): ReadonlyMap<string, PaymentReview> {
  const { data: transactions } = useTransactions();
  const { data: transactionHistory } = useTransactionHistory();
  const { data: incomeEntries } = useIncomeEntries();
  const { data: rows } = useLineageConfirmationsQuery();
  return useMemo(() => {
    const out = new Map<string, PaymentReview>();
    if (!transactions || !transactionHistory || !incomeEntries || !rows) return out;
    const lineage = resolveLineageForTaxContext({
      activeTransactions: transactions as any[],
      transactionHistory: transactionHistory as any[],
      allIncomeEntries: incomeEntries as any[],
      countedIncomeEntries: [],
      ...parseLineageConfirmations(rows),
    });
    for (const f of lineage.findings) {
      if (!f.groupId) continue;
      const review = buildConflictReview(f, incomeEntries as any[], transactionHistory as any[]);
      if (review) out.set(f.groupId, review);
    }
    return out;
  }, [transactions, transactionHistory, incomeEntries, rows]);
}

/** Review Payment for an income-record conflict, wired to the saved answers. */
export function PaymentConflictReviewDialog({ groupId, onClose, onEditDetails }: {
  groupId: string | null;
  onClose: () => void;
  onEditDetails?: () => void;
}) {
  const reviews = usePaymentConflictReviews();
  const save = useSavePaymentResolution();
  const undo = useUndoPaymentResolution();
  const review = groupId ? reviews.get(groupId) ?? null : null;
  return (
    <ReviewPaymentDialog
      open={!!review}
      onOpenChange={(o) => { if (!o) onClose(); }}
      review={review}
      pending={save.isPending || undo.isPending}
      onEditDetails={onEditDetails}
      onConfirmResolution={(choice) => {
        if (!review || !groupId) return;
        save.mutate({ groupId, resolution: buildPaymentResolution(review, choice) }, { onSuccess: onClose });
      }}
      onUndoResolution={() => { if (groupId) undo.mutate(groupId, { onSuccess: onClose }); }}
    />
  );
}
