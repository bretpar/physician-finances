/**
 * Edits to an Annual Financial Setup DRAFT (wizard pages 1 and 2). Pure: every
 * function returns a new draft and nothing here reads or writes companies,
 * schedules, paychecks or tax settings. The draft is turned into a staged
 * plan only by `stageAnnualSetup`.
 */
import {
  newSetupId, newSetupSource, resolveSetupPaycheck, resolveSetupRetirement, SETUP_BENEFIT_FIELDS, withSetupRetirementTotal,
  type AnnualSetupDraft, type SetupAction, type SetupBenefitChange, type SetupBenefitField,
  type SetupCompany, type SetupForecastIncome, type SetupOneTimeEvent, type SetupSource, type SetupTaxpayer, type SetupTaxProfile,
} from "./annualSetup";
import type { RetirementKind } from "./payrollDetail";
import { getTodayLocalDateString } from "./localDate";
import { normalizeFilingType, type FilingType } from "./filingTypes";
import type { FsaKind } from "./fsaDeductions";
import { resolvePaycheckFieldVisibility } from "./paycheckFieldVisibility";
import type { PaycheckPlanMethod } from "./paycheckPlanMethods";

/** A saved company carried into the draft with no recurring schedule of its own. */
export const isCompanyPlaceholder = (s: SetupSource) => !s.streamId && s.key.startsWith("company:");
/** An income source added in this draft (not a saved schedule, not a saved-company placeholder). */
export const isAddedSource = (s: SetupSource) => !s.streamId && !isCompanyPlaceholder(s);

/** What the user may choose for a source on page 1. */
export function allowedSetupActions(s: SetupSource): SetupAction[] {
  if (s.streamId) return ["unchanged", "modify", "end"];
  return isCompanyPlaceholder(s) ? ["none", "new", "delete"] : ["new"];
}

/* ───────── Page 1: removing a saved company (applied only after approval) ───────── */

export interface SetupCompanyRemoval { companyId: string; companyName: string; closeOn: string }

/**
 * Saved companies the plan removes. Nothing here changes anything: the list
 * is carried out only after the plan is approved. `closeOn` is the first day
 * a company with records is inactive: January 1 of the plan year, or today
 * once that year has begun, so the year before the plan is never touched.
 */
export function setupCompanyRemovals(draft: AnnualSetupDraft, today: string): SetupCompanyRemoval[] {
  const yearStart = `${draft.targetYear}-01-01`;
  const closeOn = today > yearStart ? today : yearStart;
  const planned = new Set(draft.sources.filter((s) => s.action !== "delete" && s.action !== "none").map((s) => s.companyId));
  const seen = new Set<string>();
  const out: SetupCompanyRemoval[] = [];
  for (const s of draft.sources) {
    if (s.action !== "delete" || !isCompanyPlaceholder(s) || !s.companyId) continue;
    // Income planned for the same company elsewhere in this plan keeps the company.
    if (planned.has(s.companyId) || seen.has(s.companyId)) continue;
    seen.add(s.companyId);
    out.push({ companyId: s.companyId, companyName: s.companyName, closeOn });
  }
  return out;
}

export type CompanyRemovalOutcome = "delete" | "close" | "keep";

/**
 * How one removal is carried out. A company with no records at all is
 * deleted. One with records is never deleted: it is closed from `closeOn`
 * (reversible, history and tax calculations keep reading it) where the
 * account can close companies, and otherwise kept with nothing planned.
 * Unknown record state counts as having records.
 */
export function companyRemovalOutcome(input: { hasRecords: boolean | null; alreadyClosed: boolean; canClose: boolean }): CompanyRemovalOutcome {
  if (input.hasRecords === false) return "delete";
  if (input.alreadyClosed) return "keep";
  return input.canClose ? "close" : "keep";
}

export function updateSetupSource(
  draft: AnnualSetupDraft, key: string, patch: Partial<SetupSource> | ((s: SetupSource) => SetupSource),
): AnnualSetupDraft {
  return { ...draft, sources: draft.sources.map((s) => (s.key !== key ? s : typeof patch === "function" ? patch(s) : { ...s, ...patch })) };
}

/**
 * Choose what happens to a source in the target year. Amounts, company and
 * taxpayer are kept whatever is chosen, so switching back loses nothing; the
 * date moves only between the defaults (last day of the prior year for an
 * ending, first day of the target year otherwise, today for a change started
 * during the target year).
 */
export function setSetupSourceAction(draft: AnnualSetupDraft, key: string, action: SetupAction, today: string = getTodayLocalDateString()): AnnualSetupDraft {
  const yearStart = `${draft.targetYear}-01-01`;
  const yearEnd = `${draft.targetYear}-12-31`;
  const priorYearEnd = `${draft.targetYear - 1}-12-31`;
  return updateSetupSource(draft, key, (s) => {
    if (!allowedSetupActions(s).includes(action)) return s;
    let effectiveDate = s.effectiveDate;
    if (action === "end" && effectiveDate === yearStart) effectiveDate = priorYearEnd;
    if (action !== "end" && effectiveDate === priorYearEnd) effectiveDate = yearStart;
    // A revision started during the plan's year begins today (a later date can be chosen): paychecks
    // already behind it keep what they had. Before the year begins the January 1 date stands.
    if (action === "modify" && s.action !== "modify" && today > yearStart && today <= yearEnd && !(effectiveDate > today)) effectiveDate = today;
    return { ...s, action, effectiveDate };
  });
}

/** Add income for a saved company, or for a new company that exists only in the draft. */
export function addSetupIncomeSource(draft: AnnualSetupDraft, input: {
  company?: SetupCompany | null;
  newCompany?: { name: string; companyType: FilingType; employeeRole: SetupTaxpayer } | null;
}): { draft: AnnualSetupDraft; key: string } {
  const created = input.newCompany ? { id: newSetupId(), ...input.newCompany, name: input.newCompany.name.trim() } : null;
  const source = newSetupSource({
    targetYear: draft.targetYear, company: input.company ?? null, newCompany: created, filingStatus: draft.taxProfile.filingStatus,
  });
  return {
    key: source.key,
    draft: { ...draft, sources: [...draft.sources, source], newCompanies: created ? [...draft.newCompanies, created] : draft.newCompanies },
  };
}

/** Remove a source added in this draft, and its draft-only company once nothing else uses it. Saved sources stay. */
export function removeAddedSetupSource(draft: AnnualSetupDraft, key: string): AnnualSetupDraft {
  const target = draft.sources.find((s) => s.key === key);
  if (!target || !isAddedSource(target)) return draft;
  const sources = draft.sources.filter((s) => s.key !== key);
  return { ...draft, sources, newCompanies: draft.newCompanies.filter((c) => sources.some((s) => s.companyId === c.id)) };
}

/**
 * Switch the paycheck method. Moving to annual compensation starts from the
 * amount the current paychecks already add up to, so nothing is retyped.
 */
export function setSetupMethod(source: SetupSource, method: PaycheckPlanMethod, taxYear: number): SetupSource {
  if (method === source.method) return source;
  if (method === "annual_compensation" && !(source.annualCompensation > 0)) {
    const p = resolveSetupPaycheck(source, taxYear);
    const annual = p.payDatesInYear ? Math.round(p.gross * p.payDatesInYear * 100) / 100 : 0;
    return { ...source, method, annualCompensation: annual, grossProvenance: "entered" };
  }
  if (method === "gross_per_paycheck" && source.method === "annual_compensation") {
    return { ...source, method, grossPerPaycheck: resolveSetupPaycheck(source, taxYear).gross, grossProvenance: "entered" };
  }
  return { ...source, method };
}

/** Set one FSA amount explicitly; the other kinds keep following the employer's settings. */
export function setSetupFsa(source: SetupSource, kind: FsaKind, amount: number): SetupSource {
  return { ...source, fsa: { ...(source.fsa ?? {}), [kind]: Math.max(0, Number(amount) || 0) } };
}

export function addSetupBenefitChange(source: SetupSource, change: { field: SetupBenefitField; effectiveDate: string; amount: number }): SetupSource {
  const row: SetupBenefitChange = { id: newSetupId(), field: change.field, effectiveDate: change.effectiveDate, amount: Math.max(0, Number(change.amount) || 0) };
  return { ...source, benefitChanges: [...(source.benefitChanges ?? []), row] };
}

/** Move or re-price a dated benefit change. */
export function updateSetupBenefitChange(source: SetupSource, id: string, patch: Partial<Pick<SetupBenefitChange, "effectiveDate" | "amount">>): SetupSource {
  return { ...source, benefitChanges: (source.benefitChanges ?? []).map((c) => (c.id === id ? { ...c, ...patch } : c)) };
}

/** Show a supported payroll deduction for this company in this plan. Changes no amount. */
export function addSetupDeductionField(source: SetupSource, field: SetupBenefitField): SetupSource {
  const shown = source.shownDeductions ?? [];
  return shown.includes(field) ? source : { ...source, shownDeductions: [...shown, field] };
}

/** Hide a deduction that was added in this plan. The amount is kept: hiding is not ending. */
export function hideSetupDeductionField(source: SetupSource, field: SetupBenefitField): SetupSource {
  return { ...source, shownDeductions: (source.shownDeductions ?? []).filter((f) => f !== field) };
}

/**
 * Discontinue an optional deduction from a date (January 1 of the target year
 * unless another date is given). Paychecks before the date keep the amount.
 */
export function endSetupDeduction(source: SetupSource, field: SetupBenefitField, targetYear: number, effectiveDate?: string): SetupSource {
  const date = effectiveDate || `${targetYear}-01-01`;
  const others = (source.benefitChanges ?? []).filter((c) => !(c.field === field && c.effectiveDate === date));
  return addSetupBenefitChange({ ...source, benefitChanges: others }, { field, effectiveDate: date, amount: 0 });
}

/* ───────── Page 2: which payroll deductions a company's paycheck entry shows ───────── */

export interface SetupDeductionFields {
  /** State withholding follows the employer's own setting. */
  showState: boolean;
  /** The employer's saved field settings allow this deduction (FSA: the employer's FSA settings). */
  enabled: (field: SetupBenefitField) => boolean;
  /** Amount each paycheck in the plan (FSA: explicit, else the employer's dated setting). */
  amount: (field: SetupBenefitField) => number;
  /** Shown in paycheck entry. */
  shown: (field: SetupBenefitField) => boolean;
  /** Offered under "Add payroll deduction". */
  addable: SetupBenefitField[];
  /** Deductions still taken in the plan although the employer's settings hide them. */
  hiddenWithAmount: SetupBenefitField[];
}

/**
 * A deduction is shown when the employer's saved settings show it AND this
 * plan uses it (an amount, a dated change, or the field is being edited), or
 * when it was added here with "Add payroll deduction". Presentation only: an
 * amount in a hidden field stays in the plan and keeps its tax treatment.
 */
export function resolveSetupDeductionFields(input: {
  source: SetupSource;
  company?: Pick<SetupCompany, "companyType" | "advancedFieldVisibility"> | null;
  /** Type of a company that exists only in the draft. */
  newCompanyType?: FilingType | string | null;
  /** The employer's own FSA amounts for the pay date (kinds the plan does not set). */
  employerFsa?: Partial<Record<FsaKind, number>> | null;
  /** Fields being edited now: they stay open while an amount is cleared. */
  editing?: ReadonlyArray<SetupBenefitField>;
}): SetupDeductionFields {
  const { source, company } = input;
  const fallback = source.incomeType === "w2" ? "w2" : source.incomeType === "k1" ? "k1_partnership" : source.incomeType === "1099" ? "1099_schedule_c" : "other";
  const filingType = normalizeFilingType(((company?.companyType as string) ?? input.newCompanyType ?? fallback) as any);
  // The same employer settings the paycheck form and the Planner follow.
  const v = resolvePaycheckFieldVisibility({ filingType, advancedFieldVisibility: company?.advancedFieldVisibility ?? undefined });
  const enabled = (b: SetupBenefitField): boolean => {
    if (b.startsWith("fsa_")) return v.fsaKinds.includes(b.slice(4) as FsaKind);
    return v.show(
      b === "healthcare" ? "healthcare_deduction" : b === "hsa" ? "hsa_contribution" : b === "postTax" ? "after_tax_deductions"
        : b === "pension" ? "mandatory_pension" : b === "employerDb" ? "employer_db_pension" : "pre_tax_deductions",
    );
  };
  const amount = (b: SetupBenefitField): number => {
    if (b.startsWith("fsa_")) {
      const k = b.slice(4) as FsaKind;
      return source.fsa?.[k] != null ? Math.max(0, Number(source.fsa[k]) || 0) : Math.max(0, Number(input.employerFsa?.[k]) || 0);
    }
    return Math.max(0, Number((source.fields as any)[b]) || 0);
  };
  const added = source.shownDeductions ?? [];
  const used = (b: SetupBenefitField) =>
    amount(b) > 0 || (source.benefitChanges ?? []).some((c) => c.field === b) || (input.editing ?? []).includes(b);
  const shown = (b: SetupBenefitField) => (enabled(b) && used(b)) || added.includes(b);
  return {
    showState: v.show("state_withholding"),
    enabled, amount, shown,
    addable: SETUP_BENEFIT_FIELDS.filter((b) => !shown(b)),
    // Employer pension funding is informational, never a deduction.
    hiddenWithAmount: SETUP_BENEFIT_FIELDS.filter((b) => b !== "employerDb" && !shown(b) && amount(b) > 0),
  };
}

export function removeSetupBenefitChange(source: SetupSource, id: string): SetupSource {
  return { ...source, benefitChanges: (source.benefitChanges ?? []).filter((c) => c.id !== id) };
}

/* ───────────── Page 3: retirement elections (draft only) ───────────── */

const money = (v: unknown) => Math.round(Math.max(0, Number(v) || 0) * 100) / 100;
const kindSum = (kinds: Partial<Record<RetirementKind, number>>) => money(Object.values(kinds).reduce((s, v) => s + money(v), 0));

/** Dollar election each paycheck. Plan shares are kept. Never capped at an annual limit. */
export const setSetupRetirementAmount = (source: SetupSource, amount: number): SetupSource => withSetupRetirementTotal(source, amount);

/**
 * Percent-of-pay election (null returns to the dollar amount it currently
 * works out to). The amount then follows the gross pay planned on page 2.
 */
export function setSetupRetirementPercent(source: SetupSource, percent: number | null, taxYear: number): SetupSource {
  if (percent == null) {
    const now = resolveSetupRetirement(source, resolveSetupPaycheck(source, taxYear).gross);
    return { ...source, retirementPercent: null, retirementKinds: now.kinds, fields: { ...source.fields, retirement: now.total } };
  }
  return { ...source, retirementPercent: Math.min(100, Math.max(0, Number(percent) || 0)) };
}

/**
 * Amount going to one plan and tax treatment. The paycheck total becomes the
 * classified amounts plus, once part of it has a plan, whatever has none yet
 * (that part is traditional money and is never dropped by editing another part).
 */
export function setSetupRetirementKindAmount(source: SetupSource, kind: RetirementKind, amount: number): SetupSource {
  const before = source.retirementKinds ?? {};
  // With no plan chosen yet the entered amount is the whole election, as before.
  const unclassified = Object.keys(before).length ? money(money(source.fields.retirement) - kindSum(before)) : 0;
  const kinds = { ...before, [kind]: money(amount) };
  return { ...source, retirementPercent: null, retirementKinds: kinds, retirementConfirmed: true, fields: { ...source.fields, retirement: money(unclassified + kindSum(kinds)) } };
}

/**
 * Reclassify money: `from` null classifies an amount that had no plan yet;
 * otherwise the amount moves to the other plan or treatment. The total does not change.
 */
export function changeSetupRetirementKind(source: SetupSource, from: RetirementKind | null, to: RetirementKind): SetupSource {
  const kinds = { ...(source.retirementKinds ?? {}) };
  if (from === to) return source;
  if (from == null) {
    const unclassified = money(money(source.fields.retirement) - kindSum(kinds));
    kinds[to] = money(money(kinds[to]) + unclassified);
  } else {
    kinds[to] = money(money(kinds[to]) + money(kinds[from]));
    delete kinds[from];
  }
  return { ...source, retirementKinds: kinds, retirementConfirmed: true };
}

/** Add a plan row (starts at $0). */
export function addSetupRetirementKind(source: SetupSource, kind: RetirementKind): SetupSource {
  if (source.retirementKinds?.[kind] != null) return source;
  return { ...source, retirementKinds: { ...(source.retirementKinds ?? {}), [kind]: 0 }, retirementConfirmed: true };
}

/** Stop contributing to one plan: its amount leaves the paycheck total. */
export function removeSetupRetirementKind(source: SetupSource, kind: RetirementKind): SetupSource {
  const kinds = { ...(source.retirementKinds ?? {}) };
  const removed = money(kinds[kind]);
  delete kinds[kind];
  if (source.retirementPercent != null) return { ...source, retirementKinds: kinds };
  return { ...source, retirementKinds: kinds, fields: { ...source.fields, retirement: money(money(source.fields.retirement) - removed) } };
}

/**
 * Accept a suggested contribution change for future paychecks of one source.
 * It is a dated change inside the draft: paychecks before the date keep the
 * saved election. A source that was continuing unchanged becomes a change.
 */
export function applySetupDeferralAdjustment(draft: AnnualSetupDraft, sourceKey: string, effectiveDate: string, perPaycheck: number): AnnualSetupDraft {
  const source = draft.sources.find((s) => s.key === sourceKey);
  if (!source || source.action === "none" || source.action === "delete" || source.action === "end") return draft;
  const next = source.action === "unchanged" ? setSetupSourceAction(draft, sourceKey, "modify") : draft;
  return {
    ...next,
    deferralAdjustments: [
      ...next.deferralAdjustments.filter((a) => a.sourceKey !== sourceKey),
      { id: newSetupId(), sourceKey, effectiveDate, perPaycheck: money(perPaycheck) },
    ],
  };
}

export function removeSetupDeferralAdjustment(draft: AnnualSetupDraft, sourceKey: string): AnnualSetupDraft {
  return { ...draft, deferralAdjustments: draft.deferralAdjustments.filter((a) => a.sourceKey !== sourceKey) };
}

/* ───────── Page 4: tax profile and anticipated income (draft only) ───────── */

/** Year-specific tax profile. The saved Tax Profile in Settings is not changed. */
export function updateSetupTaxProfile(draft: AnnualSetupDraft, patch: Partial<SetupTaxProfile>): AnnualSetupDraft {
  return { ...draft, taxProfile: { ...draft.taxProfile, ...patch }, taxProfileProvenance: `Reviewed for ${draft.targetYear} in this setup. Your saved Tax Profile is not changed.` };
}

/**
 * The federal estimated payment the plan intends for one quarter of its year.
 * Kept in the draft only: it never becomes a payment record. 0 removes it.
 */
export function setSetupPlannedFederalPayment(
  draft: AnnualSetupDraft, quarter: "Q1" | "Q2" | "Q3" | "Q4", amount: number, date: string,
): AnnualSetupDraft {
  const year = draft.targetYear;
  const others = (draft.plannedPayments ?? []).filter((p) => !(p.appliedTaxYear === year && p.quarter === quarter && p.jurisdiction === "federal"));
  const value = money(amount);
  return {
    ...draft,
    plannedPayments: value > 0
      ? [...others, { id: newSetupId(), date, appliedTaxYear: year, quarter, jurisdiction: "federal", amount: value }]
      : others,
  };
}

/** Recurring anticipated income for the year. Forecast only: recorded transactions are never edited. */
export function updateSetupForecastIncome(draft: AnnualSetupDraft, patch: Partial<Omit<SetupForecastIncome, "oneTimeEvents">>): AnnualSetupDraft {
  const clean = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, money(v)]));
  return { ...draft, forecastIncome: { ...draft.forecastIncome, ...clean } };
}

/** A one-time anticipated event (a sale, a bonus outside payroll), kept apart from recurring income. */
export function addSetupOneTimeEvent(draft: AnnualSetupDraft, event?: Partial<Omit<SetupOneTimeEvent, "id">>): AnnualSetupDraft {
  const row: SetupOneTimeEvent = { id: newSetupId(), label: event?.label ?? "", date: event?.date ?? "", amount: money(event?.amount), treatment: event?.treatment === "long_term" ? "long_term" : "ordinary" };
  return { ...draft, forecastIncome: { ...draft.forecastIncome, oneTimeEvents: [...(draft.forecastIncome.oneTimeEvents ?? []), row] } };
}

export function updateSetupOneTimeEvent(draft: AnnualSetupDraft, id: string, patch: Partial<Omit<SetupOneTimeEvent, "id">>): AnnualSetupDraft {
  return {
    ...draft,
    forecastIncome: {
      ...draft.forecastIncome,
      oneTimeEvents: (draft.forecastIncome.oneTimeEvents ?? []).map((e) => (e.id === id ? { ...e, ...patch, ...(patch.amount != null ? { amount: money(patch.amount) } : {}) } : e)),
    },
  };
}

export function removeSetupOneTimeEvent(draft: AnnualSetupDraft, id: string): AnnualSetupDraft {
  return { ...draft, forecastIncome: { ...draft.forecastIncome, oneTimeEvents: (draft.forecastIncome.oneTimeEvents ?? []).filter((e) => e.id !== id) } };
}

/**
 * Page 5 "Apply Recommendation": the recommended Form W-4 Step 4(c) becomes this employer's
 * additional withholding on page 2. Normal withholding is left as entered. An employer that
 * continued unchanged becomes a change from its effective date, so the saved schedule and
 * recorded paychecks stay as they are. Nothing outside the draft changes.
 */
export function applySetupW4Recommendation(draft: AnnualSetupDraft, sourceKey: string, step4c: number): AnnualSetupDraft {
  const target = draft.sources.find((s) => s.key === sourceKey);
  if (!target || target.incomeType !== "w2" || !Number.isFinite(Number(step4c))) return draft;
  const amount = Math.max(0, Math.round(Number(step4c) * 100) / 100);
  const next = target.action === "unchanged" ? setSetupSourceAction(draft, sourceKey, "modify") : draft;
  return updateSetupSource(next, sourceKey, { step4cExtra: amount });
}
