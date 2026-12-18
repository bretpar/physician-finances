import { useFinancialYear } from "@/lib/financialYearStore";
import { isInTaxYear } from "@/lib/taxYearScope";
import { resolvePaycheckFieldVisibility } from "@/lib/paycheckFieldVisibility";
import { paycheckFormulaForCompany, plannerEmployerNotes, resolvePaycheckEmployerAmount, type EmployerAmountMode } from "@/lib/employerMatchPaycheck";
import { FSA_COLUMN, FSA_KINDS, FSA_LABELS, refreshFsaDefaults, fsaTotal, readFsaConfigs, type FsaKind } from "@/lib/fsaDeductions";
import { useState, useMemo, useEffect } from "react";
import type { CoverageStatus } from "@/lib/catchUpRecommendation";

import { Plus, Pencil, Trash2, Wallet, ChevronDown, ChevronRight, Paperclip, Link2, Info, X } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InfoTooltip } from "@/components/ui/tooltip";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { MoreHorizontal, TrendingUp, TrendingDown, Minus } from "lucide-react";
import { LedgerRow, MonthHeader, groupByMonth, type LedgerRowBadge } from "@/components/LedgerRow";
import { txTone } from "@/lib/transactionTones";
import { TransactionAttachments, MobileAttachmentViewer, SiblingReceiptsList } from "@/components/TransactionAttachments";
import { useIncomeMatchGroups, useCreateIncomeMatchGroup, useUnlinkIncomeMatchGroupItem, useMarkIncomeReviewed, isImportedCashIncomeRow, isReleasedIncomeDeposit, useClassifyReleasedIncomeDeposit } from "@/hooks/useIncomeMatching";
import { usePersonalReconciliations, useRawDepositMeta, buildPersonalReconciliation, unresolvedDiscrepancies } from "@/hooks/useDepositReconciliation";
import DepositReconciliationCard, { DepositDiscrepancyAlert, ReleasedDepositNotice } from "@/components/DepositReconciliationCard";
import { fromCents, RECONCILIATION_STATUS_LABEL } from "@/lib/depositReconciliation";
import { IncomeLinkModal } from "@/components/IncomeLinkModal";
import { DepositAllocationModal, OpenAllocationAlert } from "@/components/DepositAllocationModal";
import { PlannerPlaidMatchSuggestions } from "@/components/PlannerPlaidMatchSuggestions";
import { CheckCircle2, Unlink } from "lucide-react";
import { useAttachmentCounts, useUploadAttachments } from "@/hooks/useAttachments";
import { DateField } from "@/components/DateField";
import { usePersonalIncomeEntries, useAddPersonalIncome, useUpdatePersonalIncome, useDeletePersonalIncome, type PersonalIncomeEntry } from "@/hooks/usePersonalIncome";
import { usePlannerConversionsFull, useProjectedStreams, useStreamOverrides } from "@/hooks/useProjectedIncome";
import { useNavigate, useLocation } from "react-router-dom";
import { dedupeYtdPersonalMirrors } from "@/lib/ytdCatchupLedger";
import { useRepairYtdCatchupMirrors } from "@/hooks/useYtdCatchup";
import { useWithholdingRecommendation } from "@/hooks/useWithholdingRecommendation";
import { resolveReserveTargetEntry, nextReserveAmount } from "@/lib/reserveTargetEntry";
import { useIncomeRecommendation, recommendationSnapshotFields } from "@/hooks/useIncomeRecommendation";
import { taxYearOfDate, currentTaxYear } from "@/lib/taxYearContext";
import UnclassifiedPaymentsNote from "@/components/tax/UnclassifiedPaymentsNote";
import { formatDate, formatDateShort, formatMonthYear, getTodayLocalDateString } from "@/lib/localDate";
import { SimpleTaxReminderModal } from "@/components/SimpleTaxReminderModal";
import { isPersonalIncomeReportable } from "@/lib/personalIncomeReportability";
import { isProvisionalPayroll } from "@/lib/payrollConfirmation";
import UnconfirmedPayrollNote from "@/components/tax/UnconfirmedPayrollNote";
import ConfirmPayrollDetailsDialog from "@/components/ConfirmPayrollDetailsDialog";
import { RecommendedSetAsideInfo } from "@/components/RecommendedSetAsideInfo";
import { SourceEmployerCombobox, persistNewSourceIfRequested } from "@/components/SourceEmployerCombobox";
import { useCreateIncomeSource, type SourceKind } from "@/hooks/useIncomeSources";
import { useCompanies } from "@/contexts/CompanyContext";
import { normalizeFilingType,
  resolveEmployerPaycheckReduction, type ToggleKey } from "@/lib/filingTypes";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { filterIncomeTypeOptions, isIncomeEntryTypeDisabled } from "@/lib/householdIncomeProfile";

import { TotalFederalTaxField } from "@/components/TotalFederalTaxField";
import { TransactionDetailSheet, type DetailSection, type SummaryRow } from "@/components/TransactionDetailSheet";
import {
  describeDepositVariance,
  resolveIncomeTaxStatus,
  shortTypeChip,
} from "@/lib/transactionDetailPresentation";
import { isW2FilingType } from "@/lib/filingTypes";
import { getTotalFederalPaid, getCanonicalTotalFederalPayrollTaxes, getFederalIncomeTaxWithheld } from "@/lib/federalWithholding";
import { postTaxTotal, readPayrollDetail } from "@/lib/payrollDetail";
import RetirementFundingSelect from "@/components/RetirementFundingSelect";
import { resolveFormFunding, resolveRetirementFundingDefaults } from "@/lib/paymentCashTreatment";
import type { EmployeeRetirementFunding, EmployerRetirementFunding } from "@/lib/payrollDetail";
import { buildPaycheckMoneyPayload, hydratePaycheckClassified, paycheckCalculatedNet, paycheckTraditionalRetirement, type PaycheckMoneyContext } from "@/lib/personalPaycheckPayload";
import { calculatePaycheckProfileSavings } from "@/lib/paycheckProfileSavings";
import { buildReminderComparison } from "@/lib/incomeRecommendationSurface";
import { buildPersonalPreviewInput, buildPersonalSaveInput, recommendationDisplayCents } from "@/lib/personalIncomeRecommendationAdapters";
import { getSelectedWithholdingProfileRate, type SavingsRateResult } from "@/lib/savingsRateSelection";
import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useCanonicalWithholding } from "@/hooks/useCanonicalWithholding";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";
import { useW4Calculation } from "@/hooks/useW4Calculation";
import { resolveW2PaycheckGuide } from "@/lib/w2PaycheckRecMethod";
import { reviewPaymentsPath } from "@/lib/reviewPaymentsLink";
import { normalizeEmployerName } from "@/components/tax/W4PaycheckAdjustmentCard";

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

const num = (v: string) => parseFloat(v) || 0;

const INCOME_TYPES = [
  { value: "w2_user", label: "W2 Income (You)" },
  { value: "w2_partner", label: "W2 Income (Partner)" },
  { value: "interest", label: "Interest" },
  { value: "rental", label: "Rental Income" },
  { value: "other_income", label: "Other Income" },
  { value: "loss", label: "Loss" },
];

const VALID_UI_TYPES = new Set(INCOME_TYPES.map((t) => t.value));
const LEGACY_INVESTMENT_UI_TYPES = new Set(["short_term_gain", "long_term_gain", "dividend"]);

const TAX_CATEGORY_MAP: Record<string, string> = {
  w2_user: "ordinary",
  w2_partner: "ordinary",
  short_term_gain: "capital_gain",
  long_term_gain: "capital_gain",
  dividend: "ordinary",
  interest: "ordinary",
  rental: "passive",
  other_income: "ordinary",
  loss: "loss",
};

/**
 * Map a saved DB income_type / ui_income_subtype back to a valid Personal
 * Income UI Select value. The DB stores canonical values like "w2", "other"
 * which don't match UI options like "w2_user". The new ui_income_subtype
 * column preserves the original selection — fall back to a sensible mapping
 * for rows saved before that column existed.
 */
function hydrateIncomeType(entry: PersonalIncomeEntry): string {
  const ui = (entry as any).ui_income_subtype as string | null | undefined;
  if (ui && VALID_UI_TYPES.has(ui)) return ui;
  if (ui && LEGACY_INVESTMENT_UI_TYPES.has(ui)) return ui;
  const raw = (entry.income_type || "").toLowerCase();
  if (VALID_UI_TYPES.has(raw)) return raw;
  if (LEGACY_INVESTMENT_UI_TYPES.has(raw)) return raw;
  if (raw === "w2") return "w2_user";
  if (raw === "other") return "other_income";
  // Anything else falls through to a safe default so the Select never blanks out.
  return "other_income";
}

interface FormState {
  date: string;
  title: string;
  income_type: string;
  gross_amount: string;
  net_received: string;
  cost_basis: string;
  realized_gain_loss: string;
  federal_withholding: string;
  state_withholding: string;
  ss_withholding: string;
  medicare_withholding: string;
  total_federal_payroll_taxes: string;
  retirement_pretax: string;
  retirement_roth: string;
  mandatory_pension: string;
  employer_db_pension: string;
  after_tax_deductions: string;
  /** Retirement funding method the user picked ("" = untouched). Cash only. */
  funding_employee: EmployeeRetirementFunding | "";
  funding_employer: EmployerRetirementFunding | "";
  deductions_pre_tax: string;
  fsa_health: string;
  fsa_dependent_care: string;
  fsa_limited_purpose: string;
  healthcare_deduction: string;
  hsa_contribution: string;
  employer_hsa_contribution: string;
  employer_retirement_contribution: string;
  source_name: string;
  source_id: string | null;
  source_save_as_new: boolean;
  source_new_kind: SourceKind | null;
  notes: string;
  additional_tax_reserve: string;
}

const emptyForm: FormState = {
  date: getTodayLocalDateString(),
  title: "",
  income_type: "w2_user",
  gross_amount: "",
  net_received: "",
  cost_basis: "",
  realized_gain_loss: "",
  federal_withholding: "",
  state_withholding: "",
  ss_withholding: "",
  medicare_withholding: "",
  total_federal_payroll_taxes: "",
  retirement_pretax: "",
  retirement_roth: "",
  mandatory_pension: "",
  employer_db_pension: "",
  after_tax_deductions: "",
  funding_employee: "",
  funding_employer: "",
  deductions_pre_tax: "",
  fsa_health: "",
  fsa_dependent_care: "",
  fsa_limited_purpose: "",
  healthcare_deduction: "",
  hsa_contribution: "",
  employer_hsa_contribution: "",
  employer_retirement_contribution: "",
  source_name: "",
  source_id: null,
  source_save_as_new: false,
  source_new_kind: null,
  notes: "",
  additional_tax_reserve: "",
};

const isW2Type = (t: string) => t === "w2_user" || t === "w2_partner";

/**
 * Override W-2 ledger row ownership (w2_user / w2_partner) from the saved
 * company employee_role (Settings is the source of truth). MFJ users who
 * change a W-2 employer to Spouse in Settings expect ledger and W-4 rows
 * to reflect that everywhere — not the (potentially stale) ui_income_subtype
 * stored when the paycheck was first entered.
 */
function applyCompanyRoleOverride(
  uiType: string,
  entry: { source_id?: string | null; company?: string | null },
  companies: Array<{ id: string; name: string; companyType: string; employeeRole: "primary" | "spouse" | null }>,
): string {
  if (uiType !== "w2_user" && uiType !== "w2_partner") return uiType;
  let role: "primary" | "spouse" | null | undefined;
  if (entry.source_id) {
    const c = companies.find((c) => c.id === entry.source_id);
    role = c?.employeeRole ?? null;
  }
  if (!role && entry.company) {
    const norm = entry.company.trim().toLowerCase();
    const c = companies.find(
      (c) => c.name.trim().toLowerCase() === norm && (c.companyType === "w2" || c.companyType === "scorp_w2"),
    );
    role = c?.employeeRole ?? null;
  }
  if (role === "spouse") return "w2_partner";
  if (role === "primary") return "w2_user";
  return uiType;
}
const isStockType = (t: string) => t === "short_term_gain" || t === "long_term_gain";

const STATUS_ICON = { ahead: TrendingUp, on_track: Minus, behind: TrendingDown, unavailable: Minus };
const STATUS_LABEL = { ahead: "Ahead", on_track: "On Track", behind: "Behind", unavailable: "Not calculated" };

const fsaFormTotal = (f: Pick<FormState, "fsa_health" | "fsa_dependent_care" | "fsa_limited_purpose">) =>
  fsaTotal({ health: Number(f.fsa_health) || 0, dependent_care: Number(f.fsa_dependent_care) || 0, limited_purpose: Number(f.fsa_limited_purpose) || 0 });

export default function PersonalIncome() {
  // Idempotent repair: restore any YTD catch-up rows whose ledger mirror
  // was lost to a previous timeout. Safe no-op when everything is intact.
  useRepairYtdCatchupMirrors();
  const { data: rawEntriesUnsafe = [], isLoading } = usePersonalIncomeEntries();
  const { companies } = useCompanies();
  const [filterReview, setFilterReview] = useState<"all" | "needs_review">("all");
  const [confirmPayrollEntry, setConfirmPayrollEntry] = useState<PersonalIncomeEntry | null>(null);
  const [filterPlanner, setFilterPlanner] = useState<"all" | "from_planner">("all");
  // CANONICAL: defensive dedupe so a transient sync hiccup or replication lag
  // can never render two semantic income events for the same YTD catch-up.
  const rawEntries = useMemo<PersonalIncomeEntry[]>(
    () => dedupeYtdPersonalMirrors(rawEntriesUnsafe as unknown as Array<PersonalIncomeEntry & { linked_ytd_catchup_id?: string | null; created_at?: string | null }>) as unknown as PersonalIncomeEntry[],
    [rawEntriesUnsafe],
  );
  // The ledger and its header totals show the shared selected financial year.
  const { year: selectedYear, position: yearPosition } = useFinancialYear();
  const entries = useMemo(() => {
    return rawEntries.filter((e: any) => {
      if (!isInTaxYear(e.income_date, selectedYear)) return false;
      if (filterReview === "needs_review" && !e.needs_review) return false;
      if (filterPlanner === "from_planner" && e.origin_type !== "planner_converted") return false;
      return true;
    });
  }, [rawEntries, filterReview, filterPlanner, selectedYear]);
  const otherYearEntryCount = useMemo(
    () => rawEntries.filter((e: any) => !isInTaxYear(e.income_date, selectedYear)).length,
    [rawEntries, selectedYear],
  );
  const fromPlannerCount = useMemo(
    () => rawEntries.filter((e: any) => e.origin_type === "planner_converted").length,
    [rawEntries],
  );
  const addMutation = useAddPersonalIncome();
  const navigate = useNavigate();
  const { data: plannerConversionsFull } = usePlannerConversionsFull();
  const { data: projectedStreams } = useProjectedStreams();
  const { data: streamOverrides } = useStreamOverrides();
  const plannerConversionsById = useMemo(() => {
    const map = new Map<string, NonNullable<typeof plannerConversionsFull>[number]>();
    for (const c of plannerConversionsFull || []) map.set(c.id, c);
    return map;
  }, [plannerConversionsFull]);
  const streamById = useMemo(() => {
    const map = new Map<string, NonNullable<typeof projectedStreams>[number]>();
    for (const s of projectedStreams || []) map.set(s.id, s);
    return map;
  }, [projectedStreams]);
  const overrideByStreamDate = useMemo(() => {
    const map = new Map<string, NonNullable<typeof streamOverrides>[number]>();
    for (const o of streamOverrides || []) {
      map.set(`${o.stream_id}:${o.override_date}`, o);
      if (o.new_date) map.set(`${o.stream_id}:${o.new_date}`, o);
    }
    return map;
  }, [streamOverrides]);
  const updateMutation = useUpdatePersonalIncome();
  const deleteMutation = useDeletePersonalIncome();
  const createSource = useCreateIncomeSource();
  const { data: attachmentCounts } = useAttachmentCounts();
  const { data: taxSettings } = useTaxSettings();
  // Advanced dynamic reserve/withholding recommendations are Premium; basic
  // recorded withholding and tax amounts stay Free.
  const { can: canFeatureAccess } = useFeatureAccess();
  const canAdvancedSavings = canFeatureAccess("advancedWithholdingGuide");
  const needsReviewCount = useMemo(
    () => rawEntries.filter((e: any) => e.needs_review).length,
    [rawEntries],
  );
  const stateIncomeTaxEnabled = !!taxSettings?.stateIncomeTaxEnabled;

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Reopened edit prices the paycheck WITHOUT its saved copy (same context as save).
  // Canonical identity of the edited record: a linked bank/Planner paycheck is
  // identified by its linked transaction; a direct entry by its own ID.
  const editingExcludeId = useMemo(() => {
    if (!editingId) return null;
    const row = rawEntries.find((e: any) => e.id === editingId) as any;
    return (row?.linked_transaction_id as string | null | undefined) || editingId;
  }, [editingId, rawEntries]);
  // A paycheck is priced from the tax year of its OWN date, not the year the
  // page header shows — the same paycheck always gets the same recommendation.
  const entryTaxYear = taxYearOfDate(form.date) ?? currentTaxYear();
  const { actualEstimate, currentPaceEstimate, forecastEstimate, isLoading: pageEstimateLoading, inputsFailed: pageEstimateFailed, retryInputs: retryPageEstimate } = useTaxEstimate({ taxYear: entryTaxYear });
  const previewRec = useWithholdingRecommendation({ excludeTransactionId: editingExcludeId, taxYear: entryTaxYear });
  const saveRec = useIncomeRecommendation({ excludeTransactionId: editingExcludeId, taxYear: entryTaxYear });
  const getWithholdingRec = previewRec.getRecommendation;
  const getIncomeRec = saveRec.getRecommendation;
  // One readiness for the whole paycheck guide: nothing while any saved input
  // is still loading, the retry state when a request failed.
  const estimateUnavailable = pageEstimateFailed || previewRec.status === "unavailable";
  const estimateLoading = !estimateUnavailable && (pageEstimateLoading || previewRec.status === "calculating");
  const retryEstimate = () => { retryPageEstimate(); previewRec.retry(); };
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [showSourceError, setShowSourceError] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<File[]>([]);
  const [mobileViewerEntryId, setMobileViewerEntryId] = useState<string | null>(null);
  const [detailEntry, setDetailEntry] = useState<PersonalIncomeEntry | null>(null);
  // Deep link from the Dashboard "Payday detected" card: open the specific entry.
  const focusLocation = useLocation();
  const focusIncomeId = (focusLocation.state as any)?.focusIncomeId as string | undefined;
  const [focusHandled, setFocusHandled] = useState<string | null>(null);
  useEffect(() => {
    if (!focusIncomeId || focusHandled === focusIncomeId) return;
    const match = rawEntries.find((e: any) => e.id === focusIncomeId);
    if (!match) return;
    setFocusHandled(focusIncomeId);
    setDetailEntry(match as PersonalIncomeEntry);
    navigate(focusLocation.pathname + focusLocation.search, { replace: true, state: null });
  }, [focusIncomeId, focusHandled, rawEntries]);
  const [taxesWithheldOpen, setTaxesWithheldOpen] = useState(false);
  const uploadAttachments = useUploadAttachments();

  // ─── Mobile multi-select / linking ───
  const { data: incomeMatchGroups } = useIncomeMatchGroups();
  const createIncomeMatchGroup = useCreateIncomeMatchGroup();
  const unlinkIncomeMatchItem = useUnlinkIncomeMatchGroupItem();
  const markReviewed = useMarkIncomeReviewed();
  const [linkModalEntry, setLinkModalEntry] = useState<PersonalIncomeEntry | null>(null);
  // Bank reconciliation of linked paychecks (expected net vs. linked deposits).
  const classifyReleasedDeposit = useClassifyReleasedIncomeDeposit();
  const { byCanonical: depositReconByEntry, acceptances: depositAcceptances, allocations: depositAllocations, treatmentOf: cashTreatmentOf } = usePersonalReconciliations();
  // Combined payment: one bank deposit split across several paychecks.
  const [allocationDeposit, setAllocationDeposit] = useState<PersonalIncomeEntry | null>(null);
  const openAllocationFor = (depositEntryId: string) => {
    const found = depositAllocations.find((a) => a.depositEntry.id === depositEntryId);
    if (found) { setDetailEntry(null); setTimeout(() => setAllocationDeposit(found.depositEntry as PersonalIncomeEntry), 0); }
  };
  const depositDiscrepancies = useMemo(() => unresolvedDiscrepancies(depositReconByEntry), [depositReconByEntry]);
  const detailOwnDepositIds = useMemo(
    () => ((detailEntry as any)?.linked_transaction_id ? [(detailEntry as any).linked_transaction_id as string] : []),
    [detailEntry],
  );
  const { data: detailOwnDepositMeta } = useRawDepositMeta(detailOwnDepositIds);

  // Map: entry.id -> { groupId, partnerCount }
  const linkedEntryMap = useMemo(() => {
    const m = new Map<string, { groupId: string; count: number }>();
    if (!incomeMatchGroups) return m;
    for (const [groupId, items] of incomeMatchGroups.entries()) {
      for (const it of items) m.set(it.entry.id, { groupId, count: items.length });
    }
    return m;
  }, [incomeMatchGroups]);
  const [mobileSelectionMode, setMobileSelectionMode] = useState(false);
  const [mobileSelectedOrder, setMobileSelectedOrder] = useState<string[]>([]);
  const exitMobileSelection = () => {
    setMobileSelectionMode(false);
    setMobileSelectedOrder([]);
  };
  const toggleMobileSelect = (id: string) => {
    setMobileSelectedOrder((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };
  const enterMobileSelectionWith = (id: string) => {
    setMobileSelectionMode(true);
    setMobileSelectedOrder((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  // Per-transaction tax-savings reminder state
  const [showRecommendation, setShowRecommendation] = useState(false);
  const [savedEntryId, setSavedEntryId] = useState<string | null>(null);
  const [savedEntryTitle, setSavedEntryTitle] = useState("");
  const [savedEntryAt, setSavedEntryAt] = useState<string | null>(null);
  const [savedEntryMode, setSavedEntryMode] = useState<"create" | "update" | null>(null);
  const [reminderRecommended, setReminderRecommended] = useState(0);
  const [reminderActualSaved, setReminderActualSaved] = useState(0);
  const [reminderStatus, setReminderStatus] = useState<CoverageStatus | undefined>(undefined);


  const isEditing = !!editingId;
  const [fsaDirty, setFsaDirty] = useState<Partial<Record<FsaKind, boolean>>>({});
  const setField = (key: keyof FormState, value: string) => {
    const kind = FSA_KINDS.find((k) => FSA_COLUMN[k] === key);
    if (kind) setFsaDirty((prev) => ({ ...prev, [kind]: true }));
    setForm((prev) => ({ ...prev, [key]: value }));
  };
  useEffect(() => {
    if (isEditing || !showForm) return;
    const company = companies.find((c) => c.id === form.source_id);
    setForm((prev) => refreshFsaDefaults(prev, isW2Type(prev.income_type) ? readFsaConfigs(company?.advancedFieldVisibility) : {}, prev.date, fsaDirty, false));
  }, [form.source_id, form.date, form.income_type, companies, fsaDirty, isEditing, showForm]);

  // Employer match: "auto" follows the company's saved formula for new
  // paychecks; typing an amount (or opening a saved paycheck) switches to
  // "manual" so an entered/recorded amount is never overwritten.
  const [employerMode, setEmployerMode] = useState<EmployerAmountMode>("manual");
  const employerFormula = useMemo(
    () => paycheckFormulaForCompany(form.source_id ? companies.find((c) => c.id === form.source_id) : null),
    [form.source_id, companies],
  );

  /**
   * Resolve which advanced fields to render. Driven by the selected company's
   * Settings → Advanced tax settings toggles. When no company is linked
   * (e.g. non-W2 personal entries don't show the source picker), fall back to
   * the filing-type defaults derived from the UI income type.
   */
  // One shared resolver (also used by the Planner editors): every field
  // follows its own employer setting.
  const fieldVisibility = useMemo(() => {
    const company = form.source_id ? companies.find((c) => c.id === form.source_id) : undefined;
    // Map UI income type → filing type. W-2 personal income → "w2" filing type.
    const filingType = normalizeFilingType(isW2Type(form.income_type) ? "w2" : form.income_type);
    return resolvePaycheckFieldVisibility({ filingType, advancedFieldVisibility: company?.advancedFieldVisibility });
  }, [companies, form.source_id, form.income_type]);
  const visibleFields: Record<ToggleKey, boolean> = fieldVisibility.fields;

  const showField = (key: ToggleKey) => fieldVisibility.show(key);

  // Presentation only: the form always holds the traditional and the Roth
  // amount apart, so switching employers never changes either amount.
  const rothVisible = showField("roth_retirement");

  // Automatic mode holds only an unconfirmed estimate for the SELECTED
  // employer: it is recalculated, or cleared when that employer has no
  // formula. Amounts the user entered (manual mode) are never touched.
  useEffect(() => {
    if (employerMode !== "auto") return;
    setForm((prev) => {
      const employeeDeferral = num(prev.retirement_pretax) + num(prev.retirement_roth);
      const next = resolvePaycheckEmployerAmount({ mode: "auto", current: prev.employer_retirement_contribution, formula: employerFormula, gross: num(prev.gross_amount), employeeDeferral });
      return next === prev.employer_retirement_contribution ? prev : { ...prev, employer_retirement_contribution: next };
    });
  }, [employerMode, employerFormula, form.gross_amount, form.retirement_pretax, form.retirement_roth]);

  // Employer contribution fields are opt-in per company. A field the
  // employer's Settings hide stays hidden even with a saved amount or a match
  // formula; its amount is kept and still counts.
  const showEmployerRetirement = showField("employer_retirement_contribution");
  const acceptingEmployerEstimate = isW2Type(form.income_type) && employerMode === "auto" && !!employerFormula && num(form.employer_retirement_contribution) > 0;
  const showEmployerHsa =
    showField("employer_hsa_contribution");

  // Per-company cash-flow treatment of employer contributions (default OFF).
  // Classification stays employer-side; this only affects Estimated Net.
  const employerReducesPaycheck = useMemo(() => {
    const company = form.source_id
      ? companies.find((c) => c.id === form.source_id)
      : undefined;
    const filingType = normalizeFilingType(
      isW2Type(form.income_type) ? "w2" : form.income_type,
    );
    return resolveEmployerPaycheckReduction(filingType, company?.advancedFieldVisibility);
  }, [companies, form.source_id, form.income_type]);

  // The saved row being edited: its detail tag and employee retirement total
  // are the base the classified fields are saved over.
  const [savedMoney, setSavedMoney] = useState<{ notes: string | null; retirement: number }>({ notes: null, retirement: 0 });
  // Company funding defaults apply to a NEW paycheck only; a saved one keeps its own methods.
  const fundingDefaults = useMemo(() => {
    if (editingId) return null;
    const company = form.source_id ? companies.find((c) => c.id === form.source_id) : undefined;
    return resolveRetirementFundingDefaults(normalizeFilingType(isW2Type(form.income_type) ? "w2" : form.income_type), company?.advancedFieldVisibility as any);
  }, [editingId, companies, form.source_id, form.income_type]);
  const moneyCtx = useMemo<PaycheckMoneyContext>(() => ({
    stateIncomeTaxEnabled,
    employerReduces: employerReducesPaycheck,
    savedNotes: savedMoney.notes,
    savedRetirement: savedMoney.retirement,
    fundingDefaults,
  }), [stateIncomeTaxEnabled, employerReducesPaycheck, savedMoney, fundingDefaults]);
  /** Funding methods the form shows (picked, else saved, else default / legacy behaviour). */
  const fundingView = resolveFormFunding({
    chosen: { employee: form.funding_employee, employer: form.funding_employer },
    saved: readPayrollDetail(savedMoney.notes).fund, defaults: fundingDefaults, employerReduces: employerReducesPaycheck.retirement,
  }).effective;
  /** Change a funding method; a Net Received still equal to the estimate follows it, a typed amount is kept. */
  const setFunding = (patch: Partial<Pick<FormState, "funding_employee" | "funding_employer">>) => setForm((f) => {
    const next = { ...f, ...patch };
    const followsEstimate = f.net_received !== "" && Math.abs(num(f.net_received) - paycheckCalculatedNet(f, moneyCtx)) < 0.005;
    return followsEstimate ? { ...next, net_received: String(paycheckCalculatedNet(next, moneyCtx)) } : next;
  });
  // Traditional elective deferrals only: Roth and after-tax pension money
  // never lower taxable wages or the paycheck recommendation.
  const traditionalRetirement = useMemo(() => paycheckTraditionalRetirement(form, moneyCtx), [form, moneyCtx]);
  const recommendationForm = useMemo(() => ({ ...form, retirement_pretax: String(traditionalRetirement) }), [form, traditionalRetirement]);

  // CANONICAL withholding total — sourced from the unified tax engine so this
  // matches Tax Overview and the Withholding Guide exactly. Do NOT re-aggregate
  // federal_withholding / taxes_withheld here. See src/lib/canonicalWithholding.ts.
  const canonicalWithholding = useCanonicalWithholding("PersonalIncome");

  // Summary stats. The "Taxes Withheld" card is derived from the SAME visible/
  // active canonical Personal Income entries shown in the ledger — NOT from
  // useCanonicalWithholding() which spans personal+business+projected and
  // caused page-level drift ($1,869 vs $1,262) with the W-2 breakdown.
  const totals = useMemo(() => {
    // Exclude shadow rows (unlinked imported Plaid cash-confirmation) from
    // aggregate totals so they don't double-count against the canonical
    // planner/manual paycheck. They remain visible in the ledger below.
    // YTD catch-up mirror rows carry include_in_tax_estimate=false (so the tax
    // engine doesn't double-count the catch-up entry), but they ARE real income
    // shown in this ledger — they must be counted in the header totals.
    // Unconfirmed Planner estimates are listed below but are not recorded
    // actuals: they stay out of these totals until their payroll is confirmed.
    const reportableEntries = entries.filter(
      (e) =>
        (isPersonalIncomeReportable(e as any) && !isProvisionalPayroll(e as any)) ||
        (e as any).entry_kind === "ytd_catchup",
    );

    const stats = reportableEntries.reduce(
      (acc, e) => {
        const amt = Number(e.gross_amount);
        const isW2 = isW2Type(hydrateIncomeType(e));
        // Canonical federal payroll total (handles taxes_withheld precedence;
        // avoids double-counting split federal/ss/medicare fields).
        const rowFedTotal = isW2 ? getTotalFederalPaid(e) : 0;
        const rowStateW = isW2 ? Number(e.state_withholding || 0) : 0;
        return {
          totalIncome: acc.totalIncome + (e.income_type === "loss" ? -Math.abs(amt) : amt),
          w2Income: acc.w2Income + (isW2 ? amt : 0),
          capitalGains: acc.capitalGains + (isStockType(hydrateIncomeType(e)) ? amt : 0),
          passiveIncome: acc.passiveIncome + (hydrateIncomeType(e) === "rental" ? amt : 0),
          w2FederalWH: acc.w2FederalWH + (isW2 ? Number(e.federal_withholding || 0) : 0),
          w2SsWH: acc.w2SsWH + (isW2 ? Number(e.ss_withholding || 0) : 0),
          w2MedicareWH: acc.w2MedicareWH + (isW2 ? Number(e.medicare_withholding || 0) : 0),
          w2FedTotal: acc.w2FedTotal + rowFedTotal,
          w2StateWH: acc.w2StateWH + rowStateW,
        };
      },
      { totalIncome: 0, w2Income: 0, capitalGains: 0, passiveIncome: 0, w2FederalWH: 0, w2SsWH: 0, w2MedicareWH: 0, w2FedTotal: 0, w2StateWH: 0 }
    );
    return {
      ...stats,
      w2PayrollTaxTotal: stats.w2FederalWH + stats.w2SsWH + stats.w2MedicareWH,
      totalWithheld: stateIncomeTaxEnabled
        ? stats.w2FedTotal + stats.w2StateWH
        : stats.w2FedTotal,
    };
  }, [entries, stateIncomeTaxEnabled]);


  // Annual W-4 planning context. When the user's W-2 recommendation method is
  // "annual_w4", the W-2 share of the canonical annual liability is funded via
  // Step 4(c) extra withholding — Personal Income must NOT also ask for a
  // separate savings amount for the same dollars.
  const w4 = useW4Calculation();

  // Base withholding recommendation for Modal 1
  const grossAmount = num(form.gross_amount);

  /**
   * Catch-up dollars may only be assigned to FUTURE savings opportunities.
   * A paycheck dated in the past is already history — loading it with a
   * quarterly deficit produces a recommendation the user can never act on.
   */
  const entryIsFutureOpportunity = useMemo(() => {
    const d = form.date;
    if (!d) return true;
    return d >= getTodayLocalDateString();
  }, [form.date]);

  const baseRecommendation = useMemo(() => {
    if (grossAmount <= 0) return null;
    return getWithholdingRec({
      ...buildPersonalPreviewInput(recommendationForm, {
        totalFederalPayrollTaxes: getCanonicalTotalFederalPayrollTaxes({
          total_federal_payroll_taxes: form.total_federal_payroll_taxes,
          federal_withholding: num(form.federal_withholding),
          ss_withholding: num(form.ss_withholding),
          medicare_withholding: num(form.medicare_withholding),
        }),
        stateIncomeTaxEnabled,
        isFutureOpportunity: entryIsFutureOpportunity,
      }),
      // The edited row is excluded from the estimate, so it is not "already included".
      alreadyIncludedInEstimate: false,
    });
  }, [grossAmount, form.income_type, form.total_federal_payroll_taxes, form.federal_withholding, form.ss_withholding, form.medicare_withholding, form.state_withholding, traditionalRetirement, form.deductions_pre_tax, form.fsa_health, form.fsa_dependent_care, form.fsa_limited_purpose, form.healthcare_deduction, form.hsa_contribution, stateIncomeTaxEnabled, getWithholdingRec, isEditing, entryIsFutureOpportunity]);

  // ── Per-paycheck profile-based savings guide ────────────────────────────
  // Simple paycheck-only calculation: uses the user's selected tax profile
  // effective rate (NOT annual remaining tax / quarterly catch-up). Lives in
  // calculatePaycheckProfileSavings so the math stays consistent and isolated
  // from the annual recommendation engine in useWithholdingRecommendation.
  const paycheckSavings = useMemo(() => {
    if (grossAmount <= 0 || !taxSettings) return null;
    // No guidance from inputs that are still loading or failed to load.
    if (estimateLoading || estimateUnavailable) return null;

    // 1. Rate for this paycheck comes from the CANONICAL annual allocation
    //    (federal ordinary + personal state share of the household liability),
    //    not from the all-inclusive household ETR — that blended rate carried
    //    SE tax and business state tax into W-2 paychecks. Flat mode still uses
    //    the user's manual rate.
    const selectedProfile = getSelectedWithholdingProfileRate({
      taxSettings,
      actualEstimate,
      currentPaceEstimate,
      forecastEstimate,
    });
    const method = selectedProfile.methodUsed;
    const effectiveRate =
      method === "flat_estimate"
        ? selectedProfile.federalProfileRate
        : (baseRecommendation?.rateBreakdown?.rate ?? 0);


    // 2. Eligible pre-tax deductions for this paycheck.
    const eligibleDeductions =
      traditionalRetirement +
      num(form.deductions_pre_tax) + fsaFormTotal(form) +
      num(form.healthcare_deduction) +
      num(form.hsa_contribution);

    // 3. Canonical Total Federal Payroll Taxes (no double-count of splits).
    const totalFederalPayrollTaxes = getCanonicalTotalFederalPayrollTaxes({
      total_federal_payroll_taxes: form.total_federal_payroll_taxes,
      federal_withholding: num(form.federal_withholding),
      ss_withholding: num(form.ss_withholding),
      medicare_withholding: num(form.medicare_withholding),
    });

    const result = calculatePaycheckProfileSavings({
      grossPaycheckIncome: grossAmount,
      eligiblePreTaxDeductions: eligibleDeductions,
      selectedProfileEffectiveTaxRate: effectiveRate,
      totalFederalPayrollTaxes,
      // Only federal INCOME TAX may reduce the recommendation. Employee
      // SS/Medicare are reported separately as "already handled".
      // Read through the canonical helper so the split `federal_withholding`
      // field wins whenever the breakdown is in use. Deriving this as
      // `total - (ss + medicare)` used to leak a stale aggregate total into
      // the credit (clearing Medicare changed the recommendation even though
      // FICA is never a credit).
      federalIncomeTaxWithheld: getFederalIncomeTaxWithheld({
        taxes_withheld: totalFederalPayrollTaxes,
        federal_withholding: num(form.federal_withholding),
        ss_withholding: num(form.ss_withholding),
        medicare_withholding: num(form.medicare_withholding),
      }),
      socialSecurityAndMedicareWithheld:
        num(form.ss_withholding) + num(form.medicare_withholding),
      stateWithholdingIfEnabled: stateIncomeTaxEnabled ? num(form.state_withholding) : 0,
      stateTaxIncludedInTarget: stateIncomeTaxEnabled,
      // Cap the state credit at this paycheck's state tax so excess state
      // withholding never reduces the federal savings need. Flat mode has no
      // state split, so its legacy behavior is kept.
      stateTaxTargetForPaycheck:
        method === "flat_estimate"
          ? 0 // flat rate is federal-only: no state component to credit
          : baseRecommendation?.target
            ? baseRecommendation.target.personalStateTax + baseRecommendation.target.businessStateTax
            : undefined,
      // Prospective catch-up so a user who is behind can actually recover.
      // Prospective ONLY: historical paychecks never carry catch-up.
      // W-2 paycheck targets NEVER receive catch-up (see isW2PaycheckTarget).
      catchUpAmount: entryIsFutureOpportunity
        ? (baseRecommendation?.catchUpApplied ?? 0)
        : 0,
      // Dynamic mode: use the canonical event target (cent-exact, no rounded-rate re-derivation).
      canonicalPaycheckTaxTarget:
        method === "flat_estimate" ? undefined : baseRecommendation?.eventTaxTarget,
      isW2PaycheckTarget: isW2Type(form.income_type),
      // Live form value — the paycheck guide updates immediately when the
      // user types in the Additional Tax Reserve field for this entry.
      // This reserve applies ONLY to this entry and is not actual withholding.
      additionalTaxReserveForThisEntry: num(form.additional_tax_reserve),
    });

    const methodLabel = selectedProfile.label;

    const rateBreakdown: SavingsRateResult = {
      rate: effectiveRate,
      components: {
        federal: effectiveRate,
        employeeSocialSecurity: 0,
        employeeMedicare: 0,
        selfEmployment: 0,
        seSocialSecurity: 0,
        seMedicare: 0,
        seAdditionalMedicare: 0,
        seSocialSecurityCapped: false,
        personalState: 0,
        businessState: 0,
      },
      method,
      baseRateSource: method === "flat_estimate" ? "manualEffectiveTaxRate" : "effectiveRate",
      label: methodLabel,
    };

    return { ...result, methodLabel, rateBreakdown };
  }, [
    grossAmount,
    form.income_type,
    traditionalRetirement,
    form.healthcare_deduction,
    form.deductions_pre_tax,
    form.fsa_health, form.fsa_dependent_care, form.fsa_limited_purpose,
    form.hsa_contribution,
    form.federal_withholding,
    form.ss_withholding,
    form.medicare_withholding,
    form.total_federal_payroll_taxes,
    form.state_withholding,
    form.additional_tax_reserve,
    stateIncomeTaxEnabled,
    baseRecommendation,
    taxSettings,
    actualEstimate,
    currentPaceEstimate,
    forecastEstimate,
    entryIsFutureOpportunity,
    estimateLoading,
    estimateUnavailable,
  ]);

  /**
   * W-2 delivery mechanism for this source's share of the canonical annual
   * liability: annual W-4 Step 4(c) extra withholding, or per-paycheck savings.
   * Never both — that would fund the same tax twice.
   */
  const selectedEmployerName = useMemo(() => {
    const c = form.source_id ? companies.find((x) => x.id === form.source_id) : undefined;
    return c ? (c.nickname?.trim() || c.name?.trim() || "") : "";
  }, [form.source_id, companies]);
  const w2Guide = useMemo(() => resolveW2PaycheckGuide({
    method: taxSettings?.w2PaycheckRecMethod ?? "annual_w4",
    isW2: isW2Type(form.income_type),
    status: w4.status,
    signedAnnualGap: w4.signedAnnualGap ?? 0,
    excludedUnclassifiedPayments: w4.excludedUnclassifiedPayments,
    employerName: form.source_name || "",
    // A saved employer is identified by its linked id (the name field is empty then).
    employerCompanyId: form.source_id || null,
    employerCompanyName: selectedEmployerName,
    allocations: (w4.allocations ?? []) as any[],
    rows: (w4.effectiveRows ?? []) as any[],
    normalize: normalizeEmployerName,
  }), [form.income_type, form.source_name, form.source_id, selectedEmployerName, taxSettings?.w2PaycheckRecMethod, w4.status, w4.allocations, w4.effectiveRows, w4.signedAnnualGap, w4.excludedUnclassifiedPayments]);
  // Guidance is withheld until every saved input has loaded successfully.
  const guidanceBlocked = estimateLoading || estimateUnavailable;




  function openAdd() {
    setForm(emptyForm);
    setSavedMoney({ notes: null, retirement: 0 });
    setFsaDirty({});
    setEmployerMode("auto");
    setEditingId(null);
    setShowSourceError(false);
    setAdvancedOpen(false);
    setPendingAttachments([]);
    setShowForm(true);
  }

  function openEdit(entry: PersonalIncomeEntry) {
    if ((entry as any).linked_ytd_catchup_id) {
      // Use sonner directly so we don't need to wire navigate here.
      import("sonner").then(({ toast }) => {
        toast.info("This is a YTD Catch-Up Entry. Edit it from Income → YTD Catch-Up section.");
      });
      return;
    }
    const uiType = hydrateIncomeType(entry);
    setSavedMoney({ notes: entry.notes ?? null, retirement: Number(entry.retirement_401k) || 0 });
    setForm({
      // Saved funding methods come from the paycheck's own notes; "" = not changed in this edit.
      funding_employee: "",
      funding_employer: "",
      date: entry.income_date,
      title: entry.name,
      income_type: uiType,
      gross_amount: String(entry.gross_amount),
      net_received: (entry as any).deposited_amount != null ? String((entry as any).deposited_amount) : "",
      cost_basis: entry.cost_basis != null ? String(entry.cost_basis) : "",
      realized_gain_loss: entry.realized_gain_loss != null ? String(entry.realized_gain_loss) : "",
      federal_withholding: String(entry.federal_withholding),
      state_withholding: String(entry.state_withholding),
      ss_withholding: String((entry as any).ss_withholding || 0),
      medicare_withholding: String((entry as any).medicare_withholding || 0),
      // Canonical Total Federal Payroll Taxes (shared wrapper handles
      // taxes_withheld → split-fields fallback for legacy rows).
      total_federal_payroll_taxes: String(getCanonicalTotalFederalPayrollTaxes(entry as any)),
      ...hydratePaycheckClassified({ retirement_401k: entry.retirement_401k, notes: plannerEmployerNotes(entry.notes || "") }),
      deductions_pre_tax: String(Math.max(0, Math.round((Number(entry.pre_tax_deductions) - fsaTotal({ health: Number((entry as any).fsa_health) || 0, dependent_care: Number((entry as any).fsa_dependent_care) || 0, limited_purpose: Number((entry as any).fsa_limited_purpose) || 0 })) * 100) / 100)),
      fsa_health: String((entry as any).fsa_health || 0),
      fsa_dependent_care: String((entry as any).fsa_dependent_care || 0),
      fsa_limited_purpose: String((entry as any).fsa_limited_purpose || 0),
      healthcare_deduction: String((entry as any).healthcare_deduction || 0),
      hsa_contribution: String((entry as any).hsa_contribution || 0),
      employer_hsa_contribution: String((entry as any).employer_hsa_contribution || 0),
      employer_retirement_contribution: String((entry as any).employer_retirement_contribution || 0),
      source_name: entry.company,
      source_id: (entry as any).source_id ?? null,
      source_save_as_new: false,
      source_new_kind: null,
      additional_tax_reserve: String((entry as any).additional_tax_reserve || 0),
    });
    setEditingId(entry.id);
    setEmployerMode("manual");
    setShowSourceError(false);
    setAdvancedOpen(false);
    setPendingAttachments([]);
    setShowForm(true);
  }

  function buildPayload() {
    // Canonical "Total Federal Payroll Taxes" — federal income tax + SS + Medicare.
    // (Auto-summed from breakdown when present in the input.)
    const totalFederal = num(form.total_federal_payroll_taxes);
    // One shared calculation for every money column: a blank Net Received
    // saves exactly the net the form previews; a typed amount (zero included)
    // is kept. Saving an actual paycheck explicitly accepts the displayed
    // employer amount; use existing manual provenance, including intentional zero.
    const money = buildPaycheckMoneyPayload(
      { ...form, notes: isW2Type(form.income_type) ? plannerEmployerNotes(form.notes, "manual") : form.notes },
      moneyCtx,
    );

    // Compute the base tax estimate for the record using the canonical total.
    const rec = getIncomeRec(
      buildPersonalSaveInput(recommendationForm, {
        totalFederalPayrollTaxes: totalFederal,
        stateIncomeTaxEnabled,
        isFutureOpportunity: entryIsFutureOpportunity,
      }),
    );

    return {
      payload: {
        name: form.title,
        income_date: form.date,
        income_type: form.income_type,
        ui_income_subtype: form.income_type,
        company: form.source_name,
        source_id: form.source_id,
        source_bucket: "personal" as const,
        tax_category: TAX_CATEGORY_MAP[form.income_type] || "ordinary",
        ...money,
        cost_basis: isStockType(form.income_type) ? num(form.cost_basis) : null,
        realized_gain_loss: isStockType(form.income_type) ? num(form.realized_gain_loss) : null,
        // CANONICAL: taxes_withheld = total federal payroll taxes
        // (federal income tax + Social Security + Medicare); federal_withholding
        // is the income tax COMPONENT only. Read via getTotalFederalPaid().
        is_actual: true,
        include_in_tax_estimate: true,
        include_in_cash_flow: false,
        status: "received",
        additional_tax_reserve: num(form.additional_tax_reserve),
        // Records that failed to load never overwrite a saved recommendation with zeros.
        ...recommendationSnapshotFields(rec, { keepSaved: !!editingId && saveRec.status !== "ready", unavailable: saveRec.status !== "ready" }),
      },
      recommendation: rec,
    };
  }

  /** Validates the Source/Employer assignment. Returns true if OK. */
  function validateSource(): boolean {
    // Source/Employer is only required for W2 income types.
    if (!isW2Type(form.income_type)) return true;
    if (form.source_id) return true;
    if (form.source_name.trim()) {
      if (form.source_save_as_new && !form.source_new_kind) return false;
      return true;
    }
    return false;
  }

  async function saveForm() {
    if (!form.title.trim() || !form.date || num(form.gross_amount) <= 0) return;
    if (!validateSource()) {
      setShowSourceError(true);
      return;
    }
    setShowSourceError(false);

    let payloadSourceId = form.source_id;
    // Only persist a new company/source when the user explicitly opted-in via
    // the "Save this employer/source for future use" checkbox. Manual "Other"
    // entries without the checkbox are stored on the income row only.
    if (!payloadSourceId && form.source_save_as_new && form.source_name.trim()) {
      try {
        const newId = await persistNewSourceIfRequested(
          {
            otherName: form.source_name,
            saveAsNew: form.source_save_as_new,
            newSourceKind: form.source_new_kind,
          },
          createSource.mutateAsync,
        );
        payloadSourceId = newId;
      } catch {
        return;
      }
    }

    const { payload, recommendation } = buildPayload();
    // Resolve company name: when a source is linked, the combobox clears
    // source_name, so we must look up the linked company's name. Falls back
    // to the manually-entered "Other" name for unlinked entries.
    const linkedCompany = payloadSourceId
      ? companies.find((c) => c.id === payloadSourceId)
      : undefined;
    const resolvedCompanyName =
      linkedCompany?.nickname?.trim() ||
      linkedCompany?.name?.trim() ||
      form.source_name.trim();
    const finalPayload = {
      ...payload,
      company: resolvedCompanyName,
      source_id: payloadSourceId,
    };
    const showModal2 = !isEditing;

    if (isEditing) {
      const editId = editingId!;
      updateMutation.mutate({ id: editId, ...finalPayload } as any, {
        onSuccess: () => {
          // Explicit success signal for automated audits — the ledger refetch
          // has already completed (see useUpdatePersonalIncome.onSuccess).
          setSavedEntryId(editId);
          setSavedEntryTitle(form.title);
          setSavedEntryAt(new Date().toISOString());
          setSavedEntryMode("update");
          setShowForm(false);
          setEditingId(null);
        },
      });
    } else {
      addMutation.mutate(finalPayload as any, {
        onSuccess: (result) => {
          const newId = (result as { id?: string } | null)?.id || null;
          if (newId && pendingAttachments.length > 0) {
            uploadAttachments.mutate({
              transactionId: newId,
              companyId: payloadSourceId || null,
              files: pendingAttachments,
            });
          }
          setPendingAttachments([]);
          setShowForm(false);
          // Explicit success signal — newId is guaranteed and the ledger has
          // already been refetched (see useAddPersonalIncome.onSuccess).
          setSavedEntryId(newId);
          setSavedEntryTitle(form.title);
          setSavedEntryAt(new Date().toISOString());
          setSavedEntryMode("create");
          if (showModal2 && recommendation) {
            // Per-transaction reminder: compare amount saved on THIS entry
            // against the per-transaction recommended savings (baseTaxEstimate).
            // Canonical event outputs only — no page-level tax arithmetic.
            const { recommended, saved: actualSaved } = buildReminderComparison(
              { ...recommendation, isFutureOpportunity: entryIsFutureOpportunity },
              { additionalTaxReserve: num(form.additional_tax_reserve) },
            );
            // Only nudge when meaningfully behind (< 90% of recommended).
            if (canAdvancedSavings && recommended > 0 && actualSaved < recommended * 0.9) {
              setReminderRecommended(recommended);
              setReminderActualSaved(actualSaved);
              setReminderStatus(recommendation.coverageStatus);
              setShowRecommendation(true);
            }

          }
        },
      });
    }
  }

  function applyRecommendation() {
    const additional = Math.max(0, reminderRecommended - reminderActualSaved);
    if (additional > 0) {
      // Persist against the entry that was JUST saved (not merely the newest
      // row) so the reserve lands on the right paycheck and immediately counts
      // toward Saved in the quarterly tracker.
      const latestEntry = resolveReserveTargetEntry(entries as any[], savedEntryId);
      if (latestEntry) {
        updateMutation.mutate({
          id: latestEntry.id,
          additional_tax_reserve: nextReserveAmount(
            (latestEntry as any).additional_tax_reserve,
            additional,
          ),
        } as any);
      }
    }
    setShowRecommendation(false);
  }

  function confirmDelete() {
    if (!deleteId) return;
    deleteMutation.mutate(deleteId);
    setDeleteId(null);
  }

  if (isLoading) {
    return <div className="flex items-center justify-center py-20 text-muted-foreground">Loading…</div>;
  }

  // Detect a strict W-2-only household — drives copy on this page so users
  // who never opted into 1099/K-1/S-corp/business income don't see business
  // language. Mixed-income users retain the original copy and full inputs.
  const streams = taxSettings?.householdIncomeStreams;
  const isW2OnlyHousehold = !!(
    streams &&
    (streams.w2Income || streams.spouseW2Income || streams.additionalW2Job) &&
    !streams.business1099Income &&
    !streams.k1PartnershipIncome &&
    !streams.sCorpIncome
  );

  return (
    <div
      className="space-y-4 max-w-4xl mx-auto"
      data-testid="personal-income-page"
      data-household-type={isW2OnlyHousehold ? "w2_only" : "mixed"}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Wallet className="h-5 w-5 text-primary" />
          <div>
            <h1 className="text-xl font-semibold text-foreground">
              {isW2OnlyHousehold ? "W-2 Paychecks" : "Personal Income"}
            </h1>
            <p className="text-xs text-muted-foreground" data-testid="personal-income-subtitle">
              {isW2OnlyHousehold
                ? "Your W-2 paychecks and payroll withholding"
                : "Actual non-business income affecting your taxes"}
            </p>
          </div>
        </div>
        <Button data-testid="add-paycheck-button" size="sm" onClick={openAdd} className="gap-1.5">
          <Plus className="h-3.5 w-3.5" /> {isW2OnlyHousehold ? "Add Paycheck" : "Add"}
        </Button>
      </div>

      {/* Primary focus: Total Personal Income hero card */}
      <div className="rounded-xl border border-border bg-card px-4 py-3 sm:p-8 text-center shadow-sm">
        <p className="text-[11px] sm:text-sm font-medium text-muted-foreground uppercase tracking-wide">
          {isW2OnlyHousehold ? "Total W-2 Income" : "Total Personal Income"}
        </p>
        <p className="mt-0.5 sm:mt-3 text-2xl sm:text-5xl font-bold tracking-tight text-foreground leading-tight">
          {fmt(totals.totalIncome)}
        </p>
      </div>

      {/* W2 + Taxes Withheld row — compact on mobile */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg border border-border bg-card px-3 py-2 sm:p-4">
          <p className="text-[10px] sm:text-xs font-medium text-muted-foreground uppercase tracking-wide mb-0.5 truncate">W2 Income</p>
          <p className="text-sm sm:text-xl font-bold text-card-foreground truncate">{fmt(totals.w2Income)}</p>
        </div>
        <Popover open={taxesWithheldOpen} onOpenChange={setTaxesWithheldOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="rounded-lg border border-border bg-card px-3 py-2 sm:p-4 text-left w-full"
              aria-label="Taxes Withheld breakdown"
            >
              <div className="flex items-center justify-between gap-1 mb-0.5">
                <p className="text-[10px] sm:text-xs font-medium text-muted-foreground uppercase tracking-wide truncate">
                  Taxes Withheld
                </p>
                {totals.w2PayrollTaxTotal > 0 && (
                  <Info className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-muted-foreground shrink-0" aria-hidden="true" />
                )}
              </div>
              <p className="text-sm sm:text-xl font-bold text-emerald-600 dark:text-emerald-400 truncate">{fmt(totals.totalWithheld)}</p>
            </button>
          </PopoverTrigger>
          {totals.w2PayrollTaxTotal > 0 && (
            <PopoverContent
              side="bottom"
              align="center"
              sideOffset={6}
              className="w-[18rem] sm:w-80 p-0"
            >
              <div className="p-3 sm:p-4">
                <div className="flex items-start justify-between gap-2 mb-3">
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                    W-2 Taxes Withheld
                  </p>
                  <button
                    type="button"
                    onClick={() => setTaxesWithheldOpen(false)}
                    className="rounded p-1 hover:bg-muted -mr-1 -mt-1"
                    aria-label="Close breakdown"
                  >
                    <X className="h-3.5 w-3.5 text-muted-foreground" />
                  </button>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">Federal Income Tax</span>
                    <span
                      className="text-sm font-semibold text-card-foreground"
                      data-testid="w2-federal-withheld"
                    >
                      {fmt(totals.w2FederalWH)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">Social Security</span>
                    <span
                      className="text-sm font-semibold text-card-foreground"
                      data-testid="w2-ss-withheld"
                    >
                      {fmt(totals.w2SsWH)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">Medicare</span>
                    <span
                      className="text-sm font-semibold text-card-foreground"
                      data-testid="w2-medicare-withheld"
                    >
                      {fmt(totals.w2MedicareWH)}
                    </span>
                  </div>
                </div>
                <p className="mt-3 text-xs text-muted-foreground leading-snug border-t border-border pt-2">
                  Quarterly estimated tax recommendations only use federal income tax withholding as a payment credit.
                </p>
              </div>
            </PopoverContent>
          )}
        </Popover>
      </div>


      <UnconfirmedPayrollNote entries={rawEntries as any[]} className="mb-3" />
      <DepositDiscrepancyAlert
        records={depositDiscrepancies}
        onOpen={(rec) => {
          const target = rawEntries.find((x) => x.id === rec.canonicalId);
          if (target) setDetailEntry(target as PersonalIncomeEntry);
        }}
      />

      <OpenAllocationAlert
        allocations={depositAllocations}
        onOpen={(a) => setAllocationDeposit(a.depositEntry as PersonalIncomeEntry)}
      />

      <PlannerPlaidMatchSuggestions
        entries={rawEntries}
        linkedEntryIds={new Set(linkedEntryMap.keys())}
      />

      {/* Filters */}
      {(fromPlannerCount > 0 || needsReviewCount > 0 || filterReview !== "all" || filterPlanner !== "all") && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={filterReview === "needs_review" ? "default" : "outline"}
            size="sm"
            className="h-8 text-xs gap-1.5"
            onClick={() => setFilterReview(filterReview === "needs_review" ? "all" : "needs_review")}
          >
            Needs Review
          </Button>
          {fromPlannerCount > 0 && (
            <Button
              variant={filterPlanner === "from_planner" ? "default" : "outline"}
              size="sm"
              className="h-8 text-xs gap-1.5"
              onClick={() => setFilterPlanner(filterPlanner === "from_planner" ? "all" : "from_planner")}
            >
              From Planner ({fromPlannerCount})
            </Button>
          )}
          {(filterReview !== "all" || filterPlanner !== "all") && (
            <Button variant="ghost" size="sm" className="h-8 text-xs px-2" onClick={() => { setFilterReview("all"); setFilterPlanner("all"); }}>
              Clear
            </Button>
          )}
        </div>
      )}

      {/* Entries table */}
      {/* Explicit post-save success marker for automated audits. Hidden from
          users but stable in the DOM. The presence of `data-entry-id` (with
          the new row already present in the ledger) confirms that the save
          flow completed AND the ledger refetch settled. */}
      {savedEntryId && (
        <div
          data-testid="paycheck-save-success"
          data-entry-id={savedEntryId}
          data-entry-title={savedEntryTitle}
          data-entry-mode={savedEntryMode ?? ""}
          data-saved-at={savedEntryAt ?? ""}
          data-ledger-count={entries.length}
          className="sr-only"
          aria-hidden="true"
        />
      )}

      <p data-testid="income-year-scope" className="text-xs text-muted-foreground">
        Showing {selectedYear}{yearPosition === "past" ? " · past year, recorded actuals" : yearPosition === "future" ? " · future year" : ""}.
        {otherYearEntryCount > 0 ? ` ${otherYearEntryCount} entr${otherYearEntryCount === 1 ? "y" : "ies"} in other years — change the year at the top to see them.` : ""}
      </p>
      <div data-testid="paychecks-ledger" data-ledger-count={entries.length} className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="hidden sm:grid sm:grid-cols-[90px_1fr_100px_100px_120px_80px_40px] gap-2 px-4 py-2.5 border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground uppercase tracking-wide">
          <span>Date</span>
          <span>Description</span>
          <span>Type</span>
          <span className="text-right">Amount</span>
          <span className="text-right">Withheld</span>
          <span className="text-right">Reserve</span>
          <span></span>
        </div>

        {/* Desktop rows */}
        <div className="hidden sm:block divide-y divide-border">
          {entries.map((entry) => {
            const uiType = applyCompanyRoleOverride(hydrateIncomeType(entry), entry as any, companies);
            const typeLabel = INCOME_TYPES.find((t) => t.value === uiType)?.label || uiType;
            const isLoss = uiType === "loss";
            const reserve = Number((entry as any).additional_tax_reserve || 0);
            const status = ((entry as any).recommendation_status || "on_track") as keyof typeof STATUS_ICON;
            const StIcon = STATUS_ICON[status] || Minus;
            return (
              <div
                key={entry.id}
                data-testid="paycheck-row"
                data-paycheck-id={entry.id}
                data-company-id={entry.source_id ?? ""}
                data-employer={entry.company ?? ""}
                data-income-type={entry.income_type}
                data-ui-income-subtype={uiType}
                data-gross={Number(entry.gross_amount) || 0}
                className="grid grid-cols-[90px_1fr_100px_100px_120px_80px_40px] gap-2 px-4 py-3 hover:bg-muted/30 transition-colors items-center cursor-pointer"
                onClick={() => setDetailEntry(entry)}
              >
                <span className="text-sm text-muted-foreground tabular-nums">
                  {formatDateShort(entry.income_date)}
                </span>
                <div className="min-w-0">
                  <span className="text-sm font-medium text-foreground truncate block flex items-center gap-1.5 flex-wrap">
                    {entry.name}
                    {(entry as any).linked_ytd_catchup_id && (
                      <span className="inline-flex items-center text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-primary/15 text-primary">
                        YTD
                      </span>
                    )}
                    {linkedEntryMap.has(entry.id) && (
                      <span className="inline-flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                        <Link2 className="h-2.5 w-2.5" /> {depositReconByEntry.has(entry.id) ? RECONCILIATION_STATUS_LABEL[depositReconByEntry.get(entry.id)!.reconciliation.status] : "Linked"}
                      </span>
                    )}
                    {(entry as any).needs_review && !linkedEntryMap.has(entry.id) && (
                      <span className="inline-flex items-center text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-400">
                        Needs Review
                      </span>
                    )}
                    {!(entry as any).needs_review && (entry as any).reviewed_at && (entry as any).origin_type === "planner_converted" && !linkedEntryMap.has(entry.id) && (
                      <span className="inline-flex items-center text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">
                        Reviewed
                      </span>
                    )}
                  </span>
                  {entry.company && <span className="text-xs text-muted-foreground">{entry.company}</span>}
                  {(entry as any).linked_ytd_catchup_id && (
                    <span className="text-[10px] text-primary block">
                      Setup income through {formatMonthYear(entry.income_date)}
                    </span>
                  )}
                  {(entry as any).origin_type === "planner_converted" && (
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 block">From Income Planner</span>
                  )}
                </div>
                <span className={`inline-flex w-fit text-[10px] font-medium px-2 py-0.5 rounded-full ${
                  isLoss ? txTone("transfer").pill : txTone("income").pill
                }`}>{typeLabel}</span>
                <span className={`text-sm font-semibold tabular-nums text-right ${isLoss ? txTone("expense").amount : txTone("income").amount}`}>
                  {isLoss ? "-" : "+"}{fmt(Math.abs(Number(entry.gross_amount)))}
                </span>
                <span className="text-sm tabular-nums text-right text-muted-foreground">
                  {(() => {
                    const withheld = getTotalFederalPaid(entry as any);
                    return withheld > 0 ? fmt(withheld) : "—";
                  })()}
                </span>
                <span className="text-sm tabular-nums text-right text-muted-foreground flex items-center justify-end gap-1">
                  {reserve > 0 ? (
                    <>
                      <StIcon className="h-3 w-3" />
                      {fmt(reserve)}
                    </>
                  ) : "—"}
                </span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground" onClick={(e) => e.stopPropagation()}>
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                    <DropdownMenuItem onClick={() => openEdit(entry)}>
                      <Pencil className="h-4 w-4 mr-2" /> Edit
                    </DropdownMenuItem>
                    {linkedEntryMap.has(entry.id) && !isImportedCashIncomeRow(entry) && (
                      <DropdownMenuItem onClick={() => setLinkModalEntry(entry)}>
                        <Link2 className="h-4 w-4 mr-2" /> Add another deposit
                      </DropdownMenuItem>
                    )}
                    {isReleasedIncomeDeposit(entry) && (
                      <DropdownMenuItem onClick={() => classifyReleasedDeposit.mutate({ id: entry.id, linked_transaction_id: (entry as any).linked_transaction_id })}>
                        <CheckCircle2 className="h-4 w-4 mr-2" /> Count as separate income
                      </DropdownMenuItem>
                    )}
                    {linkedEntryMap.has(entry.id) ? (
                      <DropdownMenuItem
                        onClick={() => {
                          const info = linkedEntryMap.get(entry.id);
                          if (info) unlinkIncomeMatchItem.mutate({ itemId: entry.id, groupId: info.groupId });
                        }}
                      >
                        <Unlink className="h-4 w-4 mr-2" /> Unlink transaction
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem onClick={() => setLinkModalEntry(entry)}>
                        <Link2 className="h-4 w-4 mr-2" /> Link to bank transaction
                      </DropdownMenuItem>
                    )}
                    {(entry as any).needs_review && (
                      isProvisionalPayroll(entry as any) ? (
                        <DropdownMenuItem onClick={() => setConfirmPayrollEntry(entry)}>
                          <CheckCircle2 className="h-4 w-4 mr-2" /> Confirm payroll details
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem onClick={() => markReviewed.mutate(entry.id)}>
                          <CheckCircle2 className="h-4 w-4 mr-2" /> Mark as reviewed
                        </DropdownMenuItem>
                      )
                    )}
                    <DropdownMenuItem
                      onClick={() => {
                        if ((entry as any).linked_ytd_catchup_id) {
                          import("sonner").then(({ toast }) => {
                            toast.info("Delete this from Income → YTD Catch-Up. That removes it from every screen.");
                          });
                          return;
                        }
                        setDeleteId(entry.id);
                      }}
                      className="text-destructive focus:text-destructive"
                    >
                      <Trash2 className="h-4 w-4 mr-2" /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            );
          })}
          {entries.length === 0 && (
            <div className="px-4 py-16 text-center text-muted-foreground text-sm">
              No personal income entries yet. Click "Add" to get started.
            </div>
          )}
        </div>

        {/* Mobile rows — grouped by month */}
        <div className="sm:hidden">
          {groupByMonth(entries, (e) => e.income_date).map((group) => (
            <div key={group.key}>
              <MonthHeader label={group.label} />
              <div className="divide-y divide-border">
                {group.items.map((entry) => {
                  const uiType = applyCompanyRoleOverride(hydrateIncomeType(entry), entry as any, companies);
                  const typeLabel =
                    INCOME_TYPES.find((t) => t.value === uiType)?.label ||
                    uiType;
                  const isLoss = uiType === "loss";
                  // Use the same canonical federal total the dashboard tracker
                  // shows so the ledger and Quarterly Tax Progress agree.
                  const withheld = getTotalFederalPaid(entry as any);
                  const reserve = Number((entry as any).additional_tax_reserve || 0);
                  const dateStr = formatDate(entry.income_date);
                  const badges: LedgerRowBadge[] = [];
                  if (linkedEntryMap.has(entry.id)) {
                    const recon = depositReconByEntry.get(entry.id)?.reconciliation;
                    badges.push({
                      label: recon ? RECONCILIATION_STATUS_LABEL[recon.status] : "Linked",
                      tone: recon && (recon.status === "partially_matched" || recon.status === "discrepancy") ? "warning" : "success",
                    });
                  } else if ((entry as any).needs_review) {
                    badges.push({ label: "Needs Review", tone: "warning" });
                  } else if ((entry as any).reviewed_at && (entry as any).origin_type === "planner_converted") {
                    badges.push({ label: "Reviewed", tone: "muted" });
                  }
                  const isMobileSelected = mobileSelectedOrder.includes(entry.id);

                  return (
                    <div
                      key={entry.id}
                      data-testid="paycheck-row"
                      data-paycheck-id={entry.id}
                      data-company-id={entry.source_id ?? ""}
                      data-employer={entry.company ?? ""}
                      data-income-type={entry.income_type}
                      data-ui-income-subtype={uiType}
                      data-gross={Number(entry.gross_amount) || 0}
                    >
                      <LedgerRow
                        kind={isLoss ? "neutral" : "income"}
                        title={entry.name || "(No payor)"}
                        subtitle={(entry as any).linked_ytd_catchup_id
                          ? `Setup income through ${formatMonthYear(entry.income_date)}`
                          : typeLabel}
                        meta={entry.company || null}
                        date={dateStr}
                        amount={Number(entry.gross_amount) || 0}
                        amountTone={isLoss ? "negative" : "positive"}
                        amountPrefix={isLoss ? "-" : "+"}
                        badges={badges}
                        selected={mobileSelectionMode ? isMobileSelected : false}
                        selectionMode={mobileSelectionMode}
                        onToggleSelect={() => toggleMobileSelect(entry.id)}
                        onLongPress={() => enterMobileSelectionWith(entry.id)}
                        onClick={() => setDetailEntry(entry)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {entries.length === 0 && (
            <div className="px-4 py-16 text-center text-muted-foreground text-sm">
              No personal income entries yet. Tap "Add" to get started.
            </div>
          )}
        </div>
      </div>

      {/* Mobile selection action bar — only visible in selection mode */}
      {mobileSelectionMode && (() => {
        const count = mobileSelectedOrder.length;
        const canLink = count >= 2;
        const helper = count === 0
          ? "Tap an entry to select it"
          : count === 1
            ? "Select one more to link"
            : `${count} entries ready to link`;
        return (
          <div className="sm:hidden fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 shadow-[0_-4px_12px_rgba(0,0,0,0.06)]">
            <div className="px-4 pt-2.5 pb-[max(env(safe-area-inset-bottom),0.75rem)] flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-foreground">{count} selected</div>
                <div className="text-[11px] text-muted-foreground truncate">{helper}</div>
              </div>
              <Button variant="ghost" size="sm" className="h-9 text-sm" onClick={exitMobileSelection}>
                Cancel
              </Button>
              <Button
                size="sm"
                className="h-9 text-sm gap-1.5"
                disabled={!canLink || createIncomeMatchGroup.isPending}
                onClick={() => {
                  if (!canLink) return;
                  createIncomeMatchGroup.mutate(
                    { entryIds: [...mobileSelectedOrder] },
                    { onSuccess: () => exitMobileSelection() },
                  );
                }}
              >
                <Link2 className="h-4 w-4" /> Link
              </Button>
            </div>
          </div>
        );
      })()}
      {mobileSelectionMode && <div className="sm:hidden h-20" aria-hidden />}

      {/* Modal 1: Add/Edit Income Entry */}
      <Dialog open={showForm} onOpenChange={(open) => { if (!open) { setShowForm(false); setEditingId(null); } }}>
        <DialogContent
          data-testid="paycheck-form-modal"
          className="p-0 gap-0 flex flex-col overflow-hidden sm:max-w-lg sm:max-h-[85vh] max-sm:!left-0 max-sm:!top-0 max-sm:!translate-x-0 max-sm:!translate-y-0 max-sm:!w-screen max-sm:!max-w-none max-sm:!h-[100dvh] max-sm:!max-h-[100dvh] max-sm:!rounded-none max-sm:border-0"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <DialogHeader className="shrink-0 border-b px-4 sm:px-6 pt-4 sm:pt-6 pb-3 sm:pb-4 pr-12" style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}>
            <DialogTitle>{isEditing ? "Edit Income Entry" : "Add Personal Income"}</DialogTitle>
            <DialogDescription className="sr-only">
              {isEditing ? "Edit details for this personal income entry." : "Add a personal income entry, including date, type, amount, and any tax withholdings."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 sm:px-6 py-4 space-y-4 min-w-0">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Date</Label>
                <DateField value={form.date} onChange={(v) => setField("date", v)} />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Income Type</Label>
                <Select value={form.income_type} onValueChange={(v) => setField("income_type", v)}>
                  <SelectTrigger data-testid="paycheck-income-type-select"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {filterIncomeTypeOptions(INCOME_TYPES, taxSettings?.householdIncomeStreams, form.income_type).map((t) => {
                      // Map W-2 user/partner to friendly primary/spouse aliases for E2E selectors.
                      const alias = t.value === "w2_user" ? "primary" : t.value === "w2_partner" ? "spouse" : t.value;
                      return (
                        <SelectItem
                          key={t.value}
                          value={t.value}
                          data-testid={`paycheck-income-type-option-${alias}`}
                          data-testid-value={`paycheck-income-type-option-${t.value}`}
                        >
                          {t.label}
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
                {isIncomeEntryTypeDisabled(taxSettings?.householdIncomeStreams, form.income_type) && (
                  <p className="text-[10px] text-muted-foreground mt-1">
                    <Badge variant="outline" className="mr-1">No longer active in profile</Badge>
                    Kept available so you can edit this existing entry.
                  </p>
                )}
              </div>
            </div>

            {isW2Type(form.income_type) && (
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">
                  Source / Employer <span className="text-destructive">*</span>
                </Label>
                <SourceEmployerCombobox
                  sourceId={form.source_id}
                  otherName={form.source_name}
                  saveAsNew={form.source_save_as_new}
                  newSourceKind={form.source_new_kind}
                  required
                  invalid={showSourceError}
                  onChange={(next) => {
                    setForm((prev) => {
                      let nextIncomeType = prev.income_type;
                      if (!isEditing && next.linkedSource) {
                        const k = next.linkedSource.source_kind;
                        if (k === "w2_employer" && !isW2Type(prev.income_type)) {
                          nextIncomeType = "w2_user";
                        }
                      }
                      return {
                        ...prev,
                        source_id: next.sourceId,
                        source_name: next.otherName,
                        source_save_as_new: next.saveAsNew,
                        source_new_kind: next.newSourceKind,
                        income_type: nextIncomeType,
                      };
                    });
                    if (showSourceError) setShowSourceError(false);
                  }}
                />
                {showSourceError && !form.source_id && !form.source_name.trim() && (
                  <p className="text-[10px] text-destructive mt-1">Pick a source or enter one under "Other".</p>
                )}
                {showSourceError && form.source_save_as_new && !form.source_new_kind && (
                  <p className="text-[10px] text-destructive mt-1">Choose a source type to save it.</p>
                )}
              </div>
            )}

            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Title / Description</Label>
              <Input data-testid="paycheck-title-input" placeholder="e.g. March Paycheck" value={form.title} onChange={(e) => setField("title", e.target.value)} />
            </div>

            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Gross Income *</Label>
              <Input data-testid="paycheck-gross-input" type="number" min="0" step="0.01" placeholder="0.00" value={form.gross_amount} onChange={(e) => setField("gross_amount", e.target.value)} />
              <p className="text-[10px] text-muted-foreground mt-1">Total income before taxes or deductions</p>
            </div>

            {/* Net Received + Estimated Net */}
            {grossAmount > 0 && (() => {
              const estNet = paycheckCalculatedNet(form, moneyCtx);
              return (
              <div className="space-y-2">
                <div>
                  <Label className="text-xs text-muted-foreground mb-1.5 block">Net Received (Optional)</Label>
                  <Input
                    data-testid="paycheck-net-input"
                    type="number" min="0" step="0.01"
                    placeholder={fmt(estNet)}
                    value={form.net_received}
                    onChange={(e) => setField("net_received", e.target.value)}
                  />
                  <p className="text-[10px] text-muted-foreground mt-1">Amount deposited into your bank account after taxes and deductions</p>
                </div>
                <p className="text-[11px] text-muted-foreground bg-muted/40 rounded px-2 py-1">
                  Estimated Net: <strong>{fmt(estNet)}</strong> based on your inputs
                </p>
              </div>
              );
            })()}


            {/* Stock-specific fields */}
            {isStockType(form.income_type) && (
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3 bg-muted/20">
                <div>
                  <Label className="text-xs text-muted-foreground mb-1.5 block">Cost Basis</Label>
                  <Input type="number" min="0" step="0.01" placeholder="0.00" value={form.cost_basis} onChange={(e) => setField("cost_basis", e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground mb-1.5 block">Realized Gain/Loss</Label>
                  <Input type="number" step="0.01" placeholder="0.00" value={form.realized_gain_loss} onChange={(e) => setField("realized_gain_loss", e.target.value)} />
                </div>
              </div>
            )}

            {/* Simplified federal payroll tax + optional state withholding */}
            {showField("federal_withholding") && (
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
            )}

            {stateIncomeTaxEnabled && showField("state_withholding") && (
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">State tax withheld</Label>
                <Input
                  data-testid="paycheck-state-withholding-input"
                  type="number" min="0" step="0.01" placeholder="0.00"
                  value={form.state_withholding}
                  onChange={(e) => setField("state_withholding", e.target.value)}
                />
              </div>
            )}

            {/* Advanced details collapsible — driven by company/filing-type toggles */}
            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <CollapsibleTrigger className="flex items-center gap-2 text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors w-full py-2">
                {advancedOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                Advanced details
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-3 pt-2">
                <div className="rounded-lg border border-border p-3 bg-muted/20 space-y-3">
                  {/* Federal/state/SS/Medicare moved out into the
                      simplified TotalFederalTaxField above. */}

                  {fieldVisibility.anyDeduction && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {showField("retirement_401k") && (
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1.5 block">{rothVisible || num(form.retirement_roth) > 0 ? "Traditional retirement contribution" : "Employee retirement contribution"}</Label>
                          <Input data-testid="paycheck-401k-input" type="number" min="0" step="0.01" placeholder="0.00" value={form.retirement_pretax} onChange={(e) => setField("retirement_pretax", e.target.value)} />
                          {!rothVisible && num(form.retirement_roth) > 0 && (
                            <p className="text-[10px] text-muted-foreground mt-1" data-testid="paycheck-hidden-roth-note">Plus {fmt(num(form.retirement_roth))} Roth on this paycheck, kept as Roth. This employer's settings hide the Roth field.</p>
                          )}
                        </div>
                      )}
                      {rothVisible && (
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1.5 flex items-center gap-1">
                            Roth retirement contribution
                            <InfoTooltip label="About Roth retirement contributions">
                              Your Roth contribution from this paycheck (Roth 401(k), 403(b), TSP or 457(b)). Lowers your take-home pay, not your taxable wages. Counts toward your yearly contribution limit.
                            </InfoTooltip>
                          </Label>
                          <Input data-testid="paycheck-roth-input" type="number" min="0" step="0.01" placeholder="0.00" value={form.retirement_roth} onChange={(e) => setField("retirement_roth", e.target.value)} />
                        </div>
                      )}
                      {num(form.retirement_pretax) + num(form.retirement_roth) > 0 && (
                        <RetirementFundingSelect side="employee" testId="paycheck-funding-employee" value={fundingView.ee}
                          onChange={(v) => setFunding({ funding_employee: v })} />
                      )}
                      {showField("mandatory_pension") && (
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1.5 flex items-center gap-1">
                            Mandatory after-tax pension
                            <InfoTooltip label="About mandatory pension contributions">
                              A required pension contribution taken after tax (for example FERS). Lowers your take-home pay only; it is not an elective retirement contribution and never lowers taxable wages.
                            </InfoTooltip>
                          </Label>
                          <Input data-testid="paycheck-pension-input" type="number" min="0" step="0.01" placeholder="0.00" value={form.mandatory_pension} onChange={(e) => setField("mandatory_pension", e.target.value)} />
                        </div>
                      )}
                      {showEmployerRetirement && (
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1.5 flex items-center gap-1">
                            Employer retirement contribution
                            <InfoTooltip label="About employer retirement contributions">
                              Employer retirement contribution (match or profit sharing) funded by the employer. Tracked separately from your own contribution.
                            </InfoTooltip>
                          </Label>
                          <Input
                            data-testid="paycheck-employer-401k-input"
                            type="number" min="0" step="0.01" placeholder="0.00"
                            value={form.employer_retirement_contribution}
                            onChange={(e) => { setEmployerMode("manual"); setField("employer_retirement_contribution", e.target.value); }}
                          />
                          {employerFormula && (
                            <p className="text-[10px] text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2" data-testid="paycheck-employer-mode">
                              <span>{employerMode === "auto" ? "Estimated — calculated from employer formula" : "Manual — entered or changed by you"}</span>
                              {employerMode === "manual" && (
                                <Button type="button" variant="link" className="h-auto p-0 text-[10px]" onClick={() => setEmployerMode("auto")}>Use estimate</Button>
                              )}
                            </p>
                          )}
                          <RetirementFundingSelect side="employer" className="mt-1.5" testId="paycheck-funding-employer" value={fundingView.er}
                            onChange={(v) => setFunding({ funding_employer: v })} />
                        </div>
                      )}
                      {showField("employer_db_pension") && (
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1.5 flex items-center gap-1">
                            Employer pension funding
                            <InfoTooltip label="About employer pension funding">
                              What your employer pays toward a defined-benefit pension. For your records only: it is not part of your pay, your take-home or your retirement account contribution room.
                            </InfoTooltip>
                          </Label>
                          <Input data-testid="paycheck-employer-db-input" type="number" min="0" step="0.01" placeholder="0.00" value={form.employer_db_pension} onChange={(e) => setField("employer_db_pension", e.target.value)} />
                          <p className="text-[10px] text-muted-foreground mt-1">Not deducted from your paycheck</p>
                        </div>
                      )}
                      {showField("healthcare_deduction") && (
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1.5 flex items-center gap-1">
                            Health Insurance
                            <InfoTooltip label="About health insurance premiums">
                              Premiums taken out of this paycheck. Whether they reduce your taxable wages depends on this company's pre-tax / post-tax setting (Settings → company → Advanced tax settings).
                            </InfoTooltip>
                          </Label>
                          <Input data-testid="paycheck-health-insurance-input" type="number" min="0" step="0.01" placeholder="0.00" value={form.healthcare_deduction} onChange={(e) => setField("healthcare_deduction", e.target.value)} />
                        </div>
                      )}
                      {showField("hsa_contribution") && (
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1.5 flex items-center gap-1">
                            Employee HSA contribution
                            <InfoTooltip label="About employee HSA contributions">
                              Your pre-tax HSA contribution deducted from this paycheck (Section 125). Reduces your W-2 wages.
                            </InfoTooltip>
                          </Label>
                          <Input
                            data-testid="paycheck-hsa-input"
                            type="number"
                            min="0"
                            step="0.01"
                            placeholder="0.00"
                            value={form.hsa_contribution}
                            onChange={(e) => setField("hsa_contribution", e.target.value)}
                          />
                        </div>
                      )}
                      {showEmployerHsa && (
                        <div>
                          <Label
                            className="text-xs text-muted-foreground mb-1.5 block"
                            title="Employer HSA contribution funded by your employer. Not part of your take-home pay. Counts toward the annual HSA limit but is not an additional deduction."
                          >
                            Employer HSA contribution
                          </Label>
                          <Input
                            data-testid="paycheck-employer-hsa-input"
                            type="number"
                            min="0"
                            step="0.01"
                            placeholder="0.00"
                            value={form.employer_hsa_contribution}
                            onChange={(e) => setField("employer_hsa_contribution", e.target.value)}
                          />
                          <p className="text-[10px] text-muted-foreground mt-1">
                            {employerReducesPaycheck.hsa
                              ? "Deducted from your paycheck based on this company's settings"
                              : "Not deducted from your paycheck"}
                          </p>
                        </div>
                      )}
                      {showField("pre_tax_deductions") && (
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1.5 flex items-center gap-1">
                            Other Pre-Tax
                            <InfoTooltip label="About other pre-tax deductions">
                              Other pre-tax payroll deductions (e.g. union dues, commuter benefits). These reduce your federal taxable wages. Social Security and Medicare are figured from the withholding amounts you enter above. Use Notes to describe what this deduction is.
                            </InfoTooltip>
                          </Label>
                          <Input data-testid="paycheck-pretax-other-input" type="number" min="0" step="0.01" placeholder="0.00" value={form.deductions_pre_tax} onChange={(e) => setField("deductions_pre_tax", e.target.value)} />
                        </div>
                      )}
                      {(() => {
                        return fieldVisibility.fsaKinds.map((k) => (
                          <div key={k}>
                            <Label className="text-xs text-muted-foreground mb-1.5 flex items-center gap-1">
                              {FSA_LABELS[k]}
                              <InfoTooltip label={`About ${FSA_LABELS[k]}`}>Pre-tax: lowers federal, Social Security and Medicare wages. Filled from this employer's FSA settings; change it for this paycheck if it differs.</InfoTooltip>
                            </Label>
                            <Input data-testid={`paycheck-${FSA_COLUMN[k]}-input`} type="number" min="0" step="0.01" placeholder="0.00" value={form[FSA_COLUMN[k]]} onChange={(e) => setField(FSA_COLUMN[k], e.target.value)} />
                          </div>
                        ));
                      })()}
                      {showField("after_tax_deductions") && (
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1.5 flex items-center gap-1">
                            Other after-tax deductions
                            <InfoTooltip label="About other after-tax deductions">
                              Deductions taken after tax (for example life insurance or union dues). Lower your take-home pay only.
                            </InfoTooltip>
                          </Label>
                          <Input data-testid="paycheck-after-tax-input" type="number" min="0" step="0.01" placeholder="0.00" value={form.after_tax_deductions} onChange={(e) => setField("after_tax_deductions", e.target.value)} />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Additional tax reserve — extra money the user is setting
                      aside for taxes for THIS specific paycheck only. Not
                      counted as actual federal/state/SS/Medicare withholding,
                      and does not spread across other paychecks. Available on
                      add and edit so the live paycheck guide reflects it. */}
                  <div>
                    <Label className="text-xs text-muted-foreground mb-1.5 block">Additional Tax Reserve</Label>
                    <Input type="number" min="0" step="0.01" placeholder="0.00" value={form.additional_tax_reserve} onChange={(e) => setField("additional_tax_reserve", e.target.value)} />
                    <p className="text-[10px] text-muted-foreground mt-1">Extra money you set aside for taxes on this paycheck. Not actual withholding.</p>
                  </div>

                  {visibleFields.notes && (
                    <div>
                      <Label className="text-xs text-muted-foreground mb-1.5 block">Notes</Label>
                      <Input placeholder="Optional — e.g. describe an uncommon deduction like &quot;Union dues&quot;" value={form.notes} onChange={(e) => setField("notes", e.target.value)} />
                    </div>
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>

            {/* Savings guidance (not the annual W-4 guide, which has its own
                safeguard) stays provisional while payments are unclassified. */}
            {grossAmount > 0 && paycheckSavings && !guidanceBlocked && !(isW2Type(form.income_type) && w2Guide) && (
              <UnclassifiedPaymentsNote amount={previewRec.unclassifiedPayments} taxYear={previewRec.unclassifiedPaymentsTaxYear} />
            )}
            {/* Per-paycheck profile-based savings guide — uses the SELECTED
                tax profile effective rate (NOT annual remaining tax). */}
            {grossAmount > 0 && (paycheckSavings || guidanceBlocked || (w2Guide && w2Guide.kind !== "single")) && (() => {
              const isW2 = isW2Type(form.income_type);
              const guideBox = "rounded-md border border-border p-3 sm:p-4 bg-background space-y-2";
              const unavailableBox = (onRetry: () => void) => (
                <div className={guideBox} role="alert" data-testid="paycheck-guide-unavailable">
                  <p className="text-sm font-semibold text-foreground">Withholding guidance isn&apos;t available right now</p>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Some of your saved records couldn&apos;t be loaded, so no amount is shown. You can still save this paycheck.
                  </p>
                  <Button type="button" variant="outline" size="sm" onClick={onRetry}>Try again</Button>
                </div>
              );
              const calculatingBox = (
                <div className={guideBox} role="status" data-testid="paycheck-guide-calculating">
                  <p className="text-xs text-muted-foreground">Calculating your withholding guidance…</p>
                </div>
              );

              // W-2 paychecks under the annual W-4 method: the same readiness
              // and unclassified-payment safeguards as the W-4 Calculator, and
              // an amount only for ONE employer — never a sum across employers.
              if (isW2 && w2Guide) {
                if (w2Guide.kind === "unavailable" || estimateUnavailable) return unavailableBox(() => { w4.retry(); retryEstimate(); });
                if (w2Guide.kind === "calculating" || estimateLoading) return calculatingBox;
                if (w2Guide.kind === "single") {
                  const w2RecDisplay = w2Guide.display;
                  return (
                    <div
                      className="rounded-md border border-border p-3 sm:p-4 bg-background space-y-3"
                      data-testid="w2-annual-w4-mode"
                      data-w4-mode={w2RecDisplay.mode}
                    >
                      <p className="text-xs font-semibold text-muted-foreground">
                        {w2RecDisplay.heading}
                      </p>
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="text-sm font-semibold text-foreground leading-snug">
                            {w2RecDisplay.primary}
                          </p>
                          <p className="text-xs text-muted-foreground leading-relaxed">
                            {w2RecDisplay.secondary}
                          </p>
                        </div>
                        {w2RecDisplay.amount != null && (
                          <div className="flex flex-col items-baseline sm:items-end gap-0.5 shrink-0">
                            <p className="text-2xl sm:text-3xl font-bold tabular-nums whitespace-nowrap text-orange-600 dark:text-orange-400">
                              {fmt(recommendationDisplayCents(w2RecDisplay.amount))}
                            </p>
                            <p className="text-[10px] sm:text-xs font-medium text-muted-foreground uppercase tracking-wide">
                              {w2RecDisplay.rightLabel}
                            </p>
                          </div>
                        )}
                      </div>
                      <Button
                        variant="link"
                        size="sm"
                        className="h-auto p-0 text-xs text-primary"
                        onClick={() => navigate("/taxes#w4-calculator")}
                      >
                        Open the W-4 Calculator →
                      </Button>
                    </div>
                  );
                }
                return (
                  <div
                    className="rounded-md border border-border p-3 sm:p-4 bg-background space-y-3"
                    data-testid="w2-annual-w4-mode"
                    data-w4-mode={w2Guide.kind}
                  >
                    <p className="text-xs font-semibold text-muted-foreground">W-4 adjustment</p>
                    {w2Guide.kind === "provisional" && (
                      <div className="space-y-2" data-testid="paycheck-guide-unclassified">
                        <p className="text-sm font-semibold text-foreground leading-snug">
                          No W-4 amount yet
                        </p>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          {fmt(Math.round(w2Guide.excludedUnclassifiedPayments))} in estimated tax payments is not marked Federal or State yet.
                          Mark each payment and the amount will appear — don&apos;t change your W-4 until then.
                        </p>
                        <Button type="button" variant="outline" size="sm" onClick={() => navigate(reviewPaymentsPath(w4.taxYear))}>
                          Review payments
                        </Button>
                      </div>
                    )}
                    {w2Guide.kind === "no_paychecks" && (
                      <div className="space-y-1" data-testid="paycheck-guide-no-paychecks">
                        <p className="text-sm font-semibold text-foreground leading-snug">No per-paycheck W-4 amount</p>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          {w2Guide.awaitingRecordPaychecks > 0
                            ? `${w2Guide.awaitingRecordPaychecks} planned ${w2Guide.awaitingRecordPaychecks === 1 ? "paycheck has" : "paychecks have"} passed ${w2Guide.awaitingRecordPaychecks === 1 ? "its" : "their"} date without being recorded${w2Guide.employer ? ` for ${w2Guide.employer}` : ""}. Record, match or remove ${w2Guide.awaitingRecordPaychecks === 1 ? "it" : "them"} in the Income Planner — no future paychecks are scheduled.`
                            : w2Guide.employer
                            ? `${w2Guide.employer} has no paychecks left this year in your plan.`
                            : "No paychecks are left this year in your plan."}
                        </p>
                      </div>
                    )}
                    {w2Guide.kind === "by_employer" && (
                      <div className="space-y-2" data-testid="paycheck-guide-by-employer">
                        <p className="text-sm font-semibold text-foreground leading-snug">
                          {w2Guide.reason === "none_selected"
                            ? "Choose an employer to see this paycheck's W-4 amount"
                            : "No W-4 amount is calculated for this employer yet"}
                        </p>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          Each amount goes on that employer&apos;s own Form W-4, Step 4(c). They are not added together.
                        </p>
                        <ul className="divide-y divide-border rounded-md border border-border">
                          {w2Guide.employers.map((emp) => (
                            <li key={emp.employer} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                              <span className="min-w-0 break-words text-foreground">{emp.employer}</span>
                              <span className="shrink-0 font-semibold tabular-nums text-foreground">
                                {fmt(emp.perPaycheck)} <span className="text-xs font-normal text-muted-foreground">per paycheck</span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto p-0 text-xs text-primary"
                      onClick={() => navigate("/taxes#w4-calculator")}
                    >
                      Open the W-4 Calculator →
                    </Button>
                  </div>
                );
              }

              if (estimateUnavailable) return unavailableBox(() => retryEstimate());
              if (estimateLoading || !paycheckSavings) return calculatingBox;

              // W-2 paychecks: show only transaction-level savings guidance.
              // Annual W-4 planning lives in the W-4 Calculator tab on Taxes.
              if (isW2) {
                // Advanced "what should I save next?" guidance is Premium.
                if (!canAdvancedSavings) {
                  return (
                    <div
                      className="rounded-md border border-border p-3 sm:p-4 bg-background space-y-1"
                      data-testid="w2-additional-tax-savings-locked"
                    >
                      <p className="text-xs font-semibold text-muted-foreground">Additional savings guidance</p>
                      <p className="text-xs text-muted-foreground">
                        Premium unlocks dynamic recommendations for how much extra to set aside from this paycheck.
                      </p>
                    </div>
                  );
                }
                const additional = recommendationDisplayCents(paycheckSavings.remainingSavingsNeeded);
                const hasAdditional = additional > 0;
                return (
                  <div
                    className="rounded-md border border-border p-3 sm:p-4 bg-background space-y-3"
                    data-testid="w2-additional-tax-savings"
                  >
                    <p className="text-xs font-semibold text-muted-foreground">
                      {hasAdditional ? "Additional Savings Recommended" : "No Additional Savings Needed"}
                    </p>

                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="text-sm text-foreground leading-snug">
                          {hasAdditional
                            ? `Based on this paycheck's federal income tax target, consider saving an additional ${fmt(additional)} from this paycheck.`
                            : "The federal income tax already withheld from this paycheck appears sufficient. No extra savings are recommended for this paycheck."}
                        </p>
                      </div>
                      {hasAdditional && (
                        <div className="flex flex-col items-baseline sm:items-end gap-0.5 shrink-0">
                          <p className="text-[10px] sm:text-xs font-medium text-muted-foreground uppercase tracking-wide">
                            Additional savings
                          </p>
                          <p className="text-2xl sm:text-3xl font-bold tabular-nums whitespace-nowrap text-orange-600 dark:text-orange-400">
                            {fmt(additional)}
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1" data-testid="w2-withholding-breakdown">
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        Federal income tax already withheld from this paycheck is included in this
                        recommendation. Social Security and Medicare are handled separately.
                      </p>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                        <span>Federal income tax</span>
                        <span className="text-right" data-testid="w2-breakdown-federal">
                          {fmt(Math.round(paycheckSavings.federalIncomeTaxCredited))}
                        </span>
                        <span>Social Security</span>
                        <span className="text-right">{fmt(Math.round(num(form.ss_withholding)))}</span>
                        <span>Medicare</span>
                        <span className="text-right">{fmt(Math.round(num(form.medicare_withholding)))}</span>
                      </div>
                    </div>

                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto p-0 text-xs text-primary"
                      onClick={() => navigate("/taxes#w4-calculator")}
                    >
                      Want your employer to withhold this automatically? Open the W-4 Calculator →
                    </Button>
                  </div>
                );
              }

              // Non-W-2 income: keep the existing per-paycheck target card.
              const reserveApplied = paycheckSavings.additionalTaxReserveApplied;
              const payrollWithheld = paycheckSavings.totalPayrollTaxesWithheld;
              const target = paycheckSavings.paycheckTaxTarget;
              const diff = paycheckSavings.withholdingDifference;
              const status = paycheckSavings.status;
              const isUnder = status === "under_withheld";
              const isOver = status === "over_withheld";
              const payrollOver = payrollWithheld > target;
              const isReserveDrivenOver = isOver && !payrollOver;
              const absAmount = Math.round(Math.abs(diff));
              const amountDisplay = `$${absAmount.toLocaleString()}`;
              const ratePct = paycheckSavings.effectiveRateUsed;
              const rateDisplay = `${ratePct.toFixed(1)}%`;

              const reserveNote =
                reserveApplied > 0
                  ? ` • Includes $${Math.round(reserveApplied).toLocaleString()} additional tax reserve (not actual withholding)`
                  : "";

              const underPrimary = isW2
                ? `Extra needed for this paycheck: ${amountDisplay}`
                : `Recommended to set aside: ${amountDisplay}`;
              const onTrackPrimary = isW2
                ? "Paycheck tax target met"
                : "Tax reserve on track";

              const primary = isOver
                ? isReserveDrivenOver
                  ? `You're ahead by ${amountDisplay} (payroll + reserve surplus)`
                  : `You're ahead by ${amountDisplay}`
                : isUnder
                ? underPrimary
                : onTrackPrimary;
              const secondary = isOver
                ? isReserveDrivenOver
                  ? `Your payroll withholding plus your additional tax reserve exceed this paycheck's tax target. Actual payroll withholding alone is not over • Based on effective tax rate of ${rateDisplay}${reserveNote}`
                  : `Payroll withholding alone exceeds this paycheck's tax target • Based on effective tax rate of ${rateDisplay}${reserveNote}`
                : isUnder
                ? isW2
                  ? `Per-paycheck target = gross × ${rateDisplay} − withholding − amount already saved${reserveNote}`
                  : `Recommended tax reserve based on effective tax rate of ${rateDisplay}${reserveNote}`
                : `Withholding matches your target • Based on effective tax rate of ${rateDisplay}${reserveNote}`;
              const rightLabel = isOver
                ? isReserveDrivenOver
                  ? "Over-withheld (payroll + reserve)"
                  : "Over-withheld (payroll)"
                : isUnder
                ? isW2 ? "Extra needed" : "Recommended reserve"
                : "On track";
              const rightColor = isOver
                ? "text-emerald-600 dark:text-emerald-400"
                : isUnder
                ? "text-orange-600 dark:text-orange-400"
                : "text-muted-foreground";

              return (
                <div
                  className="rounded-md border border-border p-3 sm:p-4 bg-background space-y-2"
                  data-testid="w2-rec-paycheck-target-mode"
                >
                  <p className="text-xs font-semibold text-muted-foreground">
                    {isW2 ? "Paycheck tax target" : "Recommended tax reserve"}
                  </p>
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="text-base sm:text-lg font-semibold text-foreground leading-snug">
                        {primary}
                      </p>
                      <p className="text-[11px] sm:text-xs text-muted-foreground leading-relaxed">
                        {secondary}
                        <RecommendedSetAsideInfo
                          rate={ratePct}
                          breakdown={paycheckSavings.rateBreakdown}
                          taxableBase={{
                            gross: grossAmount,
                            retirement401k: traditionalRetirement,
                            healthInsurance: num(form.healthcare_deduction),
                            hsa: num(form.hsa_contribution),
                            otherPreTax: num(form.deductions_pre_tax) + fsaFormTotal(form),
                          }}
                        />
                      </p>
                    </div>
                    <div className="flex sm:flex-col items-baseline sm:items-end gap-2 sm:gap-0.5 shrink-0">
                      <p className={`text-2xl sm:text-3xl font-bold tabular-nums whitespace-nowrap ${rightColor}`}>
                        {amountDisplay}
                      </p>
                      <p className={`text-[10px] sm:text-xs font-medium uppercase tracking-wide ${rightColor} opacity-80`}>
                        {rightLabel}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })()}




            {/* Attachments */}
            <TransactionAttachments
              transactionId={editingId}
              pendingFiles={editingId ? undefined : pendingAttachments}
              onPendingFilesChange={editingId ? undefined : setPendingAttachments}
            />

          </div>
          {acceptingEmployerEstimate && (
            <p className="shrink-0 px-4 sm:px-6 py-2 text-xs text-muted-foreground" data-testid="paycheck-employer-acceptance">
              Employer contribution {fmt(num(form.employer_retirement_contribution))} is estimated. Check your pay statement; saving accepts this amount as actual.
            </p>
          )}
          <div
            className="shrink-0 border-t bg-background px-4 sm:px-6 py-3 flex justify-between items-center gap-2"
            style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
          >
            {isEditing ? (
              <Button data-testid="paycheck-delete-button" variant="destructive" size="sm" onClick={() => { setDeleteId(editingId!); setShowForm(false); }}>
                <Trash2 className="h-4 w-4 mr-1" /> Delete
              </Button>
            ) : <div />}
            <div className="flex gap-2">
              <Button data-testid="paycheck-cancel-button" variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button
                data-testid="paycheck-save-button"
                onClick={saveForm}
                disabled={!form.title.trim() || !form.date || num(form.gross_amount) <= 0 || (isW2Type(form.income_type) && !form.source_id && !form.source_name.trim())}
              >
                {acceptingEmployerEstimate ? "Save & accept estimate" : isEditing ? "Save" : "Save Income"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Mobile in-ledger receipt viewer */}
      <MobileAttachmentViewer
        transactionId={mobileViewerEntryId}
        open={!!mobileViewerEntryId}
        onClose={() => setMobileViewerEntryId(null)}
      />

      {/* Link to bank transaction modal */}
      <IncomeLinkModal
        entry={linkModalEntry}
        open={!!linkModalEntry}
        onOpenChange={(open) => { if (!open) setLinkModalEntry(null); }}
        onAllocate={(d) => setTimeout(() => setAllocationDeposit(d), 0)}
      />

      {/* Combined payment: one deposit across several paychecks */}
      <ConfirmPayrollDetailsDialog
        entry={confirmPayrollEntry}
        open={!!confirmPayrollEntry}
        onOpenChange={(o) => { if (!o) setConfirmPayrollEntry(null); }}
      />
      <DepositAllocationModal
        deposit={allocationDeposit}
        open={!!allocationDeposit}
        onOpenChange={(open) => { if (!open) setAllocationDeposit(null); }}
      />

      {/* Per-transaction tax-savings reminder */}
      <SimpleTaxReminderModal
        open={canAdvancedSavings && showRecommendation}
        onClose={() => setShowRecommendation(false)}
        onApply={applyRecommendation}
        recommendedSavings={reminderRecommended}
        actualSaved={reminderActualSaved}
        entryTitle={savedEntryTitle}
        coverageStatus={reminderStatus}
      />

      {/* Delete confirmation */}
      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Income Entry</AlertDialogTitle>
            <AlertDialogDescription>This will permanently remove this income entry.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Read-only detail card */}
      {detailEntry && (() => {
        const e = detailEntry;
        const uiType = applyCompanyRoleOverride(hydrateIncomeType(e), e as any, companies);
        const typeLabel = INCOME_TYPES.find((t) => t.value === uiType)?.label || uiType;
        const isLoss = uiType === "loss";
        const gross = Number(e.gross_amount) || 0;
        const withheld = getTotalFederalPaid(e as any);
        const federalIncomeTax = Number(e.federal_withholding || 0);
        const socialSecurity = Number(e.ss_withholding || 0);
        const medicare = Number(e.medicare_withholding || 0);
        const hasPayrollTaxBreakdown = federalIncomeTax > 0 || socialSecurity > 0 || medicare > 0;
        const reserve = Number((e as any).additional_tax_reserve || 0);
        const stateW = Number(e.state_withholding || 0);
        const preTax = Number((e as any).pre_tax_deductions || 0);
        const ret401k = Number((e as any).retirement_401k || 0);
        const hsa = Number((e as any).hsa_contribution || 0);
        const healthcare = Number((e as any).healthcare_deduction || 0);
        const otherDed = Number((e as any).other_deductions || 0);
        const netExplicit = (e as any).net_amount;
        const hasExplicitNet = netExplicit != null && netExplicit !== "";
        const netReceived = hasExplicitNet
          ? Number(netExplicit) || 0
          : gross - withheld - stateW - preTax - ret401k - hsa - healthcare - otherDed - postTaxTotal(readPayrollDetail((e as any).notes));
        const isYtd = !!(e as any).linked_ytd_catchup_id;
        const fromPlanner = (e as any).origin_type === "planner_converted";
        const plannerConvId = (e as any).origin_planner_conversion_id as string | null | undefined;
        const plannerConv = plannerConvId ? plannerConversionsById.get(plannerConvId) : undefined;
        const plannerStream = plannerConv?.stream_id ? streamById.get(plannerConv.stream_id) : undefined;
        const plannerOverride =
          plannerConv?.stream_id && plannerConv?.occurrence_date
            ? overrideByStreamDate.get(`${plannerConv.stream_id}:${plannerConv.occurrence_date}`)
            : undefined;
        const plannerOccurrenceKind: "normal" | "modified" | "moved" | "skipped" | null = plannerOverride
          ? plannerOverride.action === "skip"
            ? "skipped"
            : plannerOverride.new_date && plannerOverride.new_date !== plannerOverride.override_date
              ? "moved"
              : "modified"
          : plannerConv
            ? "normal"
            : null;
        const linkedGroupId = e.id
          ? Array.from(incomeMatchGroups?.entries?.() || []).find(([, items]) =>
              items.some((it) => it.entry.id === e.id),
            )?.[0]
          : undefined;
        const linkedSiblings = (linkedGroupId ? incomeMatchGroups?.get(linkedGroupId) || [] : []).filter(
          (it) => it.entry.id !== e.id,
        );
        // Pick the best imported/Plaid sibling to surface a confirmed bank
        // deposit amount alongside payroll net. Canonical payroll fields are
        // never overwritten — this is display-only.
        const hasPayrollFields = (en: any) =>
          (Number(en.federal_withholding || 0) +
            Number(en.state_withholding || 0) +
            Number(en.ss_withholding || 0) +
            Number(en.medicare_withholding || 0) +
            Number(en.pre_tax_deductions || 0) +
            Number(en.retirement_401k || 0) +
            Number(en.healthcare_deduction || 0) +
            Number(en.hsa_contribution || 0) +
            Number(en.additional_tax_reserve || 0)) > 0;
        const siblingDeposit = (en: any) =>
          Number(en.deposited_amount ?? en.gross_amount ?? en.paycheck_amount ?? 0) || 0;
        const importedSibling =
          linkedSiblings.find((it) => isImportedCashIncomeRow(it.entry)) ||
          (linkedSiblings.length === 1 &&
          !hasPayrollFields(linkedSiblings[0].entry) &&
          siblingDeposit(linkedSiblings[0].entry) > 0
            ? linkedSiblings[0]
            : null);
        // Cash received = every linked deposit, each once (never a single sibling).
        const depositRecord =
          depositReconByEntry.get(e.id) ??
          buildPersonalReconciliation(e as any, null, undefined, depositAcceptances, detailOwnDepositMeta, cashTreatmentOf);
        const depositsCounted = depositRecord ? depositRecord.reconciliation.deposits.length : 0;
        const bankDeposit =
          depositRecord && depositsCounted > 0
            ? fromCents(depositRecord.reconciliation.receivedCents)
            : importedSibling ? siblingDeposit(importedSibling.entry) : null;
        const depositVariance = bankDeposit != null ? bankDeposit - netReceived : null;
        const varianceInfo = describeDepositVariance(bankDeposit, netReceived);
        const isW2Entry = isW2FilingType(uiType);
        const savedForTaxes = withheld + stateW + reserve;
        const canonicalRecommended =
          Number((e as any).dynamic_tax_recommendation || 0) ||
          Number((e as any).base_tax_estimate || 0) ||
          null;
        const taxStatus = isLoss
          ? null
          : resolveIncomeTaxStatus({
              isW2: isW2Entry,
              recommended: canonicalRecommended,
              saved: savedForTaxes,
            });

        // Ledger-style primary summary — everything else lives behind disclosure.
        const summary: SummaryRow[] = [
          ...(withheld > 0 ? [{ label: "Total taxes paid", value: fmt(withheld) }] : []),
          ...(reserve > 0 ? [{ label: "Saved for taxes", value: fmt(reserve) }] : []),
          ...(ret401k > 0 ? [{ label: "401(k) contributions", value: fmt(ret401k) }] : []),
          ...(hsa > 0 ? [{ label: "HSA contributions", value: fmt(hsa) }] : []),
          ...(healthcare > 0 ? [{ label: "Healthcare expenses", value: fmt(healthcare) }] : []),
          ...(otherDed > 0 ? [{ label: "Other pre-tax deductions", value: fmt(otherDed) }] : []),
          {
            label: bankDeposit != null ? "Net deposited" : "Net received",
            value: fmt(bankDeposit != null ? bankDeposit : netReceived),
            tone: isLoss ? "expense" : "income",
            emphasis: true,
          },
        ];


        const sections: DetailSection[] = [
          {
            title: isW2Entry ? "Paycheck details" : "Transaction details",
            collapsible: true,
            fields: [
              { label: "Type", value: typeLabel },
              ...(e.company && e.company !== (e.name || "") ? [{ label: "Source", value: e.company }] : []),
              { label: "Gross", value: fmt(gross), mono: true },
              ...(preTax > 0 ? [{ label: "Pre-tax", value: fmt(preTax), mono: true }] : []),
              ...(ret401k > 0 ? [{ label: "401(k)", value: fmt(ret401k), mono: true }] : []),
              ...(hsa > 0 ? [{ label: "HSA", value: fmt(hsa), mono: true }] : []),
              ...(healthcare > 0 ? [{ label: "Healthcare", value: fmt(healthcare), mono: true }] : []),
              ...(otherDed > 0 ? [{ label: "Other deductions", value: fmt(otherDed), mono: true }] : []),
              { label: "Calculated payroll net", value: fmt(netReceived), mono: true },
              ...(bankDeposit != null
                ? [{ label: "Actual net deposit", value: fmt(bankDeposit), mono: true }]
                : []),
              ...(varianceInfo && Math.abs(varianceInfo.variance) >= 0.01
                ? [{ label: "Deposit variance", value: varianceInfo.text, subtle: !varianceInfo.material }]
                : []),
              ...(hasPayrollTaxBreakdown && federalIncomeTax > 0
                ? [{ label: "Federal income tax", value: fmt(federalIncomeTax), mono: true }]
                : []),
              ...(hasPayrollTaxBreakdown && socialSecurity > 0
                ? [{ label: "Social Security", value: fmt(socialSecurity), mono: true }]
                : []),
              ...(hasPayrollTaxBreakdown && medicare > 0
                ? [{ label: "Medicare", value: fmt(medicare), mono: true }]
                : []),
              ...(stateIncomeTaxEnabled && stateW > 0
                ? [{ label: "State withholding", value: fmt(stateW), mono: true }]
                : []),
              ...(withheld > 0
                ? [{ label: "Total payroll taxes", value: fmt(withheld), mono: true }]
                : []),
              ...(reserve > 0
                ? [{ label: "Amount saved for taxes", value: fmt(reserve), mono: true }]
                : []),
            ],
          },
        ];

        const kindLabel: Record<string, string> = {
          normal: "Normal scheduled paycheck",
          modified: "Modified (amount or withholdings edited)",
          moved: "Moved to a different date",
          skipped: "Marked skipped in planner",
        };
        const moreDetails: DetailSection[] = [
          {
            title: "More details",
            fields: [
              ...(plannerEmployerNotes(e.notes || "") ? [{ label: "Notes", value: plannerEmployerNotes(e.notes || "") }] : []),
              ...(plannerConv?.occurrence_date
                ? [{ label: "Planned date", value: formatDate(plannerConv.occurrence_date) }]
                : []),
              ...(plannerOccurrenceKind
                ? [{ label: "Occurrence", value: kindLabel[plannerOccurrenceKind] }]
                : []),
              ...(plannerConv?.status && plannerConv.status !== "converted"
                ? [{ label: "Conversion status", value: plannerConv.status.replace(/_/g, " ") }]
                : []),
              ...(isYtd ? [{ label: "Origin", value: "YTD catch-up entry" }] : []),
              ...((e as any).created_at
                ? [{ label: "Created", value: formatDate(String((e as any).created_at).slice(0, 10)) }]
                : []),
            ],
          },
        ];

        return (
          <TransactionDetailSheet
            open={!!detailEntry}
            onOpenChange={(o) => { if (!o) setDetailEntry(null); }}
            header={{
              title: e.name || "(No payor)",
              subtitle: e.company || undefined,
              date: formatDate(e.income_date),
              amount: Number(e.gross_amount) || 0,
              amountTone: isLoss ? "expense" : "income",
              typeChip: shortTypeChip(uiType),
              badges: [
                ...((e as any).needs_review ? [{ label: "Review", tone: "warning" as const }] : []),
                ...(isYtd ? [{ label: "YTD Catch-Up", tone: "muted" as const }] : []),
                ...(fromPlanner ? [{ label: "From Income Planner", tone: "success" as const }] : []),
                ...(bankDeposit != null
                  ? [{ label: "Bank linked", tone: "default" as const }]
                  : [{ label: "Manual", tone: "muted" as const }]),
              ],
            }}
            summary={summary}
            status={
              taxStatus
                ? {
                    level: taxStatus.level,
                    title: taxStatus.title,
                    description: taxStatus.description,
                    ctaLabel: taxStatus.ctaLabel,
                    onCta: () => { setDetailEntry(null); navigate("/taxes"); },
                  }
                : undefined
            }
            sections={sections}
            detailsLabel="Income details"
            source={
              fromPlanner
                ? {
                    title: "Income Planner",
                    description: `Created from ${
                      plannerConv?.occurrence_date ? `${formatDateShort(plannerConv.occurrence_date)} ` : ""
                    }${plannerStream?.company || e.company || "planned"} paycheck`,
                    ctaLabel: "View in Income Planner",
                    onCta: () => {
                      if (!plannerConv?.stream_id) {
                        navigate("/projected-income");
                        return;
                      }
                      navigate(
                        `/projected-income?highlight=${encodeURIComponent(
                          `${plannerConv.stream_id}:${plannerConv.occurrence_date}`,
                        )}`,
                      );
                    },
                  }
                : undefined
            }
            receipts={
              <div className="space-y-2">
                <TransactionAttachments
                  transactionId={e.id}
                  companyId={(e as any).source_id || null}
                  label="Receipts"
                />
                {linkedSiblings.map((it) => (
                  <SiblingReceiptsList
                    key={it.entry.id}
                    transactionId={it.entry.id}
                    label={it.entry.name || "(No payor)"}
                  />
                ))}
              </div>
            }
            moreDetails={moreDetails}
            extraContent={
              isReleasedIncomeDeposit(e) ? (
                <ReleasedDepositNotice
                  pending={classifyReleasedDeposit.isPending}
                  onCountAsIncome={() =>
                    classifyReleasedDeposit.mutate(
                      { id: e.id, linked_transaction_id: (e as any).linked_transaction_id },
                      { onSuccess: () => setDetailEntry(null) },
                    )
                  }
                  onLinkElsewhere={() => { const target = e; setDetailEntry(null); setTimeout(() => setLinkModalEntry(target), 0); }}
                />
              ) : depositRecord && !isYtd && !isLoss ? (
                <DepositReconciliationCard
                  record={depositRecord}
                  details={e as any}
                  unlinkPending={unlinkIncomeMatchItem.isPending}
                  onAddDeposit={() => { const target = e; setDetailEntry(null); setTimeout(() => setLinkModalEntry(target), 0); }}
                  onUnlinkDeposit={linkedGroupId ? (itemId) => unlinkIncomeMatchItem.mutate({ itemId, groupId: linkedGroupId }) : undefined}
                  onReviewDetails={() => { const target = e; setDetailEntry(null); openEdit(target); }}
                  onEditAllocation={openAllocationFor}
                />
              ) : undefined
            }
            linked={{
              items: linkedSiblings.map((it) => {
                const imported =
                  isImportedCashIncomeRow(it.entry) ||
                  (importedSibling?.entry.id === it.entry.id);
                const deposit = siblingDeposit(it.entry);
                const acct =
                  (it.entry as any).account_source ||
                  (it.entry as any).source_name ||
                  (it.entry as any).company ||
                  null;
                const dateStr = formatDateShort(it.entry.income_date);
                return {
                  id: it.itemId,
                  label: imported ? acct || it.entry.name || "Bank deposit" : it.entry.name || "(No payor)",
                  amount: imported ? deposit : Number(it.entry.gross_amount) || 0,
                  date: dateStr,
                  status:
                    imported && varianceInfo && Math.abs(varianceInfo.variance) >= 0.01
                      ? varianceInfo.text
                      : imported
                        ? "Deposit matched"
                        : undefined,
                };
              }),

              onUnlink: linkedGroupId
                ? (itemId) => unlinkIncomeMatchItem.mutate({ itemId, groupId: linkedGroupId })
                : undefined,
              onLink: () => {
                const target = e;
                setDetailEntry(null);
                // Open the Plaid candidate picker. Defer one tick so the
                // detail drawer's close animation doesn't swallow the
                // dialog open event.
                setTimeout(() => setLinkModalEntry(target), 0);
              },
            }}

            onEdit={() => { const target = e; setDetailEntry(null); openEdit(target); }}
            onDelete={isYtd ? undefined : () => { setDeleteId(e.id); setDetailEntry(null); }}
            needsReview={!!(e as any).needs_review}
            markReviewedPending={updateMutation.isPending}
            onMarkReviewed={() => {
              // An unconfirmed Planner estimate is confirmed with its payroll details.
              if (isProvisionalPayroll(e as any)) { const target = e; setDetailEntry(null); setConfirmPayrollEntry(target); return; }
              updateMutation.mutate(
                { id: e.id, needs_review: false } as any,
                {
                  onSuccess: () => {
                    setDetailEntry((curr) =>
                      curr && curr.id === e.id ? ({ ...curr, needs_review: false } as any) : curr,
                    );
                  },
                },
              );
            }}
          />
        );
      })()}
    </div>
  );
}
