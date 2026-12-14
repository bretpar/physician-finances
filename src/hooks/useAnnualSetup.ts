/**
 * Annual Financial Setup record access. The setup table is added by the
 * pending database change `0012_annual_financial_setup`; until that is
 * applied every read here returns "no setup", never an error.
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import type { AnnualSetupAssumptions } from "@/lib/annualSetup";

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
