/**
 * Annual Financial Setup → Income Planner transfer (Phase 4F.2).
 *
 * Pure. `applyActivationPlanToPlanner` is the app-side mirror of what
 * `activate_annual_financial_setup` does to Planner schedules and bonuses:
 * end a schedule on a date, change a not-yet-recorded schedule in place, add
 * new and successor schedules, add anticipated bonuses. Ids come from the
 * plan, so applying it again changes nothing. Companies, employer settings
 * and tax settings are not part of the transfer (Phase 4F.3).
 */
import type { ProjectedBonusEvent, ProjectedIncomeStream } from "@/hooks/useProjectedIncome";
import type { ActivationPlan, StagedAnnualSetup } from "./annualSetup";

/** The schedule columns the activation function changes in place. Anything else in `fields` is ignored. */
export const UPDATABLE_STREAM_FIELDS = [
  "pay_frequency", "custom_interval_days", "start_date", "paycheck_amount", "taxes_withheld", "federal_withholding", "state_withholding",
  "ss_withholding", "medicare_withholding", "retirement_401k", "employer_retirement_contribution", "pre_tax_deductions",
  "healthcare_deduction", "hsa_contribution", "additional_tax_reserve", "forecast_expense_per_period", "notes",
] as const;

/** What a new schedule carries into the Planner. */
export const TRANSFERRED_STREAM_FIELDS = [...UPDATABLE_STREAM_FIELDS, "company", "company_type", "ui_income_subtype", "end_date"] as const;

const NULLABLE = new Set<string>(["end_date", "custom_interval_days", "ui_income_subtype", "company", "company_type", "pay_frequency", "start_date"]);

export interface PlannerTransferIssue { code: "duplicate_schedule" | "overlapping_schedule" | "duplicate_bonus"; message: string }

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const cents = (v: unknown) => Math.round((Number(v) || 0) * 100);

/**
 * A schedule or bonus the plan would add although the same one is already in
 * the Planner under another id, or twice within the plan. The same id is not
 * a duplicate: it is a repeat of an applied plan and is skipped.
 */
export function plannerTransferDuplicates(plan: ActivationPlan, saved: {
  streams: ReadonlyArray<Pick<ProjectedIncomeStream, "id" | "company" | "source_id" | "start_date" | "pay_frequency" | "is_active">
    & Partial<Pick<ProjectedIncomeStream, "end_date" | "custom_interval_days" | "ui_income_subtype">>>;
  bonuses?: ReadonlyArray<Pick<ProjectedBonusEvent, "id" | "stream_id" | "name" | "amount" | "scheduled_date">>;
}): PlannerTransferIssue[] {
  const out: PlannerTransferIssue[] = [];
  const streamKey = (sourceId: unknown, company: unknown, start: unknown, frequency: unknown) => `${sourceId ?? ""}|${norm(company)}|${start}|${frequency}`;
  const savedIds = new Set(saved.streams.map((s) => s.id));
  const taken = new Set(saved.streams.filter((s) => s.is_active !== false).map((s) => streamKey(s.source_id, s.company, s.start_date, s.pay_frequency)));
  const ids = new Set<string>();
  // Same rule as the activation function: a new or changed schedule may not run
  // alongside the same company's schedule of the same kind and pay frequency
  // (the one it replaces must end first). A one-time schedule is its single date.
  interface Span { id: string; kind: string; start: string; end: string; company: unknown }
  const span = (id: string, r: Record<string, unknown>, sourceId: unknown): Span => {
    const start = String(r.start_date ?? "");
    const end = r.pay_frequency === "single" ? start : r.end_date ? (String(r.end_date) < start ? start : String(r.end_date)) : "9999-12-31";
    return { id, kind: `${sourceId ?? ""}|${norm(r.company)}|${r.pay_frequency}|${Number(r.custom_interval_days) || 0}|${r.ui_income_subtype ?? ""}`, start, end, company: r.company };
  };
  const ends = new Map((plan.end_streams ?? []).map((e) => [e.id, e.end_date] as const));
  const updates = new Map((plan.update_streams ?? []).map((u) => [u.id, u.fields ?? {}] as const));
  const spans: Span[] = saved.streams.filter((s) => s.is_active !== false).map((s) => {
    const row: Record<string, unknown> = { ...s, ...(ends.has(s.id) ? { end_date: ends.get(s.id) } : {}) };
    const u = updates.get(s.id);
    if (u) for (const k of ["pay_frequency", "custom_interval_days", "start_date"]) if (u[k] != null || (k === "custom_interval_days" && k in u)) row[k] = u[k];
    return span(s.id, row, s.source_id);
  });
  const overlaps = (a: Span) => spans.find((b) => b.id !== a.id && b.kind === a.kind && a.start <= b.end && b.start <= a.end);
  const overlapMessage = (company: unknown) => `${String(company || "This income")} already has a schedule of this kind on those dates. End that one first, or change this plan.`;
  for (const u of plan.update_streams ?? []) {
    const own = spans.find((x) => x.id === u.id);
    if (own && overlaps(own)) out.push({ code: "overlapping_schedule", message: overlapMessage(own.company) });
  }
  for (const n of plan.new_streams ?? []) {
    if (savedIds.has(n.id)) continue;
    const key = streamKey(n.source_id, n.fields?.company, n.fields?.start_date, n.fields?.pay_frequency);
    const own = span(n.id, n.fields ?? {}, n.source_id);
    if (taken.has(key) || ids.has(n.id)) {
      out.push({ code: "duplicate_schedule", message: `An income schedule for ${String(n.fields?.company || "this income")} starting ${String(n.fields?.start_date)} already exists. Use the existing one instead of adding it again.` });
    } else if (overlaps(own)) {
      out.push({ code: "overlapping_schedule", message: overlapMessage(n.fields?.company) });
    }
    spans.push(own);
    taken.add(key);
    ids.add(n.id);
  }
  const bonusKey = (b: Record<string, unknown>) => `${b.stream_id}|${b.scheduled_date}|${cents(b.amount)}|${norm(b.name)}`;
  const savedBonusIds = new Set((saved.bonuses ?? []).map((b) => b.id));
  const takenBonuses = new Set((saved.bonuses ?? []).map((b) => bonusKey(b as any)));
  for (const b of plan.new_bonuses ?? []) {
    if (savedBonusIds.has(String(b.id))) continue;
    const key = bonusKey(b);
    if (takenBonuses.has(key)) {
      out.push({ code: "duplicate_bonus", message: `${String(b.name || "A bonus")} on ${String(b.scheduled_date)} is already in your Planner. Remove it from this plan.` });
    }
    takenBonuses.add(key);
  }
  return out;
}

export interface PlannerTransferResult {
  streams: ProjectedIncomeStream[];
  bonuses: ProjectedBonusEvent[];
  endedStreams: number;
  updatedStreams: number;
  createdStreams: number;
  createdBonuses: number;
}

/**
 * The Planner's schedules and bonuses once the plan is applied. Saved rows
 * are copied, never changed; an ended schedule keeps every field but its end
 * date, so paychecks before that date read exactly as before.
 */
export function applyActivationPlanToPlanner(plan: ActivationPlan, saved: {
  streams: ReadonlyArray<ProjectedIncomeStream>;
  bonuses: ReadonlyArray<ProjectedBonusEvent>;
}): PlannerTransferResult {
  const streams = saved.streams.map((s) => ({ ...s }));
  const byId = new Map(streams.map((s) => [s.id, s] as const));
  const bonuses = saved.bonuses.map((b) => ({ ...b }));
  const bonusIds = new Set(bonuses.map((b) => b.id));
  const result: PlannerTransferResult = { streams, bonuses, endedStreams: 0, updatedStreams: 0, createdStreams: 0, createdBonuses: 0 };

  for (const e of plan.end_streams ?? []) {
    const s = byId.get(e.id);
    if (!s) throw new Error("An income schedule in this plan no longer exists. Reload the setup.");
    if ((s.end_date ?? null) !== e.end_date) { s.end_date = e.end_date; result.endedStreams += 1; }
  }
  for (const u of plan.update_streams ?? []) {
    const s = byId.get(u.id) as Record<string, unknown> | undefined;
    if (!s) throw new Error("An income schedule in this plan no longer exists. Reload the setup.");
    for (const k of UPDATABLE_STREAM_FIELDS) {
      const v = u.fields?.[k];
      // A missing value keeps the saved one; only the interval may be cleared.
      if (k === "custom_interval_days" ? k in (u.fields ?? {}) : v != null) s[k] = v ?? null;
    }
    result.updatedStreams += 1;
  }
  for (const n of plan.new_streams ?? []) {
    if (byId.has(n.id)) continue; // already applied
    const f = n.fields ?? {};
    const row = {
      id: n.id, user_id: "", organization_id: null, source_id: n.source_id, is_active: true, include_in_tax: true,
      forecast_expense_notes: "", created_at: "", updated_at: "",
      ...Object.fromEntries(TRANSFERRED_STREAM_FIELDS.map((k) => [k, f[k] ?? (k === "notes" ? "" : NULLABLE.has(k) ? null : 0)])),
    } as unknown as ProjectedIncomeStream;
    streams.push(row);
    byId.set(row.id, row);
    result.createdStreams += 1;
  }
  for (const b of plan.new_bonuses ?? []) {
    const id = String(b.id);
    if (bonusIds.has(id)) continue; // already applied
    if (!byId.has(String(b.stream_id))) throw new Error("A bonus in this plan belongs to an income schedule that no longer exists.");
    bonuses.push({
      id, stream_id: String(b.stream_id), user_id: "", organization_id: null, name: String(b.name || "Bonus"), amount: Number(b.amount) || 0,
      taxes_withheld: Number(b.taxes_withheld) || 0, frequency: String(b.frequency || "one-time"), scheduled_date: String(b.scheduled_date),
      created_at: "", updated_at: "",
    });
    bonusIds.add(id);
    result.createdBonuses += 1;
  }
  return result;
}

/**
 * Differences between the plan the user reviewed and what the transfer puts
 * in the Planner. Empty = the Planner will show exactly the reviewed plan.
 */
export function plannerTransferMismatches(staged: StagedAnnualSetup, transferred: Pick<PlannerTransferResult, "streams" | "bonuses">): string[] {
  const out: string[] = [];
  const created = new Set(staged.plan.new_streams.map((n) => n.id));
  const got = new Map(transferred.streams.map((s) => [s.id, s as unknown as Record<string, unknown>] as const));
  for (const want of staged.streams as unknown as Array<Record<string, unknown>>) {
    const row = got.get(String(want.id));
    if (!row) { out.push(`${String(want.company)}: schedule missing`); continue; }
    // A saved schedule keeps its name and type; only a new one takes them from the plan.
    for (const k of created.has(String(want.id)) ? TRANSFERRED_STREAM_FIELDS : ([...UPDATABLE_STREAM_FIELDS, "end_date"] as const)) {
      const a = want[k] ?? null, b = row[k] ?? null;
      if (typeof a === "number" || typeof b === "number" ? cents(a) !== cents(b) : a !== b) out.push(`${String(want.company)}: ${k}`);
    }
  }
  if (transferred.streams.length !== staged.streams.length) out.push("schedule count");
  const wantBonuses = new Set(staged.bonuses.map((b) => `${b.id}|${b.stream_id}|${b.scheduled_date}|${cents(b.amount)}|${cents(b.taxes_withheld)}`));
  for (const b of transferred.bonuses) if (!wantBonuses.delete(`${b.id}|${b.stream_id}|${b.scheduled_date}|${cents(b.amount)}|${cents(b.taxes_withheld)}`)) out.push(`bonus ${b.name}`);
  if (wantBonuses.size > 0) out.push("bonus missing");
  return out;
}

/**
 * Employer settings once the plan is applied (the activation function's
 * company step): the patch is merged into the company's settings, and a
 * role or extra-withholding change is written to the company only when the
 * plan carries one directly. Saved rows are copied, never changed.
 */
export function applyActivationPlanToCompanies<T extends { id: string; employeeRole?: unknown; currentExtraW4Withholding?: unknown; advancedFieldVisibility?: unknown }>(
  plan: ActivationPlan, companies: ReadonlyArray<T>,
): T[] {
  const metaById = new Map((plan.company_meta ?? []).map((m) => [m.id, m] as const));
  return companies.map((c) => {
    const m = metaById.get(c.id);
    if (!m) return { ...c };
    return {
      ...c,
      advancedFieldVisibility: { ...((c.advancedFieldVisibility as Record<string, unknown> | null) ?? {}), ...(m.patch ?? {}) },
      ...(m.employee_role ? { employeeRole: m.employee_role } : {}),
      ...(m.current_extra_w4_withholding != null ? { currentExtraW4Withholding: m.current_extra_w4_withholding } : {}),
    };
  });
}
