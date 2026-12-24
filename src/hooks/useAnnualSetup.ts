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
import { companyRemovalOutcome, type SetupCompanyRemoval } from "@/lib/annualSetupEdits";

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
  /** The saved revision that was last approved; null until the first approval. */
  active_revision: number | null;
  /** The draft as it stood when it was last approved; null until the first approval. */
  active_inputs?: unknown;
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
          .select("id, target_year, status, current_step, draft_inputs, revision, active_revision, active_inputs")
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


/* ───────────── Companies removed by an approved plan ───────────── */

/** Every place a record can point at a company. */
const COMPANY_RECORD_REFS: ReadonlyArray<readonly [table: string, column: string]> = [
  ["income_entries", "source_id"], ["transactions", "source_id"], ["projected_income_streams", "source_id"],
  ["mileage_entries", "company_id"], ["hsa_contributions", "company_id"], ["retirement_contributions", "company_id"],
  ["transaction_attachments", "company_id"], ["ytd_catchup_entries", "company_id"], ["home_office_deductions", "company_id"],
  ["plaid_accounts", "default_company_id"],
];
/** Older records that name the company instead of pointing at it. */
const COMPANY_NAME_REFS: ReadonlyArray<readonly [table: string, column: string]> = [
  ["income_entries", "company"], ["projected_income_streams", "company"], ["ytd_catchup_entries", "company_name"], ["income_forecasts", "company_name"],
];
const likeLiteral = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Does anything recorded belong to this company? null = could not be checked (treated as yes). */
async function companyHasRecords(companyId: string, names: ReadonlyArray<string>): Promise<boolean | null> {
  try {
    for (const [table, column] of COMPANY_RECORD_REFS) {
      const { count, error } = await (supabase as any).from(table).select("id", { count: "exact", head: true }).eq(column, companyId);
      if (error || count == null) return null;
      if (count > 0) return true;
    }
    for (const name of new Set(names.map((v) => v.trim()).filter(Boolean))) {
      for (const [table, column] of COMPANY_NAME_REFS) {
        const { count, error } = await (supabase as any).from(table).select("id", { count: "exact", head: true }).ilike(column, likeLiteral(name));
        if (error || count == null) return null;
        if (count > 0) return true;
      }
    }
    return false;
  } catch {
    return null;
  }
}

export interface CompanyRemovalResult {
  deleted: string[];
  closed: Array<{ name: string; closeOn: string }>;
  kept: Array<{ name: string; reason: string }>;
}

/**
 * Carry out the removals of an APPROVED plan. A company with no records is
 * deleted; one with records is never deleted or rewritten: it is closed from
 * the plan's date (reversible) where the account can close companies, and
 * otherwise kept. A failure leaves the company as it is and is reported.
 */
export async function applyApprovedCompanyRemovals(removals: ReadonlyArray<SetupCompanyRemoval>, options: { canClose: boolean }): Promise<CompanyRemovalResult> {
  const out: CompanyRemovalResult = { deleted: [], closed: [], kept: [] };
  for (const r of removals) {
    const name = r.companyName || "A company";
    try {
      const { data: company, error } = await (supabase as any).from("companies").select("id, name, nickname, organization_id").eq("id", r.companyId).maybeSingle();
      if (error) throw error;
      if (!company) continue; // already removed
      // Other organization members may have records this caller cannot read.
      // Preserve shared companies through closure rather than trusting an empty count.
      const hasRecords = company.organization_id ? true : await companyHasRecords(r.companyId, [company.name ?? "", company.nickname ?? ""]);
      const { data: open, error: closureError } = await (supabase as any)
        .from("company_closure_periods").select("id").eq("company_id", r.companyId).is("reopened_on", null).limit(1);
      const alreadyClosed = !closureError && (open?.length ?? 0) > 0;
      const outcome = companyRemovalOutcome({ hasRecords, alreadyClosed, canClose: options.canClose });
      if (outcome === "delete") {
        const { error: deleteError } = await (supabase as any).from("companies").delete().eq("id", r.companyId);
        if (deleteError) throw deleteError;
        out.deleted.push(name);
      } else if (outcome === "close") {
        const { error: closeError } = await (supabase as any).rpc("close_company", { _company_id: r.companyId, _closed_on: r.closeOn });
        if (closeError) throw closeError;
        out.closed.push({ name, closeOn: r.closeOn });
      } else {
        out.kept.push({ name, reason: alreadyClosed ? "it is already closed" : "it has past records, which stay in your history" });
      }
    } catch {
      out.kept.push({ name, reason: "it could not be removed just now. You can remove it in Settings → Companies" });
    }
  }
  return out;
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
export function useApproveAnnualSetup(options: { reloadCompanies?: () => Promise<unknown>; canCloseCompanies?: boolean } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (prepared: ApprovalPreparation) => {
      const activation = await submitAnnualSetupActivation(prepared);
      // Companies the plan removes go only once the plan itself is approved.
      const removals = activation.ok === true && prepared.companyRemovals.length > 0
        ? await applyApprovedCompanyRemovals(prepared.companyRemovals, { canClose: options.canCloseCompanies !== false })
        : null;
      const outcome = { ...activation, removals };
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
