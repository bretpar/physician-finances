import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export interface LineageConfirmationRow {
  item_key: string;
  note: string | null;
  created_at: string | null;
}

export const LINEAGE_CONFIRMATIONS_KEY = ["link-review-dismissals", "lineage"] as const;

/**
 * Saved "same payment" confirmations. ONE query for the tax estimate, Reports
 * and every display, so they all apply the same answers
 * (`parseLineageConfirmations`).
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
