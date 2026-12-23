import { buildConfirmMatchPatch } from "@/lib/confirmMatchPatch";
import { resolveElectionRole } from "@/lib/companyYearElections";
import { fsaTotal, projectFsa, readPlannerFsa, readFsaConfigs, type FsaConfigs, type FsaKind } from "@/lib/fsaDeductions";
import { isW2CompanyType } from "@/lib/employerMatchPaycheck";
import { estimatePaycheckEmployerMatch, plannerEmployerMode } from "@/lib/employerMatchPaycheck";
import type { EmployerContributionFormula } from "@/lib/employerContributionFormula";
import { isOccurrenceClosed, type ClosureLookup } from "@/lib/companyClosure";
import { resolveEmployerPaycheckReduction, resolveHealthcarePretaxPayroll, normalizeFilingType } from "@/lib/filingTypes";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { getUserOrgId } from "@/hooks/useOrgId";
import { addDays, addWeeks, addMonths, startOfDay, endOfYear, isAfter, isBefore, parseISO, format, isSameDay } from "date-fns";
import { getFederalIncomeTaxWithheld } from "@/lib/federalWithholding";
import { nextPayDate } from "@/lib/paySchedule";
import { paycheckSection125 } from "@/lib/w2PayrollTax";
import {
  walkPayrollTax, plannedSavedPayrollAmounts, occurrenceFicaWages, socialSecurityWageBaseFor, buildPayrollEmployerIdentity, resolvePayrollTaxpayer,
  payrollAccumulatorKey, automaticPayrollParts, hasPayrollTreatmentNotes, type PayrollWalkEmployer, type PayrollTaxpayer,
} from "../../supabase/functions/_shared/payrollTaxCore";
import { scoreRecordedIncomeMatch, scoreRecordedBusinessMatch, pickLikelyMatch } from "../../supabase/functions/_shared/plannerMatchCore";
import { planCompensationChange } from "@/lib/annualEmploymentPlan";
import { isBusinessIncomeType } from "@/lib/ledgerRouting";
import { PLANNER_CLEANUP_INVALIDATION_KEYS } from "@/lib/plannerCleanup";
import { getTodayLocalDateString } from "@/lib/localDate";
import { excludeLinkedTransactionForIncomeEntry } from "@/lib/plaidTransactionExclusion";
import { buildOccurrenceLedgerFields, deriveOtherPreTax, splitStreamTax, splitOverrideTax, plannerRecordNotes } from "@/lib/plannerOccurrenceLedger";
import { occurrencePayrollDetail, postTaxTotal, retirementCashSplit, section125Detail, selfEmployedHealthDeductible, splitEmployeeDeferral, type PayrollDetail } from "@/lib/payrollDetail";

/** Minimal interface for income entries used in matching — works with both IncomeEntry and PersonalIncomeEntry */
export interface MatchableIncomeEntry {
  id: string;
  income_date: string;
  company: string;
  paycheck_amount: number;
  income_type: string;
  status: string;
  /** Optional — used by business matcher to scope to the same company/source */
  source_id?: string | null;
  /** Set when the entry was created via a confirmed planner conversion. */
  origin_planner_conversion_id?: string | null;
  /** "planner_conversion" indicates the entry is the confirmed actual for a projected paycheck. */
  entry_kind?: string | null;
  /** Optional — helps detect an imported bank-deposit row so we can relax the net-vs-gross amount check. */
  origin_type?: string | null;
  linked_transaction_id?: string | null;
  notes?: string | null;
  gross_amount?: number | null;
  deposited_amount?: number | null;
  federal_withholding?: number | null;
  state_withholding?: number | null;
  ss_withholding?: number | null;
  medicare_withholding?: number | null;
  retirement_401k?: number | null;
  pre_tax_deductions?: number | null;
  healthcare_deduction?: number | null;
  hsa_contribution?: number | null;
}

/** Minimal interface for business ledger transactions used in matching. */
export interface MatchableBusinessTransaction {
  id: string;
  transaction_date: string;
  vendor: string;
  amount: number;
  source_id: string | null;
  status: string;
  transaction_type: string;
  origin_planner_conversion_id?: string | null;
  origin_type?: string | null;
}

/* ─── Types ─── */
export interface ProjectedIncomeStream {
  id: string;
  user_id: string;
  organization_id: string | null;
  company: string;
  company_type: string;
  pay_frequency: string;
  custom_interval_days: number | null;
  start_date: string;
  end_date: string | null;
  paycheck_amount: number;
  taxes_withheld: number;
  retirement_401k: number;
  /** Employer-funded retirement (K-1 / W-2). Separate from employee `retirement_401k`. */
  employer_retirement_contribution?: number;
  pre_tax_deductions: number;
  is_active: boolean;
  include_in_tax: boolean;
  /** Linked source/employer (companies.id). Optional for legacy rows. */
  source_id: string | null;
  /** Original UI subtype (w2_user, 1099_schedule_c, etc.) — preserves edit/transfer fidelity. */
  ui_income_subtype: string | null;
  /** Per-paycheck withholdings/deductions (mirror Personal Income & Business Activity). */
  federal_withholding: number;
  state_withholding: number;
  ss_withholding: number;
  medicare_withholding: number;
  healthcare_deduction: number;
  hsa_contribution: number;
  additional_tax_reserve: number;
  notes: string;
  /** Forecast business expenses per pay period (1099 / K-1 / Schedule C only). 0 = forecast gross only. */
  forecast_expense_per_period: number;
  /** Free-text assumption note documenting the expense estimate (e.g. "malpractice $X/mo + CME"). */
  forecast_expense_notes: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectedBonusEvent {
  id: string;
  stream_id: string;
  user_id: string;
  organization_id: string | null;
  name: string;
  amount: number;
  taxes_withheld: number;
  frequency: string;
  scheduled_date: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectedIncomeOverride {
  id: string;
  stream_id: string;
  user_id: string;
  organization_id: string | null;
  override_date: string;
  /** Optional. When set on a "modify" override, the occurrence is rendered on this date instead of override_date. */
  new_date: string | null;
  action: "skip" | "modify";
  paycheck_amount: number;
  taxes_withheld: number;
  retirement_401k: number;
  /** Occurrence-level employer retirement (independent of the stream default). */
  employer_retirement_contribution?: number;
  pre_tax_deductions: number;
  /** Optional detailed breakdown (mirrors the Personal Income ledger fields). */
  federal_withholding?: number;
  state_withholding?: number;
  ss_withholding?: number;
  medicare_withholding?: number;
  healthcare_deduction?: number;
  hsa_contribution?: number;
  additional_tax_reserve?: number;
  /** True when the user entered a detailed breakdown for this occurrence. */
  has_detailed_breakdown?: boolean;

  notes: string;
  created_at: string;
  updated_at: string;
}

export type ProjectedMatchStatus = "active" | "suggested" | "matched" | "past_due" | "skipped" | "converted";

/** Minimal shape of planner_conversions used to tag occurrences. */
export interface PlannerConversionRef {
  stream_id: string | null;
  bonus_event_id: string | null;
  occurrence_date: string;
  status: string;
  /** Stable link to the ledger row this occurrence produced (identity anchor). */
  income_entry_id?: string | null;
  transaction_id?: string | null;
}

export interface ProjectedPaycheck {
  date: string;
  grossAmount: number;
  taxesWithheld: number;
  retirement401k: number;
  /** Employer retirement contribution for this occurrence (override > stream). Never reduces net by itself. */
  employerRetirementContribution?: number;
  /** Employer FSA amounts included in preTaxDeductions (from company FSA settings). */
  fsaDeductions?: Record<FsaKind, number>;
  /** Only this amount was added from Settings; the rest was explicitly included. */
  fsaAddedAmount?: number;
  /** Labelled detail from the schedule or the single-paycheck edit: dental, vision, after-tax amounts and the retirement classification. */
  payrollDetail?: PayrollDetail;
  /** True when the employer amount is a formula estimate, not an entered amount. */
  employerMatchEstimated?: boolean;
  preTaxDeductions: number;
  /** Healthcare deduction (formerly ownerHealthcare). */
  healthcareDeduction: number;
  /** HSA contribution — tracked separately for reporting. */
  hsaContribution: number;
  /** Occurrence-level detailed withholding breakdown (override > stream). */
  federalWithholding?: number;
  stateWithholding?: number;
  ssWithholding?: number;
  medicareWithholding?: number;
  additionalTaxReserve?: number;
  /** True when the occurrence override carries its own detailed breakdown. */
  hasDetailedBreakdown?: boolean;
  /** True when Tax excludes state, so state is deducted from cash separately. */
  stateSeparate?: boolean;
  netAmount: number;
  type: "paycheck" | "bonus";
  label: string;
  streamId: string;
  isSkipped?: boolean;
  isModified?: boolean;
  /** New: tracks whether this projected paycheck has been matched to actual income */
  matchStatus: ProjectedMatchStatus;
  /** If matched (confirmed link), the ID of the actual income entry */
  matchedIncomeId?: string;
  /** If matched, the actual amount received */
  matchedAmount?: number;
  /** If suggested (heuristic only — NOT yet confirmed), the candidate income entry id (personal bucket) */
  suggestedIncomeId?: string;
  /** If suggested (heuristic only — NOT yet confirmed), the candidate transaction id (business bucket) */
  suggestedTransactionId?: string;
  /** Bucket of the suggested/matched record so the confirm flow can route correctly. */
  suggestedBucket?: "personal" | "business";
  /** If suggested, the candidate's gross amount for display only */
  suggestedAmount?: number;
  /** Company type from the stream (W2, 1099, K1, etc.) */
  streamCompanyType?: string;
  /** Linked source/employer (companies.id) from the stream — used by matching. */
  streamSourceId?: string | null;
  /** If this is a bonus entry, the originating bonus event id */
  bonusEventId?: string;
  /** True for a recurring (quarterly) bonus: each occurrence converts on its own. */
  bonusRecurring?: boolean;
  /**
   * Single-paycheck edit whose Social Security / Medicare were left on the
   * calculated amounts: they keep following the employer's annual limits.
   */
  payrollTaxAutomatic?: boolean;
  /** Only one of the two was left calculated on a single-paycheck edit. */
  payrollSocialSecurityAutomatic?: boolean;
  payrollMedicareAutomatic?: boolean;
  /**
   * Set once the shared payroll walk has priced this W-2 occurrence
   * (`applyPlannedPayrollTax`). `ssWithholding`, `medicareWithholding`,
   * `taxesWithheld` and `netAmount` already reflect it.
   */
  payrollTax?: {
    employerKey: string;
    ficaWages: number;
    /** Saved per-paycheck amounts before the annual limits were applied. */
    savedSocialSecurity: number;
    savedMedicare: number;
    /** Nothing saved and not typed in: priced at the standard rate (the saved amount above is 0). */
    socialSecurityCalculated?: boolean;
    medicareCalculated?: boolean;
    /** Entered for this one paycheck (or unclassified): never changed. */
    fixed: boolean;
    /** Social Security / Medicare entered for this one paycheck, tracked separately. */
    socialSecurityFixed: boolean;
    medicareFixed: boolean;
    /** Social Security was reduced because this employer reached the annual wage base. */
    socialSecurityCeilingApplied: boolean;
    /** 0.9% added for this employer's wages above $200,000 (included in medicareWithholding). */
    additionalMedicare: number;
  };
}

/* ─── Helpers ─── */

export function isStreamExpired(stream: ProjectedIncomeStream): boolean {
  const today = startOfDay(new Date());
  if (stream.pay_frequency === "single") {
    // One-time streams are NOT expired just because their date has passed.
    // They should still appear in the ledger (as past-due / matched / converted)
    // for the entire calendar year. They only fall off when the year rolls over,
    // which is handled by the yearStart/yearEnd window in generateProjectedPaychecks.
    const d = parseISO(stream.start_date);
    const yearStart = parseISO(`${today.getFullYear()}-01-01`);
    return isBefore(d, yearStart);
  }
  if (stream.end_date) {
    const end = parseISO(stream.end_date);
    return isBefore(end, today) && !isSameDay(end, today);
  }
  return false;
}

/**
 * Match a projected paycheck against actual income entries.
 * Returns the best matching income entry or null.
 *
 * Matching criteria (all contribute to score):
 * - Date within ±3 days
 * - Same company name
 * - Similar gross amount (within 10%)
 * - Same income type/company_type
 */
/**
 * Match a projected paycheck against actual income entries.
 * Returns the best matching income entry or null.
 *
 * Scoring:
 * - Date within ±3 days (required)
 * - Source/company match (source_id > normalized company token > substring)
 * - Amount similarity: gross-vs-gross when possible; for imported cash rows
 *   the paycheck_amount reflects the bank net deposit, so we compare against
 *   planned net (gross - taxes/withholding when available) with wider
 *   tolerance and never *disqualify* on amount alone.
 * - Threshold: date + one other strong signal (source or strong company).
 */
/* ─── Stable planner-occurrence identity (authoritative over heuristics) ─── */

/**
 * A ledger row created by (or linked to) a planner conversion belongs to
 * exactly ONE planner occurrence. Weak date+amount heuristics must never pull
 * such a row onto a different occurrence — that is what made a converted 1099
 * deposit show up as a "matched" W-2 paycheck on the same date.
 */
export interface OccurrenceIdentity {
  streamId: string;
  date: string;
  bonusEventId?: string | null;
  bonusRecurring?: boolean;
  streamCompanyType?: string;
  streamSourceId?: string | null;
}

export interface LedgerOwnershipIndex {
  /** ledger row id → owning occurrence key ("stream:<id>:<date>" or "bonus:<id>"). */
  owners: Map<string, string>;
}

/** Bonus schedules that repeat: one conversion per occurrence date, never one for the whole schedule. */
export const isRecurringBonus = (b: { frequency?: string | null }) => b.frequency === "quarterly";
/** Identity of one bonus occurrence. A one-time or annual bonus has a single occurrence, so its event id is enough. */
export const bonusConversionKey = (bonusEventId: string, date: string | null | undefined, recurring: boolean) =>
  recurring && date ? `bonus:${bonusEventId}:${date}` : `bonus:${bonusEventId}`;

export function occurrenceOwnerKey(o: {
  stream_id?: string | null;
  occurrence_date?: string | null;
  bonus_event_id?: string | null;
}, recurringBonusIds?: ReadonlySet<string>): string | null {
  if (o.bonus_event_id) return bonusConversionKey(o.bonus_event_id, o.occurrence_date, !!recurringBonusIds?.has(o.bonus_event_id));
  if (o.stream_id && o.occurrence_date) return `stream:${o.stream_id}:${o.occurrence_date}`;
  return null;
}

/** Build the ledger-row → owning-occurrence index from planner_conversions. */
export function buildLedgerOwnershipIndex(
  conversions?: Array<{
    stream_id?: string | null;
    occurrence_date?: string | null;
    bonus_event_id?: string | null;
    income_entry_id?: string | null;
    transaction_id?: string | null;
    status?: string | null;
  }>,
  recurringBonusIds?: ReadonlySet<string>,
): LedgerOwnershipIndex {
  const owners = new Map<string, string>();
  for (const c of conversions || []) {
    if (c.status && c.status !== "converted") continue;
    const key = occurrenceOwnerKey(c, recurringBonusIds);
    if (!key) continue;
    if (c.income_entry_id) owners.set(c.income_entry_id, key);
    if (c.transaction_id) owners.set(c.transaction_id, key);
  }
  return { owners };
}

/**
 * True when a ledger row may be considered for this occurrence. Rows owned by
 * a DIFFERENT occurrence are rejected outright.
 */
function ledgerRowAvailableForOccurrence(
  rowId: string,
  identity: OccurrenceIdentity,
  ownership?: LedgerOwnershipIndex,
): boolean {
  const owner = ownership?.owners.get(rowId);
  if (!owner) return true;
  const selfKey = identity.bonusEventId
    ? bonusConversionKey(identity.bonusEventId, identity.date, !!identity.bonusRecurring)
    : `stream:${identity.streamId}:${identity.date}`;
  return owner === selfKey;
}

/**
 * Cross-source protection: same date + same amount is NOT evidence that two
 * records are the same income event. A candidate must live in the same ledger
 * bucket, must not belong to a different employer/company, and must not cross
 * W-2 ↔ 1099 ↔ K-1 boundaries.
 */
function sourceIdentityCompatible(
  identity: OccurrenceIdentity,
  candidate: { sourceId?: string | null; incomeType?: string | null },
): boolean {
  const streamSource = identity.streamSourceId || null;
  const candidateSource = candidate.sourceId || null;
  if (streamSource && candidateSource && streamSource !== candidateSource) return false;

  const plannedType = (identity.streamCompanyType || "").toLowerCase().trim();
  const candidateType = (candidate.incomeType || "").toLowerCase().trim();
  if (!plannedType || !candidateType) return true;
  if (isBusinessIncomeType(plannedType) !== isBusinessIncomeType(candidateType)) return false;
  if (isBusinessIncomeType(plannedType)) {
    const norm = (t: string) =>
      t.startsWith("k1") ? "k1" : t.startsWith("scorp") ? "scorp" : t.startsWith("1099") ? "1099" : t;
    if (norm(plannedType) !== norm(candidateType)) return false;
  }
  return true;
}

function findMatchingIncome(
  paycheck: { date: string; grossAmount: number; label: string; streamCompanyType?: string; streamSourceId?: string | null; streamId?: string; bonusEventId?: string | null; bonusRecurring?: boolean },
  incomeEntries: MatchableIncomeEntry[],
  usedEntryIds: Set<string>,
  ownership?: LedgerOwnershipIndex,
): { entry: MatchableIncomeEntry; score: number } | null {
  const identity: OccurrenceIdentity = {
    streamId: paycheck.streamId || "",
    date: paycheck.date,
    bonusEventId: paycheck.bonusEventId ?? null,
    bonusRecurring: paycheck.bonusRecurring,
    streamCompanyType: paycheck.streamCompanyType,
    streamSourceId: paycheck.streamSourceId ?? null,
  };
  const candidates: Array<{ row: MatchableIncomeEntry; score: number }> = [];

  for (const entry of incomeEntries) {
    if (usedEntryIds.has(entry.id)) continue;
    if (entry.status === "projected") continue; // Don't match against other projected items
    // Stable identity wins: a row owned by another occurrence is off-limits.
    if (!ledgerRowAvailableForOccurrence(entry.id, identity, ownership)) continue;
    if (!sourceIdentityCompatible(identity, { sourceId: entry.source_id, incomeType: entry.income_type })) continue;
    // Date, identity and amount scoring is the shared likely-match rule
    // (also used by the scheduled conversion job).
    const score = scoreRecordedIncomeMatch(
      { date: paycheck.date, grossAmount: paycheck.grossAmount, label: paycheck.label, sourceId: paycheck.streamSourceId },
      entry,
    );
    if (score != null) candidates.push({ row: entry, score });
  }

  // Several equally plausible candidates → leave unmatched rather than guessing.
  const best = pickLikelyMatch(candidates);
  return best ? { entry: best.row, score: best.score } : null;
}

/**
 * Match a projected business paycheck against active business transactions
 * (transaction_type = 'income'). Returns the best matching transaction or null.
 *
 * Same scoring as personal — date ±3 days + source/vendor + amount similarity.
 * Heuristic match only; the user must confirm before it becomes a stored link.
 */
function findMatchingBusinessTransaction(
  paycheck: { date: string; grossAmount: number; label: string; streamSourceId?: string | null; streamCompanyType?: string; streamId?: string; bonusEventId?: string | null; bonusRecurring?: boolean },
  transactions: MatchableBusinessTransaction[],
  usedTxIds: Set<string>,
  ownership?: LedgerOwnershipIndex,
): { tx: MatchableBusinessTransaction; score: number } | null {
  const identity: OccurrenceIdentity = {
    streamId: paycheck.streamId || "",
    date: paycheck.date,
    bonusEventId: paycheck.bonusEventId ?? null,
    bonusRecurring: paycheck.bonusRecurring,
    streamCompanyType: paycheck.streamCompanyType,
    streamSourceId: paycheck.streamSourceId ?? null,
  };
  const candidates: Array<{ row: MatchableBusinessTransaction; score: number }> = [];

  for (const tx of transactions) {
    if (usedTxIds.has(tx.id)) continue;
    if (tx.status !== "active") continue;
    if (tx.transaction_type !== "income") continue;
    if (!ledgerRowAvailableForOccurrence(tx.id, identity, ownership)) continue;
    if (!sourceIdentityCompatible(identity, { sourceId: tx.source_id, incomeType: null })) continue;
    const score = scoreRecordedBusinessMatch(
      { date: paycheck.date, grossAmount: paycheck.grossAmount, label: paycheck.label, sourceId: paycheck.streamSourceId },
      tx,
    );
    if (score != null) candidates.push({ row: tx, score });
  }
  const best = pickLikelyMatch(candidates);
  return best ? { tx: best.row, score: best.score } : null;
}

/* ─── Queries ─── */
export function useProjectedStreams() {
  return useQuery({
    queryKey: ["projected_income_streams"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("projected_income_streams")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as ProjectedIncomeStream[];
    },
  });
}

export function useProjectedBonuses(streamId?: string) {
  return useQuery({
    queryKey: ["projected_bonus_events", streamId],
    queryFn: async () => {
      let q = supabase.from("projected_bonus_events").select("*").order("scheduled_date");
      if (streamId) q = q.eq("stream_id", streamId);
      const { data, error } = await q;
      if (error) throw error;
      return (data || []) as ProjectedBonusEvent[];
    },
  });
}

export function useStreamOverrides() {
  return useQuery({
    queryKey: ["projected_income_overrides"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("projected_income_overrides")
        .select("*")
        .order("override_date");
      if (error) throw error;
      return (data || []) as ProjectedIncomeOverride[];
    },
  });
}

/** Fetch planner_conversions for the current user — used to mark planner occurrences as converted. */
export function usePlannerConversions() {
  return useQuery({
    queryKey: ["planner_conversions"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("planner_conversions")
        .select("stream_id, bonus_event_id, occurrence_date, status, income_entry_id, transaction_id");
      if (error) throw error;
      return (data || []) as PlannerConversionRef[];
    },
  });
}

/**
 * Full planner_conversions row — used by ledger detail drawers to look up
 * the originating stream + occurrence for any `origin_planner_conversion_id`.
 */
export interface PlannerConversionFull {
  id: string;
  stream_id: string | null;
  bonus_event_id: string | null;
  occurrence_date: string;
  status: string;
  ledger_bucket: string | null;
  income_entry_id: string | null;
  transaction_id: string | null;
  needs_review_reason: string | null;
}
export function usePlannerConversionsFull() {
  return useQuery({
    queryKey: ["planner_conversions_full"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("planner_conversions")
        .select("id, stream_id, bonus_event_id, occurrence_date, status, ledger_bucket, income_entry_id, transaction_id, needs_review_reason");
      if (error) throw error;
      return (data || []) as PlannerConversionFull[];
    },
  });
}

/* ─── Mutations ─── */

export function buildProjectedIncomeStreamInsert(
  stream: Partial<ProjectedIncomeStream>,
  userId: string,
  organizationId: string | null,
) {
  return {
    user_id: userId,
    organization_id: organizationId,
    company: stream.company || "",
    company_type: stream.company_type || "w2",
    pay_frequency: stream.pay_frequency || "biweekly",
    custom_interval_days: stream.custom_interval_days || null,
    start_date: stream.start_date || new Date().toISOString().split("T")[0],
    end_date: stream.end_date || null,
    paycheck_amount: stream.paycheck_amount || 0,
    taxes_withheld: stream.taxes_withheld || 0,
    retirement_401k: stream.retirement_401k || 0,
    employer_retirement_contribution: stream.employer_retirement_contribution || 0,
    pre_tax_deductions: stream.pre_tax_deductions || 0,
    is_active: stream.is_active ?? true,
    include_in_tax: stream.include_in_tax ?? true,
    source_id: stream.source_id ?? null,
    ui_income_subtype: stream.ui_income_subtype ?? null,
    federal_withholding: stream.federal_withholding || 0,
    state_withholding: stream.state_withholding || 0,
    ss_withholding: stream.ss_withholding || 0,
    medicare_withholding: stream.medicare_withholding || 0,
    healthcare_deduction: stream.healthcare_deduction || 0,
    hsa_contribution: stream.hsa_contribution || 0,
    additional_tax_reserve: stream.additional_tax_reserve || 0,
    forecast_expense_per_period: stream.forecast_expense_per_period || 0,
    forecast_expense_notes: stream.forecast_expense_notes || "",
    notes: stream.notes || "",
  };
}

/**
 * Confirm a heuristic "suggested" projected→actual match by inserting a
 * planner_conversion linking the projected occurrence to the existing actual
 * ledger row (income_entries for personal, transactions for business). After
 * this, the projected entry renders as "Converted".
 *
 * Idempotent: if a conversion row already exists for (stream_id, occurrence_date),
 * we skip the insert and just back-link the existing row to the ledger entry.
 */
/**
 * The single-payment edit that belongs to the occurrence shown on `date`.
 * A moved payment is identified by its FINAL date, so the edit that moved a
 * payment onto this date wins; an edit that moved a payment away from this
 * date is not this occurrence.
 */
async function findOccurrenceOverride(streamId: string, date: string): Promise<{ data: any }> {
  const { data } = await supabase.from("projected_income_overrides").select("*").eq("stream_id", streamId);
  const rows = (data || []) as any[];
  const movedHere = rows.find((o) => o.action === "modify" && o.new_date === date);
  const own = rows.find((o) => o.override_date === date && !(o.action === "modify" && o.new_date && o.new_date !== date));
  return { data: movedHere ?? own ?? null };
}

export function useConfirmSuggestedMatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      streamId: string;
      bonusEventId?: string | null;
      /** Resolved Planner occurrence (required for a bonus). Its own gross, deductions and
       *  insurance choice are saved; nothing is rebuilt from the schedule's defaults. */
      occurrence?: ProjectedPaycheck;
      occurrenceDate: string;
      /** ID of the existing ledger row (income_entries.id for personal, transactions.id for business). */
      incomeEntryId: string;
      ledgerBucket: "personal" | "business";
    }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const orgId = await getUserOrgId();

      const bonusOccurrence = input.bonusEventId ? input.occurrence : null;
      if (input.bonusEventId && (!bonusOccurrence || bonusOccurrence.type !== "bonus" ||
        bonusOccurrence.bonusEventId !== input.bonusEventId || bonusOccurrence.streamId !== input.streamId ||
        bonusOccurrence.date !== input.occurrenceDate)) {
        throw new Error("The bonus occurrence is unavailable. Refresh the Planner before confirming.");
      }
      // A paycheck occurrence handed over by the Planner (moved or individually
      // edited payments included) is saved exactly as the Planner shows it.
      const paycheckOccurrence = !input.bonusEventId && input.occurrence && input.occurrence.type === "paycheck" &&
        input.occurrence.streamId === input.streamId && input.occurrence.date === input.occurrenceDate ? input.occurrence : null;
      const resolvedOccurrence = bonusOccurrence ?? paycheckOccurrence;
      const conversionQuery = () => {
        const q = supabase.from("planner_conversions").select("id, income_entry_id, transaction_id");
        return input.bonusEventId
          ? (bonusOccurrence?.bonusRecurring ? q.eq("bonus_event_id", input.bonusEventId).eq("occurrence_date", input.occurrenceDate) : q.eq("bonus_event_id", input.bonusEventId))
          : q.eq("stream_id", input.streamId).eq("occurrence_date", input.occurrenceDate);
      };
      // Bonuses have their own conversion identity, separate from same-day paychecks.
      const { data: existing } = await conversionQuery().maybeSingle();

      let conversionId: string | null = (existing as any)?.id ?? null;
      // A planned paycheck already recorded keeps its destination. Another
      // deposit for it is linked to that paycheck, never swapped in for it.
      if (conversionId) {
        const currentDest = ((existing as any).income_entry_id || (existing as any).transaction_id) as string | null;
        if (currentDest && currentDest !== input.incomeEntryId) {
          const table = (existing as any).income_entry_id ? "income_entries" : "transactions";
          const { data: destRow } = await supabase.from(table).select("id").eq("id", currentDest).maybeSingle();
          if (destRow) {
            throw new Error(
              "This planned paycheck is already recorded. To add another deposit, link it to that paycheck from the Income page.",
            );
          }
        }
      }
      if (!conversionId) {
        const { data: inserted, error } = await supabase
          .from("planner_conversions")
          .insert({
            user_id: user.id,
            organization_id: orgId,
            stream_id: input.bonusEventId ? null : input.streamId,
            bonus_event_id: input.bonusEventId ?? null,
            occurrence_date: input.occurrenceDate,
            ledger_bucket: input.ledgerBucket,
            income_entry_id: input.ledgerBucket === "personal" ? input.incomeEntryId : null,
            transaction_id: input.ledgerBucket === "business" ? input.incomeEntryId : null,
            status: "converted",
            needs_review_reason: "Confirmed by user from suggested match",
          } as any)
          .select("id")
          .single();
        if (error) {
          // Race: treat as already converted
          if ((error as any).code !== "23505") throw error;
          const { data: again } = await conversionQuery().maybeSingle();
          conversionId = (again as any)?.id ?? null;
        } else {
          conversionId = (inserted as any).id as string;
        }
      } else {
        // Backfill the linked ledger id on the existing conversion if missing
        await supabase
          .from("planner_conversions")
          .update({
            income_entry_id: input.ledgerBucket === "personal" ? input.incomeEntryId : null,
            transaction_id: input.ledgerBucket === "business" ? input.incomeEntryId : null,
            status: "converted",
          } as any)
          .eq("id", conversionId);
      }

      // Back-link the existing ledger row to the conversion and, for personal
      // income, copy the planner's payroll details onto the existing imported
      // row. Ownership hierarchy:
      //   Planner-owned (overwrites): gross_amount, paycheck_amount,
      //     federal/state/ss/medicare withholding, taxes_withheld,
      //     retirement_401k, healthcare_deduction, hsa_contribution,
      //     pre_tax_deductions, company/source/ui_income_subtype when the
      //     existing row is empty or an imported-cash row.
      //   Bank-owned (preserved): deposited_amount (never overwritten by
      //     planner gross), linked_transaction_id and any existing non-zero
      //     Net Received value stay put.
      if (conversionId) {
        if (input.ledgerBucket === "personal") {
          const [{ data: stream }, { data: existingRow }, { data: overrideRow }] = await Promise.all([
            supabase.from("projected_income_streams").select("*").eq("id", input.streamId).maybeSingle(),
            supabase.from("income_entries").select("*").eq("id", input.incomeEntryId).maybeSingle(),
            findOccurrenceOverride(input.streamId, input.occurrenceDate),
          ]);

          const s: any = stream || {};
          const ov: any = overrideRow || {};
          const gross = resolvedOccurrence ? resolvedOccurrence.grossAmount : Number(ov.paycheck_amount ?? s.paycheck_amount ?? 0) || 0;
          const detail = resolvedOccurrence ?? resolveOccurrenceDetail(s as ProjectedIncomeStream, overrideRow as any);
          const payrollDetail = resolvedOccurrence ? resolvedOccurrence.payrollDetail ?? {} : occurrencePayrollDetail(s.notes, ov.notes, !!overrideRow && ov.action === "modify");
          const employerRetirementContribution = resolvedOccurrence ? (resolvedOccurrence.employerMatchEstimated ? 0 : Number(resolvedOccurrence.employerRetirementContribution ?? 0)) : Number(
            overrideRow && ov.action === "modify"
              ? ov.employer_retirement_contribution ?? 0
              : s.employer_retirement_contribution ?? 0,
          ) || 0;
          const plannerNotes = Object.keys(payrollDetail).length > 0
            ? plannerRecordNotes(!!bonusOccurrence, payrollDetail)
            : undefined;
          const { data: employer, error: employerError } = s.source_id
            ? await supabase.from("companies").select("advanced_field_visibility").eq("id", s.source_id).maybeSingle()
            : { data: null, error: null };
          if (employerError) throw employerError;
          const fsa = projectFsa(Number(ov.pre_tax_deductions ?? s.pre_tax_deductions ?? 0),
            isW2CompanyType(s.company_type) ? readFsaConfigs(employer?.advanced_field_visibility) : {},
            ov.new_date || input.occurrenceDate, readPlannerFsa(overrideRow ? ov.notes : s.notes));
          // Canonical mapping — splits the planner aggregate pre-tax amount so
          // health/HSA are never double-counted inside "Other pre-tax".
          const mapped = resolvedOccurrence ? buildOccurrenceLedgerFields(resolvedOccurrence) : buildOccurrenceLedgerFields({
            grossAmount: gross,
            taxesWithheld: detail.taxesWithheld,
            retirement401k: Number(ov.retirement_401k ?? s.retirement_401k ?? 0) || 0,
            employerRetirementContribution,
            payrollDetail,
            preTaxDeductions: fsa.preTaxDeductions,
            fsaDeductions: fsa.fsaDeductions,
            healthcareDeduction: detail.healthcareDeduction,
            hsaContribution: detail.hsaContribution,
            federalWithholding: detail.federalWithholding,
            stateWithholding: detail.stateWithholding,
            ssWithholding: detail.ssWithholding,
            medicareWithholding: detail.medicareWithholding,
            additionalTaxReserve: detail.additionalTaxReserve,
            hasDetailedBreakdown: detail.hasDetailedBreakdown,
            stateSeparate: detail.stateSeparate,
          });
          const plannerFields: Record<string, any> = {
            federal_withholding: mapped.federal_withholding,
            state_withholding: mapped.state_withholding,
            ss_withholding: mapped.ss_withholding,
            medicare_withholding: mapped.medicare_withholding,
            taxes_withheld: mapped.taxes_withheld,
            retirement_401k: mapped.retirement_401k,
            employer_retirement_contribution: mapped.employer_retirement_contribution,
            healthcare_deduction: mapped.healthcare_deduction,
            hsa_contribution: mapped.hsa_contribution,
            pre_tax_deductions: mapped.pre_tax_deductions,
            fsa_health: mapped.fsa_health,
            fsa_dependent_care: mapped.fsa_dependent_care,
            fsa_limited_purpose: mapped.fsa_limited_purpose,
            additional_tax_reserve: mapped.additional_tax_reserve,
            ...(plannerNotes ? { notes: plannerNotes } : {}),
          };
          if (gross > 0) {
            plannerFields.gross_amount = gross;
            plannerFields.paycheck_amount = gross;
          }
          const existing: any = existingRow || {};
          // Manually saved actual paychecks keep every saved financial field;
          // only raw bank-import rows receive Planner payroll enrichment.
          const patch = buildConfirmMatchPatch({ existing, conversionId, plannerFields, stream: s });
          // Never overwrite an existing non-zero deposited_amount with the
          // planner gross. Only backfill when the imported row has no bank
          // deposit recorded yet.
          const existingDep = Number(existing.deposited_amount || 0);
          if (existingDep <= 0 && gross > 0) {
            // leave deposited_amount unset — take-home not known until bank confirms
          }

          await supabase.from("income_entries").update(patch as any).eq("id", input.incomeEntryId);

          // Once the canonical Personal Income row represents this deposit,
          // the underlying Plaid `transactions` row (if any) must NOT count
          // as independent income in Dashboard / Tax Overview / reports.
          // Preserve it for bank history — just mark it excluded/linked.
          const linkedTxId = (existing as any).linked_transaction_id as string | null | undefined;
          if (linkedTxId) {
            try {
              await excludeLinkedTransactionForIncomeEntry(linkedTxId);
            } catch (err) {
              console.warn("[confirm-match] tx exclusion skipped:", err);
            }
          }
        } else {
          // Business bucket: `incomeEntryId` is the real bank transaction id.
          // Preserve its amount / account_source / bank metadata and mirror the
          // planner deductions onto the single linked income_entries row.
          const [{ data: txRow }, { data: stream }, { data: overrideRow }] = await Promise.all([
            supabase
              .from("transactions")
              .update({
                origin_type: "planner_converted",
                origin_planner_conversion_id: conversionId,
              } as any)
              .eq("id", input.incomeEntryId)
              .select("id, amount, transaction_date, vendor, source_id, company_type, user_id, organization_id")
              .maybeSingle(),
            supabase.from("projected_income_streams").select("*").eq("id", input.streamId).maybeSingle(),
            findOccurrenceOverride(input.streamId, input.occurrenceDate),
          ]);

          const s: any = stream || {};
          const ov: any = overrideRow || {};
          const tx: any = txRow || {};
          const gross = resolvedOccurrence ? resolvedOccurrence.grossAmount : Number(ov.paycheck_amount ?? s.paycheck_amount ?? 0) || 0;
          const detail = resolvedOccurrence ?? resolveOccurrenceDetail(s as ProjectedIncomeStream, overrideRow as any);
          const payrollDetail = resolvedOccurrence ? resolvedOccurrence.payrollDetail ?? {} : occurrencePayrollDetail(s.notes, ov.notes, !!overrideRow && ov.action === "modify");
          const employerRetirementContribution = resolvedOccurrence ? (resolvedOccurrence.employerMatchEstimated ? 0 : Number(resolvedOccurrence.employerRetirementContribution ?? 0)) : Number(
            overrideRow && ov.action === "modify"
              ? ov.employer_retirement_contribution ?? 0
              : s.employer_retirement_contribution ?? 0,
          ) || 0;
          const plannerNotes = Object.keys(payrollDetail).length > 0
            ? plannerRecordNotes(!!bonusOccurrence, payrollDetail)
            : undefined;
          const mapped = resolvedOccurrence ? buildOccurrenceLedgerFields(resolvedOccurrence) : buildOccurrenceLedgerFields({
            grossAmount: gross,
            taxesWithheld: detail.taxesWithheld,
            retirement401k: Number(ov.retirement_401k ?? s.retirement_401k ?? 0) || 0,
            payrollDetail,
            employerRetirementContribution,
            preTaxDeductions: Number(ov.pre_tax_deductions ?? s.pre_tax_deductions ?? 0) || 0,
            healthcareDeduction: detail.healthcareDeduction,
            hsaContribution: detail.hsaContribution,
            federalWithholding: detail.federalWithholding,
            stateWithholding: detail.stateWithholding,
            ssWithholding: detail.ssWithholding,
            medicareWithholding: detail.medicareWithholding,
            additionalTaxReserve: detail.additionalTaxReserve,
            hasDetailedBreakdown: detail.hasDetailedBreakdown,
            stateSeparate: detail.stateSeparate,
          });
          // The bank deposit is the cash truth for Net Received.
          const bankAmount = Math.abs(Number(tx.amount) || 0);
          const mirror: Record<string, any> = {
            ...mapped,
            ...(plannerNotes ? { notes: plannerNotes } : {}),
            deposited_amount: bankAmount > 0 ? bankAmount : mapped.deposited_amount,
            linked_transaction_id: input.incomeEntryId,
            source_bucket: "business",
            income_date: tx.transaction_date || input.occurrenceDate,
            income_type: s.company_type || tx.company_type || "1099_schedule_c",
            origin_type: "planner_converted",
            origin_planner_conversion_id: conversionId,
            is_actual: true,
            include_in_tax_estimate: true,
            include_in_cash_flow: false,
            status: "received",
          };
          if (gross <= 0) {
            delete mirror.gross_amount;
            delete mirror.paycheck_amount;
          }
          const { data: existingMirror } = await supabase
            .from("income_entries")
            .select("*")
            .eq("linked_transaction_id", input.incomeEntryId)
            .limit(1)
            .maybeSingle();
          if (existingMirror) {
            // A saved business payment keeps its confirmed financial values,
            // including explicit zeros and its own retirement funding note.
            const patch = buildConfirmMatchPatch({
              existing: existingMirror,
              conversionId,
              plannerFields: mirror,
              stream: s,
            });
            await supabase.from("income_entries").update(patch as any).eq("id", (existingMirror as any).id);
          } else if (tx.user_id) {
            await supabase.from("income_entries").insert({
              user_id: tx.user_id,
              organization_id: tx.organization_id ?? null,
              name: s.company || tx.vendor || "Income",
              company: s.company || tx.vendor || "Income",
              source_id: s.source_id ?? tx.source_id ?? null,
              ui_income_subtype: s.ui_income_subtype ?? null,
              tax_category: "ordinary",
              notes: "From planner (confirmed match)",
              ...mirror,
            } as any);
          }
        }
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["planner_conversions"] }); qc.invalidateQueries({ queryKey: ["planner_conversions_full"] });
      qc.invalidateQueries({ queryKey: ["personal_income_entries"] });
      qc.invalidateQueries({ queryKey: ["income_entries"] });
      qc.invalidateQueries({ queryKey: ["transactions"] });
      toast.success("Match confirmed");
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

/**
 * One business event = one linked income_entries mirror row (carries the
 * employee/employer retirement and other owner deductions). Reuses the row
 * already linked to `txId`, so retries never insert a duplicate.
 * Shared by manual and automatic Planner → Business Activity conversion.
 */
export async function upsertBusinessIncomeMirror(args: {
  txId: string;
  userId: string;
  organizationId: string | null;
  fields: Record<string, unknown>;
  notes: string;
}): Promise<{ error: unknown }> {
  const { data: existingIe } = await supabase
    .from("income_entries")
    .select("id")
    .eq("linked_transaction_id", args.txId)
    .limit(1)
    .maybeSingle();
  const { error } = existingIe
    ? await supabase.from("income_entries").update({ ...args.fields, notes: args.notes } as any).eq("id", (existingIe as any).id)
    : await supabase.from("income_entries").insert({
        user_id: args.userId,
        organization_id: args.organizationId,
        ...args.fields,
        notes: args.notes,
      } as any);
  return { error };
}

/** The conversion row (if any) for one planned occurrence or bonus. */
async function findPlannerConversion(input: { streamId: string; bonusEventId?: string | null; bonusRecurring?: boolean; occurrenceDate: string }) {
  const q = supabase.from("planner_conversions").select("id, status, income_entry_id, transaction_id, updated_at");
  const { data } = input.bonusEventId
    // A recurring bonus converts one occurrence at a time: its date is part of the identity.
    ? await (input.bonusRecurring ? q.eq("bonus_event_id", input.bonusEventId).eq("occurrence_date", input.occurrenceDate) : q.eq("bonus_event_id", input.bonusEventId)).maybeSingle()
    : await q.eq("stream_id", input.streamId).eq("occurrence_date", input.occurrenceDate).maybeSingle();
  return (data as { id: string; status: string; income_entry_id: string | null; transaction_id: string | null; updated_at: string } | null) ?? null;
}

/** A claim younger than this with no ledger record yet is another request still recording it. */
const CONVERSION_CLAIM_IN_PROGRESS_MS = 2 * 60 * 1000;
const CONVERSION_BUSY_MESSAGE =
  "This planned income is already being recorded. Nothing was changed — refresh in a moment to see it.";

/**
 * Wait for the request that holds this occurrence's conversion to finish, and
 * return its conversion once its ledger record exists (null if it never does).
 */
async function waitForPlannerConversionDestination(input: { streamId: string; bonusEventId?: string | null; bonusRecurring?: boolean; occurrenceDate: string }) {
  for (let i = 0; i < 12; i++) {
    const c = await findPlannerConversion(input);
    if (!c) return null;
    if (await plannerConversionHasDestination(c)) return c;
    if (c.status !== "converted") return null;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

/** True when a conversion is `converted` and its ledger record still exists. */
export async function plannerConversionHasDestination(c: {
  status: string; income_entry_id?: string | null; transaction_id?: string | null;
}): Promise<boolean> {
  if (c.status !== "converted") return false;
  if (c.income_entry_id) {
    const { data } = await supabase.from("income_entries").select("id").eq("id", c.income_entry_id).maybeSingle();
    if (data) return true;
  }
  if (c.transaction_id) {
    const { data } = await supabase.from("transactions").select("id").eq("id", c.transaction_id).maybeSingle();
    if (data) return true;
  }
  return false;
}

/**
 * Fresh closure check for one planned occurrence. Throws (nothing written)
 * when closure dates cannot be read or the date falls in a closed period.
 */
export async function assertPlannerOccurrenceOpen(input: { sourceId: string | null; label: string; occurrenceDate: string }) {
  const [closureResult, companyResult] = await Promise.all([
    supabase.from("company_closure_periods").select("id, company_id, closed_on, reopened_on"),
    input.sourceId ? Promise.resolve({ data: [], error: null }) : supabase.from("companies").select("id, name"),
  ]);
  if (closureResult.error || companyResult.error) {
    throw new Error("Could not check company closure dates. Nothing was converted. Please try again.");
  }
  if (isOccurrenceClosed({
    periods: (closureResult.data ?? []).map((p) => ({
      id: p.id, companyId: p.company_id, closedOn: p.closed_on, reopenedOn: p.reopened_on,
    })),
    companies: companyResult.data ?? [],
  }, { source_id: input.sourceId, company: input.label }, input.occurrenceDate)) {
    throw new Error("This paycheck falls within a company closure period and cannot be converted. Nothing was changed.");
  }
}

/**
 * Personal Income ledger fields for a manually recorded planned occurrence —
 * the same mapping `useManualPlannerConvert` saves, without ownership or
 * conversion ids. Used by the atomic combined-deposit allocation so a planned
 * bonus recorded there is exactly what the Planner would record.
 */
export function buildPlannedPersonalEntryFields(input: {
  label: string; sourceId: string | null; incomeType: string; uiIncomeSubtype?: string | null; occurrenceDate: string;
  grossAmount: number; taxesWithheld: number; preTaxDeductions: number; fsaDeductions?: Partial<Record<FsaKind, number>>;
  retirement401k: number; employerRetirementContribution?: number; employerMatchEstimated?: boolean;
  employerRetirementReducesPaycheck?: boolean; healthcareDeduction: number; hsaContribution: number;
  federalWithholding: number; stateWithholding: number; ssWithholding: number; medicareWithholding: number;
  additionalTaxReserve?: number; hasDetailedBreakdown?: boolean; stateSeparate?: boolean; isBonus: boolean;
  payrollDetail?: PayrollDetail | null;
}): Record<string, unknown> {
  const ledger = buildOccurrenceLedgerFields({
    grossAmount: input.grossAmount,
    taxesWithheld: input.taxesWithheld,
    retirement401k: input.retirement401k,
    employerRetirementContribution: input.employerRetirementContribution ?? 0,
    employerMatchEstimated: input.employerMatchEstimated,
    employerRetirementReducesPaycheck: input.employerRetirementReducesPaycheck,
    preTaxDeductions: input.preTaxDeductions,
    fsaDeductions: input.fsaDeductions,
    healthcareDeduction: input.healthcareDeduction,
    hsaContribution: input.hsaContribution,
    federalWithholding: input.federalWithholding,
    stateWithholding: input.stateWithholding,
    ssWithholding: input.ssWithholding,
    medicareWithholding: input.medicareWithholding,
    additionalTaxReserve: input.additionalTaxReserve ?? 0,
    hasDetailedBreakdown: input.hasDetailedBreakdown,
    stateSeparate: input.stateSeparate,
    payrollDetail: input.payrollDetail,
  });
  return {
    name: input.label,
    company: input.label,
    source_id: input.sourceId,
    income_type: input.incomeType,
    ui_income_subtype: input.uiIncomeSubtype ?? input.incomeType,
    income_date: input.occurrenceDate,
    ...ledger,
    tax_category: "ordinary",
    notes: plannerRecordNotes(input.isBonus, input.payrollDetail),
  };
}

/** Serialize a resolved Planner occurrence without inheriting parent paycheck amounts. */
export function buildPlannerOccurrenceConvertInput(p: ProjectedPaycheck, ledgerBucket: "personal" | "business") {
  return {
    streamId: p.streamId, bonusEventId: p.bonusEventId ?? null, bonusRecurring: !!p.bonusRecurring, occurrenceDate: p.date,
    ledgerBucket, label: p.label, sourceId: p.streamSourceId ?? null,
    incomeType: p.streamCompanyType || (ledgerBucket === "business" ? "1099_schedule_c" : "w2"),
    uiIncomeSubtype: p.streamCompanyType ?? null,
    grossAmount: p.grossAmount, taxesWithheld: p.taxesWithheld, preTaxDeductions: p.preTaxDeductions,
    fsaDeductions: p.fsaDeductions, payrollDetail: p.payrollDetail ?? null,
    hasDetailedBreakdown: !!p.hasDetailedBreakdown, stateSeparate: !!p.stateSeparate,
    retirement401k: p.retirement401k,
    employerRetirementContribution: p.employerMatchEstimated ? 0 : Number(p.employerRetirementContribution ?? 0),
    employerMatchEstimated: !!p.employerMatchEstimated,
    healthcareDeduction: p.healthcareDeduction, hsaContribution: p.hsaContribution,
    federalWithholding: Number(p.federalWithholding ?? 0), stateWithholding: Number(p.stateWithholding ?? 0),
    ssWithholding: Number(p.ssWithholding ?? 0), medicareWithholding: Number(p.medicareWithholding ?? 0),
    additionalTaxReserve: Number(p.additionalTaxReserve ?? 0), isBonus: p.type === "bonus",
  };
}

/**
 * Manually convert a planned paycheck into a freshly-created ledger row.
 * Creates the planner_conversions record FIRST (acquiring the unique slot),
 * then inserts the ledger row, then back-links the conversion to it.
 */
export function useManualPlannerConvert() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      streamId: string;
      bonusEventId?: string | null;
      /** Recurring bonus: the conversion belongs to this occurrence date only. */
      bonusRecurring?: boolean;
      occurrenceDate: string;
      ledgerBucket: "personal" | "business";
      // Ledger row payload
      label: string;
      sourceId: string | null;
      incomeType: string;
      uiIncomeSubtype?: string | null;
      grossAmount: number;
      taxesWithheld: number;
      preTaxDeductions: number;
      fsaDeductions?: Partial<Record<FsaKind, number>>;
      retirement401k: number;
      /** Employer retirement contribution — stored separately from retirement401k. */
      employerRetirementContribution?: number;
      employerMatchEstimated?: boolean;
      employerRetirementReducesPaycheck?: boolean;
      healthcareDeduction: number;
      hsaContribution: number;
      federalWithholding: number;
      stateWithholding: number;
      ssWithholding: number;
      medicareWithholding: number;
      /** Optional — carried through from a detailed planner breakdown. */
      additionalTaxReserve?: number;
      /** Labelled payroll detail of the occurrence (dental, vision, after-tax, retirement classification). */
      payrollDetail?: PayrollDetail | null;
      /** True when `preTaxDeductions` is the planner AGGREGATE (health + HSA + other). */
      hasDetailedBreakdown?: boolean;
      /** Override snapshot: taxesWithheld excludes state; deduct state once. */
      stateSeparate?: boolean;
      /**
       * Existing imported/bank transaction that already represents this deposit.
       * When set, the conversion enriches that row instead of creating a new
       * `account_source = "Planner"` transaction.
       */
      existingTransactionId?: string | null;
      isBonus: boolean;
    }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const orgId = await getUserOrgId();

      // Idempotent: a conversion that still has its ledger record is returned
      // as it is. One that was handed back to the Planner (its ledger record
      // was deleted) or never got a ledger record is REUSED, so the occurrence
      // is never reported as converted while nothing exists in the ledger.
      const existing = await findPlannerConversion(input);
      let reuseConversion: { id: string; status: string; updatedAt: string } | null = null;
      // Another request holds this occurrence: resolve to ITS ledger record.
      const resolveToOtherRequest = async () => {
        const settled = await waitForPlannerConversionDestination(input);
        if (!settled) throw new Error(CONVERSION_BUSY_MESSAGE);
        return { conversionId: settled.id, alreadyExisted: true };
      };
      if (existing) {
        if (await plannerConversionHasDestination(existing)) {
          return { conversionId: existing.id, alreadyExisted: true };
        }
        if (existing.status !== "converted" && existing.status !== "cancelled") {
          throw new Error("This planned income was set aside as a possible duplicate of an existing record. Resolve it in the Income Planner before recording it again.");
        }
        // Claimed moments ago with no ledger record yet → still being recorded.
        if (
          existing.status === "converted" &&
          Math.abs(Date.now() - new Date(existing.updated_at).getTime()) < CONVERSION_CLAIM_IN_PROGRESS_MS
        ) {
          return await resolveToOtherRequest();
        }
        reuseConversion = { id: existing.id, status: existing.status, updatedAt: existing.updated_at };
      }

      // Read fresh closure history before acquiring a conversion slot or writing
      // any ledger row. Reopening never makes earlier closed dates eligible.
      await assertPlannerOccurrenceOpen({ sourceId: input.sourceId, label: input.label, occurrenceDate: input.occurrenceDate });

      // 1. Acquire the conversion slot (insert, or reuse the released one).
      let conversionId: string;
      if (reuseConversion) {
        // Compare-and-swap on the conversion row itself (one per occurrence):
        // the update only succeeds for the request that still sees the row
        // exactly as it was read, so of two overlapping requests one claims it
        // and the other resolves to the first one's ledger record.
        const { data: claimed, error: reuseErr } = await supabase
          .from("planner_conversions")
          .update({
            status: "converted",
            ledger_bucket: input.ledgerBucket,
            income_entry_id: null,
            transaction_id: null,
            needs_review_reason: "Manually converted from planner — please review",
          } as any)
          .eq("id", reuseConversion.id)
          .eq("status", reuseConversion.status)
          .eq("updated_at", reuseConversion.updatedAt)
          .select("id");
        if (reuseErr) throw reuseErr;
        if (!claimed || claimed.length === 0) return await resolveToOtherRequest();
        conversionId = reuseConversion.id;
      } else {
        const { data: conv, error: convErr } = await supabase
          .from("planner_conversions")
          .insert({
            user_id: user.id,
            organization_id: orgId,
            stream_id: input.bonusEventId ? null : input.streamId,
            bonus_event_id: input.bonusEventId ?? null,
            occurrence_date: input.occurrenceDate,
            ledger_bucket: input.ledgerBucket,
            status: "converted",
            needs_review_reason: "Manually converted from planner — please review",
          } as any)
          .select("id")
          .single();
        if (convErr) {
          if ((convErr as any).code === "23505") {
            // Race: someone else just converted it — resolve to their record.
            return await resolveToOtherRequest();
          }
          throw convErr;
        }
        conversionId = (conv as any).id as string;
      }
      // A failed ledger write must not leave the occurrence marked converted.
      const releaseConversion = async () => {
        if (reuseConversion) {
          await supabase
            .from("planner_conversions")
            .update({ status: reuseConversion.status, income_entry_id: null, transaction_id: null } as any)
            .eq("id", conversionId);
        } else {
          await supabase.from("planner_conversions").delete().eq("id", conversionId);
        }
      };

      // CANONICAL occurrence → ledger mapping. Splits the planner's aggregate
      // pre-tax amount into Health Insurance / HSA / Other Pre-Tax exactly once
      // and derives Net Received from the separated fields.
      const ledger = buildOccurrenceLedgerFields({
        grossAmount: input.grossAmount,
        taxesWithheld: input.taxesWithheld,
        retirement401k: input.retirement401k,
        employerRetirementContribution: input.employerRetirementContribution ?? 0,
        employerMatchEstimated: input.employerMatchEstimated,
        employerRetirementReducesPaycheck: input.employerRetirementReducesPaycheck,
        preTaxDeductions: input.preTaxDeductions,
        fsaDeductions: input.fsaDeductions,
        healthcareDeduction: input.healthcareDeduction,
        hsaContribution: input.hsaContribution,
        federalWithholding: input.federalWithholding,
        stateWithholding: input.stateWithholding,
        ssWithholding: input.ssWithholding,
        medicareWithholding: input.medicareWithholding,
        additionalTaxReserve: input.additionalTaxReserve ?? 0,
        hasDetailedBreakdown: input.hasDetailedBreakdown,
        stateSeparate: input.stateSeparate,
        payrollDetail: input.payrollDetail,
      });
      const estimatedTakeHome = ledger.deposited_amount;

      // 2. Create the ledger row
      if (input.ledgerBucket === "personal") {
        const { data: ie, error } = await supabase
          .from("income_entries")
          .insert({
            user_id: user.id,
            organization_id: orgId,
            name: input.label,
            company: input.label,
            source_id: input.sourceId,
            income_type: input.incomeType,
            ui_income_subtype: input.uiIncomeSubtype ?? input.incomeType,
            income_date: input.occurrenceDate,
            ...ledger,
            // Preserve the user's saved-for-taxes amount as "Saved" (distinct from
            // payroll withholding, which counts as "Paid"). The ledger fields already
            // carry this from the planner occurrence's additionalTaxReserve; the
            // explicit assignment guarantees it round-trips to income_entries.
            additional_tax_reserve: ledger.additional_tax_reserve,
            source_bucket: "personal",
            tax_category: "ordinary",
            is_actual: true,
            include_in_tax_estimate: true,
            include_in_cash_flow: false,
            status: "received",
            // Planner estimate: provisional until Confirm Payroll Details.
            needs_review: true,
            notes: plannerRecordNotes(input.isBonus, input.payrollDetail),
            origin_type: "planner_converted",
            origin_planner_conversion_id: conversionId,
          } as any)
          .select("id")
          .single();
        if (error && (error as any).code === "23505") {
          // The database allows one ledger entry per conversion: another
          // request already recorded this occurrence. Adopt its entry.
          const { data: other } = await supabase
            .from("income_entries")
            .select("id")
            .eq("origin_planner_conversion_id", conversionId)
            .eq("status", "received")
            .maybeSingle();
          if (!other) throw new Error(CONVERSION_BUSY_MESSAGE);
          await supabase.from("planner_conversions").update({ income_entry_id: (other as any).id }).eq("id", conversionId);
          return { conversionId, alreadyExisted: true };
        }
        if (error) {
          await releaseConversion();
          throw error;
        }
        const { error: linkErr } = await supabase
          .from("planner_conversions")
          .update({ income_entry_id: (ie as any).id })
          .eq("id", conversionId);
        if (linkErr) {
          // Not verified as saved: undo the paycheck rather than leave it unowned.
          await supabase.from("income_entries").delete().eq("id", (ie as any).id);
          await releaseConversion();
          throw linkErr;
        }
      } else {
        let txId: string;
        // Net Received falls back to the real bank deposit when this occurrence
        // is being converted onto an existing imported transaction.
        let depositedAmount = ledger.deposited_amount;

        if (input.existingTransactionId) {
          // Enrich the real bank transaction — never replace its amount,
          // account_source, or bank metadata with planner values.
          const { data: existingTx, error: exErr } = await supabase
            .from("transactions")
            .update({
              company_type: input.incomeType,
              ...(input.sourceId ? { source_id: input.sourceId } : {}),
              actual_withholding: input.taxesWithheld,
              needs_review: false,
              origin_type: "planner_converted",
              origin_planner_conversion_id: conversionId,
            } as any)
            .eq("id", input.existingTransactionId)
            .select("id, amount")
            .single();
          if (exErr) {
            await releaseConversion();
            throw exErr;
          }
          txId = (existingTx as any).id as string;
          const bankAmount = Math.abs(Number((existingTx as any).amount) || 0);
          if (bankAmount > 0) depositedAmount = bankAmount;
        } else {
          const { data: tx, error } = await supabase
            .from("transactions")
            .insert({
              user_id: user.id,
              organization_id: orgId,
              transaction_date: input.occurrenceDate,
              vendor: input.label,
              amount: input.grossAmount,
              account_source: "Planner",
              category: "Income",
              notes: plannerRecordNotes(input.isBonus, input.payrollDetail),
              entity: input.label || "Unassigned",
              company_type: input.incomeType,
              source_id: input.sourceId,
              transaction_type: "income",
              needs_review: true,
              status: "active",
              actual_withholding: input.taxesWithheld,
              origin_type: "planner_converted",
              origin_planner_conversion_id: conversionId,
            } as any)
            .select("id")
            .single();
          if (error && (error as any).code === "23505") {
            // One ledger payment per conversion: another request recorded it.
            const { data: other } = await supabase
              .from("transactions")
              .select("id")
              .eq("origin_planner_conversion_id", conversionId)
              .eq("status", "active")
              .maybeSingle();
            if (!other) throw new Error(CONVERSION_BUSY_MESSAGE);
            await supabase.from("planner_conversions").update({ transaction_id: (other as any).id }).eq("id", conversionId);
            return { conversionId, alreadyExisted: true };
          }
          if (error) {
            await releaseConversion();
            throw error;
          }
          txId = (tx as any).id as string;
        }

        // One event = one mirror income_entries row. Reuse the row already
        // linked to this transaction instead of inserting a duplicate.
        const mirrorFields = {
          name: input.label,
          company: input.label,
          source_id: input.sourceId,
          income_type: input.incomeType,
          ui_income_subtype: input.uiIncomeSubtype ?? input.incomeType,
          income_date: input.occurrenceDate,
          ...ledger,
          deposited_amount: depositedAmount,
          source_bucket: "business",
          tax_category: "ordinary",
          is_actual: true,
          include_in_tax_estimate: true,
          include_in_cash_flow: false,
          status: "received",
          linked_transaction_id: txId,
          origin_type: "planner_converted",
          origin_planner_conversion_id: conversionId,
        };
        const { error: ieErr } = await upsertBusinessIncomeMirror({
          txId,
          userId: user.id,
          organizationId: orgId,
          fields: mirrorFields,
          notes: plannerRecordNotes(input.isBonus, input.payrollDetail),
        });
        if (ieErr) {
          console.warn("[planner-convert] business income_entry upsert failed", ieErr);
        }

        await supabase
          .from("planner_conversions")
          .update({ transaction_id: txId })
          .eq("id", conversionId);
      }
      return { conversionId, alreadyExisted: false };
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["planner_conversions"] }); qc.invalidateQueries({ queryKey: ["planner_conversions_full"] });
      qc.invalidateQueries({ queryKey: ["income_entries"] });
      qc.invalidateQueries({ queryKey: ["personal_income_entries"] });
      qc.invalidateQueries({ queryKey: ["transactions"] });
      qc.invalidateQueries({ queryKey: ["match-groups"] });
      qc.invalidateQueries({ queryKey: ["transaction-links"] });
      qc.invalidateQueries({ queryKey: ["tax_estimate"] });
      qc.invalidateQueries({ queryKey: ["dashboard_summary"] });
      if (res?.alreadyExisted) toast.info("This planned income is already recorded in your ledger.");
      else toast.success("Converted to ledger");
    },

    onError: (e: Error) => toast.error(e.message),
  });
}

export function useAddStream() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (stream: Partial<ProjectedIncomeStream>) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const orgId = await getUserOrgId();
      const { error } = await supabase.from("projected_income_streams").insert(
        buildProjectedIncomeStreamInsert(stream, user.id, orgId) as any,
      );
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["projected_income_streams"] });
      toast.success("Projected income stream created");
    },
    onError: (e) => toast.error(e.message),
  });
}

export function useUpdateStream() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...updates }: Partial<ProjectedIncomeStream> & { id: string }) => {
      const { error } = await supabase
        .from("projected_income_streams")
        .update(updates)
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["projected_income_streams"] });
      toast.success("Income stream updated");
    },
    onError: (e) => toast.error(e.message),
  });
}

/**
 * Change pay or deductions FROM A DATE without touching earlier paychecks.
 * The existing schedule ends the day before and a successor schedule for the
 * same company starts on the next pay date (see annualEmploymentPlan.ts).
 * Single-paycheck edits on later dates follow the successor when the pay
 * dates are unchanged. Recorded income is never modified.
 */
export function useChangeStreamFromDate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      stream: ProjectedIncomeStream;
      effectiveDate: string;
      /** Full successor values (same shape the edit form saves). */
      next: Partial<ProjectedIncomeStream>;
    }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      // Fresh read: a change may never start on or before a recorded paycheck.
      const { data: recorded, error: recordedError } = await supabase
        .from("planner_conversions")
        .select("occurrence_date")
        .eq("stream_id", input.stream.id)
        .eq("status", "converted")
        .is("bonus_event_id", null)
        .order("occurrence_date", { ascending: false })
        .limit(1);
      if (recordedError) throw recordedError;
      const plan = planCompensationChange({
        stream: input.stream,
        effectiveDate: input.effectiveDate,
        nextSchedule: { pay_frequency: input.next.pay_frequency ?? input.stream.pay_frequency, custom_interval_days: input.next.custom_interval_days ?? null },
        lastRecordedDate: recorded?.[0]?.occurrence_date ?? null,
      });
      if (plan.ok === false) throw new Error(plan.reason);
      const orgId = await getUserOrgId();
      const { data: created, error: insertError } = await supabase
        .from("projected_income_streams")
        .insert(buildProjectedIncomeStreamInsert(
          { ...input.next, start_date: plan.successorStartDate, end_date: input.next.end_date && input.next.end_date >= plan.successorStartDate ? input.next.end_date : null },
          user.id, orgId,
        ) as any)
        .select("id")
        .single();
      if (insertError) throw insertError;
      const { data: ended, error: endError } = await supabase
        .from("projected_income_streams")
        .update({ end_date: plan.endExisting.end_date })
        .eq("id", input.stream.id)
        .select("id");
      if (endError || !ended?.length) {
        // Never leave both schedules paying on the same dates.
        await supabase.from("projected_income_streams").delete().eq("id", created.id);
        throw endError ?? new Error("The existing income could not be updated. Nothing was changed.");
      }
      if (plan.sameCadence) {
        const { error: moveError } = await supabase
          .from("projected_income_overrides")
          .update({ stream_id: created.id })
          .eq("stream_id", input.stream.id)
          .gte("override_date", plan.successorStartDate);
        if (moveError) throw new Error("The change was saved, but edits to single later paychecks could not be carried over. Please review them in the Planner.");
      }
      return plan;
    },
    onSuccess: () => {
      for (const key of PLANNER_CLEANUP_INVALIDATION_KEYS) qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ["projected_income_streams"] });
      toast.success("Change saved. Earlier paychecks were not changed.");
    },
    onError: (e) => {
      qc.invalidateQueries({ queryKey: ["projected_income_streams"] });
      toast.error(e.message);
    },
  });
}

/**
 * "Stop future income" for a recurring stream (and plain delete for a stream
 * that has no history yet).
 *
 * Planner controls the forecast; the ledger owns history. This mutation NEVER
 * deletes income_entries or transactions. If the stream already has past
 * occurrences we truncate it (end_date = yesterday) so January–July style
 * history keeps rendering, and only remove today/future planned items
 * (future bonus events and future overrides). If the stream starts today or
 * later there is no history to preserve, so it is hard-deleted.
 */
export function useDeleteStream() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const today = getTodayLocalDateString();
      const { data: stream, error: streamError } = await supabase
        .from("projected_income_streams")
        .select("id, start_date")
        .eq("id", id)
        .maybeSingle();
      if (streamError) throw streamError;
      if (!stream) throw new Error("Income stream not found");

      const startsInFuture = (stream as any).start_date >= today;
      const { data: conversions, error: conversionError } = await supabase
        .from("planner_conversions")
        .select("occurrence_date, bonus_event_id")
        .eq("stream_id", id)
        .eq("status", "converted");
      if (conversionError) throw conversionError;

      // A future/one-time stream may already have been manually converted.
      // Hard-deleting its parent would erase or orphan that Planner history.
      if (startsInFuture && (conversions || []).length > 0) {
        throw new Error("Converted income can only be changed from its ledger.");
      }

      if (startsInFuture) {
        const { error } = await supabase
          .from("projected_income_streams")
          .delete()
          .eq("id", id);
        if (error) throw error;
        return { mode: "deleted" as const };
      }

      // Truncate: stop generating occurrences from today onward.
      const yesterday = format(addDays(parseISO(today), -1), "yyyy-MM-dd");
      const { error: updErr } = await supabase
        .from("projected_income_streams")
        .update({ end_date: yesterday })
        .eq("id", id);
      if (updErr) throw updErr;

      // Keep converted future rows too: they are historical linkage even when
      // their occurrence date has not arrived yet. Only unconverted forecast
      // extras may be removed by the Planner.
      const convertedDates = new Set((conversions || []).map((c: any) => c.occurrence_date));
      const convertedBonusIds = new Set(
        (conversions || []).map((c: any) => c.bonus_event_id).filter(Boolean),
      );

      const { data: futureBonuses, error: bonusReadError } = await supabase
        .from("projected_bonus_events")
        .select("id")
        .eq("stream_id", id)
        .gte("scheduled_date", today);
      if (bonusReadError) throw bonusReadError;
      const removableBonusIds = (futureBonuses || [])
        .map((b: any) => b.id)
        .filter((bonusId: string) => !convertedBonusIds.has(bonusId));
      if (removableBonusIds.length > 0) {
        const { error } = await supabase.from("projected_bonus_events").delete().in("id", removableBonusIds);
        if (error) throw error;
      }

      const { data: futureOverrides, error: overrideReadError } = await supabase
        .from("projected_income_overrides")
        .select("id, override_date")
        .eq("stream_id", id)
        .gte("override_date", today);
      if (overrideReadError) throw overrideReadError;
      const removableOverrideIds = (futureOverrides || [])
        .filter((o: any) => !convertedDates.has(o.override_date))
        .map((o: any) => o.id);
      if (removableOverrideIds.length > 0) {
        const { error } = await supabase.from("projected_income_overrides").delete().in("id", removableOverrideIds);
        if (error) throw error;
      }

      return { mode: "stopped" as const };
    },
    onSuccess: (res) => {
      for (const key of PLANNER_CLEANUP_INVALIDATION_KEYS) {
        qc.invalidateQueries({ queryKey: key });
      }
      toast.success(
        res?.mode === "stopped"
          ? "Future income stopped. Past income and ledger transactions were not changed."
          : "Planned income deleted",
      );
    },
    onError: (e) => toast.error(e.message),
  });
}


export function useAddBonus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (bonus: Partial<ProjectedBonusEvent> & { stream_id: string }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const orgId = await getUserOrgId();
      const { error } = await supabase.from("projected_bonus_events").insert({
        stream_id: bonus.stream_id,
        user_id: user.id,
        organization_id: orgId,
        name: bonus.name || "",
        amount: bonus.amount || 0,
        taxes_withheld: bonus.taxes_withheld || 0,
        frequency: bonus.frequency || "one-time",
        scheduled_date: bonus.scheduled_date || new Date().toISOString().split("T")[0],
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["projected_bonus_events"] });
      toast.success("Bonus event added");
    },
    onError: (e) => toast.error(e.message),
  });
}

export function useDeleteBonus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data: bonus, error: readError } = await supabase
        .from("projected_bonus_events")
        .select("scheduled_date")
        .eq("id", id)
        .maybeSingle();
      if (readError) throw readError;
      if (!bonus) throw new Error("This bonus no longer exists.");
      // A bonus is historical only while a ledger record made from it still
      // exists. One whose ledger record was deleted (or never saved) has
      // nothing to be changed "from its ledger", so it can be removed here.
      const { data: conversions, error: conversionError } = await supabase
        .from("planner_conversions")
        .select("id, status, income_entry_id, transaction_id")
        .eq("bonus_event_id", id);
      if (conversionError) throw conversionError;
      for (const c of (conversions || []) as any[]) {
        if (await plannerConversionHasDestination(c)) {
          throw new Error("Converted income can only be deleted from its ledger.");
        }
      }
      // No ledger record exists; leftover conversion bookkeeping is removed with it.
      const { error } = await supabase
        .from("projected_bonus_events")
        .delete()
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      for (const key of PLANNER_CLEANUP_INVALIDATION_KEYS) {
        qc.invalidateQueries({ queryKey: key });
      }
      toast.success("Bonus event deleted");
    },
    onError: (e) => toast.error(e.message),
  });
}

export function useUpdateBonus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: {
      id: string;
      name?: string;
      amount?: number;
      taxes_withheld?: number;
      scheduled_date?: string;
      frequency?: string;
    }) => {
      const { id, ...patch } = args;
      const { error } = await supabase
        .from("projected_bonus_events")
        .update(patch)
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["projected_bonus_events"] });
      toast.success("Bonus updated");
    },
    onError: (e) => toast.error(e.message),
  });
}

/* ─── Override Mutations ─── */
export function useAddOverride() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (override: {
      stream_id: string;
      override_date: string;
      action: "skip" | "modify";
      paycheck_amount?: number;
      taxes_withheld?: number;
      retirement_401k?: number;
      employer_retirement_contribution?: number;
      pre_tax_deductions?: number;
      notes?: string;
      new_date?: string | null;
      // Optional detailed breakdown (same field definitions as the Personal
      // Income ledger). Only persisted when the user expands the breakdown.
      federal_withholding?: number;
      state_withholding?: number;
      ss_withholding?: number;
      medicare_withholding?: number;
      healthcare_deduction?: number;
      hsa_contribution?: number;
      additional_tax_reserve?: number;
      has_detailed_breakdown?: boolean;
    }) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const orgId = await getUserOrgId();
      const { error } = await supabase.from("projected_income_overrides").insert({
        stream_id: override.stream_id,
        user_id: user.id,
        organization_id: orgId,
        override_date: override.override_date,
        action: override.action,
        paycheck_amount: override.paycheck_amount ?? 0,
        taxes_withheld: override.taxes_withheld ?? 0,
        retirement_401k: override.retirement_401k ?? 0,
        employer_retirement_contribution: override.employer_retirement_contribution ?? 0,
        pre_tax_deductions: override.pre_tax_deductions ?? 0,
        federal_withholding: override.federal_withholding ?? 0,
        state_withholding: override.state_withholding ?? 0,
        ss_withholding: override.ss_withholding ?? 0,
        medicare_withholding: override.medicare_withholding ?? 0,
        healthcare_deduction: override.healthcare_deduction ?? 0,
        hsa_contribution: override.hsa_contribution ?? 0,
        additional_tax_reserve: override.additional_tax_reserve ?? 0,
        has_detailed_breakdown: override.has_detailed_breakdown ?? false,
        notes: override.notes || "",
        new_date: override.new_date ?? null,
      } as any);
      if (error) throw error;

      // Skipping a planned occurrence is a forecast change only — any ledger
      // row already converted from it is historical actual data and is kept.
    },
    onSuccess: () => {
      for (const key of PLANNER_CLEANUP_INVALIDATION_KEYS) {
        qc.invalidateQueries({ queryKey: key });
      }
      toast.success("Override saved");
    },
    onError: (e) => toast.error(e.message),
  });
}

export function useUpdateOverride() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...updates }: Partial<ProjectedIncomeOverride> & { id: string }) => {
      const { error } = await supabase
        .from("projected_income_overrides")
        .update(updates)
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      for (const key of PLANNER_CLEANUP_INVALIDATION_KEYS) {
        qc.invalidateQueries({ queryKey: key });
      }
      qc.invalidateQueries({ queryKey: ["projected_income_overrides"] });
      toast.success("Override saved");
    },
    onError: (e) => toast.error(e.message),
  });
}


export function useDeleteOverride() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (arg: string | { id: string; silent?: boolean }) => {
      const id = typeof arg === "string" ? arg : arg.id;
      const { error } = await supabase
        .from("projected_income_overrides")
        .delete()
        .eq("id", id);
      if (error) throw error;
      return { silent: typeof arg === "string" ? false : !!arg.silent };
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["projected_income_overrides"] });
      if (!result?.silent) toast.success("Override removed");
    },
    onError: (e) => toast.error(e.message),
  });
}

/* ─── Projection engine ─── */
const getNextDate = nextPayDate;


/**
 * Generate projected paychecks with smart matching against actual income.
 *
 * Instead of simple date filtering, this now:
 * 1. Generates ALL projected paychecks (past and future within the year)
 * 2. Matches each against actual income entries using company+date+amount
 * 3. Tags each paycheck with a matchStatus:
 *    - "matched" — actual income exists for this paycheck
 *    - "past_due" — date has passed with no matching actual income
 *    - "skipped" — user explicitly skipped via override
 *    - "active" — future paycheck, not yet matched
 */
/**
 * A "skip" override created by an explicit user delete removes the occurrence
 * entirely (it must not render as a soft-deleted row). Legacy skips written by
 * the old conversion bridge are still surfaced so converted items stay visible.
 */
function isDeletedSkip(override?: { action: string; notes?: string | null } | null): boolean {
  if (!override || override.action !== "skip") return false;
  return !(override.notes || "").includes("Converted to actual income");
}

/**
 * CANONICAL: resolve the detailed paycheck fields for a single planned
 * occurrence. When the user entered a detailed breakdown on the occurrence
 * override, those values are the source of truth; otherwise the recurring
 * stream's saved values are used. Never sums basic + detailed values, so
 * nothing can be double-counted.
 */
export function resolveOccurrenceDetail(
  stream: Pick<
    ProjectedIncomeStream,
    | "federal_withholding" | "state_withholding" | "ss_withholding" | "medicare_withholding"
    | "healthcare_deduction" | "hsa_contribution" | "additional_tax_reserve"
  > & { taxes_withheld?: number | null },
  override?: Partial<ProjectedIncomeOverride> | null,
) {
  const detailed = !!override && override.action === "modify" && !!override.has_detailed_breakdown;
  // A saved single-paycheck override is a complete snapshot: its components
  // never mix with (newer) parent-stream components.
  // Legacy overrides saved before snapshots (no components at all) still inherit.
  const snapshot = !!override && override.action === "modify" && (detailed || [
    override.federal_withholding, override.state_withholding, override.ss_withholding,
    override.medicare_withholding, override.healthcare_deduction, override.hsa_contribution,
    override.additional_tax_reserve,
  ].some((v) => Number(v || 0) > 0));
  const pick = (o?: number | null, s?: number | null) => Number((snapshot ? o : s) || 0);
  const modified = !!override && override.action === "modify";
  const wpick = (o?: number | null, s?: number | null) => Number((modified ? o : s) || 0);
  // Tax (federal + SS + Medicare) and whether state is deducted separately.
  // Edited occurrences own their total; unedited ones use the canonical split.
  const tax = modified
    ? splitOverrideTax(override!)
    : splitStreamTax(stream);
  return {
    hasDetailedBreakdown: detailed,
    isSnapshot: snapshot,
    taxesWithheld: tax.taxesWithheld,
    stateSeparate: tax.stateSeparate,
    // Withholding classifications come only from the edited occurrence: an
    // aggregate-only override keeps its total unclassified (components 0),
    // never inheriting parent-stream federal/state/SS/Medicare splits.
    federalWithholding: wpick(override?.federal_withholding, stream.federal_withholding),
    stateWithholding: wpick(override?.state_withholding, stream.state_withholding),
    ssWithholding: wpick(override?.ss_withholding, stream.ss_withholding),
    medicareWithholding: wpick(override?.medicare_withholding, stream.medicare_withholding),
    healthcareDeduction: pick(override?.healthcare_deduction, stream.healthcare_deduction),
    hsaContribution: pick(override?.hsa_contribution, stream.hsa_contribution),
    additionalTaxReserve: pick(override?.additional_tax_reserve, stream.additional_tax_reserve),
  };
}



/**
 * Occurrence-level ledger fields for a generated paycheck. Values come from the
 * occurrence override when it has a detailed breakdown, otherwise from the
 * recurring stream — never a mix, never summed.
 */
export function occurrenceDetailFields(
  stream: Parameters<typeof resolveOccurrenceDetail>[0],
  override?: Partial<ProjectedIncomeOverride> | null,
) {
  const d = resolveOccurrenceDetail(stream, override);
  return {
    healthcareDeduction: d.healthcareDeduction,
    hsaContribution: d.hsaContribution,
    federalWithholding: d.federalWithholding,
    stateWithholding: d.stateWithholding,
    ssWithholding: d.ssWithholding,
    medicareWithholding: d.medicareWithholding,
    additionalTaxReserve: d.additionalTaxReserve,
    hasDetailedBreakdown: d.hasDetailedBreakdown,
    taxesWithheld: d.taxesWithheld,
    stateSeparate: d.stateSeparate,
    // Modified occurrences own their employer amount; otherwise use the stream default.
    employerRetirementContribution:
      override?.action === "modify"
        ? Number(override.employer_retirement_contribution ?? 0) || 0
        : Number((stream as any)?.employer_retirement_contribution ?? 0) || 0,
  };
}

/**
 * Resolve each stream's company "Employer retirement contribution reduces my
 * paycheck" setting. Cash-flow only — never affects tax deductions.
 */
export function employerRetirementReducesByStream(
  streams: Array<Pick<ProjectedIncomeStream, "id" | "source_id">>,
  companies: Array<{ id: string; companyType?: string | null; advancedFieldVisibility?: Record<string, boolean> | null }>,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const s of streams) {
    const c = s.source_id ? companies.find((x) => x.id === s.source_id) : undefined;
    out[s.id] = c?.companyType
      ? resolveEmployerPaycheckReduction(normalizeFilingType(c.companyType), c.advancedFieldVisibility).retirement
      : false;
  }
  return out;
}

/**
 * Planner occurrences for ONE tax year, decided by each occurrence's FINAL
 * date (after any date override). Shared by the annual liability forecast and
 * the W-4 calculation so both read the same set:
 *  - a paycheck moved out of the year (e.g. December → January) is dropped;
 *  - a paycheck moved INTO the year from an adjacent year is included once;
 *  - converted/matched occurrences keep their status, so actual paycheck
 *    history is never duplicated.
 */
export function generateYearScopedProjectedPaychecks(
  ...args: ProjectedPaycheckArgs
): ProjectedPaycheck[] {
  const rawArgs = args.slice(0, 11) as Parameters<typeof generateRawProjectedPaychecks>;
  const year = rawArgs[10] ?? new Date().getFullYear();
  const yearOf = (d: unknown) => Number(String(d || "").slice(0, 4));
  const scoped = generateRawProjectedPaychecks(...rawArgs).filter((p) => yearOf(p.date) === year);
  // Only adjacent years that actually hold an occurrence moved into this year.
  const sourceYears = new Set<number>();
  for (const o of rawArgs[3] || []) {
    if (o.action !== "modify" || !o.new_date) continue;
    const from = yearOf(o.override_date);
    if (yearOf(o.new_date) === year && from !== year && Number.isFinite(from)) sourceYears.add(from);
  }
  for (const from of sourceYears) {
    const adjacentArgs = [...rawArgs] as Parameters<typeof generateRawProjectedPaychecks>;
    adjacentArgs[10] = from;
    for (const p of generateRawProjectedPaychecks(...adjacentArgs)) {
      if (p.type === "paycheck" && p.isModified && !p.isSkipped && yearOf(p.date) === year) scoped.push(p);
    }
  }
  // Priced once, after the year's final set is known, so a paycheck moved in
  // from another year joins this year's employer wage count.
  return applyPlannedPayrollTax(scoped.sort((a, b) => a.date.localeCompare(b.date)), rawArgs[0], rawArgs[2], args[11], args[12]);
}

type ProjectedPaycheckArgs = [
  ...raw: Parameters<typeof generateRawProjectedPaychecks>,
  /** streamId → the employer's health premium is a pre-tax payroll benefit (see healthcarePretaxByStream). */
  healthcarePretaxStreams?: Record<string, boolean>,
  /** Saved companies: resolve an employer by name and who works there (You / Spouse). */
  payrollCompanies?: ReadonlyArray<PlannerPayrollCompany>,
];

export interface PlannerPayrollCompany {
  id: string;
  name?: string | null;
  employeeRole?: string | null;
  employee_role?: string | null;
  /** Company settings; carries elections that start with a tax year. */
  advancedFieldVisibility?: unknown;
  advanced_field_visibility?: unknown;
  electionBase?: { employeeRole: unknown } | null;
}

/** Who works each job in one calendar year (an election approved for a later year does not reach back). */
export function payrollCompaniesForYear(companies: ReadonlyArray<PlannerPayrollCompany>, year: number): ReadonlyArray<PlannerPayrollCompany> {
  let changed = false;
  const next = companies.map((c) => {
    const meta = c.advancedFieldVisibility ?? c.advanced_field_visibility;
    const saved = c.electionBase ? c.electionBase.employeeRole : c.employeeRole ?? c.employee_role;
    const role = resolveElectionRole(meta, saved, year);
    if (role === (c.employeeRole ?? c.employee_role ?? null)) return c;
    changed = true;
    return { ...c, employeeRole: role, employee_role: role };
  });
  return changed ? next : companies;
}

/**
 * Employer + taxpayer identity for the payroll walk, built once from the
 * schedules and saved companies. Recorded paychecks and planned occurrences
 * resolve through the same rules, so wages always land on one accumulator:
 * employer × person (the calendar year is the walk).
 */
export function buildPlannerPayrollIdentity(
  streams: ReadonlyArray<Pick<ProjectedIncomeStream, "id" | "source_id" | "company"> & { ui_income_subtype?: string | null }>,
  companies: ReadonlyArray<PlannerPayrollCompany> = [],
) {
  const identity = buildPayrollEmployerIdentity([
    ...companies.map((c) => ({ id: c.id, name: c.name, role: c.employeeRole ?? c.employee_role })),
    ...streams.map((s) => ({ id: s.source_id, name: s.company })),
  ]);
  const describe = (sourceId: unknown, name: unknown, subtype: unknown) => {
    const employerId = identity.employerId(sourceId, name);
    const taxpayer = resolvePayrollTaxpayer(identity.role(employerId), subtype);
    return { employerId, taxpayer };
  };
  const taxpayersByEmployer = new Map<string, Set<PayrollTaxpayer>>();
  for (const s of streams) {
    const d = describe(s.source_id, s.company, s.ui_income_subtype);
    if (!taxpayersByEmployer.has(d.employerId)) taxpayersByEmployer.set(d.employerId, new Set());
    taxpayersByEmployer.get(d.employerId)!.add(d.taxpayer);
  }
  return {
    /** Accumulator key of a planned occurrence. */
    keyForStream(stream: { source_id?: string | null; company?: string | null; ui_income_subtype?: string | null } | undefined, fallbackSourceId?: unknown, fallbackName?: unknown): string {
      const d = describe(stream?.source_id ?? fallbackSourceId, stream?.company ?? fallbackName, stream?.ui_income_subtype);
      return payrollAccumulatorKey(d.employerId, d.taxpayer);
    },
    /** Accumulator key of a recorded paycheck. */
    keyForEntry(entry: { source_id?: string | null; company?: string | null; ui_income_subtype?: string | null; income_type?: string | null }): { key: string; employerId: string } {
      const employerId = identity.employerId(entry.source_id, entry.company);
      const role = identity.role(employerId);
      const planned = taxpayersByEmployer.get(employerId);
      const taxpayer: PayrollTaxpayer = role === "primary" || role === "spouse"
        ? role
        // No saved role: the only person planned at this employer, else the record's own type.
        : planned && planned.size === 1
          ? [...planned][0]
          : resolvePayrollTaxpayer(null, entry.ui_income_subtype ?? entry.income_type);
      return { key: payrollAccumulatorKey(employerId, taxpayer), employerId };
    },
  };
}

/** Accumulator key from an id or name alone (primary taxpayer). Prefer `buildPlannerPayrollIdentity`. */
export function plannerEmployerKey(sourceId: unknown, name: unknown): string {
  return String(sourceId || `name::${String(name || "unknown").trim().toLowerCase()}`);
}

/** streamId → whether the W-2 employer's health premium reduces Social Security / Medicare wages. */
export function healthcarePretaxByStream(
  streams: Array<Pick<ProjectedIncomeStream, "id" | "source_id">>,
  companies: Array<{ id: string; companyType?: string | null; advancedFieldVisibility?: unknown }>,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const s of streams) {
    const c = s.source_id ? companies.find((x) => x.id === s.source_id) : undefined;
    if (c?.companyType && resolveHealthcarePretaxPayroll(normalizeFilingType(c.companyType), c.advancedFieldVisibility as any)) out[s.id] = true;
  }
  return out;
}

/**
 * Recorded W-2 wages and Social Security for one calendar year, per employer
 * and taxpayer, so each accumulator continues from what was actually paid.
 * Every schedule of the same person at the same employer shares it; a spouse
 * at the same employer has their own.
 */
export function plannedPayrollBaselines(
  incomeEntries: ReadonlyArray<MatchableIncomeEntry> | undefined,
  streams: ReadonlyArray<Pick<ProjectedIncomeStream, "id" | "source_id" | "company"> & { ui_income_subtype?: string | null }>,
  year: number,
  healthcarePretaxStreams: Record<string, boolean> = {},
  companies: ReadonlyArray<PlannerPayrollCompany> = [],
): PayrollWalkEmployer[] {
  const identity = buildPlannerPayrollIdentity(streams, payrollCompaniesForYear(companies, year));
  const pretaxSources = new Set(streams.filter((s) => s.source_id && healthcarePretaxStreams[s.id]).map((s) => s.source_id as string));
  const out = new Map<string, PayrollWalkEmployer>();
  for (const e of incomeEntries ?? []) {
    const row = e as any;
    if (!String(e.income_date || "").startsWith(`${year}-`)) continue;
    if (classifyStreamType(e.income_type) !== "w2" || row.source_bucket === "business" || row.is_actual === false) continue;
    // Older records saved without a company link still belong to the one known employer of that name.
    const { key, employerId } = identity.keyForEntry(row);
    const b = out.get(key) ?? { key, actualWages: 0, actualSocialSecurityWithheld: 0 };
    const gross = Math.max(0, Number(e.paycheck_amount) || 0);
    b.actualWages! += Math.max(0, gross - paycheckSection125(row, pretaxSources.has(employerId)));
    b.actualSocialSecurityWithheld! += Math.max(0, Number(e.ss_withholding) || 0);
    out.set(key, b);
  }
  return [...out.values()];
}

/**
 * CANONICAL payroll tax for planned W-2 occurrences. Every path that shows or
 * records a planned paycheck reads the result of this one pass: the Planner,
 * the annual preview, manual and in-app conversion and the shared forecasts
 * (the scheduled job runs the same walk from `_shared/payrollTaxCore.ts`).
 *
 * Each employer is walked in pay-date order for the occurrence's own calendar
 * year, starting from its recorded wages. Only occurrences not yet represented
 * by a recorded paycheck (planned or overdue) are walked, so wages are never
 * counted twice. Amounts entered for a single paycheck, bonuses and
 * unclassified totals are kept exactly. Nothing is saved.
 */
export function applyPlannedPayrollTax(
  paychecks: ProjectedPaycheck[],
  streams: ReadonlyArray<ProjectedIncomeStream>,
  incomeEntries?: ReadonlyArray<MatchableIncomeEntry>,
  healthcarePretaxStreams: Record<string, boolean> = {},
  companies: ReadonlyArray<PlannerPayrollCompany> = [],
): ProjectedPaycheck[] {
  if (paychecks.some((p) => p.payrollTax)) return paychecks;
  const streamById = new Map(streams.map((s) => [s.id, s] as const));
  const cents = (x: number) => Math.round(x * 100) / 100;
  const num = (v: unknown) => Number(v) || 0;
  const byYear = new Map<number, number[]>();
  paychecks.forEach((p, i) => {
    if (p.isSkipped || (p.matchStatus !== "active" && p.matchStatus !== "past_due")) return;
    if (classifyStreamType(streamById.get(p.streamId)?.company_type ?? p.streamCompanyType) !== "w2") return;
    const year = Number(p.date.slice(0, 4));
    if (!byYear.has(year)) byYear.set(year, []);
    byYear.get(year)!.push(i);
  });
  if (byYear.size === 0) return paychecks;

  const out = [...paychecks];
  for (const [year, indexes] of byYear) {
    // A year without published rules is left on its saved amounts, never substituted.
    const wageBase = socialSecurityWageBaseFor(year);
    if (!wageBase) continue;
    // Employer and person for this calendar year.
    const identity = buildPlannerPayrollIdentity(streams, payrollCompaniesForYear(companies, year));
    const walkInput = indexes.map((i) => {
      const p = paychecks[i];
      const stream = streamById.get(p.streamId);
      // Bonuses and totals without a Social Security / Medicare split are the
      // user's own amounts. On an edited paycheck each of the two is fixed
      // only when it was typed in; one left on the calculated amount still
      // follows the employer's limits at its (possibly moved) pay date.
      const ownAmounts = p.type === "bonus" || !p.stateSeparate;
      // A copied one-time paycheck carries the source's manual/automatic
      // treatment in the same notes markers used by single-paycheck edits.
      // A recurring schedule can carry the same markers (Annual Setup: an amount entered for every paycheck).
      const copiedTreatment = hasPayrollTreatmentNotes(stream?.notes);
      const edited = !!p.isModified || !!p.hasDetailedBreakdown || copiedTreatment;
      const fixedSocialSecurity = ownAmounts || (edited && !p.payrollTaxAutomatic && !p.payrollSocialSecurityAutomatic);
      const fixedMedicare = ownAmounts || (edited && !p.payrollTaxAutomatic && !p.payrollMedicareAutomatic);
      const otherPreTax = p.hasDetailedBreakdown
        ? deriveOtherPreTax(p.preTaxDeductions, p.healthcareDeduction, p.hsaContribution)
        : num(p.preTaxDeductions);
      return {
        id: String(i),
        date: p.date,
        employerKey: identity.keyForStream(stream, p.streamSourceId, p.label),
        ficaWages: occurrenceFicaWages({
          gross: num(p.grossAmount), otherPreTax, fsaTotal: fsaTotal(p.fsaDeductions ?? {}) + section125Detail(p.payrollDetail),
          hsa: num(p.hsaContribution), healthcare: num(p.healthcareDeduction),
          healthcarePretax: !!healthcarePretaxStreams[p.streamId],
        }),
        ...plannedSavedPayrollAmounts({
          socialSecurity: p.ssWithholding, medicare: p.medicareWithholding, fixedSocialSecurity, fixedMedicare,
          automatic: { socialSecurity: !!p.payrollTaxAutomatic || !!p.payrollSocialSecurityAutomatic, medicare: !!p.payrollTaxAutomatic || !!p.payrollMedicareAutomatic },
        }),
        fixed: fixedSocialSecurity && fixedMedicare,
        fixedSocialSecurity,
        fixedMedicare,
      };
    });
    const walk = walkPayrollTax({
      wageBase,
      employers: plannedPayrollBaselines(incomeEntries, streams as any, year, healthcarePretaxStreams, companies),
      paychecks: walkInput,
    });
    const inputById = new Map(walkInput.map((w) => [w.id, w] as const));
    for (const row of walk.paychecks) {
      const i = Number(row.id);
      const p = paychecks[i];
      const w = inputById.get(row.id!)!;
      // `null` = calculated with nothing saved: the whole amount comes off take-home pay once, here.
      const savedSocialSecurity = w.savedSocialSecurity ?? 0, savedMedicare = w.savedMedicare ?? 0;
      const socialSecurity = w.fixedSocialSecurity ? savedSocialSecurity : row.socialSecurity;
      const medicare = w.fixedMedicare ? savedMedicare : cents(row.medicare + row.additionalMedicare);
      const change = cents((socialSecurity - savedSocialSecurity) + (medicare - savedMedicare));
      out[i] = {
        ...p,
        ssWithholding: socialSecurity,
        medicareWithholding: medicare,
        taxesWithheld: cents(num(p.taxesWithheld) + change),
        netAmount: Math.max(0, cents(num(p.netAmount) - change)),
        payrollTax: {
          employerKey: w.employerKey,
          ficaWages: w.ficaWages,
          savedSocialSecurity,
          savedMedicare,
          socialSecurityCalculated: w.savedSocialSecurity == null,
          medicareCalculated: w.savedMedicare == null,
          fixed: w.fixed,
          socialSecurityFixed: w.fixedSocialSecurity,
          medicareFixed: w.fixedMedicare,
          socialSecurityCeilingApplied: !w.fixedSocialSecurity && (w.savedSocialSecurity == null ? row.socialSecurityCeilingReached : socialSecurity < savedSocialSecurity),
          additionalMedicare: w.fixedMedicare ? 0 : row.additionalMedicare,
        },
      };
    }
  }
  return out;
}

export function generateProjectedPaychecks(...args: ProjectedPaycheckArgs): ProjectedPaycheck[] {
  const rawArgs = args.slice(0, 11) as Parameters<typeof generateRawProjectedPaychecks>;
  return applyPlannedPayrollTax(generateRawProjectedPaychecks(...rawArgs), rawArgs[0], rawArgs[2], args[11], args[12]);
}

function generateRawProjectedPaychecks(
  streams: ProjectedIncomeStream[],
  bonuses: ProjectedBonusEvent[],
  incomeEntries?: MatchableIncomeEntry[],
  overrides?: ProjectedIncomeOverride[],
  plannerConversions?: PlannerConversionRef[],
  businessTransactions?: MatchableBusinessTransaction[],
  /** streamId → company "Employer retirement reduces my paycheck" (net cash only). */
  employerRetirementReducesByStream?: Record<string, boolean>,
  /** Company closure periods. Occurrences dated inside a closed period are dropped
   *  unless already converted (history is preserved; nothing is backfilled). */
  closure?: ClosureLookup | null,
  /** streamId → W-2 per-paycheck employer match formula (see employerMatchFormulaByStream). */
  employerMatchFormulas?: Record<string, EmployerContributionFormula>,
  /** streamId → W-2 employer FSA settings (see fsaConfigsByStream). */
  fsaConfigs?: Record<string, FsaConfigs>,
  /** Calendar year to project. Omitted = the year of today (unchanged behaviour). */
  windowYear?: number,
): ProjectedPaycheck[] {
  const now = startOfDay(new Date());
  const yearStart = parseISO(`${windowYear ?? now.getFullYear()}-01-01`);
  const yearEnd = endOfYear(yearStart);
  const paychecks: ProjectedPaycheck[] = [];

  // Index overrides by stream_id + date for O(1) lookup
  const overrideMap = new Map<string, ProjectedIncomeOverride>();
  if (overrides) {
    for (const o of overrides) {
      overrideMap.set(`${o.stream_id}:${o.override_date}`, o);
    }
  }

  // Index planner conversions so we can mark occurrences as "converted".
  // Tracks both per-stream/date paycheck conversions and per-bonus-event conversions.
  const convertedKeys = new Set<string>();
  const convertedBonusKeys = new Set<string>();
  const recurringBonusIds = new Set((bonuses || []).filter(isRecurringBonus).map((b) => b.id));
  if (plannerConversions) {
    for (const c of plannerConversions) {
      if (c.status !== "converted") continue;
      if (c.bonus_event_id) convertedBonusKeys.add(bonusConversionKey(c.bonus_event_id, c.occurrence_date, recurringBonusIds.has(c.bonus_event_id)));
      else if (c.stream_id) convertedKeys.add(`${c.stream_id}:${c.occurrence_date}`);
    }
  }

  // Ledger rows already owned by a specific planner occurrence (stable identity).
  const ledgerOwnership = buildLedgerOwnershipIndex(plannerConversions as any, recurringBonusIds);

  // Track which ledger rows have been used for matching (separate sets per bucket)
  const usedEntryIds = new Set<string>();
  const usedTxIds = new Set<string>();

  // Collect all raw paychecks first (without matching)
  const rawPaychecks: Array<{
    date: string;
    grossAmount: number;
    taxesWithheld: number;
    retirement401k: number;
    preTaxDeductions: number;
    healthcareDeduction: number;
    hsaContribution: number;
    federalWithholding: number;
    stateWithholding: number;
    ssWithholding: number;
    medicareWithholding: number;
    additionalTaxReserve: number;
    hasDetailedBreakdown: boolean;
    stateSeparate?: boolean;
    employerRetirementContribution?: number;
    type: "paycheck" | "bonus";
    label: string;
    streamId: string;
    isSkipped: boolean;
    isModified: boolean;
    streamCompanyType?: string;
    streamSourceId?: string | null;
    bonusEventId?: string;
  /** True for a recurring (quarterly) bonus: each occurrence converts on its own. */
  bonusRecurring?: boolean;
  }> = [];

  for (const stream of streams) {
    if (!stream.is_active || !stream.include_in_tax) continue;

    const start = parseISO(stream.start_date);

    // One-time / single
    if (stream.pay_frequency === "single") {
      if (!isAfter(start, yearEnd) && !isBefore(start, yearStart)) {
        const dateStr = format(start, "yyyy-MM-dd");
        const override = overrideMap.get(`${stream.id}:${dateStr}`);
        if (isDeletedSkip(override)) {
          // Explicitly deleted by the user — omit from the planner entirely.
        } else if (override?.action === "skip") {
          rawPaychecks.push({
            date: dateStr, grossAmount: stream.paycheck_amount,
            taxesWithheld: stream.taxes_withheld, retirement401k: stream.retirement_401k,
            preTaxDeductions: stream.pre_tax_deductions,
            ...occurrenceDetailFields(stream, null),
            type: "paycheck", label: stream.company, streamId: stream.id,
            isSkipped: true, isModified: false, streamCompanyType: stream.company_type, streamSourceId: stream.source_id,
          });
        } else {
          const amt = override?.action === "modify" ? override.paycheck_amount : stream.paycheck_amount;
          const tax = override?.action === "modify" ? override.taxes_withheld : stream.taxes_withheld;
          const ret = override?.action === "modify" ? override.retirement_401k : stream.retirement_401k;
          const ded = override?.action === "modify" ? override.pre_tax_deductions : stream.pre_tax_deductions;
          const displayDate = override?.action === "modify" && override.new_date ? override.new_date : dateStr;
          rawPaychecks.push({
            date: displayDate, grossAmount: amt, taxesWithheld: tax, retirement401k: ret, preTaxDeductions: ded,
            ...occurrenceDetailFields(stream, override),

            type: "paycheck", label: stream.company, streamId: stream.id,
            isSkipped: false, isModified: override?.action === "modify", streamCompanyType: stream.company_type, streamSourceId: stream.source_id,
          });
        }
      }
      continue;
    }

    // Irregular / locums / per-diem: no auto-generated recurring paychecks.
    // Future planned paychecks for these streams come only from explicit
    // user-entered overrides (Income Planner) or from manually-entered actual
    // income on the Personal Income page.
    if (stream.pay_frequency === "irregular") {
      for (const [key, override] of overrideMap.entries()) {
        if (!key.startsWith(`${stream.id}:`)) continue;
        if (override.action !== "modify") continue;
        const dateStr = override.new_date || override.override_date;
        const d = parseISO(dateStr);
        if (isAfter(d, yearEnd) || isBefore(d, yearStart)) continue;
        rawPaychecks.push({
          date: dateStr,
          grossAmount: override.paycheck_amount,
          taxesWithheld: override.taxes_withheld,
          retirement401k: override.retirement_401k,
          preTaxDeductions: override.pre_tax_deductions,
          ...occurrenceDetailFields(stream, override),

          type: "paycheck", label: stream.company, streamId: stream.id,
          isSkipped: false, isModified: true,
          streamCompanyType: stream.company_type, streamSourceId: stream.source_id,
        });
      }
      continue;
    }


    // Recurring streams — generate from start of year (or stream start) through year end
    const end = stream.end_date ? parseISO(stream.end_date) : yearEnd;
    const effectiveStart = isBefore(start, yearStart) ? yearStart : start;

    // Find first pay date on or after effectiveStart
    let current = start;
    while (isBefore(current, effectiveStart)) {
      current = getNextDate(current, stream.pay_frequency, stream.custom_interval_days);
    }

    while (!isAfter(current, end) && !isAfter(current, yearEnd)) {
      const dateStr = format(current, "yyyy-MM-dd");
      const override = overrideMap.get(`${stream.id}:${dateStr}`);

      if (isDeletedSkip(override)) {
        // Explicitly deleted by the user — omit from the planner entirely.
      } else if (override?.action === "skip") {
        rawPaychecks.push({
          date: dateStr, grossAmount: stream.paycheck_amount,
          taxesWithheld: stream.taxes_withheld, retirement401k: stream.retirement_401k,
          preTaxDeductions: stream.pre_tax_deductions,
          ...occurrenceDetailFields(stream, null),
          type: "paycheck", label: stream.company, streamId: stream.id,
          isSkipped: true, isModified: false, streamCompanyType: stream.company_type, streamSourceId: stream.source_id,
        });
      } else {
        const amt = override?.action === "modify" ? override.paycheck_amount : stream.paycheck_amount;
        const tax = override?.action === "modify" ? override.taxes_withheld : stream.taxes_withheld;
        const ret = override?.action === "modify" ? override.retirement_401k : stream.retirement_401k;
        const ded = override?.action === "modify" ? override.pre_tax_deductions : stream.pre_tax_deductions;
        const displayDate = override?.action === "modify" && override.new_date ? override.new_date : dateStr;
        rawPaychecks.push({
          date: displayDate, grossAmount: amt, taxesWithheld: tax, retirement401k: ret, preTaxDeductions: ded,
          ...occurrenceDetailFields(stream, override),

          type: "paycheck", label: stream.company, streamId: stream.id,
          isSkipped: false, isModified: override?.action === "modify", streamCompanyType: stream.company_type, streamSourceId: stream.source_id,
        });
      }
      current = getNextDate(current, stream.pay_frequency, stream.custom_interval_days);
    }
  }

  // Bonuses
  for (const bonus of bonuses) {
    const stream = streams.find((s) => s.id === bonus.stream_id);
    if (!stream?.is_active) continue;

    const dates: Date[] = [];
    const baseDate = parseISO(bonus.scheduled_date);

    if (bonus.frequency === "one-time") {
      if (!isAfter(baseDate, yearEnd)) dates.push(baseDate);
    } else if (bonus.frequency === "quarterly") {
      let d = baseDate;
      while (!isAfter(d, yearEnd)) {
        dates.push(d);
        d = addMonths(d, 3);
      }
    } else if (bonus.frequency === "annual") {
      if (!isAfter(baseDate, yearEnd)) dates.push(baseDate);
    }

    for (const d of dates) {
      rawPaychecks.push({
        date: format(d, "yyyy-MM-dd"),
        grossAmount: bonus.amount,
        taxesWithheld: bonus.taxes_withheld,
        retirement401k: 0,
        preTaxDeductions: 0,
        healthcareDeduction: 0,
        hsaContribution: 0,
        federalWithholding: 0,
        stateWithholding: 0,
        ssWithholding: 0,
        medicareWithholding: 0,
        additionalTaxReserve: 0,
        hasDetailedBreakdown: false,
        employerRetirementContribution: 0,
        type: "bonus",
        label: `${bonus.name} (${stream?.company || "Bonus"})`,
        streamId: bonus.stream_id,
        bonusEventId: bonus.id,
        bonusRecurring: isRecurringBonus(bonus),
        isSkipped: false, isModified: false, streamCompanyType: stream?.company_type, streamSourceId: stream?.source_id ?? null,
      });
    }
  }

  // Sort by date for matching priority
  rawPaychecks.sort((a, b) => a.date.localeCompare(b.date));

  // Employer match estimate: only for W-2 paychecks whose occurrence/stream has
  // no explicit employer amount. Recomputed from each occurrence's own gross and
  // employee deferral, so a changed deferral changes the estimate. Flat annual
  // formulas are never spread per paycheck (they are not in this map).
  // Employer FSA deductions: recurring per-paycheck amounts from the W-2
  // employer's FSA settings, only inside their effective dates. They are
  // added to the occurrence's pre-tax total (lowers net pay and taxable
  // wages) and kept as a labeled breakdown. Never saved to records.
  {
    for (const r of rawPaychecks as Array<(typeof rawPaychecks)[number] & { fsaDeductions?: Record<FsaKind, number> }>) {
      if (r.type !== "paycheck" || r.isSkipped || !isW2CompanyType(r.streamCompanyType)) continue;
      const stream = streams.find((s) => s.id === r.streamId);
      const override = overrides?.find((o) => o.stream_id === r.streamId && (o.new_date || o.override_date) === r.date && o.action === "modify");
      Object.assign(r, projectFsa(Number(r.preTaxDeductions) || 0, fsaConfigs?.[r.streamId] ?? {}, r.date, readPlannerFsa(override ? override.notes : stream?.notes)));
    }
  }

  // Labelled payroll detail (dental, vision, after-tax amounts, retirement
  // classification) from the schedule, or from the single-paycheck edit when
  // that edit carries its own. Bonuses have none.
  for (const r of rawPaychecks as Array<(typeof rawPaychecks)[number] & { payrollDetail?: PayrollDetail }>) {
    if (r.type !== "paycheck") continue;
    const stream = streams.find((s) => s.id === r.streamId);
    const override = r.isModified
      ? overrides?.find((o) => o.stream_id === r.streamId && (o.new_date || o.override_date) === r.date && o.action === "modify")
      : undefined;
    const detail = occurrencePayrollDetail(stream?.notes, override?.notes, !!override);
    if (Object.keys(detail).length) r.payrollDetail = detail;
  }

  // Single-paycheck edits and one-time copies that left Social Security /
  // Medicare on calculated amounts keep following the employer's annual limits.
  for (const r of rawPaychecks as Array<(typeof rawPaychecks)[number] & { payrollTaxAutomatic?: boolean; payrollSocialSecurityAutomatic?: boolean; payrollMedicareAutomatic?: boolean }>) {
    if (r.type !== "paycheck") continue;
    const stream = streams.find((s) => s.id === r.streamId);
    const copiedTreatment = !r.isModified && hasPayrollTreatmentNotes(stream?.notes);
    if (!r.isModified && !copiedTreatment) continue;
    const override = r.isModified
      ? overrides?.find((o) => o.stream_id === r.streamId && (o.new_date || o.override_date) === r.date && o.action === "modify")
      : undefined;
    const parts = automaticPayrollParts(r.isModified ? override?.notes : stream?.notes);
    if (parts.socialSecurity && parts.medicare) r.payrollTaxAutomatic = true;
    else if (parts.socialSecurity) r.payrollSocialSecurityAutomatic = true;
    else if (parts.medicare) r.payrollMedicareAutomatic = true;
  }

  if (employerMatchFormulas) {
    for (const r of rawPaychecks as Array<(typeof rawPaychecks)[number] & { employerMatchEstimated?: boolean }>) {
      if (r.type !== "paycheck" || r.isSkipped || (Number(r.employerRetirementContribution) || 0) > 0) continue;
      const stream = streams.find((s) => s.id === r.streamId);
      const override = overrides?.find((o) => o.stream_id === r.streamId && (o.new_date || o.override_date) === r.date && o.action === "modify");
      if (plannerEmployerMode(override ?? stream) === "manual") continue;
      const est = estimatePaycheckEmployerMatch(employerMatchFormulas[r.streamId], Number(r.grossAmount) || 0, Number(r.retirement401k) || 0);
      if (est != null && est > 0) {
        r.employerRetirementContribution = est;
        r.employerMatchEstimated = true;
      }
    }
  }

  // Company closure: drop planned occurrences whose own date is in a closed
  // period. Already-converted occurrences stay (they are history).
  if (closure && closure.periods.length > 0) {
    const streamByIdForClosure = new Map(streams.map((s) => [s.id, s] as const));
    for (let i = rawPaychecks.length - 1; i >= 0; i--) {
      const r = rawPaychecks[i];
      const converted = r.bonusEventId ? convertedBonusKeys.has(bonusConversionKey(r.bonusEventId, r.date, !!r.bonusRecurring)) : convertedKeys.has(`${r.streamId}:${r.date}`);
      if (converted) continue;
      if (isOccurrenceClosed(closure, streamByIdForClosure.get(r.streamId), r.date)) rawPaychecks.splice(i, 1);
    }
  }

  // Now match each paycheck against actual ledger rows. Personal streams match
  // against income_entries; business streams match against transactions
  // (transaction_type='income', status='active').
  const entries = incomeEntries || [];
  const businessTxs = businessTransactions || [];

  for (const raw of rawPaychecks) {
    // Only detailed overrides store health + HSA inside the aggregate.
    // Ordinary streams store those separately; FSA stays inside Other Pre-Tax.
    const otherPreTax = raw.hasDetailedBreakdown
      ? deriveOtherPreTax(raw.preTaxDeductions, raw.healthcareDeduction, raw.hsaContribution)
      : raw.preTaxDeductions;
    const net = raw.grossAmount - raw.taxesWithheld - (raw.stateSeparate ? Number(raw.stateWithholding || 0) : 0) - otherPreTax - raw.healthcareDeduction - raw.hsaContribution
      // Shared funding rule: the occurrence's own methods, else the company setting.
      - retirementCashSplit({
          employee: raw.retirement401k, employer: raw.employerRetirementContribution,
          funding: (raw as { payrollDetail?: PayrollDetail }).payrollDetail?.fund,
          employerReducesByDefault: !!employerRetirementReducesByStream?.[raw.streamId],
        }).fromDeposit
      - postTaxTotal((raw as { payrollDetail?: PayrollDetail }).payrollDetail);

    if (raw.isSkipped) {
      paychecks.push({ ...raw, netAmount: 0, matchStatus: "skipped" });
      continue;
    }

    // Auto-converted by the planner → ledger bridge: tag as "converted".
    const isBonusConverted = raw.bonusEventId && convertedBonusKeys.has(bonusConversionKey(raw.bonusEventId, raw.date, !!raw.bonusRecurring));
    const isPaycheckConverted = !raw.bonusEventId && convertedKeys.has(`${raw.streamId}:${raw.date}`);
    if (isBonusConverted || isPaycheckConverted) {
      paychecks.push({ ...raw, netAmount: Math.max(0, net), matchStatus: "converted" });
      continue;
    }

    const bucket = isBusinessIncomeType(raw.streamCompanyType) ? "business" : "personal";

    if (bucket === "business") {
      const m = findMatchingBusinessTransaction(
        { date: raw.date, grossAmount: raw.grossAmount, label: raw.label, streamSourceId: raw.streamSourceId, streamCompanyType: raw.streamCompanyType, streamId: raw.streamId, bonusEventId: raw.bonusEventId ?? null, bonusRecurring: raw.bonusRecurring },
        businessTxs,
        usedTxIds,
        ledgerOwnership,
      );
      if (m) {
        usedTxIds.add(m.tx.id);
        const hasStoredLink =
          m.tx.origin_type === "planner_converted" || Boolean(m.tx.origin_planner_conversion_id);
        paychecks.push({
          ...raw,
          netAmount: Math.max(0, net),
          matchStatus: hasStoredLink ? "matched" : "suggested",
          ...(hasStoredLink
            ? { matchedIncomeId: m.tx.id, matchedAmount: Number(m.tx.amount) }
            : {
                suggestedTransactionId: m.tx.id,
                suggestedBucket: "business" as const,
                suggestedAmount: Number(m.tx.amount),
              }),
        });
        continue;
      }
    } else {
      const match = findMatchingIncome(
        { date: raw.date, grossAmount: raw.grossAmount, label: raw.label, streamCompanyType: raw.streamCompanyType, streamSourceId: raw.streamSourceId, streamId: raw.streamId, bonusEventId: raw.bonusEventId ?? null, bonusRecurring: raw.bonusRecurring },
        entries,
        usedEntryIds,
        ledgerOwnership,
      );
      if (match) {
        usedEntryIds.add(match.entry.id);
        const hasStoredLink =
          match.entry.entry_kind === "planner_conversion" ||
          Boolean(match.entry.origin_planner_conversion_id);
        paychecks.push({
          ...raw,
          netAmount: Math.max(0, net),
          matchStatus: hasStoredLink ? "matched" : "suggested",
          ...(hasStoredLink
            ? { matchedIncomeId: match.entry.id, matchedAmount: Number(match.entry.paycheck_amount) }
            : {
                suggestedIncomeId: match.entry.id,
                suggestedBucket: "personal" as const,
                suggestedAmount: Number(match.entry.paycheck_amount),
              }),
        });
        continue;
      }
    }

    const pDate = parseISO(raw.date);
    const isPastDue = isBefore(pDate, now) && !isSameDay(pDate, now);
    paychecks.push({ ...raw, netAmount: Math.max(0, net), matchStatus: isPastDue ? "past_due" : "active" });
  }

  return paychecks.sort((a, b) => a.date.localeCompare(b.date));
}

/* ─── Aggregate projected totals ─── */

/** Classify a stream's company_type into a tax bucket. */
function classifyStreamType(companyType?: string): "w2" | "se" | "other" {
  const t = (companyType || "").toLowerCase().trim();
  if (t === "w2" || t === "w2_user" || t === "w2_partner" || t === "scorp_w2") return "w2";
  if (
    t === "1099" ||
    t === "1099_schedule_c" ||
    t === "k1" ||
    t === "k1_partnership"
  ) return "se";
  // scorp_distribution, other → "other" (taxable but not SE)
  return "other";
}

/**
 * Only counts "active" (future, unmatched) paychecks — never matched, skipped, or past_due.
 *
 * Returns income split by tax type AND withholding split by federal/state so the
 * tax engine can route each piece correctly. Falls back to the aggregate
 * `taxes_withheld` field when per-stream federal/state aren't separated.
 */
export function getProjectedTotals(
  paychecks: ProjectedPaycheck[],
  streams: ProjectedIncomeStream[] = [],
  companies: Array<{ id: string; companyType?: string | null; advancedFieldVisibility?: Record<string, boolean> | null }> = [],
) {
  const streamById = new Map(streams.map((s) => [s.id, s] as const));
  // Companies whose health-insurance premium is designated as pre-tax payroll
  // (Section 125, e.g. VA). For W-2 streams at those companies the premium
  // reduces federal taxable wages and SS/Medicare wages once.
  const healthcarePretaxCompanyIds = new Set(
    companies
      .filter((c) =>
        resolveHealthcarePretaxPayroll(normalizeFilingType(c.companyType), c.advancedFieldVisibility),
      )
      .map((c) => c.id),
  );

  const acc = {
    grossIncome: 0,
    taxesWithheld: 0,        // legacy alias = federal + state
    federalWithheld: 0,
    stateWithheld: 0,
    retirement401k: 0,
    /** SE/business-only retirement (employee + employer) — the QBI-attributable slice. */
    retirement401kSe: 0,
    employerRetirementContribution: 0,
    /** Employer contributions on active 1099 / K-1 occurrences: the forecast deduction. */
    seEmployerRetirement: 0,
    seEmployerRetirementByCompany: {} as Record<string, number>,
    preTaxDeductions: 0,
    section125Deductions: 0,
    healthInsuranceDeduction: 0,
    hsaContribution: 0,
    /** Payroll HSA on W-2 paychecks: the part of hsaContribution inside preTaxDeductions. */
    w2HsaContribution: 0,
    netIncome: 0,
    count: 0,
    w2Income: 0,
    seIncome: 0,
    otherIncome: 0,
    /** Forecast business expenses summed across active SE paychecks (1099 / K-1 only). */
    forecastBusinessExpenses: 0,
    forecastBusinessExpensesByCompany: {} as Record<string, number>,
    /** Forecast business gross keyed by company (source_id / name) for state-tax eligibility. */
    forecastBusinessGrossByCompany: {} as Record<string, number>,
  };

  for (const p of paychecks) {
    // "suggested" is excluded from projected totals just like "matched" to
    // avoid double-counting with the actual income entry that the heuristic
    // pointed at. The UI still labels it "Suggested match" until the user
    // confirms; if they dismiss it, the paycheck flips back to "active".
    if (p.matchStatus !== "active") continue;
    const stream = streamById.get(p.streamId);
    const bucket = classifyStreamType(stream?.company_type ?? p.streamCompanyType);

    // Federal INCOME TAX withheld only — Social Security and Medicare are
    // payroll taxes settled through payroll, never a credit against federal
    // income-tax liability. Use occurrence-level fields (override > stream,
    // populated by generateProjectedPaychecks) so bonuses and modified
    // occurrences use their own withholding, not the parent stream's total.
    let fed = getFederalIncomeTaxWithheld({
      taxes_withheld: p.taxesWithheld,
      federal_withholding: p.federalWithholding,
      ss_withholding: p.ssWithholding,
      medicare_withholding: p.medicareWithholding,
    });
    let st = Number(p.stateWithholding ?? stream?.state_withholding ?? 0);
    // Legacy occurrences without any split fields fall back to the stream's
    // canonical income-tax withholding (never its total payroll-tax figure).
    // An occurrence with its own detailed breakdown (override > stream) is
    // authoritative — even when it explicitly zeroes federal withholding —
    // so it must never inherit the parent stream's totals.
    if (fed === 0 && st === 0 && stream && !p.hasDetailedBreakdown) {
      fed = getFederalIncomeTaxWithheld(stream as any);
      st = Number(stream.state_withholding || 0);
    }

    acc.grossIncome += p.grossAmount;
    acc.federalWithheld += fed;
    acc.stateWithheld += st;
    acc.taxesWithheld += fed + st;
    acc.retirement401k += p.retirement401k;
    acc.employerRetirementContribution += p.employerRetirementContribution || 0;
    // A detailed single-paycheck edit stores health + HSA inside the aggregate.
    // A self-employed premium is deducted (or not) only through the
    // self-employed health insurance deduction below, never as pre-tax too.
    const otherPreTax = bucket === "w2" && p.hasDetailedBreakdown
      ? deriveOtherPreTax(p.preTaxDeductions, p.healthcareDeduction, p.hsaContribution)
      : bucket === "se" && p.hasDetailedBreakdown
        ? deriveOtherPreTax(p.preTaxDeductions, p.healthcareDeduction, 0)
        : p.preTaxDeductions;
    acc.preTaxDeductions += otherPreTax;
    if (bucket === "w2") {
      const healthcarePretax = stream?.source_id != null && healthcarePretaxCompanyIds.has(stream.source_id);
      const health = healthcarePretax ? Number(p.healthcareDeduction || 0) : 0;
      const hsa = Number(p.hsaContribution || 0);
      const fsa = fsaTotal(p.fsaDeductions ?? {}) + section125Detail(p.payrollDetail);
      acc.section125Deductions += Math.min(otherPreTax, fsa) + hsa + health;
      // Payroll HSA and designated health premiums are federal pre-tax too.
      acc.preTaxDeductions += hsa + health;
      acc.w2HsaContribution += hsa;
    }
    // Self-employed health-insurance deduction is SE/business-only. W-2 payroll
    // premiums are never this deduction.
    if (bucket === "se" && selfEmployedHealthDeductible(p.payrollDetail)) acc.healthInsuranceDeduction += p.healthcareDeduction || 0;
    acc.hsaContribution += p.hsaContribution || 0;
    acc.netIncome += p.netAmount;
    acc.count += 1;

    if (bucket === "w2") acc.w2Income += p.grossAmount;
    else if (bucket === "se") {
      acc.seIncome += p.grossAmount;
      // QBI-attributable retirement: only self-employed/business plan money
      // (employee deferral + employer contribution on 1099 / K-1 streams).
      // W-2 elective deferrals must not reduce unrelated business QBI.
      // Roth employee money is never deductible, so it never reduces QBI.
      const seSplit = splitEmployeeDeferral(p.retirement401k, p.payrollDetail);
      const seEmployer = Number(p.employerRetirementContribution || 0) || 0;
      acc.retirement401kSe += seSplit.sharedTraditional + seSplit.gov457Traditional + seEmployer;
      // Deductible self-employed employer money (never a W-2 employer match).
      acc.seEmployerRetirement += seEmployer;
      if (seEmployer > 0) {
        const erKey = (stream as any)?.source_id || p.streamSourceId || `name::${String(stream?.company || p.label || "").trim().toLowerCase()}`;
        acc.seEmployerRetirementByCompany[erKey] = (acc.seEmployerRetirementByCompany[erKey] || 0) + seEmployer;
      }
      // Only SE (1099 / K-1 / Schedule C) streams contribute forecast expenses.
      // Paychecks count toward the assumption only while still "active" — past_due,
      // matched, suggested, skipped, and converted occurrences are excluded so
      // actual transactions own the expense side post-conversion.
      // Bonuses don't have an associated stream forecast expense in the model,
      // so when stream is missing we contribute 0.
      if (stream) {
        // Company provenance for business-state eligibility (source_id, else name).
        const key = (stream as any).source_id || `name::${String(stream.company || "").trim().toLowerCase()}`;
        acc.forecastBusinessGrossByCompany[key] = (acc.forecastBusinessGrossByCompany[key] || 0) + p.grossAmount;
        if (p.type === "paycheck") {
          const fx = Math.max(0, Number(stream.forecast_expense_per_period) || 0);
          acc.forecastBusinessExpenses += fx;
          acc.forecastBusinessExpensesByCompany[key] = (acc.forecastBusinessExpensesByCompany[key] || 0) + fx;
        }
      }
    }
    else acc.otherIncome += p.grossAmount;
  }

  return acc;
}

export interface FederalWithholdingBreakdownRow {
  streamId: string;
  label: string;
  occurrenceCount: number;
  federalWithheld: number;
}

/**
 * Per-stream breakdown of projected FEDERAL INCOME TAX withholding, summed
 * per occurrence using the same canonical occurrence-level logic as
 * getProjectedTotals (override > stream; legacy fallback to the stream's
 * income-tax-only withholding). Social Security and Medicare are payroll
 * taxes and are NEVER included here.
 */
export function getProjectedFederalWithholdingBreakdown(
  paychecks: ProjectedPaycheck[],
  streams: ProjectedIncomeStream[] = [],
): FederalWithholdingBreakdownRow[] {
  const streamById = new Map(streams.map((s) => [s.id, s] as const));
  const rows = new Map<string, FederalWithholdingBreakdownRow>();

  for (const p of paychecks) {
    if (p.matchStatus !== "active") continue;
    const stream = streamById.get(p.streamId);

    let fed = getFederalIncomeTaxWithheld({
      taxes_withheld: p.taxesWithheld,
      federal_withholding: p.federalWithholding,
      ss_withholding: p.ssWithholding,
      medicare_withholding: p.medicareWithholding,
    });
    const st = Number(p.stateWithholding ?? stream?.state_withholding ?? 0);
    if (fed === 0 && st === 0 && stream && !p.hasDetailedBreakdown) {
      fed = getFederalIncomeTaxWithheld(stream as any);
    }
    if (fed === 0) continue;

    const key = p.streamId || p.label;
    const row = rows.get(key) ?? {
      streamId: key,
      label: p.label,
      occurrenceCount: 0,
      federalWithheld: 0,
    };
    row.occurrenceCount += 1;
    row.federalWithheld += fed;
    rows.set(key, row);
  }

  return Array.from(rows.values()).sort((a, b) => b.federalWithheld - a.federalWithheld);
}

/**
 * Source-of-truth for planner-side monthly breakdown. Use everywhere the
 * Income Planner monthly totals are surfaced (Dashboard "Monthly Income"
 * chart and the Income Planner accordion).
 *
 * `plannedIncome` is the only value that should feed the chart's "Planned"
 * segment — it excludes converted, matched/suggested, skipped, and past_due
 * occurrences so we never double count with the ledger.
 */
export interface MonthlyPlannerBreakdown {
  month: number;
  unconvertedPlannerIncome: number;
  convertedPlannerIncome: number;
  matchedPlannerIncome: number;
  skippedPlannerIncome: number;
  pastDuePlannerIncome: number;
  /** Single source-of-truth for the chart's "Planned" segment. */
  plannedIncome: number;
}

export function getMonthlyPlannerBreakdown(
  paychecks: ProjectedPaycheck[],
  year: number,
): MonthlyPlannerBreakdown[] {
  const months: MonthlyPlannerBreakdown[] = Array.from({ length: 12 }, (_, m) => ({
    month: m,
    unconvertedPlannerIncome: 0,
    convertedPlannerIncome: 0,
    matchedPlannerIncome: 0,
    skippedPlannerIncome: 0,
    pastDuePlannerIncome: 0,
    plannedIncome: 0,
  }));
  for (const p of paychecks) {
    const [y, mm] = p.date.split("-");
    if (parseInt(y, 10) !== year) continue;
    const m = parseInt(mm, 10) - 1;
    if (m < 0 || m > 11) continue;
    const amt = Number(p.grossAmount || 0);
    switch (p.matchStatus) {
      case "active":
        months[m].unconvertedPlannerIncome += amt;
        months[m].plannedIncome += amt;
        break;
      case "converted":
        months[m].convertedPlannerIncome += amt;
        break;
      case "matched":
      case "suggested":
        months[m].matchedPlannerIncome += amt;
        break;
      case "skipped":
        months[m].skippedPlannerIncome += amt;
        break;
      case "past_due":
        months[m].pastDuePlannerIncome += amt;
        break;
    }
  }
  return months;
}

/** streamId → FSA settings of the stream's W-2 employer (streams without any enabled FSA are omitted). */
export function fsaConfigsByStream(
  streams: Array<{ id: string; source_id?: string | null }>,
  companies: Array<{ id: string; companyType?: string | null; advancedFieldVisibility?: unknown }>,
): Record<string, FsaConfigs> {
  const out: Record<string, FsaConfigs> = {};
  for (const st of streams) {
    const c = st.source_id ? companies.find((x) => x.id === st.source_id) : undefined;
    if (!c || !isW2CompanyType(c.companyType)) continue;
    const cfg = readFsaConfigs(c.advancedFieldVisibility);
    if (Object.values(cfg).some((v) => v?.enabled && v.perPaycheck > 0)) out[st.id] = cfg;
  }
  return out;
}
