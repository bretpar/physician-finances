import { useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, PencilLine, Building2, CalendarClock, LineChart } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTaxSettings, useUpdateTaxSettings } from "@/hooks/useTaxSettings";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { YtdCatchupForm } from "@/components/YtdCatchupForm";
import { PlanSelectionStep } from "@/components/onboarding/PlanSelectionStep";
import { isSelectablePlan, type SelectablePlan } from "@/lib/planSelection";
import { useSelectPlan } from "@/hooks/useSelectPlan";

import { useYtdCatchupEntries, backfillYtdCatchupCompanies } from "@/hooks/useYtdCatchup";
import { getUserOrgId } from "@/hooks/useOrgId";
import {
  DEFAULT_ONBOARDING_SETTINGS,
  getAllowedCompanyTypes,
  incomeProfileToSources,
  incomeSourcesToHouseholdStreams,
  onboardingCompanyTypeToFilingType,
  taxRecommendationToWithholdingMethod,
  type OnboardingCompanyDraft,
  type OnboardingCompanyType,
  type OnboardingPayFrequency,
  type IncomeProfileType,
  type UserOnboardingSettings,
} from "@/lib/onboarding";
import { buildOnboardingIncomePlan, plannerScheduleFor, ONBOARDING_PLAN_KEY, type OnboardingPlanMeta } from "@/lib/onboardingIncomePlan";
import { onboardingYtdBaseline } from "@/lib/onboardingForecast";
import { buildProjectedIncomeStreamInsert } from "@/hooks/useProjectedIncome";
import { getTodayLocalDateString } from "@/lib/localDate";
import { ownershipChangePatch as onboardingRolePatch, resolveElectionRole } from "@/lib/companyYearElections";

// Step 3 is the required Free vs Premium plan-selection step.
const TOTAL_STEPS = 3;
const PLAN_CHOICE_KEY = "paycheckmd-onboarding-plan";
const PENDING_DESTINATION_KEY = "paycheckmd-onboarding-destination";

const companyTypeLabels: Record<OnboardingCompanyType, string> = {
  w2: "W-2 Employer",
  "1099": "1099 Business",
  k1: "K-1 Partnership / S-Corp",
};

function SelectCard({ selected, title, description, onClick, children }: { selected: boolean; title: string; description: string; onClick: () => void; children?: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={cn("w-full rounded-xl border p-4 text-left transition-colors", selected ? "border-primary bg-primary/5" : "border-border bg-card hover:bg-muted/40")}>
      <div className="flex items-start gap-3">
        <span className={cn("mt-0.5 flex h-5 w-5 items-center justify-center rounded-full border", selected ? "border-primary bg-primary text-primary-foreground" : "border-border")}>
          {selected && <Check className="h-3 w-3" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-card-foreground">{title}</span>
          <span className="mt-1 block text-xs text-muted-foreground">{description}</span>
          {children && <span className="mt-3 block text-xs text-muted-foreground">{children}</span>}
        </span>
      </div>
    </button>
  );
}

export default function Onboarding() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user, loading: authLoading, signOut } = useAuth();
  const { data: taxSettings, isLoading } = useTaxSettings(!!user);
  const updateTaxSettings = useUpdateTaxSettings();
  const [step, setStep] = useState(() => Math.min(TOTAL_STEPS, Math.max(1, Number(sessionStorage.getItem("paycheckmd-onboarding-step")) || 1)));
  const [saving, setSaving] = useState(false);
  const selectPlan = useSelectPlan();
  const [planChoice, setPlanChoice] = useState<SelectablePlan | null>(() => {
    try {
      const raw = typeof window !== "undefined" ? sessionStorage.getItem(PLAN_CHOICE_KEY) : null;
      return isSelectablePlan(raw) ? raw : null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      if (planChoice) sessionStorage.setItem(PLAN_CHOICE_KEY, planChoice);
      else sessionStorage.removeItem(PLAN_CHOICE_KEY);
    } catch { /* non-fatal */ }
  }, [planChoice]);
  const [draft, setDraft] = useState<UserOnboardingSettings>(() => ({ ...DEFAULT_ONBOARDING_SETTINGS }));
  const COMPANY_DRAFTS_KEY = "paycheckmd-onboarding-company-drafts";
  const [companyDrafts, setCompanyDrafts] = useState<OnboardingCompanyDraft[]>(() => {
    try {
      if (typeof window === "undefined") return [];
      const raw = sessionStorage.getItem(COMPANY_DRAFTS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as OnboardingCompanyDraft[]) : [];
    } catch {
      return [];
    }
  });
  // Persist companyDrafts across re-renders / step transitions so that a
  // refetch-triggered render (or an accidental remount) cannot wipe the
  // employers the user just added — which previously caused the YTD step
  // to show "No companies yet" even after a successful continue.
  useEffect(() => {
    try {
      sessionStorage.setItem(COMPANY_DRAFTS_KEY, JSON.stringify(companyDrafts));
    } catch {
      /* sessionStorage may be unavailable; non-fatal */
    }
  }, [companyDrafts]);
  // New onboarding order: company setup first → ask about YTD catch-up →
  // (optionally) catch-up form. Kept the same sub-step identifiers so any
  // in-progress local state from prior sessions still maps correctly.
  const CATCHUP_SUBSTEP_KEY = "paycheckmd-onboarding-catchup-substep";
  const [catchupSubStep, setCatchupSubStep] = useState<"ask" | "form" | "company">(() => {
    try {
      const raw = typeof window !== "undefined" ? sessionStorage.getItem(CATCHUP_SUBSTEP_KEY) : null;
      return raw === "ask" || raw === "form" || raw === "company" ? raw : "company";
    } catch {
      return "company";
    }
  });
  useEffect(() => {
    try { sessionStorage.setItem(CATCHUP_SUBSTEP_KEY, catchupSubStep); } catch { /* non-fatal */ }
  }, [catchupSubStep]);
  // When the brand-new user lands here right after signup we show a single
  // "How do you want to add income?" picker instead of the multi-step flow.
  const [showIncomeMethodPicker, setShowIncomeMethodPicker] = useState(
    () => typeof window !== "undefined" && sessionStorage.getItem("paycheckmd-onboarding-start") === "income-method",
  );
  const { data: existingCatchups, isLoading: catchupsLoading } = useYtdCatchupEntries();
  const { data: existingCompanies, isLoading: companiesLoading } = useQuery({
    queryKey: ["onboarding-existing-companies", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("companies")
        .select("id, name, company_type, pay_frequency, employee_role, advanced_field_visibility, include_se_tax_in_recommendation, projected_annual_gross")
        .eq("user_id", user!.id);
      if (error) throw error;
      return (data || []) as any[];
    },
  });

  const [editingCatchup, setEditingCatchup] = useState<import("@/hooks/useYtdCatchup").YtdCatchupEntry | null>(null);
  const [catchupFormKey, setCatchupFormKey] = useState(0);
  const [showCatchupForm, setShowCatchupForm] = useState(true);
  const [lastSavedName, setLastSavedName] = useState<string | null>(null);
  const [localSavedCatchups, setLocalSavedCatchups] = useState(0);
  const catchupFormRef = useRef<HTMLDivElement | null>(null);
  const filingStatusRef = useRef<UserOnboardingSettings["filingStatus"]>("single");
  const [planReady, setPlanReady] = useState(false);
  const planCreatedRef = useRef(false);
  const [incomeKinds, setIncomeKinds] = useState<{ w2: boolean; form1099: boolean; k1: boolean; other: boolean }>({ w2: true, form1099: true, k1: false, other: false });
  // Reflect the saved profile once, so resumed sessions show the right picks.
  const kindsHydratedRef = useRef(false);
  useEffect(() => {
    if (kindsHydratedRef.current || !taxSettings) return;
    kindsHydratedRef.current = true;
    const p = taxSettings.incomeProfileType;
    if (!p) return;
    const other = (taxSettings.enabledPersonalIncomeTypes || []).includes("other");
    setIncomeKinds({ w2: p !== "business_only", form1099: p !== "w2_only", k1: p === "business_only", other });
  }, [taxSettings]);

  const settingsId = taxSettings?.id;
  const merged = useMemo(() => taxSettings ? {
    ...draft,
    firstName: draft.firstName || taxSettings.onboardingFirstName || "",
    filingStatus: draft.filingStatus || taxSettings.filingStatus || "single",
    onboardingStep: taxSettings.onboardingStep || draft.onboardingStep || 1,
    incomeProfileType: draft.incomeProfileType || taxSettings.incomeProfileType,
  } : draft, [draft, taxSettings]);
  const catchupChoice = merged.ytdCatchupChoice ?? null;

  // Hydrate local draft/step from server ONCE on initial load. Subsequent
  // refetches (triggered by our own persist() calls) must NOT overwrite the
  // user's in-progress local state — otherwise clicking Continue can race the
  // refetch and snap the UI back to a previous step or reset the income-type
  // selection the user just made.
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (hydratedRef.current) return;
    if (!user || isLoading || !taxSettings) return;
    hydratedRef.current = true;
    const savedStep = Math.min(TOTAL_STEPS, Math.max(1, taxSettings.onboardingStep || 1));
    filingStatusRef.current = taxSettings.filingStatus || "single";
    setStep(savedStep);
    sessionStorage.setItem("paycheckmd-onboarding-step", String(savedStep));
    setDraft((current) => ({
      ...current,
      firstName: current.firstName || taxSettings.onboardingFirstName || "",
      filingStatus: taxSettings.filingStatus || current.filingStatus || "single",
      onboardingStep: savedStep,
      incomeProfileType: taxSettings.incomeProfileType || current.incomeProfileType,
      enabledIncomeSources: taxSettings.enabledIncomeSources || current.enabledIncomeSources,
      enabledPersonalIncomeTypes: taxSettings.enabledPersonalIncomeTypes || current.enabledPersonalIncomeTypes,
      taxRecommendationMethod: taxSettings.taxRecommendationMethod || current.taxRecommendationMethod,
      flatFederalRate: taxSettings.flatFederalRate ?? current.flatFederalRate,
      flatStateRate: taxSettings.flatStateRate ?? current.flatStateRate,
      deductionStrategy: taxSettings.deductionStrategy || current.deductionStrategy,
      enabledDeductionTypes: taxSettings.enabledDeductionTypes || current.enabledDeductionTypes,
      subscriptionTier: taxSettings.subscriptionTier || current.subscriptionTier,
      ytdCatchupChoice: taxSettings.ytdCatchupChoice ?? current.ytdCatchupChoice ?? null,
    }));
  }, [user, isLoading, taxSettings]);

  // No auto-advance between sub-steps based on catchupChoice. The new flow
  // is driven explicitly: Continue advances company → ask → form, and the
  // "ask" SelectCards just record the choice. This prevents jumping past
  // the company setup step when the user reloads with a saved choice.

  // Auto-seed the first company draft when we land on the company sub-step so
  // the employer-name input is rendered without requiring a click on
  // "Add another...". Keeps the manual UI behavior identical when the user
  // has already added drafts.
  //
  // IMPORTANT: do NOT seed a blank/default W-2 draft until BOTH the catch-up
  // and existing-companies queries have resolved. Otherwise, on a refresh or
  // re-login where sessionStorage is empty, we'd snap in a default W-2 row
  // before the saved W-2 + 1099 sources hydrate from the DB — which is the
  // resume regression this guards against.
  const filingTypeToOnboardingType = (ct: string | null | undefined): OnboardingCompanyType | null => {
    if (ct === "w2") return "w2";
    if (ct === "1099_schedule_c" || ct === "1099") return "1099";
    if (ct === "k1_partnership" || ct === "k1_scorp" || ct === "k1") return "k1";
    return null;
  };
  useEffect(() => {
    if (step !== 2) return;
    if (catchupSubStep !== "company") return;
    if (!user) return;
    // Wait for both queries before considering seeding a default empty draft.
    if (catchupsLoading || companiesLoading) return;
    setCompanyDrafts((current) => {
      // If the user already has drafts (from sessionStorage or in-session edits)
      // never overwrite them.
      if (current.length > 0 && current.some((c) => (c.name || "").trim())) return current;
      const allowed = getAllowedCompanyTypes(merged.incomeProfileType);
      const fromCompanies: OnboardingCompanyDraft[] = ((existingCompanies as any[]) || [])
        .map((c) => {
          const t = filingTypeToOnboardingType(c.company_type);
          if (!t || !allowed.includes(t)) return null;
          return {
            name: String(c.name || ""),
            type: t,
            description: "",
            payFrequency: t === "w2" ? ((c.pay_frequency as OnboardingPayFrequency) || "biweekly") : undefined,
            projectedAnnualGross: c.projected_annual_gross ?? null,
            // Who works the job this year (an election for the year wins over the employer's saved setting).
            employeeRole: t === "w2" ? ((resolveElectionRole(c.advanced_field_visibility, c.employee_role, Number(getTodayLocalDateString().slice(0, 4))) as "primary" | "spouse") || "primary") : null,
            k1SeTaxable: t === "k1" ? (c.include_se_tax_in_recommendation ? "active" : "passive") : null,
          } as OnboardingCompanyDraft;
        })
        .filter((c): c is OnboardingCompanyDraft => !!c && !!c.name);
      const fromCatchups: OnboardingCompanyDraft[] = (existingCatchups || [])
        .filter((entry) => entry.company_name)
        .map((entry) => ({
          name: entry.company_name,
          type: entry.source_type === "w2" ? "w2" as const : entry.source_type === "1099_k1" ? "1099" as const : allowed[0],
          description: "",
          payFrequency: entry.source_type === "w2" ? "biweekly" as const : undefined,
        }))
        .filter((company) => allowed.includes(company.type));
      // Merge by normalized name. Companies (user-confirmed types) win over
      // catch-up-derived defaults; never duplicate by name.
      const byName = new Map<string, OnboardingCompanyDraft>();
      for (const c of fromCatchups) byName.set(c.name.trim().toLowerCase(), c);
      for (const c of fromCompanies) byName.set(c.name.trim().toLowerCase(), c);
      const hydrated = Array.from(byName.values());
      if (hydrated.length > 0) return hydrated;
      // No saved sources anywhere — only now is it safe to seed blank rows,
      // one per income type picked on screen 1.
      const picked: OnboardingCompanyType[] = [];
      if (incomeKinds.w2 && allowed.includes("w2")) picked.push("w2");
      if (incomeKinds.form1099 && allowed.includes("1099")) picked.push("1099");
      if (incomeKinds.k1 && allowed.includes("k1")) picked.push("k1");
      const types = picked.length > 0 ? picked : [allowed[0]];
      return types.map((type) => ({ name: "", type, description: "" }));
    });
  }, [step, catchupSubStep, merged.incomeProfileType, existingCatchups, existingCompanies, catchupsLoading, companiesLoading, user]);

  // Resume the catch-up sub-step from saved progress on initial hydration so
  // a refresh after saving YTD cards doesn't dump the user back on the
  // company setup screen with a default W-2 row.
  const resumeSubStepRef = useRef(false);
  useEffect(() => {
    if (resumeSubStepRef.current) return;
    if (!user || catchupsLoading || companiesLoading) return;
    if (!taxSettings) return;
    resumeSubStepRef.current = true;
    const hasCatchups = (existingCatchups || []).length > 0;
    const choice = (taxSettings as any).ytdCatchupChoice ?? null;
    if (hasCatchups || choice === "yes") {
      setCatchupSubStep("form");
    } else if (choice === "no" || choice === "skip") {
      setCatchupSubStep("ask");
    }
  }, [user, taxSettings, existingCatchups, catchupsLoading, companiesLoading]);


  // Never navigate away while an onboarding submit is in progress. A transient
  // auth event (token refresh, brief `null` between `SIGNED_IN` events) during
  // completeOnboarding used to bounce the user to /signup and leave onboarding
  // in a partially-persisted state (only the first company saved, but
  // onboarding_complete=true). Keep the user on the onboarding screen until
  // the orchestrated submit finishes and explicitly navigates.
  if (!authLoading && !user && !saving) return <Navigate to="/login" replace />;
  if (user && !saving && !planReady && taxSettings?.onboardingComplete === true) return <Navigate to="/" replace />;


  const patch = (updates: Partial<UserOnboardingSettings>) => setDraft((current) => ({ ...current, ...updates }));

  const allowedCompanyTypes = getAllowedCompanyTypes(merged.incomeProfileType);
  const companySetupCopy = {
    w2_only: {
      title: "Add your employer",
      subtitle: "Add the employer that sends your W-2 paycheck. You can add more later in Settings.",
      nameLabel: "Employer name",
      namePlaceholder: "e.g. Providence",
      addLabel: "Add another W-2 employer",
    },
    w2_plus_business: {
      title: "Add your income sources",
      subtitle: "Add the employers, businesses, or partnerships you want PaycheckMD to track. You can add more later.",
      nameLabel: "Company or employer name",
      namePlaceholder: "e.g. Hospital Group or Consulting LLC",
      addLabel: "Add another income source",
    },
    business_only: {
      title: "Add your business income sources",
      subtitle: "Add the businesses, partnerships, or contractor income sources you want PaycheckMD to track. You can add more later.",
      nameLabel: "Company or business name",
      namePlaceholder: "e.g. Consulting LLC",
      addLabel: "Add another business source",
    },
  }[merged.incomeProfileType];

  const addCompanyDraft = () => setCompanyDrafts((current) => [...current, { name: "", type: allowedCompanyTypes[0], description: "" }]);
  const updateCompanyDraft = (index: number, updates: Partial<OnboardingCompanyDraft>) => setCompanyDrafts((current) => current.map((item, i) => i === index ? { ...item, ...updates } : item));
  const removeCompanyDraft = (index: number) => setCompanyDrafts((current) => current.filter((_, i) => i !== index));

  /**
   * Every "finish setup" path routes through the required plan step first;
   * onboarding can only complete once a plan has been chosen.
   */
  const goToPlanStep = async () => {
    setStep(3);
    sessionStorage.setItem("paycheckmd-onboarding-step", "3");
    patch({ onboardingStep: 3 });
    if (settingsId) {
      try {
        await persist({ onboardingStep: 3 }, "goToPlanStep");
      } catch (e) {
        console.warn("[onboarding] could not persist plan step", e);
      }
    }
  };

  const goBack = async () => {
    if (step === 1) return;
    if (step === 2 && catchupSubStep === "form") {
      setCatchupSubStep("ask");
      return;
    }
    if (step === 2 && catchupSubStep === "ask") {
      setCatchupSubStep("company");
      return;
    }
    // step 3 → back to step 2 form/ask/company (resume where they were)
    const nextStep = step - 1;
    setStep(nextStep);
    sessionStorage.setItem("paycheckmd-onboarding-step", String(nextStep));
    patch({ onboardingStep: nextStep });
    if (settingsId) await persist({ onboardingStep: nextStep }, "goBack");
  };

  const selectIncomeProfile = (incomeProfileType: IncomeProfileType, otherIncome = incomeKinds.other) => {
    const allowed = getAllowedCompanyTypes(incomeProfileType);
    patch({
      incomeProfileType,
      enabledIncomeSources: incomeProfileToSources(incomeProfileType),
      taxRecommendationMethod: "dynamic_actual",
      deductionStrategy: "standard",
      enabledPersonalIncomeTypes: otherIncome ? ["other"] : [],
    });
    setCompanyDrafts((current) => current.map((company) => allowed.includes(company.type) ? company : { ...company, type: allowed[0] }));
  };

  // Screen 1 multi-select → existing income profile (W-2 / business / both).
  const toggleIncomeKind = (kind: keyof typeof incomeKinds) => {
    const next = { ...incomeKinds, [kind]: !incomeKinds[kind] };
    setIncomeKinds(next);
    const hasBiz = next.form1099 || next.k1;
    const profile: IncomeProfileType = next.w2 && hasBiz ? "w2_plus_business" : hasBiz ? "business_only" : "w2_only";
    selectIncomeProfile(profile, next.other);
  };

  const selectFilingStatus = async (filingStatus: UserOnboardingSettings["filingStatus"]) => {
    filingStatusRef.current = filingStatus;
    patch({ filingStatus });
    if (!settingsId) return;
    try {
      await updateTaxSettings.mutateAsync({ id: settingsId, filingStatus });
    } catch (e: any) {
      toast.error(e?.message || "Could not save filing status.");
    }
  };

  const skipCompanyStep = async () => {
    if (saving) return;
    // Ignore blank placeholder rows so "Skip for now" works from a fresh
    // signup where the company step auto-seeds an empty draft.
    setCompanyDrafts((current) => current.filter((c) => c.name.trim()));
    // Skipping the company step still requires the plan selection step.
    await goToPlanStep();
  };

  async function createOnboardingCompanies() {
    if (!user) return;
    const allowed = getAllowedCompanyTypes(merged.incomeProfileType);
    const { data: persistedCatchups } = await (supabase as any)
      .from("ytd_catchup_entries")
      .select("company_name, source_type, gross_income")
      .eq("user_id", user.id);
    const normName = (s: string) => String(s || "").trim().toLowerCase();
    const catchupDrafts: OnboardingCompanyDraft[] = ((persistedCatchups || []) as any[])
      .filter((entry) => entry.company_name)
      .map((entry) => ({
        name: String(entry.company_name || ""),
        // Default catchup-derived business rows to 1099. The user's explicit
        // selection in the company setup step (k1, etc.) overrides this via
        // dedupe-by-name below — never insert both.
        type: entry.source_type === "w2" ? "w2" : entry.source_type === "1099_k1" ? "1099" : allowed[0],
        description: "",
        payFrequency: entry.source_type === "w2" ? ("biweekly" as const) : undefined,
        projectedAnnualGross: Number(entry.gross_income) > 0 ? Number(entry.gross_income) : null,
      }))
      .filter((company) => allowed.includes(company.type));

    // Build a name-keyed map. User-entered drafts take priority over
    // catch-up-derived drafts so picking "K-1" in the company step
    // reclassifies the row instead of creating a parallel 1099 record.
    const draftsByName = new Map<string, OnboardingCompanyDraft>();
    for (const cd of catchupDrafts) {
      const k = normName(cd.name);
      if (k) draftsByName.set(k, { ...cd, name: cd.name.trim() });
    }
    for (const ud of companyDrafts) {
      const trimmed = { ...ud, name: ud.name.trim(), description: ud.description?.trim() || "" };
      const k = normName(trimmed.name);
      if (!k && !trimmed.description) continue;
      if (!k) continue;
      const prior = draftsByName.get(k);
      // User draft wins on type/payFrequency/k1SeTaxable; preserve
      // projectedAnnualGross from the catch-up if the user didn't provide one.
      draftsByName.set(k, {
        ...prior,
        ...trimmed,
        projectedAnnualGross: trimmed.projectedAnnualGross ?? prior?.projectedAnnualGross ?? null,
      });
    }
    const mergedDrafts = Array.from(draftsByName.values());
    const incompleteDraft = mergedDrafts.find((company) => !company.name || !company.type);
    if (incompleteDraft) throw new Error("Add a company name or remove the unfinished company card.");
    const validDrafts = mergedDrafts.filter((company) => company.name && allowed.includes(company.type));
    if (validDrafts.length === 0) return;
    const orgId = await getUserOrgId();
    const { data: existing, error: existingError } = await supabase
      .from("companies")
      .select("id, name, company_type, employee_role, advanced_field_visibility")
      .eq("user_id", user.id);
    if (existingError) throw existingError;
    // Dedupe against existing companies by normalized name ONLY (not name+type)
    // so a previously-created "Northwest Orthopedic Partners" as 1099 is
    // updated to k1_partnership rather than duplicated when the user
    // re-classifies it during company setup.
    const existingByName = new Map<string, any>();
    for (const c of (existing || []) as any[]) {
      const k = normName(c.name);
      if (k && !existingByName.has(k)) existingByName.set(k, c);
    }

    const toInsert: any[] = [];
    const toUpdate: Array<{ id: string; patch: any }> = [];
    for (const company of validDrafts) {
      const companyType = onboardingCompanyTypeToFilingType(company.type);
      const isK1 = company.type === "k1";
      // Active K-1 → SE tax applies. Passive → no SE tax. "Unsure" defaults
      // conservatively to NOT including SE tax in recommendations (matches
      // typical limited-partner behavior); user can flip in Settings.
      const includeSeTax = isK1
        ? company.k1SeTaxable === "active"
        : true;
      // Persist explicit K-1 treatment so Reports classification doesn't
      // have to rely on the SE-tax fallback. "Unsure" leaves it null.
      const k1Treatment: "active_partnership" | "passive" | null = isK1
        ? company.k1SeTaxable === "active"
          ? "active_partnership"
          : company.k1SeTaxable === "passive"
            ? "passive"
            : null
        : null;
      const row = {
        user_id: user.id,
        organization_id: orgId,
        name: company.name,
        nickname: company.description || company.name,
        notes: company.description || "",
        company_type: companyType,
        source_kind: company.type === "w2" ? "w2_employer" : companyType,
        include_in_tax: true,
        default_setaside_method: "recommended",
        default_setaside_pct: null,
        advanced_field_visibility: {},
        apply_business_state_tax: true,
        include_se_tax_in_recommendation: includeSeTax,
        k1_tax_treatment: k1Treatment,
        pay_frequency: company.type === "w2" ? (company.payFrequency || "biweekly") : null,
        projected_annual_gross: company.projectedAnnualGross ?? null,
        // Persist W-2 spouse/primary ownership so the W-4 page and Personal
        // Income labels can show the correct owner. Only meaningful for W-2.
        employee_role:
          company.type === "w2" ? (company.employeeRole || "primary") : null,
      };
      const existingRow = existingByName.get(normName(company.name));
      if (existingRow) {
        // Reclassify only if changed. Always patch SE-tax flag for K-1.
        const patch: any = {};
        if (existingRow.company_type !== companyType) {
          patch.company_type = companyType;
          patch.source_kind = row.source_kind;
        }
        if (isK1) {
          patch.include_se_tax_in_recommendation = includeSeTax;
          if (k1Treatment !== null) patch.k1_tax_treatment = k1Treatment;
        }
        if (company.type === "w2") {
          // Row-scoped: persist each W-2 employer's own role independently.
          // Default to "primary" when the draft never set one so the DB
          // reflects what the UI shows (the selector defaults to You).
          Object.assign(patch, onboardingRolePatch(existingRow, company.employeeRole || "primary", Number(getTodayLocalDateString().slice(0, 4))));
        }
        if (Number(company.projectedAnnualGross) > 0) {
          patch.projected_annual_gross = Number(company.projectedAnnualGross);
        }
        if (Object.keys(patch).length > 0) toUpdate.push({ id: existingRow.id, patch });
      } else {
        toInsert.push(row);
      }
    }

    if (toInsert.length > 0) {
      const { error } = await supabase.from("companies").insert(toInsert as any);
      if (error) throw error;
    }
    for (const u of toUpdate) {
      const { error } = await supabase.from("companies").update(u.patch as any).eq("id", u.id);
      if (error) console.warn("[onboarding] company reclassify update failed", error);
    }
    // Link YTD catch-up entries + their mirror tx/income rows to the final
    // company by normalized name (now unique per name → backfill matches
    // unambiguously and propagates the K-1 company_type onto the mirrors).
    try { await backfillYtdCatchupCompanies(); } catch (e) { console.warn("[onboarding] backfill ytd catch-up failed", e); }
  }

  /**
   * Create one Income Planner stream per company that has an expected annual
   * amount, starting today. Skips companies that already have an active
   * Planner stream (explicit plans win). Never writes ledger rows,
   * paychecks, or withholding. Returns true when at least one plan exists.
   */
  async function createOnboardingIncomePlan(): Promise<boolean> {
    if (!user) return false;
    const drafts = companyDrafts.filter((c) => c.name.trim() && Number(c.projectedAnnualGross) > 0);
    if (drafts.length === 0) return false;
    const today = getTodayLocalDateString();
    const taxYear = Number(today.slice(0, 4));
    const orgId = await getUserOrgId();
    const { data: comps, error } = await supabase
      .from("companies")
      .select("id, name, company_type, pay_frequency, employee_role, advanced_field_visibility")
      .eq("user_id", user.id)
      .is("archived_at", null);
    if (error) throw error;
    const { data: existingStreams } = await supabase
      .from("projected_income_streams")
      .select("id, source_id, company, is_active")
      .eq("user_id", user.id);
    const norm = (s: string) => String(s || "").trim().toLowerCase();
    // Fresh read after company backfill: detailed paystub YTD wins over an
    // overlapping simplified estimate, without creating any actual income.
    const { data: detailedYtd, error: ytdError } = await supabase.from("ytd_catchup_entries")
      .select("company_id, company_name, tax_year, gross_income, period_end")
      .eq("user_id", user.id).eq("tax_year", taxYear);
    if (ytdError) throw ytdError;
    let any = false;
    for (const d of drafts) {
      const comp = ((comps || []) as any[]).find((c) => norm(c.name) === norm(d.name));
      if (!comp) continue;
      const covered = ((existingStreams || []) as any[]).some(
        (s) => s.is_active && (s.source_id === comp.id || norm(s.company) === norm(d.name)),
      );
      if (covered) { any = true; continue; }
      const plan = buildOnboardingIncomePlan({
        annual: Number(d.projectedAnnualGross),
        ytd: onboardingYtdBaseline(d.ytdIncome, (detailedYtd || [])
          .filter((e) => e.period_end < today && (e.company_id ? e.company_id === comp.id : norm(e.company_name) === norm(comp.name)))
          .map((e) => Number(e.gross_income) || 0)),
        payFrequency: d.type === "w2" ? (d.payFrequency || comp.pay_frequency) : null,
        today,
      });
      if (!plan || plan.occurrences === 0) continue;
      const companyType = d.type === "w2" ? "w2" : d.type === "k1" ? "k1" : "1099";
      const subtype = d.type === "w2"
        ? ((d.employeeRole || resolveElectionRole(comp.advanced_field_visibility, comp.employee_role, taxYear)) === "spouse" ? "w2_partner" : "w2_user")
        : d.type === "k1" ? "k1_partnership" : "1099_schedule_c";
      const periods = plannerScheduleFor(d.type === "w2" ? (d.payFrequency || comp.pay_frequency) : null).periodsPerYear;
      const expensePerPeriod = d.type === "1099" && Number(d.annualExpenses) > 0
        ? Math.round((Number(d.annualExpenses) / periods) * 100) / 100
        : 0;
      const { data: insertedStream, error: insErr } = await supabase.from("projected_income_streams").insert(
        buildProjectedIncomeStreamInsert({
          company: comp.name,
          company_type: companyType,
          source_id: comp.id,
          ui_income_subtype: subtype,
          pay_frequency: plan.plannerFrequency,
          custom_interval_days: plan.customIntervalDays,
          start_date: plan.startDate,
          end_date: plan.endDate,
          paycheck_amount: plan.perOccurrence,
          forecast_expense_per_period: expensePerPeriod,
          forecast_expense_notes: expensePerPeriod > 0 ? "Estimated from onboarding" : "",
          notes: "Estimated from your expected annual income during setup.",
        }, user.id, orgId) as any,
      ).select("id").single();
      if (insErr) { console.warn("[onboarding] plan stream insert failed", insErr); continue; }
      if (!insertedStream) continue;
      const meta: OnboardingPlanMeta = { taxYear, annual: Number(d.projectedAnnualGross), ytdEntered: d.ytdIncome ?? null,
        originalPlan: { streamId: insertedStream.id, startDate: plan.startDate, historicalGross: Math.max(0, Number(d.projectedAnnualGross) - plan.plannedRemaining) } };
      await supabase.from("companies").update({
        projected_annual_gross: Number(d.projectedAnnualGross),
        advanced_field_visibility: { ...((comp.advanced_field_visibility as any) || {}), [ONBOARDING_PLAN_KEY]: meta },
      } as any).eq("id", comp.id);
      any = true;
    }
    if (any) qc.invalidateQueries({ queryKey: ["projected_income_streams"] });
    return any;
  }




  async function persist(partial: Partial<UserOnboardingSettings> = {}, context = "onboarding") {
    if (!settingsId) throw new Error("Onboarding settings are still loading. Please try again in a moment.");
    // SECURITY: Re-validate auth with the server (getUser, not getSession)
    // and confirm the settings row we're about to write actually belongs to
    // the current authenticated user. This blocks any edge case where a
    // stale settingsId from a previous user's React Query cache could be
    // applied to the wrong account.
    const { data: authData } = await supabase.auth.getUser();
    const authUid = authData?.user?.id ?? null;
    if (!authUid) {
      throw new Error("You are signed out. Please sign in again.");
    }
    if (user && user.id !== authUid) {
      console.error("[onboarding] auth uid mismatch with context user", { contextUser: user.id, authUid });
      throw new Error("Session changed. Please reload and try again.");
    }
    const { data: ownerRow, error: ownerErr } = await supabase
      .from("tax_settings")
      .select("id, user_id")
      .eq("id", settingsId)
      .maybeSingle();
    if (ownerErr) throw ownerErr;
    if (!ownerRow || ownerRow.user_id !== authUid) {
      console.error("[onboarding] refusing write — settings row does not belong to current user", {
        settingsId,
        ownerUserId: ownerRow?.user_id,
        authUid,
      });
      throw new Error("Onboarding session is out of sync. Please reload and try again.");
    }
    const next = { ...merged, filingStatus: filingStatusRef.current, ...partial };
    const sources = incomeProfileToSources(next.incomeProfileType);
    // Household Income Profile flags must reflect the income pathway the
    // user explicitly selected in onboarding. Previously we downgraded the
    // 1099 / K-1 flags to false whenever the local companyDrafts array
    // happened not to contain a matching entry — but drafts only capture
    // what was typed during the current onboarding session, not companies
    // that already existed on the account or that will be added right
    // after. That caused the mixed "W-2 + business income" pathway to
    // persist as W-2-only, hiding Business Activity / Mileage and flagging
    // existing 1099 / K-1 companies as "no longer active in your Household
    // Income Profile". Trust the selected sources — Settings uses the same
    // canonical mapping via `incomeSourcesToHouseholdStreams`.
    const hasW2Company = companyDrafts.some((c) => c.type === "w2" && c.name);
    const baseStreams = incomeSourcesToHouseholdStreams(sources, next.enabledPersonalIncomeTypes);
    const householdIncomeStreams = {
      ...baseStreams,
      w2Income: sources.w2 && (hasW2Company || baseStreams.w2Income),
      business1099Income: sources.form1099,
      k1PartnershipIncome: sources.k1,
    };
    console.info("[onboarding] write", {
      context,
      settingsId,
      userId: authUid,
      onboardingComplete: partial.onboardingComplete,
    });
    await updateTaxSettings.mutateAsync({
      id: settingsId,
      filingStatus: next.filingStatus,
      ...(partial.onboardingComplete !== undefined ? { onboardingComplete: partial.onboardingComplete } : {}),
      onboardingFirstName: next.firstName,
      onboardingStep: next.onboardingStep,
      incomeProfileType: next.incomeProfileType,
      enabledIncomeSources: sources,
      enabledPersonalIncomeTypes: next.enabledPersonalIncomeTypes,
      householdIncomeStreams,
      taxRecommendationMethod: next.taxRecommendationMethod,
      withholdingMethod: taxRecommendationToWithholdingMethod(next.taxRecommendationMethod),
      manualEffectiveTaxRate: next.taxRecommendationMethod === "flat_rate" ? next.flatFederalRate ?? taxSettings?.manualEffectiveTaxRate ?? 20 : taxSettings?.manualEffectiveTaxRate ?? null,
      flatFederalRate: next.flatFederalRate ?? null,
      flatStateRate: next.flatStateRate ?? null,
      deductionStrategy: next.deductionStrategy,
      deductionType: next.deductionStrategy === "itemized" ? "itemized" : "standard",
      enabledDeductionTypes: next.enabledDeductionTypes,
      hsaEnabled: next.enabledDeductionTypes.includes("hsa"),
      subscriptionTier: next.subscriptionTier,
      ytdCatchupChoice: next.ytdCatchupChoice ?? null,
    });
  }

  async function continueStep() {
    if (saving) return;
    if (step === 2) {
      // New order: company setup → ask about YTD → optional YTD form.
      if (catchupSubStep === "company") {
        const namedDrafts = companyDrafts.filter((c) => c.name.trim());
        if (namedDrafts.length === 0) {
          toast.error("Please add at least one company or entity before continuing.");
          return;
        }
        setSaving(true);
        try {
          await createOnboardingCompanies();
          await persist({ onboardingStep: 2 }, "company-continue");
          setCatchupSubStep("ask");
        } catch (error: any) {
          console.error("[onboarding] company continue failed", error);
          toast.error(error.message || "Could not save your companies.");
        } finally {
          setSaving(false);
        }
        return;
      }
      if (catchupSubStep === "ask") {
        // YTD amounts are optional; blank = estimate from the time of year.
        const anyYtd = companyDrafts.some((c) => c.name.trim() && c.ytdIncome != null);
        const choice = anyYtd ? "yes" : "skip";
        patch({ ytdCatchupChoice: choice });
        if (settingsId) {
          try { await persist({ ytdCatchupChoice: choice }, "ytd-simple-continue"); } catch (e) { console.warn("[onboarding] could not persist ytd choice", e); }
        }
        await goToPlanStep();
        return;
      }
      if (catchupSubStep === "form") {
        const normName = (s: string) => String(s || "").trim().toLowerCase();
        const sourceFor = (t: OnboardingCompanyType) => t === "w2" ? "w2" : "1099_k1";
        const namedCompanies = companyDrafts.filter((c) => c.name.trim());
        const missing = namedCompanies.find(
          (c) => !(existingCatchups || []).some(
            (e) => normName(e.company_name) === normName(c.name) && e.source_type === sourceFor(c.type),
          ),
        );
        if (namedCompanies.length === 0) {
          toast.error("Add at least one company before continuing.");
          return;
        }
        if (missing) {
          toast.error(`Please save ${missing.name} YTD income before continuing.`);
          return;
        }
        setSaving(true);
        try {
          // Re-run company creation in case the user added more companies
          // from the catch-up screen; createOnboardingCompanies is idempotent.
          await createOnboardingCompanies();
          setEditingCatchup(null);
          setShowCatchupForm(false);
        } catch (error: any) {
          toast.error(error.message || "Could not save onboarding.");
          setSaving(false);
          return;
        }
        setSaving(false);
        await goToPlanStep();
        return;
      }
    }
    if (step === 3) {
      if (!planChoice) {
        toast.error("Please choose a plan to continue.");
        return;
      }
      await completeOnboarding();
      return;
    }
    setSaving(true);
    try {
      const nextStep = Math.min(TOTAL_STEPS, step + 1);
      if (step === 1) {
        const metadataFirst = (user?.user_metadata as any)?.first_name as string | undefined;
        const emailLocal = user?.email ? user.email.split("@")[0] : "";
        const finalFirstName = merged.firstName.trim() || (metadataFirst?.trim() || "") || emailLocal || "Friend";
        await supabase.from("profiles").update({ first_name: finalFirstName }).eq("user_id", user!.id);
        await persist({ firstName: finalFirstName, filingStatus: merged.filingStatus, onboardingStep: nextStep }, "step-continue");
        patch({ firstName: finalFirstName });
      }
      patch({ onboardingStep: nextStep });
      sessionStorage.setItem("paycheckmd-onboarding-step", String(nextStep));
      setStep(nextStep);
    } catch (error: any) {
      console.error("[onboarding] continue failed", { step, catchupSubStep, settingsId }, error);
      toast.error(error.message || "Could not save onboarding.");
    } finally {
      setSaving(false);
    }
  }

  // Temporary MVP behavior: all users receive full access (premium) on
  // onboarding completion. Re-enable plan selection when paid tiers launch.
  async function readServerOnboardingComplete(id: string): Promise<boolean | null> {
    if (!user?.id) return null;
    try {
      const { data: rows, error } = await supabase
        .from("tax_settings")
        .select("id, onboarding_complete, updated_at, created_at")
        .eq("user_id", user.id)
        .order("onboarding_complete", { ascending: false })
        .order("updated_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false, nullsFirst: false })
        .limit(2);
      if (error) {
        console.warn("[onboarding] verification read error", error);
        return null;
      }
      const row = rows?.[0] ?? null;
      if ((rows?.length || 0) > 1) {
        console.warn("[onboarding] verification found duplicate tax_settings rows; using authoritative row", {
          userId: user.id,
          expectedSettingsId: id,
          selectedSettingsId: (row as any)?.id,
          onboarding_complete: (row as any)?.onboarding_complete,
        });
      }
      return row?.onboarding_complete === true;
    } catch (e) {
      console.warn("[onboarding] verification read threw", e);
      return null;
    }
  }

  async function finalizeAndNavigate(id: string, selectedPlan: "premium" | "free") {
    // Refresh client-side tax settings cache so route guards see the new
    // onboarding_complete value before we navigate to "/".
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["tax_settings"] }),
      qc.refetchQueries({ queryKey: ["tax_settings"] }),
    ]);
    patch({ onboardingComplete: true, onboardingStep: TOTAL_STEPS, subscriptionTier: selectedPlan });
    sessionStorage.removeItem("paycheckmd-onboarding-step");
    sessionStorage.removeItem(COMPANY_DRAFTS_KEY);
    sessionStorage.removeItem(CATCHUP_SUBSTEP_KEY);
    sessionStorage.removeItem(PLAN_CHOICE_KEY);
    console.info("[onboarding] completion:success", { settingsId: id, selectedPlan });
    let destination = "/";
    try {
      destination = sessionStorage.getItem(PENDING_DESTINATION_KEY) || "/";
      sessionStorage.removeItem(PENDING_DESTINATION_KEY);
      sessionStorage.removeItem("paycheckmd-onboarding-start");
    } catch { /* non-fatal */ }
    if (planCreatedRef.current) {
      setPlanReady(true);
      return;
    }
    toast.success("Onboarding complete!");
    navigate(destination, { replace: true });
  }

  /**
   * Read the current user's companies and return the set of normalized names
   * that exist server-side. Used to verify that all named drafts actually
   * persisted before we allow onboarding_complete=true.
   */
  async function readPersistedCompanyNames(): Promise<Set<string>> {
    if (!user?.id) return new Set();
    const { data, error } = await supabase
      .from("companies")
      .select("name")
      .eq("user_id", user.id)
      .is("archived_at", null);
    if (error) throw error;
    const set = new Set<string>();
    for (const row of (data || []) as { name: string }[]) {
      const n = String(row.name || "").trim().toLowerCase();
      if (n) set.add(n);
    }
    return set;
  }

  async function completeOnboarding() {
    if (saving) return;
    if (!settingsId) {
      toast.error("Could not complete onboarding. Please try again.");
      console.error("[onboarding] completion aborted: missing settingsId");
      return;
    }
    setSaving(true);
    try {
      if (!planChoice) {
        toast.error("Please choose a plan to continue.");
        return;
      }
      const selectedPlan = planChoice;

      // Canonical account role update (secured RPC). Elevated accounts
      // (premium_beta / developer) are returned unchanged by the RPC.
      try {
        const appliedRole = await selectPlan.mutateAsync(selectedPlan);
        console.info("[onboarding] plan applied", { selectedPlan, appliedRole });
      } catch (planErr: any) {
        console.error("[onboarding] plan selection failed", planErr);
        toast.error(planErr?.message || "Could not save your plan. Please try again.");
        return;
      }
      console.info("[onboarding] completion:start", { settingsId, selectedPlan, ytdCatchupChoice: merged.ytdCatchupChoice });


      // 1. Ensure every named company draft is persisted BEFORE we mark
      //    onboarding complete. createOnboardingCompanies is idempotent
      //    (dedupe-by-name), so it is safe to re-run after a partial write
      //    or a retry. If any required insert fails, we abort and keep the
      //    user on onboarding with their drafts intact.
      const namedDrafts = companyDrafts.filter((c) => c.name.trim());
      try {
        await createOnboardingCompanies();
      } catch (companyErr: any) {
        console.error("[onboarding] company persistence failed during completeOnboarding", companyErr);
        toast.error(companyErr?.message || "Could not save your companies. Please try again.");
        return; // saving reset in finally — keeps drafts, does NOT mark complete
      }

      // 2. Verify server-side that every named draft is present. Prevents
      //    the "onboarding complete but only W-2 persisted" bug: if a
      //    transient auth/network issue silently swallowed a row we must
      //    keep the user on onboarding so they can retry — not downgrade
      //    their income profile.
      if (namedDrafts.length > 0) {
        const persistedNames = await readPersistedCompanyNames();
        const missing = namedDrafts.filter(
          (d) => !persistedNames.has(d.name.trim().toLowerCase()),
        );
        if (missing.length > 0) {
          console.error("[onboarding] refusing to complete — companies missing server-side", {
            missing: missing.map((m) => ({ name: m.name, type: m.type })),
          });
          toast.error(
            `We couldn't confirm ${missing.map((m) => m.name).join(", ")} saved. Please tap Continue again.`,
          );
          return;
        }
      }

      // 2b. Seed the Income Planner from annual estimates (non-blocking).
      try {
        planCreatedRef.current = await createOnboardingIncomePlan();
      } catch (planErr) {
        console.warn("[onboarding] income plan seeding failed", planErr);
      }

      // 3. Persist the Household Income Profile + onboarding flag as the
      //    FINAL write. Only after this succeeds and verifies do we
      //    navigate the user out of onboarding.
      try {
        await persist({ onboardingComplete: true, onboardingStep: TOTAL_STEPS, subscriptionTier: selectedPlan }, "completeOnboarding");
      } catch (persistErr: any) {
        console.warn("[onboarding] primary persist threw — will verify server state", persistErr);
      }

      // 4. Verify server-side onboarding_complete value.
      console.info("[onboarding] verification:start", { settingsId });
      let verified = await readServerOnboardingComplete(settingsId);

      // 5. If not true, run a deterministic direct update and verify again.
      if (verified !== true) {
        console.warn("[onboarding] completion verification false — running direct update retry");
        const { error: retryError } = await supabase
          .from("tax_settings")
          .update({
            onboarding_complete: true,
            onboarding_step: TOTAL_STEPS,
            subscription_tier: selectedPlan,
          } as any)
          .eq("id", settingsId)
          .eq("user_id", user.id);
        if (retryError) {
          console.error("[onboarding] direct update retry failed", retryError);
        }
        verified = await readServerOnboardingComplete(settingsId);
      }

      console.info("[onboarding] verification:final", { settingsId, verified });

      if (verified === true) {
        await finalizeAndNavigate(settingsId, selectedPlan);
      } else {
        // Stay on /onboarding; do NOT navigate with stale local state.
        toast.error("We could not confirm your onboarding was saved. Please tap Continue again.");
      }
    } catch (error: any) {
      console.error("[onboarding] completion failed", { step, catchupSubStep, settingsId }, error);
      // Last-resort recheck: maybe persist succeeded server-side despite a
      // transient network error during the mutation roundtrip. But ONLY
      // navigate if all named company drafts are also present.
      const verified = await readServerOnboardingComplete(settingsId);
      let companiesOk = true;
      try {
        const persistedNames = await readPersistedCompanyNames();
        companiesOk = companyDrafts
          .filter((c) => c.name.trim())
          .every((d) => persistedNames.has(d.name.trim().toLowerCase()));
      } catch { /* treat as not-ok */ companiesOk = false; }
      if (verified === true && companiesOk) {
        await finalizeAndNavigate(settingsId, planChoice ?? "free");
      } else {
        const isNetwork = typeof error?.message === "string" && /failed to fetch|network|timeout/i.test(error.message);
        toast.error(isNetwork
          ? "Network hiccup saving onboarding. Please tap Continue again."
          : (error?.message ? `Could not complete onboarding: ${error.message}` : "Could not complete onboarding. Please try again."));
      }
    } finally {
      setSaving(false);
    }
  }



  async function chooseIncomeMethod(method: "manual" | "bank" | "ytd" | "planner") {
    if (saving) return;
    const destination =
      method === "manual" ? "/personal-income" :
      method === "bank" ? "/settings" :
      method === "ytd" ? "/personal-income?addYtd=1" :
      "/projected-income";
    // The plan step is required for brand-new users, including the quick
    // "how do you want to add income?" path.
    if (!planChoice) {
      try { sessionStorage.setItem(PENDING_DESTINATION_KEY, destination); } catch { /* non-fatal */ }
      sessionStorage.removeItem("paycheckmd-onboarding-start");
      setShowIncomeMethodPicker(false);
      await goToPlanStep();
      return;
    }
    setSaving(true);
    try {
      // Mark onboarding complete so the user lands in the app and is not bounced
      // back here on every page load. They can re-run setup from Settings.
      if (settingsId) {
        try {
          await persist({ onboardingComplete: true, onboardingStep: TOTAL_STEPS }, `chooseIncomeMethod:${method}`);
        } catch (e) {
          console.warn("[onboarding] chooseIncomeMethod persist threw — will verify", e);
        }
        let verified = await readServerOnboardingComplete(settingsId);
        if (verified !== true) {
          console.warn("[onboarding] chooseIncomeMethod verification false — direct update retry");
          await supabase
            .from("tax_settings")
            .update({ onboarding_complete: true, onboarding_step: TOTAL_STEPS } as any)
            .eq("id", settingsId)
            .eq("user_id", user!.id);
          verified = await readServerOnboardingComplete(settingsId);
        }
        console.info("[onboarding] chooseIncomeMethod verification:final", { settingsId, verified });
        if (verified !== true) {
          toast.error("We could not confirm your choice was saved. Please tap again.");
          return;
        }
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["tax_settings"] }),
          qc.refetchQueries({ queryKey: ["tax_settings"] }),
        ]);
        patch({ onboardingComplete: true, onboardingStep: TOTAL_STEPS });
      }
      sessionStorage.removeItem("paycheckmd-onboarding-start");
      sessionStorage.removeItem("paycheckmd-onboarding-step");
      sessionStorage.removeItem(CATCHUP_SUBSTEP_KEY);
      navigate(destination, { replace: true });
    } catch (error: any) {
      toast.error(error.message || "Could not save your choice.");
    } finally {
      setSaving(false);
    }
  }

  if (showIncomeMethodPicker) {
    return (
    <main data-testid="onboarding-root" className="min-h-screen bg-background px-4 py-6 sm:py-10">
        <Card className="mx-auto w-full max-w-2xl">
          <CardContent className="space-y-6 p-5 sm:p-8">
            <div className="flex items-center gap-3">
              <BrandLogo className="h-10 w-10 rounded-xl" />
              <div className="min-w-0">
                <p className="text-xs font-medium text-muted-foreground">Welcome{merged.firstName ? `, ${merged.firstName}` : ""}</p>
                <h1 className="mt-0.5 text-2xl font-semibold text-foreground">How do you want to add income?</h1>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="onboarding-sign-out"
                className="ml-auto shrink-0 text-xs text-muted-foreground"
                onClick={() => { void signOut(); }}
              >
                Sign out
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">Pick the option that fits how you’d like to start. You can mix and match later from any tab.</p>
            <div className="grid gap-3">
              <button type="button" disabled={saving} onClick={() => chooseIncomeMethod("manual")} className={cn("w-full rounded-xl border border-border bg-card p-4 text-left transition-colors hover:bg-muted/40 disabled:opacity-60")}>
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary"><PencilLine className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-card-foreground">Add income manually</span>
                    <span className="mt-1 block text-xs text-muted-foreground">Enter paychecks, 1099 payments, or distributions one at a time.</span>
                  </span>
                </div>
              </button>
              <button type="button" disabled={saving} onClick={() => chooseIncomeMethod("bank")} className={cn("w-full rounded-xl border border-border bg-card p-4 text-left transition-colors hover:bg-muted/40 disabled:opacity-60")}>
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary"><Building2 className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-card-foreground">Import from a bank or payroll connection</span>
                    <span className="mt-1 block text-xs text-muted-foreground">Connect an account so deposits and paychecks import automatically.</span>
                  </span>
                </div>
              </button>
              <button type="button" disabled={saving} onClick={() => chooseIncomeMethod("ytd")} className={cn("w-full rounded-xl border border-border bg-card p-4 text-left transition-colors hover:bg-muted/40 disabled:opacity-60")}>
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary"><CalendarClock className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-card-foreground">Enter year-to-date income summary</span>
                    <span className="mt-1 block text-xs text-muted-foreground">Add totals from your most recent paystub so recommendations stay accurate.</span>
                  </span>
                </div>
              </button>
              <button type="button" disabled={saving} onClick={() => chooseIncomeMethod("planner")} className={cn("w-full rounded-xl border border-border bg-card p-4 text-left transition-colors hover:bg-muted/40 disabled:opacity-60")}>
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary"><LineChart className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-card-foreground">Use Income Planner to estimate future income</span>
                    <span className="mt-1 block text-xs text-muted-foreground">Project upcoming paychecks and bonuses to plan taxes ahead of time.</span>
                  </span>
                </div>
              </button>
            </div>
            <div className="flex items-center justify-between border-t border-border pt-4">
              <Button variant="ghost" onClick={() => { setShowIncomeMethodPicker(false); sessionStorage.removeItem("paycheckmd-onboarding-start"); }} disabled={saving}>Skip and finish onboarding</Button>
              <p className="text-xs text-muted-foreground">You can change this anytime.</p>
            </div>
          </CardContent>
        </Card>
      </main>
    );
  }

  if (planReady) {
    return (
      <main data-testid="onboarding-plan-ready" className="min-h-screen bg-background px-4 py-6 sm:py-10">
        <Card className="mx-auto w-full max-w-lg">
          <CardContent className="space-y-5 p-5 sm:p-8">
            <BrandLogo className="h-10 w-10 rounded-xl" />
            <div>
              <h1 className="text-2xl font-semibold text-foreground">Your income plan is ready.</h1>
              <p className="mt-2 text-sm text-muted-foreground">Based on your expected annual income, we've estimated your monthly earnings. Add a paycheck or year-to-date tax withholding anytime to improve accuracy.</p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button className="flex-1" data-testid="onboarding-go-planner" onClick={() => navigate("/projected-income", { replace: true })}>Go to Income Planner</Button>
              <Button className="flex-1" variant="outline" data-testid="onboarding-add-paycheck" onClick={() => navigate("/personal-income", { replace: true })}>Add a Paycheck</Button>
            </div>
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <main data-testid="onboarding-root" className="min-h-screen bg-background px-4 py-6 sm:py-10">

      <Card className="mx-auto w-full max-w-2xl">
        <CardContent className="space-y-6 p-5 sm:p-8">
          <div className="flex items-center gap-3">
            <BrandLogo className="h-10 w-10 rounded-xl" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-muted-foreground">Step {Math.min(step, TOTAL_STEPS)} of {TOTAL_STEPS}</p>
              <div className="mt-1 h-2 w-44 max-w-full rounded-full bg-muted"><div className="h-2 rounded-full bg-primary" style={{ width: `${(Math.min(step, TOTAL_STEPS) / TOTAL_STEPS) * 100}%` }} /></div>
            </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="onboarding-sign-out"
                className="ml-auto shrink-0 text-xs text-muted-foreground"
                onClick={() => { void signOut(); }}
              >
                Sign out
              </Button>
          </div>

          {step === 1 && (
            <div className="space-y-4" data-testid="onboarding-step-1">
              <div>
                <h1 className="text-2xl font-semibold text-foreground">Confirm your income setup</h1>
                <p className="mt-1 text-sm text-muted-foreground">We pre-filled this from your estimate. Adjust if needed.</p>
              </div>
              <div>
                <Label htmlFor="onboarding-first-name">First name <span className="text-xs text-muted-foreground">(optional)</span></Label>
                <Input id="onboarding-first-name" data-testid="onboarding-first-name-input" autoComplete="given-name" value={merged.firstName} onChange={(e) => patch({ firstName: e.target.value })} placeholder="Alex" />
              </div>
              <div className="space-y-2">
                <p className="text-sm font-semibold text-foreground">How do you earn your income?</p>
                <p className="text-xs text-muted-foreground">Select all that apply.</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div data-testid="onboarding-income-type-w2"><SelectCard selected={incomeKinds.w2} title="W-2 Employment" description="Employee paychecks with taxes withheld by payroll." onClick={() => toggleIncomeKind("w2")} /></div>
                  <div data-testid="onboarding-income-type-1099"><SelectCard selected={incomeKinds.form1099} title="1099 / Self-Employed" description="Contractor, locums, or self-employed income." onClick={() => toggleIncomeKind("form1099")} /></div>
                  <div data-testid="onboarding-income-type-k1"><SelectCard selected={incomeKinds.k1} title="K-1 / Partnership" description="Partnership or practice-owner income." onClick={() => toggleIncomeKind("k1")} /></div>
                  <div data-testid="onboarding-income-type-other"><SelectCard selected={incomeKinds.other} title="Other Income" description="Investments, rental, or other income." onClick={() => toggleIncomeKind("other")} /></div>
                </div>
              </div>
              <div data-testid="onboarding-filing-status">
                <Label htmlFor="onboarding-filing-status-select">Filing status</Label>
                <Select
                  value={merged.filingStatus}
                  onValueChange={(v) => selectFilingStatus(v as UserOnboardingSettings["filingStatus"])}
                >
                  <SelectTrigger id="onboarding-filing-status-select" data-testid="onboarding-filing-status-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="single" data-testid="onboarding-filing-status-single">Single</SelectItem>
                    <SelectItem value="married_filing_jointly" data-testid="onboarding-filing-status-mfj">Married Filing Jointly</SelectItem>
                    <SelectItem value="head_of_household" data-testid="onboarding-filing-status-hoh">Head of Household</SelectItem>
                  </SelectContent>
                </Select>
                <p className="mt-1 text-xs text-muted-foreground">Choose Married Filing Jointly to track separate W-2s for you and your spouse.</p>
              </div>
              <p className="text-xs text-muted-foreground">You can change this later in Settings.</p>
            </div>
          )}

          {step === 2 && catchupSubStep === "ask" && (
            <div className="space-y-5" data-testid="onboarding-ytd-simple">
              <div>
                <h1 className="text-2xl font-semibold text-foreground">Approximately how much have you earned so far this year?</h1>
                <p className="mt-1 text-sm text-muted-foreground">This helps us improve your income and tax estimates. Don't know? Skip this and we'll estimate based on the time of year.</p>
              </div>
              <div className="space-y-3">
                {companyDrafts.filter((c) => c.name.trim()).map((company) => {
                  const index = companyDrafts.indexOf(company);
                  const label = company.type === "w2" ? "Gross pay so far" : company.type === "k1" ? "Taxable income so far" : "Gross revenue so far";
                  return (
                    <div key={index} className="grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_200px] sm:items-center">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">{company.name}</p>
                        <p className="text-xs text-muted-foreground">{label} <span>(optional)</span></p>
                      </div>
                      <Input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        aria-label={`${company.name} ${label}`}
                        data-testid={`onboarding-ytd-amount-${index}`}
                        placeholder="Leave blank to estimate"
                        value={company.ytdIncome ?? ""}
                        onChange={(e) => updateCompanyDraft(index, { ytdIncome: e.target.value === "" ? null : Math.max(0, Number(e.target.value) || 0) })}
                      />
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">
                No pay stubs or withholding needed. Have a paystub handy?{" "}
                <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={async () => { patch({ ytdCatchupChoice: "yes" }); if (settingsId) await persist({ ytdCatchupChoice: "yes" }); setCatchupSubStep("form"); }}>
                  Enter detailed year-to-date totals instead
                </button>
              </p>
            </div>
          )}

          {step === 2 && catchupSubStep === "form" && (() => {
            const normName = (s: string) => String(s || "").trim().toLowerCase();
            const namedCompanies = companyDrafts.filter((c) => c.name.trim());
            const typeLabel = (t: OnboardingCompanyType) => t === "w2" ? "W-2" : t === "k1" ? "K-1" : "1099";
            const sourceFor = (t: OnboardingCompanyType) => t === "w2" ? "w2" as const : "1099_k1" as const;
            const savedFor = (c: OnboardingCompanyDraft) =>
              (existingCatchups || []).find(
                (e) => normName(e.company_name) === normName(c.name) && e.source_type === sourceFor(c.type),
              );
            return (
              <div className="space-y-5">
                <div>
                  <h1 className="text-2xl font-semibold text-foreground">Enter year-to-date income for each company</h1>
                  <p className="mt-1 text-sm text-muted-foreground">Use your most recent paystub or records for each company. Save each company before continuing.</p>
                </div>
                {namedCompanies.length === 0 && (
                  <div className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                    No companies yet. Go back to add at least one company or entity.
                  </div>
                )}
                <div className="space-y-3">
                  {namedCompanies.map((company, idx) => {
                    const saved = savedFor(company);
                    const isOpen = editingCatchup?.company_name === company.name || (!saved && editingCatchup === null && (lastSavedName !== company.name || !saved));
                    // Open by default when not saved; collapsed when saved unless explicitly editing.
                    const openCard = !saved || editingCatchup?.id === saved?.id;
                    return (
                      <div key={`${company.name}-${idx}`} className={cn("rounded-xl border", saved ? "border-success/40 bg-success/5" : "border-border bg-card")}> 
                        <div className="flex items-center justify-between gap-3 p-4">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-foreground truncate">
                              {company.name} <span className="text-xs font-normal text-muted-foreground">— {typeLabel(company.type)}</span>
                            </p>
                            {saved ? (
                              <p className="text-xs text-success mt-0.5 flex items-center gap-1">
                                <Check className="h-3.5 w-3.5" /> Saved · Gross {`$${Number(saved.gross_income || 0).toLocaleString()}`} · Fed {`$${Number(saved.federal_withholding || 0).toLocaleString()}`}
                              </p>
                            ) : (
                              <p className="text-xs text-muted-foreground mt-0.5">YTD income not saved yet.</p>
                            )}
                          </div>
                          {saved && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                if (editingCatchup?.id === saved.id) {
                                  setEditingCatchup(null);
                                } else {
                                  setEditingCatchup(saved);
                                  setCatchupFormKey((k) => k + 1);
                                }
                              }}
                            >
                              {editingCatchup?.id === saved.id ? "Close" : "Edit"}
                            </Button>
                          )}
                        </div>
                        {openCard && (
                          <div className="border-t border-border p-4">
                            <YtdCatchupForm
                              key={`${company.name}-${idx}-${catchupFormKey}-${saved?.id ?? "new"}`}
                              initial={saved ?? undefined}
                              incomeProfileType={merged.incomeProfileType}
                              filingStatus={merged.filingStatus}
                              lockedCompanyName={company.name}
                              lockedSourceType={sourceFor(company.type)}
                              saveLabel={`Save ${company.name} YTD`}
                              onSaved={() => {
                                setLastSavedName(company.name);
                                setEditingCatchup(null);
                                setLocalSavedCatchups((n) => n + 1);
                              }}
                              onCancel={saved ? () => setEditingCatchup(null) : undefined}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between border-t border-border pt-3">
                  <p className="text-xs text-muted-foreground">Done with one? You can still add more.</p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditingCatchup(null);
                      setCatchupSubStep("company");
                    }}
                  >
                    + Add another company/entity
                  </Button>
                </div>
              </div>
            );
          })()}


          {step === 2 && catchupSubStep === "company" && (
            <div className="space-y-5" data-testid="onboarding-company-entry-step">
              <div>
                <h2 className="text-2xl font-semibold text-foreground">{companySetupCopy.title}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{companySetupCopy.subtitle}</p>
              </div>
              <div className="space-y-3">
                {companyDrafts.map((company, index) => (
                  <div key={index} className="rounded-lg border border-border p-4">
                    <div className="grid gap-3 sm:grid-cols-[1fr_210px]">
                      <div>
                        <Label htmlFor={`company-name-${index}`}>{companySetupCopy.nameLabel}</Label>
                        <Input id={`company-name-${index}`} data-testid={index === 0 ? "onboarding-employer-name-input" : `onboarding-employer-name-input-${index}`} data-employer-index={index} value={company.name} onChange={(e) => updateCompanyDraft(index, { name: e.target.value })} placeholder={companySetupCopy.namePlaceholder} />
                      </div>
                      {allowedCompanyTypes.length > 1 && (
                        <div>
                          <Label htmlFor={`company-type-${index}`}>Type</Label>
                          <Select value={company.type} onValueChange={(value) => updateCompanyDraft(index, { type: value as OnboardingCompanyType })}>
                            <SelectTrigger id={`company-type-${index}`}><SelectValue /></SelectTrigger>
                            <SelectContent>{allowedCompanyTypes.map((type) => <SelectItem key={type} value={type}>{companyTypeLabels[type]}</SelectItem>)}</SelectContent>
                          </Select>
                        </div>
                      )}
                    </div>
                    {company.type === "w2" && (
                      <>
                        <div className="mt-3">
                          <Label htmlFor={`company-pay-frequency-${index}`}>Pay frequency</Label>
                          <Select
                            value={company.payFrequency || "biweekly"}
                            onValueChange={(value) => updateCompanyDraft(index, { payFrequency: value as OnboardingPayFrequency })}
                          >
                            <SelectTrigger id={`company-pay-frequency-${index}`} data-testid={`onboarding-pay-frequency-${index}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="weekly" data-testid={`onboarding-pay-frequency-${index}-option-weekly`}>Weekly (every week)</SelectItem>
                              <SelectItem value="biweekly" data-testid={`onboarding-pay-frequency-${index}-option-biweekly`}>Biweekly (every 2 weeks)</SelectItem>
                              <SelectItem value="semimonthly" data-testid={`onboarding-pay-frequency-${index}-option-semimonthly`}>Semi-monthly (twice per month, e.g. 15th &amp; 30th)</SelectItem>
                              <SelectItem value="monthly" data-testid={`onboarding-pay-frequency-${index}-option-monthly`}>Monthly (once per month)</SelectItem>
                              <SelectItem value="quarterly" data-testid={`onboarding-pay-frequency-${index}-option-quarterly`}>Quarterly</SelectItem>
                              <SelectItem value="annual" data-testid={`onboarding-pay-frequency-${index}-option-annual`}>Annual</SelectItem>
                              <SelectItem value="irregular" data-testid={`onboarding-pay-frequency-${index}-option-irregular`}>Irregular / Locums / Per-diem</SelectItem>
                            </SelectContent>
                          </Select>
                          {company.payFrequency === "irregular" && (
                            <p className="text-xs text-muted-foreground mt-1.5">
                              Use this for W-2 locums, moonlighting, per-diem, or shift-based jobs where paychecks are entered manually instead of on a fixed schedule.
                            </p>
                          )}
                        </div>

                        {merged.filingStatus === "married_filing_jointly" && (
                          <div className="mt-3">
                            <Label htmlFor={`company-employee-role-${index}`}>Whose W-2 is this?</Label>
                            <Select
                              value={company.employeeRole || "primary"}
                              onValueChange={(value) => updateCompanyDraft(index, { employeeRole: value as "primary" | "spouse" })}
                            >
                              <SelectTrigger id={`company-employee-role-${index}`} data-testid={`onboarding-employee-role-${index}`}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="primary" data-testid={`onboarding-employee-role-${index}-option-primary`}>You</SelectItem>
                                <SelectItem value="spouse" data-testid={`onboarding-employee-role-${index}-option-spouse`}>Spouse / partner</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        )}
                      </>
                    )}
                    {company.type === "k1" && (
                      <div className="mt-3 rounded-md border border-border bg-muted/20 p-3">
                        <Label className="text-xs font-semibold">Is this K-1 income subject to self-employment tax?</Label>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          Active general partners are usually subject to SE tax. Limited / passive partners typically are not. If you're not sure, we'll default conservatively and flag it.
                        </p>
                        <Select
                          value={company.k1SeTaxable || ""}
                          onValueChange={(value) => updateCompanyDraft(index, { k1SeTaxable: value as any })}
                        >
                          <SelectTrigger
                            id={`company-k1-se-${index}`}
                            data-testid={`onboarding-k1-se-${index}`}
                            className="mt-2"
                          >
                            <SelectValue placeholder="Select…" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="active">Active / general partner — include SE tax</SelectItem>
                            <SelectItem value="passive">Passive / limited partner — no SE tax</SelectItem>
                            <SelectItem value="unsure">Not sure — flag for review</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <div>
                        <Label htmlFor={`company-annual-${index}`}>
                          {company.type === "w2" ? "Expected annual gross income" : company.type === "k1" ? "Estimated annual taxable partnership income" : "Expected annual gross revenue"}
                        </Label>
                        <Input
                          id={`company-annual-${index}`}
                          data-testid={`onboarding-annual-income-${index}`}
                          type="number"
                          inputMode="decimal"
                          min={0}
                          placeholder="e.g. 300000"
                          value={company.projectedAnnualGross ?? ""}
                          onChange={(e) => updateCompanyDraft(index, { projectedAnnualGross: e.target.value === "" ? null : Math.max(0, Number(e.target.value) || 0) })}
                        />
                      </div>
                      {company.type === "1099" && (
                        <div>
                          <Label htmlFor={`company-expenses-${index}`}>Estimated annual business expenses <span className="text-xs text-muted-foreground">(optional)</span></Label>
                          <Input
                            id={`company-expenses-${index}`}
                            data-testid={`onboarding-annual-expenses-${index}`}
                            type="number"
                            inputMode="decimal"
                            min={0}
                            value={company.annualExpenses ?? ""}
                            onChange={(e) => updateCompanyDraft(index, { annualExpenses: e.target.value === "" ? null : Math.max(0, Number(e.target.value) || 0) })}
                          />
                        </div>
                      )}
                    </div>
                    <div className="mt-3 flex justify-end"><Button type="button" variant="ghost" size="sm" onClick={() => removeCompanyDraft(index)}>Remove</Button></div>

                  </div>
                ))}
                <Button type="button" variant="outline" data-testid="onboarding-add-employer-button" onClick={addCompanyDraft}>{companySetupCopy.addLabel}</Button>
                <p className="text-xs text-muted-foreground">You can add more later in Settings.</p>
              </div>
            </div>
          )}

          {step === 3 && (
            <PlanSelectionStep selected={planChoice} onSelect={setPlanChoice} disabled={saving} />
          )}


          {(() => {
            const normName = (s: string) => String(s || "").trim().toLowerCase();
            const sourceFor = (t: OnboardingCompanyType) => t === "w2" ? "w2" : "1099_k1";
            const namedCompanies = companyDrafts.filter((c) => c.name.trim());
            const allCompaniesSaved = step === 2 && catchupSubStep === "form"
              ? namedCompanies.length > 0 && namedCompanies.every((c) =>
                  (existingCatchups || []).some(
                    (e) => normName(e.company_name) === normName(c.name) && e.source_type === sourceFor(c.type),
                  ))
              : true;
            // Block Continue on the company step until the user has at
            // least one named company in their list — prevents the
            // "No companies yet" empty state on the YTD step.
            const companyStepReady = !(step === 2 && catchupSubStep === "company") || namedCompanies.length > 0;
            const planStepReady = step !== 3 || !!planChoice;
            const continueDisabled = saving || (user && isLoading) || !allCompaniesSaved || !companyStepReady || !planStepReady;
            return (
              <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
                <Button type="button" variant="outline" data-testid="onboarding-back-button" onClick={goBack} disabled={saving || step === 1}><ChevronLeft className="mr-1 h-4 w-4" />Back</Button>
                <div className="flex items-center gap-2">
                  {step === 2 && catchupSubStep === "company" && <Button type="button" variant="ghost" onClick={skipCompanyStep} disabled={saving}>Skip for now</Button>}
                  <Button type="button" data-testid="onboarding-continue-button" onClick={continueStep} disabled={continueDisabled}>{saving ? "Saving…" : step === 3 ? "Finish setup" : "Continue"}</Button>
                </div>
              </div>
            );
          })()}
        </CardContent>
      </Card>
    </main>
  );
}
