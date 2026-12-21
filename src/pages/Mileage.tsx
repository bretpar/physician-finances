import { useFinancialYear } from "@/lib/financialYearStore";
import { employerMatchFormulaByStream } from "@/lib/employerMatchPaycheck";
import { readBusinessRelationship } from "@/lib/businessRelationships";
import { readEmployerContributionFormula } from "@/lib/employerContributionFormula";
import { useState, useMemo, useEffect, useRef, type ReactNode } from "react";
import { companiesForTaxYear } from "@/lib/companyYearElections";
import { Link, useLocation } from "react-router-dom";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import {
  ActiveStrategyRow,
  SavingsAmount,
  type OpportunityActionLabel,
  type OpportunityStatus,
} from "@/components/tax-savings/OpportunityCard";
import { ItemizedDeductionsCard } from "@/components/tax-savings/ItemizedDeductionsCard";
import { DeductionComparison } from "@/components/tax-savings/DeductionComparison";
import { analyzeTaxSavings, resolveTaxSavingsInput, type SavingsFigure } from "@/lib/taxSavingsLiability";
import {
  DEDUCTION_INSIGHTS,
  DeductionInsightPanel,
  WhyThisMattersButton,
} from "@/components/tax-savings/DeductionInsight";


import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateField } from "@/components/DateField";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Plus, Trash2, Download, Pencil, Car, PiggyBank, HeartPulse, Home, Info, Wallet, Briefcase, User, ChevronRight, CheckCircle2 } from "lucide-react";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useTransactions } from "@/hooks/useTransactions";
import { HsaLedgerSection } from "@/components/settings/HsaSection";
import { useHsaContributions } from "@/hooks/useHsaContributions";
import { useMileageEntries, useMileageYTD, useAddMileageEntry, useUpdateMileageEntry, useDeleteMileageEntry, getIrsMileageRate, isMileageRateAvailable, getMileageEntryDeduction, getMileageRateForEntry, UNASSIGNED_COMPANY_VALUE } from "@/hooks/useMileage";
import { useHomeOfficeDeductions, useSaveHomeOfficeDeduction, useDeleteHomeOfficeDeduction, calculateHomeOfficeAmounts, type HomeOfficeDeduction, type HomeOfficeMethod } from "@/hooks/useHomeOfficeDeductions";
import {
  useRetirementContributions, useAddRetirementContribution, useUpdateRetirementContribution,
  useDeleteRetirementContribution, useAnnualizedContributions,
  ACCOUNT_TYPES, FREQUENCIES, CONTRIBUTION_TYPES,
  isIraPlan, isEmployerSponsoredPlan, getAccountTypeLabel,
  annualizeContributionAmount,
  type RetirementContribution,
} from "@/hooks/useRetirementContributions";
import { selectableForEntry } from "@/lib/companyClosure";
import { useCompanies } from "@/contexts/CompanyContext";
import { useTaxSettings, useUpdateTaxSettings } from "@/hooks/useTaxSettings";
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { normalizeFilingType } from "@/lib/filingTypes";
import { eligibleIraW2Wages } from "@/lib/iraCompensation";
import { k1ServiceEarnings } from "@/lib/retirementCanonicalInput";
import { deriveUserTypeFromIncomeStreams } from "@/lib/entitlements";
import { getDeductionToolVisibility } from "@/lib/householdIncomeProfile";
import { computeStudentLoanInterestDeduction, STUDENT_LOAN_INTEREST_MAX } from "@/lib/studentLoanInterestDeduction";
import { isCategoryStillVisible } from "@/lib/taxSavingsCategories";
import { computeHsaContributionSummary } from "@/lib/hsaComputation";
import { computeRetirementSavingsSummary, engineRetirementDeduction, taxSavingsScopeLabel } from "@/lib/taxSavingsDeductions";
import IncomeModeToggle from "@/components/dashboard/IncomeModeToggle";
import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";
import {
  useProjectedStreams, useProjectedBonuses, useStreamOverrides, usePlannerConversionsFull,
  generateYearScopedProjectedPaychecks, healthcarePretaxByStream } from "@/hooks/useProjectedIncome";
import { computeRetirementRoomView } from "@/lib/retirementRoomView";
import { ledgerRetirementAmounts, retirementLedgerEntriesForYear } from "@/lib/ytdClassifiedPayroll";
import { describeUncountedRetirement } from "@/lib/taxRecordSelection";
import { aggregatePlannedBusinessExpenses } from "@/lib/plannedBusinessExpenses";
import { readPartnershipPlanTerms } from "@/lib/partnershipPlanTerms";
import { RetirementPlanner } from "@/components/retirement/RetirementPlanner";
import { RetirementPlannerStatus } from "@/components/retirement/RetirementPlannerStatus";
import { createRetirementDisplayGate, resolveRetirementReadiness, retirementDisplayKey, retirementInputState, RETIREMENT_LOADING_MESSAGE } from "@/lib/retirementReadiness";
import { useAuth } from "@/contexts/AuthContext";
import { buildPlannerHistory } from "@/lib/retirementPlannerView";
import { reserveUnresolvedForCapacity } from "@/lib/retirementUnresolved";
import { cn } from "@/lib/utils";
import { toCsv } from "@/lib/csv";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const fmt = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
const fmtWhole = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
/** Display form of the IRS rate applied to a specific entry, e.g. "72.5¢/mi". */
const fmtRate = (rate: number) => `${(rate * 100).toFixed(1)}¢/mi`;
const num = (v: string) => parseFloat(v) || 0;

// ─── Retirement Contribution Form ───────────────────────────
interface ContribForm {
  account_type: string;
  contribution_type: string;
  company_id: string;
  contribution_amount: string;
  frequency: string;
  /** Semantic contribution date (authoritative for one-time entries). */
  contribution_date: string;
  start_date: string;
  end_date: string;
  employer_match: string;
  apply_to_withholding: boolean;
  notes: string;
}

interface HomeOfficeForm {
  companyId: string;
  includeInTaxCalculation: boolean;
  method: HomeOfficeMethod;
  squareFeet: string;
  priorYearAmount: string;
  taxYear: string;
}

const emptyHomeOfficeForm = (): HomeOfficeForm => ({
  companyId: "",
  includeInTaxCalculation: false,
  method: "simplified_square_footage",
  squareFeet: "",
  priorYearAmount: "",
  taxYear: String(new Date().getFullYear()),
});

const emptyContribForm: ContribForm = {
  account_type: "401k",
  contribution_type: "employee",
  company_id: "",
  contribution_amount: "",
  frequency: "one_time",
  contribution_date: new Date().toISOString().split("T")[0],
  start_date: new Date().toISOString().split("T")[0],
  end_date: "",
  employer_match: "",
  apply_to_withholding: true,
  notes: "",
};

// Settled retirement figures, kept per account, year and income scope.
const retirementDisplayGate = createRetirementDisplayGate<{ room: any; history: any; unresolved: any; note: string | null }>();
const retirementCardGate = createRetirementDisplayGate<{ empty: boolean; amount: string; summary: string }>();

export default function Mileage() {
  const { user } = useAuth();
  const now = new Date();
  const { data: taxSettings } = useTaxSettings();
  const isW2Only = deriveUserTypeFromIncomeStreams(taxSettings?.householdIncomeStreams) === "W2_ONLY";
  // Tool visibility is automatic based on the Household Income Profile.
  // See getDeductionToolVisibility for the rules.
  const { showMileage, showHomeOffice, showRetirement, showHsa } = getDeductionToolVisibility(taxSettings?.householdIncomeStreams);
  const defaultTab = showMileage ? "mileage" : showHomeOffice ? "home-office" : showRetirement ? "retirement" : "hsa";
  const [activeTab, setActiveTab] = useState("");
  const [setupItemValue, setSetupItemValue] = useState<string | null>(null);
  // Only one educational "Why this matters" panel may be open at a time.
  const [openInsight, setOpenInsight] = useState("");
  const toggleInsight = (key: string) => setOpenInsight((prev) => (prev === key ? "" : key));

  const updateTaxSettings = useUpdateTaxSettings();
  const hsaEnabled = !!taxSettings?.hsaEnabled;
  const { estimate, taxMode, actualDebug, forecastDebug, taxYearContext, reconciledYtdSummariesForecast: reconciledYtd, canonicalInputs, inputsFailed: estimateInputsFailed, isLoading: estimateInputsLoading, inputsRefreshing: estimateInputsRefreshing, retryInputs: retryEstimateInputs, uncountedRetirementRecords } = useTaxEstimate();
  // Savings are liability comparisons on the estimate's own inputs for the
  // selected year and income scope; null until those inputs have loaded.
  const savingsAnalysis = useMemo(() => {
    const input = resolveTaxSavingsInput(canonicalInputs, taxMode, taxYearContext?.position);
    return input ? analyzeTaxSavings(input) : null;
  }, [canonicalInputs, taxMode, taxYearContext?.position]);
  const savingsState = savingsAnalysis ? "ready" as const : estimateInputsFailed ? "unavailable" as const : "loading" as const;
  const [studentLoanInterestInput, setStudentLoanInterestInput] = useState("");
  // Keeps the expanded category's title + primary action in view after expanding.
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const handleAccordionChange = (value: string) => {
    setActiveTab(value);
    if (!value) return;
    requestAnimationFrame(() => {
      const el = itemRefs.current[value];
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY - 12;
      window.scrollTo({ top, behavior: "smooth" });
    });
  };
  // Deep link: /deductions#retirement etc. opens that category directly
  // (used by the notification center CTAs). Display-only routing.
  const location = useLocation();
  useEffect(() => {
    const hash = location.hash.replace("#", "");
    if (!hash) return;
    setActiveTab(hash);
    // The category renders on the next tick, so scroll after it mounts.
    const t = setTimeout(() => {
      const el = itemRefs.current[hash];
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.hash]);

  // Keep the expanded category valid once the income profile finishes loading.
  // An empty value means "all collapsed", which is allowed.
  useEffect(() => {
    if (!activeTab) return;
    // Only the income-profile-gated categories can become invalid. Every other
    // category (student loan interest, etc.) is always available.
    const stillVisible = isCategoryStillVisible(activeTab, {
      showMileage, showHomeOffice, showRetirement, showHsa,
    });
    if (!stillVisible) setActiveTab(defaultTab);
  }, [activeTab, defaultTab, showMileage, showHomeOffice, showRetirement, showHsa]);

  // ─── Mileage state ───────────────────────────
  const [selectedMonth, setSelectedMonth] = useState(now.getMonth() + 1);
  // The year control on this page reads and writes the shared financial year.
  const { year: selectedYear, setYear: setSelectedYear } = useFinancialYear();
  const { companies: savedCompanies, closedCompanyIds, closureLookup } = useCompanies();
  // Employers as they stood in the selected year: who works each job follows that year's election.
  const companies = useMemo(() => companiesForTaxYear(savedCompanies, selectedYear), [savedCompanies, selectedYear]);
  const { data: monthEntries = [], isLoading } = useMileageEntries(selectedMonth, selectedYear);
  const { data: ytdEntries = [] } = useMileageYTD(selectedYear);
  // Retirement uses the selected financial year's mileage.
  const { data: currentYearMileage = [] } = useMileageYTD(selectedYear);
  const addMileage = useAddMileageEntry();
  const updateMileage = useUpdateMileageEntry();
  const deleteMileage = useDeleteMileageEntry();

  const [showAdd, setShowAdd] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  // Add form: company_id is canonical link; UNASSIGNED for legacy/no-company entries
  const [addCompanyId, setAddCompanyId] = useState<string>("");
  const [addMiles, setAddMiles] = useState("");
  const currentMonthYear = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [addMonthYear, setAddMonthYear] = useState(currentMonthYear);

  useEffect(() => {
    if (showAdd) {
      setAddCompanyId("");
      setAddMiles("");
      setAddMonthYear(currentMonthYear);
    }
  }, [showAdd, currentMonthYear]);

  const [editId, setEditId] = useState<string | null>(null);

  const [editCompanyId, setEditCompanyId] = useState<string>("");
  const [editMiles, setEditMiles] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);

  // Resolve company name from id (or fall back to a stored legacy name)
  const companyNameById = (id: string | null | undefined, fallback?: string | null) => {
    if (!id || id === UNASSIGNED_COMPANY_VALUE) return fallback || "Unassigned";
    return companies.find((c) => c.id === id)?.name || fallback || "Unassigned";
  };

  // ─── Retirement state ─────────────────────────
  const contributionsQuery = useRetirementContributions();
  const { data: contributions, isLoading: contribLoading } = contributionsQuery;
  const addContrib = useAddRetirementContribution();
  const updateContrib = useUpdateRetirementContribution();
  const deleteContrib = useDeleteRetirementContribution();
  // Real company pay schedules drive per-paycheck annualization (no blind ×26).
  const payFrequencyByCompany = useMemo(
    () => new Map(companies.map((c) => [c.id, c.payFrequency ?? null])),
    [companies],
  );
  const annualized = useAnnualizedContributions(
    contributions,
    selectedYear,
    payFrequencyByCompany,
    closureLookup.periods,
  );
  // Read-only: used for the collapsed HSA summary line.
  const { data: hsaContributions = [] } = useHsaContributions(selectedYear);

  // ─── Income-linked retirement data ────────────
  const incomeEntriesQuery = useIncomeEntries();
  const { data: incomeEntries } = incomeEntriesQuery;
  const { data: transactions = [] } = useTransactions();
  // Retirement, HSA and home office all describe the selected financial year.
  const currentYear = selectedYear;
  const { data: homeOfficeDeductions = [] } = useHomeOfficeDeductions(currentYear);
  const saveHomeOffice = useSaveHomeOfficeDeduction();
  const deleteHomeOffice = useDeleteHomeOfficeDeduction();
  const paycheckLinked = useMemo(() => {
    if (!incomeEntries) return { entries: [], total: 0, employeeTotal: 0, pretaxTotal: 0, employerTotal: 0 };
    const emp = (e: any) => Number(e.employer_retirement_contribution) || 0;
    // Only the selected financial year: another year's paychecks are never this year's deduction.
    // Same selection as the tax estimate and Reports: money saved on a merged
    // payment record that is not confirmed is listed apart, never totalled.
    const uncounted = new Set(uncountedRetirementRecords.map((r) => r.incomeEntryId));
    const entries = retirementLedgerEntriesForYear(incomeEntries, currentYear).filter((e: any) => !uncounted.has(String(e.id)));
    // A year-to-date summary's ledger copy counts only what recorded paychecks did not replace; Roth is never a deduction.
    const amounts = entries.map((e) => ledgerRetirementAmounts(e as any, reconciledYtd));
    const employeeTotal = amounts.reduce((s, a) => s + a.employee, 0);
    const pretaxTotal = amounts.reduce((s, a) => s + a.pretax, 0);
    const employerTotal = entries.reduce((s, e) => s + emp(e), 0);
    return { entries, total: employeeTotal + employerTotal, employeeTotal, pretaxTotal, employerTotal };
  }, [incomeEntries, reconciledYtd, currentYear, uncountedRetirementRecords]);
  const uncountedRetirementNote = describeUncountedRetirement(uncountedRetirementRecords);

  const [contribForm, setContribForm] = useState<ContribForm>(emptyContribForm);
  const [contribEditId, setContribEditId] = useState<string | null>(null);
  const [showContribForm, setShowContribForm] = useState(false);
  const [contribDeleteId, setContribDeleteId] = useState<string | null>(null);
  const [homeOfficeForm, setHomeOfficeForm] = useState<HomeOfficeForm>(emptyHomeOfficeForm);
  const [homeOfficeEditId, setHomeOfficeEditId] = useState<string | null>(null);
  const [showHomeOfficeForm, setShowHomeOfficeForm] = useState(false);
  const [homeOfficeDeleteId, setHomeOfficeDeleteId] = useState<string | null>(null);

  // ─── Mileage helpers ──────────────────────────
  const monthTotalMiles = useMemo(() => monthEntries.reduce((s, e) => s + Number(e.miles), 0), [monthEntries]);
  const monthDeduction = monthTotalMiles * getIrsMileageRate(selectedYear, selectedMonth);
  const ytdTotalMiles = useMemo(() => ytdEntries.reduce((s, e) => s + Number(e.miles), 0), [ytdEntries]);
  const ytdDeduction = useMemo(
    () => ytdEntries.reduce((s, e) => s + getMileageEntryDeduction(e), 0),
    [ytdEntries],
  );

  const byCompany = useMemo(() => {
    const map: Record<string, number> = {};
    monthEntries.forEach((e) => { map[e.company_name] = (map[e.company_name] || 0) + Number(e.miles); });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [monthEntries]);

  const pastCompanies = useMemo(() => {
    const set = new Set(ytdEntries.map((e) => e.company_name));
    companies.forEach((c) => set.add(c.name));
    return Array.from(set).filter(Boolean).sort();
  }, [ytdEntries, companies]);

  const businessCompanies = useMemo(
    () => companies.filter((c) => ["1099_schedule_c", "k1_partnership", "scorp_distribution"].includes(normalizeFilingType(c.companyType))),
    [companies],
  );

  const availableProfitByCompany = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of businessCompanies) map.set(c.id, 0);
    for (const tx of transactions) {
      if (isExcludedFromBusiness(tx as any) || !tx.source_id) continue;
      if (!map.has(tx.source_id)) continue;
      const amount = Math.abs(Number(tx.amount) || 0);
      map.set(tx.source_id, (map.get(tx.source_id) || 0) + (tx.transaction_type === "income" ? amount : tx.transaction_type === "expense" ? -amount : 0));
    }
    for (const e of ytdEntries) if (e.company_id && map.has(e.company_id)) map.set(e.company_id, (map.get(e.company_id) || 0) - getMileageEntryDeduction(e));
    return map;
  }, [businessCompanies, transactions, ytdEntries]);

  /* Retirement eligible earnings: ONLY the current tax year's business
     profit (transactions dated in that year; mileage for that year). */
  const retirementProfitByCompany = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of businessCompanies) map.set(c.id, 0);
    for (const tx of transactions) {
      if (isExcludedFromBusiness(tx as any) || !tx.source_id || !map.has(tx.source_id)) continue;
      if (String(tx.transaction_date || "").slice(0, 4) !== String(currentYear)) continue;
      const amount = Math.abs(Number(tx.amount) || 0);
      map.set(tx.source_id, (map.get(tx.source_id) || 0) + (tx.transaction_type === "income" ? amount : tx.transaction_type === "expense" ? -amount : 0));
    }
    for (const e of currentYearMileage) if (e.company_id && map.has(e.company_id)) map.set(e.company_id, (map.get(e.company_id) || 0) - getMileageEntryDeduction(e));
    return map;
  }, [businessCompanies, transactions, currentYearMileage, currentYear]);

  // ─── Retirement contribution room (calculations only) ─────────
  // Employee elective deferrals share ONE aggregate limit; employer/plan
  // capacity is calculated per company because eligible compensation differs.
  const { can: canFeature } = useFeatureAccess();
  const hasPlannerAccess = canFeature("scenarioPlanner");
  const plannerStreamsQuery = useProjectedStreams();
  const plannerBonusesQuery = useProjectedBonuses();
  const plannerOverridesQuery = useStreamOverrides();
  const plannerConversionsQuery = usePlannerConversionsFull();
  const { data: plannerStreams } = plannerStreamsQuery;
  const { data: plannerBonuses } = plannerBonusesQuery;
  const { data: plannerOverrides } = plannerOverridesQuery;
  const { data: plannerConversions } = plannerConversionsQuery;

  const plannerOccurrences = useMemo(() => {
    if (!hasPlannerAccess || !plannerStreams) return [];
    try {
      return generateYearScopedProjectedPaychecks(
        plannerStreams,
        plannerBonuses || [],
        incomeEntries || [],
        plannerOverrides || [],
        (plannerConversions || []) as any,
        [],
        undefined,
        closureLookup,
        employerMatchFormulaByStream(plannerStreams, companies),
        undefined,
        selectedYear,
        healthcarePretaxByStream(plannerStreams, companies), companies as any,
      );
    } catch {
      return [];
    }
  }, [hasPlannerAccess, plannerStreams, plannerBonuses, incomeEntries, plannerOverrides, plannerConversions, closureLookup, companies, selectedYear]);

  const retirementStandaloneSources = useMemo(() => {
    const todayISO = new Date().toISOString().split("T")[0];
    // Standalone rows, annualized once by the canonical annualizer.
    // Actual = occurrences through today; the rest of the year is Scheduled.
    return (contributions || []).map((c) => {
      const opts = {
        taxYear: currentYear,
        payFrequency: (c.company_id && payFrequencyByCompany.get(c.company_id)) || null,
        closurePeriods: closureLookup.periods,
        companyId: c.company_id ?? null,
      };
      const full = annualizeContributionAmount(c, opts).annual;
      let actual = full;
      if (c.frequency === "one_time") {
        const d = String(c.contribution_date || c.start_date || "");
        if (d > todayISO) actual = 0;
      } else {
        const end = c.end_date && String(c.end_date) < todayISO ? c.end_date : todayISO;
        actual = String(c.start_date || "") > todayISO ? 0 : annualizeContributionAmount({ ...c, end_date: end }, opts).annual;
      }
      return {
        id: c.id,
        companyId: c.company_id,
        accountType: c.account_type,
        contributionType: c.contribution_type,
        annualAmount: actual,
        scheduledAmount: Math.max(0, full - actual),
        contributionDate: c.contribution_date,
      };
    });

  }, [contributions, currentYear, payFrequencyByCompany, closureLookup.periods]);

  /**
   * Retirement room comes ENTIRELY from the canonical engine
   * (`computeRetirementRoomView` → `computeRetirementOpportunity`). This page
   * only assembles normalized inputs; it performs no limit/capacity math.
   */
  const retirementRoom = useMemo(() => {
    const todayISO = new Date().toISOString().split("T")[0];

    // Recorded paychecks through today are ACTUAL; future-dated ones are scheduled.
    // Money on a merged payment record that is not confirmed is held against
    // the limits (it may have reached the plan) but stays out of deductions.
    const recordedPaychecks = reserveUnresolvedForCapacity((incomeEntries || [])
      .filter((e) => String(e.income_date || "").slice(0, 4) === String(currentYear))
      .map((e: any) => ({
        incomeEntryId: e.id,
        companyId: e.source_id || null,
        employee: ledgerRetirementAmounts(e, reconciledYtd).employee,
        employer: Number(e.employer_retirement_contribution || 0),
        wages: Number(e.paycheck_amount || 0),
        date: e.income_date || null,
        scheduled: String(e.income_date || "") > todayISO,
      })), uncountedRetirementRecords);
    // Future retirement deductions from ACTIVE Planner occurrences only —
    // converted / skipped / matched occurrences are excluded, so a converted
    // paycheck is counted once (as the recorded entry above).
    const scheduledPaychecks = hasPlannerAccess
      ? (plannerOccurrences as any[])
          .filter(
            (p) =>
              p.matchStatus === "active" &&
              p.date && String(p.date).slice(0, 4) === String(currentYear) &&
              String(p.date) > todayISO &&
              p.streamSourceId,
          )
          .map((p) => ({
            incomeEntryId: `planner:${p.streamId}:${p.date}`,
            companyId: p.streamSourceId as string,
            employee: Number(p.retirement401k || 0),
            employer: Number(p.employerRetirementContribution || 0),
            wages: Number(p.grossAmount || 0),
            date: p.date,
            scheduled: true,
          }))
      : [];
    const paycheckSources = [...recordedPaychecks, ...scheduledPaychecks];

    const standaloneSources = retirementStandaloneSources;

    // Remaining ACTIVE planned gross income (matched/converted excluded).
    const remainingPlannedGrossByCompany = new Map<string, number>();
    if (hasPlannerAccess) {
      for (const p of plannerOccurrences as any[]) {
        if (p.matchStatus !== "active") continue;
        if (!p.date || Number(String(p.date).slice(0, 4)) !== currentYear) continue;
        if (String(p.date) < todayISO) continue;
        const key = p.streamSourceId || "";
        if (!key) continue;
        remainingPlannedGrossByCompany.set(
          key,
          (remainingPlannedGrossByCompany.get(key) || 0) + (Number(p.grossAmount) || 0),
        );
      }
    }

    // Remaining planned business expenses reduce projected profit.
    const remainingPlannedExpensesByCompany = new Map<string, number>();
    if (hasPlannerAccess && plannerStreams) {
      const buckets = aggregatePlannedBusinessExpenses(
        (plannerStreams as any[]).map((s) => ({
          id: s.id,
          company: s.company,
          company_type: s.company_type,
          source_id: s.source_id ?? null,
          is_active: s.is_active,
          forecast_expense_per_period: Number(s.forecast_expense_per_period || 0),
        })),
        (plannerOccurrences as any[]).filter((p) => p.date && String(p.date).slice(0, 4) === String(currentYear) && String(p.date) >= todayISO).map((p) => ({
          streamId: p.streamId,
          type: p.type,
          matchStatus: p.matchStatus,
        })),
        companies.map((c) => ({ id: c.id, name: c.name })),
      );
      for (const bucket of buckets.values()) {
        if (!bucket.companyId) continue;
        remainingPlannedExpensesByCompany.set(
          bucket.companyId,
          (remainingPlannedExpensesByCompany.get(bucket.companyId) || 0) + bucket.total,
        );
      }
    }

    /* Eligible taxable compensation for IRA capacity: W-2 wages recorded on
       this year's paychecks plus positive business net profit. Supplied so the
       IRA card can show real remaining room instead of "Unknown"; when there is
       no compensation at all it stays null and the engine keeps it unknown. */
    const wagesTotal = eligibleIraW2Wages(recordedPaychecks, companies);
    // Same-earner W-2 wages for the shared Social Security wage base.
    const earnerOf = (cid: string | null) =>
      companies.find((c) => c.id === cid)?.employeeRole === "spouse" ? "spouse" : "primary";
    const isW2Company = (cid: string | null) => {
      const ft = normalizeFilingType(companies.find((c) => c.id === cid)?.companyType);
      return ft === "w2" || ft === "scorp_w2";
    };
    const actualW2 = new Map<string, number>();
    const projectedW2 = new Map<string, number>();
    for (const p of paycheckSources) {
      if (!isW2Company(p.companyId)) continue;
      const k = earnerOf(p.companyId);
      if (!p.scheduled) actualW2.set(k, (actualW2.get(k) || 0) + p.wages);
      projectedW2.set(k, (projectedW2.get(k) || 0) + p.wages);
    }
    // IRA compensation: only SE-earned business profit (Schedule C, active /
    // guaranteed-payment K-1). Passive K-1 and S-corp distributions never count.
    let profitTotal = 0;
    for (const [cid, v] of retirementProfitByCompany.entries()) {
      const co = companies.find((c) => c.id === cid);
      const ft = normalizeFilingType(co?.companyType);
      const earned = ft === "1099_schedule_c" || (ft === "k1_partnership" && k1ServiceEarnings(co?.k1TaxTreatment ?? null, 1) === 1);
      if (earned && Number(v) > 0) profitTotal += Number(v);
    }
    // IRA money: Actual through today, the rest of the year Scheduled.
    const iraActual = { traditionalContributed: 0, rothContributed: 0 };
    const iraScheduled = { traditionalContributed: 0, rothContributed: 0 };
    for (const r of standaloneSources) {
      const key = r.accountType === "traditional_ira" ? "traditionalContributed" : r.accountType === "roth_ira" ? "rothContributed" : null;
      if (!key) continue;
      iraActual[key] += r.annualAmount;
      iraScheduled[key] += r.scheduledAmount;
    }
    const eligibleTaxableCompensation =
      wagesTotal + profitTotal > 0 ? wagesTotal + profitTotal : null;

    return computeRetirementRoomView({
      taxYear: currentYear,
      eligibleTaxableCompensation,
      dateOfBirth: taxSettings?.dateOfBirth ?? null,
      filingStatus: (taxSettings?.filingStatus as any) ?? null,
      // MAGI is not modeled on this page; IRA deductibility stays "unknown"
      // rather than assuming a favorable phaseout result.
      magi: null,
      companies: companies.map((c) => ({
        id: c.id,
        name: c.name,
        companyType: c.companyType,
        payFrequency: payFrequencyByCompany.get(c.id) ?? null,
        employeeRole: c.employeeRole ?? null,
        k1TaxTreatment: c.k1TaxTreatment ?? null,
        retirementRelationship: readBusinessRelationship(c.advancedFieldVisibility),
        employerFormula: readEmployerContributionFormula(c.advancedFieldVisibility),
      })),
      w2WagesByEarner: { actual: actualW2, projected: projectedW2 },
      paychecks: paycheckSources,
      standalone: standaloneSources,
      ira: iraActual,
      iraScheduled,
      actualNetProfitByCompany: retirementProfitByCompany,
      remainingPlannedGrossByCompany,
      remainingPlannedExpensesByCompany,
      includeProjection: hasPlannerAccess,
    });
  }, [
    incomeEntries,
    uncountedRetirementRecords,
    reconciledYtd,
    contributions,
    currentYear,
    annualized.traditionalIraTotal,
    annualized.rothIraTotal,
    companies,
    payFrequencyByCompany,
    retirementProfitByCompany,
    closureLookup.periods,
    retirementStandaloneSources,
    plannerOccurrences,
    plannerStreams,
    hasPlannerAccess,
    taxSettings?.dateOfBirth,
    taxSettings?.filingStatus,
  ]);



  // Contribution history for the planner — original records only, grouped
  // for display; scheduled Planner occurrences use the same active-only filter.
  const retirementHistory = useMemo(() => {
    const todayISO = new Date().toISOString().split("T")[0];
    const byId = new Map((contributions || []).map((c) => [c.id, c]));
    return (buildPlannerHistory({
      awaitingVerificationIds: uncountedRetirementRecords.map((r) => r.incomeEntryId),
      taxYear: currentYear,
      todayISO,
      companies: companies.map((c) => ({ id: c.id, companyType: c.companyType })),
      paychecks: (incomeEntries || []).map((e: any) => ({
        id: e.id, companyId: e.source_id || null, date: e.income_date || null,
        employee: Number(e.retirement_401k || 0), employer: Number(e.employer_retirement_contribution || 0),
      })),
      scheduledPaychecks: hasPlannerAccess
        ? (plannerOccurrences as any[])
            .filter((p) => p.matchStatus === "active" && p.date && String(p.date).slice(0, 4) === String(currentYear) && String(p.date) > todayISO && p.streamSourceId)
            .map((p) => ({ key: `planner:${p.streamId}:${p.date}`, companyId: p.streamSourceId, date: p.date, employee: Number(p.retirement401k || 0), employer: Number(p.employerRetirementContribution || 0) }))
        : [],
      standalone: retirementStandaloneSources.map((r) => {
        const c = byId.get(r.id)!;
        return {
          id: r.id, companyId: r.companyId ?? null, accountType: r.accountType, accountLabel: getAccountTypeLabel(r.accountType),
          contributionType: r.contributionType ?? null, frequency: c?.frequency || "one_time",
          date: (c?.frequency === "one_time" ? c?.contribution_date : c?.start_date) || c?.contribution_date || null,
          perContribution: Number(c?.contribution_amount || 0), actual: r.annualAmount, scheduled: r.scheduledAmount,
        };
      }),
      ambiguousIds: retirementRoom.ambiguousDuplicates.flatMap((d) => [d.standaloneId, d.incomeEntryId]),
    }));
  }, [contributions, currentYear, companies, incomeEntries, hasPlannerAccess, plannerOccurrences, retirementStandaloneSources, retirementRoom, uncountedRetirementRecords]);

  const homeOfficePreview = useMemo(() => calculateHomeOfficeAmounts({
    method: homeOfficeForm.method,
    squareFeet: num(homeOfficeForm.squareFeet),
    priorYearAmount: num(homeOfficeForm.priorYearAmount),
    includeInTaxCalculation: homeOfficeForm.includeInTaxCalculation,
    availableBusinessProfit: availableProfitByCompany.get(homeOfficeForm.companyId) || 0,
  }), [homeOfficeForm, availableProfitByCompany]);

  const yearOptions = [...new Set([...Array.from({ length: 5 }, (_, i) => now.getFullYear() - 2 + i), selectedYear])].sort((a, b) => a - b);
  const monthYearOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    yearOptions.forEach((y) => {
      MONTHS.forEach((m, i) => {
        opts.push({ value: `${y}-${String(i + 1).padStart(2, "0")}`, label: `${m} ${y}` });
      });
    });
    return opts;
  }, [yearOptions]);

  function handleAddMileage() {

    const miles = parseFloat(addMiles);
    if (!addCompanyId || isNaN(miles) || miles < 0) return;
    const isUnassigned = addCompanyId === UNASSIGNED_COMPANY_VALUE;
    const name = isUnassigned ? "Unassigned" : (companies.find((c) => c.id === addCompanyId)?.name || "");
    if (!name) return;
    const [year, month] = addMonthYear.split("-").map(Number);
    addMileage.mutate({
      month,
      year,
      company_name: name,
      company_id: isUnassigned ? null : addCompanyId,
      miles,
    });
    setShowAdd(false); setAddCompanyId(""); setAddMiles("");
  }


  function openEditMileage(entry: typeof monthEntries[0]) {
    setEditId(entry.id);
    setEditCompanyId(entry.company_id || UNASSIGNED_COMPANY_VALUE);
    setEditMiles(String(entry.miles));
  }

  function handleEditMileage() {
    if (!editId) return;
    const miles = parseFloat(editMiles);
    if (!editCompanyId || isNaN(miles) || miles < 0) return;
    const isUnassigned = editCompanyId === UNASSIGNED_COMPANY_VALUE;
    const name = isUnassigned ? "Unassigned" : (companies.find((c) => c.id === editCompanyId)?.name || "");
    if (!name) return;
    updateMileage.mutate({
      id: editId,
      company_name: name,
      company_id: isUnassigned ? null : editCompanyId,
      miles,
    });
    setEditId(null);
  }

  function handleDeleteMileage() {
    if (!deleteId) return;
    deleteMileage.mutate(deleteId);
    setDeleteId(null);
  }

  function exportCSV() {
    const headers = ["Month", "Year", "Company", "Miles", "Deduction"];
    const rows = ytdEntries.map((e) => [MONTHS[e.month - 1], e.year, e.company_name, e.miles, getMileageEntryDeduction(e).toFixed(2)]);
    const csv = toCsv([headers, ...rows]);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `mileage_${selectedYear}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  // ─── Retirement helpers ───────────────────────
  // Employer/business-sponsored plans belong to a specific company; IRAs never do.
  const contribRequiresCompany =
    isEmployerSponsoredPlan(contribForm.account_type) && !isIraPlan(contribForm.account_type);

  const setContribField = (key: keyof ContribForm, value: string | boolean) =>
    setContribForm((p) => ({ ...p, [key]: value }));

  function resetContribForm() {
    setContribForm(emptyContribForm);
    setContribEditId(null);
    setShowContribForm(false);
  }

  function handleContribSubmit() {
    if (num(contribForm.contribution_amount) <= 0) return;

    if (contribRequiresCompany && !contribForm.company_id) return;

    const normalizedContributionType = isIraPlan(contribForm.account_type)
      ? "personal"
      : contribForm.account_type === "sep_ira"
        ? "employer"
        : contribForm.contribution_type;
    const payload: Partial<RetirementContribution> = {
      account_type: contribForm.account_type,
      contribution_type: normalizedContributionType,
      // IRAs are personal and never belong to a company.
      company_id: isIraPlan(contribForm.account_type) ? null : contribForm.company_id || null,
      contribution_amount: num(contribForm.contribution_amount),
      frequency: contribForm.frequency,
      contribution_date: contribForm.contribution_date,
      // Recurring windows keep using start_date; one-time rows mirror the date.
      start_date: contribForm.frequency === "one_time"
        ? contribForm.contribution_date
        : contribForm.start_date || contribForm.contribution_date,
      end_date: contribForm.end_date || null,
      employer_match: num(contribForm.employer_match),
      apply_to_withholding: contribForm.apply_to_withholding,
      notes: contribForm.notes || null,
    };

    if (contribEditId) {
      updateContrib.mutate({ id: contribEditId, ...payload }, { onSuccess: resetContribForm });
    } else {
      addContrib.mutate(payload, { onSuccess: resetContribForm });
    }
  }

  function startEditContrib(c: RetirementContribution) {
    setContribForm({
      account_type: c.account_type,
      contribution_type: c.contribution_type || "employee",
      company_id: c.company_id || "",
      contribution_amount: String(c.contribution_amount),
      frequency: c.frequency,
      contribution_date: c.contribution_date || c.start_date,
      start_date: c.start_date,
      end_date: c.end_date || "",
      employer_match: String(c.employer_match),
      apply_to_withholding: c.apply_to_withholding,
      notes: c.notes || "",
    });
    setContribEditId(c.id);
    setShowContribForm(true);
  }

  function handleDeleteContrib() {
    if (!contribDeleteId) return;
    deleteContrib.mutate(contribDeleteId);
    setContribDeleteId(null);
  }

  function resetHomeOfficeForm() {
    setHomeOfficeForm(emptyHomeOfficeForm());
    setHomeOfficeEditId(null);
    setShowHomeOfficeForm(false);
  }

  function startEditHomeOffice(deduction: HomeOfficeDeduction) {
    setHomeOfficeForm({
      companyId: deduction.company_id || "",
      includeInTaxCalculation: deduction.include_in_tax_calculation,
      method: deduction.method,
      squareFeet: deduction.square_feet == null ? "" : String(deduction.square_feet),
      priorYearAmount: deduction.prior_year_amount == null ? "" : String(deduction.prior_year_amount),
      taxYear: String(deduction.tax_year),
    });
    setHomeOfficeEditId(deduction.id);
    setShowHomeOfficeForm(true);
  }

  function handleHomeOfficeSubmit() {
    if (homeOfficeForm.includeInTaxCalculation && !homeOfficeForm.companyId) return;
    if (homeOfficeForm.method === "simplified_square_footage" && num(homeOfficeForm.squareFeet) <= 0) return;
    if (homeOfficeForm.method === "prior_year_estimate" && num(homeOfficeForm.priorYearAmount) < 0) return;
    saveHomeOffice.mutate({
      id: homeOfficeEditId || undefined,
      company_id: homeOfficeForm.companyId || null,
      include_in_tax_calculation: homeOfficeForm.includeInTaxCalculation,
      method: homeOfficeForm.method,
      square_feet: homeOfficeForm.method === "simplified_square_footage" ? num(homeOfficeForm.squareFeet) : null,
      prior_year_amount: homeOfficeForm.method === "prior_year_estimate" ? num(homeOfficeForm.priorYearAmount) : null,
      calculated_amount: homeOfficePreview.calculatedAmount,
      allowed_amount: homeOfficePreview.allowedAmount,
      unused_capped_amount: homeOfficePreview.unusedCappedAmount,
      tax_year: Number(homeOfficeForm.taxYear) || currentYear,
    }, { onSuccess: resetHomeOfficeForm });
  }

  function handleDeleteHomeOffice() {
    if (!homeOfficeDeleteId) return;
    deleteHomeOffice.mutate(homeOfficeDeleteId);
    setHomeOfficeDeleteId(null);
  }


  const streams = taxSettings?.householdIncomeStreams;
  const hasW2Income = !!(streams && (streams.w2Income || streams.spouseW2Income || streams.additionalW2Job));
  const hasSelfEmployedIncome = !!(streams && (streams.business1099Income || streams.k1PartnershipIncome || streams.sCorpIncome));
  const showBusinessSection = showMileage || showHomeOffice;
  // Business-only users keep access to Retirement/HSA inside the business section.
  const showPersonalSection = !(hasSelfEmployedIncome && !hasW2Income) && (showRetirement || showHsa);

  interface CategoryItem {
    value: string;
    label: string;
    icon: typeof Car;
    summary?: string;
    /** One-line explanation of the deduction (Opportunity Card pattern). */
    description: string;
    status: OpportunityStatus;
    actionLabel?: OpportunityActionLabel;
    content?: ReactNode;
    comingSoon?: boolean;
    /** Pre-formatted deduction amount retained for strategy-specific content. */
    amount?: string;
  }




  const mileageContent = (
    <div className="space-y-6">

          <Button onClick={() => setShowAdd(true)} className="gap-2 w-full sm:w-auto min-h-[44px]"><Plus className="h-4 w-4" /> Add Mileage</Button>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm font-semibold">This Month</CardTitle></CardHeader>
              <CardContent className="space-y-1">
                <div className="flex items-baseline justify-between">
                  <span className="text-xs text-muted-foreground">Miles</span>
                  <span className="text-2xl font-bold text-card-foreground tabular-nums">{monthTotalMiles.toLocaleString()}</span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="text-xs text-muted-foreground">Deduction</span>
                  <span className="text-2xl font-bold text-success tabular-nums">{fmt(monthDeduction)}</span>
                </div>
                <p className="text-xs text-muted-foreground pt-1">{MONTHS[selectedMonth - 1]} {selectedYear}</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm font-semibold">Year to Date</CardTitle></CardHeader>
              <CardContent className="space-y-1">
                <div className="flex items-baseline justify-between">
                  <span className="text-xs text-muted-foreground">Miles</span>
                  <span className="text-2xl font-bold text-card-foreground tabular-nums">{ytdTotalMiles.toLocaleString()}</span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="text-xs text-muted-foreground">Deduction</span>
                  <span className="text-2xl font-bold text-success tabular-nums">{fmt(ytdDeduction)}</span>
                </div>
                <p className="text-xs text-muted-foreground pt-1">{selectedYear}</p>
              </CardContent>
            </Card>
          </div>

          {ytdEntries.length > 0 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm font-semibold">Recent activity</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                {[...ytdEntries]
                  .sort((a, b) => b.year - a.year || b.month - a.month)
                  .slice(0, 5)
                  .map((e) => (
                    <div key={e.id} className="flex items-center justify-between text-sm gap-3">
                      <span className="text-muted-foreground truncate">{MONTHS[e.month - 1]} {e.year} — {companyNameById(e.company_id, e.company_name)}</span>
                      <span className="tabular-nums font-medium shrink-0">
                        {Number(e.miles).toLocaleString()} mi
                        <span className="ml-2 text-xs font-normal text-muted-foreground">{fmtRate(getMileageRateForEntry(e))}</span>
                      </span>
                    </div>
                  ))}
              </CardContent>
            </Card>
          )}


          <button
            type="button"
            onClick={() => {
              setShowHistory(true);
              setTimeout(() => document.getElementById("mileage-history")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
            }}
            className="text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            View All
          </button>

          {showHistory && (
          <div id="mileage-history" className="space-y-6">
          <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-end">
            <div className="flex gap-3">
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Month</Label>
                <Select value={String(selectedMonth)} onValueChange={(v) => setSelectedMonth(Number(v))}>
                  <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
                  <SelectContent>{MONTHS.map((m, i) => <SelectItem key={i} value={String(i + 1)}>{m}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Year</Label>
                <Select value={String(selectedYear)} onValueChange={(v) => setSelectedYear(Number(v))}>
                  <SelectTrigger className="w-[100px]"><SelectValue /></SelectTrigger>
                  <SelectContent>{yearOptions.map((y) => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex gap-2 sm:ml-auto">
              <Button variant="outline" onClick={exportCSV} className="gap-2"><Download className="h-4 w-4" /> Export CSV</Button>
            </div>
          </div>


          {byCompany.length > 0 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm font-semibold">Miles by Company — {MONTHS[selectedMonth - 1]}</CardTitle></CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {byCompany.map(([name, miles]) => (
                    <div key={name} className="flex justify-between items-center text-sm">
                      <span className="text-card-foreground">{name}</span>
                      <div className="text-right">
                        <span className="font-semibold tabular-nums">{miles.toLocaleString()} mi</span>
                        <span className="text-muted-foreground ml-3 text-xs">{fmt(miles * getIrsMileageRate(selectedYear, selectedMonth))}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          <div className="glass-card rounded-xl overflow-hidden">
            <div className="px-5 py-3 border-b border-border flex items-center gap-2">
              <Car className="h-4 w-4 text-muted-foreground" />
              <h3 className="text-sm font-semibold text-card-foreground">
                {monthEntries.length} entr{monthEntries.length !== 1 ? "ies" : "y"} — {MONTHS[selectedMonth - 1]} {selectedYear}
              </h3>
            </div>
            <div className="hidden sm:grid sm:grid-cols-[1fr_120px_120px_80px] gap-2 px-5 py-2 border-b border-border bg-muted/30 text-xs font-semibold text-muted-foreground">
              <span>Company</span><span className="text-right">Miles</span><span className="text-right">Deduction</span><span></span>
            </div>
            <div className="divide-y divide-border">
              {isLoading ? (
                <div className="px-5 py-12 text-center text-muted-foreground text-sm">Loading…</div>
              ) : monthEntries.length === 0 ? (
                <div className="px-5 py-12 text-center text-muted-foreground text-sm">No mileage entries for this month.</div>
              ) : (
                monthEntries.map((entry) => (
                  <div key={entry.id} className="flex flex-col sm:grid sm:grid-cols-[1fr_120px_120px_80px] gap-1 sm:gap-2 px-5 py-3 hover:bg-muted/50 transition-colors items-center">
                    <span className="text-sm font-medium text-card-foreground">
                      {companyNameById(entry.company_id, entry.company_name)}
                      {!entry.company_id && (
                        <span className="ml-2 text-[10px] uppercase tracking-wide text-muted-foreground">Unassigned</span>
                      )}
                    </span>
                    <span className="text-sm tabular-nums text-right">{Number(entry.miles).toLocaleString()}</span>
                    <span className="text-sm tabular-nums text-right text-success">
                      {fmt(getMileageEntryDeduction(entry))}
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        {fmtRate(getMileageRateForEntry(entry))}
                      </span>
                    </span>
                    <div className="flex gap-1 justify-end">
                      <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEditMileage(entry)}><Pencil className="h-3.5 w-3.5" /></Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" onClick={() => setDeleteId(entry.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
          </div>
          )}

          <p className="text-xs text-muted-foreground border-t border-border pt-4">
            {selectedYear === 2026
              ? "2026 IRS business mileage rate: 72.5¢ per mile (Jan–Jun), 76.0¢ per mile (Jul–Dec)."
              : !isMileageRateAvailable(selectedYear)
                ? `The IRS has not published the ${selectedYear} business mileage rate yet. Your miles are saved, but no mileage deduction is counted for ${selectedYear} until the rate is available.`
                : `${selectedYear} IRS business mileage rate: ${(getIrsMileageRate(selectedYear) * 100).toFixed(1)}¢ per mile.`}
            {" "}K-1 mileage may be deductible only if unreimbursed partner expenses are allowed or required by the partnership agreement.
          </p>
    </div>
  );

  const homeOfficeIsEmpty = homeOfficeDeductions.length === 0;

  const homeOfficeContent = homeOfficeIsEmpty ? (
    <div className="space-y-3">
      <Button
        onClick={() => { resetHomeOfficeForm(); setShowHomeOfficeForm(true); }}
        className="gap-2 w-full sm:w-auto min-h-[44px]"
      >
        <Plus className="h-4 w-4" /> Set Up Home Office
      </Button>
      <p className="text-sm text-muted-foreground">
        If you regularly work from a dedicated space in your home, you may qualify for a home office deduction.
      </p>
      
    </div>
  ) : (
    <div className="space-y-6">
      <Button onClick={() => { resetHomeOfficeForm(); setShowHomeOfficeForm(true); }} className="gap-2 w-full sm:w-auto min-h-[44px]">
        <Plus className="h-4 w-4" /> Edit Home Office
      </Button>

          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  Home Office
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild><Info className="h-4 w-4 text-muted-foreground" /></TooltipTrigger>
                      <TooltipContent className="max-w-xs">Home office deductions are generally for business use of your home. The simplified method estimates the deduction using square footage. You can also use last year’s deduction as an estimate for planning.</TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </CardTitle>
                <Button onClick={() => { resetHomeOfficeForm(); setShowHomeOfficeForm(true); }} className="gap-2 min-h-[44px]"><Plus className="h-4 w-4" /> Add Deduction</Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {homeOfficeDeductions.map((d) => {
                const company = companies.find((c) => c.id === d.company_id);
                const filing = normalizeFilingType(company?.companyType);
                const trackedForReview = d.include_in_tax_calculation && filing === "k1_partnership";
                const status = !d.include_in_tax_calculation ? "Not included" : trackedForReview ? "Tracked for review" : "Included";
                return (
                  <div key={d.id} className="rounded-lg border border-border p-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <p className="font-semibold text-foreground">{company?.name || "No company selected"}</p>
                          <Badge variant={d.include_in_tax_calculation ? "default" : "secondary"}>{status}</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">{d.method === "simplified_square_footage" ? "Simplified square footage method" : "Prior-year estimate"} • {d.tax_year}</p>
                      </div>
                      <div className="flex gap-1">
                        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => startEditHomeOffice(d)}><Pencil className="h-4 w-4" /></Button>
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" onClick={() => setHomeOfficeDeleteId(d.id)}><Trash2 className="h-4 w-4" /></Button>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
                      <div><p className="text-xs text-muted-foreground">Selected company</p><p className="font-medium text-foreground">{company?.name || "—"}</p></div>
                      <div><p className="text-xs text-muted-foreground">Calculated deduction</p><p className="font-medium text-foreground tabular-nums">{fmt(Number(d.calculated_amount))}</p></div>
                      <div><p className="text-xs text-muted-foreground">Amount used in tax calculation</p><p className="font-medium text-foreground tabular-nums">{fmt(Number(d.allowed_amount))}</p></div>
                      <div><p className="text-xs text-muted-foreground">Tax calculation status</p><p className="font-medium text-foreground">{status}</p></div>
                    </div>
                    {Number(d.unused_capped_amount) > 0 && <p className="text-xs text-muted-foreground">Only {fmt(Number(d.allowed_amount))} of this deduction was used because the deduction cannot exceed the available business profit.</p>}
                  </div>
                );
              })}
            </CardContent>
          </Card>
    </div>
  );

  const retirementIsEmpty = (contributions?.length || 0) === 0 && paycheckLinked.entries.length === 0;

  // Nothing below is shown until every input it is built from has loaded:
  // the tax estimate's inputs (verification of merged payments included),
  // standalone contributions, recorded paychecks and the Planner schedule.
  const retirementInputQueries = [contributionsQuery, incomeEntriesQuery, plannerStreamsQuery, plannerBonusesQuery, plannerOverridesQuery, plannerConversionsQuery];
  const retirementReadiness = resolveRetirementReadiness([
    { isLoading: estimateInputsLoading, isError: estimateInputsFailed, isFetching: estimateInputsRefreshing },
    ...retirementInputQueries.map(retirementInputState),
  ]);
  const retryRetirementInputs = () => {
    retryEstimateInputs();
    for (const q of retirementInputQueries) if (q.isError) void q.refetch();
  };
  const retirementDisplay = retirementDisplayGate(
    retirementDisplayKey(user?.id, currentYear, taxMode),
    {
      room: retirementRoom, history: retirementHistory, unresolved: uncountedRetirementRecords, note: uncountedRetirementNote,
    },
    retirementReadiness,
  );
  const retirementShown = retirementDisplay.status === "ready" ? retirementDisplay.value : null;

  const retirementContent = (
    <div className="space-y-3">
      <Button onClick={() => { resetContribForm(); setShowContribForm(true); }} className="gap-2 w-full sm:w-auto min-h-[44px]">
        <Plus className="h-4 w-4" /> Add Contribution
      </Button>

      {retirementDisplay.status === "failed" && <RetirementPlannerStatus status="failed" onRetry={retryRetirementInputs} />}
      {retirementDisplay.status === "loading" && <RetirementPlannerStatus status="loading" />}
      {retirementDisplay.status === "ready" && retirementDisplay.refreshing && <RetirementPlannerStatus status="refreshing" />}

      {retirementShown?.note && (
        <p role="note" data-testid="uncounted-retirement-note" className="rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground break-words">
          {retirementShown.note} Until then it is held against your contribution limits below, so remaining room is not overstated. <Link to="/link-review" className="font-medium text-primary underline-offset-2 hover:underline">Review linked records</Link>
        </p>
      )}

      {retirementShown && <RetirementPlanner
        room={retirementShown.room}
        history={retirementShown.history}
        unresolved={retirementShown.unresolved}
        companyName={(companyId) => companyId ? companies.find((company) => company.id === companyId)?.name || null : null}
        hasPlannerAccess={hasPlannerAccess && canFeature("projectedContributionCapacity")}
        hasEmployerOpportunityAccess={canFeature("employerContributionOpportunity")}
        hasCapacityAccess={canFeature("projectedContributionCapacity")}
        onEditContribution={(id) => { const c = contributions?.find((x) => x.id === id); if (c) startEditContrib(c); }}
        onDeleteContribution={setContribDeleteId}
        companySettings={(companyId) => { const c = companies.find((x) => x.id === companyId); return { formulaSaved: !!readEmployerContributionFormula(c?.advancedFieldVisibility), partnershipTerms: readPartnershipPlanTerms(c?.advancedFieldVisibility) }; }}
      />}



          {/* Add / edit contribution — modal so it opens visibly on tap */}
          <Dialog open={showContribForm} onOpenChange={(open) => { if (!open) resetContribForm(); }}>
            <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>{contribEditId ? "Edit Contribution" : "Add Retirement Contribution"}</DialogTitle>
              </DialogHeader>

              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label>Contribution account *</Label>
                    <Select
                      value={contribForm.account_type}
                      onValueChange={(v) => {
                        setContribField("account_type", v);
                        if (isIraPlan(v)) {
                          setContribField("company_id", "");
                          setContribField("contribution_type", "personal");
                        } else if (v === "sep_ira") {
                          setContribField("contribution_type", "employer");
                        }
                      }}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{ACCOUNT_TYPES.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  {!isIraPlan(contribForm.account_type) && contribForm.account_type !== "sep_ira" && (
                    <div className="space-y-1.5">
                      <Label>Who made this contribution? *</Label>
                      <Select value={contribForm.contribution_type} onValueChange={(v) => setContribField("contribution_type", v)}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>{CONTRIBUTION_TYPES.filter((c) => c.value !== "personal").map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                  )}
                </div>

                {!isIraPlan(contribForm.account_type) && (
                  <div className="space-y-1.5">
                    <Label>Company / Business {contribRequiresCompany ? "*" : "(optional)"}</Label>
                    <Select value={contribForm.company_id} onValueChange={(v) => setContribField("company_id", v)}>
                      <SelectTrigger><SelectValue placeholder="Select company" /></SelectTrigger>
                      <SelectContent>
                        {selectableForEntry(companies, closedCompanyIds, { currentId: contribForm.company_id }).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {contribRequiresCompany && !contribForm.company_id && (
                      <p className="text-xs text-destructive">Select the company this plan belongs to.</p>
                    )}
                  </div>
                )}
                {isIraPlan(contribForm.account_type) && (
                  <p className="text-xs text-muted-foreground">
                    IRA contributions are personal and are not tied to a company.
                    {contribForm.account_type === "roth_ira"
                      ? " Roth contributions are tracked against the IRA limit but do not reduce taxable income."
                      : " Traditional IRA contributions are tracked; deductibility depends on IRA rules."}
                  </p>
                )}
                {contribForm.account_type === "sep_ira" && (
                  <p className="text-xs text-muted-foreground">SEP IRA contributions are recorded as employer/business contributions.</p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label>Amount *</Label>
                    <Input type="number" min="0" step="0.01" placeholder="0.00" value={contribForm.contribution_amount} onChange={(e) => setContribField("contribution_amount", e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Frequency</Label>
                    <Select value={contribForm.frequency} onValueChange={(v) => setContribField("frequency", v)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{FREQUENCIES.map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}</SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      {contribForm.frequency === "one_time"
                        ? "Saved as the exact amount — not repeated across paychecks."
                        : "Repeating contribution — totals are estimated for the year."}
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Contribution Date</Label>
                    <DateField value={contribForm.contribution_date} onChange={(v) => setContribField("contribution_date", v)} />
                  </div>
                  {contribForm.frequency !== "one_time" && (
                    <div className="space-y-1.5">
                      <Label>End Date (optional)</Label>
                      <DateField value={contribForm.end_date} onChange={(v) => setContribField("end_date", v)} />
                    </div>
                  )}
                </div>

                {!isIraPlan(contribForm.account_type) && (
                  <div className="flex items-center gap-3">
                    <Switch checked={contribForm.apply_to_withholding} onCheckedChange={(v) => setContribField("apply_to_withholding", v)} />
                    <div>
                      <Label className="text-sm">Apply to withholding simulation</Label>
                      <p className="text-xs text-muted-foreground">
                        {contribForm.apply_to_withholding
                          ? "Affects paycheck withholding calculations immediately"
                          : "Only affects annual tax projection"}
                      </p>
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label>Notes</Label>
                  <Input placeholder="Optional notes" value={contribForm.notes} onChange={(e) => setContribField("notes", e.target.value)} />
                </div>
              </div>

              <DialogFooter className="gap-2">
                <Button variant="outline" onClick={resetContribForm}>Cancel</Button>
                <Button
                  onClick={handleContribSubmit}
                  disabled={num(contribForm.contribution_amount) <= 0 || (contribRequiresCompany && !contribForm.company_id)}
                >
                  {contribEditId ? "Save Changes" : "Add Contribution"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>


    </div>
  );

  const hsaContent = hsaEnabled ? (
    <HsaLedgerSection />
  ) : (
    <div className="space-y-3">
      <Button
        className="gap-2 w-full sm:w-auto min-h-[44px]"
        disabled={updateTaxSettings.isPending || !taxSettings?.id}
        onClick={() => taxSettings?.id && updateTaxSettings.mutate({ id: taxSettings.id, hsaEnabled: true })}
      >
        <HeartPulse className="h-4 w-4" /> Enable HSA Tracking
      </Button>
      <p className="text-sm text-muted-foreground">
        An HSA lets you set aside pre-tax dollars for medical costs. Turn on tracking to record contributions and see the tax savings here.
      </p>
    </div>
  );

  // ─── Student Loan Interest (§221) ───────────────────────────
  const savedStudentLoanInterest = Number(taxSettings?.studentLoanInterestAnnual || 0);
  const studentLoanMagi = Math.max(0, Number(estimate?.agi || 0) + Number(estimate?.studentLoanInterestDeduction || 0));
  useEffect(() => {
    setStudentLoanInterestInput(savedStudentLoanInterest ? String(savedStudentLoanInterest) : "");
  }, [savedStudentLoanInterest]);
  // Same shared §221 logic and same filing status the tax engine uses — never
  // re-implement the cap or phase-out here.
  const studentLoanDeductionResult = computeStudentLoanInterestDeduction({
    interestPaid: savedStudentLoanInterest,
    magi: studentLoanMagi,
    filingStatus: taxSettings?.filingStatus ?? "single",
  });
  // Prefer the engine's own value so card and tax estimate can never disagree.
  const studentLoanDeductionAmount = estimate
    ? Number(estimate.studentLoanInterestDeduction || 0)
    : studentLoanDeductionResult.deduction;
  const studentLoanInterestContent = (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Enter the student loan interest you expect to pay this year. If eligible, this may reduce your taxable income.
      </p>
      <div className="space-y-2 max-w-xs">
        <Label htmlFor="student-loan-interest-annual">Annual Student Loan Interest ($)</Label>
        <Input
          id="student-loan-interest-annual"
          type="number"
          inputMode="decimal"
          min="0"
          step="0.01"
          placeholder="0.00"
          className="min-h-[44px]"
          value={studentLoanInterestInput}
          onChange={(e) => setStudentLoanInterestInput(e.target.value)}
        />
      </div>
      <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1">
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Annual interest entered</span>
          <span className="font-medium">{fmt(savedStudentLoanInterest)}</span>
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Estimated deductible amount</span>
          <span className="font-semibold">{fmt(studentLoanDeductionAmount)}</span>
        </div>
        <p className="text-xs text-muted-foreground pt-1">
          Capped at {fmt(STUDENT_LOAN_INTEREST_MAX)} per year and reduced as income rises.
          {studentLoanDeductionResult.ineligibleFilingStatus && savedStudentLoanInterest > 0
            ? " Married filing separately is not eligible for this deduction."
            : studentLoanDeductionAmount === 0 && savedStudentLoanInterest > 0
              ? " Your estimated income phases this deduction out."
              : ""}
        </p>
      </div>
      <Button
        className="w-full sm:w-auto min-h-[44px]"
        disabled={updateTaxSettings.isPending || !taxSettings?.id}
        onClick={() =>
          taxSettings?.id &&
          updateTaxSettings.mutate({
            id: taxSettings.id,
            studentLoanInterestAnnual: Math.max(0, num(studentLoanInterestInput)),
          } as any)
        }
      >
        {savedStudentLoanInterest > 0 ? "Edit Student Loan Interest" : "Add Student Loan Interest"}
      </Button>
    </div>
  );

  // ─── Collapsed-state summaries ───
  // Contribution totals (limit tracking) are deliberately kept separate from
  // personally deductible amounts. Employer-funded HSA / retirement dollars
  // count toward totals and limits but are never deducted again personally.
  const homeOfficeAllowedTotal = homeOfficeDeductions.reduce((s, d) => s + Number(d.allowed_amount || 0), 0);
  const hsaSummary = computeHsaContributionSummary({
    taxYear: currentYear,
    coverage: (taxSettings?.hsaCoverageType as "individual" | "family") || "individual",
    catchUpEligible: !!taxSettings?.hsaAge55Catchup,
    coveragePeriods: taxSettings?.hsaCoveragePeriods,
    contributions: hsaContributions.map((c) => ({
      amount: Number(c.amount) || 0,
      source_type: c.source_type,
      contribution_type: c.contribution_type,
      contribution_date: c.contribution_date,
    })),
  });
  const hsaContributionTotal = hsaSummary.total;
  const hsaPersonalDeduction = hsaSummary.deductibleTotal;
  const retirementSummary = computeRetirementSavingsSummary({
    // Deduction math uses employee pre-tax plan money only. Standalone employer
    // money counts toward totals via the employer bucket (Roth / Traditional IRA
    // are tracked separately in the IRA section).
    standaloneAnnualizedTotal: annualized.employeeTotal,
    paycheckEmployeeTotal: paycheckLinked.employeeTotal,
    paycheckEmployeePretaxTotal: paycheckLinked.pretaxTotal,
    paycheckEmployerTotal: paycheckLinked.employerTotal + annualized.employerTotal,
  });
  const retirementContributionTotal = retirementSummary.contributionTotal;
  // The deduction shown is the one the tax estimate applies for the active
  // income scope, so this page and the estimate cannot disagree; the recorded
  // total is only a stand-in until the estimate has loaded.
  const engineRetirement = engineRetirementDeduction(taxMode === "forecast" ? forecastDebug : actualDebug);
  const retirementPersonalDeduction = engineRetirement ?? retirementSummary.personalDeduction;
  const retirementCardEmpty = retirementIsEmpty && !(retirementPersonalDeduction > 0);
  const incomeScopeLabel = taxSavingsScopeLabel(taxMode, taxYearContext?.position);
  const retirementSummaryText = retirementSummary.employerTotal > 0
    ? `${fmt(retirementContributionTotal)} contributed · ${fmt(retirementSummary.employerTotal)} employer-funded`
    : "From contributions tracked this year";
  // The collapsed card shows no amount until the planner's inputs have loaded.
  const retirementCardState = retirementCardGate(
    retirementDisplayKey(user?.id, currentYear, taxMode),
    { empty: retirementCardEmpty, amount: fmt(retirementPersonalDeduction), summary: retirementSummaryText },
    retirementReadiness,
  );
  const retirementCard = retirementCardState.status === "ready"
    ? {
        empty: retirementCardState.value.empty,
        amount: retirementCardState.value.empty ? undefined : retirementCardState.value.amount,
        summary: retirementCardState.value.empty ? "No contributions yet" : retirementCardState.value.summary,
      }
    : { empty: false, amount: undefined, summary: retirementCardState.status === "failed" ? "Unavailable — some records could not be loaded" : RETIREMENT_LOADING_MESSAGE };
  const hsaSummaryText = hsaSummary.employer > 0
    ? `${fmt(hsaContributionTotal)} contributed · ${fmt(hsaSummary.employer)} employer-funded`
    : "From contributions tracked this year";

  const businessItems: CategoryItem[] = [
    ...(showMileage ? [{
      value: "mileage", label: "Mileage", icon: Car,
      description: "Deduct business driving at the IRS standard mileage rate.",
      status: (ytdTotalMiles > 0 ? "configured" : "not_configured") as OpportunityStatus,
      actionLabel: (ytdTotalMiles > 0 ? "Edit" : "Add") as OpportunityActionLabel,
      amount: ytdTotalMiles > 0 ? fmt(ytdDeduction) : undefined,
      summary: `${ytdTotalMiles.toLocaleString()} miles year to date`,
      content: mileageContent,
    }] : []),
    ...(showHomeOffice ? [{
      value: "home-office", label: "Home Office", icon: Home,
      description: "Deduct a portion of your home costs for a dedicated workspace.",
      status: (homeOfficeIsEmpty ? "not_configured" : "configured") as OpportunityStatus,
      actionLabel: (homeOfficeIsEmpty ? "Set Up" : "Edit") as OpportunityActionLabel,
      amount: homeOfficeIsEmpty ? undefined : fmt(homeOfficeAllowedTotal),
      summary: homeOfficeIsEmpty ? "Not set up yet" : undefined,
      content: homeOfficeContent,
    }] : []),
    ...(!showPersonalSection && showRetirement ? [{
      value: "retirement", label: "Business Retirement", icon: PiggyBank,
      description: "Solo 401(k), SEP and similar contributions lower your taxable income.",
      status: (retirementCard.empty ? "not_configured" : "configured") as OpportunityStatus,
      actionLabel: (retirementCard.empty ? "Add" : "Edit") as OpportunityActionLabel,
      amount: retirementCard.amount,
      summary: retirementCard.summary,
      content: retirementContent,
    }] : []),
    ...(!showPersonalSection && showHsa ? [{
      value: "hsa", label: "HSA", icon: HeartPulse,
      description: "Pre-tax dollars set aside for qualified medical expenses.",
      status: (hsaEnabled ? "configured" : "not_configured") as OpportunityStatus,
      actionLabel: (hsaEnabled ? "Edit" : "Enable") as OpportunityActionLabel,
      amount: hsaEnabled ? fmt(hsaPersonalDeduction) : undefined,
      summary: hsaEnabled ? hsaSummaryText : "Tracking not enabled",
      content: hsaContent,
    }] : []),
    {
      value: "se-health", label: "Self-Employed Health Insurance", icon: HeartPulse,
      description: "Deduct health premiums you pay for yourself and your family.",
      status: "not_available" as OpportunityStatus,
      summary: "Coming soon", comingSoon: true,
    },
  ];

  const standardItemizedItem: CategoryItem = {
    // Always shown: the standard deduction applies to every household,
    // whether or not itemized deductions have been entered.
    value: "salt", label: "Standard & Itemized Deductions", icon: Info,
    description: "Your tax estimate applies the larger of the standard deduction and your itemized deductions (state and local taxes, mortgage interest).",
    status: "configured" as OpportunityStatus,
    actionLabel: "Edit" as OpportunityActionLabel,
    summary: savingsAnalysis
      ? savingsAnalysis.deduction.type === "itemized"
        ? "Itemized deductions are applied"
        : "Standard deduction is applied"
      : undefined,
    content: (
      <div className="space-y-5">
        <DeductionComparison
          deduction={savingsAnalysis?.deduction ?? null}
          state={savingsState}
          itemizedAvailable={canFeature("itemizedDeductions")}
        />
        {canFeature("itemizedDeductions") && <ItemizedDeductionsCard />}
      </div>
    ),
  };

  const personalItems: CategoryItem[] = showPersonalSection
    ? [
        ...(showRetirement ? [{
          value: "retirement", label: "Retirement", icon: PiggyBank,
          description: "Pre-tax retirement contributions reduce your taxable income.",
          status: (retirementCard.empty ? "not_configured" : "configured") as OpportunityStatus,
          actionLabel: (retirementCard.empty ? "Add" : "Edit") as OpportunityActionLabel,
          amount: retirementCard.amount,
          summary: retirementCard.summary,
          content: retirementContent,
        }] : []),
        ...(showHsa ? [{
          value: "hsa", label: "HSA", icon: HeartPulse,
          description: "Pre-tax dollars set aside for qualified medical expenses.",
          status: (hsaEnabled ? "configured" : "not_configured") as OpportunityStatus,
          actionLabel: (hsaEnabled ? "Edit" : "Enable") as OpportunityActionLabel,
          amount: hsaEnabled ? fmt(hsaPersonalDeduction) : undefined,
          summary: hsaEnabled ? hsaSummaryText : "Tracking not enabled",
          content: hsaContent,
        }] : []),
        {
          value: "student-loan-interest", label: "Student Loan Interest", icon: Wallet,
          description: "Enter the student loan interest you expect to pay this year. If eligible, this may reduce your taxable income.",
          status: (savedStudentLoanInterest > 0 ? "configured" : "not_configured") as OpportunityStatus,
          actionLabel: (savedStudentLoanInterest > 0 ? "Edit" : "Add") as OpportunityActionLabel,
          amount: savedStudentLoanInterest > 0 ? fmt(studentLoanDeductionAmount) : undefined,
          summary: savedStudentLoanInterest > 0
            ? `${fmt(savedStudentLoanInterest)} interest entered`
            : "No interest entered",
          content: studentLoanInterestContent,
        },
        // Mortgage interest: Developer users enter it inside the Itemized
        // Deductions (SALT) card below, so the conflicting "Coming soon"
        // mortgage card is suppressed for them and kept for everyone else.
        ...(canFeature("itemizedDeductions")
          ? []
          : [{
              value: "mortgage-interest", label: "Mortgage Interest", icon: Wallet,
              description: "Itemized deduction for qualified home mortgage interest.",
              status: "not_available" as OpportunityStatus, summary: "Coming soon", comingSoon: true,
            }]),
        standardItemizedItem,
        {
          value: "charitable", label: "Charitable Giving", icon: HeartPulse,
          description: "Itemized deduction for donations to qualified charities.",
          status: "not_available" as OpportunityStatus, summary: "Coming soon", comingSoon: true,
        },
        {
          value: "other-adjustments", label: "Other Tax Adjustments", icon: Info,
          description: "Additional above-the-line adjustments that reduce taxable income.",
          status: "not_available" as OpportunityStatus, summary: "Coming soon", comingSoon: true,
        },
      ]
    : [standardItemizedItem];

  // ─── Summary card (display only — reuses amounts already shown on cards) ───
  const configuredItems = [...businessItems, ...personalItems].filter(
    (i) => !i.comingSoon && i.status === "configured",
  );
  // The standard deduction is a baseline, not a strategy the household chose.
  const activeStrategyCount = configuredItems.filter(
    (i) => i.value !== "salt" || savingsAnalysis?.deduction.type === "itemized",
  ).length;
  // Deductible amount and tax saved per card, straight from the comparison.
  const figureFor = (value: string): SavingsFigure | null => {
    if (!savingsAnalysis) return null;
    if (value === "salt") return savingsAnalysis.deduction.applied;
    return (savingsAnalysis.strategies as Record<string, SavingsFigure>)[value] ?? null;
  };

  const activeBusinessItems = businessItems.filter((i) => !i.comingSoon && i.status === "configured");
  const activePersonalItems = personalItems.filter((i) => !i.comingSoon && i.status === "configured");
  const moreItems = [...businessItems, ...personalItems].filter(
    (i) => i.comingSoon || i.status !== "configured",
  );
  // Look up across ALL items (not just moreItems) so the setup dialog stays
  // open when saving the first entry flips the strategy to "configured".
  const setupItem =
    [...businessItems, ...personalItems].find((i) => i.value === setupItemValue) ?? null;

  // Deep links to unfinished strategies open their setup surface rather than an
  // accordion row. Configured strategies retain the existing accordion flow.
  useEffect(() => {
    const hash = location.hash.replace("#", "");
    if (!hash) return;
    const unfinished = moreItems.find((item) => item.value === hash && !item.comingSoon && item.content);
    if (unfinished) {
      setActiveTab("");
      setSetupItemValue(unfinished.value);
    }
    // `moreItems` is derived from the current category data; its signature
    // reruns this when an item's setup state changes after initial loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.hash, moreItems.map((item) => `${item.value}:${item.status}`).join("|")]);

  const renderCategories = (items: CategoryItem[]) => {
    if (items.length === 0) return null;
    return (
      <Accordion
        type="single"
        collapsible
        value={activeTab}
        onValueChange={handleAccordionChange}
        className="overflow-hidden rounded-lg border border-border bg-card"
      >
        {items.map((item) => {
          const figure = figureFor(item.value);
          return (
            <ActiveStrategyRow
              key={item.value}
              value={item.value}
              icon={item.icon}
              label={item.label}
              taxSavings={figure?.savings ?? null}
              deductionAmount={figure?.deductible ?? null}
              figureState={savingsState}
              description={item.value === "retirement" ? undefined : item.description}
              summary={item.value === "retirement" ? undefined : item.summary}
              isOpen={activeTab === item.value}
              itemRef={(el) => { itemRefs.current[item.value] = el; }}
              supportingContent={DEDUCTION_INSIGHTS[item.value] ? (
                <>
                  <WhyThisMattersButton
                    open={openInsight === item.value}
                    onToggle={() => toggleInsight(item.value)}
                    controlsId={`insight-${item.value}`}
                  />
                  {openInsight === item.value && (
                    <DeductionInsightPanel id={`insight-${item.value}`} content={DEDUCTION_INSIGHTS[item.value]} />
                  )}
                </>
              ) : undefined}
            >
              {item.content}
            </ActiveStrategyRow>
          );
        })}
      </Accordion>
    );
  };


  return (
    <div className="space-y-5 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Tax Savings</h1>
          <p className="text-sm text-muted-foreground">Review active strategies and find more ways to save.</p>
        </div>
        <IncomeModeToggle alwaysShow />
      </div>

      <Card>
        <CardContent className="p-4 sm:p-5">
          <div className="space-y-1">
            <p className="text-[11px] uppercase text-muted-foreground">Total Estimated Annual Tax Savings</p>
            <p
              className={savingsAnalysis
                ? "text-3xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums"
                : "text-xl font-medium text-muted-foreground"}
              data-testid="tax-savings-total"
              role={savingsAnalysis ? undefined : "status"}
            >
              {savingsAnalysis
                ? fmtWhole(savingsAnalysis.headline.total)
                : savingsState === "unavailable" ? "Unavailable" : "Calculating…"}
            </p>
            {savingsState === "unavailable" && (
              <p className="text-xs text-muted-foreground">Your saved tax information could not be loaded, so no savings figure is shown.</p>
            )}
            <div className="grid grid-cols-1 gap-x-6 gap-y-2 pt-2 sm:grid-cols-2">
              <SavingsAmount
                label="Standard deduction baseline"
                amount={savingsAnalysis?.headline.standardBaseline ?? null}
                state={savingsState}
                testId="tax-savings-baseline"
              />
              <SavingsAmount
                label="Additional savings from active strategies"
                amount={savingsAnalysis?.headline.activeStrategies ?? null}
                state={savingsState}
                emphasis="savings"
                testId="tax-savings-active"
              />
            </div>
            <p className="pt-1 text-xs text-muted-foreground" data-testid="tax-savings-method">
              Estimated by comparing your household's federal tax with and without these deductions, before withholding, estimated payments and reserves. Individual strategy savings may not add exactly to the combined total because deductions and credits interact.
            </p>
            <p className="text-xs text-muted-foreground" data-testid="tax-savings-scope">Income scope: {incomeScopeLabel}</p>
            {activeStrategyCount > 0 && (
              <p className="flex items-center gap-1.5 pt-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Active strategies are reflected in this estimate.
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="space-y-5">
        {showBusinessSection && activeBusinessItems.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Briefcase className="h-4 w-4 text-muted-foreground" /> Business Tax Savings
            </h2>
            {renderCategories(activeBusinessItems)}
          </section>
        )}
        {activePersonalItems.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <User className="h-4 w-4 text-muted-foreground" /> Personal Tax Savings
            </h2>
            {renderCategories(activePersonalItems)}
          </section>
        )}

        {moreItems.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-sm font-semibold text-foreground">More Tax Savings</h2>
              <span className="text-xs text-muted-foreground">{moreItems.length} opportunities</span>
            </div>
            <div className="overflow-hidden rounded-lg border border-border bg-card">
              {moreItems.map((item) => {
                const Icon = item.icon;
                const canSetUp = !item.comingSoon && Boolean(item.content);
                const row = (
                  <div className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2.5 text-left sm:px-4">
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 break-words text-sm font-medium text-card-foreground">{item.label}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{item.comingSoon ? "Coming soon" : "Not set up"}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </div>
                );
                return canSetUp ? (
                  <Button
                    key={`${item.value}-more`}
                    type="button"
                    variant="ghost"
                    className="h-auto w-full rounded-none border-b border-border p-0 font-normal last:border-b-0 hover:bg-muted/40"
                    onClick={() => setSetupItemValue(item.value)}
                  >
                    {row}
                  </Button>
                ) : (
                  <div key={`${item.value}-more`} className="border-b border-border last:border-b-0">
                    {row}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <Dialog open={Boolean(setupItem)} onOpenChange={(open) => { if (!open) setSetupItemValue(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{setupItem?.label}</DialogTitle>
          </DialogHeader>
          {setupItem && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">{setupItem.description}</p>
              {setupItem.content}
            </div>
          )}
        </DialogContent>
      </Dialog>




      {/* ─── MILEAGE DIALOGS ──────────────────────── */}
      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Mileage Entry</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Company</Label>
              <Select value={addCompanyId} onValueChange={setAddCompanyId}>
                <SelectTrigger><SelectValue placeholder="Select a company" /></SelectTrigger>
                <SelectContent>
                  {selectableForEntry(companies, closedCompanyIds, { currentId: addCompanyId }).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  <SelectItem value={UNASSIGNED_COMPANY_VALUE}>Unassigned (no company)</SelectItem>
                </SelectContent>
              </Select>
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                The deductible amount is added to this company's expenses on Reports & Schedule C.
              </p>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Month</Label>
              <Select value={addMonthYear} onValueChange={setAddMonthYear}>
                <SelectTrigger>
                  <SelectValue placeholder="Select month" />
                </SelectTrigger>
                <SelectContent>
                  {monthYearOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Miles Driven</Label>
              <Input type="number" min="0" step="0.1" value={addMiles} onChange={(e) => setAddMiles(e.target.value)} placeholder="0" />
            </div>
            {(() => {
              const [addYear, addMonth] = addMonthYear.split("-").map(Number);
              return (
                <>
                  <p className="text-xs text-muted-foreground">
                    For {MONTHS[addMonth - 1]} {addYear} • Deduction: {fmt((parseFloat(addMiles) || 0) * getIrsMileageRate(addYear, addMonth))}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {addYear === 2026
                      ? `2026 IRS business mileage rate: ${(getIrsMileageRate(2026, addMonth) * 100).toFixed(1)}¢ per mile for ${MONTHS[addMonth - 1]}.`
                      : !isMileageRateAvailable(addYear)
                        ? `The IRS has not published the ${addYear} business mileage rate yet, so no deduction is counted until it is available.`
                        : `${addYear} IRS business mileage rate: ${(getIrsMileageRate(addYear, addMonth) * 100).toFixed(1)}¢ per mile.`}
                  </p>
                </>
              );
            })()}

            <p className="text-[11px] text-muted-foreground">
              K-1 mileage may be deductible only if unreimbursed partner expenses are allowed or required by the partnership agreement.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={handleAddMileage} disabled={!addCompanyId || !(parseFloat(addMiles) >= 0)}>Add Entry</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editId} onOpenChange={(open) => !open && setEditId(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit Mileage Entry</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Company</Label>
              <Select value={editCompanyId} onValueChange={setEditCompanyId}>
                <SelectTrigger><SelectValue placeholder="Select a company" /></SelectTrigger>
                <SelectContent>
                  {selectableForEntry(companies, closedCompanyIds, { currentId: editCompanyId }).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  <SelectItem value={UNASSIGNED_COMPANY_VALUE}>Unassigned (no company)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs text-muted-foreground mb-1.5 block">Miles Driven</Label><Input type="number" min="0" step="0.1" value={editMiles} onChange={(e) => setEditMiles(e.target.value)} /></div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setEditId(null)}>Cancel</Button>
              <Button onClick={handleEditMileage} disabled={!editCompanyId}>Save</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete Mileage Entry</AlertDialogTitle><AlertDialogDescription>This will permanently remove this mileage entry.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={handleDeleteMileage} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={showHomeOfficeForm} onOpenChange={(open) => !open && resetHomeOfficeForm()}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>{homeOfficeEditId ? "Edit Home Office Deduction" : "Add Home Office Deduction"}</DialogTitle></DialogHeader>
          <div className="space-y-5">
            <div className="flex items-start gap-3 rounded-lg border border-border p-3">
              <Switch checked={homeOfficeForm.includeInTaxCalculation} onCheckedChange={(v) => setHomeOfficeForm((p) => ({ ...p, includeInTaxCalculation: v }))} />
              <div><Label>Include in tax calculation</Label><p className="text-xs text-muted-foreground">Turn on to include this deduction in your estimated tax calculation.</p></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Associated company {homeOfficeForm.includeInTaxCalculation ? "*" : ""}</Label>
                <Select value={homeOfficeForm.companyId} onValueChange={(v) => setHomeOfficeForm((p) => ({ ...p, companyId: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select a business" /></SelectTrigger>
                  <SelectContent>{businessCompanies.map((c) => <SelectItem key={c.id} value={c.id}>{c.name} — {c.companyType}</SelectItem>)}</SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">Choose which business this home office deduction belongs to.</p>
              </div>
              <div className="space-y-1.5">
                <Label>Tax year</Label>
                <Input type="number" value={homeOfficeForm.taxYear} onChange={(e) => setHomeOfficeForm((p) => ({ ...p, taxYear: e.target.value }))} />
              </div>
            </div>
            <RadioGroup value={homeOfficeForm.method} onValueChange={(v) => setHomeOfficeForm((p) => ({ ...p, method: v as HomeOfficeMethod }))} className="grid gap-3 sm:grid-cols-2">
              <Label className="flex items-start gap-3 rounded-lg border border-border p-3"><RadioGroupItem value="simplified_square_footage" /> <span><span className="block">Simplified square footage method</span><span className="block text-xs font-normal text-muted-foreground">Current IRS simplified method is $5 per square foot, up to 300 square feet.</span></span></Label>
              <Label className="flex items-start gap-3 rounded-lg border border-border p-3"><RadioGroupItem value="prior_year_estimate" /> <span><span className="block">Use prior-year estimate</span><span className="block text-xs font-normal text-muted-foreground">Use last year’s home office deduction as a planning estimate for this year.</span></span></Label>
            </RadioGroup>
            {homeOfficeForm.method === "simplified_square_footage" ? (
              <div className="space-y-1.5"><Label>Home office square footage</Label><Input type="number" min="0" step="1" value={homeOfficeForm.squareFeet} onChange={(e) => setHomeOfficeForm((p) => ({ ...p, squareFeet: e.target.value }))} />{homeOfficePreview.isSquareFootageCapped && <p className="text-xs text-muted-foreground">The simplified method is capped at 300 square feet, so only 300 sq ft is used for this estimate.</p>}</div>
            ) : (
              <div className="space-y-1.5"><Label>Prior-year home office deduction amount</Label><Input type="number" min="0" step="0.01" value={homeOfficeForm.priorYearAmount} onChange={(e) => setHomeOfficeForm((p) => ({ ...p, priorYearAmount: e.target.value }))} /></div>
            )}
            <div className="rounded-lg bg-muted/40 p-4 space-y-2">
              <div className="flex justify-between text-sm"><span className="text-muted-foreground">Estimated deduction</span><span className="font-bold text-foreground tabular-nums">{fmt(homeOfficePreview.calculatedAmount)}</span></div>
              {homeOfficePreview.allowedAmount !== homeOfficePreview.calculatedAmount && <div className="flex justify-between text-sm"><span className="text-muted-foreground">Amount used in tax calculation</span><span className="font-semibold text-foreground tabular-nums">{fmt(homeOfficePreview.allowedAmount)}</span></div>}
              {homeOfficeForm.includeInTaxCalculation && homeOfficePreview.allowedAmount === 0 && <p className="text-xs text-muted-foreground">This deduction is saved, but it is not currently reducing taxes because this company does not have available business profit.</p>}
            </div>
            <DialogFooter><Button variant="outline" onClick={resetHomeOfficeForm}>Cancel</Button><Button onClick={handleHomeOfficeSubmit}>Save Deduction</Button></DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!homeOfficeDeleteId} onOpenChange={(open) => !open && setHomeOfficeDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete Home Office Deduction</AlertDialogTitle><AlertDialogDescription>This will remove this home office deduction from the Deductions tab and tax calculations.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={handleDeleteHomeOffice} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ─── RETIREMENT DELETE ────────────────────── */}
      <AlertDialog open={!!contribDeleteId} onOpenChange={(open) => !open && setContribDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete Contribution</AlertDialogTitle><AlertDialogDescription>This will permanently remove this retirement contribution.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={handleDeleteContrib} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
