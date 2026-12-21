import { createContext, useContext, useEffect, useMemo, useState, useCallback, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { getUserOrgId } from "@/hooks/useOrgId";
import { toast } from "sonner";
import type { FilingType, ToggleKey } from "@/lib/filingTypes";
import { normalizeFilingType } from "@/lib/filingTypes";
import { mergeCompanies as mergeCompaniesApi } from "@/lib/mergeCompanies";
import type { K1TaxTreatment } from "@/lib/k1TaxTreatment";
import { closedCompanyIdsOn, type ClosurePeriod, type ClosureLookup } from "@/lib/companyClosure";
import { getTodayLocalDateString } from "@/lib/localDate";
import { ANNUAL_ELECTIONS_KEY, companyForTaxYear, directYearElectionMeta, dropElectionFields, savedCompanyMeta } from "@/lib/companyYearElections";

export type SetasideMethod = "recommended" | "flat_percentage" | "none";

export interface Company {
  id: string;
  name: string;
  nickname: string;
  /** Tax / Filing Type — see src/lib/filingTypes.ts */
  companyType: FilingType;
  includeInTax: boolean;
  defaultSetasideMethod: SetasideMethod;
  defaultSetasidePct: number | null;
  notes: string;
  /**
   * Per-company toggle map: which optional fields appear in the Add/Edit
   * Income form's Advanced section. Empty/missing keys fall back to the
   * filing-type defaults from DEFAULT_TOGGLES_BY_TYPE.
   */
  advancedFieldVisibility: Partial<Record<ToggleKey, boolean>>;
  /** Apply business state tax (set in Tax Profile) to this specific company. Default true. */
  applyBusinessStateTax: boolean;
  /** Include self-employment tax in per-entry savings recommendations. Default true. */
  includeSETaxInRecommendation: boolean;
  /** W-2 paycheck pay frequency (weekly/biweekly/semimonthly/monthly). Null = unset. */
  payFrequency: string | null;
  /** Manual override for remaining paychecks this year. Null = auto-detect. */
  remainingPaychecksOverride: number | null;
  /** Which household member works this W-2 job ("primary" | "spouse"). Null = unset. */
  employeeRole: "primary" | "spouse" | null;
  /** Optional user-supplied projected annual gross income for this employer. */
  projectedAnnualGross: number | null;
  /** Optional user-supplied expected federal withholding per paycheck. */
  expectedFederalWithholdingPerPaycheck: number | null;
  /**
   * Extra federal withholding (per paycheck) the user currently has entered on
   * THIS employer's Form W-4 Step 4(c). Employer-specific; never shared across
   * employers. 0 = nothing extra on file.
   */
  currentExtraW4Withholding: number;
  /** K-1 entity tax treatment. Null = unset (UI should warn). Only meaningful for K-1 companies. */
  k1TaxTreatment: K1TaxTreatment | null;
  /** Set when a year-specific election is shown over the saved values (see companyYearElections). */
  electionBase?: { employeeRole: unknown; currentExtraW4Withholding: unknown; w4: unknown; expectedFederalWithholdingPerPaycheck?: unknown } | null;
}

export const DEFAULT_COMPANIES: Company[] = [];

function sourceKindForCompanyType(companyType: FilingType) {
  if (companyType === "w2") return "w2_employer";
  if (companyType === "k1_partnership") return "k1_partnership";
  if (companyType === "scorp_w2" || companyType === "scorp_distribution") return "s_corp";
  if (companyType === "other") return "other_business";
  return "1099_schedule_c";
}

interface CompanyContextValue {
  companies: Company[];
  /** Map of company name → number of saved income_entries. Drives filing-type lock. */
  incomeCountByCompanyName: Record<string, number>;
  addCompany: (company: Omit<Company, "id">) => Promise<void>;
  /** `taxYear`: the tax year a withholding change applies to (default: the running year). */
  updateCompany: (id: string, updates: Partial<Company>, options?: { taxYear?: number }) => Promise<void>;
  removeCompany: (id: string) => Promise<void>;
  mergeCompanies: (primaryId: string, duplicateIds: string[]) => Promise<void>;
  loading: boolean;
  /** The latest company or closure request failed — settings are unknown, not empty. */
  loadFailed: boolean;
  reload: () => Promise<void>;
  refreshIncomeCounts: () => Promise<void>;
  /** All closure periods for visible companies (history included). */
  closurePeriods: ClosurePeriod[];
  /** Ids of companies closed as of today. Closed companies remain in `companies`. */
  closedCompanyIds: Set<string>;
  /** Periods + company names for date-based eligibility of planned occurrences. */
  closureLookup: ClosureLookup;
  closeCompany: (id: string, closedOn: string) => Promise<boolean>;
  reopenCompany: (id: string, reopenedOn: string) => Promise<boolean>;
}

const CompanyContext = createContext<CompanyContextValue | null>(null);

export function CompanyProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [companies, setCompanies] = useState<Company[]>([]);
  const [incomeCountByCompanyName, setIncomeCountByCompanyName] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [companiesFailed, setCompaniesFailed] = useState(false);
  const [closuresFailed, setClosuresFailed] = useState(false);
  const [closurePeriods, setClosurePeriods] = useState<ClosurePeriod[]>([]);

  const loadClosures = useCallback(async () => {
    if (!user) return;
    const { data, error } = await (supabase as any)
      .from("company_closure_periods")
      .select("id, company_id, closed_on, reopened_on")
      .order("closed_on");
    if (error) { console.error("Failed to load company closures", error); setClosuresFailed(true); return; }
    setClosuresFailed(false);
    setClosurePeriods((data || []).map((r: any) => ({
      id: r.id, companyId: r.company_id, closedOn: r.closed_on, reopenedOn: r.reopened_on ?? null,
    })));
  }, [user]);

  const closedCompanyIds = useMemo(
    () => closedCompanyIdsOn(closurePeriods, getTodayLocalDateString()),
    [closurePeriods],
  );

  const loadCompanies = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    const { data, error } = await supabase
      .from("companies")
      .select("*")
      .is("archived_at", null)
      .order("name");

    if (error) {
      console.error("Failed to load companies", error);
      setCompaniesFailed(true);
      setLoading(false);
      return;
    }
    setCompaniesFailed(false);

    setCompanies(
      (data || []).map((c: any) => ({
        id: c.id,
        name: c.name,
        nickname: c.nickname || "",
        companyType: normalizeFilingType(c.company_type),
        includeInTax: c.include_in_tax,
        defaultSetasideMethod: (c.default_setaside_method || "recommended") as SetasideMethod,
        defaultSetasidePct: c.default_setaside_pct ?? null,
        notes: c.notes || "",
        advancedFieldVisibility:
          (c.advanced_field_visibility as Partial<Record<ToggleKey, boolean>>) || {},
        applyBusinessStateTax: c.apply_business_state_tax !== false,
        includeSETaxInRecommendation: c.include_se_tax_in_recommendation !== false,
        payFrequency: (c as any).pay_frequency ?? null,
        remainingPaychecksOverride: (c as any).remaining_paychecks_override ?? null,
        employeeRole: ((c as any).employee_role ?? null) as "primary" | "spouse" | null,
        projectedAnnualGross: (c as any).projected_annual_gross != null ? Number((c as any).projected_annual_gross) : null,
        expectedFederalWithholdingPerPaycheck: (c as any).expected_federal_withholding_per_paycheck != null ? Number((c as any).expected_federal_withholding_per_paycheck) : null,
        currentExtraW4Withholding: Number((c as any).current_extra_w4_withholding) || 0,
        k1TaxTreatment: ((c as any).k1_tax_treatment ?? null) as K1TaxTreatment | null,
      // Elections approved for a tax year apply once that year has begun; saved values are kept alongside.
      })).map((c) => companyForTaxYear(c as Company, Number(getTodayLocalDateString().slice(0, 4))))
    );
    setLoading(false);
    qc.invalidateQueries({ queryKey: ["income_sources"] });
  }, [user, qc]);

  const refreshIncomeCounts = useCallback(async () => {
    if (!user) return;
    const { data, error } = await supabase.from("income_entries").select("company");
    if (error) return;
    const counts: Record<string, number> = {};
    for (const row of data || []) {
      const name = (row as any).company || "";
      counts[name] = (counts[name] || 0) + 1;
    }
    setIncomeCountByCompanyName(counts);
  }, [user]);

  useEffect(() => {
    loadCompanies();
    refreshIncomeCounts();
    loadClosures();
  }, [loadCompanies, refreshIncomeCounts, loadClosures]);

  const closureLookup = useMemo<ClosureLookup>(
    () => ({ periods: closurePeriods, companies: companies.map((c) => ({ id: c.id, name: c.name })) }),
    [closurePeriods, companies],
  );

  const addCompany = useCallback(async (company: Omit<Company, "id">) => {
    if (!user) return;
    const orgId = await getUserOrgId();
    const { error } = await supabase.from("companies").insert({
      user_id: user.id,
      organization_id: orgId,
      name: company.name,
      nickname: company.nickname,
      company_type: company.companyType,
      source_kind: sourceKindForCompanyType(company.companyType),
      include_in_tax: company.includeInTax,
      default_setaside_method: company.defaultSetasideMethod,
      default_setaside_pct: company.defaultSetasidePct,
      notes: company.notes,
      advanced_field_visibility: company.advancedFieldVisibility ?? {},
      apply_business_state_tax: company.applyBusinessStateTax ?? true,
      include_se_tax_in_recommendation: company.includeSETaxInRecommendation ?? true,
      pay_frequency: company.payFrequency ?? null,
      remaining_paychecks_override: company.remainingPaychecksOverride ?? null,
      employee_role: company.employeeRole ?? null,
      projected_annual_gross: company.projectedAnnualGross ?? null,
      expected_federal_withholding_per_paycheck: company.expectedFederalWithholdingPerPaycheck ?? null,
      current_extra_w4_withholding: company.currentExtraW4Withholding ?? 0,
      k1_tax_treatment: company.k1TaxTreatment ?? null,
    } as any);
    if (error) { toast.error(error.message); return; }
    toast.success("Company added");
    loadCompanies();
  }, [user, loadCompanies]);

  const updateCompany = useCallback(async (id: string, updates: Partial<Company>, options?: { taxYear?: number }) => {
    if (closedCompanyIds.has(id)) {
      toast.error("This company is closed. Reopen it to change its settings.");
      throw new Error("This company is closed. Reopen it to change its settings.");
    }
    const dbUpdates: Record<string, any> = {};
    if (updates.name !== undefined) dbUpdates.name = updates.name;
    if (updates.nickname !== undefined) dbUpdates.nickname = updates.nickname;
    if (updates.companyType !== undefined) {
      dbUpdates.company_type = updates.companyType;
      dbUpdates.source_kind = sourceKindForCompanyType(updates.companyType);
    }
    if (updates.includeInTax !== undefined) dbUpdates.include_in_tax = updates.includeInTax;
    if (updates.defaultSetasideMethod !== undefined) dbUpdates.default_setaside_method = updates.defaultSetasideMethod;
    if (updates.defaultSetasidePct !== undefined) dbUpdates.default_setaside_pct = updates.defaultSetasidePct;
    if (updates.notes !== undefined) dbUpdates.notes = updates.notes;
    const current = companies.find((c) => c.id === id);
    // The shown settings carry this year's W-4 election; the saved entries stay as they were.
    if (updates.advancedFieldVisibility !== undefined) dbUpdates.advanced_field_visibility = savedCompanyMeta(current, updates.advancedFieldVisibility);
    if (updates.applyBusinessStateTax !== undefined) dbUpdates.apply_business_state_tax = updates.applyBusinessStateTax;
    if (updates.includeSETaxInRecommendation !== undefined) dbUpdates.include_se_tax_in_recommendation = updates.includeSETaxInRecommendation;
    if (updates.payFrequency !== undefined) dbUpdates.pay_frequency = updates.payFrequency;
    if (updates.remainingPaychecksOverride !== undefined) dbUpdates.remaining_paychecks_override = updates.remainingPaychecksOverride;
    // Self or spouse is saved as the year's election below; only clearing it (not a W-2 job) changes the company itself.
    if (updates.employeeRole === null) dbUpdates.employee_role = null;
    if (updates.projectedAnnualGross !== undefined) dbUpdates.projected_annual_gross = updates.projectedAnnualGross;
    if (updates.k1TaxTreatment !== undefined) dbUpdates.k1_tax_treatment = updates.k1TaxTreatment;
    const runningYear = Number(getTodayLocalDateString().slice(0, 4));
    // Clearing who works the job, or a direct change to the pension treatment, replaces an election already in force.
    const directEdits = [
      ...(updates.employeeRole === null ? ["employeeRole" as const] : []),
      // The Pre-tax / Post-tax choice for the mandatory retirement / pension contribution, changed in Settings.
      ...(updates.advancedFieldVisibility !== undefined
        && (updates.advancedFieldVisibility as Record<string, unknown>).mandatory_pension_tax !== (current?.advancedFieldVisibility as Record<string, unknown> | undefined)?.mandatory_pension_tax
        ? ["pensionTax" as const] : []),
    ];
    if (directEdits.length > 0) {
      const meta = (dbUpdates.advanced_field_visibility ?? savedCompanyMeta(current)) as Record<string, unknown>;
      const remaining = dropElectionFields(meta, directEdits, runningYear);
      if (remaining) dbUpdates.advanced_field_visibility = { ...meta, [ANNUAL_ELECTIONS_KEY]: remaining };
    }
    // Who works the job and the withholding amounts, changed directly, become the selected year's election:
    // the company's own values are what earlier years read, so they are left alone.
    if (current) {
      const withholding = directYearElectionMeta(current, updates, options?.taxYear ?? runningYear, dbUpdates.advanced_field_visibility);
      if (withholding) dbUpdates.advanced_field_visibility = withholding;
    }
    if (Object.keys(dbUpdates).length === 0) return;

    const { data, error } = await supabase.from("companies").update(dbUpdates as any).eq("id", id).select("id").single();
    if (error) { toast.error(error.message); throw error; }
    if (!data) throw new Error("Company settings were not saved.");
    await loadCompanies();
  }, [loadCompanies, closedCompanyIds, companies]);

  const closeCompany = useCallback(async (id: string, closedOn: string) => {
    const { error } = await (supabase as any).rpc("close_company", { _company_id: id, _closed_on: closedOn });
    if (error) { toast.error(error.message); return false; }
    toast.success("Company closed");
    await loadClosures();
    qc.invalidateQueries({ queryKey: ["income_sources"] });
    return true;
  }, [loadClosures, qc]);

  const reopenCompany = useCallback(async (id: string, reopenedOn: string) => {
    const { error } = await (supabase as any).rpc("reopen_company", { _company_id: id, _reopened_on: reopenedOn });
    if (error) { toast.error(error.message); return false; }
    toast.success("Company reopened");
    await loadClosures();
    qc.invalidateQueries({ queryKey: ["income_sources"] });
    return true;
  }, [loadClosures, qc]);

  const removeCompany = useCallback(async (id: string) => {
    const { error } = await supabase.from("companies").delete().eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Company removed");
    loadCompanies();
  }, [loadCompanies]);

  const mergeCompanies = useCallback(async (primaryId: string, duplicateIds: string[]) => {
    const primary = companies.find((c) => c.id === primaryId);
    if (!primary) { toast.error("Primary company not found"); return; }
    try {
      await mergeCompaniesApi({
        primaryId,
        primaryName: primary.name,
        duplicateIds,
      });
      toast.success(`Merged ${duplicateIds.length} duplicate${duplicateIds.length === 1 ? "" : "s"} into ${primary.name}`);
      await loadCompanies();
      await refreshIncomeCounts();
    } catch (e: any) {
      toast.error(e?.message || "Failed to merge companies");
    }
  }, [companies, loadCompanies, refreshIncomeCounts]);

  return (
    <CompanyContext.Provider value={{ companies, incomeCountByCompanyName, addCompany, updateCompany, removeCompany, mergeCompanies, loading, loadFailed: companiesFailed || closuresFailed, reload: async () => { await Promise.all([loadCompanies(), loadClosures()]); }, refreshIncomeCounts, closurePeriods, closedCompanyIds, closureLookup, closeCompany, reopenCompany }}>
      {children}
    </CompanyContext.Provider>
  );
}

/** Non-throwing variant for components that may render outside the provider. */
export function useOptionalCompanies() {
  return useContext(CompanyContext);
}

export function useCompanies() {
  const ctx = useContext(CompanyContext);
  if (!ctx) throw new Error("useCompanies must be used within CompanyProvider");
  return ctx;
}
