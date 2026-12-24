/**
 * Annual Financial Setup: the optional yearly review for returning users.
 *
 * Everything here is pure. A DRAFT is a set of choices about existing and new
 * income sources, payroll amounts, retirement classification, the tax profile
 * and anticipated other income for one target year. Nothing in a draft touches
 * active records. `stageAnnualSetup` turns a draft into:
 *
 *   • the staged Planner schedules (existing ones untouched, ended or
 *     followed by a successor; new ones added), which the SAME Planner,
 *     annual preview and tax calculations then read; and
 *   • the activation plan the single database function applies atomically.
 *
 * Schedule changes reuse `planCompensationChange` / `planEndEmployment`, so a
 * change is a new schedule from a date while history keeps reading the old
 * one, and an unchanged source reuses its schedule (never a duplicate).
 * Ids for new companies, schedules and bonuses are generated in the draft, so
 * activating twice inserts nothing twice.
 */
import type { ProjectedBonusEvent, ProjectedIncomeStream } from "@/hooks/useProjectedIncome";
import { planCompensationChange, planEndEmployment } from "./annualEmploymentPlan";
import { planFromAnnualCompensation, planFromPreviousPaycheck, isRepresentativePaycheck, type ConfirmedPaycheckRow, type PaycheckPlanMethod, type AmountProvenance } from "./paycheckPlanMethods";
import { firstPayDateOnOrAfter, fullYearPayDates } from "./paySchedule";
import { EMPLOYEE_SOCIAL_SECURITY_RATE } from "./annualPayrollTax";
import { REGULAR_MEDICARE_TAX_RATE } from "./additionalMedicare";
import { getFederalIncomeTaxWithheld } from "./federalWithholding";
import { MANDATORY_PENSION_TAX_KEY, normalizeFilingType, resolveHealthcarePretaxPayroll, toCanonicalIncomeType, type FilingType } from "./filingTypes";
import { mandatoryPensionPreTax, readPayrollDetail, section125Detail, splitEmployeeDeferral, stripPayrollDetail, withPayrollDetail, type Pension415Treatment, type RetirementFunding, type RetirementKind } from "./payrollDetail";
import { readRetirementFunding, resolveRetirementFundingDefaults } from "./paymentCashTreatment";
import { ANNUAL_ELECTIONS_KEY, companiesForTaxYear, dropElectionFields, mandatoryPensionTaxForYear, mergeCompanyYearElection } from "./companyYearElections";
import { getTodayLocalDateString } from "./localDate";
import { previousPaycheckPlanSource } from "./plannerPaycheckDetail";
import { resolvePaycheckFieldVisibility } from "./paycheckFieldVisibility";
import { withAutomaticPayrollParts, withManualPayrollNote } from "../../supabase/functions/_shared/payrollTaxCore";
import { defaultW4Elections, estimateFederalWithholding, readW4Elections, W4_ELECTIONS_KEY, type W4Elections } from "./federalWithholdingEstimate";
import type { PreviewAmounts, AnnualFinancialPreview } from "./annualFinancialPreview";
import type { PriorYearBasis } from "./safeHarbor";
import { FSA_COLUMN, FSA_KINDS, fsaDefaultsForDate, fsaTotal, plannerFsaNotes, readFsaConfigs, readPlannerFsa, type FsaKind } from "./fsaDeductions";

export const ANNUAL_SETUP_DRAFT_VERSION = 1;
export const ANNUAL_SETUP_STEPS = [
  "Companies and Employment",
  "Income and Paychecks",
  "Retirement Planning",
  "Investments and Tax Profile",
  "Annual Financial Plan",
] as const;

/**
 * none = a saved company with no recurring schedule yet.
 * delete = that company is removed once the plan is approved (never before):
 * deleted when it has no records, otherwise kept in history and closed.
 */
export type SetupAction = "unchanged" | "modify" | "end" | "new" | "none" | "delete";
export type SetupTaxpayer = "primary" | "spouse";
export type SetupIncomeType = "w2" | "1099" | "k1" | "other";

export interface SetupAmount {
  /** copied = from the saved schedule or a confirmed paycheck; entered = typed here; auto = calculated estimate. */
  mode: "copied" | "entered" | "auto";
  amount: number;
}

export interface SetupPayrollFields {
  federal: SetupAmount;
  state: SetupAmount;
  /** Social Security each paycheck. Absent or auto = the standard calculation, which follows the year's limit. */
  socialSecurity?: SetupAmount;
  /** Medicare each paycheck. Absent or auto = the standard calculation. */
  medicare?: SetupAmount;
  retirement: number;
  employerRetirement: number;
  healthcare: number;
  hsa: number;
  dental: number;
  vision: number;
  /** Explicit tax treatment of dental and vision. */
  dentalVisionPretax: boolean;
  /** Other pre-tax deductions (not health, HSA, dental or vision). */
  otherPreTax: number;
  /** General after-tax deductions. */
  postTax: number;
  /** Mandatory employee retirement / pension contribution (never an elective deferral). Tax treatment: `SetupSource.pensionPretax`. */
  pension: number;
  /** Employer pension (defined-benefit) funding. Informational: never deducted, never retirement-account room. */
  employerDb: number;
  /** 1099 / K-1: cash set aside for tax each period. */
  taxReserve: number;
  /** 1099 / K-1: planned business expenses each period. */
  expensePerPeriod: number;
  /** K-1: cash actually distributed each period (separate from the taxable allocation). */
  distributionPerPeriod: number;
}

/** A recurring benefit a dated change can start, change or end (0 = ends). */
export type SetupBenefitField = "healthcare" | "hsa" | "dental" | "vision" | "otherPreTax" | "postTax" | "pension" | "employerDb" | `fsa_${FsaKind}`;

/** From `effectiveDate`, this benefit is `amount` each paycheck. Earlier paychecks keep the amount before it. */
export interface SetupBenefitChange { id: string; field: SetupBenefitField; effectiveDate: string; amount: number }

export interface SetupBonus { id: string; name: string; amount: number; date: string; taxesWithheld: number }

export interface SetupSource {
  key: string;
  /** Existing schedule this source continues, if any. */
  streamId: string | null;
  /** Id of the schedule this source creates (new income, or the successor of a change). */
  successorId: string;
  companyId: string | null;
  companyName: string;
  incomeType: SetupIncomeType;
  taxpayer: SetupTaxpayer;
  action: SetupAction;
  /** modify: first day of the change; end: last pay date; new: first pay date. */
  effectiveDate: string;
  method: PaycheckPlanMethod;
  /** Confirmed paycheck used as the template (previous-paycheck method). */
  representativeEntryId: string | null;
  payFrequency: string;
  customIntervalDays: number | null;
  annualCompensation: number;
  grossPerPaycheck: number;
  grossProvenance: AmountProvenance;
  fields: SetupPayrollFields;
  /** Whether this employer's health premium is taken before tax. */
  healthcarePretax: boolean;
  /** Classification of the employee retirement amount. Empty = unclassified (legacy treatment). */
  retirementKinds: Partial<Record<RetirementKind, number>>;
  retirementConfirmed: boolean;
  /** Saved plan-specific §415 note of the pension contribution. Carried unchanged; nothing here calculates with it. */
  pension415?: Pension415Treatment;
  /**
   * The mandatory contribution is pre-tax: it lowers federal taxable wages (not
   * Social Security or Medicare wages) and is staged inside the schedule's Other
   * Pre-Tax total. Absent/false = post-tax (lowers the deposit only).
   */
  pensionPretax?: boolean;
  /** The treatment was chosen on page 2 (not inherited from a saved schedule or paycheck): only then does approval update the employer's setting. */
  pensionPretaxChosen?: boolean;
  w4: W4Elections;
  /**
   * Form W-4 Step 4(c): additional federal withholding each paycheck at this employer.
   * Always added on top of the normal withholding in `fields.federal` (entered, copied or estimated).
   */
  step4cExtra: number;
  /**
   * `fields.federal` holds the NORMAL withholding only. Absent on a draft saved while an entered
   * amount was the whole federal withholding: `normalizeAnnualSetupDraft` separates it once.
   */
  federalSplit?: boolean;
  bonuses: SetupBonus[];
  /**
   * FSA amounts each paycheck, set explicitly (zero included). A kind left
   * out follows the employer's own FSA settings by date, as in the Planner.
   */
  fsa?: Partial<Record<FsaKind, number>>;
  /** Benefits that begin, change or end on their own dates within this plan. */
  benefitChanges?: SetupBenefitChange[];
  /**
   * Payroll deductions added to this company's paycheck entry in this plan
   * ("Add payroll deduction"). Presentation only: showing or hiding a field
   * never changes an amount; a deduction stops only through a dated change.
   */
  shownDeductions?: SetupBenefitField[];
  /**
   * Employee retirement entered as a percent of gross pay. When set, the
   * amount each paycheck follows the gross pay planned on page 2; null or
   * absent = the dollar amount in `fields.retirement`.
   */
  retirementPercent?: number | null;
  /**
   * Retirement funding methods of the paycheck this source was copied from.
   * They win over the saved schedule's own, part by part, when the plan is staged.
   */
  retirementFunding?: RetirementFunding;
}

export interface SetupNewCompany { id: string; name: string; companyType: FilingType; employeeRole: SetupTaxpayer }

export interface SetupTaxProfile {
  filingStatus: string;
  qualifyingChildrenCount: number;
  otherDependentsCount: number;
  stateOfResidence: string;
  deductionType: "standard" | "itemized";
  itemizedDeductionAmount: number;
  /** Figures of the year BEFORE the target year, for the safe-harbor test. */
  priorYearTax: number | null;
  priorYearAgi: number | null;
  priorYearBasis: PriorYearBasis;
}

export interface SetupOneTimeEvent { id: string; label: string; date: string; amount: number; treatment: "ordinary" | "long_term" }

export interface SetupForecastIncome {
  interest: number;
  ordinaryDividends: number;
  qualifiedDividends: number;
  shortTermGains: number;
  longTermGains: number;
  otherIncome: number;
  oneTimeEvents: SetupOneTimeEvent[];
}

export interface SetupPlannedPayment {
  id: string;
  date: string;
  appliedTaxYear: number;
  quarter: "Q1" | "Q2" | "Q3" | "Q4";
  jurisdiction: "federal" | "state";
  amount: number;
}

export interface SetupDeferralAdjustment { sourceKey: string; effectiveDate: string; perPaycheck: number; id?: string }

export interface AnnualSetupDraft {
  version: number;
  targetYear: number;
  sources: SetupSource[];
  newCompanies: SetupNewCompany[];
  taxProfile: SetupTaxProfile;
  /** Where each prefilled tax-profile value came from, for display. */
  taxProfileProvenance: string;
  forecastIncome: SetupForecastIncome;
  plannedPayments: SetupPlannedPayment[];
  /** Recommended contribution changes the user selected. Applied as dated schedule changes. */
  deferralAdjustments: SetupDeferralAdjustment[];
}

/** The parts of an approved setup the tax estimate reads for its year. */
export interface AnnualSetupAssumptions { taxProfile: SetupTaxProfile; forecastIncome: SetupForecastIncome }

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const pos = (v: unknown) => Math.max(0, n(v));
const cents = (x: number) => Math.round(x * 100) / 100;
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

export const newSetupId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
      });

/* ───────────────────────── Discovery ───────────────────────── */

export interface AnnualSetupRecordRef { target_year: number; status: string }

export interface AnnualSetupTarget {
  targetYear: number;
  /** Show the Dashboard invitation. */
  invite: boolean;
  hasDraft: boolean;
  activated: boolean;
}

/**
 * Which year the setup is for, and whether to invite. From December 15 the
 * target is next year. After January 1 an unfinished setup for the running
 * year keeps its invitation; a finished one, or none, does not invite.
 */
export function resolveAnnualSetupTarget(today: string, records: ReadonlyArray<AnnualSetupRecordRef> = []): AnnualSetupTarget {
  const year = Number(today.slice(0, 4));
  const inWindow = today.slice(5) >= "12-15";
  const targetYear = inWindow ? year + 1 : year;
  const record = records.find((r) => r.target_year === targetYear);
  const activated = record?.status === "active";
  const hasDraft = !!record && !activated;
  return { targetYear, invite: !activated && (inWindow || hasDraft), hasDraft, activated };
}

const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

export function annualSetupCopy(targetYear: number, today: string, hasDraft = false) {
  const started = today >= `${targetYear}-01-01`;
  return {
    heading: `Ready for ${targetYear}?`,
    button: `${hasDraft ? "Continue" : "Start"} ${targetYear} Onboarding`,
    explanation: `Review your employers, paychecks, retirement and tax details for ${targetYear}. Your existing financial information is filled in for you.`,
    finishButton: `Finish ${targetYear} Setup`,
    completionNote: started
      ? `Feel free to update your responses or financial information at any time by visiting Settings → Annual Financial Setup. You can make adjustments throughout ${targetYear} as your financial situation changes.`
      : `Feel free to update your responses or financial information before ${longDate(`${targetYear}-01-01`)}, by visiting Settings → Annual Financial Setup. You can also make adjustments throughout the year as your financial situation changes.`,
  };
}

/* ───────────────────────── Prefill ───────────────────────── */

export interface SetupCompany {
  id: string;
  name: string;
  nickname?: string | null;
  companyType: FilingType | string;
  employeeRole?: SetupTaxpayer | null;
  advancedFieldVisibility?: Record<string, any> | null;
  payFrequency?: string | null;
  currentExtraW4Withholding?: number | null;
  [key: string]: unknown;
}

const emptyFields = (): SetupPayrollFields => ({
  federal: { mode: "auto", amount: 0 },
  state: { mode: "entered", amount: 0 },
  retirement: 0, employerRetirement: 0, healthcare: 0, hsa: 0, dental: 0, vision: 0,
  dentalVisionPretax: true, otherPreTax: 0, postTax: 0, pension: 0, employerDb: 0, taxReserve: 0, expensePerPeriod: 0, distributionPerPeriod: 0,
});

/**
 * Normal federal withholding inside a total that was withheld while a Step 4(c)
 * election applied: the election is taken out once, never below zero.
 */
export const normalFederalWithholding = (totalWithheld: unknown, step4c: unknown): number =>
  cents(Math.max(0, pos(totalWithheld) - pos(step4c)));

export function setupIncomeTypeFor(companyType: string | null | undefined): SetupIncomeType {
  return toCanonicalIncomeType(companyType) as SetupIncomeType;
}

export function newSetupSource(input: {
  targetYear: number;
  company?: SetupCompany | null;
  newCompany?: SetupNewCompany | null;
  filingStatus?: string | null;
}): SetupSource {
  const c = input.company ?? null;
  const nc = input.newCompany ?? null;
  const type = setupIncomeTypeFor(c?.companyType ?? nc?.companyType ?? "w2");
  return {
    key: newSetupId(),
    streamId: null,
    successorId: newSetupId(),
    companyId: c?.id ?? nc?.id ?? null,
    companyName: c?.nickname || c?.name || nc?.name || "",
    incomeType: type,
    taxpayer: (c?.employeeRole ?? nc?.employeeRole ?? "primary") === "spouse" ? "spouse" : "primary",
    action: "new",
    effectiveDate: `${input.targetYear}-01-01`,
    method: "gross_per_paycheck",
    representativeEntryId: null,
    payFrequency: c?.payFrequency || "biweekly",
    customIntervalDays: null,
    annualCompensation: 0,
    grossPerPaycheck: 0,
    grossProvenance: "entered",
    fields: { ...emptyFields(), federal: { mode: type === "w2" ? "auto" : "entered", amount: 0 } },
    healthcarePretax: c ? resolveHealthcarePretaxPayroll(normalizeFilingType(c.companyType as any), c.advancedFieldVisibility) : type === "w2",
    // The employer's treatment for the plan's year (an election approved for that year, else its setting).
    pensionPretax: mandatoryPensionTaxForYear(c?.advancedFieldVisibility, input.targetYear) === "pretax",
    retirementKinds: {},
    retirementConfirmed: false,
    w4: (c && readW4Elections(c.advancedFieldVisibility)) || defaultW4Elections(input.filingStatus),
    // The employer's most recent Step 4(c) election in force for the plan's year; none = 0.
    step4cExtra: pos(c?.currentExtraW4Withholding),
    federalSplit: true,
    bonuses: [],
  };
}

/** The saved schedule's own amounts, as the starting point of a source. */
export function sourceFromStream(stream: ProjectedIncomeStream, company: SetupCompany | null, targetYear: number, filingStatus?: string | null): SetupSource {
  const base = newSetupSource({ targetYear, company, filingStatus });
  const detail = readPayrollDetail(stream.notes);
  const type = setupIncomeTypeFor(stream.company_type);
  const explicitFsa = readPlannerFsa(stream.notes);
  // A pre-tax mandatory contribution is a labelled part of the schedule's pre-tax total.
  const classifiedPreTax = section125Detail(detail) + fsaTotal(explicitFsa) + mandatoryPensionPreTax(detail);
  return {
    ...base,
    key: stream.id,
    ...(Object.keys(explicitFsa).length ? { fsa: explicitFsa } : {}),
    streamId: stream.id,
    companyId: stream.source_id ?? null,
    companyName: company?.nickname || company?.name || stream.company,
    incomeType: type,
    taxpayer: stream.ui_income_subtype === "w2_partner" ? "spouse" : base.taxpayer,
    // A schedule that withholds less than the employer's Step 4(c) election does not carry it yet:
    // the election starts on the plan's first day instead of the schedule continuing without it.
    // Only for a plan started before its year, so no recorded paycheck of that year is in the way.
    action: type === "w2" && getTodayLocalDateString() < `${targetYear}-01-01` && cents(getFederalIncomeTaxWithheld(stream as any)) + 0.005 < base.step4cExtra ? "modify" : "unchanged",
    effectiveDate: `${targetYear}-01-01`,
    payFrequency: stream.pay_frequency,
    customIntervalDays: stream.custom_interval_days ?? null,
    grossPerPaycheck: pos(stream.paycheck_amount),
    grossProvenance: "confirmed",
    fields: {
      // The schedule's amount is the total withheld; the employer's Step 4(c) election is the part inside it.
      federal: { mode: "copied", amount: normalFederalWithholding(getFederalIncomeTaxWithheld(stream as any), type === "w2" ? base.step4cExtra : 0) },
      state: { mode: "copied", amount: pos(stream.state_withholding) },
      retirement: pos(stream.retirement_401k),
      employerRetirement: pos(stream.employer_retirement_contribution),
      healthcare: pos(stream.healthcare_deduction),
      hsa: pos(stream.hsa_contribution),
      dental: pos(detail.dental),
      vision: pos(detail.vision),
      dentalVisionPretax: detail.dentalVisionPretax !== false,
      otherPreTax: cents(Math.max(0, pos(stream.pre_tax_deductions) - classifiedPreTax)),
      postTax: pos(detail.postTax),
      pension: pos(detail.pension),
      employerDb: pos(detail.employerDb),
      taxReserve: pos(stream.additional_tax_reserve),
      expensePerPeriod: pos(stream.forecast_expense_per_period),
      distributionPerPeriod: 0,
    },
    retirementKinds: { ...(detail.ret ?? {}) },
    retirementConfirmed: Object.keys(detail.ret ?? {}).length > 0,
    ...(detail.pension415 ? { pension415: detail.pension415 } : {}),
    // The schedule's own treatment when it carries a contribution; otherwise the employer's setting (in `base`).
    ...(pos(detail.pension) > 0 ? { pensionPretax: detail.pensionPretax === true } : {}),
  };
}

/** Does this schedule still pay in (or after) the target year? */
function continuesInto(stream: ProjectedIncomeStream, year: number): boolean {
  if (!stream.is_active) return false;
  if (stream.pay_frequency === "single" || stream.pay_frequency === "irregular") return false;
  if (!stream.end_date) return true;
  // A schedule that ends before its first pay date of the year (one a new schedule took over from) has nothing left to plan.
  return stream.end_date >= `${year}-01-01` && firstPayDateOnOrAfter(stream, `${year}-01-01`) != null;
}

export interface SetupTaxSettings {
  filingStatus?: string | null;
  qualifyingChildrenCount?: number | null;
  otherDependentsCount?: number | null;
  stateOfResidence?: string | null;
  deductionType?: string | null;
  itemizedDeductionAmount?: number | null;
  priorYearTaxInputs?: Record<string, { priorYearTax?: number | null; priorYearAgi?: number | null; basis?: string } | undefined> | null;
}

export function prefillAnnualSetupDraft(input: {
  targetYear: number;
  streams: ReadonlyArray<ProjectedIncomeStream>;
  companies: ReadonlyArray<SetupCompany>;
  taxSettings?: SetupTaxSettings | null;
  /** The app's own estimate of the year before the target year, offered as an estimated prior-year figure. */
  priorYearEstimate?: { tax: number | null; agi: number | null } | null;
  /** Companies closed on January 1 of the target year: listed only when a schedule still pays. */
  closedCompanyIds?: ReadonlySet<string> | null;
}): AnnualSetupDraft {
  const ts = input.taxSettings ?? {};
  // Employer elections are read as they stand in the target year.
  const yearCompanies = companiesForTaxYear(input.companies, input.targetYear);
  const companyById = new Map(yearCompanies.map((c) => [c.id, c] as const));
  const sources: SetupSource[] = [];
  const withSchedule = new Set<string>();
  for (const s of input.streams) {
    if (!continuesInto(s, input.targetYear)) continue;
    const company = s.source_id ? companyById.get(s.source_id) ?? null : null;
    sources.push(sourceFromStream(s, company, input.targetYear, ts.filingStatus));
    if (s.source_id) withSchedule.add(s.source_id);
  }
  // Saved employers and businesses with no recurring schedule are listed too, so nothing is retyped.
  for (const c of yearCompanies) {
    if (withSchedule.has(c.id) || input.closedCompanyIds?.has(c.id)) continue;
    sources.push({ ...newSetupSource({ targetYear: input.targetYear, company: c, filingStatus: ts.filingStatus }), key: `company:${c.id}`, action: "none" });
  }
  const saved = ts.priorYearTaxInputs?.[String(input.targetYear)];
  const hasSaved = saved && (saved.priorYearTax != null || saved.priorYearAgi != null);
  const est = input.priorYearEstimate;
  return {
    version: ANNUAL_SETUP_DRAFT_VERSION,
    targetYear: input.targetYear,
    sources,
    newCompanies: [],
    taxProfile: {
      filingStatus: ts.filingStatus || "single",
      qualifyingChildrenCount: pos(ts.qualifyingChildrenCount),
      otherDependentsCount: pos(ts.otherDependentsCount),
      stateOfResidence: ts.stateOfResidence || "",
      deductionType: ts.deductionType === "itemized" ? "itemized" : "standard",
      itemizedDeductionAmount: pos(ts.itemizedDeductionAmount),
      priorYearTax: hasSaved ? saved!.priorYearTax ?? null : est?.tax ?? null,
      priorYearAgi: hasSaved ? saved!.priorYearAgi ?? null : est?.agi ?? null,
      priorYearBasis: hasSaved && saved!.basis === "final" ? "final" : "estimated",
    },
    taxProfileProvenance: hasSaved
      ? "Filled in from your current Tax Profile and the prior-year figures you saved."
      : est && (est.tax != null || est.agi != null)
        ? `Filled in from your current Tax Profile. Prior-year figures are PaycheckMD's estimate for ${input.targetYear - 1}, not a filed return.`
        : "Filled in from your current Tax Profile.",
    forecastIncome: { interest: 0, ordinaryDividends: 0, qualifiedDividends: 0, shortTermGains: 0, longTermGains: 0, otherIncome: 0, oneTimeEvents: [] },
    plannedPayments: [],
    deferralAdjustments: [],
  };
}

function carriedPension(saved: SetupSource, fallback: AnnualSetupDraft): { pension415?: Pension415Treatment; fields: Partial<SetupPayrollFields> } {
  const fresh = fallback.sources.find((f) => f.key === saved.key);
  if (!fresh || (saved.fields as Partial<SetupPayrollFields> | undefined)?.pension !== undefined) return { fields: {} };
  return {
    ...(fresh.pension415 ? { pension415: fresh.pension415 } : {}),
    fields: { pension: fresh.fields.pension, employerDb: fresh.fields.employerDb },
  };
}

/**
 * A draft saved while an entered or copied federal amount was the WHOLE withholding (Step 4(c) was
 * added only to a Form W-4 estimate): the Step 4(c) amount is taken out once, so the total stays.
 */
function splitLegacyFederal(s: SetupSource): SetupSource {
  if (s.federalSplit) return s;
  const fed = s.fields?.federal;
  if (s.incomeType !== "w2" || !fed || fed.mode === "auto") return { ...s, federalSplit: true };
  return { ...s, federalSplit: true, fields: { ...s.fields, federal: { ...fed, amount: normalFederalWithholding(fed.amount, s.step4cExtra) } } };
}

/** Read a saved draft defensively: anything missing falls back to a fresh prefill value. */
export function normalizeAnnualSetupDraft(raw: unknown, fallback: AnnualSetupDraft): AnnualSetupDraft {
  if (!raw || typeof raw !== "object") return fallback;
  const r = raw as Partial<AnnualSetupDraft>;
  if (!Array.isArray(r.sources)) return fallback;
  return {
    ...fallback,
    ...r,
    version: ANNUAL_SETUP_DRAFT_VERSION,
    targetYear: fallback.targetYear,
    // A draft saved before pension amounts existed takes them from its saved schedule, so staging never drops them.
    sources: r.sources.map(splitLegacyFederal).map((s) => ({ ...s, ...(s.pensionPretax == null ? { pensionPretax: fallback.sources.find((f) => f.key === s.key)?.pensionPretax ?? false } : {}), ...carriedPension(s, fallback), fields: { ...emptyFields(), ...(s.fields ?? {}), ...carriedPension(s, fallback).fields }, bonuses: s.bonuses ?? [], benefitChanges: s.benefitChanges ?? [], retirementKinds: s.retirementKinds ?? {}, w4: { ...defaultW4Elections(), ...(s.w4 ?? {}) } })),
    newCompanies: r.newCompanies ?? [],
    taxProfile: { ...fallback.taxProfile, ...(r.taxProfile ?? {}) },
    forecastIncome: { ...fallback.forecastIncome, ...(r.forecastIncome ?? {}), oneTimeEvents: r.forecastIncome?.oneTimeEvents ?? [] },
    plannedPayments: r.plannedPayments ?? [],
    deferralAdjustments: r.deferralAdjustments ?? [],
  };
}

/**
 * Saved schedules the draft does not know about yet (added in the Planner
 * after the draft was started) are appended as "continue unchanged"; sources
 * whose schedule no longer exists are dropped. Nothing else is touched.
 */
export function reconcileDraftWithSchedules(draft: AnnualSetupDraft, fresh: AnnualSetupDraft, approved?: unknown): AnnualSetupDraft {
  const known = new Set(draft.sources.map((s) => s.streamId).filter(Boolean) as string[]);
  const freshStreamIds = new Set(fresh.sources.map((s) => s.streamId).filter(Boolean) as string[]);
  const freshCompanyIds = new Set(fresh.sources.map((s) => s.companyId).filter(Boolean) as string[]);
  // A saved-company placeholder with nothing planned, whose company is gone (deleted, or closed for the year), is dropped.
  // One with income planned on it is kept: its edits are the user's.
  const placeholderGone = (s: SetupSource) =>
    !s.streamId && s.key.startsWith("company:") && (s.action === "none" || s.action === "delete") && !!s.companyId && !freshCompanyIds.has(s.companyId);
  const kept = draft.sources.filter((s) => (s.streamId ? freshStreamIds.has(s.streamId) : !placeholderGone(s)));
  const companiesCovered = new Set(kept.map((s) => s.companyId).filter(Boolean) as string[]);
  const added = fresh.sources.filter((s) => (s.streamId ? !known.has(s.streamId) : !!s.companyId && !companiesCovered.has(s.companyId)));
  // A placeholder for a company that now has a schedule is no longer needed.
  const scheduled = new Set([...kept, ...added].filter((s) => s.streamId).map((s) => s.companyId));
  const approvedSources = Array.isArray((approved as Partial<AnnualSetupDraft> | null | undefined)?.sources) ? (approved as AnnualSetupDraft).sources : [];
  const freshByStream = new Map(fresh.sources.filter((s) => s.streamId).map((s) => [s.streamId!, s] as const));
  const hydrated = kept.map((s) => {
    const live = s.streamId ? freshByStream.get(s.streamId) : undefined;
    const last = approvedSources.find((a) => a?.key === s.key);
    return live && last ? hydrateApprovedDeductions(s, last, live) : s;
  });
  return { ...draft, sources: [...hydrated, ...added].filter((s) => (s.action !== "none" && s.action !== "delete") || !scheduled.has(s.companyId)) };
}

const HYDRATED_FIELDS = ["healthcare", "hsa", "dental", "vision", "otherPreTax", "postTax", "pension", "employerDb"] as const;
const sameAmount = (a: unknown, b: unknown) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.005;

/**
 * Deductions of a source whose plan is approved, read back from the schedule the approval wrote.
 * A deduction the draft still holds exactly as it was approved follows the schedule (an approved
 * dated change is part of it); one edited since approval (a typed $0 included) is the user's and stays.
 */
function hydrateApprovedDeductions(source: SetupSource, approved: SetupSource, live: SetupSource): SetupSource {
  const fields = { ...source.fields };
  let changed = false;
  for (const k of HYDRATED_FIELDS) {
    if ((k === "pension" || k === "employerDb") && source.incomeType !== "w2") continue;
    if (!sameAmount(fields[k], approved.fields?.[k]) || sameAmount(fields[k], live.fields[k])) continue;
    fields[k] = live.fields[k];
    changed = true;
  }
  const fsa: Partial<Record<FsaKind, number>> = { ...(source.fsa ?? {}) };
  for (const k of FSA_KINDS) {
    const mine = source.fsa?.[k];
    const was = approved.fsa?.[k];
    const now = live.fsa?.[k];
    const untouched = mine == null ? was == null : was != null && sameAmount(mine, was);
    if (!untouched || now == null || (mine != null && sameAmount(mine, now))) continue;
    fsa[k] = now;
    changed = true;
  }
  if (!changed) return source;
  return { ...source, fields, ...(Object.keys(fsa).length ? { fsa } : {}) };
}

/* ─────────────────── Representative paychecks ─────────────────── */

export interface RepresentativeCandidate { entry: ConfirmedPaycheckRow & { id: string }; reason: string | null }

/** How many recent paychecks "Copy a previous paycheck" offers. */
export const REPRESENTATIVE_PAYCHECK_LIMIT = 12;

const NOT_COUNTED_STATUS = new Set(["merged", "deleted", "unlinked"]);

/**
 * The most recent recorded paychecks of one employer that can serve as the
 * template, newest first. They are the ledger rows as they stand now, so a
 * Planner paycheck that was recorded and later corrected shows its corrected
 * amounts. January of the plan year counts once it is recorded; a pay change
 * during the year does not push the newer paychecks out.
 * Left out: Planner estimates still awaiting review, planned (not received)
 * rows, bank imports without payroll detail, bonuses and catch-up entries.
 * `planFromPreviousPaycheck` separately restores amounts that were only low
 * because an annual limit was reached (typical of December).
 */
export function representativePaycheckCandidates(
  entries: ReadonlyArray<Record<string, any>>,
  source: Pick<SetupSource, "companyId" | "companyName"> & { representativeEntryId?: string | null },
  /** Kept for callers; the list is no longer cut at the start of this year. */
  _targetYear?: number,
  options: { today?: string; companyNames?: ReadonlyArray<string | null | undefined>; limit?: number } = {},
): RepresentativeCandidate[] {
  const today = options.today ?? getTodayLocalDateString();
  const names = new Set([source.companyName, ...(options.companyNames ?? [])].map((v) => String(v ?? "").trim().toLowerCase()).filter(Boolean));
  const nameMatches = (e: Record<string, any>) => names.has(String(e.company || "").trim().toLowerCase());
  const own = entries.filter((e) => {
    if (!isDate(e.income_date) || e.income_date > today) return false;
    if (source.companyId ? e.source_id !== source.companyId && !(e.source_id == null && nameMatches(e)) : !nameMatches(e)) return false;
    if (e.source_bucket === "business" || e.is_actual === false) return false;
    if (NOT_COUNTED_STATUS.has(String(e.status ?? "").toLowerCase())) return false;
    if (/\(bonus\)|\bbonus\b/i.test(`${e.name ?? ""} ${e.notes ?? ""}`) || e.entry_kind === "ytd_catchup") return false;
    return isRepresentativePaycheck(e as ConfirmedPaycheckRow);
  });
  const newestFirst = [...own].sort((a, b) =>
    String(b.income_date).localeCompare(String(a.income_date)) || String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")));
  const limit = Math.max(1, options.limit ?? REPRESENTATIVE_PAYCHECK_LIMIT);
  const recent = newestFirst.slice(0, limit);
  // A reopened draft keeps showing the paycheck it was copied from, however old.
  const chosen = source.representativeEntryId ? newestFirst.find((e) => e.id === source.representativeEntryId) : undefined;
  if (chosen && !recent.includes(chosen)) recent.push(chosen);
  return recent.map((e) => ({
    entry: e as ConfirmedPaycheckRow & { id: string },
    reason: String(e.income_date).slice(5, 7) === "12" ? "December paycheck: amounts reduced by an annual limit are restored." : null,
  }));
}

/** Fill a source from a confirmed paycheck (method 1). Returns null when the paycheck cannot be used. */
export function applyRepresentativePaycheck(
  source: SetupSource,
  paycheck: ConfirmedPaycheckRow & { id: string },
  sameEmployerPaychecks: ReadonlyArray<ConfirmedPaycheckRow>,
  /**
   * The employer's Step 4(c) election in force when the paycheck was paid. It is the part of the
   * recorded federal amount that is additional withholding. Unknown = the source's own additional amount.
   */
  recordedStep4c?: number | null,
): { source: SetupSource; notes: string[] } | null {
  const plan = planFromPreviousPaycheck({ paycheck, sameEmployerPaychecks, healthcarePretax: source.healthcarePretax });
  if (!plan) return null;
  const f = plan.fields;
  // The paycheck's own classifications (traditional / Roth split, pension, employer pension funding),
  // read by the rule the Planner's "Copy a previous paycheck" uses.
  const detail = readPayrollDetail(previousPaycheckPlanSource(paycheck as any, pos(f.retirement_401k?.amount), sameEmployerPaychecks as any).notes);
  // FSA recorded on the paycheck stays classified (it is inside the pre-tax total).
  // Every kind is written (0 when the paycheck has none) so a paycheck copied earlier leaves nothing behind.
  const paycheckFsa: Partial<Record<FsaKind, number>> = {};
  for (const k of FSA_KINDS) paycheckFsa[k] = pos((paycheck as any)[FSA_COLUMN[k]]);
  const replacesFsa = source.incomeType === "w2" || source.fsa != null || fsaTotal(paycheckFsa) > 0;
  const classified = section125Detail(detail) + fsaTotal(paycheckFsa) + mandatoryPensionPreTax(detail);
  const copied: SetupSource = {
    ...source,
    ...(replacesFsa ? { fsa: paycheckFsa } : {}),
    method: "previous_paycheck",
    representativeEntryId: paycheck.id,
    // The paycheck's own funding methods (how each contribution reaches the plan); none = the schedule's or company's.
    retirementFunding: readRetirementFunding(String((paycheck as any).notes ?? "")),
    federalSplit: true,
    grossPerPaycheck: plan.grossPerPaycheck,
    grossProvenance: "confirmed",
    fields: {
      ...source.fields,
      // The amounts actually withheld on the paycheck. An estimate from Form W-4 is a choice made afterwards.
      // Federal: the recorded amount less the Step 4(c) election inside it. The plan's own additional
      // withholding (`step4cExtra`) is added back once, so it is never counted twice.
      federal: {
        mode: "copied",
        amount: normalFederalWithholding(f.federal_withholding?.amount, source.incomeType === "w2" ? recordedStep4c ?? source.step4cExtra : 0),
      },
      state: { mode: "copied", amount: pos(f.state_withholding?.amount) },
      socialSecurity: { mode: "auto", amount: 0 },
      medicare: { mode: "auto", amount: 0 },
      retirement: pos(f.retirement_401k?.amount),
      employerRetirement: pos(f.employer_retirement_contribution?.amount),
      healthcare: pos(f.healthcare_deduction?.amount),
      hsa: pos(f.hsa_contribution?.amount),
      dental: pos(detail.dental),
      vision: pos(detail.vision),
      dentalVisionPretax: detail.dentalVisionPretax !== false,
      otherPreTax: cents(Math.max(0, pos(f.pre_tax_deductions?.amount) - classified)),
      postTax: pos(detail.postTax),
      pension: pos(detail.pension),
      employerDb: pos(detail.employerDb),
    },
    pension415: detail.pension415,
    // A recorded contribution keeps the treatment it was recorded with; with none, the source's stays.
    ...(pos(detail.pension) > 0 ? { pensionPretax: detail.pensionPretax === true } : {}),
    // The copied paycheck's own plan labels; none means all of it is traditional.
    retirementKinds: { ...(detail.ret ?? {}) },
    ...(Object.keys(detail.ret ?? {}).length ? { retirementConfirmed: true } : {}),
  };
  // Social Security and Medicare: the recorded amount is kept when it differs from the standard calculation.
  // One the calculation reproduces, or one an annual limit had changed, stays calculated so the new year's limits apply.
  const standard = resolveSetupPaycheck(copied, Number(String(paycheck.income_date).slice(0, 4)) || 0);
  const recorded = (plan: { amount: number; provenance: AmountProvenance } | undefined, calculated: number): SetupAmount =>
    plan && plan.provenance === "confirmed" && plan.amount > 0 && Math.abs(plan.amount - calculated) > 0.02
      ? { mode: "copied", amount: plan.amount } : { mode: "auto", amount: 0 };
  copied.fields.socialSecurity = recorded(f.ss_withholding, standard.socialSecurity);
  copied.fields.medicare = recorded(f.medicare_withholding, standard.medicare);
  // Every deduction the paycheck carries is shown for editing, whatever the employer's field settings hide.
  if (source.incomeType === "w2") {
    const used = SETUP_BENEFIT_FIELDS.filter((b) => (b.startsWith("fsa_") ? pos(paycheckFsa[b.slice(4) as FsaKind]) : pos((copied.fields as any)[b])) > 0);
    copied.shownDeductions = [...new Set([...(source.shownDeductions ?? []), ...used])];
  }
  return { notes: plan.notes, source: copied };
}

/* ─────────────────── One paycheck of a source ─────────────────── */

export interface SetupPaycheckPreview {
  gross: number;
  payDatesInYear: number | null;
  /** Total federal withholding: normal plus additional. */
  federal: number;
  /** Normal federal withholding (entered, copied or the Form W-4 estimate), before Step 4(c). */
  federalNormal: number;
  /** Additional Form W-4 Step 4(c) withholding. */
  federalAdditional: number;
  federalProvenance: AmountProvenance;
  /** An automatic federal estimate was asked for but is not available: the last known amount is kept. */
  federalEstimateMissing: string | null;
  state: number;
  socialSecurity: number;
  medicare: number;
  /** An amount entered or copied for every paycheck: kept exactly, the year's limit is not applied to it. */
  socialSecurityFixed: boolean;
  medicareFixed: boolean;
  retirement: number;
  employerRetirement: number;
  healthcare: number;
  hsa: number;
  /** Other pre-tax including pre-tax dental and vision (the schedule's Other Pre-Tax total). */
  preTaxTotal: number;
  postTax: number;
  /** Mandatory employee retirement / pension contribution, either treatment. Never an elective deferral. */
  pension: number;
  /** Its pre-tax part: INSIDE `preTaxTotal` (lowers federal wages, not FICA wages), so never subtracted on its own. */
  pensionPreTax: number;
  /** Employer pension funding: informational, never deducted. */
  employerDb: number;
  /** Plan classification of `retirement` (after a percent election is applied). */
  retirementKinds: Partial<Record<RetirementKind, number>>;
  /** Wages subject to federal income tax this period. */
  federalTaxableWages: number;
  ficaWages: number;
  net: number;
  /**
   * FSA taken from the employer's own FSA settings (kinds not set explicitly
   * in the plan). Inside `preTaxTotal` and the wage figures here; the Planner
   * adds it per pay date, so the staged schedule stores the total without it.
   */
  automaticFsa: number;
}

const kindTotal = (kinds: Partial<Record<RetirementKind, number>> | null | undefined) =>
  Object.values(kinds ?? {}).reduce((s, v) => s + pos(v), 0);

/** Classified amounts rescaled to a new total, keeping each plan's share. Unclassified stays unclassified. */
function scaleRetirementKinds(kinds: Partial<Record<RetirementKind, number>> | null | undefined, total: number): Partial<Record<RetirementKind, number>> {
  const keys = Object.keys(kinds ?? {}) as RetirementKind[];
  const classified = kindTotal(kinds);
  if (classified <= 0) return { ...(kinds ?? {}) };
  const out: Partial<Record<RetirementKind, number>> = {};
  let left = cents(total);
  keys.forEach((k, i) => {
    const v = i === keys.length - 1 ? left : Math.min(left, cents(total * pos(kinds![k]) / classified));
    out[k] = cents(Math.max(0, v));
    left = cents(left - out[k]!);
  });
  return out;
}

/**
 * The employee retirement amount of one paycheck and its plan classification.
 * A percent election follows the gross pay; a dollar election is used as
 * entered. Nothing is capped at an annual limit here or anywhere else.
 */
export function resolveSetupRetirement(source: Pick<SetupSource, "fields" | "retirementKinds" | "retirementPercent">, gross: number): {
  total: number; kinds: Partial<Record<RetirementKind, number>>;
} {
  const pct = source.retirementPercent;
  if (pct == null || !Number.isFinite(Number(pct))) return { total: pos(source.fields.retirement), kinds: source.retirementKinds ?? {} };
  const total = cents(pos(gross) * pos(pct) / 100);
  return { total, kinds: scaleRetirementKinds(source.retirementKinds, total) };
}

/** The source with a new dollar retirement amount each paycheck; plan shares are kept. */
export function withSetupRetirementTotal(source: SetupSource, amount: number): SetupSource {
  const total = cents(pos(amount));
  return { ...source, retirementPercent: null, retirementKinds: scaleRetirementKinds(source.retirementKinds, total), fields: { ...source.fields, retirement: total } };
}

/** The employer's own dated FSA amounts for a pay date (W-2 only). Field visibility plays no part. */
export function setupEmployerFsa(source: Pick<SetupSource, "incomeType">, company: Pick<SetupCompany, "advancedFieldVisibility"> | null | undefined, date: string): Record<FsaKind, number> | undefined {
  return source.incomeType === "w2" && company ? fsaDefaultsForDate(readFsaConfigs(company.advancedFieldVisibility), date) : undefined;
}

export function resolveSetupPaycheck(
  source: SetupSource, taxYear: number, scheduleStart?: string,
  /** Employer FSA settings for this pay date; used for every kind the plan does not set explicitly. */
  employerFsa?: Partial<Record<FsaKind, number>>,
): SetupPaycheckPreview {
  const f = source.fields;
  const isW2 = source.incomeType === "w2";
  const anchor = scheduleStart || (isDate(source.effectiveDate) ? source.effectiveDate : `${taxYear}-01-01`);
  const schedule = { start_date: anchor, pay_frequency: source.payFrequency, custom_interval_days: source.customIntervalDays };
  const annual = source.method === "annual_compensation"
    ? planFromAnnualCompensation({ annualCompensation: source.annualCompensation, schedule, taxYear })
    : null;
  const gross = cents(source.method === "annual_compensation" ? annual?.grossPerPaycheck ?? 0 : pos(source.grossPerPaycheck));
  const dvPre = f.dentalVisionPretax ? pos(f.dental) + pos(f.vision) : 0;
  const automaticFsa = isW2 && employerFsa
    ? cents(FSA_KINDS.reduce((sum, k) => sum + (source.fsa?.[k] == null ? pos(employerFsa[k]) : 0), 0))
    : 0;
  const fsa = isW2 ? cents(fsaTotal(source.fsa ?? {}) + automaticFsa) : 0;
  const pension = isW2 ? pos(f.pension) : 0;
  const pensionPreTax = source.pensionPretax === true ? pension : 0;
  const pensionAfterTax = cents(pension - pensionPreTax);
  const preTaxTotal = cents(pos(f.otherPreTax) + dvPre + fsa + pensionPreTax);
  const postTax = cents(pos(f.postTax) + (f.dentalVisionPretax ? 0 : pos(f.dental) + pos(f.vision)));
  const ret = resolveSetupRetirement(source, gross);
  const split = splitEmployeeDeferral(ret.total, { ret: ret.kinds });
  const traditional = split.sharedTraditional + split.gov457Traditional;
  const healthPre = isW2 && source.healthcarePretax ? pos(f.healthcare) : 0;
  const federalTaxableWages = cents(Math.max(0, gross - (isW2 ? traditional + preTaxTotal + pos(f.hsa) + healthPre : 0)));
  const ficaWages = isW2 ? cents(Math.max(0, gross - pos(f.hsa) - dvPre - fsa - healthPre)) : 0;

  let federalNormal = pos(f.federal.amount);
  let federalProvenance: AmountProvenance = f.federal.mode === "copied" ? "confirmed" : "entered";
  let federalEstimateMissing: string | null = null;
  if (isW2 && f.federal.mode === "auto") {
    const est = estimateFederalWithholding({
      taxYear, taxableWagesPerPeriod: federalTaxableWages, payFrequency: source.payFrequency,
      customIntervalDays: source.customIntervalDays, w4: source.w4, step4cExtraPerPeriod: 0,
    });
    if ("reason" in est) federalEstimateMissing = est.reason;
    else { federalNormal = est.perPaycheck; federalProvenance = "estimate"; }
  }
  // Step 4(c) is added once, whichever way the normal amount was set (an intentional $0 included).
  const federalAdditional = isW2 ? cents(pos(source.step4cExtra)) : 0;
  const federal = cents(federalNormal + federalAdditional);
  const fixedAmount = (a?: SetupAmount) => (isW2 && a && a.mode !== "auto" ? cents(pos(a.amount)) : null);
  const fixedSs = fixedAmount(f.socialSecurity);
  const fixedMedicare = fixedAmount(f.medicare);
  const socialSecurity = isW2 ? fixedSs ?? cents(ficaWages * EMPLOYEE_SOCIAL_SECURITY_RATE) : 0;
  const medicare = isW2 ? fixedMedicare ?? cents(ficaWages * REGULAR_MEDICARE_TAX_RATE) : 0;
  const state = pos(f.state.amount);
  const net = cents(Math.max(0, gross - federal - state - socialSecurity - medicare - ret.total - preTaxTotal - pos(f.healthcare) - pos(f.hsa) - postTax - pensionAfterTax));
  return {
    gross,
    payDatesInYear: source.payFrequency === "single" || source.payFrequency === "irregular" ? null : fullYearPayDates(schedule, taxYear).length,
    federal, federalNormal: cents(federalNormal), federalAdditional, federalProvenance, federalEstimateMissing,
    state, socialSecurity, medicare, socialSecurityFixed: fixedSs != null, medicareFixed: fixedMedicare != null,
    retirement: ret.total, retirementKinds: ret.kinds, employerRetirement: pos(f.employerRetirement),
    healthcare: pos(f.healthcare), hsa: pos(f.hsa), preTaxTotal, postTax, pension, pensionPreTax, employerDb: isW2 ? pos(f.employerDb) : 0, federalTaxableWages, ficaWages, net, automaticFsa,
  };
}

/* ─────────────────────────── Staging ─────────────────────────── */

export interface SetupIssue { sourceKey: string | null; level: "blocking" | "note"; message: string }

export interface ActivationPlan {
  new_companies: Array<Record<string, unknown>>;
  end_streams: Array<{ id: string; end_date: string }>;
  update_streams: Array<{ id: string; fields: Record<string, unknown> }>;
  new_streams: Array<{ id: string; source_id: string | null; fields: Record<string, unknown> }>;
  new_bonuses: Array<Record<string, unknown>>;
  company_meta: Array<{ id: string; patch: Record<string, unknown>; employee_role?: string; current_extra_w4_withholding?: number }>;
  prior_year_tax_input: { priorYearTax: number | null; priorYearAgi: number | null; basis: PriorYearBasis } | null;
}

export interface StagedAnnualSetup {
  streams: ProjectedIncomeStream[];
  bonuses: ProjectedBonusEvent[];
  companies: SetupCompany[];
  plan: ActivationPlan;
  issues: SetupIssue[];
  /** One resolved paycheck per source that produces a schedule. */
  paychecks: Record<string, SetupPaycheckPreview>;
  /** Schedule id each source ends up reading in the staged plan (for the preview's per-source rows). */
  streamIdBySource: Record<string, string | null>;
  /** Every schedule a source reads in the staged plan: the saved one, its successor and any dated benefit segments. */
  streamIdsBySource: Record<string, string[]>;
  /** The source's amounts as each schedule this plan writes carries them (dated benefit changes applied up to that schedule). */
  sourceByStream?: Record<string, SetupSource>;
}

const BENEFIT_LABEL: Record<SetupBenefitField, string> = {
  healthcare: "Healthcare premium", hsa: "HSA", dental: "Dental", vision: "Vision", otherPreTax: "Other pre-tax", postTax: "Post-tax",
  pension: "Mandatory employee retirement / pension contribution", employerDb: "Employer pension funding",
  fsa_health: "Health FSA", fsa_dependent_care: "Dependent Care FSA", fsa_limited_purpose: "Limited Purpose FSA",
};
export const SETUP_BENEFIT_FIELDS = Object.keys(BENEFIT_LABEL) as SetupBenefitField[];
export const setupBenefitLabel = (field: SetupBenefitField) => BENEFIT_LABEL[field];

/** The company field preference that shows each deduction in paycheck entry. */
const BENEFIT_VISIBILITY_KEY = (field: SetupBenefitField): string =>
  field === "healthcare" ? "healthcare_deduction" : field === "hsa" ? "hsa_contribution"
    : field === "postTax" ? "after_tax_deductions" : field === "pension" ? "mandatory_pension"
      : field === "employerDb" ? "employer_db_pension" : "pre_tax_deductions";

/** Field preferences this plan approves for the company: deductions added to its paycheck entry stay shown. */
export function approvedFieldPreferences(source: SetupSource): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (source.incomeType !== "w2") return out;
  for (const field of source.shownDeductions ?? []) out[BENEFIT_VISIBILITY_KEY(field)] = true;
  return out;
}

const fsaKindOf = (field: SetupBenefitField): FsaKind | null => (field.startsWith("fsa_") ? (field.slice(4) as FsaKind) : null);

/** A dated change of one recurring amount: a benefit, or the employee retirement contribution. */
type DatedSetupChange = Omit<SetupBenefitChange, "field"> & { field: SetupBenefitField | "retirement" };
const changeLabel = (field: DatedSetupChange["field"]) => (field === "retirement" ? "Retirement contribution" : BENEFIT_LABEL[field] ?? "Benefit");

/** The source as it stands once these benefit amounts apply. Nothing else changes. */
export function applyBenefitChanges(source: SetupSource, changes: ReadonlyArray<DatedSetupChange>): SetupSource {
  let next = source;
  for (const c of changes) {
    if (c.field === "retirement") { next = withSetupRetirementTotal(next, c.amount); continue; }
    const kind = fsaKindOf(c.field);
    next = kind
      ? { ...next, fsa: { ...(next.fsa ?? {}), [kind]: pos(c.amount) } }
      : { ...next, fields: { ...next.fields, [c.field]: pos(c.amount) } };
  }
  return next;
}

/** Benefit changes of one source grouped by start date, earliest first. */
function benefitChangeGroups(source: SetupSource, extra: ReadonlyArray<DatedSetupChange> = []): Array<{ date: string; changes: DatedSetupChange[] }> {
  const byDate = new Map<string, DatedSetupChange[]>();
  for (const c of [...(source.benefitChanges ?? []), ...extra]) byDate.set(c.effectiveDate, [...(byDate.get(c.effectiveDate) ?? []), c]);
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, changes]) => ({ date, changes }));
}

function sourceKindFor(companyType: FilingType): string {
  if (companyType === "w2") return "w2_employer";
  if (companyType === "k1_partnership") return "k1_partnership";
  if (companyType === "scorp_w2" || companyType === "scorp_distribution") return "s_corp";
  if (companyType === "other") return "other_business";
  return "1099_schedule_c";
}

function streamFieldsFor(source: SetupSource, p: SetupPaycheckPreview, startDate: string, baseNotes: string, fund?: RetirementFunding, healthNondeductible?: boolean): Record<string, unknown> {
  const isW2 = source.incomeType === "w2";
  const f = source.fields;
  return {
    company: source.companyName,
    company_type: source.incomeType,
    ui_income_subtype: isW2 ? (source.taxpayer === "spouse" ? "w2_partner" : "w2_user") : source.incomeType === "1099" ? "1099_schedule_c" : source.incomeType === "k1" ? "k1_partnership" : "other_income",
    pay_frequency: source.payFrequency,
    custom_interval_days: source.payFrequency === "custom" ? source.customIntervalDays || 14 : null,
    start_date: startDate,
    end_date: null,
    paycheck_amount: p.gross,
    // Tax = federal income tax + Social Security + Medicare; state stays separate.
    taxes_withheld: cents(p.federal + p.socialSecurity + p.medicare),
    federal_withholding: p.federal,
    state_withholding: p.state,
    ss_withholding: p.socialSecurity,
    medicare_withholding: p.medicare,
    retirement_401k: p.retirement,
    employer_retirement_contribution: p.employerRetirement,
    // Employer-setting FSA is added per pay date by the Planner, never stored twice.
    pre_tax_deductions: cents(p.preTaxTotal - p.automaticFsa),
    healthcare_deduction: p.healthcare,
    hsa_contribution: p.hsa,
    additional_tax_reserve: isW2 ? 0 : pos(f.taxReserve),
    forecast_expense_per_period: source.incomeType === "1099" || source.incomeType === "k1" ? pos(f.expensePerPeriod) : 0,
    notes: setupPayrollTreatmentNotes(p, withPayrollDetail(isW2 && source.fsa ? plannerFsaNotes(baseNotes, { ...readPlannerFsa(baseNotes), ...source.fsa }) : baseNotes, {
      dental: f.dental, vision: f.vision, dentalVisionPretax: f.dentalVisionPretax, postTax: f.postTax,
      ret: p.retirementKinds,
      ...(isW2 ? { pension: p.pension, pensionPretax: p.pensionPreTax > 0, pension415: source.pension415, employerDb: p.employerDb } : {}),
      // The saved schedule's own funding methods carry to its successor; a new source follows its company's defaults.
      ...(fund ? { fund } : {}),
      // The saved schedule's 1099 / K-1 health insurance treatment carries to its successor.
      ...(!isW2 && healthNondeductible ? { healthNondeductible: true } : {}),
    })),
  };
}

/**
 * Social Security or Medicare entered for every paycheck is marked on the
 * schedule with the Planner's own treatment note, so the Planner, the year
 * preview and the daily job keep that amount; without it both are calculated.
 */
function setupPayrollTreatmentNotes(p: SetupPaycheckPreview, notes: string): string {
  if (p.socialSecurityFixed && p.medicareFixed) return withManualPayrollNote(notes);
  return withAutomaticPayrollParts(notes, p.socialSecurityFixed || p.medicareFixed
    ? { socialSecurity: !p.socialSecurityFixed, medicare: !p.medicareFixed }
    : { socialSecurity: false, medicare: false });
}

const asStream = (id: string, sourceId: string | null, fields: Record<string, unknown>, template?: ProjectedIncomeStream): ProjectedIncomeStream => ({
  id,
  user_id: template?.user_id ?? "",
  organization_id: template?.organization_id ?? null,
  source_id: sourceId,
  is_active: true,
  include_in_tax: true,
  forecast_expense_notes: template?.forecast_expense_notes ?? "",
  created_at: template?.created_at ?? "",
  updated_at: template?.updated_at ?? "",
  ...(fields as any),
});

export function stageAnnualSetup(draft: AnnualSetupDraft, ctx: {
  streams: ReadonlyArray<ProjectedIncomeStream>;
  bonuses: ReadonlyArray<ProjectedBonusEvent>;
  companies: ReadonlyArray<SetupCompany>;
  /** Latest pay date already recorded from each schedule (a change may not start on or before it). */
  lastRecordedDateByStream?: Record<string, string | undefined>;
  /** Today (local). Before January 1 of the target year, employer elections are dated to that year. */
  today?: string;
}): StagedAnnualSetup {
  const year = draft.targetYear;
  const issues: SetupIssue[] = [];
  const streams = ctx.streams.map((s) => ({ ...s }));
  const streamById = new Map(streams.map((s) => [s.id, s] as const));
  const bonuses: ProjectedBonusEvent[] = ctx.bonuses.map((b) => ({ ...b }));
  // Each saved employer as it stands in the target year (elections already approved for it included).
  const companies: SetupCompany[] = companiesForTaxYear(ctx.companies, year).map((c) => ({ ...c }));
  // Approved before its year begins: W-4 entries, extra withholding and who works the job start on January 1.
  const datedElections = (ctx.today ?? getTodayLocalDateString()) < `${year}-01-01`;
  const companyById = new Map(companies.map((c) => [c.id, c] as const));
  const plan: ActivationPlan = { new_companies: [], end_streams: [], update_streams: [], new_streams: [], new_bonuses: [], company_meta: [], prior_year_tax_input: null };
  const paychecks: Record<string, SetupPaycheckPreview> = {};
  const streamIdBySource: Record<string, string | null> = {};
  const streamIdsBySource: Record<string, string[]> = {};
  const sourceByStream: Record<string, SetupSource> = {};
  const usedNewCompanies = new Set<string>();

  const savedNames = new Set(ctx.companies.map((c) => c.name.trim().toLowerCase()));
  for (const nc of draft.newCompanies) {
    if (!nc.name.trim()) { issues.push({ sourceKey: null, level: "blocking", message: "A new company needs a name." }); continue; }
    if (savedNames.has(nc.name.trim().toLowerCase())) {
      issues.push({ sourceKey: null, level: "blocking", message: `${nc.name} is already one of your companies. Use the existing one instead of adding it again.` });
    }
  }

  for (const src of draft.sources) {
    const existing = src.streamId ? streamById.get(src.streamId) : undefined;
    streamIdBySource[src.key] = existing?.id ?? null;
    streamIdsBySource[src.key] = existing ? [existing.id] : [];
    // Nothing is planned; a company marked for removal is removed only after approval, outside the plan.
    if (src.action === "none" || src.action === "delete") continue;
    const label = src.companyName || "This income";

    if (src.action === "unchanged") {
      if (!existing) issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: its saved schedule no longer exists. Choose what to do with it.` });
      continue;
    }
    if (src.action === "end") {
      if (!existing) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: its saved schedule no longer exists.` }); continue; }
      const end = planEndEmployment({ stream: existing as any, lastPayDate: src.effectiveDate });
      if (end.ok === false) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: ${end.reason}` }); continue; }
      const last = ctx.lastRecordedDateByStream?.[existing.id];
      if (last && end.end_date < last) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: a paycheck dated ${last} is already recorded. Choose a last pay date on or after it.` }); continue; }
      existing.end_date = end.end_date;
      plan.end_streams.push({ id: existing.id, end_date: end.end_date });
      continue;
    }

    // modify | new: a schedule is produced.
    if (!isDate(src.effectiveDate)) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: choose the ${src.action === "new" ? "first pay date" : "date the change starts"}.` }); continue; }
    let sourceId = src.companyId;
    const newCompany = draft.newCompanies.find((c) => c.id === src.companyId);
    if (newCompany) usedNewCompanies.add(newCompany.id);
    if (!sourceId) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: choose the company this income comes from.` }); continue; }
    if (!newCompany && !companyById.has(sourceId)) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: its company no longer exists.` }); continue; }

    let startDate = src.effectiveDate;
    let inPlace = false;
    if (src.action === "modify") {
      if (!existing) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: its saved schedule no longer exists.` }); continue; }
      const last = ctx.lastRecordedDateByStream?.[existing.id] ?? null;
      if (src.effectiveDate <= existing.start_date) {
        // The whole schedule is still in the future: change it where it is.
        if (last) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: paychecks are already recorded from this schedule. Choose a change date after ${last}.` }); continue; }
        inPlace = true;
        startDate = existing.start_date;
      } else {
        const change = planCompensationChange({
          stream: existing as any, effectiveDate: src.effectiveDate, lastRecordedDate: last,
          nextSchedule: { pay_frequency: src.payFrequency, custom_interval_days: src.customIntervalDays },
        });
        if (change.ok === false) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: ${change.reason}` }); continue; }
        existing.end_date = change.endExisting.end_date;
        plan.end_streams.push(change.endExisting);
        startDate = change.successorStartDate;
      }
    }
    const fsaAt = (date: string) => setupEmployerFsa(src, companyById.get(sourceId!), date);
    const baseNotes = stripPayrollDetail(existing?.notes ?? "");
    const baseHealthNondeductible = readPayrollDetail(existing?.notes).healthNondeductible === true;
    // The copied paycheck's funding methods win part by part; otherwise the saved schedule's carry on.
    const fundingCompany = companyById.get(sourceId!);
    const newFundingDefaults = (src.incomeType === "1099" || src.incomeType === "k1") && !existing && !src.representativeEntryId
      ? resolveRetirementFundingDefaults(normalizeFilingType(fundingCompany?.companyType ?? src.incomeType), fundingCompany?.advancedFieldVisibility)
      : null;
    const mergedFund = {
      ...(newFundingDefaults ? { ee: newFundingDefaults.employee, er: newFundingDefaults.employer } : {}),
      ...(readRetirementFunding(existing?.notes) ?? {}), ...(src.retirementFunding ?? {}),
    };
    const baseFund = mergedFund.ee || mergedFund.er ? mergedFund : undefined;
    const p = resolveSetupPaycheck(src, year, startDate, fsaAt(startDate));
    paychecks[src.key] = p;
    if (p.gross <= 0) issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: enter the pay for each paycheck or for the year.` });
    if (p.federalEstimateMissing) issues.push({ sourceKey: src.key, level: "note", message: `${label}: no automatic federal withholding estimate. ${p.federalEstimateMissing} The last known amount is used.` });
    // An employer whose settings switch state withholding off (no state income tax on this pay) needs no reminder.
    const stateCompany = companyById.get(sourceId!);
    const stateApplies = !stateCompany || resolvePaycheckFieldVisibility({
      filingType: normalizeFilingType(stateCompany.companyType as any), advancedFieldVisibility: stateCompany.advancedFieldVisibility ?? undefined,
    }).show("state_withholding");
    if (src.incomeType === "w2" && stateApplies && p.state <= 0 && src.fields.state.mode !== "entered") {
      issues.push({ sourceKey: src.key, level: "note", message: `${label}: state withholding is not estimated automatically. Enter it if your state withholds.` });
    }
    const fields = streamFieldsFor(src, p, startDate, baseNotes, baseFund, baseHealthNondeductible);
    // The schedule this source's plan starts on, for dated benefit changes below.
    let segment: ProjectedIncomeStream;
    let segmentFields: Record<string, unknown> | null = null;
    if (inPlace && existing) {
      Object.assign(existing, fields, { end_date: existing.end_date });
      const { company: _c, company_type: _t, ui_income_subtype: _u, end_date: _e, ...updatable } = fields;
      plan.update_streams.push({ id: existing.id, fields: updatable });
      streamIdBySource[src.key] = existing.id;
      segment = existing;
    } else {
      if (streamById.has(src.successorId)) {
        issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: this change was already applied. Reload the setup.` });
        continue;
      }
      const staged = asStream(src.successorId, sourceId, fields, existing);
      streams.push(staged);
      streamById.set(staged.id, staged);
      plan.new_streams.push({ id: src.successorId, source_id: sourceId, fields });
      streamIdBySource[src.key] = src.successorId;
      streamIdsBySource[src.key].push(src.successorId);
      segment = staged;
      segmentFields = fields;
    }

    // A benefit that begins, changes or ends on its own date: the schedule is
    // ended the day before and continues as a new one with that amount, so
    // earlier paychecks keep the earlier amount (same rule as a pay change).
    let current = src;
    const firstSegment = segment;
    sourceByStream[segment.id] = src;
    // Contribution changes the user accepted on page 3 are dated changes like any other.
    const deferralChanges: DatedSetupChange[] = draft.deferralAdjustments
      .filter((a) => a.sourceKey === src.key && isDate(a.effectiveDate))
      .map((a) => ({ id: a.id || newSetupId(), field: "retirement", effectiveDate: a.effectiveDate, amount: pos(a.perPaycheck) }));
    for (const group of benefitChangeGroups(src, deferralChanges)) {
      const id = group.changes[0].id;
      const what = group.changes.map((c) => changeLabel(c.field)).join(", ");
      if (group.date <= String(segment.start_date)) {
        // Effective on or before this schedule's first pay date (January 1 with a
        // first paycheck later in January): the schedule starts with the new
        // amount. Nothing before it is touched.
        current = applyBenefitChanges(current, group.changes);
        const start = String(segment.start_date);
        const p2 = resolveSetupPaycheck(current, year, start, fsaAt(start));
        const f2 = streamFieldsFor(current, p2, start, baseNotes, baseFund, baseHealthNondeductible);
        const endDate = segment.end_date;
        Object.assign(segment, f2, { end_date: endDate });
        if (segmentFields) Object.assign(segmentFields, f2, { end_date: endDate });
        else {
          const { company: _c, company_type: _t, ui_income_subtype: _u, end_date: _e, ...updatable } = f2;
          const entry = plan.update_streams.find((u) => u.id === segment.id);
          if (entry) entry.fields = updatable;
        }
        if (segment === firstSegment) paychecks[src.key] = p2;
        sourceByStream[segment.id] = current;
        continue;
      }
      const change = planCompensationChange({ stream: segment as any, effectiveDate: group.date });
      if (change.ok === false) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: ${what} change: ${change.reason}` }); continue; }
      if (streamById.has(id)) { issues.push({ sourceKey: src.key, level: "blocking", message: `${label}: this change was already applied. Reload the setup.` }); continue; }
      segment.end_date = change.endExisting.end_date;
      if (segmentFields) segmentFields.end_date = change.endExisting.end_date;
      else plan.end_streams.push(change.endExisting);
      current = applyBenefitChanges(current, group.changes);
      const nextPaycheck = resolveSetupPaycheck(current, year, change.successorStartDate, fsaAt(change.successorStartDate));
      const nextFields = streamFieldsFor(current, nextPaycheck, change.successorStartDate, baseNotes, baseFund, baseHealthNondeductible);
      const next = asStream(id, sourceId, nextFields, existing);
      streams.push(next);
      streamById.set(id, next);
      plan.new_streams.push({ id, source_id: sourceId, fields: nextFields });
      streamIdsBySource[src.key].push(id);
      segment = next;
      segmentFields = nextFields;
      sourceByStream[id] = current;
    }

    for (const b of src.bonuses) {
      if (!isDate(b.date) || pos(b.amount) <= 0) continue;
      const target = streamIdBySource[src.key]!;
      const row = { id: b.id, stream_id: target, name: b.name || "Bonus", amount: pos(b.amount), taxes_withheld: pos(b.taxesWithheld), frequency: "one-time", scheduled_date: b.date };
      plan.new_bonuses.push(row);
      bonuses.push({ ...row, user_id: "", organization_id: null, created_at: "", updated_at: "" } as ProjectedBonusEvent);
    }

    // Employer settings the plan relies on.
    const existingCompany = companyById.get(sourceId);
    if (existingCompany) {
      const patch: Record<string, unknown> = { ...approvedFieldPreferences(src) };
      const meta: ActivationPlan["company_meta"][number] = { id: sourceId, patch };
      const isW2 = src.incomeType === "w2";
      const roleChange = isW2 && src.taxpayer !== (existingCompany.employeeRole === "spouse" ? "spouse" : "primary") ? src.taxpayer : undefined;
      const extraChange = isW2 && pos(src.step4cExtra) !== pos(existingCompany.currentExtraW4Withholding) ? pos(src.step4cExtra) : undefined;
      const savedMeta = existingCompany.advancedFieldVisibility ?? {};
      // Only a treatment chosen on page 2 changes what new payments of the plan's year use; one inherited
      // from a saved schedule or paycheck never overwrites the employer's setting. Earlier years are untouched.
      const chosenPensionTax = src.pensionPretax ? "pretax" as const : "posttax" as const;
      const pensionTaxChange = isW2 && src.pensionPretaxChosen && pos(src.fields.pension) > 0 && mandatoryPensionTaxForYear(savedMeta, year) !== chosenPensionTax
        ? chosenPensionTax : undefined;
      // Form W-4 entries, normal and Step 4(c) withholding are always saved as the plan year's own election,
      // so the approved amounts hold for that year and the years after it while every earlier year keeps
      // the employer's saved values and its own elections.
      const w4Election = isW2 ? { w4: { ...src.w4 }, extraW4: pos(src.step4cExtra), federalNormal: resolveSetupPaycheck(src, year).federalNormal } : null;
      if (datedElections) {
        // Nothing about the running year changes: every election is saved for the target year only.
        if (w4Election) {
          patch[ANNUAL_ELECTIONS_KEY] = mergeCompanyYearElection(savedMeta, year, {
            ...w4Election, ...(roleChange ? { employeeRole: roleChange } : {}),
            ...(pensionTaxChange ? { pensionTax: pensionTaxChange } : {}),
          });
        }
      } else {
        if (pensionTaxChange) patch[MANDATORY_PENSION_TAX_KEY] = pensionTaxChange;
        // A pension change made during the year replaces what an earlier approval set for it. Who works the
        // job (self or spouse) is saved as the plan year's election like the W-4 values: the employer's own
        // setting is what earlier years read, so it is never rewritten.
        const remaining = pensionTaxChange ? dropElectionFields(savedMeta, ["pensionTax"], year) : null;
        if (w4Election) patch[ANNUAL_ELECTIONS_KEY] = mergeCompanyYearElection(remaining ? { [ANNUAL_ELECTIONS_KEY]: remaining } : savedMeta, year, { ...w4Election, ...(roleChange ? { employeeRole: roleChange } : {}) });
        else if (remaining) patch[ANNUAL_ELECTIONS_KEY] = remaining;
      }
      if (Object.keys(patch).length || meta.employee_role || meta.current_extra_w4_withholding != null) {
        plan.company_meta.push(meta);
        // The staged company shows the target year, whichever way the elections are saved.
        existingCompany.advancedFieldVisibility = { ...savedMeta, ...patch, ...(isW2 ? { [W4_ELECTIONS_KEY]: { ...src.w4 } } : {}) };
        if (roleChange) existingCompany.employeeRole = src.taxpayer;
        if (extraChange != null) existingCompany.currentExtraW4Withholding = extraChange;
        if (!datedElections) delete (existingCompany as Record<string, unknown>).electionBase;
      }
    } else if (newCompany && !companyById.has(newCompany.id)) {
      const meta: Record<string, unknown> = { ...approvedFieldPreferences(src) };
      if (src.incomeType === "w2") {
        meta[W4_ELECTIONS_KEY] = { ...src.w4 };
        if (src.healthcarePretax) meta.healthcare_pretax_payroll = "pretax";
        if (src.pensionPretax && pos(src.fields.pension) > 0) meta[MANDATORY_PENSION_TAX_KEY] = "pretax";
      }
      const staged: SetupCompany = {
        id: newCompany.id, name: newCompany.name.trim(), nickname: "", companyType: newCompany.companyType,
        employeeRole: src.incomeType === "w2" ? src.taxpayer : newCompany.employeeRole, advancedFieldVisibility: meta,
        payFrequency: src.payFrequency, currentExtraW4Withholding: pos(src.step4cExtra),
        includeInTax: true, defaultSetasideMethod: "recommended", defaultSetasidePct: null, applyBusinessStateTax: true,
        includeSETaxInRecommendation: true, notes: "", remainingPaychecksOverride: null, projectedAnnualGross: null,
        expectedFederalWithholdingPerPaycheck: null, k1TaxTreatment: null,
      };
      companies.push(staged);
      companyById.set(staged.id, staged);
      plan.new_companies.push({
        id: staged.id, name: staged.name, company_type: staged.companyType, source_kind: sourceKindFor(newCompany.companyType),
        employee_role: src.incomeType === "w2" ? src.taxpayer : "", pay_frequency: src.incomeType === "w2" ? src.payFrequency : "",
        advanced_field_visibility: meta, current_extra_w4_withholding: pos(src.step4cExtra),
      });
    }
  }

  for (const nc of draft.newCompanies) {
    if (nc.name.trim() && !usedNewCompanies.has(nc.id)) {
      issues.push({ sourceKey: null, level: "note", message: `${nc.name} has no income set up yet, so it is not added.` });
    }
  }
  const tp = draft.taxProfile;
  if (tp.priorYearTax != null || tp.priorYearAgi != null) {
    plan.prior_year_tax_input = { priorYearTax: tp.priorYearTax, priorYearAgi: tp.priorYearAgi, basis: tp.priorYearBasis };
  }
  return { streams, bonuses, companies, plan, issues, paychecks, streamIdBySource, streamIdsBySource, sourceByStream };
}

/**
 * The draft as it stands once the plan is applied: changed and new sources
 * now point at the schedules they created and "continue unchanged", so a
 * later revision starts from what is live and re-activating adds nothing.
 */
export function rebaseDraftAfterActivation(draft: AnnualSetupDraft, staged: StagedAnnualSetup, idFactory: () => string = newSetupId): AnnualSetupDraft {
  return {
    ...draft,
    newCompanies: [],
    deferralAdjustments: [],
    sources: draft.sources.flatMap((s) => {
      // The removal runs right after approval; whatever is left of the company has nothing planned.
      if (s.action === "delete") return [{ ...s, action: "none" as const }];
      if (s.action !== "modify" && s.action !== "new") return [s];
      const applied = staged.streamIdBySource[s.key];
      if (!applied || !staged.paychecks[s.key]) return [s];
      // Each schedule the plan wrote keeps the amounts it was written with: a dated benefit or contribution
      // change that started with the schedule is now the source's own amount, and one that starts later in
      // the year continues as the schedule it created, from its own first pay date.
      const live = (id: string, effectiveDate: string): SetupSource => ({
        ...(staged.sourceByStream?.[id] ?? s), key: id, streamId: id, successorId: idFactory(), action: "unchanged" as const,
        effectiveDate, bonuses: [], benefitChanges: [], grossProvenance: s.grossProvenance,
      });
      const ids = staged.streamIdsBySource[s.key] ?? [];
      const later = ids.slice(ids.indexOf(applied) + 1).filter((id) => staged.sourceByStream?.[id]);
      return [
        live(applied, s.effectiveDate),
        ...later.map((id) => live(id, String(staged.streams.find((x) => x.id === id)?.start_date ?? s.effectiveDate))),
      ];
    }),
  };
}

/* ─────────────── Tax profile and anticipated income ─────────────── */

export function annualSetupAssumptions(draft: AnnualSetupDraft): AnnualSetupAssumptions {
  return { taxProfile: draft.taxProfile, forecastIncome: draft.forecastIncome };
}

/** Year-specific tax profile over the saved Tax Profile. Saved settings are not changed. */
export function applyAnnualTaxProfile<T extends Record<string, any>>(rates: T, profile?: SetupTaxProfile | null): T {
  if (!rates || !profile) return rates;
  return {
    ...rates,
    filingStatus: profile.filingStatus || rates.filingStatus,
    qualifyingChildrenCount: pos(profile.qualifyingChildrenCount),
    otherDependentsCount: pos(profile.otherDependentsCount),
    stateOfResidence: profile.stateOfResidence || rates.stateOfResidence,
    deductionType: profile.deductionType,
    itemizedDeductionAmount: profile.deductionType === "itemized" ? pos(profile.itemizedDeductionAmount) : rates.itemizedDeductionAmount,
  };
}

export interface ForecastIncomeAddOn {
  /** Ordinary-rate investment income still expected (interest, ordinary dividends, short-term gains). */
  ordinaryInvestment: number;
  /** Preferential-rate income still expected (qualified dividends, long-term gains). */
  preferentialInvestment: number;
  /** Other anticipated taxable income and one-time events still ahead. */
  otherIncome: number;
  /** Recorded investment income that replaced its share of the forecast (never added to it). */
  recordedOrdinaryInvestment: number;
  recordedPreferentialInvestment: number;
}

/**
 * The anticipated income a tax estimate may count. It belongs to the Annual
 * Financial Setup's own scenario (`scenario` = the plan being previewed
 * there). Everywhere else, an approved plan included, the estimate counts
 * only recorded income and scheduled Planner income, so this gives null.
 */
export function forecastIncomeForEstimate(
  assumptions: AnnualSetupAssumptions | null | undefined,
  options: { scenario: boolean },
): SetupForecastIncome | null {
  return options.scenario ? assumptions?.forecastIncome ?? null : null;
}


/**
 * Anticipated investment and other income that is NOT yet recorded. It is a
 * forecast only: recorded investment income for the year replaces it dollar
 * for dollar (never both), other anticipated income counts for the part of
 * the year still ahead, and a one-time event drops out once its date passes.
 */
export function remainingForecastIncome(input: {
  forecast?: SetupForecastIncome | null;
  taxYear: number;
  today: string;
  recordedOrdinaryInvestment?: number;
  recordedPreferentialInvestment?: number;
}): ForecastIncomeAddOn {
  const f = input.forecast;
  const recordedOrdinary = cents(Math.max(0, n(input.recordedOrdinaryInvestment)));
  const recordedPreferential = cents(Math.max(0, n(input.recordedPreferentialInvestment)));
  const none = { ordinaryInvestment: 0, preferentialInvestment: 0, otherIncome: 0, recordedOrdinaryInvestment: recordedOrdinary, recordedPreferentialInvestment: recordedPreferential };
  if (!f) return none;
  const yearStart = `${input.taxYear}-01-01`;
  const yearEnd = `${input.taxYear}-12-31`;
  if (input.today > yearEnd) return none;
  const events = (f.oneTimeEvents ?? []).filter((e) => isDate(e.date) && e.date >= yearStart && e.date <= yearEnd && e.date > input.today);
  const ordinaryEvents = events.filter((e) => e.treatment !== "long_term").reduce((s, e) => s + pos(e.amount), 0);
  const longTermEvents = events.filter((e) => e.treatment === "long_term").reduce((s, e) => s + pos(e.amount), 0);
  let remainingShare = 1;
  if (input.today >= yearStart) {
    const day = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
    remainingShare = Math.max(0, Math.min(1, (day(yearEnd) - day(input.today)) / (day(yearEnd) - day(yearStart) + 86400000)));
  }
  return {
    ordinaryInvestment: cents(Math.max(0, pos(f.interest) + pos(f.ordinaryDividends) + pos(f.shortTermGains) - recordedOrdinary)),
    preferentialInvestment: cents(Math.max(0, pos(f.qualifiedDividends) + pos(f.longTermGains) + longTermEvents - recordedPreferential)),
    otherIncome: cents(pos(f.otherIncome) * remainingShare + ordinaryEvents),
    recordedOrdinaryInvestment: recordedOrdinary,
    recordedPreferentialInvestment: recordedPreferential,
  };
}

/* ─────────────────────── Plan summary ─────────────────────── */

export interface AnnualPlanTaxFigures {
  /** Estimated annual household tax liability from the shared tax calculation; null when it could not be calculated. */
  totalLiability: number | null;
  federalLiability: number | null;
  stateLiability: number | null;
  federalWithholding: number;
  stateWithholding: number;
  /** Estimated payments already recorded for this tax year. */
  recordedEstimatedPayments: number;
  /** The same recorded payments with the date each was paid, so the month that paid it is known. */
  recordedPayments?: ReadonlyArray<{ date: string; amount: number }>;
  /**
   * Anticipated investment and other income exactly as the tax estimate counted
   * it: recorded income first, then only the forecast still ahead. Absent =
   * no estimate yet, and the draft's own anticipated amounts are shown.
   */
  forecastIncome?: ForecastIncomeAddOn | null;
}

/**
 * Estimated tax payments against the money set aside for tax. Payments are
 * taken in date order and paid out of the year's reserves first; only the
 * part the reserves do not cover uses other cash, in the month it is paid
 * (a payment dated outside the year lands in its nearest month). Each
 * payment is counted once.
 */
export function allocateSetupPayments(payments: ReadonlyArray<{ date: string; amount: number }>, reserves: number, taxYear: number) {
  const paidByMonth = Array.from({ length: 12 }, () => 0);
  const uncoveredByMonth = Array.from({ length: 12 }, () => 0);
  let pool = Math.max(0, n(reserves));
  let total = 0;
  let funded = 0;
  for (const p of [...payments].sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    const amount = pos(p.amount);
    if (amount <= 0) continue;
    const y = Number(String(p.date).slice(0, 4));
    const month = !isDate(p.date) || y > taxYear ? 11 : y < taxYear ? 0 : Number(p.date.slice(5, 7)) - 1;
    const fromReserves = Math.min(pool, amount);
    pool = cents(pool - fromReserves);
    total += amount;
    funded += fromReserves;
    paidByMonth[month] = cents(paidByMonth[month] + amount);
    uncoveredByMonth[month] = cents(uncoveredByMonth[month] + amount - fromReserves);
  }
  return { total: cents(total), fundedByReserves: cents(funded), uncovered: cents(total - funded), paidByMonth, uncoveredByMonth };
}

export interface AnnualPlanSummary {
  taxYear: number;
  w2Compensation: number;
  businessRevenue: number;
  businessExpenses: number;
  businessProfit: number;
  /** K-1 taxable income allocated for the year, and cash actually expected. Kept apart. */
  k1TaxableIncome: number;
  k1CashDistributions: number;
  /** Investment income for the year: what is recorded plus the forecast still ahead (never both for the same dollars). */
  investmentIncome: number;
  /** The recorded part of `investmentIncome`. */
  recordedInvestmentIncome: number;
  otherIncome: number;
  annual: PreviewAmounts;
  anticipatedExcessSocialSecurityCredit: number;
  plannedReserves: number;
  recordedEstimatedPayments: number;
  plannedEstimatedPayments: number;
  /** withholding + recorded + planned payments − liability; null when the liability is unknown. */
  fundingSurplus: number | null;
  /** Recorded and planned payments paid out of the reserves (not subtracted from cash a second time). */
  paymentsFundedByReserves: number;
  /** `estimatedPayments` = recorded + planned paid that month; `paymentsBeyondReserves` is the part taken from available cash. */
  months: Array<{ month: number; income: number; deposits: number; businessCash: number; reserves: number; plannedPayments: number; estimatedPayments: number; paymentsBeyondReserves: number; availableCash: number }>;
  availableCashAfterAllocations: number;
}

/**
 * K-1 cash. The taxable allocation is what tax is calculated on; the cash
 * distribution is what actually arrives. When a distribution is entered for a
 * K-1 source, its planned (not yet recorded) periods deposit the distribution,
 * and available cash follows it. Revenue, expenses and reserves are unchanged.
 */
export function k1CashRow<T extends Pick<PreviewAmounts, "expectedDeposits" | "availableCash" | "businessExpenses" | "taxReserves"> & { type?: string; recorded?: boolean }>(
  row: T, source: Pick<SetupSource, "incomeType" | "fields"> | null | undefined,
): T {
  const distribution = pos(source?.fields.distributionPerPeriod);
  if (source?.incomeType !== "k1" || distribution <= 0 || row.recorded || (row.type && row.type !== "paycheck")) return row;
  return { ...row, expectedDeposits: cents(distribution), availableCash: cents(distribution - row.businessExpenses - row.taxReserves) };
}

export function buildAnnualPlanSummary(input: {
  draft: AnnualSetupDraft;
  staged: StagedAnnualSetup;
  preview: AnnualFinancialPreview;
  tax: AnnualPlanTaxFigures;
}): AnnualPlanSummary {
  const { draft, staged, preview, tax } = input;
  const year = draft.targetYear;
  const f = draft.forecastIncome;
  const sourceByStream = new Map<string, SetupSource>();
  // Every schedule a source reads: its saved one, its successor and dated segments.
  for (const s of draft.sources) {
    for (const id of staged.streamIdsBySource[s.key] ?? []) sourceByStream.set(id, s);
  }
  let k1Taxable = 0;
  let k1Cash = 0;
  // Cash that never arrives: taxable K-1 income beyond the distribution, per month.
  const k1CashGap = Array.from({ length: 12 }, () => 0);
  for (const row of preview.paychecks) {
    const src = sourceByStream.get(row.streamId);
    if (src?.incomeType !== "k1") continue;
    const cash = k1CashRow(row, src);
    k1Taxable += row.businessRevenue;
    k1Cash += cash.expectedDeposits;
    if (row.month >= 0 && row.month < 12) k1CashGap[row.month] += row.availableCash - cash.availableCash;
  }
  const k1CashGapTotal = k1CashGap.reduce((s, v) => s + v, 0);
  const federalPlanned = draft.plannedPayments.filter((p) => p.appliedTaxYear === year && p.jurisdiction === "federal").reduce((s, p) => s + pos(p.amount), 0);
  const allPlanned = draft.plannedPayments.filter((p) => p.appliedTaxYear === year).reduce((s, p) => s + pos(p.amount), 0);
  const reserves = preview.annual.taxReserves;
  // Reserves are cash set aside, not payments. A planned payment is paid out
  // of them first, so only the part beyond the reserves lowers available cash.
  // Recorded payments for the year draw on the same reserves, in date order.
  const paid = allocateSetupPayments(
    [
      ...(tax.recordedPayments ?? (tax.recordedEstimatedPayments > 0 ? [{ date: `${year}-12-31`, amount: tax.recordedEstimatedPayments }] : [])),
      ...draft.plannedPayments.filter((p) => p.appliedTaxYear === year).map((p) => ({ date: p.date, amount: p.amount })),
    ],
    reserves, year,
  );
  const fundedByReserves = paid.fundedByReserves;
  const fi = tax.forecastIncome ?? null;
  const months = preview.months.map((m) => {
    const planned = draft.plannedPayments
      .filter((p) => isDate(p.date) && p.date.startsWith(`${year}-`) && Number(p.date.slice(5, 7)) - 1 === m.month)
      .reduce((s, p) => s + pos(p.amount), 0);
    return {
      month: m.month,
      income: cents(m.grossCompensation + m.businessRevenue),
      deposits: cents(m.expectedDeposits - k1CashGap[m.month]),
      businessCash: cents(m.businessRevenue - m.businessExpenses),
      reserves: m.taxReserves,
      plannedPayments: cents(planned),
      estimatedPayments: paid.paidByMonth[m.month],
      paymentsBeyondReserves: paid.uncoveredByMonth[m.month],
      availableCash: cents(m.availableCash - k1CashGap[m.month] - paid.uncoveredByMonth[m.month]),
    };
  });
  const liability = tax.federalLiability;
  return {
    taxYear: year,
    w2Compensation: preview.annual.grossCompensation,
    businessRevenue: preview.annual.businessRevenue,
    businessExpenses: preview.annual.businessExpenses,
    businessProfit: cents(preview.annual.businessRevenue - preview.annual.businessExpenses),
    k1TaxableIncome: cents(k1Taxable),
    k1CashDistributions: cents(k1Cash),
    investmentIncome: fi
      ? cents(fi.recordedOrdinaryInvestment + fi.recordedPreferentialInvestment + fi.ordinaryInvestment + fi.preferentialInvestment)
      : cents(pos(f.interest) + pos(f.ordinaryDividends) + pos(f.qualifiedDividends) + pos(f.shortTermGains) + pos(f.longTermGains)),
    recordedInvestmentIncome: fi ? cents(fi.recordedOrdinaryInvestment + fi.recordedPreferentialInvestment) : 0,
    otherIncome: fi
      ? cents(fi.otherIncome)
      : cents(pos(f.otherIncome) + (f.oneTimeEvents ?? []).filter((e) => isDate(e.date) && e.date.startsWith(`${year}-`)).reduce((s, e) => s + pos(e.amount), 0)),
    annual: preview.annual,
    anticipatedExcessSocialSecurityCredit: preview.anticipatedExcessSocialSecurityCredit,
    plannedReserves: reserves,
    recordedEstimatedPayments: cents(tax.recordedEstimatedPayments),
    plannedEstimatedPayments: cents(allPlanned),
    fundingSurplus: liability == null ? null : cents(tax.federalWithholding + tax.recordedEstimatedPayments + federalPlanned - liability),
    paymentsFundedByReserves: cents(fundedByReserves),
    months,
    availableCashAfterAllocations: cents(preview.annual.availableCash - k1CashGapTotal - paid.uncovered),
  };
}

/** The first approved plan, kept unchanged for later plan-versus-actual comparison. */
export function buildAnnualBaseline(input: {
  draft: AnnualSetupDraft;
  preview: AnnualFinancialPreview;
  summary: AnnualPlanSummary;
  tax: AnnualPlanTaxFigures;
  approvedOn: string;
  assumptions: Record<string, unknown>;
}) {
  return {
    version: 1,
    targetYear: input.draft.targetYear,
    approvedOn: input.approvedOn,
    annual: input.preview.annual,
    months: input.preview.months,
    companies: input.preview.companies,
    /** Dated totals: every planned paycheck of the approved year. */
    paychecks: input.preview.paychecks.map((p) => ({
      date: p.date, companyKey: p.companyKey, companyName: p.companyName, kind: p.kind, type: p.type, recorded: p.recorded,
      gross: cents(p.grossCompensation + p.businessRevenue), federalWithholding: p.federalWithholding, stateWithholding: p.stateWithholding,
      socialSecurity: p.socialSecurity, medicare: p.medicare, employeeRetirement: p.employeeRetirement, employerRetirement: p.employerRetirement,
      payrollDeductions: p.payrollDeductions, deposit: p.expectedDeposits, taxReserve: p.taxReserves,
    })),
    summary: { ...input.summary, months: input.summary.months },
    tax: input.tax,
    anticipatedExcessSocialSecurityCredit: input.preview.anticipatedExcessSocialSecurityCredit,
    assumptions: input.assumptions,
    inputs: input.draft,
  };
}
