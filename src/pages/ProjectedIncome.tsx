import { useFinancialYear } from "@/lib/financialYearStore";
import { AnnualSetupPlannerLink } from "@/components/annual-setup/AnnualSetupEntryPoints";
import {
  planFromAnnualCompensation, planFromGrossPerPaycheck, planFromPreviousPaycheck, isRepresentativePaycheck,
  type PaycheckPlanDraft, type PaycheckPlanMethod, type PlanFieldSpecs,
} from "@/lib/paycheckPlanMethods";
import { parseISO } from "date-fns";
import { PayrollLimitsNote, RetirementLimitNote } from "@/components/tax/PayrollLimitsNote";
import { getEmployeeDeferralLimit, getCatchUpForDateOfBirth } from "@/lib/retirementContributionRoom";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import { buildPlannerFinancialSummary } from "@/lib/plannerFinancialSummary";
import { firstPayDateOnOrAfter, payDatesInYear } from "@/lib/paySchedule";
import { rescaleAutomaticPayrollTax } from "@/lib/paycheckPlanMethods";
import { hydrateOverridePayrollTax, finalizeOverridePayrollTax, type OverridePayrollHydration } from "@/lib/plannerPayrollOverride";
import { carryPayrollTaxTreatment, withAutomaticPayrollNote } from "../../supabase/functions/_shared/payrollTaxCore";
import { carryPayrollDetail, hasPayrollDetail, mandatoryPensionPreTax, stripPayrollDetail, type PayrollDetail } from "@/lib/payrollDetail";
import { companiesForTaxYear, mandatoryPensionTaxForYear } from "@/lib/companyYearElections";
import {
  buildPlannerClassified, hydratePlannerClassified, plannerClassifiedLines, plannerClassifiedSource, preTaxWithIncludedFsa, previousPaycheckPlanSource,
  type PlannerClassifiedSource, type PreviousPaycheckPlanSource,
} from "@/lib/plannerPaycheckDetail";
import { recommendDeferralAdjustments } from "@/lib/annualPayrollTax";
import { InvestmentIncompleteNotice } from "@/components/tax/InvestmentIncompleteNotice";
import { FSA_KINDS, FSA_LABELS, fsaDefaultsForDate, fsaTotal, readPlannerFsa, plannerFsaNotes, projectFsa, readFsaConfigs, type FsaKind } from "@/lib/fsaDeductions";
import { PLANNER_DEDUCTION_FIELDS, resolvePaycheckFieldVisibility } from "@/lib/paycheckFieldVisibility";
import { plannerOtherPreTax, plannerPreTaxTotal, resolvePlannerScheduleFields } from "@/lib/plannerScheduleFields";
import { resolveRetirementFundingDefaults } from "@/lib/paymentCashTreatment";
import { retirementCashSplit, type EmployeeRetirementFunding, type EmployerRetirementFunding, type RetirementFunding } from "@/lib/payrollDetail";
import { employerMatchFormulaByStream, isW2CompanyType, plannerEmployerInput, plannerEmployerNotes } from "@/lib/employerMatchPaycheck";
import { fsaConfigsByStream, healthcarePretaxByStream } from "@/hooks/useProjectedIncome";
import { buildTotalFederalPayrollTaxes } from "@/lib/federalWithholding";
import { Info } from "lucide-react";
import { useState, useMemo, useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Plus, Trash2, Pencil, ChevronDown, ChevronRight,
  DollarSign, TrendingUp, Calendar, PiggyBank, Shield,
  X, RotateCcw, CheckCircle2, AlertCircle, Link2, ExternalLink, Copy,
} from "lucide-react";
import { buildPaycheckCopyTemplate, canCopyPaycheck, hiddenCopyAmounts, hiddenScheduleAmounts, type PaycheckCopyTemplate } from "@/lib/plannerCopyPaycheck";
import { Card, CardContent } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateField } from "@/components/DateField";
import { closeOtherPickers } from "@/lib/pickerCoordination";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
  DialogStickyHeader, DialogBody, DialogStickyFooter,
} from "@/components/ui/dialog";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import {
  Collapsible, CollapsibleContent, CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Accordion, AccordionItem, AccordionTrigger, AccordionContent,
} from "@/components/ui/accordion";
import { useCompanies } from "@/contexts/CompanyContext";
import { TransactionDetailSheet, type DetailSection } from "@/components/TransactionDetailSheet";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { formatDate, getTodayLocalDateString } from "@/lib/localDate";
import { buildStopFutureSummary } from "@/lib/plannerStopFutureSummary";

import { DuplicateConversionsReview } from "@/components/DuplicateConversionsReview";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useTransactions } from "@/hooks/useTransactions";
import { useAddIncome } from "@/hooks/useIncome";
import { useAddPersonalIncome } from "@/hooks/usePersonalIncome";
import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useCanonicalWithholding } from "@/hooks/useCanonicalWithholding";
import {
  useProjectedStreams, useProjectedBonuses, useStreamOverrides,
  useAddStream, useUpdateStream, useDeleteStream, useChangeStreamFromDate,
  useAddBonus, useDeleteBonus, useUpdateBonus,
  useAddOverride, useUpdateOverride, useDeleteOverride,
  usePlannerConversions, useConfirmSuggestedMatch, useManualPlannerConvert, buildPlannerOccurrenceConvertInput,
  generateYearScopedProjectedPaychecks, employerRetirementReducesByStream, getProjectedTotals, getProjectedFederalWithholdingBreakdown,
  isStreamExpired, resolveOccurrenceDetail,
  type ProjectedIncomeStream, type ProjectedPaycheck, type ProjectedIncomeOverride,
} from "@/hooks/useProjectedIncome";
import {
  SourceEmployerCombobox, persistNewSourceIfRequested,
} from "@/components/SourceEmployerCombobox";
import { useCreateIncomeSource, type SourceKind } from "@/hooks/useIncomeSources";
import {
  normalizeFilingType, resolveHealthcarePretaxPayroll,
  resolveEmployerPaycheckReduction,
  toCanonicalIncomeType,
  type ToggleKey,
} from "@/lib/filingTypes";
import { ledgerForIncomeType } from "@/lib/ledgerRouting";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { filterIncomeTypeOptions, isIncomeEntryTypeDisabled } from "@/lib/householdIncomeProfile";
import { TotalFederalTaxField } from "@/components/TotalFederalTaxField";
import { getCanonicalTotalFederalPayrollTaxes } from "@/lib/federalWithholding";
import { deriveUserTypeFromIncomeStreams } from "@/lib/entitlements";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

const fmtFull = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const PAY_FREQUENCIES = [
  { value: "single", label: "One-time" },
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Biweekly" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "annual", label: "Annual" },
  { value: "custom", label: "Custom" },
];


/** All UI subtypes supported across both ledgers — preserved for transfer fidelity. */
const INCOME_SUBTYPES = [
  // Personal
  { value: "w2_user", label: "W-2 Income (You)", filingType: "w2" as const },
  { value: "w2_partner", label: "W-2 Income (Partner)", filingType: "w2" as const },
  { value: "short_term_gain", label: "Short-Term Capital Gain", filingType: "other" as const },
  { value: "long_term_gain", label: "Long-Term Capital Gain", filingType: "other" as const },
  { value: "dividend", label: "Dividend", filingType: "other" as const },
  { value: "interest", label: "Interest", filingType: "other" as const },
  { value: "rental", label: "Rental Income", filingType: "other" as const },
  { value: "other_income", label: "Other Income", filingType: "other" as const },
  { value: "loss", label: "Loss", filingType: "other" as const },
  // Business
  { value: "1099_schedule_c", label: "1099 / Schedule C", filingType: "1099_schedule_c" as const },
  { value: "k1_partnership", label: "K-1 Partnership", filingType: "k1_partnership" as const },
  { value: "scorp_w2", label: "S-Corp W-2 Wages", filingType: "scorp_w2" as const },
  { value: "scorp_distribution", label: "S-Corp Distribution", filingType: "scorp_distribution" as const },
];

const VALID_SUBTYPES = new Set(INCOME_SUBTYPES.map((t) => t.value));
const subtypeMeta = (v: string) => INCOME_SUBTYPES.find((t) => t.value === v);

interface StreamForm {
  company: string;
  source_id: string | null;
  source_name: string;
  source_save_as_new: boolean;
  source_new_kind: SourceKind | null;
  ui_income_subtype: string;
  pay_frequency: string;
  custom_interval_days: string;
  start_date: string;
  end_date: string;
  paycheck_amount: string;
  taxes_withheld: string;
  federal_withholding: string;
  state_withholding: string;
  ss_withholding: string;
  medicare_withholding: string;
  total_federal_payroll_taxes: string;
  /** Traditional (or unclassified) employee amount; the Roth part is `retirement_roth`. */
  retirement_401k: string;
  retirement_roth: string;
  mandatory_pension: string;
  employer_db_pension: string;
  after_tax_deductions: string;
  employer_retirement_contribution: string;
  healthcare_deduction: string;
  /** 1099 / K-1 health insurance treatment ("" / absent = untouched). */
  health_deductible?: "deductible" | "nondeductible" | "";
  hsa_contribution: string;
  pre_tax_deductions: string;
  fsa_included?: Partial<Record<FsaKind, string>>;
  /** Retirement funding method the user picked ("" / absent = untouched). Cash only. */
  funding_employee?: EmployeeRetirementFunding | "";
  funding_employer?: EmployerRetirementFunding | "";
  additional_tax_reserve: string;
  forecast_expense_per_period: string;
  forecast_expense_notes: string;
  notes: string;
  is_active: boolean;
  include_in_tax: boolean;
}

interface OverrideForm {
  fsa_included?: Partial<Record<FsaKind, string>>;
  /** Retirement funding method the user picked ("" / absent = untouched). Cash only. */
  funding_employee?: EmployeeRetirementFunding | "";
  funding_employer?: EmployerRetirementFunding | "";
  paycheck_amount: string;
  taxes_withheld: string;
  /** Traditional (or unclassified) employee amount; the Roth part is `retirement_roth`. */
  retirement_401k: string;
  retirement_roth: string;
  mandatory_pension: string;
  employer_db_pension: string;
  after_tax_deductions: string;
  employer_retirement_contribution: string;
  pre_tax_deductions: string;
  notes: string;
  /**
   * Date for THIS occurrence. When it differs from the original scheduled
   * date it is persisted as the override's `new_date`, moving only this
   * occurrence — the recurring stream is untouched.
   */
  new_date: string;
  /** Optional detailed breakdown — same field definitions as Personal Income. */
  detailed: boolean;
  /** True once Tax is the sum of classified components (loaded or user-edited). Aggregate-only otherwise. */
  tax_classified?: boolean;
  federal_withholding: string;
  ss_withholding: string;
  medicare_withholding: string;
  state_withholding: string;
  healthcare_deduction: string;
  /** 1099 / K-1 health insurance treatment ("" / absent = untouched). */
  health_deductible?: "deductible" | "nondeductible" | "";
  hsa_contribution: string;
  additional_tax_reserve: string;
}

const parseAmt = (v: string) => parseFloat(v) || 0;

/**
 * Tax summary from classified components: federal + SS + Medicare (canonical
 * `taxes_withheld`). State withholding is separate and deducted from cash once.
 */
export function sumDetailedWithholding(f: {
  federal_withholding: string; ss_withholding: string; medicare_withholding: string; state_withholding?: string;
}): number {
  return buildTotalFederalPayrollTaxes(f);
}

/**
 * Withholding lines for the paycheck detail card. With a classified breakdown:
 * federal income tax, Social Security, Medicare, the 0.9% Additional Medicare,
 * state (deducted separately) and the total — the same amounts the take-home
 * figure uses. A total without a breakdown stays one line.
 */
export function withholdingDetailFields(e: ProjectedPaycheck): Array<{ label: string; value: string; mono?: boolean; subtle?: boolean }> {
  const money = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD" });
  const federal = Number(e.federalWithholding || 0);
  const ss = Number(e.ssWithholding || 0);
  const medicareAll = Number(e.medicareWithholding || 0);
  const additional = Math.min(medicareAll, Number(e.payrollTax?.additionalMedicare || 0));
  const medicare = Math.round((medicareAll - additional) * 100) / 100;
  const state = e.stateSeparate ? Number(e.stateWithholding || 0) : 0;
  const total = Math.round((Number(e.taxesWithheld || 0) + state) * 100) / 100;
  const ceiling = !!e.payrollTax?.socialSecurityCeilingApplied;
  const classified = !!e.stateSeparate && federal + ss + medicareAll + state > 0;
  if (!classified) return total > 0 ? [{ label: "− Total withholding", value: money(total), mono: true }] : [];
  return [
    ...(federal > 0 ? [{ label: "− Federal income tax", value: money(federal), mono: true }] : []),
    ...(ss > 0 || ceiling ? [{ label: "− Social Security", value: money(ss), mono: true }] : []),
    ...(ceiling ? [{ label: "Social Security wage base reached", value: ss > 0 ? "Reduced" : "None withheld", subtle: true }] : []),
    ...(medicare > 0 ? [{ label: "− Medicare", value: money(medicare), mono: true }] : []),
    ...(additional > 0 ? [{ label: "− Additional Medicare (0.9%)", value: money(additional), mono: true }] : []),
    ...(state > 0 ? [{ label: "− State income tax", value: money(state), mono: true }] : []),
    { label: "Total withholding", value: money(total), mono: true },
  ];
}

/** True when any withholding component (incl. state) is classified. */
function hasClassifiedWithholding(f: {
  federal_withholding: string; ss_withholding: string; medicare_withholding: string; state_withholding: string;
}): boolean {
  return sumDetailedWithholding(f) + parseAmt(f.state_withholding) > 0;
}

/** Estimated cash for an override form — state deducted exactly once. */
export function overrideTakeHome(
  f: Parameters<typeof buildOverrideFinancials>[0] & { paycheck_amount: string },
  employerReduces: boolean,
  addedFsa = 0,
  /** After-tax money in the paycheck's payroll detail (pension + other after-tax). */
  postTax = 0,
  /** The paycheck's own funding methods (shared rule; absent = company setting). */
  funding?: RetirementFunding | null,
): number {
  const fin = buildOverrideFinancials(f);
  return Math.max(0, parseAmt(f.paycheck_amount) - fin.taxes_withheld - fin.state_withholding
    - fin.pre_tax_deductions
    - retirementCashSplit({ employee: fin.retirement_401k, employer: fin.employer_retirement_contribution, funding, employerReducesByDefault: employerReduces }).fromDeposit
    - addedFsa - Math.max(0, postTax));
}

/**
 * Financial fields saved for a single-paycheck override. Depends only on the
 * form's data (`detailed` = the occurrence owns classified components), never on
 * whether the breakdown panel is open. Aggregate-only tax is preserved as-is.
 */
export function buildOverrideFinancials(f: {
  detailed: boolean;
  tax_classified?: boolean;
  taxes_withheld: string; retirement_401k: string; retirement_roth?: string; employer_retirement_contribution: string;
  pre_tax_deductions: string; federal_withholding: string; ss_withholding: string;
  medicare_withholding: string; state_withholding: string; healthcare_deduction: string;
  hsa_contribution: string; additional_tax_reserve: string;
}) {
  const classifiedTax = sumDetailedWithholding(f);
  return {
    taxes_withheld: f.tax_classified && hasClassifiedWithholding(f) ? classifiedTax : parseAmt(f.taxes_withheld),
    // The saved employee amount is traditional + Roth; the Roth part is labelled in the notes detail.
    retirement_401k: Math.round((parseAmt(f.retirement_401k) + Math.max(0, parseAmt(f.retirement_roth ?? ""))) * 100) / 100,
    employer_retirement_contribution: Math.max(0, parseAmt(f.employer_retirement_contribution)),
    pre_tax_deductions: f.detailed ? sumDetailedDeductions(f) : parseAmt(f.pre_tax_deductions),
    has_detailed_breakdown: f.detailed,
    federal_withholding: parseAmt(f.federal_withholding),
    ss_withholding: parseAmt(f.ss_withholding),
    medicare_withholding: parseAmt(f.medicare_withholding),
    state_withholding: parseAmt(f.state_withholding),
    healthcare_deduction: parseAmt(f.healthcare_deduction),
    hsa_contribution: parseAmt(f.hsa_contribution),
    additional_tax_reserve: parseAmt(f.additional_tax_reserve),
  };
}

/** Sum of the deduction components entered in the detailed breakdown. */
export function sumDetailedDeductions(f: {
  healthcare_deduction: string; hsa_contribution: string; pre_tax_deductions: string;
}): number {
  return parseAmt(f.healthcare_deduction) + parseAmt(f.hsa_contribution) + parseAmt(f.pre_tax_deductions);
}

/**
 * Derive the standalone "Other pre-tax deductions" value from the persisted
 * aggregate `pre_tax_deductions`, removing the detailed components that are
 * already stored separately (health insurance, HSA). Clamped at zero.
 */
export { deriveOtherPreTax } from "@/lib/plannerOccurrenceLedger";
import { deriveOtherPreTax, pickExistingBankTransactionId } from "@/lib/plannerOccurrenceLedger";







/** Non-payroll business draw (Schedule C, K-1, S-corp distribution). */
const isBusinessDrawSubtype = (subtype: string | null | undefined): boolean => {
  const f = subtypeMeta(subtype ?? "")?.filingType ?? normalizeFilingType(subtype ?? "");
  return f === "1099_schedule_c" || f === "k1_partnership" || f === "scorp_distribution";
};

const emptyForm = (monthIdx?: number, planYear?: number): StreamForm => {
  const now = new Date();
  // New plans default into the financial year being viewed.
  const year = planYear ?? now.getFullYear();
  const month = monthIdx !== undefined ? monthIdx : planYear != null && planYear !== now.getFullYear() ? 0 : now.getMonth();
  const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-15`;
  return {
    company: "",
    source_id: null,
    source_name: "",
    source_save_as_new: false,
    source_new_kind: null,
    ui_income_subtype: "w2_user",
    pay_frequency: "biweekly",
    custom_interval_days: "14",
    start_date: dateStr,
    end_date: "",
    paycheck_amount: "",
    taxes_withheld: "",
    federal_withholding: "",
    state_withholding: "",
    ss_withholding: "",
    medicare_withholding: "",
    total_federal_payroll_taxes: "",
    retirement_401k: "",
    retirement_roth: "",
    mandatory_pension: "",
    employer_db_pension: "",
    after_tax_deductions: "",
    employer_retirement_contribution: "",
    healthcare_deduction: "",
    hsa_contribution: "",
    pre_tax_deductions: "",
    additional_tax_reserve: "",
    forecast_expense_per_period: "",
    forecast_expense_notes: "",
    notes: "",
    is_active: true,
    include_in_tax: true,
  };
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_GROSS = 10_000_000;

export type PlannedIncomeFormErrors = Partial<
  Record<
    "start_date" | "ui_income_subtype" | "company" | "paycheck_amount" | "pay_frequency" | "custom_interval_days" | "end_date",
    string
  >
>;

/**
 * Inline validation for the Add/Edit Planned Income form. Presentation-only:
 * returns friendly messages and never alters any stored value or calculation.
 */
export function validatePlannedIncomeForm(form: StreamForm, opts?: { validFrequencies?: string[] }): PlannedIncomeFormErrors {
  const errors: PlannedIncomeFormErrors = {};
  const frequencies = opts?.validFrequencies;
  const isOneTime = form.pay_frequency === "single";
  const isW2 = form.ui_income_subtype === "w2_user" || form.ui_income_subtype === "w2_partner";

  // Date
  if (!form.start_date?.trim()) {
    errors.start_date = isOneTime ? "Pick the date of this payment." : "Pick a start date.";
  } else if (!ISO_DATE_RE.test(form.start_date) || isNaN(new Date(`${form.start_date}T00:00:00`).getTime())) {
    errors.start_date = "That date doesn't look right — pick one from the calendar.";
  }

  // Income source (subtype)
  if (!form.ui_income_subtype?.trim()) {
    errors.ui_income_subtype = "Choose an income source.";
  } else if (!VALID_SUBTYPES.has(form.ui_income_subtype)) {
    errors.ui_income_subtype = "Choose an income source from the list.";
  }

  // Company
  const hasCompany = !!form.source_id || !!form.source_name.trim() || !!form.company.trim();
  if (isW2 && !form.source_id && !form.source_name.trim()) {
    errors.company = 'Pick a company or enter one under "Other".';
  } else if (!hasCompany) {
    errors.company = "Add a company or source name so you can tell entries apart.";
  } else if (!form.source_id && form.source_save_as_new && !form.source_new_kind) {
    errors.company = "Choose what kind of source this is before saving it for reuse.";
  }

  // Gross income
  const grossRaw = (form.paycheck_amount ?? "").trim();
  const gross = Number(grossRaw);
  if (!grossRaw) {
    errors.paycheck_amount = "Enter the gross amount of this paycheck.";
  } else if (!Number.isFinite(gross)) {
    errors.paycheck_amount = "Enter a number, like 5000.";
  } else if (gross <= 0) {
    errors.paycheck_amount = "Gross income must be greater than $0.";
  } else if (gross > MAX_GROSS) {
    errors.paycheck_amount = "That amount looks too large — double-check it.";
  }

  // Frequency
  if (!form.pay_frequency?.trim()) {
    errors.pay_frequency = "Choose how often this repeats.";
  } else if (frequencies && !frequencies.includes(form.pay_frequency)) {
    errors.pay_frequency = "Choose a frequency from the list.";
  }

  // Custom interval (only relevant for the custom frequency)
  if (form.pay_frequency === "custom") {
    const days = Number((form.custom_interval_days ?? "").trim());
    if (!Number.isFinite(days) || !Number.isInteger(days) || days < 1) {
      errors.custom_interval_days = "Enter a whole number of days (1 or more).";
    } else if (days > 365) {
      errors.custom_interval_days = "Use 365 days or fewer.";
    }
  }

  // End date must not precede the start date
  if (!isOneTime && form.end_date?.trim()) {
    if (!ISO_DATE_RE.test(form.end_date)) {
      errors.end_date = "That date doesn't look right — pick one from the calendar.";
    } else if (form.start_date && form.end_date < form.start_date) {
      errors.end_date = "End date must be on or after the start date.";
    }
  }

  return errors;
}

/** Map a saved stream's stored subtype back to a valid UI Select value. */
function hydrateSubtype(s: ProjectedIncomeStream): string {
  const ui = s.ui_income_subtype;
  if (ui && VALID_SUBTYPES.has(ui)) return ui;
  // Fallback from canonical company_type for legacy rows.
  const t = (s.company_type || "").toLowerCase().trim();
  if (t === "w2" || t === "w2_user") return "w2_user";
  if (t === "w2_partner") return "w2_partner";
  if (t === "1099" || t === "1099_schedule_c") return "1099_schedule_c";
  if (t === "k1" || t === "k1_partnership") return "k1_partnership";
  if (t === "scorp_w2") return "scorp_w2";
  if (t === "scorp_distribution") return "scorp_distribution";
  return "w2_user";
}

/** Map a SourceKind to a sensible default UI subtype when picking a new source. */
function defaultSubtypeForSourceKind(kind: SourceKind | undefined): string | null {
  if (!kind) return null;
  if (kind === "w2_employer") return "w2_user";
  if (kind === "personal") return "other_income";
  if (kind === "1099_schedule_c") return "1099_schedule_c";
  if (kind === "k1_partnership") return "k1_partnership";
  if (kind === "s_corp") return "scorp_w2";
  if (kind === "other_business") return "1099_schedule_c";
  return null;
}

export default function ProjectedIncome() {
  const navigate = useNavigate();
  const [recurringWarning, setRecurringWarning] = useState<{
    company: string;
    amount: number;
    frequency: string;
  } | null>(null);
  const { companies: savedCompanies, closedCompanyIds, closureLookup } = useCompanies();
  const { data: streams, isLoading: streamsLoading } = useProjectedStreams();
  const { data: bonuses, isLoading: bonusesLoading } = useProjectedBonuses();
  const { data: overrides } = useStreamOverrides();
  const { data: plannerConversions } = usePlannerConversions();
  const { data: incomeEntries } = useIncomeEntries();
  const { data: businessTransactions } = useTransactions();
  const { data: taxSettings } = useTaxSettings();
  const {
    forecastEstimate, forecastDebug, onboardingForecast, payrollTaxReconciliation,
    recordSelection, reconciledYtdSummariesForecast, standaloneEmployeeRetirement, selfEmployedEmployerRetirement, canonicalInputs,
  } = useTaxEstimate();
  // The Planner shows the shared selected financial year.
  const { year: planYear, position: planYearPosition } = useFinancialYear();
  // Employers as they stood in the selected year: who works each job follows that year's election.
  const companies = useMemo(() => companiesForTaxYear(savedCompanies, planYear), [savedCompanies, planYear]);
  // CANONICAL withholding — shared with Personal Income + Tax Overview.
  useCanonicalWithholding("ProjectedIncome");

  const addStream = useAddStream();
  const updateStream = useUpdateStream();
  const changeStreamFromDate = useChangeStreamFromDate();
  const deleteStream = useDeleteStream();
  const addOverride = useAddOverride();
  const updateOverride = useUpdateOverride();
  const deleteOverride = useDeleteOverride();

  const confirmSuggested = useConfirmSuggestedMatch();
  const [dismissedSuggestions, setDismissedSuggestions] = useState<Set<string>>(new Set());
  const deleteBonus = useDeleteBonus();
  const updateBonus = useUpdateBonus();
  const addIncome = useAddIncome();
  const addPersonalIncome = useAddPersonalIncome();
  const manualConvert = useManualPlannerConvert();
  const createSource = useCreateIncomeSource();

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  /** Set while the editor holds a copy of an existing paycheck (saved as a new one-time paycheck). */
  const [copySource, setCopySource] = useState<{ label: string; date: string; notes: string; template: PaycheckCopyTemplate } | null>(null);
  const [form, setForm] = useState<StreamForm>(emptyForm());
  /** Edit only: date the change starts. Empty = change the whole schedule (unchanged behaviour). */
  const [effectiveFrom, setEffectiveFrom] = useState("");
  /** Add only: how the recurring W-2 paycheck is filled in. */
  const [planMethod, setPlanMethod] = useState<PaycheckPlanMethod>("gross_per_paycheck");
  const [planInputs, setPlanInputs] = useState({ annual: "", federalPct: "", statePct: "", retirementPct: "" });
  const [planNotes, setPlanNotes] = useState<string[]>([]);
  /** Add only: classifications of the recorded paycheck the plan was filled from, and the employer it belongs to. */
  const [planPaycheck, setPlanPaycheck] = useState<{ employer: string; source: PreviousPaycheckPlanSource } | null>(null);
  const resetPlanHelpers = () => {
    setEffectiveFrom("");
    setPlanMethod("gross_per_paycheck");
    setPlanInputs({ annual: "", federalPct: "", statePct: "", retirementPct: "" });
    setPlanNotes([]);
    setPlanPaycheck(null);
  };
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [detailEntry, setDetailEntry] = useState<ProjectedPaycheck | null>(null);
  const [convertTarget, setConvertTarget] = useState<ProjectedPaycheck | null>(null);
  const [convertEmployerAmount, setConvertEmployerAmount] = useState("");
  const [convertDestination, setConvertDestination] = useState<"business" | "personal">("business");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [usingCompanyDefaults, setUsingCompanyDefaults] = useState(false);
  /** field key -> where its prefilled value came from (drives "using default" badges). */
  const [defaultedFields, setDefaultedFields] = useState<Record<string, string>>({});

  const [showSourceError, setShowSourceError] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  // Months start collapsed — the summary numbers answer most questions.
  const [expandedMonths, setExpandedMonths] = useState<Set<number>>(() => new Set<number>());
  // Mobile summary card starts collapsed to push Monthly Plan higher.
  const [summaryOpen, setSummaryOpen] = useState(false);

  const [showPreviousMonths, setShowPreviousMonths] = useState(false);
  const [highlightKey, setHighlightKey] = useState<string | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const [searchParams, setSearchParams] = useSearchParams();

  // Override edit state
  const [overrideTarget, setOverrideTarget] = useState<{ streamId: string; date: string } | null>(null);
  const [overrideSaving, setOverrideSaving] = useState(false);
  /** Calculated Social Security / Medicare the edit dialog opened with, and the occurrence they belong to. */
  const [overridePayroll, setOverridePayroll] = useState<{ entry: ProjectedPaycheck; hydrated: OverridePayrollHydration } | null>(null);
  /** UI-only: whether the Detailed breakdown card is expanded. Never affects saved values. */
  const [breakdownOpen, setBreakdownOpen] = useState(false);

  const [overrideForm, setOverrideForm] = useState<OverrideForm>({
    paycheck_amount: "", taxes_withheld: "", retirement_401k: "", retirement_roth: "", mandatory_pension: "", employer_db_pension: "", after_tax_deductions: "",
    employer_retirement_contribution: "", pre_tax_deductions: "", notes: "", new_date: "",
    detailed: false, federal_withholding: "", ss_withholding: "", medicare_withholding: "",
    state_withholding: "", healthcare_deduction: "", hsa_contribution: "", additional_tax_reserve: "",
  });

  // Bonus edit state
  const [bonusEditTarget, setBonusEditTarget] = useState<{ id: string; streamId: string } | null>(null);
  const [bonusEditForm, setBonusEditForm] = useState<{ name: string; amount: string; taxes_withheld: string; scheduled_date: string }>({
    name: "", amount: "", taxes_withheld: "", scheduled_date: "",
  });
  const [bonusDeleteConfirm, setBonusDeleteConfirm] = useState<{ id: string; label: string } | null>(null);
  const [mobileActionsEntry, setMobileActionsEntry] = useState<ProjectedPaycheck | null>(null);
  const [mobileSkipConfirm, setMobileSkipConfirm] = useState<ProjectedPaycheck | null>(null);
  // Delete flow for occurrences already converted/sent to a ledger.

  const num = (v: string) => parseFloat(v) || 0;
  const companyNames = useMemo(() => companies.filter((c) => !closedCompanyIds.has(c.id)).map((c) => c.name).sort(), [companies, closedCompanyIds]);
  const userType = deriveUserTypeFromIncomeStreams(taxSettings?.householdIncomeStreams);
  const isW2Only = userType === "W2_ONLY";
  const { featureAccess, can: canFeature } = useFeatureAccess(userType);
  const canForecastMode = canFeature("incomePlannerForecastMode");
  const spouseW2Locked = featureAccess.spouseW2Support?.status === "locked";
  const multipleW2Locked = featureAccess.multipleW2Jobs?.status === "locked";

  // Income entries for matching (replaces the old date-only filtering)
  const incomeEntriesForMatching = useMemo(() => {
    return incomeEntries || [];
  }, [incomeEntries]);

  // Build an override lookup for finding existing override IDs
  const overrideLookup = useMemo(() => {
    const map = new Map<string, ProjectedIncomeOverride>();
    if (overrides) {
      for (const o of overrides) {
        // Index by anchor (override_date) AND by display date (new_date) when moved,
        // so ledger rows showing at the moved date can still find their override.
        map.set(`${o.stream_id}:${o.override_date}`, o);
        if (o.new_date) map.set(`${o.stream_id}:${o.new_date}`, o);
      }
    }
    return map;
  }, [overrides]);

  // For any converted planner occurrence, look up the ledger date shown on the
  // resulting Personal/Business income row so the planner can display the
  // "→ Personal Income (MM-DD)" trace-back next to the Converted badge.
  const conversionLedgerDate = useMemo(() => {
    const map = new Map<string, string>(); // `${stream_id}:${occurrence_date}` -> income_date
    const incomeById = new Map<string, string>();
    for (const e of incomeEntries || []) incomeById.set(e.id, e.income_date);
    for (const c of plannerConversions || []) {
      if (!c.stream_id || !c.occurrence_date) continue;
      const iid = (c as any).income_entry_id as string | null;
      if (iid && incomeById.has(iid)) {
        map.set(`${c.stream_id}:${c.occurrence_date}`, incomeById.get(iid)!);
      }
    }
    return map;
  }, [plannerConversions, incomeEntries]);

  // Map business transactions to the matchable shape (income-typed only —
  // mirrors the bucket router in generateProjectedPaychecks).
  const businessTxsForMatching = useMemo(() => {
    if (!businessTransactions) return [];
    return businessTransactions
      .filter((t) => t.transaction_type === "income")
      .map((t) => ({
        id: t.id,
        transaction_date: t.transaction_date,
        vendor: t.vendor,
        amount: Number(t.amount),
        source_id: t.source_id,
        status: t.status,
        transaction_type: t.transaction_type,
        origin_type: (t as any).origin_type ?? null,
        origin_planner_conversion_id: (t as any).origin_planner_conversion_id ?? null,
      }));
  }, [businessTransactions]);

  const projectedPaychecks = useMemo(() => {
    if (!streams || !bonuses) return [];
    return generateYearScopedProjectedPaychecks(streams, bonuses, incomeEntriesForMatching, overrides || [], plannerConversions || [], businessTxsForMatching,
      employerRetirementReducesByStream(streams, companies), closureLookup, employerMatchFormulaByStream(streams, companies), fsaConfigsByStream(streams, companies), planYear, healthcarePretaxByStream(streams, companies), companies as any);
  }, [streams, bonuses, incomeEntriesForMatching, overrides, plannerConversions, businessTxsForMatching, companies, closureLookup, planYear]);

  const projectedTotals = useMemo(() => getProjectedTotals(projectedPaychecks, streams || []), [projectedPaychecks, streams]);
  /** Streams with at least one occurrence (any status) dated in the selected year. */
  const streamIdsInPlanYear = useMemo(() => new Set(projectedPaychecks.map((p) => p.streamId).filter(Boolean)), [projectedPaychecks]);

  // Company and annual totals come from the selected year's dated paychecks in
  // the shared annual preview (confirmed recorded paychecks replace their
  // projections) — never from pay frequency × amount.
  const annualPreview = useMemo(() => {
    if (!streams) return null;
    return buildAnnualFinancialPreview({
      taxYear: planYear,
      filingStatus: ((taxSettings as any)?.filingStatus || "single") as any,
      paychecks: projectedPaychecks,
      streams,
      companies: companies as any,
      includeStatuses: ["active", "past_due", "suggested", "matched", "converted"],
      incomeEntries: incomeEntriesForMatching as any,
      conversions: (plannerConversions || []) as any,
      // Your own limit includes the age-based catch-up; a spouse's date of birth is not saved.
      employeeDeferralLimit: {
        primary: getEmployeeDeferralLimit(planYear, getCatchUpForDateOfBirth(planYear, (taxSettings as any)?.dateOfBirth ?? null)),
      },
    });
  }, [streams, projectedPaychecks, companies, planYear, taxSettings, incomeEntriesForMatching, plannerConversions]);
  const yearGrossByStream = useMemo(() => {
    const out: Record<string, number> = {};
    for (const row of annualPreview?.paychecks ?? []) {
      out[row.streamId] = Math.round(((out[row.streamId] || 0) + row.grossCompensation + row.businessRevenue) * 100) / 100;
    }
    return out;
  }, [annualPreview]);
  // A separate suggestion only: the plan keeps the saved elections until a dated change is saved.
  const deferralRecommendations = useMemo(
    () => (annualPreview ? recommendDeferralAdjustments(annualPreview.payrollTax, { effectiveFrom: getTodayLocalDateString() }) : []),
    [annualPreview],
  );

  // Same source breakdown that supplies the shared forecast, never raw ledger
  // mirrors or a separate annual target calculation.
  const onboardingEstimate = useMemo(() => {
    if (onboardingForecast.length === 0) return null;
    return onboardingForecast.reduce((sum, row) => ({
      annual: sum.annual + row.total, recorded: sum.recorded + row.recorded,
      planned: sum.planned + row.planned, earlierEstimate: sum.earlierEstimate + row.historical,
      anyUserYtd: sum.anyUserYtd || row.userYtd,
    }), { annual: 0, recorded: 0, planned: 0, earlierEstimate: 0, anyUserYtd: false });
  }, [onboardingForecast]);
  const federalWithholdingBreakdown = useMemo(
    () => getProjectedFederalWithholdingBreakdown(projectedPaychecks, streams || []),
    [projectedPaychecks, streams],
  );

  // Confirmation summary for "Stop future income": how many planned future
  // occurrences disappear, and what stays untouched.
  const stopFutureSummary = useMemo(() => {
    if (!deleteConfirm) return null;
    return buildStopFutureSummary(projectedPaychecks, deleteConfirm);
  }, [deleteConfirm, projectedPaychecks]);


  const byMonth = useMemo(() => {
    const map = new Map<number, ProjectedPaycheck[]>();
    for (let i = 0; i < 12; i++) map.set(i, []);
    projectedPaychecks.forEach((p) => {
      const month = parseInt(p.date.split("-")[1], 10) - 1;
      map.get(month)?.push(p);
    });
    return map;
  }, [projectedPaychecks]);

  // Year at a glance: one shared summary built from the full-year estimate,
  // its own record selection (a merged payment is one record) and the
  // projected totals above. No ledger rows are summed on this page.
  const employerReducesByStream = useMemo(() => employerRetirementReducesByStream(streams || [], companies), [streams, companies]);
  const plannerSummary = useMemo(() => {
    const planned = (canonicalInputs?.includePlannedTaxInputs ?? null) as any;
    return buildPlannerFinancialSummary({
      taxYear: planYear,
      selection: recordSelection?.actualPlusPlanned ?? null,
      ytdSummaries: reconciledYtdSummariesForecast,
      standaloneEmployee: standaloneEmployeeRetirement?.forecast,
      selfEmployedEmployer: selfEmployedEmployerRetirement?.forecast,
      recordedHsa: planned
        ? {
            payroll: Number(planned.taxSavingsComponents?.payrollHsaPersonal || 0) + Number(planned.taxSavingsComponents?.payrollHsaBusiness || 0),
            aboveLine: Number(planned.personalNonW2HsaAboveLine || 0) + Number(planned.businessNonW2HsaAboveLine || 0),
          }
        : null,
      projectedTotals,
      projectedPaychecks,
      employerReducesByStream,
      companies: companies as any,
      estimateGrossIncome: forecastDebug?.totalGrossIncome ?? null,
      estimateTaxLiability: forecastEstimate?.totalTaxLiability ?? null,
      planAnnual: annualPreview?.annual ?? null,
    });
  }, [planYear, recordSelection, reconciledYtdSummariesForecast, standaloneEmployeeRetirement, selfEmployedEmployerRetirement, canonicalInputs,
    projectedTotals, projectedPaychecks, employerReducesByStream, companies, forecastDebug, forecastEstimate, annualPreview]);
  const expectedAnnual = plannerSummary.expectedAnnualIncome;
  const projected401k = plannerSummary.retirement.employee.total;
  const projectedEmployerRetirement = plannerSummary.retirement.employer.total;
  const projectedRefund = forecastDebug ? Math.max(0, forecastDebug.countedCreditsTotal - forecastDebug.totalEstimatedTax) : 0;
  const projectedGap = forecastDebug?.remainingTaxDue ?? 0;
  const projectedHsa = plannerSummary.hsa.total;
  const projectedTaxes = plannerSummary.projectedTaxes;
  const projectedTakeHome = plannerSummary.takeHome;
  const effectiveRatePct = (() => {
    const r = Number(forecastEstimate?.effectiveRate ?? 0);
    return r <= 1 ? r * 100 : r;
  })();
  const monthsRemaining = planYearPosition === "past" ? 0 : planYearPosition === "future" ? 12 : 12 - new Date().getMonth();

  const visibleIncomeSubtypes = useMemo(() =>
    filterIncomeTypeOptions(INCOME_SUBTYPES, taxSettings?.householdIncomeStreams, form.ui_income_subtype),
    [taxSettings?.householdIncomeStreams, form.ui_income_subtype],
  );
  const subtypeIsDisabled = isIncomeEntryTypeDisabled(taxSettings?.householdIncomeStreams, form.ui_income_subtype);

  const toggleMonth = (m: number) => {
    setExpandedMonths((prev) => {
      const next = new Set(prev);
      if (next.has(m)) next.delete(m);
      else next.add(m);
      return next;
    });
  };

  // Deep-link from "View in Income Planner" (Personal Income drawer).
  // Expand the target month, scroll the row into view, briefly ring it.
  useEffect(() => {
    const raw = searchParams.get("highlight");
    if (!raw) return;
    const [, dateStr] = raw.split(":");
    if (!dateStr) return;
    const monthIdx = parseInt(dateStr.split("-")[1], 10) - 1;
    if (Number.isFinite(monthIdx)) {
      setExpandedMonths((prev) => {
        if (prev.has(monthIdx)) return prev;
        const next = new Set(prev);
        next.add(monthIdx);
        return next;
      });
      const today = new Date();
      if (monthIdx < today.getMonth()) setShowPreviousMonths(true);
    }
    setHighlightKey(raw);
    // Give the collapsible time to open before scrolling.
    const t = setTimeout(() => {
      const el = rowRefs.current.get(raw);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      // Clear the query param so the highlight is a one-shot.
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete("highlight");
        return next;
      }, { replace: true });
    }, 300);
    // Fade the highlight after a few seconds.
    const t2 = setTimeout(() => setHighlightKey(null), 3500);
    return () => { clearTimeout(t); clearTimeout(t2); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.get("highlight")]);

  // Deep-link from the unresolved-paycheck review: ?resolve=<streamId>:<date>:<record|reschedule>
  // opens this page's own record / edit dialog for that one occurrence.
  const resolveParam = searchParams.get("resolve");
  useEffect(() => {
    if (!resolveParam) return;
    const [streamId, date, action] = resolveParam.split(":");
    const entry = projectedPaychecks.find((p) => p.streamId === streamId && p.date === date);
    if (!entry) return; // Planner still loading — retried when the occurrences arrive.
    const stillOpen = entry.matchStatus === "past_due" || entry.matchStatus === "active" || entry.matchStatus === "suggested";
    if (stillOpen && entry.type === "paycheck" && action === "reschedule") openOverrideEdit(entry);
    else if (stillOpen && action === "record" && entry.matchStatus !== "suggested") openConvert(entry);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("resolve");
      return next;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolveParam, projectedPaychecks]);

  // Deep-link from the notification center: /projected-income?add=1 opens the
  // Add Planned Income form directly. Display-only routing.
  useEffect(() => {
    if (searchParams.get("add") !== "1") return;
    resetForm();
    setShowForm(true);
    const next = new URLSearchParams(searchParams);
    next.delete("add");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.get("add")]);

  const setField = (key: keyof StreamForm, value: string | boolean) => {
    setTouched((t) => (t[key as string] ? t : { ...t, [key as string]: true }));
    // Any manual edit clears the "using default" badge for that field.
    setDefaultedFields((d) => {
      if (!d[key as string]) return d;
      const next = { ...d };
      delete next[key as string];
      return next;
    });
    setForm((p) => ({ ...p, [key]: value }));
  };


  const formErrors = useMemo(
    () => validatePlannedIncomeForm(form, { validFrequencies: PAY_FREQUENCIES.map((f) => f.value) }),
    [form],
  );
  const hasFormErrors = Object.keys(formErrors).length > 0;
  /** Show an error only once the user has interacted with the field or tried to save. */
  const fieldError = (key: keyof PlannedIncomeFormErrors) =>
    submitAttempted || touched[key] ? formErrors[key] : undefined;

  /** Resolve which advanced fields to render — driven by selected company's
   *  Settings → Advanced tax settings. Falls back to filing-type defaults
   *  derived from the chosen UI subtype when no company is linked. */
  const isBusinessSubtype = useMemo(() => isBusinessDrawSubtype(form.ui_income_subtype), [form.ui_income_subtype]);
  // One shared resolver (also used by the single-paycheck editor and the
  // Personal Income form): every field follows its own employer setting.
  const formVisibility = useMemo(() => {
    const company = form.source_id
      ? companies.find((c) => c.id === form.source_id)
      : undefined;
    const meta = subtypeMeta(form.ui_income_subtype);
    const filingType = company?.companyType
      ? normalizeFilingType(company.companyType)
      : (meta?.filingType ?? normalizeFilingType(form.ui_income_subtype));
    return resolvePaycheckFieldVisibility({ filingType, advancedFieldVisibility: company?.advancedFieldVisibility, businessDraw: isBusinessSubtype });
  }, [companies, form.source_id, form.ui_income_subtype, isBusinessSubtype]);
  // Enabled in Company Settings, or carried by the schedule being edited (e.g. from last year's plan).
  const scheduleFields = useMemo(() => resolvePlannerScheduleFields({
    visibility: formVisibility,
    saved: editingId ? (streams || []).find((st) => st.id === editingId) : null,
    isW2: form.ui_income_subtype === "w2_user" || form.ui_income_subtype === "w2_partner",
  }), [formVisibility, editingId, streams, form.ui_income_subtype]);
  const visibleFields: Record<ToggleKey, boolean> = scheduleFields.fields;
  /** Self-employed health insurance applies to 1099 and K-1 income only. */
  const isSelfEmployedHealthFiling = (companyType?: string | null, subtype?: string | null) => {
    const f = companyType ? normalizeFilingType(companyType) : (subtypeMeta(subtype ?? "")?.filingType ?? normalizeFilingType(subtype ?? ""));
    return f === "1099_schedule_c" || f === "k1_partnership";
  };
  const healthDeductibleSelect = (value: string | undefined, onChange: (v: "deductible" | "nondeductible") => void, testId: string) => (
    <Select value={value === "nondeductible" ? "nondeductible" : "deductible"} onValueChange={(v) => onChange(v as "deductible" | "nondeductible")}>
      <SelectTrigger className="h-9 text-xs" data-testid={testId} aria-label="Health insurance tax treatment"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="deductible">Deductible</SelectItem>
        <SelectItem value="nondeductible">Nondeductible</SelectItem>
      </SelectContent>
    </Select>
  );
  const formHealthSelfEmployed = isSelfEmployedHealthFiling(companies.find((c) => c.id === form.source_id)?.companyType, form.ui_income_subtype);

  /**
   * Relevance layer on top of the company toggles: hides advanced fields that
   * cannot apply to the selected frequency / income source. Purely presentational —
   * saving still uses `showField` so no stored values change meaning.
   */
  const isRelevant = (key: ToggleKey): boolean => {
    // Company toggles (payroll health insurance / HSA never apply to business draws).
    if (!formVisibility.show(key) && !scheduleFields.carried.includes(key)) return false;
    // Catch-all withheld duplicates the detailed W-2 payroll breakdown.
    if (key === "taxes_withheld" && visibleFields.federal_withholding) return false;
    // State withholding only when the user tracks a state income tax.
    if (key === "state_withholding" && !taxSettings?.stateIncomeTaxEnabled) return false;
    // Nothing to reserve separately when payroll already withholds for you.
    if (key === "additional_tax_reserve" && visibleFields.federal_withholding && !isBusinessSubtype) return false;
    return true;
  };
  const showField = (key: ToggleKey) => isRelevant(key);

  /** Employer paycheck-reduction setting for the form's company (net cash only). */
  const formEmployerReduces = useMemo(() => {
    const company = form.source_id ? companies.find((c) => c.id === form.source_id) : undefined;
    const meta = subtypeMeta(form.ui_income_subtype);
    const filingType = company?.companyType
      ? normalizeFilingType(company.companyType)
      : (meta?.filingType ?? normalizeFilingType(form.ui_income_subtype));
    return resolveEmployerPaycheckReduction(filingType, company?.advancedFieldVisibility);
  }, [companies, form.source_id, form.ui_income_subtype]);

  /** Company funding defaults for the form's employer (applied to a new plan only). */
  const formFundingDefaults = useMemo(() => {
    const company = form.source_id ? companies.find((c) => c.id === form.source_id) : undefined;
    const meta = subtypeMeta(form.ui_income_subtype);
    const filingType = company?.companyType
      ? normalizeFilingType(company.companyType)
      : (meta?.filingType ?? normalizeFilingType(form.ui_income_subtype));
    return resolveRetirementFundingDefaults(filingType, company?.advancedFieldVisibility as any);
  }, [companies, form.source_id, form.ui_income_subtype]);

  /** "Copy a previous paycheck" source, while the form still names that paycheck's employer. */
  const planSource = !editingId && !copySource && planPaycheck && planPaycheck.employer === (form.source_id || form.source_name.trim().toLowerCase())
    ? planPaycheck.source : null;
  /** What the schedule editor opened with (saved schedule, copied paycheck or the recorded paycheck a plan was filled from); null otherwise. */
  const formClassifiedSource = useMemo<PlannerClassifiedSource | null>(() => {
    if (editingId) return plannerClassifiedSource((streams || []).find((st) => st.id === editingId));
    return plannerClassifiedSource(copySource?.template ?? planSource);
  }, [editingId, copySource, planSource, streams]);
  const formIncludedFsa = (f: { fsa_included?: Partial<Record<FsaKind, string>> }): Partial<Record<FsaKind, number>> =>
    Object.fromEntries(Object.entries(f.fsa_included ?? {}).filter(([, v]) => v !== "").map(([k, v]) => [k, num(v ?? "")]));
  /**
   * Schedule editor money as it will be saved: classified retirement / after-tax
   * detail, and the Other Pre-Tax total (when its field is hidden, an entered
   * FSA amount joins the saved total and the unrelated remainder is kept).
   */
  const scheduleMoney = () => {
    const saved = editingId ? (streams || []).find((st) => st.id === editingId) : (copySource?.template ?? planSource);
    const savedNotes = (editingId ? saved?.notes : (copySource?.notes ?? planSource?.notes)) || "";
    const preTaxHidden = !visibleFields.pre_tax_deductions;
    const included = formIncludedFsa(form);
    const classified = buildPlannerClassified(
      // A new plan never saves an amount whose field this employer hides.
      { ...form, retirement_401k: visibleFields.retirement_401k || formClassifiedSource ? form.retirement_401k : "" },
      formClassifiedSource,
      // Company funding defaults reach a NEW plan only; a saved or copied one keeps its own methods.
      {
        employerAmount: num(form.employer_retirement_contribution), defaults: editingId ? null : formFundingDefaults, employerReduces: formEmployerReduces.retirement,
        // The company's tax treatment reaches a plan that has no mandatory contribution of its own yet.
        pensionPretax: mandatoryPensionTaxForYear(companies.find((c) => c.id === form.source_id)?.advancedFieldVisibility, Number(String(form.start_date || "").slice(0, 4)) || planYear) === "pretax",
      },
    );
    return {
      classified, included, preTaxHidden,
      // A pre-tax mandatory contribution is part of the Other Pre-Tax total: only its change is added.
      preTax: Math.max(0, (preTaxHidden
        ? preTaxWithIncludedFsa(saved?.pre_tax_deductions, readPlannerFsa(savedNotes), included)
        : num(form.pre_tax_deductions)) + classified.preTaxPensionDelta),
    };
  };

  /**
   * "Other pre-tax" as the editors show it. The editor's own value is the saved
   * pre-tax total, which holds a pre-tax mandatory retirement / pension
   * contribution; that part has its own field, so it is taken out of what is
   * shown and put back when the field is edited. Editing either leaves the other alone.
   */
  const otherPreTaxField = (value: string, loaded: PayrollDetail | null | undefined, included: Partial<Record<FsaKind, number>> = {}) => {
    const pension = mandatoryPensionPreTax(loaded);
    const inside = pension + fsaTotal(included);
    return {
      value: inside > 0 ? String(plannerOtherPreTax(value, pension, included)) : value,
      toForm: (typed: string) => (inside > 0 ? String(plannerPreTaxTotal(typed, pension, included)) : typed),
    };
  };
  /** Schedule editor: an FSA amount is its own deduction, so the saved pre-tax total moves with it. */
  const setScheduleFsa = (kind: FsaKind, typed: string) => setForm((p) => {
    const next = { ...p.fsa_included, [kind]: typed };
    const delta = fsaTotal(formIncludedFsa({ fsa_included: next })) - fsaTotal(formIncludedFsa(p));
    return { ...p, fsa_included: next, pre_tax_deductions: String(Math.max(0, Math.round((num(p.pre_tax_deductions) + delta) * 100) / 100)) };
  });

  /** The single-paycheck editor's money as it will be saved (same rules as the schedule editor). */
  const overrideMoney = () => {
    const streamId = overrideTarget?.streamId;
    const stream = (streams || []).find((st) => st.id === streamId);
    const existing = overrideTarget ? overrideLookup.get(`${overrideTarget.streamId}:${overrideTarget.date}`) : undefined;
    const entry = overridePayroll?.entry;
    const source: PlannerClassifiedSource | null = entry
      ? { retirement401k: Number(entry.retirement401k) || 0, detail: entry.payrollDetail ?? {}, hadTag: hasPayrollDetail(existing?.notes) || hasPayrollDetail(stream?.notes) }
      : null;
    const preTaxHidden = !employerSettingsForStream(streamId).fields.show("pre_tax_deductions");
    const included = formIncludedFsa(overrideForm);
    const baseForm = preTaxHidden
      ? { ...overrideForm, pre_tax_deductions: String(preTaxWithIncludedFsa(overrideForm.pre_tax_deductions, readPlannerFsa(existing ? existing.notes : stream?.notes), included)) }
      : overrideForm;
    const employerReduces = employerSettingsForStream(streamId).reduces;
    const classified = buildPlannerClassified(overrideForm, source, {
      // A blank employer field means "automatic": the occurrence's own amount keeps its method.
      employerAmount: overrideForm.employer_retirement_contribution.trim() === "" ? Number(entry?.employerRetirementContribution) || 0 : num(overrideForm.employer_retirement_contribution),
      employerReduces,
      pensionPretax: mandatoryPensionTaxForYear(companies.find((c) => c.id === stream?.source_id)?.advancedFieldVisibility, Number(String(overrideForm.new_date || overrideTarget?.date || "").slice(0, 4)) || planYear) === "pretax",
    });
    // A pre-tax mandatory contribution is part of the Other Pre-Tax total: only its change is added.
    const form = classified.preTaxPensionDelta
      ? { ...baseForm, pre_tax_deductions: String(Math.max(0, num(baseForm.pre_tax_deductions) + classified.preTaxPensionDelta)) }
      : baseForm;
    return { form, included, preTaxHidden, classified, existing, stream, employerReduces, savedFunding: source?.detail.fund };
  };

  /** Visibility + paycheck-reduction for a saved stream's company (used by occurrence overrides). */
  const employerSettingsForStream = (streamId: string | undefined) => {
    const st = (streams || []).find((x) => x.id === streamId);
    const company = st?.source_id ? companies.find((c) => c.id === st.source_id) : undefined;
    const sub = st?.ui_income_subtype || st?.company_type || "w2";
    const filingType = company?.companyType
      ? normalizeFilingType(company.companyType)
      : (subtypeMeta(sub)?.filingType ?? normalizeFilingType(sub));
    const fields = resolvePaycheckFieldVisibility({ filingType, advancedFieldVisibility: company?.advancedFieldVisibility, businessDraw: isBusinessDrawSubtype(sub) });
    return {
      /** Same resolver as the schedule editor, for this paycheck's employer. */
      fields,
      visible: fields.show("employer_retirement_contribution"),
      reduces: resolveEmployerPaycheckReduction(filingType, company?.advancedFieldVisibility).retirement,
    };
  };

  const defaultedCount = Object.keys(defaultedFields).length;
  /** Small inline "using default" badge shown next to prefilled advanced fields. */
  const DefaultBadge = ({ field }: { field: keyof StreamForm }) => {
    const from = defaultedFields[field as string];
    if (!from) return null;
    return (
      <span className="ml-2 inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary align-middle">
        {from === "estimate" || from === "confirmed paycheck" ? from : `using default · ${from}`}
      </span>
    );
  };


  const resetForm = () => {
    setForm(emptyForm(undefined, planYear));
    resetPlanHelpers();
    setEditingId(null);
    setCopySource(null);
    setShowForm(false);
    setAdvancedOpen(false);
    setUsingCompanyDefaults(false);
    setDefaultedFields({});
    setShowSourceError(false);
    setSubmitAttempted(false);
    setTouched({});
  };

  const openAddForMonth = (monthIdx: number) => {
    setForm(emptyForm(monthIdx, planYear));
    resetPlanHelpers();
    setEditingId(null);
    setCopySource(null);
    setAdvancedOpen(false);
    setUsingCompanyDefaults(false);
    setDefaultedFields({});
    setShowSourceError(false);
    setSubmitAttempted(false);
    setTouched({});
    setShowForm(true);
  };

  /** Editor values for a saved (or copied) planned income record. */
  const streamToForm = (s: ProjectedIncomeStream): StreamForm => {
    const subtype = hydrateSubtype(s);
    return {
      company: s.company,
      source_id: s.source_id ?? null,
      source_name: s.source_id ? "" : (s.company || ""),
      source_save_as_new: false,
      source_new_kind: null,
      ui_income_subtype: subtype,
      pay_frequency: s.pay_frequency,
      custom_interval_days: String(s.custom_interval_days || 14),
      start_date: s.start_date,
      end_date: s.end_date || "",
      paycheck_amount: String(s.paycheck_amount),
      taxes_withheld: String(s.taxes_withheld),
      federal_withholding: String(s.federal_withholding || 0),
      state_withholding: String(s.state_withholding || 0),
      ss_withholding: String(s.ss_withholding || 0),
      medicare_withholding: String(s.medicare_withholding || 0),
      // Canonical Total Federal Payroll Taxes (shared wrapper).
      total_federal_payroll_taxes: String(getCanonicalTotalFederalPayrollTaxes(s as any)),
      // Traditional and Roth are held apart; pension, employer pension funding and
      // after-tax deductions come from the labelled payroll detail.
      ...(() => { const h = hydratePlannerClassified(plannerClassifiedSource(s)); return { ...h, retirement_401k: h.retirement_401k || "0" }; })(),
      employer_retirement_contribution: plannerEmployerInput(s),
      healthcare_deduction: String(s.healthcare_deduction || 0),
      hsa_contribution: String(s.hsa_contribution || 0),
      pre_tax_deductions: String(s.pre_tax_deductions),
      additional_tax_reserve: String(s.additional_tax_reserve || 0),
      forecast_expense_per_period: String(s.forecast_expense_per_period || 0),
      forecast_expense_notes: s.forecast_expense_notes || "",
      notes: withAutomaticPayrollNote(stripPayrollDetail(plannerEmployerNotes(plannerFsaNotes(s.notes || "", {}))), false),
      fsa_included: Object.fromEntries(Object.entries(readPlannerFsa(s.notes)).map(([k, v]) => [k, String(v)])),
      is_active: s.is_active,
      include_in_tax: s.include_in_tax,
    };
  };

  const openFormWith = (next: StreamForm, id: string | null) => {
    setForm(next);
    resetPlanHelpers();
    setEditingId(id);
    setAdvancedOpen(false);
    setUsingCompanyDefaults(false);
    setDefaultedFields({});
    setShowSourceError(false);
    setSubmitAttempted(false);
    setTouched({});
    setShowForm(true);
  };

  const startEdit = (s: ProjectedIncomeStream) => {
    setCopySource(null);
    openFormWith(streamToForm(s), s.id);
  };

  /**
   * Copy Paycheck: open the regular editor with this paycheck's amounts and
   * employer as a NEW one-time paycheck. Nothing is saved until the user picks
   * a date and saves; the original paycheck and its schedule are not written.
   */
  const openCopy = (entry: ProjectedPaycheck) => {
    const stream = (streams || []).find((s) => s.id === entry.streamId);
    if (!stream || !canCopyPaycheck(entry, stream)) return;
    const template = buildPaycheckCopyTemplate({
      entry, stream, override: overrideLookup.get(`${entry.streamId}:${entry.date}`) ?? null,
    });
    setCopySource({ label: entry.label, date: entry.date, notes: template.notes, template });
    openFormWith(streamToForm(template as ProjectedIncomeStream), null);
  };

  const isOneTime = form.pay_frequency === "single";
  const isW2Subtype = form.ui_income_subtype === "w2_user" || form.ui_income_subtype === "w2_partner";

  /** Confirmed paychecks from the chosen company that can be copied (newest first). */
  const previousPaycheckOptions = useMemo(() => {
    const name = (form.source_name || form.company || "").trim().toLowerCase();
    if (!form.source_id && !name) return [];
    return ((incomeEntries || []) as any[])
      .filter((e) => (form.source_id ? e.source_id === form.source_id : String(e.company || "").trim().toLowerCase() === name))
      .filter((e) => isRepresentativePaycheck(e))
      .sort((a, b) => String(b.income_date).localeCompare(String(a.income_date)));
  }, [incomeEntries, form.source_id, form.source_name, form.company]);

  /** Fill the form from a plan draft and badge where each amount came from. */
  const applyPlanDraft = (draft: PaycheckPlanDraft | null, classified?: Partial<StreamForm>) => {
    if (!draft) {
      toast.error("That paycheck could not be calculated. Check the start date and frequency.");
      return;
    }
    const badge: Record<string, string> = { confirmed: "confirmed paycheck", estimate: "estimate" };
    const labels: Record<string, string> = {};
    const next: StreamForm = { ...form, paycheck_amount: String(draft.grossPerPaycheck) };
    for (const [key, value] of Object.entries(draft.fields)) {
      if (!value) continue;
      (next as any)[key] = value.amount > 0 ? String(value.amount) : "";
      if (value.amount > 0 && badge[value.provenance]) labels[key] = badge[value.provenance];
    }
    // A recorded paycheck's classified amounts replace the draft's single retirement figure.
    Object.assign(next, classified);
    const federalTotal = Math.round((num(next.federal_withholding) + num(next.ss_withholding) + num(next.medicare_withholding)) * 100) / 100;
    if (federalTotal > 0) {
      next.total_federal_payroll_taxes = String(federalTotal);
      next.taxes_withheld = String(federalTotal);
    }
    setForm(next);
    setDefaultedFields(labels);
    setUsingCompanyDefaults(false);
    setPlanNotes(draft.notes);
  };

  /** Gross-per-paycheck and annual methods: percentages where given, saved dollar amounts otherwise. */
  const applyCalculatedPlan = () => {
    const company = companies.find((c) => c.id === form.source_id);
    const pct = (v: string) => (v.trim() === "" ? undefined : { mode: "percent" as const, value: num(v) });
    const fixed = (v: string) => (num(v) > 0 ? { mode: "fixed" as const, value: num(v) } : undefined);
    const fields: PlanFieldSpecs = {
      federal_withholding: pct(planInputs.federalPct) ?? fixed(form.federal_withholding),
      state_withholding: pct(planInputs.statePct) ?? fixed(form.state_withholding),
      retirement_401k: pct(planInputs.retirementPct) ?? fixed(form.retirement_401k),
      healthcare_deduction: fixed(form.healthcare_deduction),
      hsa_contribution: fixed(form.hsa_contribution),
      pre_tax_deductions: fixed(form.pre_tax_deductions),
      section125InPreTax: Object.values(form.fsa_included ?? {}).reduce((sum, v) => sum + num(v ?? ""), 0),
      healthcarePretax: !!company?.companyType && resolveHealthcarePretaxPayroll(normalizeFilingType(company.companyType), company.advancedFieldVisibility),
    };
    if (planMethod === "annual_compensation") {
      if (num(planInputs.annual) <= 0) { toast.error("Enter the annual salary first."); return; }
      applyPlanDraft(planFromAnnualCompensation({
        annualCompensation: num(planInputs.annual),
        schedule: { start_date: form.start_date, pay_frequency: form.pay_frequency, custom_interval_days: num(form.custom_interval_days) || null },
        taxYear: Number(form.start_date.slice(0, 4)) || planYear,
        fields,
      }));
      return;
    }
    if (num(form.paycheck_amount) <= 0) { toast.error("Enter the gross pay for one paycheck first."); return; }
    applyPlanDraft(planFromGrossPerPaycheck({ grossPerPaycheck: num(form.paycheck_amount), fields }));
  };

  const applyPreviousPaycheck = (id: string) => {
    const paycheck = previousPaycheckOptions.find((e) => e.id === id);
    if (!paycheck) return;
    const company = companies.find((c) => c.id === form.source_id);
    const draft = planFromPreviousPaycheck({
      paycheck,
      sameEmployerPaychecks: previousPaycheckOptions,
      healthcarePretax: !!company?.companyType && resolveHealthcarePretaxPayroll(normalizeFilingType(company.companyType), company.advancedFieldVisibility),
    });
    // Keep the paycheck's traditional / Roth split, pension, employer pension
    // funding, after-tax deductions and the FSA already inside its pre-tax total.
    const source = draft ? previousPaycheckPlanSource(paycheck, draft.fields.retirement_401k?.amount ?? 0, previousPaycheckOptions) : null;
    applyPlanDraft(draft, source ? {
      ...source.classified,
      fsa_included: Object.fromEntries(Object.entries(source.fsaIncluded).map(([k, v]) => [k, String(v)])),
    } : undefined);
    setPlanPaycheck(source ? { employer: form.source_id || form.source_name.trim().toLowerCase(), source } : null);
  };

  /** Validates the Source/Employer assignment. Required for W-2 subtypes,
   *  optional otherwise (matches Personal Income behavior). */
  function validateSource(): boolean {
    if (!isW2Subtype) return true;
    if (form.source_id) return true;
    if (form.source_name.trim()) {
      if (form.source_save_as_new && !form.source_new_kind) return false;
      return true;
    }
    return false;
  }

  const handleSubmit = async () => {
    setSubmitAttempted(true);
    if (hasFormErrors) {
      if (formErrors.company) setShowSourceError(true);
      if (formErrors.custom_interval_days || formErrors.end_date) setAdvancedOpen(true);
      toast.error("Please fix the highlighted fields before saving.");
      return;
    }
    if (!validateSource()) {
      setShowSourceError(true);
      return;
    }


    // Persist new source ONLY when the user opted-in via the
    // "Save this employer/source for future use" checkbox.
    let payloadSourceId = form.source_id;
    if (!payloadSourceId && form.source_save_as_new && form.source_name.trim()) {
      try {
        payloadSourceId = await persistNewSourceIfRequested(
          {
            otherName: form.source_name,
            saveAsNew: form.source_save_as_new,
            newSourceKind: form.source_new_kind,
          },
          createSource.mutateAsync,
        );
      } catch {
        return;
      }
    }

    // Resolve company display name
    const linkedCompany = payloadSourceId
      ? companies.find((c) => c.id === payloadSourceId)
      : undefined;
    const companyName =
      linkedCompany?.nickname ||
      linkedCompany?.name ||
      form.source_name.trim() ||
      form.company.trim();

    // Resolve canonical company_type from the linked company's filing type,
    // falling back to the subtype's filing type. Persists 4-letter canonical
    // for back-compat with the existing tax engine routing.
    const meta = subtypeMeta(form.ui_income_subtype);
    const filingType = linkedCompany?.companyType
      ? normalizeFilingType(linkedCompany.companyType)
      : (meta?.filingType ?? normalizeFilingType(form.ui_income_subtype));
    const canonical = toCanonicalIncomeType(filingType);
    const money = scheduleMoney();
    const includedFsa = money.included;
    // With Other Pre-Tax hidden, an entered FSA amount becomes part of the saved pre-tax total instead.
    if (!money.preTaxHidden && fsaTotal(includedFsa) > num(form.pre_tax_deductions)) {
      toast.error("Included FSA amounts cannot exceed the pre-tax deduction total.");
      return;
    }

    // Persistence uses the raw company toggles (NOT the presentation-only
    // relevance filter) so saved values and calculations stay unchanged.
    const persistField = (key: ToggleKey) => !!visibleFields[key];
    // The saved schedule's notes: a hidden notes field and the labelled payroll
    // detail are kept, never erased by a save that does not show them.
    const editingStreamNotes = (editingId ? (streams || []).find((st) => st.id === editingId)?.notes : (copySource?.notes ?? planSource?.notes)) || "";



    const payload: Partial<ProjectedIncomeStream> = {
      company: companyName,
      company_type: canonical, // "w2" | "1099" | "k1" | "other" — used by tax engine routing
      source_id: payloadSourceId,
      ui_income_subtype: form.ui_income_subtype,
      pay_frequency: form.pay_frequency,
      custom_interval_days: form.pay_frequency === "custom" ? num(form.custom_interval_days) : null,
      start_date: form.start_date,
      end_date: isOneTime ? null : (form.end_date || null),
      paycheck_amount: num(form.paycheck_amount),
      // CANONICAL: taxes_withheld = total federal payroll taxes
      // (federal income tax + Social Security + Medicare). Read everywhere
      // via getTotalFederalPaid(). For W-2 streams we mirror the form's
      // total_federal_payroll_taxes here. For non-W-2 we keep the form's
      // taxes_withheld field.
      taxes_withheld: persistField("federal_withholding")
        ? num(form.total_federal_payroll_taxes)
        : (persistField("taxes_withheld")
            ? num(form.taxes_withheld)
            : num(form.federal_withholding)),
      // federal_withholding = federal income tax COMPONENT only
      // (NOT the combined total). Combined total lives in taxes_withheld.
      federal_withholding: persistField("federal_withholding") ? num(form.federal_withholding) : 0,
      state_withholding: persistField("state_withholding") ? num(form.state_withholding) : 0,
      // SS/Medicare are collected via the TotalFederalTaxField breakdown
      // whenever the federal withholding widget is shown (W-2 / S-Corp W-2),
      // so persist them if either the individual toggle OR the parent
      // federal_withholding widget is visible. Prevents silent zeroing when
      // the per-company advanced toggles hide SS/Medicare individually.
      ss_withholding:
        persistField("ss_withholding") || persistField("federal_withholding")
          ? num(form.ss_withholding)
          : 0,
      medicare_withholding:
        persistField("medicare_withholding") || persistField("federal_withholding")
          ? num(form.medicare_withholding)
          : 0,
      retirement_401k: persistField("retirement_401k") ? num(form.retirement_401k) : 0,
      // Hidden employer field keeps the previously saved (hydrated) value.
      employer_retirement_contribution: Math.max(0, num(form.employer_retirement_contribution)),
      healthcare_deduction: persistField("healthcare_deduction") ? num(form.healthcare_deduction) : 0,
      hsa_contribution: persistField("hsa_contribution") ? num(form.hsa_contribution) : 0,
      pre_tax_deductions: persistField("pre_tax_deductions") ? num(form.pre_tax_deductions) : 0,
      additional_tax_reserve: persistField("additional_tax_reserve")
        ? num(form.additional_tax_reserve)
        : 0,
      notes: carryPayrollDetail(plannerEmployerNotes(plannerFsaNotes(visibleFields.notes ? form.notes : stripPayrollDetail(plannerEmployerNotes(plannerFsaNotes(editingStreamNotes, {}))), Object.fromEntries(Object.entries(form.fsa_included ?? {}).filter(([, v]) => v !== "").map(([k, v]) => [k, num(v ?? "")]))), form.employer_retirement_contribution.trim() === "" ? "auto" : "manual"), editingStreamNotes),
      forecast_expense_per_period: (() => {
        const f = filingType;
        const isBiz = f === "1099_schedule_c" || f === "k1_partnership" || f === "scorp_distribution";
        return isBiz ? Math.max(0, num(form.forecast_expense_per_period)) : 0;
      })(),
      forecast_expense_notes: (() => {
        const f = filingType;
        const isBiz = f === "1099_schedule_c" || f === "k1_partnership" || f === "scorp_distribution";
        return isBiz ? (form.forecast_expense_notes || "").trim() : "";
      })(),
      is_active: form.is_active,
      include_in_tax: form.include_in_tax,
    };

    // Payroll-treatment markers stay out of the visible notes editor, but a
    // copied (or later edited) paycheck keeps its manual/automatic treatment.
    payload.notes = carryPayrollTaxTreatment(payload.notes || "", editingStreamNotes);

    // Copy Paycheck: amounts whose fields this employer's Settings hide keep
    // the copied values (they could not be edited), never a silent zero.
    if (!editingId && copySource) Object.assign(payload, hiddenCopyAmounts(copySource.template, visibleFields));

    const editedStream = editingId ? (streams || []).find((st) => st.id === editingId) : undefined;
    // Field visibility is presentation-only: an existing schedule keeps the
    // saved amount of every field this employer's Settings hide.
    if (editedStream) Object.assign(payload, hiddenScheduleAmounts(editedStream as any, visibleFields));
    // Classified money: the employee amount is traditional + Roth, and the Roth
    // part, pension, employer pension funding and after-tax deductions are
    // labelled in the notes (hidden amounts are saved back as loaded).
    payload.retirement_401k = money.classified.retirement401k;
    payload.notes = money.classified.withNotes(payload.notes);
    if (money.preTaxHidden || money.classified.preTaxPensionDelta) payload.pre_tax_deductions = money.preTax;
    // A pay change keeps automatic Social Security / Medicare in step with the
    // new wages; amounts the user typed are left alone.
    if (editedStream) Object.assign(payload, rescaleAutomaticPayrollTax(editedStream, payload));
    if (editedStream && effectiveFrom && !isOneTime) {
      // Change from a date: earlier paychecks keep the saved schedule.
      changeStreamFromDate.mutate({ stream: editedStream, effectiveDate: effectiveFrom, next: payload }, { onSuccess: resetForm });
    } else if (editingId) {
      updateStream.mutate({ id: editingId, ...payload }, { onSuccess: resetForm });
    } else {
      const warnCompany = payload.company;
      const warnAmount = num(form.paycheck_amount);
      const warnFrequency = form.pay_frequency;
      addStream.mutate(payload, {
        onSuccess: () => {
          resetForm();
          // Recurring income warning: a new multi-occurrence stream materially
          // changes the annual picture, so W-4 / reserve guidance may shift.
          const isRecurring = !isOneTime && warnFrequency !== "one_time";
          if (isRecurring && warnAmount >= 500) {
            setRecurringWarning({
              company: warnCompany,
              amount: warnAmount,
              frequency: warnFrequency,
            });
          }
        },
      });
    }
  };

  // Override handlers
  const handleSkip = (entry: ProjectedPaycheck) => {
    if (entry.date < getTodayLocalDateString() || entry.matchStatus === "converted") {
      toast.error("Historical income can only be changed from Personal Income or Business Activity.");
      return;
    }
    addOverride.mutate({
      stream_id: entry.streamId,
      override_date: entry.date,
      action: "skip",
    });
  };

  const handleRestore = (entry: ProjectedPaycheck) => {
    const existing = overrideLookup.get(`${entry.streamId}:${entry.date}`);
    if (existing) {
      deleteOverride.mutate(existing.id);
    }
  };

  const openOverrideEdit = (entry: ProjectedPaycheck) => {
    const existing = overrideLookup.get(`${entry.streamId}:${entry.date}`);
    // Anchor date = the original scheduled occurrence. If this entry was already moved,
    // the anchor lives on the override row, otherwise it's the entry's own date.
    const anchorDate = existing?.override_date || entry.date;
    // Detailed breakdown: use the occurrence override when it has one,
    // otherwise seed from the recurring stream so nothing is invented.
    const stream = (streams || []).find((s) => s.id === entry.streamId);
    const detail = stream
      ? resolveOccurrenceDetail(stream, existing as any)
      : null;
    const hasDetailed = !!(existing as any)?.has_detailed_breakdown;
    // `pre_tax_deductions` is an AGGREGATE that already includes the separately
    // persisted detailed components (health insurance, HSA). Hydrating it straight
    // into "Other pre-tax" double-counts them, so derive the standalone remainder.
    // Employer FSA amounts are added at projection time from Settings, so they
    // must not be saved back into this occurrence's own pre-tax amount.
    const preTaxWithoutFsa = Math.max(0, entry.preTaxDeductions - (entry.fsaAddedAmount ?? 0));
    const otherPreTax = hasDetailed
      ? deriveOtherPreTax(preTaxWithoutFsa, detail?.healthcareDeduction, detail?.hsaContribution)
      : preTaxWithoutFsa;
    const payrollHydration = hydrateOverridePayrollTax(entry, detail);
    setOverridePayroll({ entry, hydrated: payrollHydration });
    setOverrideForm({
      paycheck_amount: String(entry.grossAmount),
      taxes_withheld: String(entry.taxesWithheld),
      ...(() => {
        const h = hydratePlannerClassified({ retirement401k: Number(entry.retirement401k) || 0, detail: entry.payrollDetail ?? {}, hadTag: true });
        return { ...h, retirement_401k: h.retirement_401k || "0" };
      })(),
      employer_retirement_contribution: plannerEmployerInput(existing?.action === "modify" ? existing : stream),
      pre_tax_deductions: String(otherPreTax),
      notes: stripPayrollDetail(withAutomaticPayrollNote(plannerEmployerNotes(plannerFsaNotes(existing?.notes || "", {})), false)),
      fsa_included: Object.fromEntries(Object.entries(readPlannerFsa(existing ? existing.notes : stream?.notes)).map(([k, v]) => [k, String(v)])),
      // Date field shows where this occurrence currently sits.
      new_date: entry.date,
      detailed: !!(existing as any)?.has_detailed_breakdown,
      // Any known component means Tax is derived from the snapshot's components;
      // aggregate-only records (no components) stay unclassified.
      tax_classified:
        Number(detail?.federalWithholding || 0) + Number(detail?.ssWithholding || 0) +
          Number(detail?.medicareWithholding || 0) + Number(detail?.stateWithholding || 0) > 0,
      federal_withholding: detail?.federalWithholding ? String(detail.federalWithholding) : "",
      // The occurrence's own calculated Social Security / Medicare (after the
      // employer's annual limits), so the parts add up to the total above —
      // never the parent schedule's per-paycheck amounts.
      ss_withholding: payrollHydration.ss_withholding,
      medicare_withholding: payrollHydration.medicare_withholding,
      state_withholding: detail?.stateWithholding ? String(detail.stateWithholding) : "",
      healthcare_deduction: detail?.healthcareDeduction ? String(detail.healthcareDeduction) : "",
      hsa_contribution: detail?.hsaContribution ? String(detail.hsaContribution) : "",
      additional_tax_reserve: detail?.additionalTaxReserve ? String(detail.additionalTaxReserve) : "",
    });
    setBreakdownOpen(false);
    setOverrideTarget({ streamId: entry.streamId, date: anchorDate });
  };

  const handleOverrideSubmit = async () => {
    if (!overrideTarget) return;
    const money = overrideMoney();
    const existing = money.existing;
    const includedFsa = money.included;
    // With Other Pre-Tax hidden, an entered FSA amount becomes part of the saved pre-tax total instead.
    if (!money.preTaxHidden && fsaTotal(includedFsa) > num(overrideForm.pre_tax_deductions)) {
      toast.error("Included FSA amounts cannot exceed the pre-tax deduction total.");
      return;
    }
    // Persist new_date only when the user picked a date different from the
    // original scheduled occurrence — this moves THIS occurrence only.
    const movedDate =
      overrideForm.new_date && overrideForm.new_date !== overrideTarget.date
        ? overrideForm.new_date
        : null;
    // Social Security / Medicare left on the calculated amounts stay automatic
    // (they keep following the employer's annual limits, also after a date
    // change); typed-in amounts are saved exactly as entered.
    const payrollTax = finalizeOverridePayrollTax({
      entry: overridePayroll?.entry,
      hydrated: overridePayroll?.hydrated,
      financials: buildOverrideFinancials(money.form),
      grossAmount: num(overrideForm.paycheck_amount),
      notes: overrideForm.notes,
    });
    const payload = {
      stream_id: overrideTarget.streamId,
      override_date: overrideTarget.date,
      action: "modify" as const,
      paycheck_amount: num(overrideForm.paycheck_amount),
      // When a detailed breakdown exists it is the source of truth: the basic
      // totals are derived from the components, never added to them.
      ...payrollTax.financials,
      notes: money.classified.withNotes(plannerEmployerNotes(plannerFsaNotes(payrollTax.notes, includedFsa), overrideForm.employer_retirement_contribution.trim() === "" ? "auto" : "manual")),
      new_date: movedDate,
    };
    setOverrideSaving(true);
    try {
      if (existing) {
        // Update in place — a delete+insert pair is not atomic and loses the
        // occurrence entirely if the insert fails.
        await updateOverride.mutateAsync({ id: existing.id, ...payload });
      } else {
        await addOverride.mutateAsync(payload);
      }
      // Close only after the save actually succeeded.
      setOverrideTarget(null);
    } catch {
      // Mutation hooks already surface the error toast. Keep the modal open
      // with the user's entered values so nothing is lost.
    } finally {
      setOverrideSaving(false);
    }
  };



  const openConvert = (entry: ProjectedPaycheck) => {
    const t = (entry.streamCompanyType || "").toLowerCase();
    const isBusiness = t === "1099" || t === "k1" || t === "1099_schedule_c" || t === "k1_partnership" || t === "scorp_distribution";
    setConvertDestination(isBusiness ? "business" : "personal");
    setConvertEmployerAmount(entry.employerMatchEstimated ? "" : String(entry.employerRetirementContribution ?? 0));
    setConvertTarget(entry);
  };

  const handleConvert = () => {
    if (!convertTarget) return;
    const entry = convertTarget;
    const dest = convertDestination;
    const isBusiness = dest === "business";

    // Source-of-truth for payroll splits is the persisted planner stream.
    // The confirmation dialog is read-only for these fields, so we must
    // never send literal zeros — that regressed W-2 federal/SS/Medicare
    // on ordinary "To Personal" conversions. See planner conversion spec.
    const stream = (streams || []).find((s) => s.id === entry.streamId);
    // When this occurrence has a detailed breakdown override, those values are
    // the source of truth for the ledger row; otherwise fall back to the stream.
    const occOverride = overrideLookup.get(`${entry.streamId}:${entry.date}`);
    const detail = stream ? resolveOccurrenceDetail(stream, occOverride) : null;

    // Personal Income's `pre_tax_deductions` field means "Other pre-tax" only —
    // health insurance and HSA live in their own columns. A detailed planner
    // occurrence stores an AGGREGATE that already includes them; the canonical
    // mapping in the conversion hook derives the standalone remainder.
    manualConvert.mutate(
      {
        streamId: entry.streamId,
        bonusEventId: entry.bonusEventId ?? null,
        occurrenceDate: entry.date,
        ledgerBucket: isBusiness ? "business" : "personal",
        label: entry.label,
        sourceId: entry.streamSourceId ?? null,
        incomeType: entry.streamCompanyType || (isBusiness ? "1099_schedule_c" : "w2"),
        uiIncomeSubtype: entry.streamCompanyType ?? null,
        grossAmount: entry.grossAmount,
        taxesWithheld: entry.taxesWithheld,
        preTaxDeductions: entry.preTaxDeductions,
        fsaDeductions: entry.fsaDeductions,
        payrollDetail: entry.payrollDetail ?? null,
        hasDetailedBreakdown: Boolean(detail?.hasDetailedBreakdown),
        stateSeparate: Boolean(entry.stateSeparate ?? detail?.stateSeparate),
        existingTransactionId: pickExistingBankTransactionId(
          entry,
          isBusiness ? "business" : "personal",
        ),
        retirement401k: entry.retirement401k,
        employerRetirementContribution: num(convertEmployerAmount),
        employerMatchEstimated: !!entry.employerMatchEstimated && convertEmployerAmount.trim() === "",
        employerRetirementReducesPaycheck: employerSettingsForStream(entry.streamId).reduces,
        healthcareDeduction: entry.healthcareDeduction,
        hsaContribution: entry.hsaContribution,
        federalWithholding: Number(detail?.federalWithholding ?? stream?.federal_withholding ?? 0),
        stateWithholding: Number(detail?.stateWithholding ?? stream?.state_withholding ?? 0),
        // The occurrence's own Social Security / Medicare from the shared payroll
        // walk (annual limits applied) — the same figures the Planner shows.
        ssWithholding: Number(entry.ssWithholding ?? detail?.ssWithholding ?? stream?.ss_withholding ?? 0),
        medicareWithholding: Number(entry.medicareWithholding ?? detail?.medicareWithholding ?? stream?.medicare_withholding ?? 0),
        additionalTaxReserve: Number(detail?.additionalTaxReserve ?? stream?.additional_tax_reserve ?? 0),
        isBonus: entry.type === "bonus",
        // A bonus is recorded from its own occurrence: its own withholding and
        // net amount, never the parent paycheck's withholding or tax reserve.
        ...(entry.type === "bonus"
          ? (({ employerRetirementContribution: _c, employerMatchEstimated: _m, ...own }) => own)(
              buildPlannerOccurrenceConvertInput(entry, isBusiness ? "business" : "personal"))
          : {}),
      },
      {
        onSuccess: () => {
          setConvertTarget(null);
        },
      },
    );
  };

  // Month "today" sits in for the viewed year: every month is past in a
  // finished year, none is past before the year starts.
  const currentMonth = planYearPosition === "past" ? 12 : planYearPosition === "future" ? -1 : new Date().getMonth();

  if (streamsLoading || bonusesLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <p className="text-muted-foreground">Loading…</p>
      </div>
    );
  }

  return (
    <div className="space-y-8 max-w-5xl mx-auto">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Income Planner</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {isW2Only
            ? "Your paycheck already withholds some taxes. This guide checks whether your current and expected withholding is enough for your projected household tax bill."
            : "Plan your expected income for the year and see how it affects your tax estimate."}
        </p>
        <AnnualSetupPlannerLink year={planYear} />
      </div>

      <InvestmentIncompleteNotice />

      {onboardingEstimate && (
        <div data-testid="planner-onboarding-estimate" className="flex gap-3 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div className="min-w-0 space-y-1">
            <p className="font-medium text-foreground">Your income estimate is based on your annual earnings.</p>
            <p className="text-xs text-muted-foreground">Add your latest paycheck or year-to-date totals for a more accurate tax and take-home projection.</p>
            <p className="text-xs text-muted-foreground">
              Annual plan {fmt(onboardingEstimate.annual)} · Earlier this year {fmt(onboardingEstimate.earlierEstimate)} ({onboardingEstimate.anyUserYtd ? "your estimate" : "estimated"}, not recorded)
              {onboardingEstimate.recorded > 0 && <> · Recorded {fmt(onboardingEstimate.recorded)}</>}
              {" "}· Planned rest of year {fmt(onboardingEstimate.planned)}
            </p>
          </div>
        </div>
      )}


      {/* Year at a glance */}
      <div className="space-y-3">
        {/* Mobile: single expandable summary card */}
        <div className="block sm:hidden">
          <Collapsible open={summaryOpen} onOpenChange={setSummaryOpen}>
            <Card className="border-primary/20 bg-primary/5">
              <CollapsibleTrigger asChild>
                <CardContent className="cursor-pointer pt-5 pb-5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 text-muted-foreground">
                        <DollarSign className="h-5 w-5 shrink-0" />
                        <span className="font-medium uppercase tracking-wider text-sm">Projected Annual Income</span>
                      </div>
                      <p className="text-3xl font-bold text-primary truncate">{fmt(expectedAnnual)}</p>
                    </div>
                    <ChevronDown
                      className={cn(
                        "h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200",
                        summaryOpen && "rotate-180"
                      )}
                    />
                  </div>
                </CardContent>
              </CollapsibleTrigger>
              <CollapsibleContent className="grid transition-all duration-300 ease-in-out data-[state=closed]:grid-rows-[0fr] data-[state=open]:grid-rows-[1fr]">
                <div className="overflow-hidden">
                  <CardContent className="border-t border-primary/10 pt-4 pb-5">
                    <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                      <div>
                        <p className="text-xs uppercase tracking-wider text-muted-foreground">Take Home</p>
                        <p className="text-lg font-semibold text-foreground truncate">{fmt(projectedTakeHome)}</p>
                      </div>
                      <div>
                        <p className="text-xs uppercase tracking-wider text-muted-foreground">Projected Taxes</p>
                        <p className="text-lg font-semibold text-foreground truncate">{fmt(projectedTaxes)}</p>
                      </div>
                      <div>
                        <p className="text-xs uppercase tracking-wider text-muted-foreground">Your Retirement Contributions</p>
                        <p className="text-lg font-semibold text-foreground truncate">{fmt(projected401k)}</p>
                        {projectedEmployerRetirement > 0 && <p className="text-xs text-muted-foreground truncate">Employer adds {fmt(projectedEmployerRetirement)}</p>}
                      </div>
                      <div>
                        <p className="text-xs uppercase tracking-wider text-muted-foreground">HSA Contributions</p>
                        <p className="text-lg font-semibold text-foreground truncate">{fmt(projectedHsa)}</p>
                      </div>
                      <div>
                        <p className="text-xs uppercase tracking-wider text-muted-foreground">Months Remaining</p>
                        <p className="text-lg font-semibold text-foreground truncate">{String(monthsRemaining)}</p>
                      </div>
                      <div>
                        <p className="text-xs uppercase tracking-wider text-muted-foreground">Still Expected</p>
                        <p className="text-lg font-semibold text-foreground truncate">{fmt(projectedTotals.grossIncome)}</p>
                      </div>
                    </div>
                  </CardContent>
                </div>
              </CollapsibleContent>
            </Card>
          </Collapsible>
        </div>

        {/* Desktop: existing multi-card layout */}
        <div className="hidden sm:block space-y-3">
          <SummaryCard
            icon={<DollarSign className="h-5 w-5" />}
            label="Projected Annual Income"
            value={fmt(expectedAnnual)}
            highlight
            hero
          />
          <div className="grid grid-cols-2 gap-3">
            <SummaryCard
              icon={<TrendingUp className="h-4 w-4" />}
              label="Projected Take Home"
              value={fmt(projectedTakeHome)}
            />
            <SummaryCard
              icon={<Shield className="h-4 w-4" />}
              label="Projected Taxes"
              value={fmt(projectedTaxes)}
            />
            <SummaryCard
              icon={<PiggyBank className="h-4 w-4" />}
              label="Your Retirement Contributions"
              value={fmt(projected401k)}
              sublabel={projectedEmployerRetirement > 0 ? `Employer adds ${fmt(projectedEmployerRetirement)}` : undefined}
            />
            <SummaryCard
              icon={<PiggyBank className="h-4 w-4" />}
              label="HSA Contributions"
              value={fmt(projectedHsa)}
            />
            <SummaryCard
              icon={<Calendar className="h-4 w-4" />}
              label="Months Remaining"
              value={String(monthsRemaining)}
            />
            <SummaryCard
              icon={<TrendingUp className="h-4 w-4" />}
              label="Still Expected"
              value={fmt(projectedTotals.grossIncome)}
            />
          </div>
        </div>
      </div>

      {/* Projected federal withholding breakdown */}
      {federalWithholdingBreakdown.length > 0 && (
        <Card>
          <CardContent className="p-4 sm:p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-muted-foreground shrink-0" />
              <h2 className="text-sm font-semibold text-foreground">Projected Federal Withholding</h2>
              <InfoTooltip>Federal income tax withholding only, summed per paycheck. Social Security and Medicare payroll taxes are excluded — they are settled through payroll and never credited against your federal income-tax estimate.</InfoTooltip>
            </div>
            <div className="divide-y divide-border">
              {federalWithholdingBreakdown.map((row) => (
                <div key={row.streamId} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm text-foreground truncate">{row.label}</p>
                    <p className="text-xs text-muted-foreground">
                      {row.occurrenceCount} planned {row.occurrenceCount === 1 ? "paycheck" : "paychecks"}
                    </p>
                  </div>
                  <p className="text-sm font-semibold tabular-nums text-foreground shrink-0">{fmt(row.federalWithheld)}</p>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
              <p className="text-sm font-medium text-foreground">Total projected federal withholding</p>
              <p className="text-base font-bold tabular-nums text-primary">{fmt(projectedTotals.federalWithheld)}</p>
            </div>
            <p className="text-xs text-muted-foreground">
              Social Security and Medicare are excluded — only federal income tax withholding counts toward your tax estimate.
            </p>
          </CardContent>
        </Card>
      )}



      <DuplicateConversionsReview />

      {isW2Only && forecastDebug && canForecastMode && (
        <Card>
          <CardContent className="p-5 space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-foreground">Household Withholding Check</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                If there is a gap, you can either update your W4 to withhold more or save the same amount yourself.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { label: "Projected Taxable Income", value: fmt(forecastDebug.totalTaxableIncome), Icon: Shield },
                { label: "Estimated Total Tax", value: fmt(forecastDebug.totalEstimatedTax), Icon: Shield },
                { label: "Expected Future Withholding", value: fmt(forecastDebug.projectedFederalWithheld + (taxSettings?.stateIncomeTaxEnabled ? forecastDebug.projectedStateWithheld : 0)), Icon: PiggyBank },
                { label: "Recommended Extra Per Paycheck", value: fmt(forecastDebug.recommendedSetAside), Icon: PiggyBank, highlight: true },
              ].map(({ label, value, Icon, highlight }) => (
                <div key={label} className="rounded-lg border border-border bg-muted/30 p-3">
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Icon className="h-4 w-4" />
                    <span className="text-xs font-medium uppercase tracking-normal">{label}</span>
                  </div>
                  <p className={`mt-1 text-xl font-semibold tabular-nums ${highlight ? "text-primary" : "text-foreground"}`}>{value}</p>
                </div>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">Federal withholding so far</p>
                <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{fmt(forecastDebug.actualFederalWithheld)}</p>
              </div>
              {taxSettings?.stateIncomeTaxEnabled && (
                <div className="rounded-lg border border-border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">State withholding so far</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{fmt(forecastDebug.actualStateWithheld)}</p>
                </div>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              {projectedGap > 0
                ? `Based on your projected household income, deductions, taxes, and current withholding, you are projected to be short by ${fmt(projectedGap)}.`
                : projectedRefund > 0
                  ? `You are projected to have a refund of about ${fmt(projectedRefund)} if your income and withholding stay on track.`
                  : "Your current withholding appears to be on track based on your projected household income, deductions, and taxes."}
            </p>
            {(spouseW2Locked || multipleW2Locked) && (
              <div className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Premium</span> unlocks spouse W2 tracking, multiple W2 jobs, scenario planning, and detailed withholding reports. Your existing paycheck data still stays in the household projection.
              </div>
            )}
          </CardContent>
        </Card>
      )}

        <PayrollLimitsNote reconciliation={payrollTaxReconciliation} />
        <RetirementLimitNote reconciliation={annualPreview?.payrollTax} recommendations={deferralRecommendations} />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-foreground">Monthly Plan</h2>
          <Button size="sm" className="shrink-0" onClick={() => { resetForm(); setShowForm(true); }}>
            <Plus className="h-4 w-4 mr-1 shrink-0" /> Add Planned Income
          </Button>
        </div>

        {(() => {
          const renderMonth = (idx: number) => {
            const monthName = MONTHS[idx];
            const entries = byMonth.get(idx) || [];
            const activeEntries = entries.filter((e) => e.matchStatus === "active");
            const matchedEntries = entries.filter((e) => e.matchStatus === "matched");
            const pastDueEntries = entries.filter((e) => e.matchStatus === "past_due");
            const convertedEntries = entries.filter((e) => e.matchStatus === "converted");
            // Simplified row count + total exclude "skipped" entries.
            const countableEntries =
              activeEntries.length +
              matchedEntries.length +
              pastDueEntries.length +
              convertedEntries.length;
            const rowTotal = entries
              .filter((e) => e.matchStatus !== "skipped")
              .reduce((s, e) => s + e.grossAmount, 0);
            const isExpanded = expandedMonths.has(idx);
            const isPast = idx < currentMonth;
            const isCurrent = idx === currentMonth;
            const paycheckLabel = `${countableEntries} ${countableEntries === 1 ? "Paycheck" : "Paychecks"}`;
            const convertedLabel = `${convertedEntries.length} Converted`;
            const rightLabel = isExpanded ? convertedLabel : paycheckLabel;
            const hasIncome = countableEntries > 0;

            


            


            


            return (
              <Collapsible key={idx} open={isExpanded} onOpenChange={() => toggleMonth(idx)}>
                <CollapsibleTrigger asChild>
                  <button
                    className={`w-full px-4 py-3 rounded-xl border transition-colors text-left min-h-[44px] ${
                      isCurrent
                        ? "border-primary/30 bg-primary/5"
                        : isPast
                        ? "border-border/50 bg-muted/30"
                        : "border-border bg-card hover:bg-accent/5"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-semibold text-foreground truncate">
                        {monthName} {planYear}
                      </p>
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                      )}
                    </div>
                    <div className="flex items-end justify-between gap-2 mt-1">
                      {hasIncome ? (
                        <div className="text-left shrink-0">
                          <p className="text-[11px] text-muted-foreground">Gross</p>
                          <p className="text-sm font-semibold tabular-nums text-foreground">{fmt(rowTotal)}</p>
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground truncate">No planned income</p>
                      )}
                      <p className={cn("text-xs text-muted-foreground shrink-0", !hasIncome && "invisible")}>
                        {hasIncome ? rightLabel : "—"}
                      </p>
                    </div>

                  </button>
                </CollapsibleTrigger>



                <CollapsibleContent>
                  <div className="ml-4 mr-1 mt-1 mb-2 space-y-2">


                    {entries.map((entry, i) => {
                      const dismissKey = `${entry.streamId}:${entry.date}`;
                      const isDismissed = dismissedSuggestions.has(dismissKey);
                      const isMatched = entry.matchStatus === "matched";
                      const isSuggested = entry.matchStatus === "suggested" && !isDismissed;
                      const isPastDue = entry.matchStatus === "past_due" || (entry.matchStatus === "suggested" && isDismissed && (() => {
                        const pDate = new Date(entry.date);
                        const today = new Date(); today.setHours(0,0,0,0);
                        return pDate < today;
                      })());
                      const isSkipped = entry.matchStatus === "skipped";
                      const isActive = entry.matchStatus === "active" || (entry.matchStatus === "suggested" && isDismissed && !isPastDue);
                      const isAutoConverted = entry.matchStatus === "converted";

                      const override = overrideLookup.get(`${entry.streamId}:${entry.date}`);
                      const isOverrideConverted = isSkipped && override?.notes?.includes("Converted to actual income");
                      const isConverted = isAutoConverted || isOverrideConverted;

                      const _t = (entry.streamCompanyType || "").toLowerCase();
                      const isBizType = _t === "1099" || _t === "k1" || _t === "1099_schedule_c" || _t === "k1_partnership" || _t === "scorp_distribution";
                      const viewDestination = isBizType ? "/business-activity" : "/personal-income";
                      const viewLabel = isBizType ? "Business Activity" : "Personal Income";

                      const rowKey = `${entry.streamId}:${entry.date}`;
                      const isHighlighted = highlightKey === rowKey;
                      // Status is communicated primarily through card background color.
                      // A single subtle secondary line adds clarification when needed.
                      const statusNote = (() => {
                        if (isConverted) {
                          const ledgerDate = conversionLedgerDate.get(`${entry.streamId}:${entry.date}`);
                          const target = isBizType ? "Business" : "Personal";
                          return `Converted to ${target}${ledgerDate ? ` · ${ledgerDate.slice(5)}` : ""}`;
                        }
                        if (isSkipped) return "Deleted";
                        if (isMatched) return entry.matchedAmount != null ? `Matched deposit · ${fmtFull(entry.matchedAmount)}` : "Matched deposit";
                        if (isSuggested) return "Suggested match";
                        if (isPastDue) return "Past due";
                        // Modified occurrences are indicated by the light-blue row styling only.
                        return null;
                      })();
                      const statusNoteTone = isConverted
                        ? "text-emerald-700 dark:text-emerald-400"
                        : isSkipped
                        ? "text-destructive"
                        : isMatched
                        ? "text-emerald-700 dark:text-emerald-400"
                        : isSuggested || isPastDue
                        ? "text-amber-700 dark:text-amber-400"
                        : "text-primary";
                      return (
                        <div
                          key={i}
                          ref={(el) => { rowRefs.current.set(rowKey, el); }}
                          role="button"
                          tabIndex={0}
                          onClick={() => setDetailEntry(entry)}
                          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-md border cursor-pointer transition-colors ${
                            isHighlighted ? "ring-2 ring-primary ring-offset-2 ring-offset-background animate-pulse " : ""
                          }${
                            isConverted || isMatched
                              ? "border-emerald-200/70 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/25"
                              : isSkipped
                              ? "border-destructive/20 bg-destructive/5"
                              : isPastDue || isSuggested
                              ? "border-amber-200/70 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/25"
                              : entry.isModified
                              ? "border-primary/20 bg-primary/5"
                              : "border-border/50 bg-card hover:bg-muted/30"
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <span className="text-xs text-muted-foreground w-12 shrink-0">{entry.date.slice(5)}</span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className={`text-sm font-medium truncate ${isSkipped || isMatched || isConverted ? "text-muted-foreground" : "text-foreground"}`}>
                                  {entry.label}
                                </span>
                                {entry.type === "bonus" && (
                                  <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4 shrink-0 font-normal">Bonus</Badge>
                                )}
                              </div>
                              {statusNote && (
                                <p className={`text-[11px] leading-tight mt-0.5 truncate ${statusNoteTone}`}>{statusNote}</p>
                              )}
                              {entry.payrollTax?.socialSecurityCeilingApplied && !isSkipped && (
                                <p className="text-[11px] leading-tight mt-0.5 truncate text-muted-foreground" data-testid="ss-wage-base-reached">
                                  Social Security wage base reached
                                </p>
                              )}
                            </div>
                          </div>
                          {/* Mobile: amount + single pencil that opens action sheet */}
                          <div className="flex sm:hidden items-center gap-1 shrink-0">
                            <span className={`text-sm font-semibold whitespace-nowrap ${isSkipped || isMatched || isConverted ? "text-muted-foreground" : isPastDue ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                              {fmtFull(entry.grossAmount)}
                            </span>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-9 w-9"
                              title="Actions"
                              onClick={(e) => { e.stopPropagation(); setMobileActionsEntry(entry); }}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                          </div>
                          <div className="hidden sm:flex items-center gap-2 shrink-0">
                            {isMatched && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-6 text-xs px-1.5 text-primary gap-0.5"
                                title={`View in ${viewLabel}`}
                                onClick={(e) => { e.stopPropagation(); navigate(viewDestination); }}
                              >
                                <ExternalLink className="h-3 w-3" /> View
                              </Button>
                            )}
                            {isConverted && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-6 text-xs px-1.5 text-emerald-600 dark:text-emerald-400 gap-0.5"
                                title={`View in ${viewLabel}`}
                                onClick={(e) => { e.stopPropagation(); navigate(viewDestination); }}
                              >
                                <ExternalLink className="h-3 w-3" /> View in {viewLabel}
                              </Button>
                            )}
                            <span className={`text-sm font-semibold ${isSkipped || isMatched || isConverted ? "text-muted-foreground" : isPastDue ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                              {fmtFull(entry.grossAmount)}
                            </span>
                            {isSuggested && (entry.suggestedIncomeId || entry.suggestedTransactionId) && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-6 text-xs px-2 border-emerald-400 text-emerald-700 dark:text-emerald-400 gap-0.5"
                                  title="Confirm this projected paycheck matches the actual ledger entry"
                                  disabled={confirmSuggested.isPending}
                                  data-testid="projected-confirm-suggested"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const bucket = entry.suggestedBucket
                                      ?? (entry.suggestedTransactionId ? "business" : "personal");
                                    const ledgerId = bucket === "business"
                                      ? entry.suggestedTransactionId!
                                      : entry.suggestedIncomeId!;
                                    confirmSuggested.mutate({
                                      streamId: entry.streamId,
                                      bonusEventId: entry.bonusEventId ?? null,
                                      occurrence: entry,
                                      occurrenceDate: entry.date,
                                      incomeEntryId: ledgerId,
                                      ledgerBucket: bucket,
                                    });
                                  }}
                                >
                                  <CheckCircle2 className="h-3 w-3 mr-0.5" /> Confirm
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 text-xs px-2 text-muted-foreground gap-0.5"
                                  title="Dismiss this suggested match"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDismissedSuggestions((prev) => {
                                      const next = new Set(prev);
                                      next.add(`${entry.streamId}:${entry.date}`);
                                      return next;
                                    });
                                  }}
                                >
                                  <X className="h-3 w-3 mr-0.5" /> Dismiss
                                </Button>
                              </>
                            )}
                            {isActive && entry.type === "paycheck" && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-6 text-xs px-2"
                                  title={(() => { const t = (entry.streamCompanyType || "").toLowerCase(); return (t === "1099" || t === "k1" || t === "1099_schedule_c" || t === "k1_partnership" || t === "scorp_distribution") ? "Add to Business Activity" : "Add to Personal Income"; })()}
                                  onClick={(e) => { e.stopPropagation(); openConvert(entry); }}
                                >
                                  <Plus className="h-3 w-3 mr-0.5" />
                                  {(() => { const t = (entry.streamCompanyType || "").toLowerCase(); return (t === "1099" || t === "k1" || t === "1099_schedule_c" || t === "k1_partnership" || t === "scorp_distribution") ? "To Ledger" : "To Personal"; })()}
                                </Button>
                                {entry.date >= getTodayLocalDateString() && (
                                  <>
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      className="h-6 w-6"
                                      title="Edit income"
                                      onClick={(e) => { e.stopPropagation(); openOverrideEdit(entry); }}
                                    >
                                      <Pencil className="h-3 w-3" />
                                    </Button>
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      className="h-6 w-6 text-destructive"
                                      title="Skip this date"
                                      onClick={(e) => { e.stopPropagation(); handleSkip(entry); }}
                                    >
                                      <X className="h-3 w-3" />
                                    </Button>
                                  </>
                                )}
                              </>
                            )}
                            {entry.type === "bonus" && entry.bonusEventId && !isMatched && !isConverted && !isSkipped && (
                              <>
                                {(isActive || isPastDue) && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 text-xs px-2"
                                    title="Convert bonus to actual income"
                                    onClick={(e) => { e.stopPropagation(); openConvert(entry); }}
                                  >
                                    <Plus className="h-3 w-3 mr-0.5" /> Convert
                                  </Button>
                                )}
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-6 w-6"
                                  title="Edit bonus"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setBonusEditTarget({ id: entry.bonusEventId!, streamId: entry.streamId });
                                    setBonusEditForm({
                                      name: entry.label.replace(/\s*\(.*\)\s*$/, ""),
                                      amount: String(entry.grossAmount),
                                      taxes_withheld: String(entry.taxesWithheld),
                                      scheduled_date: entry.date,
                                    });
                                  }}
                                >
                                  <Pencil className="h-3 w-3" />
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-6 w-6 text-destructive"
                                  title="Delete bonus"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setBonusDeleteConfirm({ id: entry.bonusEventId!, label: entry.label });
                                  }}
                                >
                                  <X className="h-3 w-3" />
                                </Button>
                              </>
                            )}
                            {isPastDue && entry.type === "paycheck" && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-6 text-xs px-2"
                                  title="Convert to actual income"
                                  onClick={(e) => { e.stopPropagation(); openConvert(entry); }}
                                >
                                  <Plus className="h-3 w-3 mr-0.5" /> Convert
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-6 w-6"
                                  title="Edit income"
                                  onClick={(e) => { e.stopPropagation(); openOverrideEdit(entry); }}
                                >
                                  <Pencil className="h-3 w-3" />
                                </Button>
                              </>
                            )}
                            {(isActive || isPastDue) && canCopyPaycheck(entry) && (
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-6 w-6"
                                title="Copy Paycheck"
                                aria-label="Copy Paycheck"
                                data-testid="copy-paycheck"
                                onClick={(e) => { e.stopPropagation(); openCopy(entry); }}
                              >
                                <Copy className="h-3 w-3" />
                              </Button>
                            )}
                            {isSkipped && !isConverted && (
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-6 w-6 text-primary"
                                title="Restore this date"
                                onClick={(e) => { e.stopPropagation(); handleRestore(entry); }}
                              >
                                <RotateCcw className="h-3 w-3" />
                              </Button>
                            )}
                            {entry.isModified && isActive && (
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-6 w-6 text-muted-foreground"
                                title="Remove override (restore default)"
                                onClick={(e) => { e.stopPropagation(); handleRestore(entry); }}
                              >
                                <RotateCcw className="h-3 w-3" />
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}

                    {entries.length === 0 && (
                      <p className="text-xs text-muted-foreground px-3 py-2">
                        No projected income for this month.
                      </p>
                    )}

                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-xs text-muted-foreground"
                      onClick={() => openAddForMonth(idx)}
                    >
                      <Plus className="h-3 w-3 mr-1" /> Add income for {monthName}
                    </Button>
                  </div>
                </CollapsibleContent>
              </Collapsible>
            );
          };

          const upcomingIdxs = MONTHS.map((_, i) => i).filter((i) => i >= currentMonth);
          const previousIdxs = MONTHS.map((_, i) => i).filter((i) => i < currentMonth);

          return (
            <>
              <div className="space-y-1.5">
                {upcomingIdxs.map(renderMonth)}
              </div>

              {previousIdxs.length > 0 && (
                <Collapsible open={showPreviousMonths} onOpenChange={setShowPreviousMonths} className="mt-3">
                  <CollapsibleTrigger asChild>
                    <button className="w-full flex items-center justify-between px-3 sm:px-4 py-2.5 rounded-lg border border-border/50 bg-muted/20 hover:bg-muted/40 transition-colors text-left">
                      <div className="flex items-center gap-2">
                        {showPreviousMonths ? (
                          <ChevronDown className="h-4 w-4 text-muted-foreground" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-muted-foreground" />
                        )}
                        <span className="text-sm font-medium text-muted-foreground">Previous months</span>
                      </div>
                      <span className="text-xs text-muted-foreground">{previousIdxs.length}</span>
                    </button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div className="space-y-1.5 mt-1.5">
                      {previousIdxs.map(renderMonth)}
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              )}
            </>
          );
        })()}
      {streams && streams.length > 0 && (() => {
        // Only streams that apply to the selected year: one with a paycheck
        // dated in it, or one that starts in it. A stream spanning several
        // years appears in each of them; nothing is removed from other years.
        const streamsInYear = streams.filter((s) => streamIdsInPlanYear.has(s.id) || Number(String(s.start_date || "").slice(0, 4)) === planYear);
        const activeStreams = streamsInYear.filter((s) => !isStreamExpired(s));
        const expiredStreams = streamsInYear.filter((s) => isStreamExpired(s));
        return (
          <>
            {activeStreams.length > 0 && (
              <div className="space-y-3">
                <h2 className="text-lg font-semibold text-foreground">Income Streams</h2>
                <CompanyAccordion
                  streams={activeStreams}
                  onEdit={startEdit}
                  onDelete={setDeleteConfirm}
                  yearGrossByStream={yearGrossByStream}
                  planYear={planYear}
                />
              </div>
            )}
            {expiredStreams.length > 0 && (
              <div className="space-y-3">
                <h2 className="text-lg font-semibold text-foreground text-muted-foreground">
                  Archived Streams
                </h2>
                <p className="text-xs text-muted-foreground">
                  These streams have passed their end date and no longer contribute to projections.
                </p>
                <CompanyAccordion
                  streams={expiredStreams}
                  onEdit={startEdit}
                  onDelete={setDeleteConfirm}
                  expired
                  yearGrossByStream={yearGrossByStream}
                  planYear={planYear}
                />
              </div>
            )}
          </>
        );
      })()}

      {/* Add/Edit Stream Dialog */}
      <Dialog open={showForm} onOpenChange={(open) => { if (!open) resetForm(); }}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingId ? "Edit Planned Income" : copySource ? "Copy Paycheck" : "Add Planned Income"}
            </DialogTitle>
            {copySource && (
              <p className="text-xs text-muted-foreground" data-testid="copy-paycheck-note">
                Copied from the {copySource.label} paycheck on {formatDate(copySource.date)}. Pick a date for the new paycheck and adjust any amount. It is saved as a separate one-time paycheck; the original and its schedule are not changed.
              </p>
            )}
            <DialogDescription className="sr-only">
              Enter a date, income source, company, gross income, and how often it repeats. Everything else lives under Advanced Options.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1">
            {/* 1 — Date */}
            <div className="space-y-1.5">
              <Label>{isOneTime ? "Date" : "Start Date"}</Label>
              <DateField
                value={form.start_date}
                onChange={(v) => setField("start_date", v)}
                className={cn(fieldError("start_date") && "border-destructive")}
              />
              {fieldError("start_date") && (
                <p role="alert" className="text-[11px] text-destructive">{fieldError("start_date")}</p>
              )}
            </div>


            {/* 2 — Income Source */}
            <div className="space-y-1.5">
              <Label>Income Source</Label>
              <Select
                value={form.ui_income_subtype}
                onValueChange={(v) => setField("ui_income_subtype", v)}
                onOpenChange={(o) => { if (o) closeOtherPickers(); }}
              >
                <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {visibleIncomeSubtypes.map((t) => (
                    <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldError("ui_income_subtype") && (
                <p role="alert" className="text-[11px] text-destructive">{fieldError("ui_income_subtype")}</p>
              )}
              {subtypeIsDisabled && (
                <p className="text-[10px] text-muted-foreground">
                  No longer active in your Household Income Profile — kept available for this existing entry only.
                </p>
              )}

            </div>

            {/* 3 — Company */}
            <div className="space-y-1.5">
              <Label>
                Company
                {isW2Subtype && <span className="text-destructive"> *</span>}
              </Label>
              <SourceEmployerCombobox
                sourceId={form.source_id}
                otherName={form.source_name}
                saveAsNew={form.source_save_as_new}
                newSourceKind={form.source_new_kind}
                required={isW2Subtype}
                invalid={showSourceError}
                onChange={(next) => {
                  // Prefill from the company's saved settings + its most recent
                  // saved stream (existing data only — no new calculations).
                  const company = next.sourceId
                    ? companies.find((c) => c.id === next.sourceId)
                    : undefined;
                  const priorStream = next.sourceId
                    ? (streams || [])
                        .filter((s) => s.source_id === next.sourceId)
                        .sort((a, b) => (b.start_date || "").localeCompare(a.start_date || ""))[0]
                    : undefined;
                  const applieddefaults: Record<string, string> = {};
                  setForm((prev) => {
                    let nextSubtype = prev.ui_income_subtype;
                    if (!editingId && next.linkedSource) {
                      const suggested = defaultSubtypeForSourceKind(next.linkedSource.source_kind);
                      if (suggested) nextSubtype = suggested;
                    }
                    const base = {
                      ...prev,
                      source_id: next.sourceId,
                      source_name: next.otherName,
                      source_save_as_new: next.saveAsNew,
                      source_new_kind: next.newSourceKind,
                      ui_income_subtype: nextSubtype,
                    };
                    if (editingId) return base;
                    const applied: StreamForm = { ...base };
                    /** Prefill one field and remember where the value came from. */
                    const put = (key: keyof StreamForm, value: number | string | null | undefined, from: string) => {
                      if (value === null || value === undefined || value === "") return;
                      const str = String(value);
                      if (str === "0" || str === "0.00") return; // don't badge empty defaults
                      (applied as any)[key] = str;
                      applieddefaults[key as string] = from;
                    };
                    const COMPANY = "company settings";
                    const PRIOR = "last saved paycheck";
                    put("pay_frequency", company?.payFrequency, COMPANY);
                    if (company?.expectedFederalWithholdingPerPaycheck != null) {
                      put("total_federal_payroll_taxes", company.expectedFederalWithholdingPerPaycheck, COMPANY);
                      put("taxes_withheld", company.expectedFederalWithholdingPerPaycheck, COMPANY);
                    }
                    if (priorStream) {
                      put("pay_frequency", priorStream.pay_frequency, PRIOR);
                      put("retirement_401k", priorStream.retirement_401k, PRIOR);
                      put("healthcare_deduction", priorStream.healthcare_deduction, PRIOR);
                      put("hsa_contribution", priorStream.hsa_contribution, PRIOR);
                      put("pre_tax_deductions", priorStream.pre_tax_deductions, PRIOR);
                      put("state_withholding", priorStream.state_withholding, PRIOR);
                      put("federal_withholding", priorStream.federal_withholding, PRIOR);
                      put("ss_withholding", priorStream.ss_withholding, PRIOR);
                      put("medicare_withholding", priorStream.medicare_withholding, PRIOR);
                      put("total_federal_payroll_taxes", getCanonicalTotalFederalPayrollTaxes(priorStream as any), PRIOR);
                      put("taxes_withheld", priorStream.taxes_withheld, PRIOR);
                    }
                    return applied;
                  });
                  setDefaultedFields(editingId ? {} : applieddefaults);
                  setUsingCompanyDefaults(!editingId && Object.keys(applieddefaults).length > 0);
                  setTouched((t) => ({ ...t, company: true }));
                  if (showSourceError) setShowSourceError(false);
                }}
              />
              {fieldError("company") && (
                <p role="alert" className="text-[11px] text-destructive mt-1">{fieldError("company")}</p>
              )}

              {usingCompanyDefaults && (
                <p className="text-[11px] text-primary">
                  Prefilled {defaultedCount} field{defaultedCount === 1 ? "" : "s"} from your saved defaults — edit any of them under Advanced Options.
                </p>
              )}

            </div>

            {/* Paycheck setup method (new repeating W-2 income only) */}
            {!editingId && isW2Subtype && !isOneTime && (
              <div className="rounded-xl border border-border p-3 space-y-3" data-testid="paycheck-plan-method">
                <div className="space-y-1.5">
                  <Label>How to fill in this paycheck</Label>
                  <Select
                    value={planMethod}
                    onValueChange={(v) => { setPlanMethod(v as PaycheckPlanMethod); setPlanNotes([]); setPlanPaycheck(null); }}
                    onOpenChange={(o) => { if (o) closeOtherPickers(); }}
                  >
                    <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="gross_per_paycheck">Gross pay per paycheck</SelectItem>
                      <SelectItem value="previous_paycheck">Copy a previous paycheck</SelectItem>
                      <SelectItem value="annual_compensation">Annual salary</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {planMethod === "previous_paycheck" && (
                  previousPaycheckOptions.length > 0 ? (
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">Paycheck to copy</Label>
                      <Select onValueChange={applyPreviousPaycheck} onOpenChange={(o) => { if (o) closeOtherPickers(); }}>
                        <SelectTrigger className="h-11"><SelectValue placeholder="Choose a confirmed paycheck" /></SelectTrigger>
                        <SelectContent>
                          {previousPaycheckOptions.slice(0, 12).map((e) => (
                            <SelectItem key={e.id} value={e.id}>
                              {formatDate(e.income_date)} · {fmtFull(Number(e.paycheck_amount) || 0)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      No confirmed paychecks from this company yet. Choose the company above, or use another option.
                    </p>
                  )
                )}
                {planMethod === "annual_compensation" && (
                  <div className="space-y-1.5">
                    <Label className="text-xs text-muted-foreground">Annual salary</Label>
                    <Input type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00" className="h-11"
                      value={planInputs.annual}
                      onChange={(e) => setPlanInputs((p) => ({ ...p, annual: e.target.value }))} />
                  </div>
                )}
                {planMethod !== "previous_paycheck" && (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      {([["federalPct", "Federal tax %"], ["statePct", "State tax %"], ["retirementPct", "Retirement %"]] as const).map(([key, label]) => (
                        <div key={key} className="space-y-1">
                          <Label className="text-[11px] text-muted-foreground">{label}</Label>
                          <Input type="number" inputMode="decimal" min="0" max="100" step="0.1" placeholder="—"
                            value={planInputs[key]}
                            onChange={(e) => setPlanInputs((p) => ({ ...p, [key]: e.target.value }))} />
                        </div>
                      ))}
                    </div>
                    <Button type="button" variant="outline" size="sm" className="w-full" onClick={applyCalculatedPlan}>
                      Calculate paycheck
                    </Button>
                    <p className="text-[11px] text-muted-foreground">
                      Social Security and Medicare are calculated for you. Percentages are optional: leave one empty to
                      type a dollar amount under Advanced Options instead.
                      {planMethod === "annual_compensation" ? " Annual salary is divided by the real pay dates in the year." : ""}
                    </p>
                  </>
                )}
                {planNotes.map((note) => (
                  <p key={note} className="text-[11px] text-primary">{note}</p>
                ))}
              </div>
            )}

            {/* Change from a date (editing repeating income only) */}
            {!!editingId && !isOneTime && (
              <div className="space-y-1.5" data-testid="planner-effective-from">
                <Label>Changes start on (optional)</Label>
                <DateField value={effectiveFrom} onChange={setEffectiveFrom} />
                <p className="text-[11px] text-muted-foreground">
                  {effectiveFrom
                    ? "Paychecks before this date stay exactly as they are. Your changes apply from the next pay date on or after it."
                    : "Leave empty to change every paycheck in this schedule. Pick a date for a raise or a new deduction, such as January 1."}
                </p>
              </div>
            )}

            {/* 4 & 5 — Gross Income + Frequency */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Gross Income *</Label>
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  placeholder="0.00"
                  className={cn("h-11 text-base", fieldError("paycheck_amount") && "border-destructive focus-visible:ring-destructive")}
                  aria-invalid={!!fieldError("paycheck_amount")}
                  value={form.paycheck_amount}
                  onChange={(e) => setField("paycheck_amount", e.target.value)}
                  onBlur={() => setTouched((t) => ({ ...t, paycheck_amount: true }))}
                />
                {fieldError("paycheck_amount") && (
                  <p role="alert" className="text-[11px] text-destructive">{fieldError("paycheck_amount")}</p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label>
                  Frequency
                  <DefaultBadge field="pay_frequency" />
                </Label>

                <Select
                  value={form.pay_frequency}
                  onOpenChange={(o) => { if (o) closeOtherPickers(); }}
                  onValueChange={(v) => {
                    setField("pay_frequency", v);
                    if (v === "single") setField("end_date", "");
                  }}
                >
                  <SelectTrigger
                    className={cn("h-11", fieldError("pay_frequency") && "border-destructive")}
                    aria-invalid={!!fieldError("pay_frequency")}
                  ><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PAY_FREQUENCIES.map((f) => (
                      <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldError("pay_frequency") && (
                  <p role="alert" className="text-[11px] text-destructive">{fieldError("pay_frequency")}</p>
                )}
              </div>

            </div>

            {/* Live preview — existing values only, no new tax math */}
            {num(form.paycheck_amount) > 0 && (() => {
              const gross = num(form.paycheck_amount);
              const totalFederal = num(form.taxes_withheld) > 0
                ? num(form.taxes_withheld)
                : num(form.federal_withholding) + num(form.ss_withholding) + num(form.medicare_withholding);
              const money = scheduleMoney();
              const retirement = money.classified.retirement401k;
              const hsa = num(form.hsa_contribution);
              const fsaProjection = projectFsa(money.preTax, isW2Subtype ? readFsaConfigs(companies.find((c) => c.id === form.source_id)?.advancedFieldVisibility) : {}, (editingId && effectiveFrom) || form.start_date,
                money.included);
              const takeHome = Math.max(0,
                gross
                - totalFederal
                - num(form.state_withholding)
                - retirementCashSplit({
                    employee: retirement, employer: num(form.employer_retirement_contribution),
                    funding: money.classified.detail.fund, employerReducesByDefault: formEmployerReduces.retirement,
                  }).fromDeposit
                - num(form.healthcare_deduction)
                - hsa
                - fsaProjection.preTaxDeductions
                - money.classified.postTax
              );
              const taxesToSave = num(form.additional_tax_reserve) > 0
                ? num(form.additional_tax_reserve)
                : Math.max(0, gross * (effectiveRatePct / 100) - totalFederal - num(form.state_withholding));
              const rows: Array<[string, string]> = [
                ["Gross income", fmtFull(gross)],
                ["Estimated take home", fmtFull(takeHome)],
                ["Estimated taxes to save", fmtFull(taxesToSave)],
                ["Retirement contribution", fmtFull(retirement)],
                ["HSA contribution", fmtFull(hsa)],
                ...FSA_KINDS.filter((k) => fsaProjection.fsaDeductions[k] > 0).map((k): [string, string] => [FSA_LABELS[k], fmtFull(fsaProjection.fsaDeductions[k])]),
                ["Estimated effective tax rate", `${effectiveRatePct.toFixed(1)}%`],
              ];
              return (
                <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Per {isOneTime ? "payment" : "paycheck"}
                  </p>
                  {rows.map(([label, value]) => (
                    <div key={label} className="flex items-center justify-between gap-3">
                      <span className="text-sm text-muted-foreground">{label}</span>
                      <span className="text-sm font-semibold tabular-nums text-foreground">{value}</span>
                    </div>
                  ))}
                </div>
              );
            })()}

            {/* Advanced Options — everything optional lives here */}
            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <CollapsibleTrigger className="flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors w-full min-h-[44px]">
                {advancedOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                Advanced Options
                {defaultedCount > 0 && (
                  <span className="ml-auto inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                    {defaultedCount} using defaults
                  </span>
                )}
              </CollapsibleTrigger>

              <CollapsibleContent className="space-y-3 pt-2">
                <div className="rounded-lg border border-border p-3 bg-muted/20 space-y-3">
                  {!isOneTime && (
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">End date (optional)</Label>
                      <DateField
                        value={form.end_date}
                        onChange={(v) => setField("end_date", v)}
                        className={cn(fieldError("end_date") && "border-destructive")}
                      />
                      {fieldError("end_date") && (
                        <p role="alert" className="text-[11px] text-destructive">{fieldError("end_date")}</p>
                      )}
                    </div>
                  )}

                  {form.pay_frequency === "custom" && (
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">Custom interval (days)</Label>
                      <Input
                        type="number"
                        min="1"
                        value={form.custom_interval_days}
                        aria-invalid={!!fieldError("custom_interval_days")}
                        className={cn(fieldError("custom_interval_days") && "border-destructive focus-visible:ring-destructive")}
                        onChange={(e) => setField("custom_interval_days", e.target.value)}
                      />
                      {fieldError("custom_interval_days") && (
                        <p role="alert" className="text-[11px] text-destructive">{fieldError("custom_interval_days")}</p>
                      )}
                    </div>
                  )}


                  <p className="text-[10px] text-muted-foreground">
                    This entry transfers to{" "}
                    <strong>
                      {ledgerForIncomeType(form.ui_income_subtype) === "business"
                        ? "Business Activity"
                        : "Personal Income"}
                    </strong>{" "}
                    when you convert it.
                  </p>

                  {/* Catch-all withholding (1099, k1, scorp_distribution, other) */}
                  {showField("taxes_withheld") && (
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">
                        Taxes actually withheld
                        <DefaultBadge field="taxes_withheld" />
                      </Label>
                      <Input
                        type="number" min="0" step="0.01" placeholder="0.00"
                        value={form.taxes_withheld}
                        onChange={(e) => setField("taxes_withheld", e.target.value)}
                      />
                    </div>
                  )}

                  {/* Simplified federal payroll tax (W-2 / S-Corp W-2) */}
                  {showField("federal_withholding") && (
                    <div className="space-y-1">
                      {!!defaultedFields.total_federal_payroll_taxes && (
                        <p className="text-[10px] text-primary">
                          Federal payroll taxes prefilled from your {defaultedFields.total_federal_payroll_taxes}.
                        </p>
                      )}
                      <TotalFederalTaxField
                        total={form.total_federal_payroll_taxes}
                        onTotalChange={(v) => setField("total_federal_payroll_taxes", v)}
                        federal={form.federal_withholding}
                        onFederalChange={(v) => setField("federal_withholding", v)}
                        ss={form.ss_withholding}
                        onSsChange={(v) => setField("ss_withholding", v)}
                        medicare={form.medicare_withholding}
                        onMedicareChange={(v) => setField("medicare_withholding", v)}
                        collapseKey={editingId || showForm}
                      />
                    </div>
                  )}
                  {showField("state_withholding") && (
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">
                        State tax withheld
                        <DefaultBadge field="state_withholding" />
                      </Label>
                      <Input type="number" min="0" step="0.01" placeholder="0.00"
                        value={form.state_withholding}
                        onChange={(e) => setField("state_withholding", e.target.value)} />
                    </div>
                  )}

                  {/* Pre-tax deductions */}
                  {(formVisibility.showsAny(PLANNER_DEDUCTION_FIELDS, isW2Subtype) || scheduleFields.carried.length > 0 || scheduleFields.fsaKinds.length > 0) && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {showField("retirement_401k") && (
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">
                            {showField("roth_retirement") || num(form.retirement_roth) > 0 ? "Pre-tax 401(k) / 403(b) / TSP" : "401(k) / 403(b) / Solo 401(k)"}
                            <DefaultBadge field="retirement_401k" />
                          </Label>
                          <Input type="number" min="0" step="0.01" placeholder="0.00"
                            value={form.retirement_401k}
                            onChange={(e) => setField("retirement_401k", e.target.value)} />
                          {!showField("roth_retirement") && num(form.retirement_roth) > 0 && (
                            <p className="text-[11px] text-muted-foreground" data-testid="planner-roth-kept-note">
                              Also keeps {fmtFull(num(form.retirement_roth))} Roth, which this employer's settings hide.
                            </p>
                          )}
                        </div>
                      )}
                      {showField("roth_retirement") && (
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">Roth (post-tax) 401(k) / 403(b) / TSP</Label>
                          <Input type="number" min="0" step="0.01" placeholder="0.00"
                            data-testid="planner-roth-retirement"
                            value={form.retirement_roth}
                            onChange={(e) => setField("retirement_roth", e.target.value)} />
                        </div>
                      )}
                      {showField("mandatory_pension") && (
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">Mandatory retirement / pension</Label>
                          <Input type="number" min="0" step="0.01" placeholder="0.00"
                            data-testid="planner-mandatory-pension"
                            value={form.mandatory_pension}
                            onChange={(e) => setField("mandatory_pension", e.target.value)} />
                        </div>
                      )}
                      {showField("employer_retirement_contribution") && (
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">Employer retirement contribution</Label>
                          <Input type="number" min="0" step="0.01" placeholder="0.00"
                            data-testid="planner-employer-retirement"
                            value={form.employer_retirement_contribution}
                            onChange={(e) => setField("employer_retirement_contribution", e.target.value)} />
                        </div>
                      )}
                      {showField("employer_db_pension") && (
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">Employer pension funding</Label>
                          <Input type="number" min="0" step="0.01" placeholder="0.00"
                            data-testid="planner-employer-db-pension"
                            value={form.employer_db_pension}
                            onChange={(e) => setField("employer_db_pension", e.target.value)} />
                        </div>
                      )}
                      {showField("healthcare_deduction") && (
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">
                            Health insurance
                            <DefaultBadge field="healthcare_deduction" />
                          </Label>
                          <Input type="number" min="0" step="0.01" placeholder="0.00"
                            value={form.healthcare_deduction}
                            onChange={(e) => setField("healthcare_deduction", e.target.value)} />
                          {formHealthSelfEmployed && healthDeductibleSelect(form.health_deductible, (v) => setField("health_deductible", v), "planner-health-deductible")}
                        </div>
                      )}
                      {showField("hsa_contribution") && (
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">
                            HSA contribution
                            <DefaultBadge field="hsa_contribution" />
                          </Label>
                          <Input type="number" min="0" step="0.01" placeholder="0.00"
                            value={form.hsa_contribution}
                            onChange={(e) => setField("hsa_contribution", e.target.value)} />
                        </div>
                      )}
                      {showField("pre_tax_deductions") && (
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">
                            Other pre-tax deductions
                            <DefaultBadge field="pre_tax_deductions" />
                          </Label>
                          <Input type="number" min="0" step="0.01" placeholder="0.00" data-testid="planner-other-pretax"
                            value={otherPreTaxField(form.pre_tax_deductions, formClassifiedSource?.detail, formIncludedFsa(form)).value}
                            onChange={(e) => setField("pre_tax_deductions", otherPreTaxField(form.pre_tax_deductions, formClassifiedSource?.detail, formIncludedFsa(form)).toForm(e.target.value))} />
                        </div>
                      )}
                      {/* FSA follows the employer's FSA settings only, never the Other pre-tax field. */}
                      {scheduleFields.fsaKinds.map((k) => {
                        // Left empty, the employer's own amount for the pay date applies.
                        const employerAmount = fsaDefaultsForDate(readFsaConfigs(companies.find((c) => c.id === form.source_id)?.advancedFieldVisibility), (editingId && effectiveFrom) || form.start_date)[k] || 0;
                        return (
                          <div key={k} className="space-y-1.5">
                            <Label className="text-xs text-muted-foreground">{FSA_LABELS[k]}</Label>
                            <Input type="number" min="0" step="0.01" value={form.fsa_included?.[k] ?? ""}
                              placeholder={employerAmount > 0 ? `${fmtFull(employerAmount)} from employer settings` : "0.00"}
                              data-testid={`planner-fsa-${k}`}
                              onChange={(e) => setScheduleFsa(k, e.target.value)} />
                          </div>
                        );
                      })}
                      {showField("after_tax_deductions") && (
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">Other post-tax deductions</Label>
                          <Input type="number" min="0" step="0.01" placeholder="0.00"
                            data-testid="planner-after-tax"
                            value={form.after_tax_deductions}
                            onChange={(e) => setField("after_tax_deductions", e.target.value)} />
                        </div>
                      )}
                    </div>
                  )}

                  {showField("additional_tax_reserve") && (
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">
                        Amount you're saving for taxes
                        <DefaultBadge field="additional_tax_reserve" />
                      </Label>
                      <Input type="number" min="0" step="0.01" placeholder="0.00"
                        value={form.additional_tax_reserve}
                        onChange={(e) => setField("additional_tax_reserve", e.target.value)} />
                    </div>
                  )}


                  {(() => {
                    if (!isBusinessSubtype) return null;
                    // Real pay dates in the selected year, not a nominal count.
                    const periodsPerYear = /^\d{4}-\d{2}-\d{2}$/.test(form.start_date)
                      ? payDatesInYear({
                          start_date: form.start_date,
                          end_date: form.end_date || null,
                          pay_frequency: form.pay_frequency,
                          custom_interval_days: form.pay_frequency === "custom" ? num(form.custom_interval_days) : null,
                        }, planYear).length
                      : 0;
                    const perPeriod = Math.max(0, num(form.forecast_expense_per_period));
                    const annualized = periodsPerYear > 0 ? perPeriod * periodsPerYear : 0;
                    return (
                      <div className="space-y-3 rounded-md border border-dashed border-border bg-muted/30 p-3">
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">
                            {isOneTime
                              ? "Forecast business expenses (for this payment)"
                              : "Forecast business expenses (per pay period)"}
                          </Label>
                          <Input
                            type="number" min="0" step="0.01" placeholder="0.00"
                            value={form.forecast_expense_per_period}
                            onChange={(e) => setField("forecast_expense_per_period", e.target.value)}
                          />
                          <p className="text-[11px] text-muted-foreground leading-snug">
                            Estimated overhead reduces projected business profit before SE tax. Leave at 0 to forecast gross receipts only. Actual expense transactions are always counted separately.
                            {!isOneTime && annualized > 0 && (
                              <> <span className="font-medium text-foreground">≈ {fmtFull(annualized)}</span> across {periodsPerYear} pay dates in {planYear}.</>
                            )}
                          </p>
                        </div>

                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">Assumption notes</Label>
                          <Input
                            value={form.forecast_expense_notes}
                            onChange={(e) => setField("forecast_expense_notes", e.target.value)}
                            placeholder="e.g. malpractice $X/mo + CME + supplies"
                          />
                        </div>
                      </div>
                    );
                  })()}

                  {visibleFields.notes && (
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">Notes</Label>
                      <Input
                        value={form.notes}
                        onChange={(e) => setField("notes", e.target.value)}
                        placeholder="Optional notes"
                      />
                    </div>
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>

          <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
            <Button variant="ghost" className="min-h-[44px]" onClick={resetForm}>Cancel</Button>
            {!advancedOpen && (
              <Button variant="outline" className="min-h-[44px]" onClick={() => setAdvancedOpen(true)}>
                Edit Advanced Options
              </Button>
            )}
            <Button
              className="min-h-[44px]"
              onClick={handleSubmit}
              aria-disabled={submitAttempted && hasFormErrors}
            >

              {editingId ? "Save Changes" : "Save Planned Income"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>


      {/* Stop Future Income Confirm Dialog */}
      <Dialog open={!!deleteConfirm} onOpenChange={() => setDeleteConfirm(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Stop future income</DialogTitle>
            <DialogDescription className="sr-only">Confirm stopping future planned income from this stream.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-lg border bg-muted/40 p-3 space-y-1">
              <p className="text-sm font-semibold text-foreground">
                {stopFutureSummary?.removedCount === 0
                  ? "No future planned income to remove"
                  : `${stopFutureSummary?.removedCount} future ${stopFutureSummary?.removedCount === 1 ? "occurrence" : "occurrences"} will be removed`}
              </p>
              {!!stopFutureSummary?.removedCount && (
                <>
                  <p className="text-xs text-muted-foreground">
                    {fmt(stopFutureSummary.removedGross)} of projected gross income
                    {stopFutureSummary.removedBonusCount > 0
                      ? ` · includes ${stopFutureSummary.removedBonusCount} bonus ${stopFutureSummary.removedBonusCount === 1 ? "event" : "events"}`
                      : ""}
                  </p>
                  {stopFutureSummary.firstRemovedDate && stopFutureSummary.lastRemovedDate && (
                    <p className="text-xs text-muted-foreground">
                      {formatDate(stopFutureSummary.firstRemovedDate)}
                      {stopFutureSummary.lastRemovedDate !== stopFutureSummary.firstRemovedDate
                        ? ` – ${formatDate(stopFutureSummary.lastRemovedDate)}`
                        : ""}
                    </p>
                  )}
                </>
              )}
              {(stopFutureSummary?.keptPastCount ?? 0) > 0 && (
                <p className="text-xs text-muted-foreground">
                  {stopFutureSummary!.keptPastCount} past {stopFutureSummary!.keptPastCount === 1 ? "occurrence" : "occurrences"} kept
                </p>
              )}
              {(stopFutureSummary?.keptConvertedCount ?? 0) > 0 && (
                <p className="text-xs text-muted-foreground">
                  {stopFutureSummary!.keptConvertedCount} already converted to the ledger — kept
                </p>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              This removes future planned income from this stream. Past income and ledger transactions will not be changed.
            </p>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteConfirm(null)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (deleteConfirm) deleteStream.mutate(deleteConfirm);
                setDeleteConfirm(null);
              }}
            >
              Stop future income
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>


      {/* Override Edit Dialog */}
      <Dialog open={!!overrideTarget} onOpenChange={(open) => { if (!open && !overrideSaving) setOverrideTarget(null); }}>
        <DialogContent scrollable className="sm:max-w-md">
          <DialogStickyHeader>
            <DialogTitle>Edit Income</DialogTitle>
            <DialogDescription className="sr-only">Edit the date, gross amount, withholding, deductions, and notes for this single planned income occurrence.</DialogDescription>
          </DialogStickyHeader>
          <DialogBody className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Changes apply to this paycheck only and stay as saved if you later edit the recurring income.
            </p>
            <div className="space-y-3">

            {(() => {
              // Same employer-specific visibility as the schedule editor. Hidden
              // amounts stay in the form state and are saved back unchanged.
              const ovVis = employerSettingsForStream(overrideTarget?.streamId).fields;
              const ovStream = (streams || []).find((st) => st.id === overrideTarget?.streamId);
              const ovHealthSelfEmployed = isSelfEmployedHealthFiling(
                companies.find((c) => c.id === ovStream?.source_id)?.companyType ?? ovStream?.company_type, (ovStream as any)?.ui_income_subtype);
              const showsRetirement = ovVis.showsAny(["retirement_401k", "roth_retirement", "mandatory_pension", "employer_retirement_contribution", "employer_db_pension"], false);
              const showsDeductions = ovVis.showsAny(["healthcare_deduction", "hsa_contribution", "pre_tax_deductions", "after_tax_deductions"]);
              const employerAmt = num(overrideForm.employer_retirement_contribution);
              const rothAmt = num(overrideForm.retirement_roth);
              type OvKey = Exclude<keyof OverrideForm, "detailed" | "tax_classified" | "fsa_included" | "health_deductible">;
              // Editing a classified component marks the occurrence as owning its breakdown.
              const DETAIL_KEYS: OvKey[] = ["federal_withholding", "state_withholding", "ss_withholding",
                "medicare_withholding", "healthcare_deduction", "hsa_contribution", "pre_tax_deductions", "additional_tax_reserve"];
              const classifiedTax = sumDetailedWithholding(overrideForm);
              const taxIsClassified = !!overrideForm.tax_classified && hasClassifiedWithholding(overrideForm);
              const TAX_KEYS: OvKey[] = ["federal_withholding", "state_withholding", "ss_withholding", "medicare_withholding"];
              const field = (label: string, key: OvKey, testId?: string) => (
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">{label}</Label>
                  <Input type="number" inputMode="decimal" min="0" step="0.01" className="h-9 tabular-nums"
                    data-testid={testId} value={overrideForm[key]}
                    onChange={(e) => setOverrideForm((p) => ({
                      ...p, [key]: e.target.value,
                      ...(DETAIL_KEYS.includes(key) ? { detailed: true } : {}),
                      ...(TAX_KEYS.includes(key) ? { tax_classified: true } : {}),
                    }))} />
                </div>
              );
              const summary = (label: string, value: string, readOnly: boolean, onChange: (v: string) => void, testId: string) => (
                <div className="min-w-0 space-y-1">
                  <Label className="text-xs">{label}</Label>
                  <Input type="number" inputMode="decimal" min="0" step="0.01" data-testid={testId}
                    readOnly={readOnly}
                    className={cn("h-9 px-2 tabular-nums", readOnly && "bg-muted text-muted-foreground")}
                    value={value} onChange={(e) => onChange(e.target.value)} />
                </div>
              );
              return (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="min-w-0 space-y-1">
                      <Label className="text-xs">Payment date</Label>
                      <DateField
                        value={overrideForm.new_date}
                        defaultMonth={overrideTarget?.date}
                        onChange={(v) => setOverrideForm((p) => ({ ...p, new_date: v }))}
                      />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <Label className="text-xs">Gross income</Label>
                      <Input type="number" inputMode="decimal" min="0" step="0.01" className="h-9 tabular-nums"
                        value={overrideForm.paycheck_amount}
                        onChange={(e) => setOverrideForm((p) => ({ ...p, paycheck_amount: e.target.value }))} />
                    </div>
                  </div>

                  {/* Summaries edit the same underlying values; detailed amounts drive them when present. */}
                  <div className="grid grid-cols-3 gap-2">
                    {summary("Tax",
                      taxIsClassified ? String(classifiedTax) : overrideForm.taxes_withheld,
                      taxIsClassified, (v) => setOverrideForm((p) => ({ ...p, taxes_withheld: v })), "override-summary-tax")}
                    {showsRetirement && summary("Retirement",
                      employerAmt + rothAmt > 0 ? String(Math.round((num(overrideForm.retirement_401k) + rothAmt + employerAmt) * 100) / 100) : overrideForm.retirement_401k,
                      employerAmt + rothAmt > 0 || !ovVis.show("retirement_401k"), (v) => setOverrideForm((p) => ({ ...p, retirement_401k: v })), "override-summary-retirement")}
                    {showsDeductions && summary("Deductions",
                      overrideForm.detailed ? String(sumDetailedDeductions(overrideForm)) : overrideForm.pre_tax_deductions,
                      overrideForm.detailed || !ovVis.show("pre_tax_deductions"), (v) => setOverrideForm((p) => ({ ...p, pre_tax_deductions: v })), "override-summary-deductions")}
                  </div>

                  <Collapsible
                    open={breakdownOpen}
                    onOpenChange={setBreakdownOpen}
                  >
                    <div className="rounded-md border">
                      <CollapsibleTrigger asChild>
                        <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium">
                          <span>Detailed breakdown</span>
                          <ChevronDown className={cn("h-4 w-4 transition-transform", breakdownOpen && "rotate-180")} />
                        </button>
                      </CollapsibleTrigger>
                      <CollapsibleContent className="border-t px-3 pb-2">
                        <Accordion type="multiple">
                          <AccordionItem value="tax">
                            <AccordionTrigger className="py-2 text-sm">Tax withholding</AccordionTrigger>
                            <AccordionContent className="grid grid-cols-2 gap-2 pb-3">
                              {field("Federal income tax", "federal_withholding")}
                              {taxSettings?.stateIncomeTaxEnabled && field("State income tax", "state_withholding")}
                              {field("Social Security", "ss_withholding")}
                              {field("Medicare", "medicare_withholding")}
                              {(overridePayroll?.hydrated.socialSecurityAutomatic || overridePayroll?.hydrated.medicareAutomatic) && (
                                <p className="col-span-2 text-xs text-muted-foreground" data-testid="override-payroll-auto-note">
                                  {overridePayroll.hydrated.ceilingApplied
                                    ? "Social Security wage base reached at this employer, so less is withheld on this paycheck. "
                                    : ""}
                                  {overridePayroll.hydrated.automatic
                                    ? "Social Security and Medicare are calculated from this employer's pay so far this year. Each stays automatic unless you change it here; changing one leaves the other calculated."
                                    : overridePayroll.hydrated.socialSecurityAutomatic
                                      ? "Medicare was entered for this paycheck. Social Security is still calculated from this employer's pay so far this year."
                                      : "Social Security was entered for this paycheck. Medicare, including the 0.9% Additional Medicare, is still calculated from this employer's pay so far this year."}
                                </p>
                              )}
                            </AccordionContent>
                          </AccordionItem>
                          {showsRetirement && (
                          <AccordionItem value="retirement" className={cn(!showsDeductions && "border-b-0")}>
                            <AccordionTrigger className="py-2 text-sm">Retirement</AccordionTrigger>
                            <AccordionContent className="grid grid-cols-2 gap-2 pb-3">
                              {ovVis.show("retirement_401k") && field(ovVis.show("roth_retirement") || rothAmt > 0 ? "Pre-tax contribution" : "Employee contribution", "retirement_401k", "override-employee-retirement")}
                              {ovVis.show("roth_retirement") && field("Roth contribution (post-tax)", "retirement_roth", "override-roth-retirement")}
                              {ovVis.show("mandatory_pension") && field("Mandatory retirement / pension", "mandatory_pension", "override-mandatory-pension")}
                              {ovVis.show("employer_retirement_contribution") &&
                                field("Employer contribution", "employer_retirement_contribution", "override-employer-retirement")}
                              {ovVis.show("employer_db_pension") && field("Employer pension funding", "employer_db_pension", "override-employer-db-pension")}
                              {!ovVis.show("roth_retirement") && rothAmt > 0 && (
                                <p className="col-span-2 text-xs text-muted-foreground" data-testid="override-roth-kept-note">
                                  Also keeps {fmtFull(rothAmt)} Roth, which this employer's settings hide.
                                </p>
                              )}
                            </AccordionContent>
                          </AccordionItem>
                          )}
                          {showsDeductions && (
                          <AccordionItem value="deductions" className="border-b-0">
                            <AccordionTrigger className="py-2 text-sm">Deductions</AccordionTrigger>
                            <AccordionContent className="grid grid-cols-2 gap-2 pb-3">
                              {ovVis.show("healthcare_deduction") && (ovHealthSelfEmployed ? (
                                <div className="space-y-1">
                                  {field("Health insurance", "healthcare_deduction", "override-healthcare")}
                                  {healthDeductibleSelect(overrideForm.health_deductible, (v) => setOverrideForm((p) => ({ ...p, health_deductible: v })), "override-health-deductible")}
                                </div>
                              ) : field("Health insurance", "healthcare_deduction", "override-healthcare"))}
                              {ovVis.show("hsa_contribution") && field("HSA", "hsa_contribution", "override-hsa")}
                              {ovVis.show("pre_tax_deductions") && (mandatoryPensionPreTax(overridePayroll?.entry?.payrollDetail) > 0 ? (
                                <div className="space-y-1">
                                  <Label className="text-xs text-muted-foreground">Other pre-tax</Label>
                                  <Input type="number" inputMode="decimal" min="0" step="0.01" className="h-9 tabular-nums" data-testid="override-other-pretax"
                                    value={otherPreTaxField(overrideForm.pre_tax_deductions, overridePayroll?.entry?.payrollDetail).value}
                                    onChange={(e) => setOverrideForm((p) => ({ ...p, pre_tax_deductions: otherPreTaxField(p.pre_tax_deductions, overridePayroll?.entry?.payrollDetail).toForm(e.target.value), detailed: true }))} />
                                </div>
                              ) : field("Other pre-tax", "pre_tax_deductions", "override-other-pretax"))}
                              {ovVis.fsaKinds.map((k) => (
                                <div key={k} className="space-y-1">
                                  <Label className="text-xs text-muted-foreground">{FSA_LABELS[k]} included in pre-tax</Label>
                                  <Input type="number" inputMode="decimal" min="0" step="0.01" className="h-9 tabular-nums" placeholder="From employer settings"
                                    data-testid={`override-fsa-${k}`} value={overrideForm.fsa_included?.[k] ?? ""}
                                    onChange={(e) => setOverrideForm((p) => ({ ...p, fsa_included: { ...p.fsa_included, [k]: e.target.value } }))} />
                                </div>
                              ))}
                              {ovVis.show("after_tax_deductions") && field("Other post-tax", "after_tax_deductions", "override-after-tax")}
                            </AccordionContent>
                          </AccordionItem>
                          )}
                        </Accordion>
                        {/* Saved for taxes — separate from payroll withholding; never part of the Tax summary. */}
                        <div className="pt-2">{field("Additional tax reserve", "additional_tax_reserve")}</div>
                      </CollapsibleContent>
                    </div>
                  </Collapsible>
                </>
              );
            })()}

            <div className="space-y-1.5">
              <Label className="text-xs">Notes (optional)</Label>
              <Input
                value={overrideForm.notes}
                onChange={(e) => setOverrideForm((p) => ({ ...p, notes: e.target.value }))}
                placeholder="e.g. Extra shift pay"
              />
            </div>
            {num(overrideForm.paycheck_amount) > 0 && (
              <div className="rounded-md bg-muted/50 px-3 py-2 text-sm">
                <span className="text-muted-foreground">Est. take-home: </span>
                <span className="font-semibold text-foreground">
                  {(() => {
                    const money = overrideMoney();
                    return fmtFull(overrideTakeHome(money.form,
                      !!overrideTarget && employerSettingsForStream(overrideTarget.streamId).reduces,
                      projectFsa(num(money.form.pre_tax_deductions), overrideTarget ? fsaConfigsByStream(streams, companies)[overrideTarget.streamId] ?? {} : {}, overrideForm.new_date || overrideTarget?.date || "",
                        money.included).fsaAddedAmount,
                      money.classified.postTax, money.classified.detail.fund));
                  })()}
                </span>
              </div>
            )}

          </div>
          </DialogBody>
          <DialogStickyFooter>
            <Button variant="outline" onClick={() => setOverrideTarget(null)} disabled={overrideSaving}>Cancel</Button>
            <Button onClick={handleOverrideSubmit} disabled={overrideSaving || num(overrideForm.paycheck_amount) <= 0}>
              {overrideSaving ? "Saving…" : "Save Override"}

            </Button>
          </DialogStickyFooter>

        </DialogContent>
      </Dialog>

      {/* Bonus Edit Dialog */}
      <Dialog open={!!bonusEditTarget} onOpenChange={(open) => { if (!open) setBonusEditTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Bonus</DialogTitle>
            <DialogDescription className="sr-only">Edit name, amount, withholding, and date for this projected bonus.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label>Name</Label>
              <Input
                value={bonusEditForm.name}
                onChange={(e) => setBonusEditForm((p) => ({ ...p, name: e.target.value }))}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Amount</Label>
                <Input
                  type="number" min="0" step="0.01"
                  value={bonusEditForm.amount}
                  onChange={(e) => setBonusEditForm((p) => ({ ...p, amount: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Tax Withholding</Label>
                <Input
                  type="number" min="0" step="0.01"
                  value={bonusEditForm.taxes_withheld}
                  onChange={(e) => setBonusEditForm((p) => ({ ...p, taxes_withheld: e.target.value }))}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Date</Label>
              <DateField
                value={bonusEditForm.scheduled_date}
                onChange={(v) => setBonusEditForm((p) => ({ ...p, scheduled_date: v }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBonusEditTarget(null)}>Cancel</Button>
            <Button
              onClick={() => {
                if (!bonusEditTarget) return;
                updateBonus.mutate({
                  id: bonusEditTarget.id,
                  name: bonusEditForm.name,
                  amount: num(bonusEditForm.amount),
                  taxes_withheld: num(bonusEditForm.taxes_withheld),
                  scheduled_date: bonusEditForm.scheduled_date,
                }, { onSuccess: () => setBonusEditTarget(null) });
              }}
              disabled={!bonusEditForm.scheduled_date || num(bonusEditForm.amount) <= 0}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bonus Delete Confirmation */}
      <Dialog open={!!bonusDeleteConfirm} onOpenChange={(open) => { if (!open) setBonusDeleteConfirm(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete Bonus</DialogTitle>
            <DialogDescription className="sr-only">Confirm deletion of this projected bonus.</DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Are you sure you want to delete <span className="font-medium text-foreground">{bonusDeleteConfirm?.label}</span>? This cannot be undone.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBonusDeleteConfirm(null)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (!bonusDeleteConfirm) return;
                deleteBonus.mutate(bonusDeleteConfirm.id, {
                  onSuccess: () => setBonusDeleteConfirm(null),
                });
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Recurring income warning — new repeating income changes annual guidance */}
      <Dialog open={!!recurringWarning} onOpenChange={(open) => { if (!open) setRecurringWarning(null); }}>
        <DialogContent className="sm:max-w-md" data-testid="recurring-income-warning">
          <DialogHeader>
            <DialogTitle>Recurring income added</DialogTitle>
            <DialogDescription>
              This repeats, so it changes your projected income for the rest of the year.
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{recurringWarning?.company}</span> at{" "}
            {fmt(recurringWarning?.amount || 0)} per occurrence will raise your
            projected annual tax. Your W-4 and set-aside recommendations may increase — review
            the W-4 recommendation so each employer's extra withholding stays accurate.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRecurringWarning(null)}>Got it</Button>
            <Button
              onClick={() => {
                setRecurringWarning(null);
                navigate("/taxes#w4-calculator");
              }}
            >
              Review W-4
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>




      {/* Mobile actions bottom sheet */}
      <Sheet open={!!mobileActionsEntry} onOpenChange={(open) => { if (!open) setMobileActionsEntry(null); }}>
        <SheetContent side="bottom" className="rounded-t-xl">
          <SheetHeader className="text-left">
            <SheetTitle className="truncate">{mobileActionsEntry?.label}</SheetTitle>
            <p className="text-xs text-muted-foreground">{mobileActionsEntry?.date}</p>
          </SheetHeader>
          {mobileActionsEntry && (() => {
            const e = mobileActionsEntry;
            const m_isMatched = e.matchStatus === "matched";
            const m_isPastDue = e.matchStatus === "past_due";
            const m_isSkipped = e.matchStatus === "skipped";
            const m_isActive = e.matchStatus === "active";
            const m_isAutoConverted = e.matchStatus === "converted";
            const m_override = overrideLookup.get(`${e.streamId}:${e.date}`);
            const m_isOverrideConverted = m_isSkipped && m_override?.notes?.includes("Converted to actual income");
            const m_isConverted = m_isAutoConverted || m_isOverrideConverted;
            const m_t = (e.streamCompanyType || "").toLowerCase();
            const m_isBiz = m_t === "1099" || m_t === "k1" || m_t === "1099_schedule_c" || m_t === "k1_partnership" || m_t === "scorp_distribution";
            const m_viewDest = m_isBiz ? "/business-activity" : "/personal-income";
            const m_viewLabel = m_isBiz ? "Business Activity" : "Personal Income";
            const close = () => setMobileActionsEntry(null);
            return (
              <div className="flex flex-col gap-2 mt-4 pb-4">
                {((m_isActive && e.type === "paycheck") || (e.type === "bonus" && e.bonusEventId && (m_isActive || m_isPastDue) && !m_isMatched && !m_isConverted && !m_isSkipped) || (m_isPastDue && e.type === "paycheck")) && (
                  <Button variant="outline" className="justify-start h-12" onClick={() => { close(); openConvert(e); }}>
                    <Plus className="h-4 w-4 mr-2" />
                    {e.type === "bonus" ? "Convert bonus to actual income" : (m_isBiz ? "Move to Business Ledger" : "Move to Personal Income")}
                  </Button>
                )}
                {((m_isActive && e.type === "paycheck") || (m_isPastDue && e.type === "paycheck")) && (
                  <Button variant="outline" className="justify-start h-12" onClick={() => { close(); openOverrideEdit(e); }}>
                    <Pencil className="h-4 w-4 mr-2" /> Edit income
                  </Button>
                )}
                {(m_isActive || m_isPastDue) && canCopyPaycheck(e) && (
                  <Button variant="outline" className="justify-start h-12" onClick={() => { close(); openCopy(e); }}>
                    <Copy className="h-4 w-4 mr-2" /> Copy Paycheck
                  </Button>
                )}
                {e.type === "bonus" && e.bonusEventId && !m_isMatched && !m_isConverted && !m_isSkipped && (
                  <Button variant="outline" className="justify-start h-12" onClick={() => {
                    close();
                    setBonusEditTarget({ id: e.bonusEventId!, streamId: e.streamId });
                    setBonusEditForm({
                      name: e.label.replace(/\s*\(.*\)\s*$/, ""),
                      amount: String(e.grossAmount),
                      taxes_withheld: String(e.taxesWithheld),
                      scheduled_date: e.date,
                    });
                  }}>
                    <Pencil className="h-4 w-4 mr-2" /> Edit bonus
                  </Button>
                )}
                {(m_isMatched || m_isConverted) && (
                  <Button variant="outline" className="justify-start h-12" onClick={() => { close(); navigate(m_viewDest); }}>
                    <ExternalLink className="h-4 w-4 mr-2" /> View in {m_viewLabel}
                  </Button>
                )}
                {m_isSkipped && !m_isConverted && (
                  <Button variant="outline" className="justify-start h-12 text-primary" onClick={() => { close(); handleRestore(e); }}>
                    <RotateCcw className="h-4 w-4 mr-2" /> Restore this date
                  </Button>
                )}
                {e.isModified && m_isActive && (
                  <Button variant="outline" className="justify-start h-12" onClick={() => { close(); handleRestore(e); }}>
                    <RotateCcw className="h-4 w-4 mr-2" /> Reset to default
                  </Button>
                )}
                {(m_isActive && e.date >= getTodayLocalDateString() && e.type === "paycheck") && (
                  <Button variant="outline" className="justify-start h-12 text-destructive border-destructive/30 hover:bg-destructive/10 hover:text-destructive" onClick={() => { close(); setMobileSkipConfirm(e); }}>
                    <X className="h-4 w-4 mr-2" /> Delete
                  </Button>
                )}
                {e.type === "bonus" && e.bonusEventId && !m_isMatched && !m_isConverted && !m_isSkipped && (
                  <Button variant="outline" className="justify-start h-12 text-destructive border-destructive/30 hover:bg-destructive/10 hover:text-destructive" onClick={() => {
                    close();
                    setBonusDeleteConfirm({ id: e.bonusEventId!, label: e.label });
                  }}>
                    <X className="h-4 w-4 mr-2" /> Delete bonus
                  </Button>
                )}
              </div>
            );
          })()}
        </SheetContent>
      </Sheet>

      <Dialog open={!!mobileSkipConfirm} onOpenChange={(open) => { if (!open) setMobileSkipConfirm(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete this income?</DialogTitle>
            <DialogDescription className="sr-only">Skip this projected paycheck on its scheduled date. You can restore it later.</DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This will skip <span className="font-medium text-foreground">{mobileSkipConfirm?.label}</span> on {mobileSkipConfirm?.date}. You can restore it later.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMobileSkipConfirm(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => {
              if (!mobileSkipConfirm) return;
              handleSkip(mobileSkipConfirm);
              setMobileSkipConfirm(null);
            }}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!convertTarget} onOpenChange={(open) => { if (!open) setConvertTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Convert to Actual Income</DialogTitle>
            <DialogDescription className="sr-only">Record this projected paycheck as actual income in your ledger.</DialogDescription>
          </DialogHeader>
          {convertTarget && (
            <div className="space-y-4 py-2">
              <p className="text-sm text-muted-foreground">
                This will create an actual income entry and remove this planned income from active projections. Continue?
              </p>
              <div className="rounded-md bg-muted/50 px-4 py-3 space-y-1 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Date</span>
                  <span className="font-medium">{convertTarget.date}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Company</span>
                  <span className="font-medium">{convertTarget.label}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Gross Amount</span>
                  <span className="font-medium">{fmtFull(convertTarget.grossAmount)}</span>
                </div>
                {convertTarget.taxesWithheld > 0 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Taxes Withheld</span>
                    <span>{fmtFull(convertTarget.taxesWithheld)}</span>
                  </div>
                )}
                {convertTarget.retirement401k > 0 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">401(k)</span>
                    <span>{fmtFull(convertTarget.retirement401k)}</span>
                  </div>
                )}
                {(convertTarget.employerRetirementContribution || 0) > 0 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Employer retirement{convertTarget.employerMatchEstimated ? " (estimated from formula)" : ""}</span>
                    <span>{fmtFull(convertTarget.employerRetirementContribution || 0)}</span>
                  </div>
                )}
                {convertTarget.employerMatchEstimated && (
                  <div className="space-y-1.5">
                    <Label htmlFor="conversion-employer-amount">Confirmed employer contribution</Label>
                    <Input id="conversion-employer-amount" type="number" min="0" step="0.01" placeholder="Leave blank if unconfirmed" value={convertEmployerAmount} onChange={(e) => setConvertEmployerAmount(e.target.value)} />
                    <Button type="button" variant="outline" size="sm" onClick={() => setConvertEmployerAmount(String(convertTarget.employerRetirementContribution ?? 0))}>Accept estimated amount</Button>
                  </div>
                )}
                {convertTarget.preTaxDeductions > 0 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Pre-Tax Deductions</span>
                    <span>{fmtFull(convertTarget.preTaxDeductions)}</span>
                  </div>
                )}
              </div>
              <div className="space-y-1.5">
                <Label>Destination</Label>
                <Select value={convertDestination} onValueChange={(v) => setConvertDestination(v as "business" | "personal")}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="business">Business Activity</SelectItem>
                    <SelectItem value="personal">Personal Income</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConvertTarget(null)}>Cancel</Button>
            <Button onClick={handleConvert}>
              Create Actual Income
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Read-only detail card for projected paychecks */}
      {detailEntry && (() => {
        const e = detailEntry;
        const dismissKey = `${e.streamId}:${e.date}`;
        const isDismissed = dismissedSuggestions.has(dismissKey);
        const isMatched = e.matchStatus === "matched";
        const isSuggested = e.matchStatus === "suggested" && !isDismissed;
        const isSkipped = e.matchStatus === "skipped";
        const isPastDue = e.matchStatus === "past_due";
        const override = overrideLookup.get(dismissKey);
        const isOverrideConverted = isSkipped && override?.notes?.includes("Converted to actual income");
        const isConverted = e.matchStatus === "converted" || isOverrideConverted;
        const _t = (e.streamCompanyType || "").toLowerCase();
        const isBizType = _t === "1099" || _t === "k1" || _t === "1099_schedule_c" || _t === "k1_partnership" || _t === "scorp_distribution";
        const viewDestination = isBizType ? "/business-activity" : "/personal-income";
        const viewLabel = isBizType ? "Business Activity" : "Personal Income";
        const statusLabel = isConverted ? "Converted" : isMatched ? "Matched" : isSuggested ? "Suggested match" : isSkipped ? "Skipped" : isPastDue ? "Past due" : "Active";
        const statusTone = isConverted || isMatched ? "success" : isSuggested || isPastDue ? "warning" : isSkipped ? "destructive" : "default";

        const sections: DetailSection[] = [
          {
            title: "Basic details",
            fields: [
              { label: "Source", value: e.label },
              { label: "Type", value: e.type === "bonus" ? "Bonus" : "Paycheck" },
              ...(e.streamCompanyType ? [{ label: "Filing", value: e.streamCompanyType }] : []),
              { label: "Status", value: statusLabel },
              ...(isMatched && e.matchedAmount != null ? [{ label: "Actual deposit", value: fmtFull(e.matchedAmount), mono: true }] : []),
            ],
          },
          {
            title: "Tax details",
            fields: [
              { label: "Gross", value: fmtFull(e.grossAmount), mono: true },
              ...withholdingDetailFields(e),
              ...(() => {
                const c = plannerClassifiedLines(e.retirement401k, e.payrollDetail);
                return [
                  ...(c.traditional > 0 ? [{ label: c.roth > 0 ? "− Traditional retirement" : "− 401(k)", value: fmtFull(c.traditional), mono: true }] : []),
                  ...(c.roth > 0 ? [{ label: "− Roth retirement", value: fmtFull(c.roth), mono: true }] : []),
                  ...(c.pension > 0 ? [{ label: c.pensionPretax ? "− Mandatory retirement / pension (pre-tax)" : "− Mandatory retirement / pension (post-tax)", value: fmtFull(c.pension), mono: true }] : []),
                  ...(c.otherAfterTax > 0 ? [{ label: "− Other post-tax", value: fmtFull(c.otherAfterTax), mono: true }] : []),
                ];
              })(),
              ...FSA_KINDS.filter((k) => (e.fsaDeductions?.[k] || 0) > 0).map((k) => ({ label: `− ${FSA_LABELS[k]}`, value: fmtFull(e.fsaDeductions?.[k] ?? 0), mono: true })),
              ...(Math.max(0, e.preTaxDeductions - fsaTotal(e.fsaDeductions ?? {}) - mandatoryPensionPreTax(e.payrollDetail)) > 0.004 ? [{ label: "− Other pre-tax", value: fmtFull(Math.max(0, e.preTaxDeductions - fsaTotal(e.fsaDeductions ?? {}) - mandatoryPensionPreTax(e.payrollDetail))), mono: true }] : []),
              ...(e.healthcareDeduction > 0 ? [{ label: "− Healthcare", value: fmtFull(e.healthcareDeduction), mono: true }] : []),
              { label: "Expected bank deposit", value: fmtFull(Math.max(0, e.netAmount ?? 0)), mono: true },
              ...(Number(e.payrollDetail?.employerDb) > 0 ? [{ label: "Employer pension funding", value: fmtFull(Number(e.payrollDetail?.employerDb)), mono: true }] : []),
              ...(fsaTotal(e.fsaDeductions ?? {}) > 0 ? [{ label: "FSA lowers net pay by", value: fmtFull(fsaTotal(e.fsaDeductions ?? {})), mono: true }] : []),
              ...((e.employerRetirementContribution || 0) > 0 || (e.type === "paycheck" && isW2CompanyType(e.streamCompanyType) && plannerEmployerInput(override?.action === "modify" ? override : streams.find((s) => s.id === e.streamId)) !== "")
                ? [{ label: isW2CompanyType(e.streamCompanyType) ? e.employerMatchEstimated ? "Employer match · Estimated" : "Employer match · Manual" : "Employer retirement", value: fmtFull(e.employerRetirementContribution || 0), mono: true }] : []),
            ],
          },
        ];

        const primaryActions = (
          <>
            {!isConverted && !isMatched && !isSkipped && (
              <Button variant="outline" size="sm" className="justify-start" onClick={() => { setDetailEntry(null); openConvert(e); }}>
                <CheckCircle2 className="h-4 w-4 mr-2" /> Convert to ledger
              </Button>
            )}
            {!isConverted && !isMatched && canCopyPaycheck(e) && (
              <Button variant="outline" size="sm" className="justify-start" onClick={() => { const t = e; setDetailEntry(null); openCopy(t); }}>
                <Copy className="h-4 w-4 mr-2" /> Copy Paycheck
              </Button>
            )}
            {(isConverted || isMatched) && (
              <Button variant="outline" size="sm" className="justify-start" onClick={() => { setDetailEntry(null); navigate(viewDestination); }}>
                <ExternalLink className="h-4 w-4 mr-2" /> Open in {viewLabel}
              </Button>
            )}
            {isSkipped ? (
              <Button variant="outline" size="sm" className="justify-start" onClick={() => { setDetailEntry(null); handleRestore(e); }}>
                <RotateCcw className="h-4 w-4 mr-2" /> Restore
              </Button>
            ) : !isConverted && e.date >= getTodayLocalDateString() && (
              <Button variant="outline" size="sm" className="justify-start text-destructive" onClick={() => { setDetailEntry(null); handleSkip(e); }}>
                <X className="h-4 w-4 mr-2" /> Skip
              </Button>
            )}
          </>
        );

        return (
          <TransactionDetailSheet
            open={!!detailEntry}
            onOpenChange={(o) => { if (!o) setDetailEntry(null); }}
            header={{
              title: e.label,
              date: formatDate(e.date),
              amount: e.grossAmount,
              amountTone: isSkipped ? "neutral" : "income",
              badges: [{ label: statusLabel, tone: statusTone }],
            }}
            sections={sections}
            detailsLabel="Income details"
            primaryActions={primaryActions}
            onEdit={() => { const t = e; setDetailEntry(null); openOverrideEdit(t); }}
            hideDelete
          />
        );
      })()}
    </div>
  );
}

function CompanyAccordion({
  streams,
  onEdit,
  onDelete,
  expired,
  yearGrossByStream,
  planYear,
}: {
  streams: ProjectedIncomeStream[];
  onEdit: (s: ProjectedIncomeStream) => void;
  onDelete: (id: string) => void;
  expired?: boolean;
  /** streamId → gross of that schedule's dated paychecks in the selected year. */
  yearGrossByStream: Record<string, number>;
  planYear: number;
}) {
  const { companies: savedCompanies } = useCompanies();
  const companies = useMemo(() => companiesForTaxYear(savedCompanies, planYear), [savedCompanies, planYear]);

  // Resolve a stream's effective W-2 ownership subtype from the linked
  // company's saved employee_role (Settings = source of truth), mirroring
  // Paychecks and W-4 behavior. Non-W-2 subtypes are returned unchanged.
  const resolveStreamSubtype = (s: ProjectedIncomeStream): string => {
    const stored = s.ui_income_subtype || "";
    const isW2 = stored === "w2_user" || stored === "w2_partner";
    if (!isW2) return stored;
    const norm = (s.company || "").trim().toLowerCase();
    const company =
      (s.source_id ? companies.find((c) => c.id === s.source_id) : null) ||
      companies.find((c) => c.name.trim().toLowerCase() === norm);
    const role = company?.employeeRole;
    if (role === "spouse") return "w2_partner";
    if (role === "primary") return "w2_user";
    return stored;
  };

  const grouped = useMemo(() => {
    const map = new Map<string, ProjectedIncomeStream[]>();
    for (const s of streams) {
      const key = s.company || "Unnamed";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(s);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [streams]);

  // Next pay date on the schedule's own cadence — the same rule the Planner
  // and the scheduled conversion use (a Jan 31 monthly schedule pays Feb 28).
  const nextExpectedDate = (s: ProjectedIncomeStream): Date | null => {
    const next = firstPayDateOnOrAfter(s, getTodayLocalDateString());
    return next ? parseISO(next) : null;
  };

  return (
    <Accordion type="multiple" className="space-y-2">
      {grouped.map(([company, companyStreams]) => {
        // The selected year's actual dated paychecks for this company.
        const annualTotal = companyStreams.reduce((sum, s) => sum + (yearGrossByStream[s.id] || 0), 0);
        const monthlyTotal = annualTotal / 12;

        return (
          <AccordionItem
            key={company}
            value={company}
            className={`rounded-lg border border-border ${expired ? "opacity-60" : ""}`}
          >
            <AccordionTrigger className="px-4 py-3 hover:no-underline">
              <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4 w-full pr-4">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-foreground truncate">{company}</span>
                  <Badge variant="secondary" className="text-xs shrink-0">
                    {companyStreams.length} {companyStreams.length === 1 ? "stream" : "streams"}
                  </Badge>
                </div>
                <div className="flex items-center gap-3 text-xs text-muted-foreground sm:ml-auto shrink-0">
                  <span>Avg/mo: <span className="font-medium text-foreground">{fmt(monthlyTotal)}</span></span>
                  <span>{planYear}: <span className="font-medium text-foreground">{fmt(annualTotal)}</span></span>
                </div>
              </div>
            </AccordionTrigger>
            <AccordionContent className="px-4 pb-4">
              <div className="space-y-2 pt-2">
                {companyStreams.map((s) => {
                  const nextDate = nextExpectedDate(s);
                  const effectiveSubtype = resolveStreamSubtype(s);
                  const subtype = subtypeMeta(effectiveSubtype);
                  return (
                    <div
                      key={s.id}
                      className="rounded-md border border-border/60 bg-muted/20 p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <p className="font-medium text-sm text-foreground">
                            {subtype?.label || effectiveSubtype || "Income"}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            <span>{PAY_FREQUENCIES.find((f) => f.value === s.pay_frequency)?.label || s.pay_frequency}</span>
                            <span className="text-success font-medium">{fmtFull(s.paycheck_amount)}</span>
                            {nextDate && (
                              <span>Next: {formatDate(nextDate)}</span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Badge variant={s.is_active ? "default" : "secondary"} className="text-xs">
                            {s.is_active ? "Active" : "Paused"}
                          </Badge>
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-1">
                        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => onEdit(s)}>
                          <Pencil className="h-3 w-3" />
                        </Button>
                        <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" title="Stop future income" aria-label="Stop future income" onClick={() => onDelete(s.id)}>
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </AccordionContent>
          </AccordionItem>
        );
      })}
    </Accordion>
  );
}

function SummaryCard({
  icon,
  label,
  value,
  sublabel,
  highlight,
  hero,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sublabel?: string;
  highlight?: boolean;
  hero?: boolean;
}) {
  return (
    <Card className={highlight ? "border-primary/20 bg-primary/5" : ""}>
      <CardContent className={`space-y-1 ${hero ? "pt-6 pb-6" : "pt-4 pb-4"}`}>
        <div className="flex items-center gap-2 text-muted-foreground">
          {icon}
          <span className={`font-medium uppercase tracking-wider ${hero ? "text-sm" : "text-xs"}`}>{label}</span>
        </div>
        <p className={`font-bold ${hero ? "text-4xl" : "text-2xl"} ${highlight ? "text-primary" : "text-foreground"}`}>
          {value}
        </p>
        {sublabel && (
          <p className="text-xs text-muted-foreground">{sublabel}</p>
        )}
      </CardContent>
    </Card>
  );
}

