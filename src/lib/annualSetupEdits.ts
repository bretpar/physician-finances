/**
 * Edits to an Annual Financial Setup DRAFT (wizard pages 1 and 2). Pure: every
 * function returns a new draft and nothing here reads or writes companies,
 * schedules, paychecks or tax settings. The draft is turned into a staged
 * plan only by `stageAnnualSetup`.
 */
import {
  newSetupId, newSetupSource, resolveSetupPaycheck,
  type AnnualSetupDraft, type SetupAction, type SetupBenefitChange, type SetupBenefitField,
  type SetupCompany, type SetupSource, type SetupTaxpayer,
} from "./annualSetup";
import type { FilingType } from "./filingTypes";
import type { FsaKind } from "./fsaDeductions";
import type { PaycheckPlanMethod } from "./paycheckPlanMethods";

/** A saved company carried into the draft with no recurring schedule of its own. */
export const isCompanyPlaceholder = (s: SetupSource) => !s.streamId && s.key.startsWith("company:");
/** An income source added in this draft (not a saved schedule, not a saved-company placeholder). */
export const isAddedSource = (s: SetupSource) => !s.streamId && !isCompanyPlaceholder(s);

/** What the user may choose for a source on page 1. */
export function allowedSetupActions(s: SetupSource): SetupAction[] {
  if (s.streamId) return ["unchanged", "modify", "end"];
  return isCompanyPlaceholder(s) ? ["none", "new"] : ["new"];
}

export function updateSetupSource(
  draft: AnnualSetupDraft, key: string, patch: Partial<SetupSource> | ((s: SetupSource) => SetupSource),
): AnnualSetupDraft {
  return { ...draft, sources: draft.sources.map((s) => (s.key !== key ? s : typeof patch === "function" ? patch(s) : { ...s, ...patch })) };
}

/**
 * Choose what happens to a source in the target year. Amounts, company and
 * taxpayer are kept whatever is chosen, so switching back loses nothing; the
 * date moves only between the two defaults (last day of the prior year for an
 * ending, first day of the target year otherwise).
 */
export function setSetupSourceAction(draft: AnnualSetupDraft, key: string, action: SetupAction): AnnualSetupDraft {
  const yearStart = `${draft.targetYear}-01-01`;
  const priorYearEnd = `${draft.targetYear - 1}-12-31`;
  return updateSetupSource(draft, key, (s) => {
    if (!allowedSetupActions(s).includes(action)) return s;
    let effectiveDate = s.effectiveDate;
    if (action === "end" && effectiveDate === yearStart) effectiveDate = priorYearEnd;
    if (action !== "end" && effectiveDate === priorYearEnd) effectiveDate = yearStart;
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

export function removeSetupBenefitChange(source: SetupSource, id: string): SetupSource {
  return { ...source, benefitChanges: (source.benefitChanges ?? []).filter((c) => c.id !== id) };
}
