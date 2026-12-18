/**
 * Annual Financial Setup record access. The setup table is added by the
 * pending database change `0012_annual_financial_setup`; until that is
 * applied every read here returns "no setup", never an error.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import type { AnnualSetupAssumptions, AnnualSetupDraft } from "@/lib/annualSetup";
import { approvedAssumptionsForYear } from "@/lib/annualSetupApproval";
import { getUserOrgId } from "@/hooks/useOrgId";
import {
  describeActivationFailure, prepareAnnualSetupApproval,
  type ActivationRequest, type ApprovalPreparation, type ApprovalSetupRecord,
} from "@/lib/annualSetupApproval";
import type { StagedAnnualSetup } from "@/lib/annualSetup";
import type { ProjectedBonusEvent, ProjectedIncomeStream } from "@/hooks/useProjectedIncome";
import { getTodayLocalDateString } from "@/lib/localDate";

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
          .select("target_year, status, active_inputs")
          .eq("target_year", taxYear)
          .maybeSingle();
        if (error) return null;
        return approvedAssumptionsForYear(row, taxYear);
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
    mutationFn: async (input: { existingId: string | null; targetYear: number; currentStep: number; draft: AnnualSetupDraft }): Promise<{ id: string; revision: number } | null> => {
      if (!user) throw new Error("Not signed in");
      const step = Math.min(5, Math.max(1, Math.round(input.currentStep)));
      const table = (supabase as any).from("annual_financial_setups");
      if (input.existingId) {
        const { data, error } = await table
          .update({ current_step: step, draft_version: input.draft.version, draft_inputs: input.draft })
          .eq("id", input.existingId)
          .select("id, revision");
        if (error) throw error;
        if (!data || data.length === 0) throw new Error("Your progress could not be saved.");
        return { id: String(data[0].id), revision: Number(data[0].revision) };
      }
      let organizationId: string | null = null;
      try { organizationId = await getUserOrgId(); } catch { organizationId = null; }
      const { data: created, error } = await table.insert({
        user_id: user.id,
        organization_id: organizationId,
        target_year: input.targetYear,
        current_step: step,
        draft_version: input.draft.version,
        draft_inputs: input.draft,
      }).select("id, revision");
      if (error) throw error;
      return created?.[0] ? { id: String(created[0].id), revision: Number(created[0].revision) } : null;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [RECORDS_KEY] }),
  });
}

/* ───────────── Approval ───────────── */

/** The saved setup and the latest recorded pay date of each schedule the plan touches, read fresh. */
export async function loadApprovalSnapshot(setupId: string, streamIds: ReadonlyArray<string>): Promise<{
  record: ApprovalSetupRecord | null;
  lastRecordedDateByStream: Record<string, string | undefined>;
}> {
  const { data: record, error } = await (supabase as any)
    .from("annual_financial_setups")
    .select("id, target_year, status, revision, draft_inputs, active_revision, activation_key, first_approved_at")
    .eq("id", setupId)
    .maybeSingle();
  if (error) throw error;
  const lastRecordedDateByStream: Record<string, string | undefined> = {};
  for (const streamId of new Set(streamIds)) {
    const { data, error: convError } = await (supabase as any)
      .from("planner_conversions")
      .select("occurrence_date")
      .eq("stream_id", streamId)
      .eq("status", "converted")
      .is("bonus_event_id", null)
      .order("occurrence_date", { ascending: false })
      .limit(1);
    if (convError) throw convError;
    if (data?.[0]?.occurrence_date) lastRecordedDateByStream[streamId] = data[0].occurrence_date;
  }
  return { record: (record ?? null) as ApprovalSetupRecord | null, lastRecordedDateByStream };
}

/**
 * Check, against the saved setup as it is right now, whether the plan on
 * screen may be approved. Reads only; nothing is written.
 */
export function usePrepareAnnualSetupApproval() {
  return useMutation({
    mutationFn: async (input: {
      setupId: string | null;
      reviewedRevision: number | null;
      draft: AnnualSetupDraft;
      staged: StagedAnnualSetup;
      baseline: unknown | null;
      savedStreams: ReadonlyArray<ProjectedIncomeStream>;
      savedBonuses?: ReadonlyArray<ProjectedBonusEvent>;
    }): Promise<ApprovalPreparation> => {
      const touched = [...input.staged.plan.end_streams, ...input.staged.plan.update_streams].map((s) => s.id);
      const snapshot = input.setupId ? await loadApprovalSnapshot(input.setupId, touched) : { record: null, lastRecordedDateByStream: {} };
      // The snapshot reads the activation columns added by database change 0012 (it throws without them).
      return prepareAnnualSetupApproval({ ...input, ...snapshot, activationAvailable: !!snapshot.record, today: getTodayLocalDateString() });
    },
  });
}

let activationInFlight: Promise<unknown> | null = null;

/**
 * Send a prepared approval to the activation function. Refuses a plan that
 * is blocked or cannot be activated, and never runs twice at once; a repeat
 * with the same key is answered by the function from its saved result.
 */
export async function submitAnnualSetupActivation(prepared: ApprovalPreparation): Promise<{ ok: true; result: unknown } | { ok: false; message: string; retryable: boolean; reload: boolean }> {
  if (!prepared.canActivate || !prepared.request) {
    return { ok: false, message: prepared.blockers[0]?.message ?? "Approving a plan isn't available yet. Nothing was changed.", retryable: false, reload: false };
  }
  if (activationInFlight) return { ok: false, message: "Your plan is already being approved.", retryable: false, reload: false };
  const request: ActivationRequest = prepared.request;
  try {
    activationInFlight = (supabase as any).rpc("activate_annual_financial_setup", request);
    const { data, error } = (await activationInFlight) as { data: unknown; error: unknown };
    if (error) throw error;
    return { ok: true, result: data };
  } catch (error) {
    const failure = describeActivationFailure(error);
    return { ok: false, message: failure.message, retryable: failure.retryable, reload: failure.reload };
  } finally {
    activationInFlight = null;
  }
}


/** Everything that shows Planner schedules, tax figures or the setup's own status. */
export const ANNUAL_SETUP_APPROVAL_REFRESH_KEYS: ReadonlyArray<ReadonlyArray<string>> = [
  [RECORDS_KEY],
  ["projected_income_streams"], ["projected_bonus_events"], ["projected_income_overrides"],
  ["planner_conversions"], ["planner_conversions_full"],
  ["tax_settings"], ["income_sources"], ["tax_estimate"], ["dashboard_summary"],
];

/**
 * Approve a prepared plan. One transaction applies it or nothing; after a
 * success the Planner, tax estimates and the setup's status are re-read.
 */
export function useApproveAnnualSetup(options: { reloadCompanies?: () => Promise<unknown> } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (prepared: ApprovalPreparation) => {
      const outcome = await submitAnnualSetupActivation(prepared);
      if (outcome.ok === true || outcome.reload) {
        await Promise.all([
          ...ANNUAL_SETUP_APPROVAL_REFRESH_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey: [...queryKey] })),
          options.reloadCompanies?.().catch(() => undefined),
        ]);
      }
      return outcome;
    },
  });
}
