import { useMemo } from "react";
import { useTransactionHistory } from "@/hooks/useTransactions";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useMergeLineageFindings } from "@/hooks/useAuthoritativePayments";
import { buildConflictReview, type PaymentReview } from "@/lib/paymentResolution";
import ReviewPaymentDialog from "@/components/ReviewPaymentDialog";

/**
 * Links where more than one record carries its own amounts, keyed by link
 * group, from the same merge lineage the tax estimate uses. Read only.
 */
export function usePaymentConflictReviews(): ReadonlyMap<string, PaymentReview> {
  const { data: transactionHistory } = useTransactionHistory();
  const { data: incomeEntries } = useIncomeEntries();
  const { findings, ready } = useMergeLineageFindings();
  return useMemo(() => {
    const out = new Map<string, PaymentReview>();
    if (!ready) return out;
    for (const f of findings) {
      if (!f.groupId) continue;
      const review = buildConflictReview(f, incomeEntries as any[], transactionHistory as any[]);
      if (review) out.set(f.groupId, review);
    }
    return out;
  }, [ready, findings, incomeEntries, transactionHistory]);
}

/** Review Payment for a link with competing records: shows the amounts side by side; nothing is saved from here. */
export function PaymentConflictReviewDialog({ groupId, onClose, onEditDetails }: {
  groupId: string | null;
  onClose: () => void;
  onEditDetails?: () => void;
}) {
  const reviews = usePaymentConflictReviews();
  const review = groupId ? reviews.get(groupId) ?? null : null;
  return (
    <ReviewPaymentDialog open={!!review} onOpenChange={(o) => { if (!o) onClose(); }} review={review} onEditDetails={onEditDetails} />
  );
}
