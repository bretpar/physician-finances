/**
 * Annual Financial Setup record access. The setup table is added by the
 * pending database change `0012_annual_financial_setup`; until that is
 * applied every read here returns "no setup", never an error.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import type { AnnualSetupAssumptions, AnnualSetupDraft } from "@/lib/annualSetup";
import { getUserOrgId } from "@/hooks/useOrgId";

/** Tax profile and anticipated income of the APPROVED setup for one tax year, or null. */
export function useActiveAnnualSetupAssumptions(taxYear: number, enabled = true): AnnualSetupAssumptions | null {
  const { user } = useAuth();
  const { data } = useQuery({
    queryKey: ["annual-financial-setup", "active-assumptions", user?.id ?? null, taxYear],
    enabled: enabled && !!user,
    retry: false,
    staleTime: 60_000,
    queryFn: async (): Promise<AnnualSetupAssumptions | null> => {
      try {
        const { data: row, error } = await (supabase as any)
          .from("annual_financial_setups")
          .select("status, active_inputs")
          .eq("target_year", taxYear)
          .maybeSingle();
        if (error || !row || row.status !== "active" || !row.active_inputs) return null;
        const inputs = row.active_inputs as Partial<AnnualSetupAssumptions>;
        if (!inputs.taxProfile || !inputs.forecastIncome) return null;
        return { taxProfile: inputs.taxProfile, forecastIncome: inputs.forecastIncome };
      } catch {
        return null;
      }
    },
  });
  return data ?? null;
}

/* ───────────── Draft records (wizard, invitation, entry points) ───────────── */

export interface AnnualSetupRow {
  id: string;
  target_year: number;
  status: "draft" | "active";
  current_step: number;
  draft_inputs: unknown;
  revision: number;
}

const RECORDS_KEY = "annual-financial-setup";

/**
 * The signed-in user's setup records. `available` is false when the setup
 * table cannot be read (the pending database change is not applied yet), so
 * callers can hide every entry point instead of showing a broken control.
 */
export function useAnnualSetupRecords(enabled = true) {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: [RECORDS_KEY, "records", user?.id ?? null],
    enabled: enabled && !!user,
    retry: false,
    staleTime: 30_000,
    queryFn: async (): Promise<{ available: boolean; records: AnnualSetupRow[] }> => {
      try {
        const { data, error } = await (supabase as any)
          .from("annual_financial_setups")
          .select("id, target_year, status, current_step, draft_inputs, revision")
          .order("target_year", { ascending: true });
        if (error) return { available: false, records: [] };
        return { available: true, records: (data ?? []) as AnnualSetupRow[] };
      } catch {
        return { available: false, records: [] };
      }
    },
  });
  return {
    isLoading: query.isLoading,
    available: query.data?.available ?? false,
    records: query.data?.records ?? [],
  };
}

/**
 * Save wizard progress. Writes only the draft columns of the setup record;
 * companies, schedules, paychecks and tax settings are never touched.
 */
export function useSaveAnnualSetupDraft() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { existingId: string | null; targetYear: number; currentStep: number; draft: AnnualSetupDraft }) => {
      if (!user) throw new Error("Not signed in");
      const step = Math.min(5, Math.max(1, Math.round(input.currentStep)));
      const table = (supabase as any).from("annual_financial_setups");
      if (input.existingId) {
        const { data, error } = await table
          .update({ current_step: step, draft_version: input.draft.version, draft_inputs: input.draft })
          .eq("id", input.existingId)
          .select("id");
        if (error) throw error;
        if (!data || data.length === 0) throw new Error("Your progress could not be saved.");
        return;
      }
      let organizationId: string | null = null;
      try { organizationId = await getUserOrgId(); } catch { organizationId = null; }
      const { error } = await table.insert({
        user_id: user.id,
        organization_id: organizationId,
        target_year: input.targetYear,
        current_step: step,
        draft_version: input.draft.version,
        draft_inputs: input.draft,
      });
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [RECORDS_KEY] }),
  });
}
