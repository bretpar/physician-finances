/**
 * Annual Financial Setup: approval and activation safeguards (Phase 4F.1).
 *
 * Pure. `prepareAnnualSetupApproval` decides whether the plan the user is
 * looking at may be sent to `activate_annual_financial_setup`, and builds the
 * exact arguments for it from `stageAnnualSetup` / `rebaseDraftAfterActivation`.
 * It never writes anything. Activation is allowed only when the activation
 * function's database change is in place (`activationAvailable`) and no
 * safeguard blocks the plan.
 */
import { W4_ELECTIONS_KEY } from "./federalWithholdingEstimate";
import { applyActivationPlanToPlanner, plannerTransferDuplicates, plannerTransferMismatches } from "./annualSetupPlannerTransfer";
import type { ProjectedBonusEvent, ProjectedIncomeStream } from "@/hooks/useProjectedIncome";
import { setupCompanyRemovals, type SetupCompanyRemoval } from "./annualSetupEdits";
import { newSetupId, rebaseDraftAfterActivation, type ActivationPlan, type AnnualSetupAssumptions, type AnnualSetupDraft, type StagedAnnualSetup } from "./annualSetup";

export type ApprovalBlockerCode =
  | "not_saved"            // no saved setup record to approve
  | "wrong_year"           // the saved record is for another year
  | "unsaved_changes"      // what is on screen differs from what is saved
  | "stale_revision"       // the saved setup changed since this plan was reviewed
  | "blocking_issue"       // a plan problem the user must fix
  | "earlier_year_change"  // the plan would change pay outside its own year
  | "recorded_paycheck"    // the plan would reach a paycheck already recorded
  | "unexpected_content"   // the plan holds something activation must never apply
  | "duplicate"            // a schedule or bonus that is already in the Planner
  | "transfer_mismatch"    // the Planner would not show the plan that was reviewed
  | "summary_unavailable"  // no plan summary to keep as the baseline
  | "nothing_to_approve";  // already approved and unchanged since

export interface ApprovalBlocker { code: ApprovalBlockerCode; message: string; sourceKey?: string | null }

/** The Approve button uses the same staged entitlement status as the Planner page gate. */
export type PlannerApprovalAccess = "allowed" | "denied" | "pending";
export const plannerApprovalAllowed = (status: PlannerApprovalAccess): boolean => status === "allowed";
export const plannerApprovalTitle = (status: PlannerApprovalAccess): string | undefined =>
  status === "denied" ? "Income Planner access is required to approve a plan"
    : status === "pending" ? "Checking Income Planner access…"
      : undefined;

/** Why activation is still held back even when nothing blocks approval. */
export interface PendingActivationRequirement { code: "not_available"; message: string }

/** The saved setup record, read fresh right before approval. */
export interface ApprovalSetupRecord {
  id: string;
  target_year: number;
  status: "draft" | "active";
  revision: number;
  draft_inputs: unknown;
  active_revision?: number | null;
  activation_key?: string | null;
  first_approved_at?: string | null;
}

export interface ActivationRequest {
  _setup_id: string;
  _expected_revision: number;
  _activation_key: string;
  _plan: ActivationPlan;
  _next_draft: AnnualSetupDraft;
  /** Null once a first approved plan exists: it is never replaced. */
  _baseline: unknown | null;
}

export interface ApprovalPreparation {
  /** No blocker: the reviewed plan is the saved one and is safe to approve. */
  ready: boolean;
  /** `ready` and the activation function is available. */
  canActivate: boolean;
  blockers: ApprovalBlocker[];
  pending: PendingActivationRequirement[];
  /** This exact plan was already applied; approving again changes nothing. */
  alreadyApplied: boolean;
  /** A first approved plan exists and stays as it is. */
  baselinePreserved: boolean;
  request: ActivationRequest | null;
  /** What approval will do in the Income Planner, or null when it cannot be worked out. */
  transfer: { endedStreams: number; updatedStreams: number; createdStreams: number; createdBonuses: number } | null;
  /**
   * Saved companies the reviewed plan removes. Not part of the activation
   * request: they are carried out only after the plan is approved.
   */
  companyRemovals: SetupCompanyRemoval[];
}

const PLAN_KEYS: ReadonlyArray<keyof ActivationPlan> = ["new_companies", "end_streams", "update_streams", "new_streams", "new_bonuses", "company_meta", "prior_year_tax_input"];

/**
 * Where an approved setup stands on screen. A saved draft is the approved plan
 * only when its revision is the approved one: saving changes makes a newer
 * revision, which stays unapproved until it is approved itself, also after the
 * setup is closed and reopened.
 */
export type SetupApprovalState = "not_approved" | "approved" | "saved_changes" | "unsaved_changes";
export function setupApprovalState(
  record: { status: "draft" | "active"; revision: number; active_revision?: number | null } | null | undefined,
  unsaved: boolean,
): SetupApprovalState {
  if (!record || record.status !== "active") return "not_approved";
  if (unsaved) return "unsaved_changes";
  return record.active_revision != null && record.active_revision === record.revision ? "approved" : "saved_changes";
}

/** Key order and `undefined` do not matter: the saved copy comes back from the database reordered. */
export function stableJson(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : walk(x)));
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as object).sort()) {
        const x = (v as Record<string, unknown>)[k];
        if (x !== undefined) out[k] = walk(x);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(walk(value));
}

/** One key per saved revision: a double click or a retry after a lost reply applies the plan once. */
export const activationKeyFor = (setupId: string, revision: number) => `afs-${setupId}-r${revision}`;

interface SavedSchedule { id: string; company?: string | null; start_date: string; end_date?: string | null }

/**
 * What the plan may touch. Nothing dated before January 1 of its own year
 * (so a 2027 plan leaves 2026 pay and tax as they are), nothing on or before
 * a paycheck already recorded, and only the kinds of change activation knows.
 */
export function activationScopeBlockers(input: {
  plan: ActivationPlan;
  targetYear: number;
  savedStreams: ReadonlyArray<SavedSchedule>;
  lastRecordedDateByStream?: Record<string, string | undefined>;
}): ApprovalBlocker[] {
  const { plan, targetYear } = input;
  const out: ApprovalBlocker[] = [];
  const yearStart = `${targetYear}-01-01`;
  const yearEnd = `${targetYear}-12-31`;
  const priorYearEnd = `${targetYear - 1}-12-31`;
  const prior = targetYear - 1;
  const saved = new Map(input.savedStreams.map((s) => [s.id, s] as const));
  const last = input.lastRecordedDateByStream ?? {};
  const name = (id: string, fallback?: unknown) => saved.get(id)?.company || (typeof fallback === "string" && fallback) || "An income schedule";

  for (const key of Object.keys(plan ?? {})) {
    if (!PLAN_KEYS.includes(key as keyof ActivationPlan)) {
      out.push({ code: "unexpected_content", message: "This plan contains a change that approval cannot apply. Reload the setup and review it again." });
      break;
    }
  }

  for (const e of plan.end_streams ?? []) {
    const s = saved.get(e.id);
    if (!s) { out.push({ code: "blocking_issue", message: "An income schedule in this plan no longer exists. Reload the setup." }); continue; }
    if ((s.end_date ?? null) === e.end_date) continue; // already ends there: nothing changes
    if (last[e.id] && e.end_date < last[e.id]!) {
      out.push({ code: "recorded_paycheck", message: `${name(e.id)}: a paycheck dated ${last[e.id]} is already recorded. Choose a date after it.` });
    } else if (e.end_date < priorYearEnd || (s.end_date != null && s.end_date < priorYearEnd)) {
      // Also a schedule that already ended earlier: moving its end would add or remove pay in the earlier year.
      out.push({ code: "earlier_year_change", message: `${name(e.id)}: this change starts in ${prior}. A ${targetYear} plan can only change pay from January 1, ${targetYear}; change ${prior} pay in the Planner.` });
    }
  }
  for (const u of plan.update_streams ?? []) {
    const s = saved.get(u.id);
    if (!s) { out.push({ code: "blocking_issue", message: "An income schedule in this plan no longer exists. Reload the setup." }); continue; }
    if (last[u.id]) {
      out.push({ code: "recorded_paycheck", message: `${name(u.id)}: paychecks are already recorded from this schedule. Choose a change date after ${last[u.id]}.` });
    } else if (s.start_date < yearStart || String(u.fields?.start_date ?? s.start_date) < yearStart) {
      out.push({ code: "earlier_year_change", message: `${name(u.id)}: this would change paychecks in ${prior}. Choose a change date in ${targetYear}.` });
    } else if (String(u.fields?.start_date ?? s.start_date) > yearEnd) {
      out.push({ code: "earlier_year_change", message: `${name(u.id)}: its first pay date is after ${targetYear}. Choose a date in ${targetYear}.` });
    }
  }
  for (const n of plan.new_streams ?? []) {
    if (String(n.fields?.start_date ?? "") < yearStart) {
      out.push({ code: "earlier_year_change", message: `${name(n.id, n.fields?.company)}: its first pay date is before ${targetYear}. Choose a date in ${targetYear}.` });
    } else if (String(n.fields?.start_date) > yearEnd) {
      out.push({ code: "earlier_year_change", message: `${name(n.id, n.fields?.company)}: its first pay date is after ${targetYear}. Choose a date in ${targetYear}.` });
    }
  }
  for (const b of plan.new_bonuses ?? []) {
    if (String(b.scheduled_date ?? "") < yearStart) {
      out.push({ code: "earlier_year_change", message: `${String(b.name || "A bonus")}: its date is before ${targetYear}. Choose a date in ${targetYear}.` });
    } else if (String(b.scheduled_date) > yearEnd) {
      out.push({ code: "earlier_year_change", message: `${String(b.name || "A bonus")}: its date is after ${targetYear}. Choose a date in ${targetYear}.` });
    }
  }
  return out;
}

/**
 * True when the plan would write Form W-4 entries, extra withholding or who
 * works a job straight onto a company before the plan's year begins. Staging
 * dates those to the year instead (`annual_elections`), so this never holds
 * for a plan staged today; it guards a plan staged another way.
 */
export function planChangesEmployerSettingsEarly(plan: ActivationPlan, targetYear: number, today: string): boolean {
  if (today >= `${targetYear}-01-01`) return false;
  return (plan.company_meta ?? []).some((m) =>
    m.employee_role != null || m.current_extra_w4_withholding != null || (m.patch && W4_ELECTIONS_KEY in m.patch));
}

export function prepareAnnualSetupApproval(input: {
  /** The saved record as read just now, or null when nothing is saved. */
  record: ApprovalSetupRecord | null;
  /** The saved revision the user was looking at when they chose to approve. */
  reviewedRevision: number | null;
  /** The draft on screen. */
  draft: AnnualSetupDraft;
  /** That draft staged over the saved schedules. */
  staged: StagedAnnualSetup;
  /** The plan summary to keep as the first approved baseline (`prepareSetupBaseline`), or null when it could not be built. */
  baseline: unknown | null;
  savedStreams: ReadonlyArray<SavedSchedule>;
  /** Saved Planner bonuses, to keep a bonus from being added twice. */
  savedBonuses?: ReadonlyArray<ProjectedBonusEvent>;
  lastRecordedDateByStream?: Record<string, string | undefined>;
  today: string;
  idFactory?: () => string;
  /**
   * The setup record was read with the activation columns of database change
   * 0012, which also adds the activation function. Absent = not available.
   */
  activationAvailable?: boolean;
}): ApprovalPreparation {
  const { record, draft, staged, today } = input;
  const year = draft.targetYear;
  const blockers: ApprovalBlocker[] = [];

  const available = input.activationAvailable === true;
  const pending: PendingActivationRequirement[] = available
    ? []
    : [{ code: "not_available", message: "Approving a plan isn't available yet. Nothing was changed." }];
  // Safeguard: employer elections reach a company's own values only once the plan's year has begun.
  if (planChangesEmployerSettingsEarly(staged.plan, year, today)) {
    blockers.push({ code: "earlier_year_change", message: `Form W-4 and employer details in this plan would change ${year - 1}. Reload the setup and review the plan again.` });
  }

  const alreadyApplied = !!record && record.status === "active" && record.active_revision != null && record.active_revision === record.revision;
  const baselinePreserved = !!record?.first_approved_at;

  if (!record) {
    blockers.push({ code: "not_saved", message: "Save this setup before approving it." });
  } else {
    if (record.target_year !== year) blockers.push({ code: "wrong_year", message: "This setup is for a different year. Reload it and review the plan again." });
    if (input.reviewedRevision == null || input.reviewedRevision !== record.revision) {
      blockers.push({ code: "stale_revision", message: "This setup changed in another window. Reload it and review the plan again." });
    } else if (stableJson(record.draft_inputs) !== stableJson(draft)) {
      blockers.push({ code: "unsaved_changes", message: "Your latest changes are not saved yet. Save them and review the plan again." });
    }
    if (alreadyApplied) blockers.push({ code: "nothing_to_approve", message: `Your ${year} plan is already approved and has not changed since.` });
  }

  for (const i of staged.issues) if (i.level === "blocking") blockers.push({ code: "blocking_issue", message: i.message, sourceKey: i.sourceKey });
  blockers.push(...activationScopeBlockers({ plan: staged.plan, targetYear: year, savedStreams: input.savedStreams, lastRecordedDateByStream: input.lastRecordedDateByStream }));
  // Planner transfer: nothing added twice, and the Planner ends up with exactly the reviewed plan.
  const savedPlanner = { streams: input.savedStreams as ReadonlyArray<ProjectedIncomeStream>, bonuses: input.savedBonuses ?? [] };
  for (const d of plannerTransferDuplicates(staged.plan, savedPlanner)) blockers.push({ code: "duplicate", message: d.message });
  let transfer: ApprovalPreparation["transfer"] = null;
  try {
    const applied = applyActivationPlanToPlanner(staged.plan, savedPlanner);
    if (plannerTransferMismatches(staged, applied).length > 0) {
      blockers.push({ code: "transfer_mismatch", message: "Your income changed since this plan was prepared. Reload the setup and review the plan again." });
    }
    transfer = { endedStreams: applied.endedStreams, updatedStreams: applied.updatedStreams, createdStreams: applied.createdStreams, createdBonuses: applied.createdBonuses };
  } catch (error) {
    blockers.push({ code: "blocking_issue", message: error instanceof Error ? error.message : "An income schedule in this plan no longer exists. Reload the setup." });
  }
  if (!baselinePreserved && input.baseline == null) {
    blockers.push({ code: "summary_unavailable", message: "The plan summary is not ready yet. Wait for it to finish calculating, then approve." });
  }

  // The same problem reported by staging and by the scope check is shown once.
  const seen = new Set<string>();
  const unique = blockers.filter((b) => (seen.has(b.message) ? false : (seen.add(b.message), true)));

  const ready = unique.length === 0;
  const request: ActivationRequest | null = ready && record
    ? {
        _setup_id: record.id,
        _expected_revision: record.revision,
        _activation_key: activationKeyFor(record.id, record.revision),
        _plan: staged.plan,
        _next_draft: rebaseDraftAfterActivation(draft, staged, input.idFactory ?? newSetupId),
        _baseline: baselinePreserved ? null : input.baseline,
      }
    : null;

  return {
    ready,
    canActivate: ready && available,
    blockers: unique,
    pending,
    alreadyApplied,
    baselinePreserved,
    request,
    transfer,
    companyRemovals: ready ? setupCompanyRemovals(draft, today) : [],
  };
}

export interface ActivationFailure {
  code: "stale" | "not_available" | "not_authorized" | "connection" | "rejected" | "unknown";
  message: string;
  /** Trying again with the same request is safe and may succeed. */
  retryable: boolean;
  /** The saved setup must be reloaded and the plan reviewed again first. */
  reload: boolean;
}

/** A failed activation applies nothing (one transaction). This says so, and what to do next. */
export function describeActivationFailure(error: unknown): ActivationFailure {
  const e = (error ?? {}) as { message?: unknown; code?: unknown; status?: unknown };
  const text = typeof e.message === "string" ? e.message : typeof error === "string" ? error : "";
  const code = typeof e.code === "string" ? e.code : "";
  const unchanged = "Nothing was changed.";
  if (/changed in another window/i.test(text)) {
    return { code: "stale", message: `This setup changed in another window. ${unchanged} Reload it and review the plan again.`, retryable: false, reload: true };
  }
  if (code === "PGRST202" || code === "42883" || e.status === 404 || /could not find the function|does not exist/i.test(text)) {
    return { code: "not_available", message: `Approving a plan isn't available yet. ${unchanged}`, retryable: false, reload: false };
  }
  if (/Income Planner access is required/i.test(text)) {
    return { code: "not_authorized", message: `Income Planner access is required to approve this plan. ${unchanged}`, retryable: false, reload: false };
  }
  if (code === "42501" || /not authorized|permission denied|jwt/i.test(text)) {
    return { code: "not_authorized", message: `You are signed out or cannot approve this setup. ${unchanged} Sign in again and retry.`, retryable: false, reload: true };
  }
  if (/failed to fetch|network|timeout|timed out|load failed/i.test(text)) {
    return { code: "connection", message: "The connection dropped before the result came back. Try again: a plan that was already applied is not applied twice.", retryable: true, reload: false };
  }
  // Messages raised by the activation function are written for the user.
  if (code === "P0001" && text) return { code: "rejected", message: `${text} ${unchanged}`, retryable: false, reload: /reload/i.test(text) };
  return { code: "unknown", message: `Your plan could not be approved. ${unchanged} Please try again.`, retryable: true, reload: false };
}

/**
 * The tax profile and anticipated income of an APPROVED setup, for the tax
 * year it was approved for and no other. A draft, another year's setup or an
 * incomplete record gives null: the saved Tax Profile applies.
 */
export function approvedAssumptionsForYear(row: unknown, taxYear: number): AnnualSetupAssumptions | null {
  const r = (row ?? {}) as { target_year?: unknown; status?: unknown; active_inputs?: unknown };
  if (Number(r.target_year) !== taxYear || r.status !== "active" || !r.active_inputs || typeof r.active_inputs !== "object") return null;
  const inputs = r.active_inputs as Partial<AnnualSetupAssumptions>;
  if (!inputs.taxProfile || !inputs.forecastIncome) return null;
  return { taxProfile: inputs.taxProfile, forecastIncome: inputs.forecastIncome };
}

/**
 * Estimated payments planned in a setup are projections. They stay in the
 * setup's own inputs and are never written as payments: activation has no
 * step that creates a tax payment.
 */
export const plannedPaymentsCreateNoRecords = (plan: ActivationPlan): boolean =>
  Object.keys(plan).every((k) => PLAN_KEYS.includes(k as keyof ActivationPlan));
