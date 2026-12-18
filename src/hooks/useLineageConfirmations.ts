import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { lineageConfirmationKey } from "@/lib/taxRecordSelection";
import type { PaymentResolution } from "@/lib/paymentResolution";

export interface LineageConfirmationRow {
  item_key: string;
  note: string | null;
  created_at: string | null;
}

export const LINEAGE_CONFIRMATIONS_KEY = ["link-review-dismissals", "lineage"] as const;

/**
 * Saved merge-lineage answers: plain "same payment" confirmations and payment
 * resolutions. ONE query for the tax estimate, Reports and every display, so
 * they all apply the same answers (`parseLineageConfirmations`).
 */
export function useLineageConfirmationsQuery() {
  return useQuery({
    queryKey: LINEAGE_CONFIRMATIONS_KEY,
    queryFn: async (): Promise<LineageConfirmationRow[]> => {
      const { data, error } = await supabase
        .from("link_review_dismissals")
        .select("item_key, note, created_at")
        .like("item_key", "lineage-confirm:%");
      if (error) throw error;
      return (data ?? []) as LineageConfirmationRow[];
    },
  });
}

const invalidate = (qc: ReturnType<typeof useQueryClient>) =>
  ["link-review-dismissals", "tax-estimate"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

/**
 * Save the user's answer for one payment. The table allows insert and delete
 * only, so the previous answer for the same payment is removed first: there is
 * never more than one, and no income record is written.
 */
export function useSavePaymentResolution() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ groupId, resolution }: { groupId: string; resolution: PaymentResolution }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const key = lineageConfirmationKey(groupId);
      const { error: dErr } = await supabase.from("link_review_dismissals").delete().eq("user_id", user.id).eq("item_key", key);
      if (dErr) throw dErr;
      const { error } = await supabase
        .from("link_review_dismissals")
        .insert({ user_id: user.id, item_key: key, note: JSON.stringify(resolution) } as any);
      if (error) throw error;
    },
    onSuccess: () => {
      invalidate(qc);
      toast.success("Payment confirmed. Your saved records were not changed.");
    },
    onError: (e: any) => toast.error(e.message || "Could not save this confirmation"),
  });
}

/** Undo a saved answer: the payment goes back to how it was counted before. */
export function useUndoPaymentResolution() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (groupId: string) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const { error } = await supabase.from("link_review_dismissals").delete().eq("user_id", user.id).eq("item_key", lineageConfirmationKey(groupId));
      if (error) throw error;
    },
    onSuccess: () => {
      invalidate(qc);
      toast.success("Confirmation removed. The payment is counted as before.");
    },
    onError: (e: any) => toast.error(e.message || "Could not undo this confirmation"),
  });
}
