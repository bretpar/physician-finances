/**
 * Presentation grouping for the Retirement Tax Savings planner.
 *
 * Pure and read-only: it never computes limits or capacity (those come from
 * the canonical engine via `computeRetirementRoomView`). It only sorts the
 * ORIGINAL contribution records into the four planner categories, grouped by
 * company id, and keeps recorded (actual) rows apart from scheduled ones.
 * Recurring templates stay one row each — individual deposits are never
 * invented from them.
 */
import { normalizeFilingType } from "@/lib/filingTypes";
import { computeRetirementHeadline, type RetirementRoomView } from "@/lib/retirementRoomView";
import { AWAITING_VERIFICATION_NOTE } from "@/lib/retirementUnresolved";

export type PlannerCategory = "employee" | "w2_employer" | "self_employed_employer" | "ira";

export const SEP_EMPLOYEE_REVIEW = "Needs review — SEP IRA employee contribution. Ordinary SEP IRAs generally don't allow employee elective deferrals, so this isn't counted as an employer deposit or a deductible contribution.";

export interface PlannerHistoryRow {
  /** Stable key: source record id + money side. */
  key: string;
  recordId: string;
  category: PlannerCategory;
  companyId: string | null;
  date: string | null;
  funding: "Employee" | "Employer" | "Personal";
  source: "Paycheck" | "Manual" | "Planner";
  /** Repeating manual entries are shown as one summarized row. */
  recurringLabel?: string;
  amount: number;
  scheduled: boolean;
  accountLabel?: string;
  /** Set when this record may duplicate another one. */
  possibleDuplicate: boolean;
  /** Manual record that can be edited/deleted. */
  editableId?: string;
  /** Display-only review note; never reclassifies the saved record. */
  reviewNote?: string;
  /** Recorded, but on a payment whose merge is not confirmed: kept out of "contributed". */
  awaitingVerification?: boolean;
}

export interface PlannerPaycheckRecord {
  id: string;
  companyId: string | null;
  date: string | null;
  employee: number;
  employer: number;
}

export interface PlannerScheduledPaycheck {
  key: string;
  companyId: string;
  date: string;
  employee: number;
  employer: number;
}

export interface PlannerStandaloneRecord {
  id: string;
  companyId: string | null;
  accountType: string;
  accountLabel: string;
  contributionType: string | null;
  frequency: string;
  date: string | null;
  perContribution: number;
  /** Amount through today (already computed by the canonical annualizer). */
  actual: number;
  /** Rest-of-year amount from the canonical annualizer. */
  scheduled: number;
}

export interface PlannerCompanyRef {
  id: string;
  companyType?: string | null;
}

const IRA_TYPES = new Set(["traditional_ira", "roth_ira"]);

export function isSelfEmployedCompanyType(companyType?: string | null): boolean {
  const ft = normalizeFilingType(companyType);
  return ft === "1099_schedule_c" || ft === "k1_partnership";
}

export function buildPlannerHistory(args: {
  taxYear: number;
  todayISO: string;
  companies: PlannerCompanyRef[];
  paychecks: PlannerPaycheckRecord[];
  scheduledPaychecks: PlannerScheduledPaycheck[];
  standalone: PlannerStandaloneRecord[];
  ambiguousIds?: Iterable<string>;
  /** Paycheck record ids from `findUncountedRetirementRecords`. */
  awaitingVerificationIds?: Iterable<string>;
}): PlannerHistoryRow[] {
  const typeOf = new Map(args.companies.map((c) => [c.id, c.companyType ?? null]));
  const selfEmployed = (cid: string | null) => !!cid && isSelfEmployedCompanyType(typeOf.get(cid));
  const ambiguous = new Set(args.ambiguousIds ?? []);
  const awaiting = new Set(args.awaitingVerificationIds ?? []);
  const year = String(args.taxYear);
  const rows: PlannerHistoryRow[] = [];
  const employerCategory = (cid: string | null): PlannerCategory =>
    selfEmployed(cid) ? "self_employed_employer" : "w2_employer";

  for (const p of args.paychecks) {
    if (String(p.date || "").slice(0, 4) !== year) continue;
    const scheduled = String(p.date || "") > args.todayISO;
    const dup = ambiguous.has(p.id);
    const pending = awaiting.has(p.id) ? { awaitingVerification: true, reviewNote: AWAITING_VERIFICATION_NOTE } : {};
    if (p.employee > 0) rows.push({ key: `${p.id}:employee`, recordId: p.id, category: "employee", companyId: p.companyId, date: p.date, funding: "Employee", source: "Paycheck", amount: p.employee, scheduled, possibleDuplicate: dup, ...pending });
    if (p.employer > 0) rows.push({ key: `${p.id}:employer`, recordId: p.id, category: employerCategory(p.companyId), companyId: p.companyId, date: p.date, funding: "Employer", source: "Paycheck", amount: p.employer, scheduled, possibleDuplicate: dup, ...pending });
  }
  for (const p of args.scheduledPaychecks) {
    if (p.employee > 0) rows.push({ key: `${p.key}:employee`, recordId: p.key, category: "employee", companyId: p.companyId, date: p.date, funding: "Employee", source: "Planner", amount: p.employee, scheduled: true, possibleDuplicate: false });
    if (p.employer > 0) rows.push({ key: `${p.key}:employer`, recordId: p.key, category: employerCategory(p.companyId), companyId: p.companyId, date: p.date, funding: "Employer", source: "Planner", amount: p.employer, scheduled: true, possibleDuplicate: false });
  }
  for (const s of args.standalone) {
    const isIra = IRA_TYPES.has(s.accountType);
    const sepEmployee = s.accountType === "sep_ira" && s.contributionType === "employee";
    const employer = !isIra && !sepEmployee && (s.accountType === "sep_ira" || s.contributionType === "employer");
    const category: PlannerCategory = isIra ? "ira" : employer ? employerCategory(s.companyId) : "employee";
    const funding: PlannerHistoryRow["funding"] = isIra ? "Personal" : employer ? "Employer" : "Employee";
    const companyId = isIra ? null : s.companyId;
    const base = { recordId: s.id, category, companyId, funding, source: "Manual" as const, accountLabel: s.accountLabel, possibleDuplicate: ambiguous.has(s.id), editableId: s.id,
      ...(sepEmployee ? { reviewNote: SEP_EMPLOYEE_REVIEW } : {}) };
    if (s.frequency === "one_time") {
      const amount = s.actual + s.scheduled;
      if (amount <= 0) continue;
      rows.push({ ...base, key: `${s.id}:one`, date: s.date, amount, scheduled: s.actual <= 0 && s.scheduled > 0 });
      continue;
    }
    const recurringLabel = `${s.frequency.replace(/_/g, " ")} from ${s.date ?? "start"}`;
    if (s.actual > 0) rows.push({ ...base, key: `${s.id}:actual`, date: s.date, amount: s.actual, scheduled: false, recurringLabel });
    if (s.scheduled > 0) rows.push({ ...base, key: `${s.id}:scheduled`, date: null, amount: s.scheduled, scheduled: true, recurringLabel });
  }
  return rows.sort((a, b) => String(a.date ?? "9999").localeCompare(String(b.date ?? "9999")));
}

/** Counted money only: rows awaiting verification are reported by `sumAwaiting`. */
export function sumRows(rows: PlannerHistoryRow[], scheduled: boolean): number {
  return rows.filter((r) => r.scheduled === scheduled && !r.awaitingVerification).reduce((s, r) => s + r.amount, 0);
}

/** Recorded rows on an unconfirmed merged payment. */
export function sumAwaiting(rows: PlannerHistoryRow[]): number {
  return rows.filter((r) => r.awaitingVerification).reduce((s, r) => s + r.amount, 0);
}

/** Group by company id (null = unassigned), preserving first-seen order. */
export function groupRowsByCompany(rows: PlannerHistoryRow[]): Map<string | null, PlannerHistoryRow[]> {
  const map = new Map<string | null, PlannerHistoryRow[]>();
  for (const r of rows) map.set(r.companyId, [...(map.get(r.companyId) ?? []), r]);
  return map;
}

/** Select canonical group room, reserving shared employee room first. No new limit math. */
export function businessPlannerOpportunity(room: RetirementRoomView, companyId: string | null, projected: boolean) {
  const actual = room.engine.plans.filter((p) => p.companyId === companyId);
  const yearEnd = projected ? room.engineProjected : null;
  const plans = (yearEnd ?? room.engine).plans.filter((p) => p.companyId === companyId);
  // A saved 401(k) at a Schedule C business uses the same canonical business
  // compensation path as a Solo 401(k); mixed account labels aren't missing data.
  const businessPlans = plans.filter((p) => p.entityKind === "schedule_c" && ["solo_401k", "401k", "sep_ira"].includes(p.planKind));
  const hasSavedPlan = businessPlans.some((p) => p.sourceRecordIds.length > 0);
  const missingDetails: string[] = [];
  if (plans.some((p) => p.capacityUnverified)) missingDetails.push("We need to know whether this business shares common ownership with another business.");
  const unresolvedPayroll = plans.some((p) => p.reasons.includes("payroll_plan_unresolved"));
  // Exact plan attribution is unnecessary for COMPANY-level room when every
  // candidate is a 401(k) sharing both the same employee and employer limits.
  const equivalent401kPlans = plans.every((p) => p.entityKind === "schedule_c" && ["401k", "solo_401k"].includes(p.planKind));
  if (unresolvedPayroll && !equivalent401kPlans) missingDetails.push("This paycheck includes retirement contributions that aren't assigned to a specific plan.");
  if (plans.some((p) => p.eligibleCompensation == null)) missingDetails.push(plans.some((p) => p.entityKind === "partnership_k1")
    ? "We need the partnership's qualifying service-compensation treatment in Settings."
    : "We need eligible business earnings for this tax year.");
  const partnership = plans.some((p) => p.entityKind === "partnership_k1");
  if (partnership) missingDetails.push("We need to know whether the retirement plan is sponsored by the partnership and permits additional employee or discretionary employer contributions.");
  if (!partnership && !hasSavedPlan) missingDetails.push("We need to know which retirement plan this business has.");
  const verified = companyId != null && businessPlans.length === plans.length && businessPlans.length > 0 && hasSavedPlan && missingDetails.length === 0;
  const selected = { ...room.engine, plans: actual };
  const selectedProjected = yearEnd ? { ...yearEnd, plans } : null;
  const employer = verified ? computeRetirementHeadline(selected, selectedProjected).employerVerified : null;
  const employeeShared = plans[0]?.earner === "spouse"
      ? (yearEnd ?? room.engine).spouseEmployee402g?.remaining ?? null
      : (yearEnd ?? room.engine).employee402g.remaining;
  // Account selection only: canonical compensation/headroom bound the shared
  // deferral bucket; this is not another independent allowance per business.
  const employeePlans = businessPlans.filter((p) => p.deferralBucket === "402g");
  const employee = verified && employeePlans.length > 0 ? Math.max(0, Math.min(employeeShared ?? 0,
    ...employeePlans.map((p) => Math.max(0, (p.eligibleCompensation ?? 0) - plans.reduce((s, r) => s + r.totalAdditions, 0))),
    ...employeePlans.map((p) => p.additionsHeadroom ?? 0))) : null;
  const projectedProfit = companyId == null ? null : (projected ? room.projectedNetProfitByCompany.get(companyId) : room.actualNetProfitByCompany.get(companyId)) ?? room.actualNetProfitByCompany.get(companyId) ?? null;
  return { actual, plans, verified, employer, employee, employeeShared, projectedProfit, missingDetails,
    allocationNote: unresolvedPayroll && equivalent401kPlans ? "Paycheck contributions aren't assigned to one account; company totals and shared limits still include them exactly once." : null,
    status: missingDetails.length ? "Needs one detail" : yearEnd ? "Estimated" : "Calculated",
    employerEstimate: partnership && !plans.some((p) => p.capacityUnverified || p.eligibleCompensation == null || p.reasons.includes("payroll_plan_unresolved"))
      ? computeRetirementHeadline(selected, selectedProjected).employerVerified : null,
  };
}
