import { useFinancialYear } from "@/lib/financialYearStore";
import { isInTaxYear } from "@/lib/taxYearScope";
import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import type { CoverageStatus } from "@/lib/catchUpRecommendation";
import { ExpenseCategoryCombobox, mapLegacyCategory } from "@/components/ExpenseCategoryCombobox";
import { useTransactions, useDeleteTransaction, useAddTransaction, useUpdateTransaction, useBulkUpdateTransactions, useBulkDeleteTransactions, TRANSFER_SUBTYPES, type DbTransaction } from "@/hooks/useTransactions";
import { dedupeYtdBusinessMirrors } from "@/lib/ytdCatchupLedger";
import { useAddIncome, useUpdateIncome, type IncomeEntry } from "@/hooks/useIncome";
import { supabase } from "@/integrations/supabase/client";
import { getUserOrgId } from "@/hooks/useOrgId";
import { useQueryClient } from "@tanstack/react-query";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { isCompanyIncomeSourceInactive } from "@/lib/householdIncomeProfile";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useWithholdingRecommendation } from "@/hooks/useWithholdingRecommendation";
import { CatchUpExplanationPanel } from "@/components/CatchUpExplanationPanel";
import { resolveReserveTargetEntry, nextReserveAmount } from "@/lib/reserveTargetEntry";
import { useIncomeRecommendation, recommendationSnapshotFields } from "@/hooks/useIncomeRecommendation";
import { taxYearOfDate, currentTaxYear } from "@/lib/taxYearContext";
import TaxDataUnavailable from "@/components/tax/TaxDataUnavailable";
import { useBusinessReconciliations, buildBusinessReconciliation, unresolvedDiscrepancies, useRawDepositMeta } from "@/hooks/useDepositReconciliation";
import DepositReconciliationCard, { DepositDiscrepancyAlert, ReleasedDepositNotice } from "@/components/DepositReconciliationCard";
import { fromCents } from "@/lib/depositReconciliation";
import UnclassifiedPaymentsNote from "@/components/tax/UnclassifiedPaymentsNote";
import { SimpleTaxReminderModal } from "@/components/SimpleTaxReminderModal";
import {
  useCreateMatchGroup,
  useUnlinkMatchGroup,
  useUnlinkMatchGroupItem,
  useMatchGroups,
  useClassifyReleasedDeposit,
  isReleasedBusinessDeposit,
} from "@/hooks/useTransactionMatching";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Search, Plus, Trash2, Download, MoreHorizontal, Pencil, DollarSign, Link2, Unlink, AlertCircle, Building2, Tag, EyeOff, CheckCircle2, ArrowLeftRight, ChevronDown, ChevronRight, Receipt, Lock, Paperclip, Info } from "lucide-react";
import { LedgerRow, MonthHeader, groupByMonth, type LedgerRowBadge } from "@/components/LedgerRow";
import { TransactionAttachments, MobileAttachmentViewer, SiblingReceiptsList } from "@/components/TransactionAttachments";
import { mapToScheduleC, SCHEDULE_C_CATEGORIES } from "@/lib/scheduleC";
import { useMileageYTD, getIrsMileageRate } from "@/hooks/useMileage";
import { useAttachmentCounts, useUploadAttachments } from "@/hooks/useAttachments";
import { getCanonicalTotalFederalPayrollTaxes } from "@/lib/federalWithholding";
import { syncIncomeEntryHsa } from "@/lib/incomeEntryHsaSync";
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { computeBusinessSummary, BUSINESS_COMPANY_TYPES } from "@/lib/businessSummary";
import { useConfirmedGrossAmounts } from "@/hooks/useConfirmedGrossAmounts";
import { usePaymentConflictReviews, PaymentConflictReviewDialog } from "@/components/PaymentConflictReview";
import { useAuthoritativePayments } from "@/hooks/useAuthoritativePayments";
import ConsolidatedPaymentDetails from "@/components/ConsolidatedPaymentDetails";
import { readRetirementFunding, resolveFormFunding, resolveRetirementFundingDefaults, stripRetirementSeparate, withRetirementFunding } from "@/lib/paymentCashTreatment";
import { carryPayrollDetail, retirementCashSplit, stripPayrollDetail, type EmployeeRetirementFunding, type EmployerRetirementFunding } from "@/lib/payrollDetail";
import RetirementFundingSelect from "@/components/RetirementFundingSelect";
import { calculatedNetOfRecord } from "@/lib/depositReconciliation";
import { savedForTaxesOfPayment } from "@/lib/taxRecordSelection";
import ConnectToPaymentDialog from "@/components/ConnectToPaymentDialog";
import { planConnectToPayment } from "@/lib/connectToPayment";
import { buildIncomeClassifier, isInterestLikeIncome as isInterestIncomeTransaction, isUnassignedOrAutoAssignedInterest } from "@/lib/incomeTransactionClassification";
import { isConfirmedRecordedReceipt, reconcileBusinessYtdSummaries } from "@/lib/ytdBusinessReconciliation";
import { useYtdCatchupEntries } from "@/hooks/useYtdCatchup";
import { isExpenseRefund } from "@/lib/signedExpense";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { txTone } from "@/lib/transactionTones";
import { useCompanies } from "@/contexts/CompanyContext";
import { TotalFederalTaxField } from "@/components/TotalFederalTaxField";
import { TransactionDetailSheet, type DetailSection, type DetailField, type SummaryRow } from "@/components/TransactionDetailSheet";
import {
  describeDepositVariance,
  resolveIncomeTaxStatus,
  shortTypeChip,
} from "@/lib/transactionDetailPresentation";
import { useNavigate, useLocation } from "react-router-dom";
import { formatDate, formatDateShort, getTodayLocalDateString } from "@/lib/localDate";
import { DateField } from "@/components/DateField";
import {
  getFilingMeta,
  isW2FilingType,
  normalizeFilingType,
  toCanonicalIncomeType,
  ADVANCED_FIELDS_BY_TYPE,
  resolveAdvancedVisibility,
  resolveEmployerPaycheckReduction,
  type FilingType,
  type IncomeFieldKey,
  type ToggleKey,
} from "@/lib/filingTypes";
import { toast } from "sonner";
import { resolveNetReceived } from "@/lib/netReceivedPrecedence";
import { buildReminderComparison, resolveEventPayrollFunding } from "@/lib/incomeRecommendationSurface";
import { useW4Calculation } from "@/hooks/useW4Calculation";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";
import { toCsv } from "@/lib/csv";


const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

const num = (v: string) => parseFloat(v) || 0;
const UNASSIGNED_COMPANY_VALUE = "__unassigned__";

/* ───── Income Form State ───── */
interface IncomeFormState {
  date: string;
  name: string;
  company: string;
  income_type: string;
  gross_amount: string;
  // Advanced (subset shown based on filing type)
  net_received: string;
  taxes_withheld: string;
  federal_withholding: string;
  state_withholding: string;
  ss_withholding: string;
  medicare_withholding: string;
  total_federal_payroll_taxes: string;
  pre_tax_deductions: string;
  retirement_401k: string;
  employer_retirement_contribution: string;
  healthcare_deduction: string;
  hsa_contribution: string;
  employer_hsa_contribution: string;
  actual_withholding: string;
  additional_tax_reserve: string;
  notes: string;
  /** Retirement funding method the user picked ("" = untouched). Cash only. */
  funding_employee: EmployeeRetirementFunding | "";
  funding_employer: EmployerRetirementFunding | "";
}

const emptyIncomeForm: IncomeFormState = {
  date: new Date().toISOString().split("T")[0],
  name: "",
  company: "",
  income_type: "1099_schedule_c",
  gross_amount: "",
  net_received: "",
  taxes_withheld: "",
  federal_withholding: "",
  state_withholding: "",
  ss_withholding: "",
  medicare_withholding: "",
  total_federal_payroll_taxes: "",
  pre_tax_deductions: "",
  retirement_401k: "",
  employer_retirement_contribution: "",
  healthcare_deduction: "",
  hsa_contribution: "",
  employer_hsa_contribution: "",
  actual_withholding: "",
  additional_tax_reserve: "",
  notes: "",
  funding_employee: "",
  funding_employer: "",
};

/** Reset advanced fields that don't apply to the new filing type. */
function resetIrrelevantAdvancedFields(form: IncomeFormState, newType: FilingType): IncomeFormState {
  const allowed = new Set<IncomeFieldKey>(ADVANCED_FIELDS_BY_TYPE[newType]);
  const cleared: Partial<IncomeFormState> = {};
  const allKeys: IncomeFieldKey[] = [
    "net_received","taxes_withheld","federal_withholding","state_withholding",
    "ss_withholding","medicare_withholding","pre_tax_deductions","retirement_401k",
    "employer_retirement_contribution","healthcare_deduction","hsa_contribution",
    "employer_hsa_contribution","actual_withholding","additional_tax_reserve",
  ];
  for (const k of allKeys) {
    if (!allowed.has(k)) (cleared as any)[k] = "";
  }
  return { ...form, ...cleared };
}

/* ───── Expense Form State ───── */
interface ExpenseFormState {
  date: string;
  name: string;
  company: string;
  amount: string;
  category: string;
  schedule_c_category: string;
  notes: string;
  is_transfer: boolean;
  transfer_subtype: string;
}

const emptyExpenseForm: ExpenseFormState = {
  date: new Date().toISOString().split("T")[0],
  name: "",
  company: "",
  amount: "",
  category: "",
  schedule_c_category: "",
  notes: "",
  is_transfer: false,
  transfer_subtype: "",
};

export default function Transactions() {
  const navigate = useNavigate();
  const { companies, closedCompanyIds } = useCompanies();
  const queryClient = useQueryClient();
  const { data: rawTransactions = [], isLoading } = useTransactions();
  const { data: ytdCatchupEntries } = useYtdCatchupEntries();
  // CANONICAL: collapse duplicate YTD catch-up mirror transactions so each
  // catch-up event renders exactly once in the business ledger.
  const transactions = useMemo(
    () => dedupeYtdBusinessMirrors(rawTransactions as unknown as Array<DbTransaction & { origin_ytd_catchup_id?: string | null; created_at?: string | null }>) as unknown as DbTransaction[],
    [rawTransactions],
  );
  // Year-to-date summary rows at the amount they still stand for, from the
  // whole ledger (never the filtered list) — same rule as the tax estimate.
  const incomeClassifier = useMemo(() => buildIncomeClassifier(companies), [companies]);
  // Actual revenue and profit, same scope as Dashboard Actual Only: only
  // confirmed receipts dated through today replace a summary, and the totals
  // below leave out unconfirmed Planner estimates and later-dated rows.
  const actualAsOf = getTodayLocalDateString();
  // Merged payments count at their confirmed gross, as in the tax estimate.
  const confirmedGrossAmounts = useConfirmedGrossAmounts();
  const conflictReviews = usePaymentConflictReviews();
  // Payments whose saved record sits behind a linked bank deposit, keyed by the ledger row that shows them.
  const authoritativePayments = useAuthoritativePayments();
  /** The saved payment entry a ledger row stands for. */
  const ledgerEntryOf = (txId: string) => (authoritativePayments.get(txId)?.entry as IncomeEntry | undefined) ?? incomeByLinkedTx.get(txId);
  /** Gross counted for a ledger row: the saved payment's gross, never a deposit amount. */
  const ledgerGrossOf = (tx: { id: string; amount: number }) => confirmedGrossAmounts.get(tx.id) ?? Math.abs(Number(tx.amount) || 0);
  /** The record the payment form edits: the saved payment itself. */
  const editTargetOf = (tx: DbTransaction) => (authoritativePayments.get(tx.id)?.transaction as DbTransaction | undefined) ?? tx;
  const [expandedPayments, setExpandedPayments] = useState<Set<string>>(new Set());
  const [connectOpen, setConnectOpen] = useState(false);
  /** Deposits waiting to be connected to the payment being recorded in the Add Income form. */
  const pendingConnectRef = useRef<string[]>([]);
  const [conflictGroupId, setConflictGroupId] = useState<string | null>(null);
  const ytdMirrorAmounts = useMemo(() => {
    return reconcileBusinessYtdSummaries({
      catchups: (ytdCatchupEntries || []) as any[],
      transactions: rawTransactions as any[],
      companies,
      isCountedReceipt: (t) => incomeClassifier.isCounted(t) && isConfirmedRecordedReceipt(t, actualAsOf),
      asOf: actualAsOf,
    }).mirrorAmountByTxId;
  }, [ytdCatchupEntries, rawTransactions, companies, incomeClassifier, actualAsOf]);
  // A receipt with no valid tax classification stays in the review queue even
  // after "Mark as reviewed": the flag alone never settles how it is taxed.
  // Excluded deposits and transfers are the user's decision and are not listed.
  const isUnclassifiedIncome = useCallback(
    (t: any) => incomeClassifier.classify(t).cls === "unresolved_import",
    [incomeClassifier],
  );
  const deleteMutation = useDeleteTransaction();
  const addMutation = useAddTransaction();
  const updateMutation = useUpdateTransaction();
  const bulkUpdateMutation = useBulkUpdateTransactions();
  const bulkDeleteMutation = useBulkDeleteTransactions();
  const createMatchGroup = useCreateMatchGroup();
  const unlinkMatchGroup = useUnlinkMatchGroup();
  const unlinkMatchGroupItem = useUnlinkMatchGroupItem();
  const { data: matchGroupsMap } = useMatchGroups();
  const addIncomeMutation = useAddIncome();
  const updateIncomeMutation = useUpdateIncome();
  const { data: incomeEntries } = useIncomeEntries();
  const { data: taxSettings } = useTaxSettings();

  const [search, setSearch] = useState("");
  const [filterType, setFilterType] = useState<"all" | "income" | "expense" | "transfer">("all");
  const [filterCompany, setFilterCompany] = useState<string>("all");
  const [filterSource, setFilterSource] = useState<"all" | "manual" | "plaid" | "merged">("all");
  // `?review=needs` (Dashboard's unclassified-deposits notice) opens the queue.
  const [filterReview, setFilterReview] = useState<"all" | "needs_review">(
    () => (new URLSearchParams(window.location.search).get("review") === "needs" ? "needs_review" : "all"),
  );
  const [filterPlanner, setFilterPlanner] = useState<"all" | "from_planner">("all");
  const [filterDateFrom, setFilterDateFrom] = useState<string>("");
  const [filterDateTo, setFilterDateTo] = useState<string>("");
  // Account transfers are excluded from all business calculations already
  // (see summaryStats CANONICAL EXCLUSION). This toggle is purely a
  // visibility / export-scope control. Default ON so the ledger view
  // matches the totals out of the box.
  const [hideTransfers, setHideTransfers] = useState<boolean>(true);

  const [showMobileFilters, setShowMobileFilters] = useState(false);

  // Bulk selection
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCompany, setBulkCompany] = useState("");
  const [bulkCategory, setBulkCategory] = useState("");
  const [showBulkCategory, setShowBulkCategory] = useState(false);

  // Mobile linking selection mode (long-press on a row to enter).
  // No cap — user can select any 2+ transactions of any type to link together.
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

  // Attachment counts per transaction (for paperclip badges)
  const { data: attachmentCounts } = useAttachmentCounts();

  // Match-suggestion engine removed — linking is now manual long-press multi-select only.

  // ─── Income modal state ───
  const [showIncomeForm, setShowIncomeForm] = useState(false);
  const [incomeForm, setIncomeForm] = useState<IncomeFormState>(emptyIncomeForm);
  const [editingIncomeTxId, setEditingIncomeTxId] = useState<string | null>(null);
  const [editingIncomeEntryId, setEditingIncomeEntryId] = useState<string | null>(null);
  const [editingIncomeWasUnassigned, setEditingIncomeWasUnassigned] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [reserveInfoOpen, setReserveInfoOpenRaw] = useState(false);
  const [reserveInfoView, setReserveInfoView] = useState<"breakdown" | "catchup">("breakdown");
  // Reopening always starts on the tax breakdown.
  const setReserveInfoOpen = (v: boolean | ((o: boolean) => boolean)) => {
    setReserveInfoOpenRaw((o) => {
      const next = typeof v === "function" ? v(o) : v;
      if (next !== o) setReserveInfoView("breakdown");
      return next;
    });
  };
  const [pendingIncomeAttachments, setPendingIncomeAttachments] = useState<File[]>([]);

  // ─── Expense modal state ───
  const [showExpenseForm, setShowExpenseForm] = useState(false);
  const [expenseForm, setExpenseForm] = useState<ExpenseFormState>(emptyExpenseForm);
  const [editingExpenseTxId, setEditingExpenseTxId] = useState<string | null>(null);
  const [pendingExpenseAttachments, setPendingExpenseAttachments] = useState<File[]>([]);

  // Mobile in-ledger receipt viewer
  const [mobileViewerTxId, setMobileViewerTxId] = useState<string | null>(null);
  const [detailTx, setDetailTx] = useState<DbTransaction | null>(null);
  // The bank's own amount for a payment recorded on its imported row (not part
  // of a link): cash received is the deposit, never the payment's gross.
  const detailOwnDepositRef = useMemo(() => ((detailTx as any)?.plaid_transaction_ref ? [(detailTx as any).plaid_transaction_ref as string] : []), [detailTx]);
  const { data: detailOwnDepositMeta } = useRawDepositMeta(detailOwnDepositRef);
  // Deep link from the Dashboard "Payday detected" card: open the specific transaction.
  const focusLocation = useLocation();
  const focusIncomeId = (focusLocation.state as any)?.focusIncomeId as string | undefined;
  const [focusHandled, setFocusHandled] = useState<string | null>(null);
  useEffect(() => {
    if (!focusIncomeId || focusHandled === focusIncomeId) return;
    const match = rawTransactions.find((t) => t.id === focusIncomeId);
    if (!match) return;
    setFocusHandled(focusIncomeId);
    setDetailTx(match);
    navigate(focusLocation.pathname + focusLocation.search, { replace: true, state: null });
  }, [focusIncomeId, focusHandled, rawTransactions]);
  const uploadAttachments = useUploadAttachments();

  // Delete
  const [deleteTxId, setDeleteTxId] = useState<string | null>(null);
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);

  // Per-transaction tax-savings reminder state
  const [showRecommendation, setShowRecommendation] = useState(false);
  const [savedEntryTitle, setSavedEntryTitle] = useState("");
  const [reminderRecommended, setReminderRecommended] = useState(0);
  const [reminderActualSaved, setReminderActualSaved] = useState(0);
  const [reminderStatus, setReminderStatus] = useState<CoverageStatus | undefined>(undefined);
  /**
   * The income_entries row that generated the recommendation currently shown in
   * the reminder modal. The reserve MUST land on this row — writing to
   * `incomeEntries[0]` put a 1099 reserve on the newest W-2 paycheck, which
   * inflated W-2 Saved and left the 1099 source row missing entirely.
   */
  const [savedEntryId, setSavedEntryId] = useState<string | null>(null);

  // Business income is priced from the tax year of its OWN date, not the
  // year the page header shows.
  const incomeEntryTaxYear = taxYearOfDate(incomeForm.date) ?? currentTaxYear();
  // A payment behind a linked deposit is counted on that deposit's ledger row,
  // so that row is what leaves the estimate while the payment is being edited.
  const editScopeTxId = useMemo(() => {
    for (const p of authoritativePayments.values()) if (p.transaction.id === editingIncomeTxId) return p.ledgerTransactionId;
    return editingIncomeTxId;
  }, [authoritativePayments, editingIncomeTxId]);
  const { getRecommendation: getIncomeRec, getCatchUpExcludingEntry, status: incomeRecStatus } = useIncomeRecommendation({
    // Same replacement context as the preview hook below.
    excludeTransactionId: editScopeTxId,
    taxYear: incomeEntryTaxYear,
  });
  // Advanced dynamic reserve recommendations are Premium; the income entry
  // itself, its stored withholding and the basic estimate stay Free.
  const { can: canFeatureAccess } = useFeatureAccess();
  const canAdvancedSavings = canFeatureAccess("advancedWithholdingGuide");

  const isEditingIncome = !!editingIncomeTxId;
  const isEditingExpense = !!editingExpenseTxId;

  /**
   * Currently-loaded linked income entry (when editing). Used to:
   *  - Preserve saved values for fields that are now toggled OFF in Settings
   *    (so saving doesn't silently zero them out).
   *  - Surface "previously saved but currently hidden" fields in the Edit form.
   */
  const [linkedEntry, setLinkedEntry] = useState<IncomeEntry | null>(null);

  // Business Activity: use companies.id as the canonical business/entity selector.
  // The Business Activity ledger is defined by `computeBusinessSummary`, which
  // treats every company whose `companyType` is in `BUSINESS_COMPANY_TYPES`
  // (1099_schedule_c + k1_partnership) as a business company. The selector
  // must match that set exactly — otherwise a K-1 partnership created in
  // Settings would render as a valid business entity in totals but be
  // missing from the Add Income / Add Expense dropdowns, blocking data entry.
  // The currently-selected company (when editing) is always preserved so the
  // form doesn't break if the type set ever narrows in the future.
  const businessCompanies = useMemo(() =>
    companies.filter((c) => {
      const isCurrent = c.id === incomeForm.company || c.id === expenseForm.company;
      // Closed companies only appear when already on the record being edited;
      // late payments pick them from the separate "Closed" group below.
      if (closedCompanyIds.has(c.id) && !isCurrent) return false;
      if (BUSINESS_COMPANY_TYPES.has(normalizeFilingType(c.companyType))) return true;
      return c.id === incomeForm.company;
    }),
  [companies, incomeForm.company, expenseForm.company, closedCompanyIds]);
  const closedBusinessCompanies = useMemo(() =>
    companies.filter((c) =>
      closedCompanyIds.has(c.id) && BUSINESS_COMPANY_TYPES.has(normalizeFilingType(c.companyType))
      && !businessCompanies.some((b) => b.id === c.id)),
  [companies, closedCompanyIds, businessCompanies]);

  const companyById = useMemo(() =>
    new Map(companies.map((c) => [c.id, c] as const)),
  [companies]);

  const getCompanyByFormValue = (value: string) => {
    if (!value || value === UNASSIGNED_COMPANY_VALUE) return undefined;
    const byId = companyById.get(value);
    if (byId) return byId;
    const matches = companies.filter((c) => c.name === value);
    return matches.length === 1 ? matches[0] : undefined;
  };

  const getTransactionCompanyLabel = (tx: DbTransaction) => {
    if (!tx.source_id) return "Unassigned";
    const company = companyById.get(tx.source_id);
    return company ? company.name : "Unassigned";
  };

  const getCompanyType = (value: string): FilingType =>
    normalizeFilingType(getCompanyByFormValue(value)?.companyType);

  /**
   * Resolved per-company toggle visibility for the currently-selected
   * company in the income form. Used to decide which advanced fields render.
   * Falls back to filing-type defaults if the company has no saved overrides.
   */
  const visibleFields = useMemo<Record<ToggleKey, boolean>>(() => {
    const company = getCompanyByFormValue(incomeForm.company);
    const filingType = normalizeFilingType(
      incomeForm.income_type || company?.companyType || "1099_schedule_c"
    );
    return resolveAdvancedVisibility(filingType, company?.advancedFieldVisibility);
  }, [companies, incomeForm.company, incomeForm.income_type]);

  /** True when at least one advanced toggle is enabled for this company. */
  const hasAnyAdvancedField = useMemo(
    () => Object.values(visibleFields).some(Boolean),
    [visibleFields],
  );

  /**
   * Map of fields that are toggled OFF for this company but still have a
   * non-zero saved value on the existing transaction. We render them in the
   * Edit form (with a small "Hidden in new entries" note) so the user can
   * view or clear prior data on purpose without losing it.
   */
  const legacyFields = useMemo<Partial<Record<ToggleKey, true>>>(() => {
    if (!isEditingIncome) return {};
    const editingTx = editingIncomeTxId
      ? transactions.find((t) => t.id === editingIncomeTxId)
      : null;
    const out: Partial<Record<ToggleKey, true>> = {};
    const checks: Array<[ToggleKey, number]> = [
      ["net_received", linkedEntry?.deposited_amount || 0],
      ["taxes_withheld", linkedEntry?.taxes_withheld || 0],
      ["pre_tax_deductions", linkedEntry?.pre_tax_deductions || 0],
      ["retirement_401k", linkedEntry?.retirement_401k || 0],
      ["employer_retirement_contribution", (linkedEntry as any)?.employer_retirement_contribution || 0],
      ["hsa_contribution", (linkedEntry as any)?.hsa_contribution || 0],
      ["employer_hsa_contribution", (linkedEntry as any)?.employer_hsa_contribution || 0],
      ["healthcare_deduction", (linkedEntry as any)?.healthcare_deduction || 0],
      ["federal_withholding", (linkedEntry as any)?.federal_withholding || 0],
      ["state_withholding", (linkedEntry as any)?.state_withholding || 0],
      ["additional_tax_reserve", (linkedEntry as any)?.additional_tax_reserve || 0],
      // actual_withholding lives on the transaction row, not income_entries
      ["actual_withholding", (editingTx as any)?.actual_withholding || 0],
    ];
    for (const [key, val] of checks) {
      if (val > 0 && !visibleFields[key]) out[key] = true;
    }
    return out;
  }, [isEditingIncome, editingIncomeTxId, transactions, linkedEntry, visibleFields]);

  /** Should a given field render in the form? Toggle on OR has a legacy saved value. */
  // Saved employer visibility is authoritative; hidden saved values are preserved on save.
  const showField = (key: ToggleKey) => !!visibleFields[key];

  /** Subtle inline note rendered next to a field that's only shown due to legacy saved data. */
  const LegacyNote = ({ field }: { field: ToggleKey }) =>
    null;

  const incomeByLinkedTx = useMemo(() => {
    const map = new Map<string, IncomeEntry>();
    if (!incomeEntries) return map;
    for (const ie of incomeEntries) {
      if (ie.linked_transaction_id) map.set(ie.linked_transaction_id, ie);
    }
    return map;
  }, [incomeEntries]);

  // Bank reconciliation of linked payments (expected net vs. linked deposits).
  const classifyReleasedDeposit = useClassifyReleasedDeposit();
  const { byCanonical: depositReconByTx, acceptances: depositAcceptances, meta: depositMeta, treatmentOf: cashTreatmentOf } = useBusinessReconciliations(incomeByLinkedTx);
  const depositDiscrepancies = useMemo(() => unresolvedDiscrepancies(depositReconByTx), [depositReconByTx]);
  /** Sum of EVERY deposit linked to this payment (each once), or null when none. */
  const linkedDepositsTotal = (txId: string): number | null => {
    const rec = depositReconByTx.get(txId);
    return rec && rec.reconciliation.deposits.length > 0 ? fromCents(rec.reconciliation.receivedCents) : null;
  };
  /** The current selection read as "payment + its bank deposits" (Connect to Payment). */
  const connectSelection = useMemo(() => {
    const ids = mobileSelectionMode ? mobileSelectedOrder : [...selectedIds];
    const rows = ids.map((id) => (transactions || []).find((t) => t.id === id)).filter(Boolean) as DbTransaction[];
    const plan = planConnectToPayment({
      selected: rows as any[],
      ledger: (transactions || []) as any[],
      entriesByTransactionId: incomeByLinkedTx as any,
      consolidatedPaymentIds: new Set(authoritativePayments.keys()),
      grossOf: (t) => confirmedGrossAmounts.get(String(t.id)) ?? Math.abs(Number(t.amount) || 0),
    });
    return { rows, plan, allIncome: rows.length >= 2 && rows.every((t) => (t.transaction_type || "expense") === "income") };
  }, [mobileSelectionMode, mobileSelectedOrder, selectedIds, transactions, incomeByLinkedTx, authoritativePayments, confirmedGrossAmounts]);
  /** Start linking from one payment: desktop uses the checkbox selection, phones the selection bar. */
  const startLinkingFrom = (txId: string) => {
    if (typeof window !== "undefined" && window.matchMedia?.("(min-width: 640px)").matches) setSelectedIds(new Set([txId]));
    else enterMobileSelectionWith(txId);
    toast.info("Select the bank deposit to add, then choose Connect to Payment.");
  };




  // Filtered list.
  // Note: useTransactions() already filters status='active' server-side, so
  // duplicate / merged / archived rows are excluded from the ledger and totals.
  // Company filter uses the canonical companies.id stored on transactions.source_id
  // (NOT the denormalized text in `entity`). This is the single source of truth
  // for which business a transaction belongs to.
  // The shared financial year scopes the ledger unless the user set an
  // explicit date range with the existing date filters (those win).
  const { year: selectedYear, position: yearPosition } = useFinancialYear();
  const hasExplicitDateRange = !!filterDateFrom || !!filterDateTo;
  const filtered = useMemo(() => {
    return transactions.filter((t) => {
      const txType = (t.transaction_type || "expense");
      if (!hasExplicitDateRange && !isInTaxYear(t.transaction_date, selectedYear)) return false;
      // Hide account transfers when the toggle is on — but never hide
      // them if the user explicitly picked the Transfer tab (they're
      // trying to look at exactly these rows).
      if (hideTransfers && txType === "transfer" && filterType !== "transfer") return false;
      if (search && !t.vendor.toLowerCase().includes(search.toLowerCase())) return false;
      if (filterType !== "all" && txType !== filterType) return false;
      if (filterCompany !== "all" && (t.source_id || "") !== filterCompany) return false;
      if (filterSource !== "all" && (t.source_type || "manual") !== filterSource) return false;
      if (filterReview === "needs_review" && !t.needs_review && !isUnclassifiedIncome(t)) return false;
      if (filterPlanner === "from_planner" && (t as any).origin_type !== "planner_converted") return false;
      if (filterDateFrom && t.transaction_date < filterDateFrom) return false;
      if (filterDateTo && t.transaction_date > filterDateTo) return false;
      return true;
    });
  }, [transactions, search, filterType, filterCompany, filterSource, filterReview, filterPlanner, filterDateFrom, filterDateTo, hideTransfers, selectedYear, hasExplicitDateRange, isUnclassifiedIncome]);

  const needsReviewCount = useMemo(() =>
    transactions.filter((t) => t.needs_review || isUnclassifiedIncome(t)).length
  , [transactions, isUnclassifiedIncome]);

  const legacyExpenseReviewQueue = useMemo(() =>
    transactions.filter((t) =>
      t.transaction_type === "expense" &&
      !t.source_id &&
      !t.excluded_from_reports
    ),
  [transactions]);

  const unassignedInterestReviewQueue = useMemo(() =>
    transactions.filter((t) =>
      isUnassignedOrAutoAssignedInterest(t) &&
      !t.excluded_from_reports
    ),
  [transactions]);

  const assignLegacyExpense = (transactionId: string, companyId: string) => {
    const company = companyById.get(companyId);
    if (!company) return;
    updateMutation.mutate({
      id: transactionId,
      entity: company.name,
      source_id: company.id,
      company_type: company.companyType,
      needs_review: false,
    } as any);
  };

  const markInterestIncomeForReview = (transactionId: string) => {
    updateMutation.mutate({
      id: transactionId,
      entity: "Unassigned",
      source_id: null,
      company_type: "other_income",
      category: "Interest Income",
      needs_review: true,
      excluded_from_reports: true,
    } as any);
  };

  // Company filter: list non-W2 companies by id (canonical) with name as label.
  const companyFilterOptions = useMemo(() => {
    return companies
      .filter((c) => !isW2FilingType(c.companyType))
      .map((c) => ({ id: c.id, name: c.name, companyType: c.companyType }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [companies]);

  const activeFilterCount = useMemo(() => [
    filterCompany !== "all",
    filterSource !== "all",
    filterReview !== "all",
    filterPlanner !== "all",
    !!filterDateFrom || !!filterDateTo,
  ].filter(Boolean).length, [filterCompany, filterSource, filterReview, filterPlanner, filterDateFrom, filterDateTo]);

  const clearAdvancedFilters = () => {
    setFilterCompany("all");
    setFilterSource("all");
    setFilterReview("all");
    setFilterPlanner("all");
    setFilterDateFrom("");
    setFilterDateTo("");
  };

  // --- Smart withholding recommendation engine ---
  const reservePreview = useWithholdingRecommendation({
    excludeTransactionId: editScopeTxId,
    taxYear: incomeEntryTaxYear,
  });
  const getRecommendation = reservePreview.getRecommendation;
  const grossIncome = num(incomeForm.gross_amount);
  const selectedIncomeCompany = useMemo(
    () => getCompanyByFormValue(incomeForm.company),
    [companies, incomeForm.company],
  );
  const selectedExpenseCompany = useMemo(
    () => getCompanyByFormValue(expenseForm.company),
    [companies, expenseForm.company],
  );
  const incomeNeedsCompanyReview = isEditingIncome && editingIncomeWasUnassigned && !selectedIncomeCompany;
  const canEditIncomeCompany = !isEditingIncome || editingIncomeWasUnassigned;

  useEffect(() => {
    const ambiguousLegacyExpenseIds = transactions
      .filter((t) =>
        t.transaction_type === "expense" &&
        !t.source_id &&
        t.entity &&
        t.entity !== "Unassigned" &&
        companies.filter((c) => c.name === t.entity).length > 1 &&
        !t.needs_review
      )
      .map((t) => t.id);
    if (ambiguousLegacyExpenseIds.length > 0) {
      bulkUpdateMutation.mutate({
        ids: ambiguousLegacyExpenseIds,
        updates: { needs_review: true } as any,
      });
    }
  }, [transactions, companies, bulkUpdateMutation]);
  /**
   * Income type the recommendation engine must use. The SAVE path resolves the
   * persisted type as `selectedIncomeCompany.companyType || income_type`, so
   * the recommendation has to resolve it the same way. Legacy rows on a K-1 /
   * 1099 company that carry a stale `income_type: "w2"` were otherwise treated
   * as W-2 payroll (funded by the annual W-4) and produced no reserve.
   */
  const effectiveIncomeType = useMemo(
    () => selectedIncomeCompany?.companyType || incomeForm.income_type || "1099_schedule_c",
    [selectedIncomeCompany, incomeForm.income_type],
  );
  const k1TreatmentForEntry = useMemo(() => {
    const ft = normalizeFilingType(effectiveIncomeType);
    if (ft !== "k1_partnership") return null;
    return selectedIncomeCompany?.k1TaxTreatment ?? null;
  }, [effectiveIncomeType, selectedIncomeCompany]);
  const isSelfEmploymentTaxableOverride = useMemo<boolean | null | undefined>(() => {
    const ft = normalizeFilingType(effectiveIncomeType);
    if (ft !== "k1_partnership") return undefined;
    if (k1TreatmentForEntry === "active_partnership" || k1TreatmentForEntry === "guaranteed_payments") return true;
    if (k1TreatmentForEntry === "passive" || k1TreatmentForEntry === "scorp_distribution") return false;
    return undefined;
  }, [effectiveIncomeType, k1TreatmentForEntry]);

  /**
   * Catch-up dollars may only be assigned to FUTURE income events. A business
   * income event dated in the past is history — loading it with a quarterly
   * deficit produces a recommendation the user can never act on.
   */
  const incomeEntryIsFutureOpportunity = useMemo(() => {
    const d = incomeForm.date;
    if (!d) return true;
    return d >= getTodayLocalDateString();
  }, [incomeForm.date]);

  const recommendation = useMemo(() => {
    if (grossIncome <= 0) return null;
    return getRecommendation({
      isFutureOpportunity: incomeEntryIsFutureOpportunity,
      grossIncome,
      incomeType: effectiveIncomeType,
      taxesAlreadyWithheld: num(incomeForm.taxes_withheld),
      retirement401k: num(incomeForm.retirement_401k),
      employerRetirement401k: num(incomeForm.employer_retirement_contribution),
      preTaxDeductions: num(incomeForm.pre_tax_deductions),
      federalOnlyDeductions: num(incomeForm.healthcare_deduction) + num(incomeForm.hsa_contribution),
      stateWithholding: taxSettings?.businessStateTaxEnabled ? num(incomeForm.state_withholding) : 0,
      companyId: selectedIncomeCompany?.id ?? null,
      applyBusinessStateTax: selectedIncomeCompany?.applyBusinessStateTax ?? true,
      includeSETaxInRecommendation: selectedIncomeCompany?.includeSETaxInRecommendation ?? true,
      k1TaxTreatment: selectedIncomeCompany?.k1TaxTreatment ?? null,
      isSelfEmploymentTaxable: isSelfEmploymentTaxableOverride,
    });
  }, [grossIncome, effectiveIncomeType, incomeForm.taxes_withheld, incomeForm.retirement_401k, incomeForm.employer_retirement_contribution, incomeForm.pre_tax_deductions, incomeForm.healthcare_deduction, incomeForm.hsa_contribution, incomeForm.state_withholding, taxSettings?.businessStateTaxEnabled, getRecommendation, selectedIncomeCompany, isSelfEmploymentTaxableOverride, incomeEntryIsFutureOpportunity]);

  const recommendedWithholding = recommendation?.recommendedWithholding ?? 0;
  /**
   * Reserve figure the modal DISPLAYS. Historical (already-received) business
   * income gets no actionable future funding ask from the canonical engine
   * (`recommendedWithholding` is 0 by design), but the user still needs to see
   * the reserve that entry is responsible for — this is why K-1 / 1099 edits
   * showed no "Recommended to save for taxes" block at all. Falls back to the
   * canonical event shortfall from the SAME engine result; no new math.
   * W-2 sources funded through the annual W-4 stay suppressed.
   */
  // Payroll election: how much of this event's assigned federal tax the
  // remaining paychecks can actually carry (household funding plan, same year).
  const w4Plan = useW4Calculation();
  const eventPayrollFunding = useMemo(
    () =>
      resolveEventPayrollFunding(
        recommendation?.fundedThroughPayroll ?? 0,
        (w4Plan.status === "ready" || w4Plan.status === "provisional") && w4Plan.taxYear === incomeEntryTaxYear
          ? w4Plan.federalFunding?.business
          : null,
      ),
    [recommendation?.fundedThroughPayroll, w4Plan.status, w4Plan.taxYear, w4Plan.federalFunding, incomeEntryTaxYear],
  );
  const displayRecommendedSavings = useMemo(() => {
    if (!recommendation) return 0;
    if (recommendation.fundedByAnnualW4) return 0;
    // `eventShortfall` is the computed ask for a future event (an intentional
    // $0 stays $0) and the remaining reserve for an already-received one.
    return Math.max(0, recommendation.eventShortfall);
  }, [recommendation]);
  /** True over-withholding only — never a $0 historical event. */
  const isEventOverWithheld = !!recommendation && recommendation.signedRecommendation < -0.5;


  /**
   * Per-company cash-flow treatment of employer contributions. Classification
   * is untouched; these flags only decide whether the employer amount reduces
   * the net cash received. Both default OFF.
   */
  const employerReducesPaycheck = useMemo(() => {
    const company = getCompanyByFormValue(incomeForm.company);
    const filingType = normalizeFilingType(
      incomeForm.income_type || company?.companyType || "1099_schedule_c"
    );
    return resolveEmployerPaycheckReduction(filingType, company?.advancedFieldVisibility);
  }, [companies, incomeForm.company, incomeForm.income_type]);

  /**
   * Retirement funding methods of the payment in the form: the user's pick,
   * else the methods saved on the payment, else the company defaults (new
   * payment) or the legacy behaviour (saved payment with none).
   */
  const incomeFunding = useMemo(() => {
    const company = getCompanyByFormValue(incomeForm.company);
    const filingType = normalizeFilingType(incomeForm.income_type || company?.companyType || "1099_schedule_c");
    return resolveFormFunding({
      chosen: { employee: incomeForm.funding_employee, employer: incomeForm.funding_employer },
      defaults: editingIncomeTxId ? null : resolveRetirementFundingDefaults(filingType, company?.advancedFieldVisibility as any),
      employerReduces: employerReducesPaycheck.retirement,
      employeeAmount: num(incomeForm.retirement_401k),
      employerAmount: num(incomeForm.employer_retirement_contribution),
    });
  }, [companies, incomeForm.company, incomeForm.income_type, incomeForm.funding_employee, incomeForm.funding_employer, incomeForm.retirement_401k, incomeForm.employer_retirement_contribution, editingIncomeTxId, employerReducesPaycheck]);

  /** Retirement taken out before the deposit vs. funded afterwards (shared rule). */
  const incomeRetirementCash = useMemo(() => retirementCashSplit({
    employee: num(incomeForm.retirement_401k), employer: num(incomeForm.employer_retirement_contribution), funding: incomeFunding.effective,
  }), [incomeForm.retirement_401k, incomeForm.employer_retirement_contribution, incomeFunding]);

  const calculatedNet = useMemo(() => {
    if (grossIncome <= 0) return 0;
    return Math.max(0, grossIncome - num(incomeForm.taxes_withheld) - num(incomeForm.pre_tax_deductions) - incomeRetirementCash.fromDeposit - num(incomeForm.healthcare_deduction) - num(incomeForm.hsa_contribution)
      - (employerReducesPaycheck.hsa ? num(incomeForm.employer_hsa_contribution) : 0));
  }, [grossIncome, incomeForm.taxes_withheld, incomeForm.pre_tax_deductions, incomeRetirementCash, incomeForm.healthcare_deduction, incomeForm.hsa_contribution, incomeForm.employer_hsa_contribution, employerReducesPaycheck]);

  /** Change a funding method; a Net Received still equal to the estimate follows it, a typed amount is kept. */
  const setIncomeFunding = (patch: Partial<Pick<IncomeFormState, "funding_employee" | "funding_employer">>) => setIncomeForm((f) => {
    const followsEstimate = f.net_received !== "" && Math.abs(num(f.net_received) - calculatedNet) < 0.005;
    const next = { ...f, ...patch };
    if (!followsEstimate) return next;
    const after = retirementCashSplit({
      employee: num(f.retirement_401k), employer: num(f.employer_retirement_contribution),
      funding: { ee: next.funding_employee || incomeFunding.effective.ee, er: next.funding_employer || incomeFunding.effective.er },
    });
    return { ...next, net_received: String(Math.round(Math.max(0, calculatedNet + incomeRetirementCash.fromDeposit - after.fromDeposit) * 100) / 100) };
  });

  // ─── Open Income Add ───
  function openAddIncome() {
    pendingConnectRef.current = [];
    setIncomeForm(emptyIncomeForm);
    setEditingIncomeTxId(null);
    setEditingIncomeEntryId(null);
    setEditingIncomeWasUnassigned(false);
    setLinkedEntry(null);
    setAdvancedOpen(false);
    setPendingIncomeAttachments([]);
    setShowIncomeForm(true);
  }

  // ─── Open Expense Add ───
  function openAddExpense() {
    setExpenseForm(emptyExpenseForm);
    setEditingExpenseTxId(null);
    setPendingExpenseAttachments([]);
    setShowExpenseForm(true);
  }

  // ─── Open Edit (routes to correct modal) ───
  function openEdit(tx: DbTransaction) {
    const txType = (tx.transaction_type || "expense") as string;
    const linked = txType === "income" ? incomeByLinkedTx.get(tx.id) : null;

    // Resolve Net Received from a linked Plaid/imported sibling when present,
    // so older planner/manual rows without a populated `deposited_amount` still
    // hydrate the actual bank deposit into the form.
    const linkedGroupItems = tx.linked_group_id ? matchGroupsMap?.get(tx.linked_group_id) : undefined;
    const linkedSiblings = (linkedGroupItems || []).filter((it) => it.transaction.id !== tx.id);
    const grossForCmp = Math.abs(Number(tx.amount) || 0);
    const plaidSibling = txType === "income" ? (linkedSiblings.find((it) => {
      const t: any = it.transaction;
      if ((tx as any).linked_plaid_transaction_id && t.id === (tx as any).linked_plaid_transaction_id) return true;
      if (t.source_type === "plaid" || t.source_type === "merged") return true;
      if ((it as any).source === "imported") return true;
      return false;
    }) || linkedSiblings.find((it) => {
      const amt = Math.abs(Number(it.transaction.amount) || 0);
      return amt > 0 && Math.abs(amt - grossForCmp) > 0.5;
    })) : undefined;
    // A payment being reconciled against linked deposits keeps its Net
    // Received field as the EXPECTED net: partial deposits never fill it in.
    const reconciling = depositReconByTx.has(tx.id) || (tx as any).status === "merged";
    const siblingAmt = reconciling ? 0 : plaidSibling ? Math.abs(Number(plaidSibling.transaction.amount) || 0) : 0;
    const linkedPlaidAmt = reconciling ? 0 : Math.abs(Number((tx as any).linked_plaid_amount) || 0);
    // Treat a deposited_amount that exactly equals gross as a planner placeholder,
    // not as a real bank deposit (planner conversion writes gross there by default).
    const lGrossForNet = linked ? Number(linked.paycheck_amount) || 0 : Math.abs(Number(tx.amount) || 0);
    const lDepRaw = Number(linked?.deposited_amount) || 0;
    const lDepUsable = lDepRaw > 0 && Math.abs(lDepRaw - lGrossForNet) > 0.5 ? lDepRaw : 0;
    const lFedH = linked ? getCanonicalTotalFederalPayrollTaxes(linked as any) : 0;
    // The record's own figures, with the company's "reduces my paycheck"
    // setting and the payment's own "made separately" marker.
    const lCalcNet = linked
      ? calculatedNetOfRecord(linked as any, { fallbackGross: lGrossForNet, federalTotal: lFedH, treatment: cashTreatmentOf(linked as any, tx as any) })
      : 0;
    // Precedence:
    //   1) Explicit user-saved deposited_amount on the linked income_entry
    //      (source of truth — must beat any imported Plaid amount so a manual
    //      correction is never overwritten on reopen).
    //   2) Linked Plaid/imported sibling cash amount (initial fallback when
    //      no saved deposited_amount exists yet).
    //   3) Denormalized linked_plaid_amount on the canonical row.
    //   4) Calculated take-home from gross − withholding − deductions.
    const netReceivedHydrate =
      lDepUsable > 0 ? lDepUsable
      : siblingAmt > 0 ? siblingAmt
      : linkedPlaidAmt > 0 ? linkedPlaidAmt
      : lCalcNet > 0 && lCalcNet < lGrossForNet ? lCalcNet
      : 0;

    if (txType === "income") {
      setIncomeForm({
        date: tx.transaction_date,
        name: tx.vendor,
        company: (linked as any)?.source_id || tx.source_id || UNASSIGNED_COMPANY_VALUE,
        income_type: normalizeFilingType(linked?.income_type || tx.company_type || (isInterestIncomeTransaction(tx) ? "other_income" : "1099_schedule_c")),
        gross_amount: linked ? String(linked.paycheck_amount) : String(tx.amount),
        net_received: netReceivedHydrate > 0 ? String(netReceivedHydrate) : "",
        taxes_withheld: linked ? String(linked.taxes_withheld) : "",
        pre_tax_deductions: linked ? String(linked.pre_tax_deductions) : "",
        retirement_401k: linked ? String(linked.retirement_401k) : "",
        employer_retirement_contribution: linked ? String((linked as any).employer_retirement_contribution || 0) : "",
        healthcare_deduction: linked ? String((linked as any).healthcare_deduction || 0) : "",
        hsa_contribution: linked ? String((linked as any).hsa_contribution || 0) : "",
        employer_hsa_contribution: linked ? String((linked as any).employer_hsa_contribution || 0) : "",
        federal_withholding: linked ? String((linked as any).federal_withholding || 0) : "",
        state_withholding: linked ? String((linked as any).state_withholding || 0) : "",
        ss_withholding: linked ? String((linked as any).ss_withholding || 0) : "",
        medicare_withholding: linked ? String((linked as any).medicare_withholding || 0) : "",
        // Canonical Total Federal Payroll Taxes (shared wrapper).
        total_federal_payroll_taxes: linked
          ? String(getCanonicalTotalFederalPayrollTaxes(linked as any))
          : "",
        actual_withholding: String((tx as any).actual_withholding || ""),
        additional_tax_reserve: linked ? String((linked as any).additional_tax_reserve || 0) : "0",
        notes: stripPayrollDetail(stripRetirementSeparate(tx.notes || "")),
        // Saved methods (legacy "made separately" marker included); "" = legacy behaviour.
        funding_employee: readRetirementFunding((linked as any)?.notes)?.ee ?? readRetirementFunding(tx.notes)?.ee ?? "",
        funding_employer: readRetirementFunding((linked as any)?.notes)?.er ?? readRetirementFunding(tx.notes)?.er ?? "",
      });
      setEditingIncomeTxId(tx.id);
      setEditingIncomeEntryId(linked?.id || null);
      setEditingIncomeWasUnassigned(!((linked as any)?.source_id || tx.source_id));
      setLinkedEntry(linked || null);
      setAdvancedOpen(false);
      setShowIncomeForm(true);
    } else {
      setExpenseForm({
        date: tx.transaction_date,
        name: tx.vendor,
        company: tx.source_id || (companies.filter((c) => c.name === tx.entity).length === 1 ? companies.find((c) => c.name === tx.entity)?.id || "" : ""),
        // Expenses keep their sign so a refund (negative) reopens, saves and reloads as a refund.
        amount: String(txType === "expense" ? Number(tx.amount) || 0 : Math.abs(tx.amount)),
        category: tx.category,
        schedule_c_category: (tx as any).schedule_c_category || "",
        notes: tx.notes || "",
        is_transfer: txType === "transfer",
        transfer_subtype: tx.transfer_subtype || "",
      });
      setEditingExpenseTxId(tx.id);
      setShowExpenseForm(true);
    }
  }

  // ─── Save Income ───
  function saveIncome() {
    if (!incomeForm.name.trim() || !incomeForm.date) return;
    if (grossIncome <= 0) { toast.error("Gross amount is required"); return; }

    const paycheckAmt = grossIncome;
    /**
     * Hidden-field preservation: when an advanced field is currently toggled
     * OFF and not surfaced as a legacy field, fall back to the saved value
     * from the linked income entry instead of treating empty input as 0.
     * This prevents toggle changes from silently zeroing historical data.
     */
    const preserve = (key: ToggleKey, current: number, savedVal: number) =>
      showField(key) ? current : (linkedEntry ? savedVal : current);

    // The marker rides in the notes of the payment; the retirement amount itself is saved unchanged.
    // The payment's labelled payroll detail is carried from its saved notes; only the funding methods are edited here.
    const savedIncomeNotes = editingIncomeTxId ? transactions.find((t) => t.id === editingIncomeTxId)?.notes : null;
    const notesToSave = withRetirementFunding(carryPayrollDetail(incomeForm.notes, savedIncomeNotes), incomeFunding.toSave);
    const depositedAmt = preserve("net_received", num(incomeForm.net_received), linkedEntry?.deposited_amount || 0);
    // Canonical "Total Federal Payroll Taxes" = federal income tax + SS + Medicare.
    // For W-2 / S-Corp W-2 forms (where total_federal_payroll_taxes is shown),
    // this is the source of truth and is stored in `taxes_withheld`.
    // For non-W-2 forms (1099/K-1) the form's `taxes_withheld` field is shown
    // and used directly.
    const totalFederal = num(incomeForm.total_federal_payroll_taxes);
    const isW2Form = showField("federal_withholding");
    const taxWithheld = isW2Form
      ? totalFederal
      : preserve("taxes_withheld", num(incomeForm.taxes_withheld), linkedEntry?.taxes_withheld || 0);
    const preTaxDed = preserve("pre_tax_deductions", num(incomeForm.pre_tax_deductions), linkedEntry?.pre_tax_deductions || 0);
    const retirement = preserve("retirement_401k", num(incomeForm.retirement_401k), linkedEntry?.retirement_401k || 0);
    const healthcare = preserve("healthcare_deduction", num(incomeForm.healthcare_deduction), (linkedEntry as any)?.healthcare_deduction || 0);
    const hsa = preserve("hsa_contribution", num(incomeForm.hsa_contribution), (linkedEntry as any)?.hsa_contribution || 0);
    // Employer-side contributions are tracked separately and are NEVER folded
    // into the employee amounts (no double counting, no paycheck reduction).
    const employerRetirement = preserve(
      "employer_retirement_contribution",
      num(incomeForm.employer_retirement_contribution),
      (linkedEntry as any)?.employer_retirement_contribution || 0,
    );
    const employerHsa = preserve(
      "employer_hsa_contribution",
      num(incomeForm.employer_hsa_contribution),
      (linkedEntry as any)?.employer_hsa_contribution || 0,
    );
    // federal_withholding stores the federal income tax COMPONENT only
    // (NOT the combined total). The combined total lives in taxes_withheld
    // and is read everywhere via getTotalFederalPaid().
    const fedWH = preserve("federal_withholding", num(incomeForm.federal_withholding), (linkedEntry as any)?.federal_withholding || 0);
    const stateWH = preserve("state_withholding", num(incomeForm.state_withholding), (linkedEntry as any)?.state_withholding || 0);
    const applicableStateWH = taxSettings?.businessStateTaxEnabled ? stateWH : 0;
    const ssWH = preserve("ss_withholding", num(incomeForm.ss_withholding), (linkedEntry as any)?.ss_withholding || 0);
    const medicareWH = preserve("medicare_withholding", num(incomeForm.medicare_withholding), (linkedEntry as any)?.medicare_withholding || 0);
    const companyName = selectedIncomeCompany?.name || "Unassigned";
    const companyType = selectedIncomeCompany?.companyType || incomeForm.income_type || getCompanyType(incomeForm.company);
    const isUnassignedReviewedIncome = isEditingIncome && editingIncomeWasUnassigned && !selectedIncomeCompany;
    const isUnassignedInterestIncome = !selectedIncomeCompany && /\binterest\b/i.test(`${incomeForm.name} ${incomeForm.notes}`);

    // Gross income is the source of truth for revenue/tax totals.
    // Deposited (net) amount is stored separately on income_entries for matching/cashflow.
    const txAmount = paycheckAmt;

    if (isEditingIncome) {
      const oldTx = transactions.find(t => t.id === editingIncomeTxId);
      console.log("[saveIncome] Editing transaction", {
        id: editingIncomeTxId,
        oldAmount: oldTx?.amount,
        newAmount: txAmount,
        grossIncome: paycheckAmt,
        netReceived: depositedAmt,
        source_type: oldTx?.source_type,
      });

      updateMutation.mutate({
        id: editingIncomeTxId!,
        transaction_date: incomeForm.date,
        vendor: incomeForm.name,
        amount: txAmount,
        category: "Income",
        entity: companyName,
        company_type: companyType,
        source_id: selectedIncomeCompany?.id || null,
        needs_review: isUnassignedReviewedIncome || isUnassignedInterestIncome,
        excluded_from_reports: selectedIncomeCompany ? false : (isUnassignedReviewedIncome || isUnassignedInterestIncome ? true : (oldTx?.excluded_from_reports ?? false)),
        notes: notesToSave,
        actual_withholding: num(incomeForm.actual_withholding),
        withholding_saved: num(incomeForm.actual_withholding) > 0,
        // Records that failed to load never overwrite the saved recommendation with $0.
        ...(reservePreview.status === "ready" ? { recommended_withholding: recommendedWithholding } : {}),
      } as any, {
        onSuccess: (data) => {
          console.log("[saveIncome] Update succeeded", data);
          // Now update the linked income entry if present
          // Keep taxes_withheld as employer-only; actual_withholding is saved separately on the transaction
          const effectiveWithheld = taxWithheld;
          const rec = getIncomeRec({
            isFutureOpportunity: incomeEntryIsFutureOpportunity,
            grossIncome: paycheckAmt,
            incomeType: companyType,
            federalWithheld: effectiveWithheld,
            stateWithheld: applicableStateWH,
            retirement401k: retirement,
            employerRetirement401k: employerRetirement,
            preTaxDeductions: preTaxDed,
            federalOnlyDeductions: healthcare + hsa,
            companyId: selectedIncomeCompany?.id ?? null,
            applyBusinessStateTax: selectedIncomeCompany?.applyBusinessStateTax ?? true,
            includeSETaxInRecommendation: selectedIncomeCompany?.includeSETaxInRecommendation ?? true,
      k1TaxTreatment: selectedIncomeCompany?.k1TaxTreatment ?? null,
            isSelfEmploymentTaxable: isSelfEmploymentTaxableOverride,
          });
          if (editingIncomeEntryId) {
            updateIncomeMutation.mutate({
              id: editingIncomeEntryId,
              name: incomeForm.name,
              company: companyName,
              source_id: selectedIncomeCompany?.id || null,
              income_type: companyType,
              income_date: incomeForm.date,
              paycheck_amount: paycheckAmt,
              deposited_amount: depositedAmt,
              taxes_withheld: effectiveWithheld,
              pre_tax_deductions: preTaxDed,
              retirement_401k: retirement,
              healthcare_deduction: healthcare,
              hsa_contribution: hsa,
        employer_hsa_contribution: employerHsa,
        employer_retirement_contribution: employerRetirement,
              federal_withholding: fedWH,
              state_withholding: stateWH,
              ss_withholding: ssWH,
              medicare_withholding: medicareWH,
              notes: notesToSave,
              additional_tax_reserve: num(incomeForm.additional_tax_reserve),
              ...recommendationSnapshotFields(rec, { keepSaved: incomeRecStatus !== "ready", unavailable: incomeRecStatus !== "ready" }),
            } as any);
          } else {
            // No income_entry exists yet (e.g. imported Plaid tx) — create one
            (async () => {
              try {
                const { data: { user } } = await supabase.auth.getUser();
                if (!user) return;
                const orgId = await getUserOrgId();
                const { data: created, error } = await supabase.from("income_entries").insert({
                  user_id: user.id,
                  organization_id: orgId,
                  name: incomeForm.name,
                  company: companyName,
              source_id: selectedIncomeCompany?.id || null,
                  income_type: toCanonicalIncomeType(companyType),
                  income_date: incomeForm.date,
                  paycheck_amount: paycheckAmt,
                  deposited_amount: depositedAmt,
                  taxes_withheld: effectiveWithheld,
                  pre_tax_deductions: preTaxDed,
                  retirement_401k: retirement,
                  healthcare_deduction: healthcare,
              hsa_contribution: hsa,
        employer_hsa_contribution: employerHsa,
        employer_retirement_contribution: employerRetirement,
                  federal_withholding: fedWH,
                  state_withholding: stateWH,
                  ss_withholding: ssWH,
                  medicare_withholding: medicareWH,
                  notes: notesToSave,
                  status: "received",
                  linked_transaction_id: editingIncomeTxId,
                  additional_tax_reserve: num(incomeForm.additional_tax_reserve),
                  // A new detail row: unavailable records are stored as such, never as $0 / on track.
                  ...recommendationSnapshotFields(rec, { keepSaved: false, unavailable: incomeRecStatus !== "ready" }),
                } as any).select("id").single();
                if (error) {
                  console.error("[saveIncome] Failed to create income_entry", error);
                  toast.error("Saved transaction but failed to save detailed fields");
                } else {
                  console.log("[saveIncome] Created new income_entry for tx", editingIncomeTxId);
                  // Canonical payroll HSA sync — matches useAddIncome path
                  // so an HSA amount entered from the Business Activity
                  // editor always produces a payroll HSA ledger row.
                  const newIeId = (created as { id: string } | null)?.id;
                  if (newIeId && Number(hsa || 0) > 0) {
                    await syncIncomeEntryHsa({
                      incomeEntryId: newIeId,
                      userId: user.id,
                      organizationId: orgId,
                      amount: Number(hsa || 0),
                      contributionDate: incomeForm.date,
                      companyId: selectedIncomeCompany?.id || null,
                      existingHsaId: null,
                    });
                  }
                  queryClient.invalidateQueries({ queryKey: ["income_entries"] });
                  queryClient.invalidateQueries({ queryKey: ["hsa_contributions"] });
                }
              } catch (e) {
                console.error("[saveIncome] Error creating income_entry", e);
              }
            })();
          }
          setShowIncomeForm(false);
          setIncomeForm(emptyIncomeForm);
          setEditingIncomeTxId(null);
          setEditingIncomeEntryId(null);
        },
        onError: (err) => {
          console.error("[saveIncome] Update failed", err);
          toast.error("Failed to save: " + err.message);
        },
      });
      return; // Don't close modal yet — onSuccess handles it
    } else {
      const rec = getIncomeRec({
        isFutureOpportunity: incomeEntryIsFutureOpportunity,
        grossIncome: paycheckAmt,
        incomeType: companyType,
        federalWithheld: taxWithheld,
        stateWithheld: applicableStateWH,
        retirement401k: retirement,
        employerRetirement401k: employerRetirement,
        preTaxDeductions: preTaxDed,
        federalOnlyDeductions: healthcare + hsa,
        companyId: selectedIncomeCompany?.id ?? null,
        applyBusinessStateTax: selectedIncomeCompany?.applyBusinessStateTax ?? true,
        includeSETaxInRecommendation: selectedIncomeCompany?.includeSETaxInRecommendation ?? true,
      k1TaxTreatment: selectedIncomeCompany?.k1TaxTreatment ?? null,
        isSelfEmploymentTaxable: isSelfEmploymentTaxableOverride,
      });

      const payload: Partial<IncomeEntry> = {
        name: incomeForm.name,
        company: companyName,
        source_id: selectedIncomeCompany?.id || null,
        income_type: companyType,
        income_date: incomeForm.date,
        paycheck_amount: paycheckAmt,
        deposited_amount: depositedAmt,
        taxes_withheld: taxWithheld,
        pre_tax_deductions: preTaxDed,
        retirement_401k: retirement,
        healthcare_deduction: healthcare,
              hsa_contribution: hsa,
        employer_hsa_contribution: employerHsa,
        employer_retirement_contribution: employerRetirement,
        federal_withholding: fedWH,
        state_withholding: stateWH,
        ss_withholding: ssWH,
        medicare_withholding: medicareWH,
        notes: notesToSave,
        additional_tax_reserve: num(incomeForm.additional_tax_reserve),
        // Unavailable records are stored as such, never as a calculated $0 / on track.
        ...recommendationSnapshotFields(rec, { keepSaved: false, unavailable: incomeRecStatus !== "ready" }),
        // Pass the canonical visible recommendation through so useAddIncome
        // preserves it on the transaction row (avoids legacy 35% overwrite).
        recommended_withholding: recommendedWithholding,
        // "Amount you're saving for taxes" — voluntary reserve stored on the
        // transaction row so it flows into Tax Overview "Saved/reserved but
        // not paid" via buildQuarterRecommendation (tx.actual_withholding).
        actual_withholding: num(incomeForm.actual_withholding),
        // Deposits chosen in "Connect to Payment": saved and linked as one step.
        ...(pendingConnectRef.current.length > 0 ? { connect_deposit_ids: [...pendingConnectRef.current] } : {}),
      } as any;

      const showModal2 = true;
      const savedPayrollUnfunded = incomeEntryIsFutureOpportunity ? eventPayrollFunding.unfunded : 0;

      addIncomeMutation.mutate(payload, {
        onSuccess: (result) => {
          // Flush any locally staged receipts to the new transaction.
          const newTxId = (result as { transactionId?: string | null } | undefined)?.transactionId || null;
          pendingConnectRef.current = [];
          const newEntryId =
            (result as { incomeEntryId?: string | null } | undefined)?.incomeEntryId || null;
          setSavedEntryId(newEntryId);
          if (newTxId && pendingIncomeAttachments.length > 0) {
            uploadAttachments.mutate({
              transactionId: newTxId,
              companyId: selectedIncomeCompany?.id || null,
              files: pendingIncomeAttachments,
            });
          }
          setPendingIncomeAttachments([]);
          if (savedPayrollUnfunded > 0.005) {
            // A genuinely unfunded obligation is named, never folded into the reserve ask.
            toast.warning(
              `${fmt(savedPayrollUnfunded)} of federal tax on this income is assigned to paycheck withholding but isn't funded by your remaining paychecks.`,
            );
          }
          if (showModal2) {
            // Per-transaction reminder: nudge only if saved < 90% of rec.
            // Uses the SAME canonical recommendation the modal displayed so the
            // prompt can never disagree with the form for the same transaction.
            // Canonical event outputs only (same result that was persisted).
            // SS/Medicare are never savings; state credit is the capped one.
            const { recommended, saved: actualSaved } = rec
              ? buildReminderComparison(
                  { ...rec, isFutureOpportunity: incomeEntryIsFutureOpportunity },
                  {
                    additionalTaxReserve: num(incomeForm.additional_tax_reserve),
                    actualWithholding: num(incomeForm.actual_withholding),
                  },
                )
              : { recommended: 0, saved: 0 };
            if (canAdvancedSavings && recommended > 0 && actualSaved < recommended * 0.9) {
              setSavedEntryTitle(incomeForm.name);
              setReminderRecommended(recommended);
              setReminderActualSaved(actualSaved);
              // Status must judge compliance with recommendations that existed
              // BEFORE this new income event; the brand-new recommendation is
              // excluded so a moved target reads "estimate increased".
              setReminderStatus(
                getCatchUpExcludingEntry(newEntryId, {
                  additionalQuarterTarget: recommended,
                }).recommendationStatus ?? rec?.coverageStatus,
              );

              setShowRecommendation(true);
            }
          }
        },
      });
    }

    setShowIncomeForm(false);
    setIncomeForm(emptyIncomeForm);
    setEditingIncomeTxId(null);
    setEditingIncomeEntryId(null);
    setPendingIncomeAttachments([]);
  }

  // ─── Save Expense / Transfer ───
  function saveExpense() {
    if (!expenseForm.name.trim() || !expenseForm.date) return;
    const amount = num(expenseForm.amount);
    if (amount === 0) return;
    if (!expenseForm.is_transfer && !selectedExpenseCompany) { toast.error("Please select a company"); return; }
    const scheduleCMapping = expenseForm.is_transfer ? null : mapToScheduleC(expenseForm.category);
    const hasScheduleCMapping = !!scheduleCMapping && SCHEDULE_C_CATEGORIES.some((c) => c.value === scheduleCMapping);
    if (!expenseForm.is_transfer && (!expenseForm.category || !hasScheduleCMapping)) {
      toast.error("Please choose a valid Schedule C category before saving");
      return;
    }

    const flushAttachmentsTo = (newTxId: string) => {
      if (pendingExpenseAttachments.length === 0) return;
      uploadAttachments.mutate({
        transactionId: newTxId,
        companyId: selectedExpenseCompany?.id || null,
        files: pendingExpenseAttachments,
      });
    };

    if (expenseForm.is_transfer) {
      if (isEditingExpense) {
        updateMutation.mutate({
          id: editingExpenseTxId!,
          transaction_date: expenseForm.date,
          vendor: expenseForm.name,
          amount,
          category: "Transfer",
          notes: expenseForm.notes,
          transaction_type: "transfer",
          transfer_subtype: expenseForm.transfer_subtype || null,
          entity: selectedExpenseCompany?.name || "Unassigned",
          source_id: selectedExpenseCompany?.id || null,
          company_type: selectedExpenseCompany?.companyType || "",
          excluded_from_reports: true,
        } as any);
      } else {
        addMutation.mutate({
          transaction_date: expenseForm.date,
          vendor: expenseForm.name,
          amount,
          category: "Transfer",
          notes: expenseForm.notes,
          transaction_type: "transfer",
          transfer_subtype: expenseForm.transfer_subtype || null,
          entity: selectedExpenseCompany?.name || "Unassigned",
          source_id: selectedExpenseCompany?.id || null,
          company_type: selectedExpenseCompany?.companyType || "",
          excluded_from_reports: true,
        } as any, {
          onSuccess: (data) => {
            const id = (data as { id?: string } | undefined)?.id;
            if (id) flushAttachmentsTo(id);
          },
        });
      }
    } else {
      if (isEditingExpense) {
        updateMutation.mutate({
          id: editingExpenseTxId!,
          transaction_date: expenseForm.date,
          vendor: expenseForm.name,
          amount,
          category: expenseForm.category,
          schedule_c_category: scheduleCMapping,
          notes: expenseForm.notes,
          entity: selectedExpenseCompany?.name || "Unassigned",
          source_id: selectedExpenseCompany?.id || null,
          company_type: selectedExpenseCompany?.companyType || "",
          needs_review: false,
        } as any);
      } else {
        addMutation.mutate({
          transaction_date: expenseForm.date,
          vendor: expenseForm.name,
          amount,
          category: expenseForm.category,
          schedule_c_category: scheduleCMapping,
          notes: expenseForm.notes,
          transaction_type: "expense",
          entity: selectedExpenseCompany?.name || "Unassigned",
          source_id: selectedExpenseCompany?.id || null,
          company_type: selectedExpenseCompany?.companyType || "",
          needs_review: false,
        } as any, {
          onSuccess: (data) => {
            const id = (data as { id?: string } | undefined)?.id;
            if (id) flushAttachmentsTo(id);
          },
        });
      }
    }

    setShowExpenseForm(false);
    setExpenseForm(emptyExpenseForm);
    setEditingExpenseTxId(null);
    setPendingExpenseAttachments([]);
  }

  function confirmDelete(id: string) { setDeleteTxId(id); }
  function executeDelete() {
    if (!deleteTxId) return;
    deleteMutation.mutate(deleteTxId);
    setDeleteTxId(null);
    if (editingIncomeTxId === deleteTxId) { setShowIncomeForm(false); setEditingIncomeTxId(null); }
    if (editingExpenseTxId === deleteTxId) { setShowExpenseForm(false); setEditingExpenseTxId(null); }
  }

  function exportCSV() {
    const headers = ["Date", "Transaction", "Amount", "Net Received", "Type", "Category"];
    const rows = filtered.map((t) => {
      const type = (t.transaction_type || "expense");
      const isIncomeTx = type === "income";
      const gross = Math.abs(Number(t.amount) || 0);
      // Expenses export signed: a refund (negative expense) exports as a positive credit.
      const displayAmt = type === "expense" ? -(Number(t.amount) || 0) : gross;
      const typeLabel = type === "income" ? "Income" : type === "transfer" ? "Transfer" : "Expense";

      // Net Received precedence — resolved via the shared helper so CSV
      // exports stay in lockstep with the edit modal and transaction detail.
      // Only meaningful for income rows; expenses/transfers get "" so tax
      // math never sees a spurious value in downstream consumers.
      let netReceivedCol: string | number = "";
      if (isIncomeTx) {
        const linked = incomeByLinkedTx.get(t.id);
        const groupItems = t.linked_group_id ? matchGroupsMap?.get(t.linked_group_id) : undefined;
        const siblings = (groupItems || []).filter((it) => it.transaction.id !== t.id);
        const linkedPlaidAmt = Math.abs(Number((t as any).linked_plaid_amount) || 0);
        const plaidSibling =
          siblings.find((it) => {
            const st: any = it.transaction;
            if ((t as any).linked_plaid_transaction_id && st.id === (t as any).linked_plaid_transaction_id) return true;
            if (st.source_type === "plaid") return true;
            if (st.source_type === "merged") return true;
            if ((it as any).source === "imported") return true;
            return false;
          }) ||
          siblings.find((it) => {
            const amt = Math.abs(Number(it.transaction.amount) || 0);
            return amt > 0 && Math.abs(amt - gross) > 0.5;
          });
        const siblingAmt = linkedDepositsTotal(t.id) ?? (plaidSibling ? Math.abs(Number(plaidSibling.transaction.amount) || 0) : 0);

        if (linked) {
          const lGross = Number(linked.paycheck_amount) || 0;
          const lFed = getCanonicalTotalFederalPayrollTaxes(linked as any);
          const lState = Number((linked as any).state_withholding) || 0;
          const lPreTax = Number(linked.pre_tax_deductions) || 0;
          const l401 = Number(linked.retirement_401k) || 0;
          const lHsa = Number((linked as any).hsa_contribution) || 0;
          const lHealth = Number((linked as any).healthcare_deduction) || 0;
          const lOther = Number((linked as any).other_deductions) || 0;
          const calcNet = calculatedNetOfRecord(linked as any, { fallbackGross: lGross, federalTotal: lFed, treatment: cashTreatmentOf(linked as any, t as any) });
          netReceivedCol = resolveNetReceived({
            gross: lGross,
            savedDeposited: (linked as any).deposited_amount,
            siblingAmount: siblingAmt,
            linkedPlaidAmount: linkedPlaidAmt,
            calculatedNet: calcNet,
          });
        } else {
          netReceivedCol = resolveNetReceived({
            gross,
            siblingAmount: siblingAmt,
            linkedPlaidAmount: linkedPlaidAmt,
          });
        }
      }

      return [t.transaction_date, t.vendor, displayAmt, netReceivedCol, typeLabel, t.category];
    });
    const csv = toCsv([headers, ...rows]);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "transactions.csv"; a.click();
    URL.revokeObjectURL(url);
  }


  const { data: ytdMileage = [] } = useMileageYTD(selectedYear);

  const summaryStats = useMemo(() => {
    // CANONICAL EXCLUSION: personal / excluded / transfer rows never count
    // toward business revenue or deductible business expense. Unassigned or
    // auto-assigned (Plaid, un-edited) bank interest is also excluded — it
    // only counts as business income when the user explicitly assigns it.
    // W-2 income is never business activity.
    //
    // BUSINESS ACTIVITY SCOPE: includes 1099 / Schedule C business income
    // AND active K-1 partnership business income. Both flow through here
    // because they are the operating business activity for a physician
    // (sole proprietorship + partnership distributions). Passive interest,
    // personal items, transfers, and W-2 wages are excluded.
    //
    // Canonical math lives in `computeBusinessSummary` so Dashboard and
    // Business Activity cannot drift on Revenue / Deductions / Profit.
    const shared = computeBusinessSummary({
      transactions: filtered,
      mileageEntries: ytdMileage,
      companies,
      companyFilter: filterCompany,
      // Actual only: unconfirmed estimates and rows dated after today are out.
      asOf: actualAsOf,
      // Year-to-date summary rows count at what is left after recorded income
      // replaced their share (same amounts as the tax estimate).
      ytdMirrorAmounts,
      confirmedGrossAmounts,
    });
    // Owner deductions from K-1 income entries (reduce taxable income, not profit)
    const ownerDeds = (incomeEntries || [])
      .filter((e) =>
        normalizeFilingType(e.income_type) === "k1_partnership" &&
        !!e.source_id &&
        companyById.has(e.source_id) &&
        (filterCompany === "all" || e.source_id === filterCompany)
      )
      .reduce((s, e) => s + Number((e as any).healthcare_deduction || 0) + Number(e.retirement_401k || 0) + Number(e.pre_tax_deductions || 0), 0);
    return {
      revenue: shared.revenue,
      expenses: shared.deductions,
      txExpenses: shared.txExpenses,
      mileageDeduction: shared.mileageDeduction,
      profit: shared.profit,
      ownerDeductions: ownerDeds,
      confirmedGrossPayments: shared.confirmedGrossPayments,
      confirmedGrossOverDeposits: shared.confirmedGrossOverDeposits,
    };
  }, [filtered, incomeEntries, ytdMileage, filterCompany, companyById, companies, ytdMirrorAmounts, actualAsOf, confirmedGrossAmounts]);

  if (isLoading) {
    return <div className="flex items-center justify-center py-20 text-muted-foreground">Loading…</div>;
  }

  return (
    <div className="space-y-4 max-w-4xl w-full mx-auto min-w-0">
      {/* Header row — Export moved into Filters & Export accordion */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-xl font-semibold text-foreground">Business Activity</h1>
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 sm:justify-end">
          <Button variant="outline" size="sm" onClick={openAddIncome} className="gap-1.5 w-full sm:w-auto" data-testid="ba-add-income">
            <DollarSign className="h-3.5 w-3.5" /> Add Income
          </Button>

          <Button size="sm" onClick={openAddExpense} className="gap-1.5 w-full sm:w-auto">
            <Receipt className="h-3.5 w-3.5" /> Add Expense
          </Button>
        </div>
      </div>

      {/* Primary focus: Business Profit hero card */}
      <div className="rounded-xl border border-border bg-card p-6 sm:p-8 text-center shadow-sm">
        <p className="text-sm font-medium text-muted-foreground">Business Profit</p>
        <p className={`mt-3 text-4xl sm:text-5xl font-bold tracking-tight ${summaryStats.profit >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>
          {fmt(summaryStats.profit)}
        </p>
      </div>

      {/* Revenue + Deductions row */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground mb-1">Business Revenue</p>
          <p className="text-lg sm:text-xl font-bold text-card-foreground">{fmt(summaryStats.revenue)}</p>
          {summaryStats.confirmedGrossPayments > 0 && (
            <p className="mt-1 text-xs text-muted-foreground" data-testid="confirmed-gross-note">
              {summaryStats.confirmedGrossPayments === 1 ? "1 merged payment is" : `${summaryStats.confirmedGrossPayments} merged payments are`} counted at confirmed gross pay, {fmt(Math.abs(summaryStats.confirmedGrossOverDeposits))} {summaryStats.confirmedGrossOverDeposits >= 0 ? "more" : "less"} than the bank deposits listed below.
            </p>
          )}
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-1 mb-1">
            <p className="text-xs font-medium text-muted-foreground">Recorded Expenses</p>
            {summaryStats.mileageDeduction > 0 && (
              <TooltipProvider delayDuration={150}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type="button" aria-label="Deduction details" className="text-muted-foreground hover:text-foreground">
                      <Info className="h-3.5 w-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="max-w-xs">
                    Includes <span className="font-medium">{fmt(summaryStats.mileageDeduction)}</span> mileage deduction.
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
          </div>
          <p className="text-lg sm:text-xl font-bold text-card-foreground">{fmt(summaryStats.expenses)}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Recorded expenses and mileage only. Home office and other tax-only deductions are applied in your tax estimate.
          </p>
        </div>
      </div>



      <Collapsible open={showMobileFilters} onOpenChange={setShowMobileFilters}>
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center justify-between rounded-lg border border-border bg-card px-4 py-2.5 text-left transition-colors hover:bg-accent/30"
          >
            <span className="text-sm font-medium text-foreground">
              Filters &amp; Export
              <p data-testid="business-year-scope" className="text-xs text-muted-foreground">
                {hasExplicitDateRange
                  ? "Showing the selected date range."
                  : `Showing ${selectedYear}${yearPosition === "past" ? " · past year, recorded actuals" : yearPosition === "future" ? " · future year" : ""}. Set a date range in Filters to look across years.`}
              </p>
              {activeFilterCount > 0 && (
                <span className="ml-2 text-xs text-muted-foreground">· {activeFilterCount} active</span>
              )}
            </span>
            <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${showMobileFilters ? "rotate-180" : ""}`} />
          </button>
        </CollapsibleTrigger>

        {activeFilterCount > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-2">
            {filterCompany !== "all" && <Badge variant="secondary" className="gap-1 text-[11px]">{companyById.get(filterCompany)?.name || "Company"}<button onClick={() => setFilterCompany("all")} className="ml-0.5">×</button></Badge>}
            {filterType !== "all" && <Badge variant="secondary" className="gap-1 text-[11px] capitalize">{filterType}<button onClick={() => setFilterType("all")} className="ml-0.5">×</button></Badge>}
            {filterSource !== "all" && <Badge variant="secondary" className="gap-1 text-[11px]">{filterSource === "plaid" ? "Imported" : filterSource === "merged" ? "Linked" : "Manual"}<button onClick={() => setFilterSource("all")} className="ml-0.5">×</button></Badge>}
            {filterReview !== "all" && <Badge variant="secondary" className="gap-1 text-[11px]">Needs Review<button onClick={() => setFilterReview("all")} className="ml-0.5">×</button></Badge>}
            {filterPlanner !== "all" && <Badge variant="secondary" className="gap-1 text-[11px]">From Planner<button onClick={() => setFilterPlanner("all")} className="ml-0.5">×</button></Badge>}
            {(filterDateFrom || filterDateTo) && <Badge variant="secondary" className="gap-1 text-[11px]">{filterDateFrom || "Start"}–{filterDateTo || "End"}<button onClick={() => { setFilterDateFrom(""); setFilterDateTo(""); }} className="ml-0.5">×</button></Badge>}
            
          </div>
        )}

        <CollapsibleContent>
          <div className="mt-2 rounded-lg border border-border bg-card p-4 space-y-4">
            {/* Search bar — at the top of the Filters & Export section */}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Search transactions…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Transaction type</Label>
              <div className="flex gap-1 rounded-lg border border-border p-0.5 bg-muted/30 w-full sm:w-fit">
                {(["all", "income", "expense", "transfer"] as const).map((tab) => {
                  const active = filterType === tab;
                  const activeTone =
                    tab === "income"
                      ? `${txTone("income").pill} shadow-sm`
                      : tab === "expense"
                        ? `${txTone("expense").pill} shadow-sm`
                        : tab === "transfer"
                          ? `${txTone("transfer").pill} shadow-sm`
                          : "bg-background text-foreground shadow-sm";
                  return (
                    <button
                      key={tab}
                      onClick={() => setFilterType(tab)}
                      className={`flex-1 sm:flex-initial px-3 py-1.5 text-xs font-medium rounded-md transition-colors capitalize ${
                        active ? activeTone : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {tab === "all" ? "All" : tab === "income" ? "Income" : tab === "expense" ? "Expenses" : "Transfers"}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Company / business</Label>
                <Select value={filterCompany} onValueChange={setFilterCompany}>
                  <SelectTrigger className="h-9 text-xs"><SelectValue placeholder="All Companies" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Companies</SelectItem>
                    {companyFilterOptions.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Source</Label>
                <Select value={filterSource} onValueChange={(v) => setFilterSource(v as any)}>
                  <SelectTrigger className="h-9 text-xs"><SelectValue placeholder="All Sources" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Sources</SelectItem>
                    <SelectItem value="manual">Manual</SelectItem>
                    <SelectItem value="plaid">Imported</SelectItem>
                    <SelectItem value="merged">Linked</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Date range</Label>
              <div className="grid grid-cols-[1fr_auto_1fr] gap-2 items-center">
                <DateField value={filterDateFrom} onChange={setFilterDateFrom} />
                <span className="text-xs text-muted-foreground">to</span>
                <DateField value={filterDateTo} onChange={setFilterDateTo} />
              </div>
            </div>

            <div className="space-y-2.5">
              {needsReviewCount > 0 && (
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="flt-needs-review" className="text-xs text-muted-foreground">Needs review only ({needsReviewCount})</Label>
                  <Switch id="flt-needs-review" checked={filterReview === "needs_review"} onCheckedChange={(v) => setFilterReview(v ? "needs_review" : "all")} />
                </div>
              )}
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="flt-from-planner" className="text-xs text-muted-foreground">From Planner only</Label>
                <Switch id="flt-from-planner" checked={filterPlanner === "from_planner"} onCheckedChange={(v) => setFilterPlanner(v ? "from_planner" : "all")} />
              </div>
              <div>
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="flt-hide-transfers" className="text-xs text-muted-foreground">Hide account transfers</Label>
                  <Switch
                    id="flt-hide-transfers"
                    data-testid="flt-hide-transfers"
                    checked={hideTransfers}
                    onCheckedChange={(v) => setHideTransfers(!!v)}
                  />
                </div>
                <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                  Account transfers move money between accounts and do not affect business profit or tax calculations.
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2 pt-3 border-t border-border">
              <Button variant="ghost" size="sm" className="sm:flex-1" onClick={clearAdvancedFilters}>
                Clear filters
              </Button>
              <Button variant="outline" size="sm" className="sm:flex-1 gap-1.5" onClick={exportCSV}>
                <Download className="h-3.5 w-3.5" /> Export Data
              </Button>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>

      {/* Bulk Actions Bar (desktop). On mobile we use the dedicated selection bar below. */}
      {selectedIds.size > 0 && (
        <div className="sticky top-0 z-30 hidden sm:flex flex-col sm:flex-row items-start sm:items-center gap-2 sm:gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-2.5 shadow-sm">
          <span className="text-sm font-medium text-foreground whitespace-nowrap">{selectedIds.size} selected</span>
          <div className="flex gap-2 flex-wrap flex-1">
            <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => {
              bulkUpdateMutation.mutate({ ids: [...selectedIds], updates: { needs_review: false } as any });
              setSelectedIds(new Set());
            }}>
              <CheckCircle2 className="h-3 w-3" /> Mark Reviewed
            </Button>
            <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => setShowBulkCategory(true)}>
              <Tag className="h-3 w-3" /> Categorize
            </Button>
            <Button variant="outline" size="sm" className="h-7 text-xs gap-1 text-destructive hover:text-destructive border-destructive/30" onClick={() => setShowBulkDeleteConfirm(true)}>
              <Trash2 className="h-3 w-3" /> Delete
            </Button>
            <Select value={bulkCompany} onValueChange={(v) => {
              const company = companyById.get(v);
              if (!company) return;
              bulkUpdateMutation.mutate({ ids: [...selectedIds], updates: { entity: company.name, source_id: company.id, company_type: company.companyType, needs_review: false } as any });
              setBulkCompany("");
              setSelectedIds(new Set());
            }}>
              <SelectTrigger className="w-[160px] h-7 text-xs">
                <SelectValue placeholder="Assign Company" />
              </SelectTrigger>
              <SelectContent>
                {businessCompanies.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.name} ({getFilingMeta(c.companyType).shortLabel})</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => {
              bulkUpdateMutation.mutate({ ids: [...selectedIds], updates: { excluded_from_reports: true, needs_review: false } as any });
              setSelectedIds(new Set());
            }}>
              <EyeOff className="h-3 w-3" /> Exclude
            </Button>
            <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => {
              bulkUpdateMutation.mutate({ ids: [...selectedIds], updates: { transaction_type: "transfer", transfer_subtype: "account_transfer", category: "Transfer", excluded_from_reports: true, needs_review: false } as any });
              setSelectedIds(new Set());
            }}>
              <ArrowLeftRight className="h-3 w-3" /> Transfer
            </Button>
            {selectedIds.size >= 2 && (
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1"
                disabled={createMatchGroup.isPending}
                onClick={() => {
                  if (connectSelection.allIncome) { setConnectOpen(true); return; }
                  createMatchGroup.mutate(
                    { transactionIds: [...selectedIds] },
                    { onSuccess: () => setSelectedIds(new Set()) },
                  );
                }}
              >
                <Link2 className="h-3 w-3" /> {connectSelection.allIncome ? "Connect to Payment" : `Link ${selectedIds.size}`}
              </Button>
            )}
          </div>
          <Button variant="ghost" size="sm" className="h-7 text-xs whitespace-nowrap" onClick={() => setSelectedIds(new Set())}>
            Clear Selection
          </Button>
        </div>
      )}

      <DepositDiscrepancyAlert
        records={depositDiscrepancies}
        onOpen={(rec) => {
          const target = rawTransactions.find((t) => t.id === rec.canonicalId);
          if (target) setDetailTx(target);
        }}
      />

      {legacyExpenseReviewQueue.length > 0 && (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="flex flex-col gap-1 border-b border-border bg-muted/30 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-card-foreground">Needs Review: assign legacy expenses</h2>
              <p className="text-xs text-muted-foreground">
                These expenses do not have a company ID yet. Assign each one to the exact entity/tax type.
              </p>
            </div>
            <Badge variant="outline" className="w-fit text-xs">{legacyExpenseReviewQueue.length} item{legacyExpenseReviewQueue.length === 1 ? "" : "s"}</Badge>
          </div>
          <div className="divide-y divide-border">
            {legacyExpenseReviewQueue.map((tx) => (
              <div key={tx.id} className="grid gap-3 px-4 py-3 sm:grid-cols-[90px_1fr_110px_260px] sm:items-center">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatDateShort(tx.transaction_date)}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-card-foreground">{tx.vendor || "Legacy expense"}</p>
                  <p className="truncate text-xs text-muted-foreground">Current label: {getTransactionCompanyLabel(tx)}</p>
                </div>
                <span className="text-sm font-semibold text-card-foreground tabular-nums sm:text-right">-{fmt(Math.abs(tx.amount))}</span>
                <Select onValueChange={(companyId) => assignLegacyExpense(tx.id, companyId)} disabled={updateMutation.isPending}>
                  <SelectTrigger className="h-9 w-full text-xs">
                    <SelectValue placeholder="Assign entity / tax type" />
                  </SelectTrigger>
                  <SelectContent>
                    {businessCompanies.map((company) => (
                      <SelectItem key={company.id} value={company.id}>
                        {company.name} — {getFilingMeta(company.companyType).shortLabel}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
        </div>
      )}

      {unassignedInterestReviewQueue.length > 0 && (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="flex flex-col gap-1 border-b border-border bg-muted/30 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-card-foreground">Needs Review: interest income</h2>
              <p className="text-xs text-muted-foreground">
                Bank interest is taxable interest by default and is excluded from business profit unless you explicitly assign it.
              </p>
            </div>
            <Badge variant="outline" className="w-fit text-xs">{unassignedInterestReviewQueue.length} item{unassignedInterestReviewQueue.length === 1 ? "" : "s"}</Badge>
          </div>
          <div className="divide-y divide-border">
            {unassignedInterestReviewQueue.map((tx) => (
              <div key={tx.id} className="grid gap-3 px-4 py-3 sm:grid-cols-[90px_1fr_110px_140px] sm:items-center">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatDateShort(tx.transaction_date)}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-card-foreground">{tx.vendor || "Interest income"}</p>
                  <p className="truncate text-xs text-muted-foreground">Current company: {getTransactionCompanyLabel(tx)}</p>
                </div>
                <span className="text-sm font-semibold text-card-foreground tabular-nums sm:text-right">{fmt(Math.abs(tx.amount))}</span>
                <Button variant="outline" size="sm" onClick={() => markInterestIncomeForReview(tx.id)} disabled={updateMutation.isPending}>
                  Mark Review
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Banking-style table */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        {/* Mobile Select All — only when actively in selection mode */}
        {mobileSelectionMode && (
          <div className="flex sm:hidden items-center justify-between gap-2 px-4 py-2 border-b border-border bg-primary/5">
            <span className="text-xs font-medium text-foreground">
              Selecting transactions to link
            </span>
            <button
              type="button"
              className="text-xs font-medium text-muted-foreground hover:text-foreground"
              onClick={exitMobileSelection}
            >
              Done
            </button>
          </div>
        )}
        {/* Table header */}
        <div className="hidden sm:grid sm:grid-cols-[28px_85px_1fr_85px_100px_65px_65px_95px_36px] gap-2 px-4 py-2.5 border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground uppercase tracking-wide items-center">
          <Checkbox
            checked={selectedIds.size === filtered.length && filtered.length > 0 ? true : selectedIds.size > 0 ? "indeterminate" : false}
            onCheckedChange={() => {
              if (selectedIds.size === filtered.length) setSelectedIds(new Set());
              else setSelectedIds(new Set(filtered.map((t) => t.id)));
            }}
          />
          <span>Date</span>
          <span>Transaction</span>
          <span>Company</span>
          <span className="text-right">Amount</span>
          <span className="text-center">Type</span>
          <span className="text-center">Source</span>
          <span>Category</span>
          <span></span>
        </div>

        {/* Desktop rows */}
        <div className="hidden sm:block divide-y divide-border">
          {filtered.map((tx) => {
            const type = (tx.transaction_type || "expense") as string;
            const isIncomeTx = type === "income";
            const isTransferTx = type === "transfer";
            const transferLabel = isTransferTx && tx.transfer_subtype
              ? TRANSFER_SUBTYPES.find((s) => s.value === tx.transfer_subtype)?.label || "Transfer"
              : "Transfer";
            const isRefundTx = isExpenseRefund({ ...tx, transaction_type: type });
            const displayAmount = isIncomeTx ? ledgerGrossOf(tx) : isTransferTx ? Math.abs(tx.amount) : -Math.abs(tx.amount);
            const rowPayment = authoritativePayments.get(tx.id);
            const source = rowPayment ? "merged" : tx.source_type || "manual";
            const isSelected = selectedIds.has(tx.id);
            const rowRecon = isIncomeTx ? depositReconByTx.get(tx.id) : undefined;
            const rowDepositCount = rowRecon?.reconciliation.deposits.length ?? 0;
            const rowExpanded = expandedPayments.has(tx.id);

            return (
              <div key={tx.id}>
              <div
                className={`grid grid-cols-[28px_85px_1fr_85px_100px_65px_65px_95px_36px] gap-2 px-4 py-3 hover:bg-muted/30 transition-colors items-center cursor-pointer ${
                  tx.needs_review ? "bg-amber-50/30 dark:bg-amber-950/10" : ""
                } ${isSelected ? "bg-primary/5" : ""}`}
                onClick={() => setDetailTx(tx)}
              >
                <Checkbox
                  checked={isSelected}
                  onClick={(e) => e.stopPropagation()}
                  onCheckedChange={(checked) => {
                    const next = new Set(selectedIds);
                    if (checked) next.add(tx.id); else next.delete(tx.id);
                    setSelectedIds(next);
                  }}
                />
                <span className="text-sm text-muted-foreground tabular-nums">
                  {formatDateShort(tx.transaction_date)}
                </span>
                <div className="truncate">
                  <span className="text-sm font-medium text-foreground truncate flex items-center gap-1.5">
                    {rowPayment?.transaction.vendor || tx.vendor}
                    {rowDepositCount > 0 && (
                      <button
                        type="button"
                        aria-expanded={rowExpanded}
                        aria-label={`${rowExpanded ? "Hide" : "Show"} linked deposits`}
                        className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border px-1 text-[10px] font-normal text-muted-foreground hover:bg-muted"
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedPayments((prev) => {
                            const next = new Set(prev);
                            if (next.has(tx.id)) next.delete(tx.id); else next.add(tx.id);
                            return next;
                          });
                        }}
                      >
                        <ChevronDown className={`h-3 w-3 transition-transform ${rowExpanded ? "rotate-180" : ""}`} />
                        {rowDepositCount} deposit{rowDepositCount === 1 ? "" : "s"}
                      </button>
                    )}
                    {(attachmentCounts?.get(tx.id) ?? 0) > 0 && (
                      <span title={`${attachmentCounts!.get(tx.id)} attachment${attachmentCounts!.get(tx.id)! > 1 ? "s" : ""}`} className="inline-flex items-center gap-0.5 text-muted-foreground">
                        <Paperclip className="h-3 w-3" />
                        <span className="text-[10px] tabular-nums">{attachmentCounts!.get(tx.id)}</span>
                      </span>
                    )}
                    {tx.needs_review && (
                      <Badge variant="outline" className="text-[9px] px-1 py-0 border-amber-400 text-amber-600 dark:text-amber-400">Review</Badge>
                    )}
                    {isUnclassifiedIncome(tx) && (
                      <Badge variant="outline" title="No business or income type yet. Not counted as income until classified." className="text-[9px] px-1 py-0 border-amber-400 text-amber-600 dark:text-amber-400">Unclassified</Badge>
                    )}
                    {tx.excluded_from_reports && (
                      <Badge variant="outline" className="text-[9px] px-1 py-0 border-muted text-muted-foreground">Excluded</Badge>
                    )}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground truncate">
                  {getTransactionCompanyLabel(tx)}
                </span>
                <span className={`text-sm font-semibold tabular-nums text-right ${isIncomeTx ? txTone("income").amount : isTransferTx ? txTone("transfer").amount : txTone("expense").amount}`}>
                  {isIncomeTx || isRefundTx ? "+" : isTransferTx ? "" : "-"}{fmt(Math.abs(displayAmount))}{isRefundTx ? " refund" : ""}
                </span>
                <span className="text-center">
                  {(() => {
                    const t = isIncomeTx ? txTone("income") : isTransferTx ? txTone("transfer") : txTone("expense");
                    return (
                      <span className={`inline-block text-[10px] font-medium px-2 py-0.5 rounded-full ${t.pill}`}>
                        {isIncomeTx ? "Income" : isTransferTx ? transferLabel : "Expense"}
                      </span>
                    );
                  })()}
                </span>
                <span className="text-center">
                  {source === "plaid" && (
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0">Imported</Badge>
                  )}
                  {source === "merged" && (
                    <Badge variant="default" className="text-[10px] px-1.5 py-0 gap-0.5">
                      <Link2 className="h-2.5 w-2.5" />Linked
                    </Badge>
                  )}
                  {source === "manual" && (
                    <span className="text-[10px] text-muted-foreground">Manual</span>
                  )}
                </span>
                {(() => {
                  const catLabel = mapLegacyCategory(tx.category) || "Uncategorized";
                  const isUncategorized = !isIncomeTx && !isTransferTx && (!tx.category || catLabel === "Uncategorized");
                  return isUncategorized ? (
                    <span className="truncate">
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-amber-400 text-amber-600 dark:text-amber-400">
                        Uncategorized
                      </Badge>
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground truncate">{catLabel}</span>
                  );
                })()}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground" onClick={(e) => e.stopPropagation()}>
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => openEdit(editTargetOf(tx))}>
                      <Pencil className="h-4 w-4 mr-2" /> Edit
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => confirmDelete(tx.id)} className="text-destructive focus:text-destructive">
                      <Trash2 className="h-4 w-4 mr-2" /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              {rowExpanded && rowRecon && (
                <div className="border-t border-border bg-muted/20 py-3 pl-12 pr-4">
                  <ConsolidatedPaymentDetails
                    className="max-w-xl"
                    record={rowRecon}
                    gross={ledgerGrossOf(tx)}
                    entry={ledgerEntryOf(tx.id) as any}
                    treatment={cashTreatmentOf(ledgerEntryOf(tx.id) as any, tx as any)}
                    federalTotal={ledgerEntryOf(tx.id) ? getCanonicalTotalFederalPayrollTaxes(ledgerEntryOf(tx.id) as any) : undefined}
                  />
                </div>
              )}
              {/* match suggestion banner removed — use long-press multi-select instead */}
              </div>
            );
          })}
          {filtered.length === 0 && (
            <div className="px-4 py-16 text-center text-muted-foreground text-sm">
              No transactions yet. Click "+ Add Income" or "+ Add Expense" to get started.
            </div>
          )}
        </div>

        {/* Mobile rows — grouped by month */}
        <div className="sm:hidden">
          {groupByMonth(filtered, (t) => t.transaction_date).map((group) => (
            <div key={group.key}>
              <MonthHeader label={group.label} />
              <div className="divide-y divide-border">
                {group.items.map((tx) => {
                  const type = (tx.transaction_type || "expense") as string;
                  const isIncomeTx = type === "income";
                  const isTransferTx = type === "transfer";
                  const transferLabel = isTransferTx && tx.transfer_subtype
                    ? TRANSFER_SUBTYPES.find((s) => s.value === tx.transfer_subtype)?.label || "Transfer"
                    : "Transfer";
                  const displayAmount = isIncomeTx
                    ? ledgerGrossOf(tx)
                    : isTransferTx
                      ? Math.abs(tx.amount)
                      : -Math.abs(tx.amount);
                  const source = tx.source_type || "manual";
                  const kind = isIncomeTx ? "income" : isTransferTx ? "transfer" : "expense";
                  const dateStr = formatDate(tx.transaction_date);
                  // Primary badges (kept visible): type for transfers, review state
                  const badges: LedgerRowBadge[] = [];
                  if (isTransferTx) badges.push({ label: transferLabel, tone: "muted" });
                  else badges.push({ label: isIncomeTx ? "Income" : "Expense", tone: isIncomeTx ? "success" : "expense" });
                  const isRefundTx = isExpenseRefund({ ...tx, transaction_type: type });
                  if (isRefundTx) badges.push({ label: "Refund", tone: "info" });
                  if (tx.needs_review) badges.push({ label: "Review", tone: "warning" });
                  if (isUnclassifiedIncome(tx)) badges.push({ label: "Unclassified", tone: "warning" });
                  if ((tx as any).origin_type === "planner_converted") badges.push({ label: "From Planner", tone: "info" });
                  const isCatchupOrigin = (tx as any).origin_type === "ytd_catchup";
                  if (isCatchupOrigin) badges.push({ label: "YTD catch-up", tone: "info" });
                  const linkedGroupItems = tx.linked_group_id ? matchGroupsMap?.get(tx.linked_group_id) : undefined;
                  const rowPayment = authoritativePayments.get(tx.id);
                  const rowRecon = isIncomeTx ? depositReconByTx.get(tx.id) : undefined;
                  const linkedSiblings = (linkedGroupItems || []).filter((it) => it.transaction.id !== tx.id && it.transaction.id !== rowPayment?.transaction.id);
                  

                  // Secondary metadata (behind expand toggle)
                  const attCount = attachmentCounts?.get(tx.id) ?? 0;
                  const categoryLabel = isIncomeTx ? "Income" : mapLegacyCategory(tx.category) || "Uncategorized";
                  const linked = ledgerEntryOf(tx.id);
                  const deposited = Number(linked?.deposited_amount || 0);
                  const showDeposited = isIncomeTx && deposited > 0 && Math.abs(deposited - Math.abs(tx.amount)) > 0.5;
                  // Presentation only — surfaces already-stored financial fields.
                  const rowTaxesWithheld = linked
                    ? getCanonicalTotalFederalPayrollTaxes(linked as any) +
                      (Number((linked as any).state_withholding) || 0)
                    : 0;
                  const rowReserve =
                    (Number((linked as any)?.additional_tax_reserve) || 0) +
                    // A payment behind a linked deposit: its own saved-for-taxes amount, counted once.
                    (rowPayment ? savedForTaxesOfPayment(rowPayment.transaction as any, tx as any) : Number((tx as any).actual_withholding) || 0);
                  const rowRetirement =
                    (Number((linked as any)?.retirement_401k) || 0) +
                    (Number((linked as any)?.employer_retirement_contribution) || 0);
                  const rowHealthcare =
                    (Number((linked as any)?.healthcare_deduction) || 0) +
                    (Number((linked as any)?.hsa_contribution) || 0) +
                    (Number((linked as any)?.employer_hsa_contribution) || 0);


                  const isMobileSelected = mobileSelectedOrder.includes(tx.id);

                  const expandableContent = (
                    <>
                      <div className="flex justify-between gap-3"><span>Category</span><span className="text-right truncate">{categoryLabel === "Uncategorized" && !isIncomeTx ? (<Badge variant="outline" className="text-[10px] px-1.5 py-0 border-amber-400 text-amber-600 dark:text-amber-400">Uncategorized</Badge>) : (<span className="text-foreground">{categoryLabel}</span>)}</span></div>
                      <div className="flex justify-between gap-3"><span>Company</span><span className="text-foreground text-right truncate">{getTransactionCompanyLabel(tx)}</span></div>
                      {(tx as { schedule_c_category?: string | null }).schedule_c_category && (
                        <div className="flex justify-between gap-3"><span>Schedule C</span><span className="text-foreground text-right truncate">{(tx as { schedule_c_category?: string | null }).schedule_c_category}</span></div>
                      )}
                      <div className="flex justify-between gap-3"><span>Source</span><span className="text-foreground text-right truncate">{source === "merged" ? "Linked (manual + bank)" : source}</span></div>
                      {tx.account_source && (
                        <div className="flex justify-between gap-3"><span>Account</span><span className="text-foreground text-right truncate">{tx.account_source}</span></div>
                      )}
                      {attCount > 0 && (
                        <div className="flex justify-between gap-3"><span>Attachments</span><span className="text-foreground text-right">📎 {attCount}</span></div>
                      )}
                      {showDeposited && (
                        <div className="flex justify-between gap-3"><span>Deposited</span><span className="text-foreground text-right tabular-nums">{fmt(deposited)}</span></div>
                      )}
                      {isIncomeTx && rowTaxesWithheld > 0 && (
                        <div className="flex justify-between gap-3"><span>Taxes withheld / paid</span><span className="text-foreground text-right tabular-nums">{fmt(rowTaxesWithheld)}</span></div>
                      )}
                      {isIncomeTx && rowReserve > 0 && (
                        <div className="flex justify-between gap-3"><span>Saved for future taxes</span><span className="text-foreground text-right tabular-nums">{fmt(rowReserve)}</span></div>
                      )}
                      {isIncomeTx && rowRetirement > 0 && (
                        <div className="flex justify-between gap-3"><span>Retirement contributions</span><span className="text-foreground text-right tabular-nums">{fmt(rowRetirement)}</span></div>
                      )}
                      {isIncomeTx && rowHealthcare > 0 && (
                        <div className="flex justify-between gap-3"><span>Healthcare / insurance</span><span className="text-foreground text-right tabular-nums">{fmt(rowHealthcare)}</span></div>
                      )}

                      {rowRecon && rowRecon.reconciliation.deposits.length > 0 && (
                        <ConsolidatedPaymentDetails
                          className="border-t border-border pt-2"
                          record={rowRecon}
                          gross={ledgerGrossOf(tx)}
                          entry={linked as any}
                          treatment={cashTreatmentOf(linked as any, tx as any)}
                          federalTotal={linked ? getCanonicalTotalFederalPayrollTaxes(linked as any) : undefined}
                        />
                      )}
                      {tx.excluded_from_reports && (
                        <div className="flex justify-between gap-3"><span>Status</span><span className="text-foreground text-right">Excluded from reports</span></div>
                      )}
                      {tx.notes && (
                        <div className="pt-1"><div className="text-muted-foreground/80 mb-0.5">Notes</div><div className="text-foreground whitespace-pre-wrap break-words">{tx.notes}</div></div>
                      )}
                      <div className="pt-2 flex flex-wrap gap-2">
                        {attCount > 0 && (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[12px] font-medium text-foreground hover:bg-muted/40 active:bg-muted/60"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMobileViewerTxId(tx.id);
                            }}
                          >
                            <Paperclip className="h-3 w-3" /> View Receipt{attCount > 1 ? `s (${attCount})` : ""}
                          </button>
                        )}
                        {linkedSiblings.length === 0 && (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[12px] font-medium text-foreground hover:bg-muted/40 active:bg-muted/60"
                            onClick={(e) => {
                              e.stopPropagation();
                              enterMobileSelectionWith(tx.id);
                            }}
                          >
                            <Link2 className="h-3 w-3" /> Select for linking
                          </button>
                        )}
                      </div>
                      {linkedSiblings.length > 0 && (
                        <Collapsible className="-mx-4 mt-3 border-t border-blue-200/50 dark:border-blue-900/30 bg-blue-50/60 dark:bg-blue-950/20">
                          <CollapsibleTrigger
                            onClick={(e) => e.stopPropagation()}
                            className="group w-full px-4 py-2.5 flex items-center justify-between gap-2 text-[12px] font-medium text-blue-900 dark:text-blue-200 hover:bg-blue-100/40 dark:hover:bg-blue-900/20"
                          >
                            <span className="flex items-center gap-1.5">
                              <Link2 className="h-3 w-3 shrink-0" />
                              Linked transactions ({linkedSiblings.length})
                            </span>
                            <ChevronDown className="h-4 w-4 transition-transform group-data-[state=open]:rotate-180" />
                          </CollapsibleTrigger>
                          <CollapsibleContent className="px-4 pb-3 space-y-1.5">
                            {linkedSiblings.map((it) => {
                              const lt = it.transaction;
                              const ltType = (lt.transaction_type || "expense") as string;
                              const ltDate = formatDateShort(lt.transaction_date);
                              const ltCategory = ltType === "income" ? "Income" : ltType === "transfer" ? "Transfer" : (mapLegacyCategory(lt.category) || "Uncategorized");
                              return (
                                <div key={it.itemId} className="flex items-start gap-2 text-[12px]">
                                  <div className="min-w-0 flex-1">
                                    <div className="font-medium text-foreground truncate">{lt.vendor || "(No payee)"}</div>
                                    <div className="text-muted-foreground">
                                      {ltDate} · {fmt(Math.abs(lt.amount))} · {ltCategory}
                                    </div>
                                  </div>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 px-2 text-[11px]"
                                    disabled={unlinkMatchGroupItem.isPending}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (tx.linked_group_id) {
                                        unlinkMatchGroupItem.mutate({ itemId: it.itemId, groupId: tx.linked_group_id });
                                      }
                                    }}
                                  >
                                    Unlink
                                  </Button>
                                </div>
                              );
                            })}
                            <div className="pt-2 flex flex-wrap gap-2">
                              <button
                                type="button"
                                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[12px] font-medium text-foreground hover:bg-muted/40 active:bg-muted/60"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  enterMobileSelectionWith(tx.id);
                                }}
                              >
                                <Link2 className="h-3 w-3" /> Link More
                              </button>
                              <button
                                type="button"
                                disabled={unlinkMatchGroup.isPending}
                                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[12px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (tx.linked_group_id) unlinkMatchGroup.mutate(tx.linked_group_id);
                                }}
                              >
                                <Unlink className="h-3 w-3" /> Unlink All
                              </button>
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                      )}
                    </>
                  );

                  return (
                    <LedgerRow
                      key={tx.id}
                      kind={kind}
                      title={rowPayment?.transaction.vendor || tx.vendor || "(No payee)"}
                      subtitle={null}
                      meta={null}
                      date={dateStr}
                      amount={displayAmount}
                      amountTone={isIncomeTx ? "positive" : isTransferTx ? "neutral" : "negative"}
                      amountPrefix={isIncomeTx || isRefundTx ? "+" : isTransferTx ? "" : "-"}
                      badges={badges}
                      expandableContent={expandableContent}
                      selected={mobileSelectionMode ? isMobileSelected : selectedIds.has(tx.id)}
                      selectionMode={mobileSelectionMode}
                      onToggleSelect={() => toggleMobileSelect(tx.id)}
                      onLongPress={() => enterMobileSelectionWith(tx.id)}
                      onClick={() => {
                        if (isCatchupOrigin) {
                          toast.info("Edit this row on the Income page (YTD catch-up).");
                          return;
                        }
                        setDetailTx(tx);
                      }}
                    />
                  );
                })}
              </div>
            </div>
          ))}
          {filtered.length === 0 && (
            <div className="px-4 py-16 text-center text-muted-foreground text-sm">
              No transactions yet. Tap "+ Add Income" or "+ Add Expense" to get started.
            </div>
          )}
        </div>
      </div>

      {/* Mobile selection action bar — only visible in selection mode */}
      {mobileSelectionMode && (() => {
        const count = mobileSelectedOrder.length;
        const canLink = count >= 2;
        const helper = count === 0
          ? "Tap a transaction to select it"
          : count === 1
            ? "Select one more to link"
            : `${count} transactions ready to link`;

        return (
          <div className="sm:hidden fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 shadow-[0_-4px_12px_rgba(0,0,0,0.06)]">
            <div className="px-4 pt-2.5 pb-[max(env(safe-area-inset-bottom),0.75rem)] flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-foreground">{count} selected</div>
                <div className="text-[11px] text-muted-foreground truncate">{helper}</div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-9 text-sm"
                onClick={exitMobileSelection}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                className="h-9 text-sm gap-1.5"
                disabled={!canLink || createMatchGroup.isPending}
                onClick={() => {
                  if (!canLink) return;
                  if (connectSelection.allIncome) { setConnectOpen(true); return; }
                  createMatchGroup.mutate(
                    { transactionIds: [...mobileSelectedOrder] },
                    { onSuccess: () => exitMobileSelection() },
                  );
                }}
              >
                <Link2 className="h-4 w-4" /> {connectSelection.allIncome ? "Connect" : "Link"}
              </Button>
            </div>
          </div>
        );
      })()}

      <ConnectToPaymentDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        plan={connectSelection.plan}
        selected={connectSelection.rows as any}
        pending={createMatchGroup.isPending}
        onConnect={(paymentId) => {
          createMatchGroup.mutate(
            { transactionIds: [paymentId, ...connectSelection.plan.depositIds] },
            { onSuccess: () => { setConnectOpen(false); setSelectedIds(new Set()); if (mobileSelectionMode) exitMobileSelection(); } },
          );
        }}
        onRecordNew={() => {
          const deposits = connectSelection.rows.filter((t) => connectSelection.plan.depositIds.includes(t.id));
          const date = deposits.map((t) => t.transaction_date).filter(Boolean).sort().pop();
          setConnectOpen(false);
          setSelectedIds(new Set());
          if (mobileSelectionMode) exitMobileSelection();
          openAddIncome();
          pendingConnectRef.current = connectSelection.plan.depositIds;
          setIncomeForm((f) => ({ ...f, ...(date ? { date } : {}), gross_amount: String(connectSelection.plan.depositsTotal) }));
          toast.info("Record the payment. The selected deposits are connected to it when you save.");
        }}
      />

      {/* Spacer so the last row isn't hidden behind the sticky mobile selection bar */}
      {mobileSelectionMode && <div className="sm:hidden h-20" aria-hidden />}

      {/* Mobile in-ledger receipt viewer */}
      <MobileAttachmentViewer
        transactionId={mobileViewerTxId}
        open={!!mobileViewerTxId}
        onClose={() => setMobileViewerTxId(null)}
      />

      {/* ═══════ ADD INCOME MODAL ═══════ */}
      <Dialog open={showIncomeForm} onOpenChange={(open) => { if (!open) { setShowIncomeForm(false); setEditingIncomeTxId(null); } }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto max-w-lg" onOpenAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{isEditingIncome ? "Edit Income" : "Add Income"}</DialogTitle>
            <DialogDescription className="sr-only">
              {isEditingIncome ? "Edit details for this business income entry." : "Add a new business income entry, including amount, date, company, and tax withholdings."}
            </DialogDescription>
          </DialogHeader>
          <TooltipProvider delayDuration={150}>
          <div className="space-y-4">
            {incomeNeedsCompanyReview && (
              <div className="rounded-lg border border-amber-300 bg-amber-50/60 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/20 dark:text-amber-100">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-medium">Review Needed</p>
                    <p className="mt-0.5 text-xs">This income is unassigned and excluded from business totals. Select a company below to confirm it is business income.</p>
                  </div>
                </div>
              </div>
            )}
            {/* Core fields */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Date</Label>
                <DateField value={incomeForm.date} onChange={(v) => setIncomeForm((f) => ({ ...f, date: v }))} />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Merchant / Payer</Label>
                <Input
                  placeholder="e.g. ED Shift Pay"
                  value={incomeForm.name}
                  onChange={(e) => setIncomeForm((f) => ({ ...f, name: e.target.value }))}
                  data-testid="ba-income-name"
                />
              </div>

            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Company</Label>
                <Select
                  value={incomeForm.company}
                  disabled={!canEditIncomeCompany}
                  onValueChange={(v) => {
                    if (!canEditIncomeCompany) return;
                    // Switching company → reset advanced fields so incompatible
                    // unsaved values don't leak across filing types.
                    setIncomeForm((f) => ({
                      ...f,
                      company: v,
                      income_type: getCompanyType(v),
                      net_received: "",
                      taxes_withheld: "",
                      pre_tax_deductions: "",
                      retirement_401k: "",
                      funding_employee: "",
                      funding_employer: "",
                      employer_retirement_contribution: "",
                      healthcare_deduction: "",
                      hsa_contribution: "",
                      employer_hsa_contribution: "",
                      federal_withholding: "",
                      state_withholding: "",
                      ss_withholding: "",
                      medicare_withholding: "",
                      actual_withholding: "",
                      additional_tax_reserve: "0",
                    }));
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={isEditingIncome ? "Unassigned" : "Select company"} />
                    {isEditingIncome && !canEditIncomeCompany && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Lock className="h-3 w-3 ml-1 text-muted-foreground inline-block" />
                        </TooltipTrigger>
                        <TooltipContent side="top" className="max-w-xs">
                          <p className="text-xs">Company is locked after saving. To move this income, delete it and create a new transaction.</p>
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </SelectTrigger>
                  <SelectContent>
                    {incomeForm.company === UNASSIGNED_COMPANY_VALUE && (
                      <SelectItem value={UNASSIGNED_COMPANY_VALUE}>Unassigned</SelectItem>
                    )}
                    {businessCompanies.map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.name} ({getFilingMeta(c.companyType).shortLabel})</SelectItem>
                    ))}
                    {closedBusinessCompanies.length > 0 && (
                      <SelectGroup>
                        <SelectLabel className="text-xs text-muted-foreground">Closed — late payments</SelectLabel>
                        {closedBusinessCompanies.map((c) => (
                          <SelectItem key={c.id} value={c.id}>{c.name} (closed)</SelectItem>
                        ))}
                      </SelectGroup>
                    )}
                  </SelectContent>
                </Select>
                {incomeNeedsCompanyReview && (
                  <p className="mt-1 text-[10px] text-muted-foreground">Unassigned — review needed before this counts as business income.</p>
                )}
                {isEditingIncome && isCompanyIncomeSourceInactive({
                  streams: taxSettings?.householdIncomeStreams,
                  companies,
                  companyId: incomeForm.company === UNASSIGNED_COMPANY_VALUE ? null : incomeForm.company,
                  filingType: normalizeFilingType(incomeForm.income_type),
                }) && (
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    No longer active in your Household Income Profile — kept available for this existing entry only.
                  </p>
                )}
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Gross Amount *</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={incomeForm.gross_amount}
                  onChange={(e) => setIncomeForm((f) => ({ ...f, gross_amount: e.target.value }))}
                  placeholder="0.00"
                  data-testid="ba-income-gross"
                />

                <p className="text-[10px] text-muted-foreground mt-1">Total income before taxes or deductions</p>
              </div>
            </div>

            {/* One transaction-specific reserve summary; calculations stay in the engine. */}
            {grossIncome > 0 && reservePreview.status === "unavailable" && (
              <TaxDataUnavailable
                subject="Your recommended tax reserve"
                detail="Some of your saved records couldn't be loaded, so no amount is shown. You can still save this income."
                onRetry={reservePreview.retry}
                testId="ba-income-reserve-unavailable"
              />
            )}
            {grossIncome > 0 && reservePreview.status === "calculating" && (
              <p className="rounded-md border border-border p-3 text-xs text-muted-foreground" role="status" data-testid="ba-income-reserve-calculating">
                Calculating your recommended tax reserve…
              </p>
            )}
            {grossIncome > 0 && recommendation && !isEventOverWithheld && !recommendation.fundedByAnnualW4 && (
              <UnclassifiedPaymentsNote amount={reservePreview.unclassifiedPayments} taxYear={reservePreview.unclassifiedPaymentsTaxYear} />
            )}
            {grossIncome > 0 && recommendation && !isEventOverWithheld && !recommendation.fundedByAnnualW4 && (
              <div className="rounded-md border border-primary/30 bg-primary/5 p-3 space-y-2" data-testid="ba-income-recommended-savings">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium text-foreground">Recommended tax reserve</p>
                  <Tooltip open={reserveInfoOpen} onOpenChange={setReserveInfoOpen}>
                    <TooltipTrigger asChild>
                      <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground" aria-label="How the recommended tax reserve is calculated" onClick={() => setReserveInfoOpen((open) => !open)}>
                        <Info className="h-3.5 w-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs max-h-[70vh] overflow-y-auto space-y-2">
                      {(() => {
                        const t = recommendation.target;
                        const cents = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
                        const isFlat = recommendation.basis === "flat_rate" || !t;
                        const state = t ? (t.personalStateTax ?? 0) + (t.businessStateTax ?? 0) : 0;
                        const credit = recommendation.creditedWithholding;
                        const catchUp = recommendation.catchUpApplied;
                        const hasSE = !!t && t.seSocialSecurityTax != null;
                        const wb = recommendation.seWageBase;
                        const Row = ({ label, value, extra }: { label: string; value: string; extra?: React.ReactNode }) => (
                          <div className="flex justify-between gap-3 text-xs tabular-nums">
                            <span>{label}{extra}</span><span>{value}</span>
                          </div>
                        );
                        if (reserveInfoView === "catchup" && catchUp > 0) {
                          return <CatchUpExplanationPanel catchUp={recommendation.catchUp} applied={catchUp} onBack={() => setReserveInfoView("breakdown")} />;
                        }
                        return (
                          <>
                            <p className="text-xs font-medium">Your tax reserve breakdown</p>
                            <div className="space-y-0.5">
                              {isFlat || !t ? (
                                <Row label="Flat-rate estimate" value={cents(recommendation.eventTaxTarget)} />
                              ) : (
                                <>
                                  <Row label="Federal income tax" value={cents((t.federalIncomeTax ?? 0) + (t.investmentTax ?? 0))} />
                                  {hasSE && (
                                    <>
                                      <Row
                                        label="Social Security"
                                        value={cents(t.seSocialSecurityTax ?? 0)}
                                        extra={wb?.limitReached ? (
                                          <span className="ml-1.5 inline-block rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">{wb.projected ? "Projected wage limit reached" : "Wage limit reached"}</span>
                                        ) : null}
                                      />
                                      <Row label="Medicare" value={cents(t.seMedicareTax ?? 0)} />
                                      {(t.seAdditionalMedicareTax ?? 0) > 0 && <Row label="Additional Medicare" value={cents(t.seAdditionalMedicareTax ?? 0)} />}
                                    </>
                                  )}
                                  {state > 0 && <Row label="State taxes" value={cents(state)} />}
                                </>
                              )}
                              <div className="border-t border-border pt-0.5"><Row label="Tax for this income" value={cents(recommendation.eventTaxTarget)} /></div>
                              {credit > 0 && <Row label="Credited withholding" value={`−${cents(credit)}`} />}
                              {catchUp > 0 && (
                                <Row
                                  label="Quarterly catch-up"
                                  value={`+${cents(catchUp)}`}
                                  extra={
                                    <button type="button" aria-label="Why a quarterly catch-up" className="ml-1 inline-flex h-4 w-4 items-center justify-center align-middle rounded-full text-muted-foreground hover:text-foreground" onClick={(e) => { e.stopPropagation(); e.preventDefault(); setReserveInfoView("catchup"); }}>
                                      <Info className="h-3 w-3" />
                                    </button>
                                  }
                                />
                              )}
                              <div className="border-t border-border pt-0.5 font-semibold"><Row label="Recommended tax reserve" value={cents(displayRecommendedSavings)} /></div>
                            </div>
                            <p className="text-[11px] text-muted-foreground">The percentage is this reserve ÷ gross income, not your overall effective tax rate.</p>
                          </>
                        );
                      })()}
                    </TooltipContent>
                  </Tooltip>
                </div>
                <div>
                  <p className="text-3xl font-bold text-primary tabular-nums">{new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0, minimumFractionDigits: 0 }).format(displayRecommendedSavings)}</p>
                  <p className="text-xs text-muted-foreground">{((displayRecommendedSavings / grossIncome) * 100).toFixed(1)}% of gross income to reserve</p>
                  {recommendation.fundedThroughPayroll > 0 && (
                    <p className="text-xs text-muted-foreground mt-1" data-testid="ba-income-funded-through-payroll">
                      Federal tax on this income ({fmt(recommendation.fundedThroughPayroll)}) is assigned to your paycheck withholding (W-4), so it isn&apos;t part of this reserve.
                    </p>
                  )}
                  {eventPayrollFunding.unfunded > 0.005 && (
                    <p className="text-xs text-foreground rounded-md border border-warning/40 bg-warning/10 p-2 mt-1" data-testid="ba-income-payroll-unfunded">
                      {fmt(eventPayrollFunding.unfunded)} of that is not funded:{" "}
                      {eventPayrollFunding.achievable > 0.005
                        ? "your remaining paychecks can't realistically withhold that much."
                        : "there are no remaining paychecks to withhold it from."}{" "}
                      It isn&apos;t added to this reserve. Plan an estimated payment or savings for it, or change how business tax is funded in the W-4 Calculator.
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs">
                  <p className="text-muted-foreground">Currently setting aside <span className="font-medium text-foreground">{fmt(num(incomeForm.actual_withholding) + num(incomeForm.additional_tax_reserve))}</span></p>
                  <p className={num(incomeForm.actual_withholding) + num(incomeForm.additional_tax_reserve) >= displayRecommendedSavings ? "text-success" : "text-muted-foreground"} data-testid="ba-income-recommended-savings-delta">
                    {Math.abs(num(incomeForm.actual_withholding) + num(incomeForm.additional_tax_reserve) - displayRecommendedSavings) < 0.005
                      ? "On target"
                      : num(incomeForm.actual_withholding) + num(incomeForm.additional_tax_reserve) < displayRecommendedSavings
                        ? `${fmt(displayRecommendedSavings - num(incomeForm.actual_withholding) - num(incomeForm.additional_tax_reserve))} below recommendation`
                        : `+${fmt(num(incomeForm.actual_withholding) + num(incomeForm.additional_tax_reserve) - displayRecommendedSavings)} above recommendation`}
                  </p>
                </div>
              </div>
            )}
            {grossIncome > 0 && recommendation && isEventOverWithheld && (
              <div className="rounded-md border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/20 p-3">
                <p className="text-sm text-emerald-700 dark:text-emerald-400">
                  Employer over-withheld by <strong>{fmt(Math.abs(recommendation.signedRecommendation))}</strong> — consider adjusting your W-4.
                </p>

              </div>
            )}

            {/* Simplified federal payroll tax + optional state withholding */}
            {showField("federal_withholding") && (
              <TotalFederalTaxField
                total={incomeForm.total_federal_payroll_taxes}
                onTotalChange={(v) => setIncomeForm((f) => ({ ...f, total_federal_payroll_taxes: v }))}
                federal={incomeForm.federal_withholding}
                onFederalChange={(v) => setIncomeForm((f) => ({ ...f, federal_withholding: v }))}
                ss={incomeForm.ss_withholding}
                onSsChange={(v) => setIncomeForm((f) => ({ ...f, ss_withholding: v }))}
                medicare={incomeForm.medicare_withholding}
                onMedicareChange={(v) => setIncomeForm((f) => ({ ...f, medicare_withholding: v }))}
                collapseKey={editingIncomeTxId || showIncomeForm}
              />
            )}

            {!!taxSettings?.businessStateTaxEnabled && showField("state_withholding") && (
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">State tax withheld</Label>
                <Input
                  type="number" min="0" step="0.01" placeholder="0.00"
                  value={incomeForm.state_withholding}
                  onChange={(e) => setIncomeForm((f) => ({ ...f, state_withholding: e.target.value }))}
                />
              </div>
            )}

            {/* Advanced details (collapsible) — fields driven by per-company toggles */}
            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <CollapsibleTrigger asChild>
                <button data-testid="ba-income-advanced-toggle" className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors w-full py-1">

                  {advancedOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  Advanced details
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-3 pt-2">
                <div className="rounded-lg border border-border p-3 bg-muted/20 space-y-3">
                  {!hasAnyAdvancedField && (
                    <p className="text-xs text-muted-foreground italic">
                      No advanced fields enabled for this income type. Adjust toggles in Settings → Companies → Advanced tax settings.
                    </p>
                  )}


                  {showField("net_received") && (
                    <div>
                      <Label className="text-xs text-muted-foreground mb-1.5 block">Net Received<LegacyNote field="net_received" /></Label>
                      <Input type="number" min="0" step="0.01" placeholder={grossIncome > 0 ? fmt(calculatedNet) : "0.00"} value={incomeForm.net_received} onChange={(e) => setIncomeForm((f) => ({ ...f, net_received: e.target.value }))} data-testid="ba-income-net-received" />
                      <p className="text-[10px] text-muted-foreground mt-1">Amount deposited into your bank account</p>
                    </div>
                  )}
                  {showField("net_received") && grossIncome > 0 && (
                    <p className="text-[11px] text-muted-foreground bg-muted/40 rounded px-2 py-1">
                      Estimated Net: <strong>{fmt(calculatedNet)}</strong>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button type="button" variant="ghost" size="icon" className="h-6 w-6 align-middle text-muted-foreground" aria-label="How estimated net treats retirement contributions and deposits">
                            <Info className="h-3.5 w-3.5" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top" className="max-w-xs space-y-1">
                          <p className="text-xs">Estimated cash after entered withholding, employee retirement taken out of this payment, health insurance, employee HSA and other pre-tax deductions.</p>
                          <p className="text-xs">Employer retirement and HSA contributions reduce this estimate only when the company's “reduces my paycheck” setting is on. Employee and employer Solo 401(k) contributions remain separate retirement contributions, not tax withholding.</p>
                          <p className="text-xs">Use Net Received for the actual bank deposit. Tax reserves are separate and do not reduce this estimate or count as taxes paid.</p>
                        </TooltipContent>
                      </Tooltip>
                    </p>
                  )}

                  {showField("taxes_withheld") && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div><Label className="text-xs text-muted-foreground mb-1.5 block">Taxes Withheld<LegacyNote field="taxes_withheld" /></Label><Input type="number" min="0" step="0.01" value={incomeForm.taxes_withheld} onChange={(e) => setIncomeForm((f) => ({ ...f, taxes_withheld: e.target.value }))} placeholder="0.00" /></div>
                    </div>
                  )}

                  {(showField("retirement_401k") || showField("employer_retirement_contribution") || showField("healthcare_deduction") || showField("hsa_contribution") || showField("employer_hsa_contribution") || showField("pre_tax_deductions")) && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {showField("retirement_401k") && (<div><Label className="text-xs text-muted-foreground mb-1.5 block">{normalizeFilingType(incomeForm.income_type) === "1099_schedule_c" ? "Employee Retirement Contribution (Solo 401(k))" : "Employee Retirement Contribution"}<LegacyNote field="retirement_401k" /></Label><Input type="number" min="0" step="0.01" value={incomeForm.retirement_401k} onChange={(e) => setIncomeForm((f) => ({ ...f, retirement_401k: e.target.value }))} placeholder="0.00" data-testid="ba-income-employee-retirement" /></div>)}
                      {showField("employer_retirement_contribution") && (<div><Label className="text-xs text-muted-foreground mb-1.5 block">Employer Retirement Contribution<LegacyNote field="employer_retirement_contribution" /></Label><Input type="number" min="0" step="0.01" value={incomeForm.employer_retirement_contribution} onChange={(e) => setIncomeForm((f) => ({ ...f, employer_retirement_contribution: e.target.value }))} placeholder="0.00" data-testid="ba-income-employer-retirement" /><p className="text-[10px] text-muted-foreground mt-1">{employerReducesPaycheck.retirement ? "Deducted from your paycheck based on this company's settings" : "Not deducted from your paycheck"}</p></div>)}
                      {showField("healthcare_deduction") && (<div><Label className="text-xs text-muted-foreground mb-1.5 block">Health Insurance<LegacyNote field="healthcare_deduction" /></Label><Input type="number" min="0" step="0.01" value={incomeForm.healthcare_deduction} onChange={(e) => setIncomeForm((f) => ({ ...f, healthcare_deduction: e.target.value }))} placeholder="0.00" /></div>)}
                      {showField("hsa_contribution") && (<div><Label className="text-xs text-muted-foreground mb-1.5 block">Employee HSA Contribution<LegacyNote field="hsa_contribution" /></Label><Input type="number" min="0" step="0.01" value={incomeForm.hsa_contribution} onChange={(e) => setIncomeForm((f) => ({ ...f, hsa_contribution: e.target.value }))} placeholder="0.00" data-testid="ba-income-employee-hsa" /></div>)}
                      {showField("employer_hsa_contribution") && (<div><Label className="text-xs text-muted-foreground mb-1.5 block">Employer HSA Contribution<LegacyNote field="employer_hsa_contribution" /></Label><Input type="number" min="0" step="0.01" value={incomeForm.employer_hsa_contribution} onChange={(e) => setIncomeForm((f) => ({ ...f, employer_hsa_contribution: e.target.value }))} placeholder="0.00" data-testid="ba-income-employer-hsa" /><p className="text-[10px] text-muted-foreground mt-1">{employerReducesPaycheck.hsa ? "Deducted from your paycheck based on this company's settings" : "Not deducted from your paycheck"}</p></div>)}
                      {showField("pre_tax_deductions") && (<div><Label className="text-xs text-muted-foreground mb-1.5 block">Other Pre-Tax<LegacyNote field="pre_tax_deductions" /></Label><Input type="number" min="0" step="0.01" value={incomeForm.pre_tax_deductions} onChange={(e) => setIncomeForm((f) => ({ ...f, pre_tax_deductions: e.target.value }))} placeholder="0.00" /></div>)}
                    </div>
                  )}

                  {(num(incomeForm.retirement_401k) > 0 || num(incomeForm.employer_retirement_contribution) > 0) && (
                    <div className="space-y-2" data-testid="ba-income-retirement-funding">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {num(incomeForm.retirement_401k) > 0 && (
                          <RetirementFundingSelect side="employee" testId="ba-income-funding-employee" value={incomeFunding.effective.ee}
                            onChange={(v) => setIncomeFunding({ funding_employee: v })} />
                        )}
                        {num(incomeForm.employer_retirement_contribution) > 0 && (
                          <RetirementFundingSelect side="employer" testId="ba-income-funding-employer" value={incomeFunding.effective.er}
                            onChange={(v) => setIncomeFunding({ funding_employer: v })} />
                        )}
                      </div>
                      <p className="text-[10px] text-muted-foreground">
                        Only the expected bank deposit changes. The contribution stays saved on this payment and is counted once.
                        {incomeRetirementCash.afterDeposit > 0 && grossIncome > 0 && (
                          <> Remaining cash after you fund {fmt(incomeRetirementCash.afterDeposit)} yourself: <strong data-testid="ba-income-remaining-cash">{fmt(Math.max(0, (num(incomeForm.net_received) || calculatedNet) - incomeRetirementCash.afterDeposit))}</strong>.</>
                        )}
                      </p>
                    </div>
                  )}


                  {showField("actual_withholding") && (

                    <div>
                      <Label className="text-xs text-muted-foreground mb-1.5 block">
                        Amount you're saving for taxes<LegacyNote field="actual_withholding" />
                      </Label>
                      <p className="text-[10px] text-muted-foreground mb-1">
                        Tracked as a reserve only. This is not counted as taxes paid until you make an IRS or state tax payment.
                      </p>

                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder={displayRecommendedSavings > 0 ? fmt(displayRecommendedSavings) : "0.00"}
                        value={incomeForm.actual_withholding === "0" ? "" : incomeForm.actual_withholding}
                        onChange={(e) => setIncomeForm((f) => ({ ...f, actual_withholding: e.target.value }))}
                      />
                    </div>
                  )}

                  {showField("additional_tax_reserve") && (
                    <div>
                      <Label className="text-xs text-muted-foreground mb-1.5 block">
                        Additional tax reserve<LegacyNote field="additional_tax_reserve" />
                      </Label>
                      <p className="text-[10px] text-muted-foreground mb-1">Optional extra amount to set aside beyond the recommendation</p>
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="0.00"
                        value={incomeForm.additional_tax_reserve === "0" ? "" : incomeForm.additional_tax_reserve}
                        onChange={(e) => setIncomeForm((f) => ({ ...f, additional_tax_reserve: e.target.value }))}
                      />
                    </div>
                  )}

                  {visibleFields.notes && (
                    <div>
                      <Label className="text-xs text-muted-foreground mb-1.5 block">Notes</Label>
                      <Input placeholder="Optional" value={incomeForm.notes} onChange={(e) => setIncomeForm((f) => ({ ...f, notes: e.target.value }))} />
                    </div>
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>



            <p className="text-[10px] text-muted-foreground italic">
              Withholding method controlled in Settings
            </p>

            {/* Attachments */}
            <TransactionAttachments
              transactionId={editingIncomeTxId}
              companyId={selectedIncomeCompany?.id || null}
              pendingFiles={editingIncomeTxId ? undefined : pendingIncomeAttachments}
              onPendingFilesChange={editingIncomeTxId ? undefined : setPendingIncomeAttachments}
            />

            {/* Actions */}
            <div className="flex justify-between">
              {isEditingIncome ? (
                <Button variant="destructive" size="sm" onClick={() => confirmDelete(editingIncomeTxId!)}>
                  <Trash2 className="h-4 w-4 mr-1" /> Delete
                </Button>
              ) : <div />}
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setShowIncomeForm(false)}>Cancel</Button>
                <Button onClick={saveIncome} disabled={!incomeForm.name.trim() || !incomeForm.date || grossIncome <= 0} data-testid="ba-income-save">
                  {isEditingIncome ? "Save" : "Add Income"}
                </Button>

              </div>
            </div>
          </div>
          </TooltipProvider>
        </DialogContent>
      </Dialog>

      {/* ═══════ ADD EXPENSE MODAL ═══════ */}
      <Dialog open={showExpenseForm} onOpenChange={(open) => { if (!open) { setShowExpenseForm(false); setEditingExpenseTxId(null); } }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto" onOpenAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{isEditingExpense ? "Edit Expense" : "Add Expense"}</DialogTitle>
            <DialogDescription className="sr-only">
              {isEditingExpense ? "Edit details for this business expense." : "Add a new business expense, including amount, date, category, and company."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {/* Transfer toggle */}
            <div className="flex items-center gap-3">
              <Switch
                checked={expenseForm.is_transfer}
                onCheckedChange={(v) => setExpenseForm((f) => ({ ...f, is_transfer: v, category: v ? "Transfer" : f.category }))}
                id="transfer-toggle"
              />
              <Label htmlFor="transfer-toggle" className="text-sm cursor-pointer">
                This is a transfer
              </Label>
            </div>
            {expenseForm.is_transfer && (
              <p className="text-[11px] text-muted-foreground -mt-2">
                Transfers move money between accounts and are excluded from income/expense reports and tax calculations.
              </p>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Date</Label>
                <DateField value={expenseForm.date} onChange={(v) => setExpenseForm((f) => ({ ...f, date: v }))} />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Merchant / Name</Label>
                <Input
                  placeholder="e.g. Amazon"
                  value={expenseForm.name}
                  onChange={(e) => setExpenseForm((f) => ({ ...f, name: e.target.value }))}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">{expenseForm.is_transfer ? "Company (optional)" : "Company *"}</Label>
                <Select value={expenseForm.company} onValueChange={(v) => setExpenseForm((f) => ({ ...f, company: v }))}>
                  <SelectTrigger><SelectValue placeholder={expenseForm.is_transfer ? "None" : "Select company"} /></SelectTrigger>
                  <SelectContent>
                    {expenseForm.is_transfer && <SelectItem value="Unassigned">None</SelectItem>}
                    {businessCompanies.map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.name} ({getFilingMeta(c.companyType).shortLabel})</SelectItem>
                    ))}
                    {closedBusinessCompanies.length > 0 && (
                      <SelectGroup>
                        <SelectLabel className="text-xs text-muted-foreground">Closed — late payments</SelectLabel>
                        {closedBusinessCompanies.map((c) => (
                          <SelectItem key={c.id} value={c.id}>{c.name} (closed)</SelectItem>
                        ))}
                      </SelectGroup>
                    )}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Amount</Label>
                <Input type="number" min={expenseForm.is_transfer ? "0" : undefined} step="0.01" placeholder="0.00" value={expenseForm.amount} onChange={(e) => setExpenseForm((f) => ({ ...f, amount: e.target.value }))} />
                {!expenseForm.is_transfer && (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {num(expenseForm.amount) < 0 ? "Refund — reduces this category's expenses for the same year." : "For a refund of an expense, enter a negative amount."}
                  </p>
                )}
              </div>
            </div>

            {!expenseForm.is_transfer && (
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Category</Label>
                <ExpenseCategoryCombobox value={expenseForm.category} onValueChange={(v) => setExpenseForm((f) => ({ ...f, category: v, schedule_c_category: mapToScheduleC(v) }))} />
              </div>
            )}

            {expenseForm.is_transfer && (
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Transfer Type</Label>
                <Select value={expenseForm.transfer_subtype} onValueChange={(v) => setExpenseForm((f) => ({ ...f, transfer_subtype: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select type" /></SelectTrigger>
                  <SelectContent>
                    {TRANSFER_SUBTYPES.map((s) => (
                      <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Notes</Label>
              <Input placeholder="Optional" value={expenseForm.notes} onChange={(e) => setExpenseForm((f) => ({ ...f, notes: e.target.value }))} />
            </div>

            {/* Attachments */}
            <TransactionAttachments
              transactionId={editingExpenseTxId}
              companyId={selectedExpenseCompany?.id || null}
              pendingFiles={editingExpenseTxId ? undefined : pendingExpenseAttachments}
              onPendingFilesChange={editingExpenseTxId ? undefined : setPendingExpenseAttachments}
            />

            {/* Actions */}
            <div className="flex justify-between">
              {isEditingExpense ? (
                <Button variant="destructive" size="sm" onClick={() => confirmDelete(editingExpenseTxId!)}>
                  <Trash2 className="h-4 w-4 mr-1" /> Delete
                </Button>
              ) : <div />}
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setShowExpenseForm(false)}>Cancel</Button>
                <Button onClick={saveExpense} disabled={!expenseForm.name.trim() || !expenseForm.date || num(expenseForm.amount) === 0}>
                  {isEditingExpense ? "Save" : expenseForm.is_transfer ? "Add Transfer" : "Add Expense"}
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog open={!!deleteTxId} onOpenChange={(open) => !open && setDeleteTxId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Transaction</AlertDialogTitle>
            <AlertDialogDescription>This will permanently remove this transaction.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={executeDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Bulk delete confirmation */}
      <AlertDialog open={showBulkDeleteConfirm} onOpenChange={setShowBulkDeleteConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedIds.size} Transaction{selectedIds.size !== 1 ? "s" : ""}?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the selected transactions. Any linked income entries will be unlinked but not deleted. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                bulkDeleteMutation.mutate([...selectedIds], {
                  onSuccess: () => {
                    setSelectedIds(new Set());
                    setShowBulkDeleteConfirm(false);
                  },
                });
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Confirm Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Per-transaction tax-savings reminder */}
      <SimpleTaxReminderModal
        open={canAdvancedSavings && showRecommendation}
        onClose={() => setShowRecommendation(false)}
        onApply={() => {
          const additional = Math.max(0, reminderRecommended - reminderActualSaved);
          if (additional > 0 && incomeEntries?.length) {
            // Persist against the entry that OWNS this recommendation. Only fall
            // back to the newest row for legacy flows with no captured id.
            const targetEntry = resolveReserveTargetEntry(incomeEntries as any[], savedEntryId);
            if (targetEntry) {
              updateIncomeMutation.mutate({
                id: targetEntry.id,
                additional_tax_reserve: nextReserveAmount(
                  (targetEntry as any).additional_tax_reserve,
                  additional,
                ),
              } as any);
            }
          }
          setShowRecommendation(false);
        }}
        recommendedSavings={reminderRecommended}
        actualSaved={reminderActualSaved}
        entryTitle={savedEntryTitle}
        coverageStatus={reminderStatus}
      />

      {/* Bulk Category Assignment Dialog */}
      <Dialog open={showBulkCategory} onOpenChange={setShowBulkCategory}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Assign Category to {selectedIds.size} transactions</DialogTitle>
            <DialogDescription className="sr-only">Choose a category to apply to all selected transactions.</DialogDescription>
          </DialogHeader>
          <ExpenseCategoryCombobox
            value={bulkCategory}
            onValueChange={setBulkCategory}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowBulkCategory(false)}>Cancel</Button>
            <Button
              disabled={!bulkCategory}
              onClick={() => {
                bulkUpdateMutation.mutate({
                  ids: [...selectedIds],
                  updates: { category: bulkCategory, needs_review: false } as any,
                });
                setSelectedIds(new Set());
                setBulkCategory("");
                setShowBulkCategory(false);
              }}
            >
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Read-only detail card */}
      {detailTx && (() => {
        const tx = detailTx;
        const txType = (tx.transaction_type || "expense") as string;
        const isIncomeTx = txType === "income";
        const isTransferTx = txType === "transfer";
        const detailPayment = authoritativePayments.get(tx.id);
        const linked = isIncomeTx ? ledgerEntryOf(tx.id) : null;
        const linkedGroupItems = tx.linked_group_id ? matchGroupsMap?.get(tx.linked_group_id) : undefined;
        const linkedSiblings = (linkedGroupItems || []).filter((it) => it.transaction.id !== tx.id && it.transaction.id !== detailPayment?.transaction.id);
        const source = detailPayment ? "merged" : tx.source_type || "manual";
        const catLabel = isIncomeTx ? "Income" : isTransferTx ? "Transfer" : (mapLegacyCategory(tx.category) || "");
        const companyLabel = getTransactionCompanyLabel(tx);
        const hasCompany = !!companyLabel && companyLabel !== "—" && companyLabel !== "Unassigned";
        const hasCategory = !!catLabel && catLabel !== "Uncategorized";
        const hasAccount = !!tx.account_source && tx.account_source !== "—";
        const detailSectionFields: DetailField[] = isIncomeTx
          ? []
          : [
              ...(hasCategory ? [{ label: "Category", value: catLabel }] : []),
              ...(hasCompany ? [{ label: "Company", value: companyLabel }] : []),
              ...((tx as any).schedule_c_category
                ? [{ label: "Schedule C", value: (tx as any).schedule_c_category as string }]
                : []),
              ...(hasAccount ? [{ label: "Account", value: tx.account_source! }] : []),
            ];
        // Compute linked Plaid/imported sibling once, so it applies whether or
        // not this canonical income transaction has a linked income_entries row.
        const lLinkedPlaidAmt = Math.abs(Number((tx as any).linked_plaid_amount) || 0);
        const grossForSiblingCompare = Math.abs(Number(tx.amount) || 0);
        const plaidSibling = isIncomeTx ? (linkedSiblings.find((it) => {
          const t: any = it.transaction;
          if ((tx as any).linked_plaid_transaction_id && t.id === (tx as any).linked_plaid_transaction_id) return true;
          if (t.source_type === "plaid") return true;
          if (t.source_type === "merged") return true;
          if ((it as any).source === "imported") return true;
          return false;
        }) || linkedSiblings.find((it) => {
          const amt = Math.abs(Number(it.transaction.amount) || 0);
          return amt > 0 && Math.abs(amt - grossForSiblingCompare) > 0.5;
        })) : undefined;
        const lSiblingAmt = linkedDepositsTotal(tx.id) ?? (plaidSibling ? Math.abs(Number(plaidSibling.transaction.amount) || 0) : 0);
        const depositRecord = isIncomeTx
          ? depositReconByTx.get(tx.id) ?? buildBusinessReconciliation(tx as any, undefined, incomeByLinkedTx, depositAcceptances, detailOwnDepositMeta ?? depositMeta, undefined, cashTreatmentOf)
          : null;

        const summary: SummaryRow[] = [];
        // Compact ledger rows rendered above the emphasized net total.
        const incomeLedgerRows: SummaryRow[] = [];
        let calculatedNetForVariance: number | null = null;
        let netForSummary: number | null = null;
        let savedForTaxes = 0;


        if (isIncomeTx && linked) {
          const lGross = Number(linked.paycheck_amount) || 0;
          const lFed = getCanonicalTotalFederalPayrollTaxes(linked as any);
          const lState = Number((linked as any).state_withholding) || 0;
          const lPreTax = Number(linked.pre_tax_deductions) || 0;
          const l401 = Number(linked.retirement_401k) || 0;
          const lHsa = Number((linked as any).hsa_contribution) || 0;
          const lHealth = Number((linked as any).healthcare_deduction) || 0;
          const lOther = Number((linked as any).other_deductions) || 0;
          const lEmployer401 = Number((linked as any).employer_retirement_contribution) || 0;
          const lEmployerHsa = Number((linked as any).employer_hsa_contribution) || 0;
          const lReserve = Number((linked as any).additional_tax_reserve) || 0;
          // Reserve saved on the canonical transaction row ("Amount you're
          // saving for taxes"). This is a reserve, NOT taxes paid.
          // The payment's own amount when this row stands for a payment behind a linked deposit.
          const txReserve = detailPayment ? savedForTaxesOfPayment(detailPayment.transaction as any, tx as any) : Number((tx as any).actual_withholding) || 0;
          const totalReserve = lReserve + txReserve;
          // Net Received precedence — resolved via the shared helper so the
          // edit modal, transaction detail, CSV export, and reports stay in
          // lockstep. See src/lib/netReceivedPrecedence.ts for the rules.
          const calcNet = calculatedNetOfRecord(linked as any, { fallbackGross: lGross, federalTotal: lFed, treatment: cashTreatmentOf(linked as any, tx as any) });
          const lNet = resolveNetReceived({
            gross: lGross,
            savedDeposited: (linked as any).deposited_amount,
            siblingAmount: lSiblingAmt,
            linkedPlaidAmount: lLinkedPlaidAmt,
            calculatedNet: calcNet,
          });
          calculatedNetForVariance = calcNet;
          netForSummary = lNet;
          savedForTaxes = lFed + lState + totalReserve;

          detailSectionFields.push(
            { label: "Gross", value: fmt(lGross), mono: true },
            ...(lPreTax > 0 ? [{ label: "Pre-tax", value: fmt(lPreTax), mono: true }] : []),
            ...(l401 > 0 ? [{ label: "401(k)", value: fmt(l401), mono: true }] : []),
            ...(lEmployer401 > 0 ? [{ label: "Employer retirement", value: fmt(lEmployer401), mono: true }] : []),
            ...(lHsa > 0 ? [{ label: "HSA", value: fmt(lHsa), mono: true }] : []),
            ...(lEmployerHsa > 0 ? [{ label: "Employer HSA", value: fmt(lEmployerHsa), mono: true }] : []),
            ...(lHealth > 0 ? [{ label: "Healthcare", value: fmt(lHealth), mono: true }] : []),
            ...(lOther > 0 ? [{ label: "Other deductions", value: fmt(lOther), mono: true }] : []),
            { label: "Net received", value: fmt(lNet), mono: true },
            ...(lFed > 0 ? [{ label: "Federal withheld", value: fmt(lFed), mono: true }] : []),
            ...(lState > 0 ? [{ label: "State withheld", value: fmt(lState), mono: true }] : []),
            ...(totalReserve > 0
              ? [{ label: "Saved for future taxes (reserve)", value: fmt(totalReserve), mono: true }]
              : []),
          );

          const lTotalTaxes = lFed + lState;
          if (lTotalTaxes > 0) incomeLedgerRows.push({ label: "Taxes withheld / paid", value: fmt(lTotalTaxes) });
          if (totalReserve > 0) incomeLedgerRows.push({ label: "Saved for future taxes", value: fmt(totalReserve) });
          if (l401 > 0) incomeLedgerRows.push({ label: "401(k) contributions", value: fmt(l401) });
          if (lEmployer401 > 0) incomeLedgerRows.push({ label: "Employer retirement", value: fmt(lEmployer401) });
          if (lHsa > 0) incomeLedgerRows.push({ label: "HSA contributions", value: fmt(lHsa) });
          if (lEmployerHsa > 0) incomeLedgerRows.push({ label: "Employer HSA", value: fmt(lEmployerHsa) });
          if (lHealth > 0) incomeLedgerRows.push({ label: "Healthcare / insurance", value: fmt(lHealth) });
          if (lPreTax > 0) incomeLedgerRows.push({ label: "Pre-tax deductions", value: fmt(lPreTax) });
          if (lOther > 0) incomeLedgerRows.push({ label: "Other deductions", value: fmt(lOther) });

        } else if (isIncomeTx) {
          // No linked income_entries row — still resolve Net Received through
          // the shared helper so an imported Plaid sibling (or denormalized
          // linked_plaid_amount) shows the actual bank deposit.
          const gAmt = Math.abs(Number(tx.amount) || 0);
          const nAmt = resolveNetReceived({
            gross: gAmt,
            siblingAmount: lSiblingAmt,
            linkedPlaidAmount: lLinkedPlaidAmt,
          });
          netForSummary = nAmt;
          const txOnlyReserve = Number((tx as any).actual_withholding) || 0;
          savedForTaxes = txOnlyReserve;
          detailSectionFields.push(
            { label: "Gross", value: fmt(gAmt), mono: true },
            { label: "Net received", value: fmt(nAmt), mono: true },
            ...(txOnlyReserve > 0
              ? [{ label: "Saved for future taxes (reserve)", value: fmt(txOnlyReserve), mono: true }]
              : []),
            ...(hasCompany ? [{ label: "Company", value: companyLabel }] : []),
            ...(hasAccount ? [{ label: "Account", value: tx.account_source! }] : []),
          );
          if (txOnlyReserve > 0) {
            incomeLedgerRows.push({ label: "Saved for future taxes", value: fmt(txOnlyReserve) });
          }
        }

        const varianceInfo = isIncomeTx
          ? describeDepositVariance(
              lSiblingAmt || lLinkedPlaidAmt || null,
              calculatedNetForVariance ?? netForSummary,
            )
          : null;

        // Deposit reconciliation stays secondary — details only, never collapsed view.
        if (varianceInfo && Math.abs(varianceInfo.variance) >= 0.01) {
          detailSectionFields.push({
            label: "Deposit variance",
            value: varianceInfo.text,
            subtle: !varianceInfo.material,
          });
        }

        if (isIncomeTx) {

          summary.push(...incomeLedgerRows);
          summary.push({
            label: "Net deposited",
            value: fmt(netForSummary ?? Math.abs(Number(tx.amount) || 0)),
            tone: "income",
            emphasis: true,
          });
        } else {
          summary.push({
            label: isTransferTx ? "Amount transferred" : "Amount paid",
            value: fmt(Math.abs(Number(tx.amount) || 0)),
            tone: isTransferTx ? "neutral" : "expense",
            emphasis: true,
          });
          if (!isTransferTx && hasCategory) summary.push({ label: "Category", value: catLabel });
          if (hasCompany) summary.push({ label: "Business", value: companyLabel });
        }

        const incomeTypeRaw = isIncomeTx ? (linked as any)?.income_type || null : null;
        const taxStatus = isIncomeTx
          ? resolveIncomeTaxStatus({
              isW2: isW2FilingType(incomeTypeRaw),
              recommended: Number((tx as any).recommended_withholding || 0) || null,
              saved: savedForTaxes,
            })
          : null;

        const sections: DetailSection[] = [
          {
            title: isIncomeTx ? "Income details" : "Transaction details",
            collapsible: true,
            fields: detailSectionFields,
          },
        ];

        const moreDetails: DetailSection[] = [
          {
            title: "More details",
            fields: [
              ...(tx.notes ? [{ label: "Notes", value: tx.notes }] : []),
              { label: "Entry source", value: source === "plaid" ? "Bank import" : source === "merged" ? "Linked" : "Manual" },
              ...((tx as any).origin_type === "planner_converted"
                ? [{ label: "Origin", value: "Converted from Income Planner" }]
                : []),
              ...((tx as any).created_at
                ? [{ label: "Created", value: formatDate(String((tx as any).created_at).slice(0, 10)) }]
                : []),
            ],
          },
        ];

        const badges = [];
        if (tx.needs_review) badges.push({ label: "Review", tone: "warning" as const });
        if (isUnclassifiedIncome(tx)) badges.push({ label: "Unclassified", tone: "warning" as const });
        if ((tx as any).origin_type === "planner_converted") badges.push({ label: "From Income Planner", tone: "success" as const });
        if (source === "plaid") badges.push({ label: "Bank linked", tone: "muted" as const });
        else if (source === "merged") badges.push({ label: "Bank linked", tone: "default" as const });
        else badges.push({ label: "Manual", tone: "muted" as const });
        return (
          <TransactionDetailSheet
            open={!!detailTx}
            onOpenChange={(o) => { if (!o) setDetailTx(null); }}
            header={{
              title: detailPayment?.transaction.vendor || tx.vendor || "(No payee)",
              subtitle: getTransactionCompanyLabel(tx),
              date: formatDate(tx.transaction_date),
              amount: isIncomeTx ? ledgerGrossOf(tx) : Math.abs(Number(tx.amount) || 0),
              amountTone: isIncomeTx ? "income" : isTransferTx ? "neutral" : "expense",
              typeChip: shortTypeChip(incomeTypeRaw || txType, isIncomeTx ? "Income" : "Expense"),
              badges,
            }}
            summary={summary}
            status={
              taxStatus
                ? {
                    level: taxStatus.level,
                    title: taxStatus.title,
                    description: taxStatus.description,
                    ctaLabel: taxStatus.ctaLabel,
                    onCta: () => { setDetailTx(null); navigate("/taxes"); },
                  }
                : undefined
            }
            sections={sections}
            detailsLabel={isIncomeTx ? "Income details" : isTransferTx ? "Transfer details" : "Expense details"}
            moreDetails={moreDetails}
            extraContent={
              isReleasedBusinessDeposit(tx as any) ? (
                <ReleasedDepositNotice
                  pending={classifyReleasedDeposit.isPending}
                  onCountAsIncome={() => classifyReleasedDeposit.mutate(tx.id, { onSuccess: () => setDetailTx(null) })}
                  onLinkElsewhere={() => { const id = tx.id; setDetailTx(null); startLinkingFrom(id); }}
                />
              ) : tx.linked_group_id && conflictReviews.has(tx.linked_group_id) ? (
                <div className="space-y-2 rounded-lg border border-border p-3" data-testid="payment-conflict-notice">
                  <p className="text-xs text-foreground">
                    More than one saved record in this link carries its own amounts, and only one is counted.
                  </p>
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setConflictGroupId(tx.linked_group_id!)}>Review payment</Button>
                  <PaymentConflictReviewDialog groupId={conflictGroupId} onClose={() => setConflictGroupId(null)} />
                </div>
              ) : depositRecord ? (
                <DepositReconciliationCard
                  record={depositRecord}
                  gross={ledgerGrossOf(tx)}
                  details={ledgerEntryOf(tx.id) as any}
                  unlinkPending={unlinkMatchGroupItem.isPending}
                  onAddDeposit={() => { const id = tx.id; setDetailTx(null); startLinkingFrom(id); }}
                  onUnlinkDeposit={tx.linked_group_id ? (itemId) => unlinkMatchGroupItem.mutate({ itemId, groupId: tx.linked_group_id! }) : undefined}
                  onReviewDetails={() => { const t = editTargetOf(tx); setDetailTx(null); openEdit(t); }}
                />
              ) : undefined
            }
            receipts={
              <div className="space-y-2">
                <TransactionAttachments
                  transactionId={tx.id}
                  companyId={(tx as any).source_id || null}
                  label="Receipts"
                />
                {linkedSiblings.map((it) => (
                  <SiblingReceiptsList
                    key={it.transaction.id}
                    transactionId={it.transaction.id}
                    label={it.transaction.vendor || "(No payee)"}
                  />
                ))}
              </div>
            }

            linked={{
              items: linkedSiblings.map((it) => ({
                id: it.itemId,
                label: it.transaction.vendor || "(No payee)",
                amount: Math.abs(it.transaction.amount),
                date: formatDateShort(it.transaction.transaction_date),
              })),
              onUnlink: tx.linked_group_id
                ? (itemId) => unlinkMatchGroupItem.mutate({ itemId, groupId: tx.linked_group_id! })
                : undefined,
              onLink: () => { setDetailTx(null); enterMobileSelectionWith(tx.id); },
            }}
            onEdit={() => { const t = editTargetOf(tx); setDetailTx(null); openEdit(t); }}
            onDelete={() => { setDetailTx(null); confirmDelete(tx.id); }}
            needsReview={!!tx.needs_review}
            markReviewedPending={updateMutation.isPending}
            onMarkReviewed={() => {
              updateMutation.mutate(
                { id: tx.id, needs_review: false } as any,
                {
                  onSuccess: () => {
                    setDetailTx((curr) => (curr && curr.id === tx.id ? { ...curr, needs_review: false } : curr));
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
