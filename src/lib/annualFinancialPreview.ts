/**
 * Shared annual financial preview: per-paycheck, monthly, per-company and
 * annual totals built from the Income Planner's own occurrences. The Planner
 * and the upcoming annual setup summary read the same numbers from here.
 *
 * Rules kept in one place:
 *   • pay dates are the Planner's real dates (three-paycheck months included);
 *   • payroll taxes follow the annual reconciliation: Social Security stops
 *     at each employer's ceiling and the deposit grows by exactly that amount;
 *   • the anticipated excess Social Security credit is reported separately
 *     and is never added to a deposit;
 *   • employee retirement is the saved payroll election, the same amount the
 *     Planner and conversion use; what goes past the annual limit is flagged
 *     and reported in `payrollTax`, never silently removed;
 *   • employer retirement is shown but never subtracted from take-home pay
 *     (the Planner's net already handles employers that do reduce pay);
 *   • business revenue, expenses, taxable profit, reserves and cash stay
 *     separate; estimated tax payments are not part of a preview.
 *
 * Pure and read-only.
 */
import type { FilingStatus } from "./taxBrackets";
import { getProjectedTotals, applyPlannedPayrollTax, plannerEmployerKey, buildPlannerPayrollIdentity, type ProjectedPaycheck, type ProjectedIncomeStream, type ProjectedMatchStatus, type MatchableIncomeEntry, type PlannerConversionRef } from "@/hooks/useProjectedIncome";
import { normalizeFilingType } from "./filingTypes";
import { isBusinessIncomeType } from "./ledgerRouting";
import { deriveOtherPreTax } from "./plannerOccurrenceLedger";
import { resolveIncomeEarnerFor } from "./incomeEarner";
import { isProvisionalPayroll } from "./payrollConfirmation";
import { payrollTaxpayerOfKey } from "../../supabase/functions/_shared/payrollTaxCore";
import {
  reconcileAnnualPayrollTax,
  type AnnualPayrollTaxReconciliation,
  type PayrollEmployerBaseline,
  type Taxpayer,
} from "./annualPayrollTax";
import { readPayrollDetail, splitEmployeeDeferral, type PayrollDetail } from "@/lib/payrollDetail";

/**
 * The part of an employee retirement amount that counts against the shared
 * 401(k)/403(b) elective-deferral limit: traditional, Roth and unclassified
 * money. Governmental 457(b) has a separate limit and is left out.
 */
function sharedLimitDeferral(amount: unknown, detail?: PayrollDetail | null): number {
  const split = splitEmployeeDeferral(amount, detail);
  return split.sharedTraditional + split.sharedRoth;
}

export interface PreviewCompany {
  id: string;
  name?: string | null;
  nickname?: string | null;
  companyType?: string | null;
  employeeRole?: "primary" | "spouse" | null;
  advancedFieldVisibility?: Record<string, any> | null;
  defaultSetasideMethod?: string | null;
  defaultSetasidePct?: number | null;
}

export interface PreviewAmounts {
  paycheckCount: number;
  /** W-2 and other non-business pay before anything is taken out. */
  grossCompensation: number;
  federalWithholding: number;
  stateWithholding: number;
  socialSecurity: number;
  medicare: number;
  employeeRetirement: number;
  /** Employer money. Never subtracted from take-home pay here. */
  employerRetirement: number;
  /** Health premiums, HSA, FSA and other pre-tax payroll deductions. */
  payrollDeductions: number;
  expectedDeposits: number;
  businessRevenue: number;
  businessExpenses: number;
  /** Cash planned to be set aside for tax. Not a tax payment. */
  taxReserves: number;
  /** Deposits minus planned business expenses and tax reserves. */
  availableCash: number;
}

export type PreviewIncomeKind = "w2" | "business" | "other";

export interface PreviewPaycheckRow extends PreviewAmounts {
  date: string;
  /** 0–11. */
  month: number;
  companyKey: string;
  companyName: string;
  kind: PreviewIncomeKind;
  streamId: string;
  type: "paycheck" | "bonus";
  /** Social Security was reduced because this employer's annual ceiling is reached. */
  socialSecurityCeilingApplied: boolean;
  /** The 0.9% Additional Medicare was added for wages above $200,000 at this employer. */
  additionalMedicareApplied: boolean;
  /** This paycheck's saved deferral goes past the person's annual limit. The amount is not reduced. */
  deferralOverLimit: boolean;
  /** Amounts come from the confirmed recorded paycheck that replaced this projection. */
  recorded: boolean;
}

export interface PreviewCompanyRow extends PreviewAmounts {
  companyKey: string;
  companyName: string;
  kind: PreviewIncomeKind;
  taxpayer: Taxpayer;
}

export interface NonW2PlanRow {
  companyKey: string;
  companyName: string;
  /** Gross receipts. */
  revenue: number;
  expenses: number;
  retirementContributions: number;
  /** revenue − expenses − retirement contributions. */
  taxableProfit: number;
  plannedReserve: number;
  /** plannedReserve ÷ revenue, in percent; null without revenue. */
  plannedReservePct: number | null;
}

export interface AnnualFinancialPreview {
  taxYear: number;
  paychecks: PreviewPaycheckRow[];
  months: Array<PreviewAmounts & { month: number }>;
  companies: PreviewCompanyRow[];
  annual: PreviewAmounts;
  payrollTax: AnnualPayrollTaxReconciliation;
  /** Federal return credit for Social Security withheld above one person's annual maximum. Not in any deposit. */
  anticipatedExcessSocialSecurityCredit: number;
  /** Inputs for household-level non-W-2 reserve recommendations (Phase 5). */
  nonW2: NonW2PlanRow[];
}

const AMOUNT_KEYS: Array<keyof PreviewAmounts> = [
  "paycheckCount", "grossCompensation", "federalWithholding", "stateWithholding", "socialSecurity", "medicare",
  "employeeRetirement", "employerRetirement", "payrollDeductions", "expectedDeposits",
  "businessRevenue", "businessExpenses", "taxReserves", "availableCash",
];

export const emptyPreviewAmounts = (): PreviewAmounts =>
  Object.fromEntries(AMOUNT_KEYS.map((k) => [k, 0])) as unknown as PreviewAmounts;

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const cents = (x: number) => Math.round(x * 100) / 100;

function add(into: PreviewAmounts, row: PreviewAmounts) {
  for (const k of AMOUNT_KEYS) into[k] = cents(into[k] + row[k]);
}

/** Same employer key everywhere: saved company id, else the normalized name. */
export function previewEmployerKey(sourceId: unknown, name: unknown): string {
  return plannerEmployerKey(sourceId, name);
}

export function buildAnnualFinancialPreview(input: {
  taxYear: number;
  filingStatus: FilingStatus;
  /** Planner occurrences for the year (`generateYearScopedProjectedPaychecks`). */
  paychecks: ReadonlyArray<ProjectedPaycheck>;
  streams: ReadonlyArray<ProjectedIncomeStream>;
  companies?: ReadonlyArray<PreviewCompany>;
  /** Recorded year-to-date wages per employer, so ceilings continue from actuals. */
  employerBaselines?: ReadonlyArray<PayrollEmployerBaseline>;
  /**
   * Recorded income and Planner conversion links. With these, an occurrence
   * already recorded and confirmed shows the recorded paycheck's amounts in
   * place of its projection (counted once, never both).
   */
  incomeEntries?: ReadonlyArray<MatchableIncomeEntry>;
  conversions?: ReadonlyArray<PlannerConversionRef>;
  /** Occurrence states to include. Default: only still-planned ("active") — recorded income is never repeated. */
  includeStatuses?: ReadonlyArray<ProjectedMatchStatus>;
  /**
   * Also list confirmed recorded W-2 paychecks of the year that no included
   * occurrence stands for (entered by hand, or outside any schedule), so a
   * full-year view holds every recorded paycheck once. Use together with
   * `includeStatuses` covering matched and converted occurrences.
   */
  includeUnlinkedRecorded?: boolean;
  selfEmploymentBase?: number;
  employeeDeferralLimit?: Partial<Record<Taxpayer, number>>;
}): AnnualFinancialPreview {
  const companies = (input.companies ?? []) as PreviewCompany[];
  const streams = input.streams as ProjectedIncomeStream[];
  const streamById = new Map(streams.map((s) => [s.id, s] as const));
  const companyById = new Map(companies.map((c) => [c.id, c] as const));
  const statuses = new Set<ProjectedMatchStatus>(input.includeStatuses ?? ["active"]);
  const yearPrefix = `${input.taxYear}-`;

  // Occurrences arrive priced by the shared payroll walk (the Planner's own
  // generator). A hand-built set is priced here by the same function.
  const priced = applyPlannedPayrollTax(
    [...input.paychecks], streams,
    (input.employerBaselines ?? []).length > 0 ? undefined : input.incomeEntries,
    {}, companies,
  );
  const identity = buildPlannerPayrollIdentity(streams, companies);
  const included = priced
    .filter((p) => statuses.has(p.matchStatus) && !p.isSkipped && p.date.startsWith(yearPrefix))
    .map((p, i) => ({ p, id: `${p.streamId}:${p.bonusEventId ?? ""}:${p.date}:${i}` }));

  // Confirmed recorded paycheck behind an occurrence, when there is one.
  const entryById = new Map((input.incomeEntries ?? []).map((e) => [e.id, e] as const));
  const conversionEntry = new Map<string, string>();
  for (const c of input.conversions ?? []) {
    if (c.status !== "converted" || !c.income_entry_id) continue;
    conversionEntry.set(c.bonus_event_id ? `bonus:${c.bonus_event_id}` : `${c.stream_id}:${c.occurrence_date}`, c.income_entry_id);
  }
  const recordedFor = (p: ProjectedPaycheck): Record<string, any> | null => {
    if (p.matchStatus !== "matched" && p.matchStatus !== "converted" && p.matchStatus !== "suggested") return null;
    // A likely match awaiting review is already counted as recorded income by the tax estimate.
    const id = p.matchStatus === "suggested" ? p.suggestedIncomeId : p.matchedIncomeId ?? conversionEntry.get(p.bonusEventId ? `bonus:${p.bonusEventId}` : `${p.streamId}:${p.date}`);
    const entry = id ? entryById.get(id) : undefined;
    return entry && !isProvisionalPayroll(entry as any) ? entry : null;
  };

  const describe = (p: ProjectedPaycheck) => {
    const stream = streamById.get(p.streamId);
    const company = stream?.source_id ? companyById.get(stream.source_id) : undefined;
    const type = stream?.company_type ?? p.streamCompanyType;
    const filing = normalizeFilingType(type);
    const kind: PreviewIncomeKind = filing === "w2" || filing === "scorp_w2" ? "w2" : isBusinessIncomeType(type) ? "business" : "other";
    const name = company?.nickname || company?.name || stream?.company || p.label;
    // Employer + person, the same key the shared payroll walk counts wages on.
    const key = p.payrollTax?.employerKey ?? identity.keyForStream(stream, p.streamSourceId, p.label);
    return {
      stream, company, kind, name,
      key,
      taxpayer: (payrollTaxpayerOfKey(key) === "spouse"
        ? "spouse"
        : resolveIncomeEarnerFor({ sourceId: stream?.source_id, companyName: stream?.company }, companies as any)) as Taxpayer,
      // Canonical per-occurrence figures (income-tax withholding, Section 125, planned expenses).
      totals: getProjectedTotals([{ ...p, matchStatus: "active" }], streams, companies as any),
    };
  };
  const described = included.map(({ p, id }) => ({ p, id, d: describe(p) }));

  const baselines = new Map<string, PayrollEmployerBaseline>((input.employerBaselines ?? []).map((b) => [b.key, { ...b }]));
  for (const { d } of described) {
    if (d.kind !== "w2") continue;
    const b = baselines.get(d.key);
    if (b) { b.taxpayer = b.taxpayer ?? d.taxpayer; b.name = b.name ?? d.name; }
    else baselines.set(d.key, { key: d.key, name: d.name, taxpayer: d.taxpayer });
  }
  // Recorded contributions count toward the person's annual limit. A paycheck
  // still shown as its planned occurrence (unconfirmed estimate, or a likely
  // match awaiting review) is counted there, never twice.
  if ((input.employerBaselines ?? []).length === 0) {
    const awaitingReview = new Set(included.filter(({ p }) => !recordedFor(p)).map(({ p }) => p.suggestedIncomeId).filter(Boolean) as string[]);
    for (const e of (input.incomeEntries ?? []) as ReadonlyArray<Record<string, any>>) {
      if (!String(e.income_date || "").startsWith(yearPrefix) || awaitingReview.has(e.id)) continue;
      const filing = normalizeFilingType(e.income_type);
      if ((filing !== "w2" && filing !== "scorp_w2") || e.source_bucket === "business" || e.is_actual === false) continue;
      if (isProvisionalPayroll(e as any)) continue;
      // Governmental 457(b) money has its own limit and never uses this one.
      const employee = sharedLimitDeferral(e.retirement_401k, readPayrollDetail(e.notes));
      const employer = Math.max(0, n(e.employer_retirement_contribution));
      if (employee + employer <= 0) continue;
      const { key } = identity.keyForEntry(e);
      let b = baselines.get(key);
      if (!b) { b = { key, name: e.company, taxpayer: payrollTaxpayerOfKey(key) === "spouse" ? "spouse" : resolveIncomeEarnerFor({ sourceId: e.source_id, companyName: e.company }, companies as any) as Taxpayer }; baselines.set(key, b); }
      b.actualEmployeeDeferrals = (b.actualEmployeeDeferrals ?? 0) + employee;
      b.actualEmployerContributions = (b.actualEmployerContributions ?? 0) + employer;
    }
  }
  const payrollTax = reconcileAnnualPayrollTax({
    taxYear: input.taxYear,
    filingStatus: input.filingStatus,
    employers: [...baselines.values()],
    // Same wages and saved amounts the shared walk priced, so the employer and
    // taxpayer summary equals the sum of the paychecks shown. Recorded
    // paychecks are history: they belong in `employerBaselines`.
    paychecks: described.filter(({ p, d }) => d.kind === "w2" && !recordedFor(p)).map(({ p, id, d }) => ({
      id, date: p.date, employerKey: d.key,
      ficaWages: p.payrollTax?.ficaWages ?? Math.max(0, n(p.grossAmount) - d.totals.section125Deductions),
      employeeDeferral: sharedLimitDeferral(p.retirement401k, p.payrollDetail),
      employerContribution: n(p.employerRetirementContribution),
      // A calculated amount with nothing saved stays calculated (null), as the Planner priced it.
      savedSocialSecurity: p.payrollTax ? (p.payrollTax.socialSecurityCalculated ? null : p.payrollTax.savedSocialSecurity) : n(p.ssWithholding),
      savedMedicare: p.payrollTax ? (p.payrollTax.medicareCalculated ? null : p.payrollTax.savedMedicare) : n(p.medicareWithholding),
      fixed: p.payrollTax ? p.payrollTax.fixed : true,
      fixedSocialSecurity: p.payrollTax?.socialSecurityFixed,
      fixedMedicare: p.payrollTax?.medicareFixed,
    })),
    selfEmploymentBase: input.selfEmploymentBase,
    employeeDeferralLimit: input.employeeDeferralLimit,
  });
  const reconciled = new Map(payrollTax.paychecks.map((r) => [r.id, r] as const));

  const rows: PreviewPaycheckRow[] = described.map(({ p, id, d }) => {
    const actual = recordedFor(p);
    const gross = actual ? n(actual.paycheck_amount) : n(p.grossAmount);
    const r = reconciled.get(id);
    // Social Security, Medicare and take-home pay are the occurrence's own
    // figures from the shared payroll walk; nothing is recalculated here.
    const socialSecurity = actual ? n(actual.ss_withholding) : n(p.ssWithholding);
    const medicare = actual ? n(actual.medicare_withholding) : n(p.medicareWithholding);
    // The saved payroll election, exactly as the Planner and conversion use it.
    const employeeRetirement = actual ? n(actual.retirement_401k) : n(p.retirement401k);
    let deposit = actual ? n(actual.deposited_amount) : n(p.netAmount);
    const ceiling = !actual && !!p.payrollTax?.socialSecurityCeilingApplied;
    const addl = !actual && n(p.payrollTax?.additionalMedicare) > 0;
    const deferral = !actual && d.kind === "w2" && !!r && r.employeeDeferralOverLimit > 0;
    const otherPreTax = actual
      ? n(actual.pre_tax_deductions)
      : p.hasDetailedBreakdown
        ? deriveOtherPreTax(n(p.preTaxDeductions), n(p.healthcareDeduction), n(p.hsaContribution))
        : n(p.preTaxDeductions);
    const business = d.kind === "business";
    const expenses = business ? d.totals.forecastBusinessExpenses : 0;
    const flatPct = d.company?.defaultSetasideMethod === "flat_percentage" ? n(d.company.defaultSetasidePct) : 0;
    const reserve = n(p.additionalTaxReserve) > 0 ? n(p.additionalTaxReserve) : business && flatPct > 0 ? gross * flatPct / 100 : 0;
    deposit = Math.max(0, deposit);
    return {
      date: p.date,
      month: Number(p.date.slice(5, 7)) - 1,
      companyKey: d.key,
      companyName: d.name,
      kind: d.kind,
      streamId: p.streamId,
      type: p.type,
      socialSecurityCeilingApplied: ceiling,
      additionalMedicareApplied: addl,
      deferralOverLimit: deferral,
      recorded: !!actual,
      paycheckCount: 1,
      grossCompensation: business ? 0 : cents(gross),
      federalWithholding: cents(actual ? n(actual.federal_withholding) : d.totals.federalWithheld),
      stateWithholding: cents(actual ? n(actual.state_withholding) : d.totals.stateWithheld),
      socialSecurity: cents(socialSecurity),
      medicare: cents(medicare),
      employeeRetirement: cents(employeeRetirement),
      employerRetirement: cents(actual ? n(actual.employer_retirement_contribution) : n(p.employerRetirementContribution)),
      payrollDeductions: cents(otherPreTax + (actual ? n(actual.healthcare_deduction) + n(actual.hsa_contribution) : n(p.healthcareDeduction) + n(p.hsaContribution))),
      expectedDeposits: cents(deposit),
      businessRevenue: business ? cents(gross) : 0,
      businessExpenses: cents(expenses),
      taxReserves: cents(reserve),
      availableCash: cents(deposit - expenses - reserve),
    };
  });

  const rowTaxpayers: Taxpayer[] = described.map(({ d }) => d.taxpayer);
  if (input.includeUnlinkedRecorded) {
    // Recorded paychecks an occurrence already stands for (its own amounts or the recorded ones).
    const represented = new Set<string>();
    for (const { p } of described) {
      for (const id of [p.matchedIncomeId, p.suggestedIncomeId, recordedFor(p)?.id]) if (id) represented.add(id);
      const linked = conversionEntry.get(p.bonusEventId ? `bonus:${p.bonusEventId}` : `${p.streamId}:${p.date}`);
      if (linked) represented.add(linked);
    }
    for (const e of (input.incomeEntries ?? []) as ReadonlyArray<Record<string, any>>) {
      if (represented.has(e.id) || !String(e.income_date || "").startsWith(yearPrefix)) continue;
      const filing = normalizeFilingType(e.income_type);
      if ((filing !== "w2" && filing !== "scorp_w2") || e.source_bucket === "business" || e.is_actual === false) continue;
      if (isProvisionalPayroll(e as any)) continue;
      const { key } = identity.keyForEntry(e);
      const company = e.source_id ? companyById.get(e.source_id) : undefined;
      const deposit = Math.max(0, n(e.deposited_amount));
      const reserve = Math.max(0, n(e.additional_tax_reserve));
      rows.push({
        date: e.income_date, month: Number(String(e.income_date).slice(5, 7)) - 1,
        companyKey: key, companyName: company?.nickname || company?.name || e.company || "Paycheck",
        kind: "w2", streamId: "", type: "paycheck",
        socialSecurityCeilingApplied: false, additionalMedicareApplied: false, deferralOverLimit: false, recorded: true,
        paycheckCount: 1,
        grossCompensation: cents(n(e.paycheck_amount)),
        federalWithholding: cents(n(e.federal_withholding)),
        stateWithholding: cents(n(e.state_withholding)),
        socialSecurity: cents(n(e.ss_withholding)),
        medicare: cents(n(e.medicare_withholding)),
        employeeRetirement: cents(n(e.retirement_401k)),
        employerRetirement: cents(n(e.employer_retirement_contribution)),
        payrollDeductions: cents(n(e.pre_tax_deductions) + n(e.healthcare_deduction) + n(e.hsa_contribution)),
        expectedDeposits: cents(deposit),
        businessRevenue: 0, businessExpenses: 0,
        taxReserves: cents(reserve),
        availableCash: cents(deposit - reserve),
      });
      rowTaxpayers.push(payrollTaxpayerOfKey(key) === "spouse" ? "spouse" : resolveIncomeEarnerFor({ sourceId: e.source_id, companyName: e.company }, companies as any) as Taxpayer);
    }
  }

  const months = Array.from({ length: 12 }, (_, month) => ({ ...emptyPreviewAmounts(), month }));
  const companyRows = new Map<string, PreviewCompanyRow>();
  const annual = emptyPreviewAmounts();
  rows.forEach((row, i) => {
    if (row.month >= 0 && row.month < 12) add(months[row.month], row);
    add(annual, row);
    const key = `${row.kind}:${row.companyKey}`;
    let c = companyRows.get(key);
    if (!c) {
      c = { ...emptyPreviewAmounts(), companyKey: row.companyKey, companyName: row.companyName, kind: row.kind, taxpayer: rowTaxpayers[i] };
      companyRows.set(key, c);
    }
    add(c, row);
  });

  const nonW2: NonW2PlanRow[] = [...companyRows.values()].filter((c) => c.kind === "business").map((c) => {
    const retirement = cents(c.employeeRetirement + c.employerRetirement);
    return {
      companyKey: c.companyKey,
      companyName: c.companyName,
      revenue: c.businessRevenue,
      expenses: c.businessExpenses,
      retirementContributions: retirement,
      taxableProfit: cents(c.businessRevenue - c.businessExpenses - retirement),
      plannedReserve: c.taxReserves,
      plannedReservePct: c.businessRevenue > 0 ? Math.round((c.taxReserves / c.businessRevenue) * 10000) / 100 : null,
    };
  });

  return {
    taxYear: input.taxYear,
    paychecks: rows,
    months,
    companies: [...companyRows.values()],
    annual,
    payrollTax,
    anticipatedExcessSocialSecurityCredit: payrollTax.anticipatedExcessSocialSecurityCredit,
    nonW2,
  };
}

/** Confirmed recorded paychecks in the same shape, for plan-versus-actual comparison. Unconfirmed estimates are left out. */
export function previewAmountsFromRecordedPaychecks(entries: ReadonlyArray<Record<string, any>>, taxYear: number): PreviewAmounts {
  const out = emptyPreviewAmounts();
  for (const e of entries) {
    if (!String(e.income_date || "").startsWith(`${taxYear}-`) || isProvisionalPayroll(e as any)) continue;
    const deposit = n(e.deposited_amount);
    const reserve = n(e.additional_tax_reserve);
    add(out, {
      ...emptyPreviewAmounts(),
      paycheckCount: 1,
      grossCompensation: n(e.paycheck_amount),
      federalWithholding: n(e.federal_withholding),
      stateWithholding: n(e.state_withholding),
      socialSecurity: n(e.ss_withholding),
      medicare: n(e.medicare_withholding),
      employeeRetirement: n(e.retirement_401k),
      employerRetirement: n(e.employer_retirement_contribution),
      payrollDeductions: n(e.pre_tax_deductions) + n(e.healthcare_deduction) + n(e.hsa_contribution),
      expectedDeposits: deposit,
      taxReserves: reserve,
      availableCash: deposit - reserve,
    });
  }
  return out;
}

/** `current − plan` for every total: compares an approved plan with actuals-to-date or the current forecast. */
export function comparePreviewAmounts(plan: PreviewAmounts, current: PreviewAmounts): PreviewAmounts {
  const out = emptyPreviewAmounts();
  for (const k of AMOUNT_KEYS) out[k] = cents(current[k] - plan[k]);
  return out;
}
