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
 *   • employer retirement is shown but never subtracted from take-home pay
 *     (the Planner's net already handles employers that do reduce pay);
 *   • business revenue, expenses, taxable profit, reserves and cash stay
 *     separate; estimated tax payments are not part of a preview.
 *
 * Pure and read-only.
 */
import type { FilingStatus } from "./taxBrackets";
import { getProjectedTotals, type ProjectedPaycheck, type ProjectedIncomeStream, type ProjectedMatchStatus } from "@/hooks/useProjectedIncome";
import { normalizeFilingType } from "./filingTypes";
import { isBusinessIncomeType } from "./ledgerRouting";
import { deriveOtherPreTax } from "./plannerOccurrenceLedger";
import { resolveIncomeEarnerFor } from "./incomeEarner";
import { isProvisionalPayroll } from "./payrollConfirmation";
import {
  reconcileAnnualPayrollTax,
  type AnnualPayrollTaxReconciliation,
  type PayrollEmployerBaseline,
  type Taxpayer,
} from "./annualPayrollTax";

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
  /** The deferral was reduced by the shared annual limit. */
  deferralLimitApplied: boolean;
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
  return String(sourceId || `name::${String(name || "unknown").trim().toLowerCase()}`);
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
  /** Occurrence states to include. Default: only still-planned ("active") — recorded income is never repeated. */
  includeStatuses?: ReadonlyArray<ProjectedMatchStatus>;
  selfEmploymentBase?: number;
  employeeDeferralLimit?: Partial<Record<Taxpayer, number>>;
}): AnnualFinancialPreview {
  const companies = (input.companies ?? []) as PreviewCompany[];
  const streams = input.streams as ProjectedIncomeStream[];
  const streamById = new Map(streams.map((s) => [s.id, s] as const));
  const companyById = new Map(companies.map((c) => [c.id, c] as const));
  const statuses = new Set<ProjectedMatchStatus>(input.includeStatuses ?? ["active"]);
  const yearPrefix = `${input.taxYear}-`;

  const included = input.paychecks
    .filter((p) => statuses.has(p.matchStatus) && !p.isSkipped && p.date.startsWith(yearPrefix))
    .map((p, i) => ({ p, id: `${p.streamId}:${p.bonusEventId ?? ""}:${p.date}:${i}` }));

  const describe = (p: ProjectedPaycheck) => {
    const stream = streamById.get(p.streamId);
    const company = stream?.source_id ? companyById.get(stream.source_id) : undefined;
    const type = stream?.company_type ?? p.streamCompanyType;
    const filing = normalizeFilingType(type);
    const kind: PreviewIncomeKind = filing === "w2" || filing === "scorp_w2" ? "w2" : isBusinessIncomeType(type) ? "business" : "other";
    const name = company?.nickname || company?.name || stream?.company || p.label;
    return {
      stream, company, kind, name,
      key: previewEmployerKey(stream?.source_id, stream?.company ?? p.label),
      taxpayer: resolveIncomeEarnerFor({ sourceId: stream?.source_id, companyName: stream?.company }, companies as any) as Taxpayer,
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
  const payrollTax = reconcileAnnualPayrollTax({
    taxYear: input.taxYear,
    filingStatus: input.filingStatus,
    employers: [...baselines.values()],
    paychecks: described.filter(({ d }) => d.kind === "w2").map(({ p, id, d }) => ({
      id, date: p.date, employerKey: d.key,
      ficaWages: Math.max(0, n(p.grossAmount) - d.totals.section125Deductions),
      employeeDeferral: n(p.retirement401k),
    })),
    selfEmploymentBase: input.selfEmploymentBase,
    employeeDeferralLimit: input.employeeDeferralLimit,
  });
  const reconciled = new Map(payrollTax.paychecks.map((r) => [r.id, r] as const));

  const rows: PreviewPaycheckRow[] = described.map(({ p, id, d }) => {
    const gross = n(p.grossAmount);
    // A paycheck the user edited by hand keeps its own amounts.
    const automatic = !p.isModified && !p.hasDetailedBreakdown;
    const r = reconciled.get(id);
    const savedSs = n(p.ssWithholding);
    const savedMedicare = n(p.medicareWithholding);
    let socialSecurity = savedSs;
    let medicare = savedMedicare;
    let employeeRetirement = n(p.retirement401k);
    let deposit = n(p.netAmount);
    let ceiling = false, addl = false, deferral = false;
    if (d.kind === "w2" && automatic && r) {
      if (savedSs > 0 && r.socialSecurityCeilingReached && r.socialSecurity < savedSs) {
        socialSecurity = r.socialSecurity;
        deposit += savedSs - socialSecurity;
        ceiling = true;
      }
      if (savedMedicare > 0 && r.additionalMedicare > 0) {
        medicare = savedMedicare + r.additionalMedicare;
        deposit -= r.additionalMedicare;
        addl = true;
      }
      if (r.employeeDeferral < employeeRetirement) {
        deposit += employeeRetirement - r.employeeDeferral;
        employeeRetirement = r.employeeDeferral;
        deferral = true;
      }
    }
    const otherPreTax = p.hasDetailedBreakdown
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
      deferralLimitApplied: deferral,
      paycheckCount: 1,
      grossCompensation: business ? 0 : cents(gross),
      federalWithholding: cents(d.totals.federalWithheld),
      stateWithholding: cents(d.totals.stateWithheld),
      socialSecurity: cents(socialSecurity),
      medicare: cents(medicare),
      employeeRetirement: cents(employeeRetirement),
      employerRetirement: cents(n(p.employerRetirementContribution)),
      payrollDeductions: cents(otherPreTax + n(p.healthcareDeduction) + n(p.hsaContribution)),
      expectedDeposits: cents(deposit),
      businessRevenue: business ? cents(gross) : 0,
      businessExpenses: cents(expenses),
      taxReserves: cents(reserve),
      availableCash: cents(deposit - expenses - reserve),
    };
  });

  const months = Array.from({ length: 12 }, (_, month) => ({ ...emptyPreviewAmounts(), month }));
  const companyRows = new Map<string, PreviewCompanyRow>();
  const annual = emptyPreviewAmounts();
  rows.forEach((row, i) => {
    if (row.month >= 0 && row.month < 12) add(months[row.month], row);
    add(annual, row);
    const key = `${row.kind}:${row.companyKey}`;
    let c = companyRows.get(key);
    if (!c) {
      c = { ...emptyPreviewAmounts(), companyKey: row.companyKey, companyName: row.companyName, kind: row.kind, taxpayer: described[i].d.taxpayer };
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
