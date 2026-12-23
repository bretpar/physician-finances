/**
 * Developer-only "Export for AI Analysis" snapshot.
 *
 * A pure arrangement of figures the Reports page has ALREADY settled: the
 * canonical tax estimates (recorded, current pace, forecast), the Reports tax
 * summary, the recorded-actuals dataset, the retirement report and the
 * quarterly recommendations. It calculates no tax, income or limit of its own.
 *
 * Privacy: no names (people, employers, businesses, accounts), no saved ids,
 * no individual records, no free-text notes and no debug data. Employers and
 * businesses appear under aliases (`employer_3fa91c20b7`): a one-way hash of
 * the household and the company's saved identity, so one company keeps one
 * alias across tax years, renames and record order, and the alias reveals
 * neither the household nor the company.
 *
 * Missing values are `null` and listed under `data_quality.unavailable` with a
 * reason; they are never written as 0.
 *
 * The shape is versioned (`schema.version`, semver) and flat enough to be
 * served later as one MCP resource per tax year without reshaping.
 */
import type { TaxEstimate } from "@/lib/taxEngine";
import type { AnnualPayrollTaxReconciliation } from "@/lib/annualPayrollTax";
import type { ReportsDataset, ReportsTaxSummary, ReportsEstimatedPayments, ReportBusinessGroup } from "@/lib/reportsDataset";
import type { ReportsIncomeSummary } from "@/lib/reportsIncomeSummary";
import type { ReportsRetirement } from "@/lib/reportsRetirement";
import type { TaxReserveSummary } from "@/lib/taxReserves";
import type { CanonicalRecordSelection } from "@/lib/taxRecordSelection";
import type { RetirementRoomView } from "@/lib/retirementRoomView";
import { isRetirementYearSupported } from "@/lib/retirementOpportunityEngine";
import { buildReportCompanyResolver } from "@/lib/reportsCompany";
import { classifyPersonalIncome } from "@/lib/incomeClassification";
import { normalizeFilingType } from "@/lib/filingTypes";
import { buildIncomeClassifier } from "@/lib/incomeTransactionClassification";
import { splitEmployeeDeferral } from "@/lib/payrollDetail";
import { employerRetirementReducesByStream, getMonthlyPlannerBreakdown, getProjectedTotals, type ProjectedIncomeStream, type ProjectedPaycheck } from "@/hooks/useProjectedIncome";

export const AI_SNAPSHOT_SCHEMA_NAME = "paycheckmd.financial_snapshot";
export const AI_SNAPSHOT_SCHEMA_VERSION = "1.5.0";

/** SHA-256 (hex) of a string. Synchronous and dependency-free so the snapshot stays a pure function. */
export function sha256Hex(text: string): string {
  const K = new Uint32Array(64), H = new Uint32Array(8);
  for (let n = 2, i = 0; i < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (i < 8) H[i] = (Math.sqrt(n) % 1) * 0x100000000;
    K[i++] = (Math.cbrt(n) % 1) * 0x100000000;
  }
  const bytes = Array.from(new TextEncoder().encode(text));
  const bits = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let s = 56; s >= 0; s -= 8) bytes.push(s >= 32 ? Math.floor(bits / 0x100000000) >>> (s - 32) & 255 : bits >>> s & 255);
  const w = new Uint32Array(64);
  const rot = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < bytes.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = (bytes[o + i * 4] << 24) | (bytes[o + i * 4 + 1] << 16) | (bytes[o + i * 4 + 2] << 8) | bytes[o + i * 4 + 3];
    for (let i = 16; i < 64; i++) {
      const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, g, h, k] = H as unknown as number[];
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & g) ^ (~e & h)) + K[i] + w[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      k = h; h = g; g = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += g; H[6] += h; H[7] += k;
  }
  return Array.from(H, (x) => x.toString(16).padStart(8, "0")).join("");
}

/**
 * Deterministic alias of one company for one household: the same saved company
 * id gives the same alias in every tax year, under any name and in any record
 * order. Different households never share aliases, and neither the household
 * nor the company can be read back from it.
 */
export const snapshotCompanyAlias = (prefix: string, householdKey: string, identity: string, length = 10) =>
  `${prefix}_${sha256Hex(`paycheckmd.snapshot.alias.v1|${householdKey}|${identity}`).slice(0, length)}`;

export type SnapshotTaxpayer = "taxpayer" | "spouse" | "not_recorded";
type Num = number | null;

export interface SnapshotIssue { path: string; reason: string }

export interface SnapshotEstimateScope {
  status: "available" | "unavailable";
  /** What the scope covers for this tax year. */
  basis: string;
  reason?: string;
  income?: Record<string, Num>;
  adjustments?: Record<string, Num>;
  agi?: Num;
  deductions?: { type: "standard" | "itemized" | null; applied: Num; standard: Num; qbi: Num };
  taxable_income?: Num;
  tax_liabilities?: Record<string, Num>;
  withholding_and_credits?: Record<string, Num>;
  remaining_liability?: Num;
  rates_percent?: { effective: Num; federal_effective: Num; marginal: Num };
}

export interface AiFinancialSnapshotArgs {
  generatedAt: string;
  taxYear: number;
  /** Income cutoff of the report (recorded activity through this date). */
  cutoff: string;
  yearPosition: "past" | "current" | "future";
  rulesSupported: boolean;
  filingStatus: string | null | undefined;
  actualEstimate: TaxEstimate | null;
  currentPaceEstimate: TaxEstimate | null;
  forecastEstimate: TaxEstimate | null;
  income: Omit<ReportsIncomeSummary, "investmentPosition">;
  investments: { shortTerm: number; longTerm: number; interest: number; dividends: number; qualifiedDividends: number; capitalLossDeduction: number; capitalLossCarryforward: number; warnings: readonly string[] };
  dataset: Pick<ReportsDataset, "scheduleC" | "k1Active" | "worksheets" | "passiveK1Rows" | "pendingReview" | "refundsNeedingReview" | "notes">;
  deductions: Record<string, number>;
  retirement: ReportsRetirement;
  taxSummary: ReportsTaxSummary;
  recordedPayments: ReportsEstimatedPayments;
  reserves: TaxReserveSummary | null;
  quarters: ReadonlyArray<{ quarter: string; recommended?: number; paid?: number; federalWithheld?: number; scheduledFederalWithheld?: number }>;
  payrollActual: AnnualPayrollTaxReconciliation | null;
  payrollForecast: AnnualPayrollTaxReconciliation | null;
  employerIncome?: { recorded: SnapshotEmployerIncome[] | null; forecast: SnapshotEmployerIncome[] | null };
  /**
   * The Retirement Planner's own settled result (`useRetirementRoom`): the
   * export states its capacity figures and recomputes nothing. null/absent =
   * not available; `retirementRoomUnavailableReason` says why.
   */
  retirementRoom?: Pick<RetirementRoomView, "engine" | "engineProjected"> | null;
  retirementRoomUnavailableReason?: string | null;
  /** `buildSnapshotPlanner(...)`; null/absent = Planner outputs not available. */
  planner?: SnapshotPlanner | null;
  dateOfBirth?: string | null;
  /** Saved companies (id, name): used only to tie a record to its company; never written to the JSON. */
  companies?: ReadonlyArray<{ id: unknown; name?: unknown }>;
  /** Stable private key of the household (the account id); never written to the JSON. */
  householdKey?: string | null;
  /** Saved company id → who the company belongs to, as of the tax year. */
  companyRoles: ReadonlyMap<string, "primary" | "spouse" | null | undefined>;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const person = (role: unknown): SnapshotTaxpayer => (role === "spouse" ? "spouse" : role === "primary" ? "taxpayer" : "not_recorded");

export interface SnapshotEmployerIncome { key: string; taxpayer: "primary" | "spouse"; wages: number }

/** Aggregate only the records selected by the engine; never reselect raw ledger rows. */
export function buildSnapshotEmployerIncome(selection: CanonicalRecordSelection | null | undefined,
  summaries: ReadonlyArray<{ bucket: string; companyId: string | null; companyName: string; ownerPerson?: string | null; gross: number }>,
  companies: readonly Record<string, any>[], includePlanned: boolean): SnapshotEmployerIncome[] | null {
  if (!selection) return null;
  const resolver = buildReportCompanyResolver(companies);
  const rows = new Map<string, SnapshotEmployerIncome>();
  const add = (row: Record<string, any>, wages: number, owner?: string | null) => {
    const c = resolver.companyOf(row);
    const taxpayer = (owner ?? c?.employeeRole) === "spouse" ? "spouse" : "primary";
    // Same identity as the canonical payroll reconciliation, never emitted in JSON.
    const base = String(c?.name || row.company || row.companyName || row.source_id || "unknown").trim().toLowerCase();
    const key = taxpayer === "spouse" ? `${base}::spouse` : base;
    const existing = rows.get(key) ?? { key, taxpayer, wages: 0 };
    existing.wages += wages;
    rows.set(key, existing);
  };
  const seen = new Set<string>();
  for (const row of selection.personalEntries) {
    if (classifyPersonalIncome(row) !== "w2") continue;
    if (row.id && seen.has(String(row.id))) continue;
    if (row.id) seen.add(String(row.id));
    add(row, Number(row.paycheck_amount || 0));
  }
  // Business W-2 income is carried by the selected transaction, not by its
  // linked enrichment mirror. The engine's gross lineage is already applied.
  const classifier = buildIncomeClassifier(companies.map((c) => ({ id: String(c.id), name: String(c.name), companyType: c.companyType })));
  for (const tx of selection.businessIncomeTransactions) {
    if (classifier.classify(tx).cls !== "w2_business") continue;
    add({ ...tx, company: tx.entity }, Math.abs(Number(tx.amount || 0)));
  }
  for (const s of summaries) if (s.bucket === "w2") add(s, s.gross, s.ownerPerson);
  if (includePlanned) for (const p of selection.projectedPaychecks) {
    if (p.matchStatus !== "active") continue;
    const filing = normalizeFilingType(p.streamCompanyType);
    if (filing !== "w2" && filing !== "scorp_w2") continue;
    add({ source_id: p.streamSourceId, company: p.label }, p.grossAmount);
  }
  return [...rows.values()].map((r) => ({ ...r, wages: r2(r.wages) }));
}

type PNum = number | null;
export type SnapshotPayrollBasis = "calculated" | "saved_on_schedule" | "entered" | "not_classified" | "not_applicable";
/** One active scheduled Planner payment. `employerKey`/`companyId` are internal identities and never written to the JSON. */
export interface SnapshotPlannerPayment {
  date: string; kind: "paycheck" | "bonus"; incomeType: string; w2: boolean;
  employerKey: string; companyId: string | null; taxpayer: "primary" | "spouse";
  frequency: string | null; customIntervalDays: number | null;
  gross: number; takeHome: number;
  federal: number; state: number; socialSecurity: PNum; medicare: PNum; additionalMedicare: PNum;
  /** How the Social Security / Medicare amounts above were set. */
  socialSecurityBasis: SnapshotPayrollBasis; medicareBasis: SnapshotPayrollBasis;
  employeeRetirement: number; employeeTraditional: number; employeeRoth: number;
  employerRetirement: PNum; employerEstimated: boolean;
  fundingEmployee: string | null; fundingEmployer: string | null; employerReducesTakeHome: boolean | null;
  pension: PNum; pensionPreTax: boolean | null; employerPension: PNum;
  hsa: number; healthcare: number; federalPreTax: number; section125: number; afterTax: PNum; taxReserve: PNum;
}
export interface SnapshotPlanner {
  payments: SnapshotPlannerPayment[];
  /** Occurrences left out, by Planner status (and repeated occurrences). */
  excluded: Record<string, number>;
  monthly: Array<{ month: string; gross: number; payments: number }>;
  annual: ReturnType<typeof getProjectedTotals>;
}

/**
 * Active scheduled Planner payments of the estimate's own full-year selection
 * (the occurrences the forecast counts). Converted, matched, skipped and
 * awaiting-record occurrences are left out, and a repeated occurrence is read once.
 * Every amount is the occurrence's own or `getProjectedTotals` of it.
 */
export function buildSnapshotPlanner(selection: Pick<CanonicalRecordSelection, "projectedPaychecks"> | null | undefined,
  streams: ReadonlyArray<ProjectedIncomeStream> | null | undefined, companies: readonly Record<string, any>[], taxYear: number): SnapshotPlanner | null {
  if (!selection || !streams) return null;
  const resolver = buildReportCompanyResolver(companies);
  const streamList = streams as ProjectedIncomeStream[];
  const streamById = new Map(streamList.map((s) => [s.id, s] as const));
  const reduces = employerRetirementReducesByStream(streamList, companies as any);
  const excluded: Record<string, number> = {};
  const seen = new Set<string>();
  const active: ProjectedPaycheck[] = [];
  for (const p of selection.projectedPaychecks as ProjectedPaycheck[]) {
    const reason = p.matchStatus !== "active" ? p.matchStatus : null;
    const id = `${p.streamId}|${p.bonusEventId ?? ""}|${p.type}|${p.date}`;
    if (reason || seen.has(id)) { const k = reason ?? "duplicate"; excluded[k] = (excluded[k] ?? 0) + 1; continue; }
    seen.add(id);
    active.push(p);
  }
  const num = (v: unknown): PNum => (typeof v === "number" && Number.isFinite(v) ? r2(v) : null);
  const payments = active.map((p): SnapshotPlannerPayment => {
    const stream = streamById.get(p.streamId);
    const filing = normalizeFilingType(stream?.company_type ?? p.streamCompanyType);
    const sourceId = stream?.source_id ?? p.streamSourceId ?? null;
    const company = resolver.companyOf({ source_id: sourceId, company: stream?.company ?? p.label });
    const taxpayer = company?.employeeRole === "spouse" ? "spouse" : "primary";
    // Same identity as the employer income rows above.
    const base = String(company?.name || stream?.company || p.label || sourceId || "unknown").trim().toLowerCase();
    const totals = getProjectedTotals([p], streamList, companies as any);
    const split = splitEmployeeDeferral(p.retirement401k, p.payrollDetail);
    const fund = p.payrollDetail?.fund;
    const hasEmployer = Number(p.employerRetirementContribution) > 0;
    const w2 = filing === "w2" || filing === "scorp_w2";
    // Payroll taxes exist only on W-2 pay, and only as figures of their own when the
    // paycheck's tax is split (a bonus or one unsplit total carries none): null, never $0.
    const payrollSplit = w2 && p.type !== "bonus" && !!p.stateSeparate;
    const basis = (fixed: boolean | undefined, calculated: boolean | undefined): SnapshotPayrollBasis =>
      !w2 ? "not_applicable" : !payrollSplit ? "not_classified" : !p.payrollTax || fixed ? "entered" : calculated ? "calculated" : "saved_on_schedule";
    return {
      date: p.date, kind: p.type, incomeType: filing, w2,
      employerKey: taxpayer === "spouse" ? `${base}::spouse` : base, companyId: company?.id != null ? String(company.id) : sourceId ? String(sourceId) : null, taxpayer,
      frequency: p.type === "bonus" ? "one_time" : stream?.pay_frequency ?? null,
      customIntervalDays: p.type === "bonus" ? null : stream?.custom_interval_days ?? null,
      gross: r2(p.grossAmount), takeHome: r2(Math.max(0, p.netAmount ?? 0)),
      federal: r2(totals.federalWithheld), state: r2(totals.stateWithheld),
      socialSecurity: payrollSplit ? num(p.ssWithholding) : null, medicare: payrollSplit ? num(p.medicareWithholding) : null,
      additionalMedicare: payrollSplit ? num(p.payrollTax?.additionalMedicare) : null,
      socialSecurityBasis: basis(p.payrollTax?.socialSecurityFixed, p.payrollTax?.socialSecurityCalculated),
      medicareBasis: basis(p.payrollTax?.medicareFixed, p.payrollTax?.medicareCalculated),
      employeeRetirement: r2(p.retirement401k), employeeTraditional: r2(split.sharedTraditional + split.gov457Traditional), employeeRoth: r2(split.sharedRoth + split.gov457Roth),
      employerRetirement: num(p.employerRetirementContribution), employerEstimated: !!p.employerMatchEstimated,
      fundingEmployee: fund?.ee ?? null, fundingEmployer: fund?.er ?? null,
      employerReducesTakeHome: !hasEmployer ? null : fund?.er ? fund.er !== "addition" : stream ? !!reduces[stream.id] : null,
      pension: num(p.payrollDetail?.pension), pensionPreTax: p.payrollDetail?.pension != null ? !!p.payrollDetail.pensionPretax : null, employerPension: num(p.payrollDetail?.employerDb),
      hsa: r2(p.hsaContribution || 0), healthcare: r2(p.healthcareDeduction || 0),
      federalPreTax: r2(totals.preTaxDeductions), section125: r2(totals.section125Deductions), afterTax: num(p.payrollDetail?.postTax), taxReserve: num(p.additionalTaxReserve),
    };
  }).sort((a, b) => a.date.localeCompare(b.date));
  const count = new Map<number, number>();
  for (const p of active) { const m = Number(p.date.slice(5, 7)) - 1; count.set(m, (count.get(m) ?? 0) + 1); }
  return {
    payments, excluded,
    monthly: getMonthlyPlannerBreakdown(active, taxYear).map((m) => ({ month: `${taxYear}-${String(m.month + 1).padStart(2, "0")}`, gross: r2(m.plannedIncome), payments: count.get(m.month) ?? 0 })),
    annual: getProjectedTotals(active, streamList, companies as any),
  };
}

/** Whether the snapshot may be exported. Mirrors the Reports readiness rule; never exports a half-loaded or failed calculation. */
export function aiSnapshotBlockReason(state: { isDeveloper: boolean; readiness: "loading" | "failed" | "ready"; refreshing?: boolean; companyFilter: string }): string | null {
  if (!state.isDeveloper) return "Developer accounts only.";
  if (state.readiness === "failed") return "Some records failed to load. Retry before exporting.";
  if (state.readiness === "loading" || state.refreshing) return "Calculations are still loading.";
  if (state.companyFilter !== "all") return "Choose All Companies: the snapshot is household-wide.";
  return null;
}

export function buildAiFinancialSnapshot(args: AiFinancialSnapshotArgs) {
  const unavailable: SnapshotIssue[] = [];
  const incomplete: SnapshotIssue[] = [];
  /** A finite number rounded to cents, else null + a recorded reason. Never substitutes 0. */
  const val = (path: string, v: unknown, reason = "not_calculated"): Num => {
    if (typeof v === "number" && Number.isFinite(v)) return r2(v);
    unavailable.push({ path, reason });
    return null;
  };
  const noEstimateReason = args.rulesSupported ? "no_estimate_for_year" : "tax_rules_not_published_for_year";

  // ── Aliases: one per saved company, from its id; never from order or name ──
  const companyResolver = buildReportCompanyResolver((args.companies ?? []) as unknown as ReadonlyArray<Record<string, any>>);
  const household = String(args.householdKey ?? "");
  const aliasOwners = new Map<string, string>();
  const nameBased = new Set<string>();
  /** `key` is a saved company id or a saved name (a record whose company no longer exists). */
  const aliasOf = (prefix: string, key: unknown): string => {
    const raw = String(key ?? "").trim();
    const company = companyResolver.companyOf({ source_id: raw, company: raw });
    const identity = company ? `id:${String(company.id)}` : `name:${raw.toLowerCase() || "unknown"}`;
    let alias = snapshotCompanyAlias(prefix, household, identity);
    // Practically unreachable; a longer alias keeps two companies apart, still deterministically.
    if ((aliasOwners.get(alias) ?? identity) !== identity) alias = snapshotCompanyAlias(prefix, household, identity, 24);
    aliasOwners.set(alias, identity);
    if (!company && !nameBased.has(alias)) {
      nameBased.add(alias);
      incomplete.push({ path: `aliases.${alias}`, reason: "no_saved_company_alias_follows_the_saved_name" });
    }
    return alias;
  };

  const scope = (key: string, est: TaxEstimate | null, basis: string): SnapshotEstimateScope => {
    if (!est) {
      unavailable.push({ path: `estimates.${key}`, reason: noEstimateReason });
      return { status: "unavailable", basis, reason: noEstimateReason };
    }
    const p = `estimates.${key}`;
    const v = (name: string, x: unknown) => val(`${p}.${name}`, x, "not_reported_by_tax_engine");
    return {
      status: "available",
      basis,
      income: {
        total: v("income.total", est.totalIncome),
        w2_wages: v("income.w2_wages", est.w2Income),
        self_employment: v("income.self_employment", est.seIncome),
        business_gross: v("income.business_gross", est.grossBusinessIncome),
        business_expenses: v("income.business_expenses", est.businessExpenses),
        business_net_profit: v("income.business_net_profit", est.netBusinessProfit),
        other: v("income.other", est.otherIncome),
        total_before_adjustments: v("income.total_before_adjustments", est.totalReturnIncomeBeforeAdjustments),
      },
      adjustments: {
        w2_pre_tax_payroll_deductions: v("adjustments.w2_pre_tax_payroll_deductions", est.w2PreTaxDeductions),
        retirement_contributions: v("adjustments.retirement_contributions", est.retirement401k),
        health_insurance: v("adjustments.health_insurance", est.healthInsuranceDeduction),
        student_loan_interest: v("adjustments.student_loan_interest", est.studentLoanInterestDeduction),
        half_self_employment_tax: v("adjustments.half_self_employment_tax", est.halfSETaxDeduction),
        mileage: v("adjustments.mileage", est.mileageDeduction),
      },
      agi: v("agi", est.agi),
      deductions: {
        type: est.deductionType ?? null,
        applied: v("deductions.applied", est.deductionApplied),
        standard: v("deductions.standard", est.standardDeduction),
        qbi: v("deductions.qbi", est.qbiDeduction),
      },
      taxable_income: v("taxable_income", est.taxableIncome),
      tax_liabilities: {
        federal_income_tax_before_credits: v("tax_liabilities.federal_income_tax_before_credits", est.federalTaxBeforeCredits),
        tax_credits: v("tax_liabilities.tax_credits", est.taxCredits),
        federal_income_tax: v("tax_liabilities.federal_income_tax", est.federalTax),
        additional_medicare_wage_tax: v("tax_liabilities.additional_medicare_wage_tax", est.additionalMedicareWageTax),
        self_employment_tax: v("tax_liabilities.self_employment_tax", est.seTax?.total),
        net_investment_income_tax: v("tax_liabilities.net_investment_income_tax", est.niit),
        state_personal_gross: v("tax_liabilities.state_personal_gross", est.personalStateTaxGross),
        state_business_gross: v("tax_liabilities.state_business_gross", est.businessStateTaxGross),
        /** Engine total: already net of the state withholding the engine credited. */
        total_net_of_credited_state_withholding: v("tax_liabilities.total_net_of_credited_state_withholding", est.totalTaxLiability),
      },
      withholding_and_credits: {
        federal_withheld: v("withholding_and_credits.federal_withheld", est.federalWithheld),
        additional_medicare_withheld: v("withholding_and_credits.additional_medicare_withheld", est.additionalMedicareWithheld),
        excess_social_security_credit: v("withholding_and_credits.excess_social_security_credit", est.excessSocialSecurityCredit),
        state_withheld: v("withholding_and_credits.state_withheld", est.stateWithheld),
        state_personal_withheld_credited: v("withholding_and_credits.state_personal_withheld_credited", est.personalStateWithheldCredited),
        state_business_withheld_credited: v("withholding_and_credits.state_business_withheld_credited", est.businessStateWithheldCredited),
      },
      /** After withholding, federal credits and recorded estimated payments. */
      remaining_liability: v("remaining_liability", est.remainingLiability),
      rates_percent: {
        effective: v("rates_percent.effective", est.effectiveRate),
        federal_effective: v("rates_percent.federal_effective", est.federalEffectiveRate),
        marginal: v("rates_percent.marginal", est.marginalRate),
      },
    };
  };

  const position = args.yearPosition;
  const estimates = {
    actual: scope("actual", args.actualEstimate, "recorded_activity_through_period_end"),
    current_pace: scope("current_pace", args.currentPaceEstimate,
      position === "past" ? "recorded_activity_full_year" : position === "future" ? "scheduled_planner_income" : "recorded_activity_annualized"),
    forecast: scope("forecast", args.forecastEstimate,
      position === "past" ? "recorded_activity_full_year" : position === "future" ? "scheduled_planner_income" : "recorded_activity_plus_scheduled_planner_income"),
  };

  // ── Reports tax summary (recorded activity): the figures on the page, CSV and PDF ──
  const t = args.taxSummary;
  const ts = (name: string, x: unknown) => val(`tax_summary_recorded.${name}`, x, t.available ? "not_calculated" : noEstimateReason);
  const tax_summary_recorded = {
    available: t.available,
    gross_liability: ts("gross_liability", t.totalLiability),
    federal_income_tax: ts("federal_income_tax", t.federal),
    self_employment_tax: ts("self_employment_tax", t.selfEmployment),
    net_investment_income_tax: ts("net_investment_income_tax", t.niit),
    state_gross: ts("state_gross", t.state),
    federal_withheld: ts("federal_withheld", t.federalWithheld),
    excess_social_security_credit: ts("excess_social_security_credit", t.excessSocialSecurityCredit),
    state_withheld: ts("state_withheld", t.stateWithheld),
    withholding_credited: ts("withholding_credited", t.withheld),
    state_withholding_not_credited: ts("state_withholding_not_credited", t.stateWithholdingNotCredited),
    remaining_after_withholding_credits_and_payments: ts("remaining_after_withholding_credits_and_payments", t.remaining),
  };

  const rp = args.recordedPayments;
  const estimated_payments = {
    basis: "recorded_payments_applied_to_tax_year",
    total: r2(rp.total),
    count: rp.count,
    by_quarter: { Q1: r2(rp.byQuarter.Q1), Q2: r2(rp.byQuarter.Q2), Q3: r2(rp.byQuarter.Q3), Q4: r2(rp.byQuarter.Q4) },
    no_quarter_assigned: r2(rp.unassignedQuarter),
    by_jurisdiction: { federal: r2(rp.byJurisdiction.federal), state: r2(rp.byJurisdiction.state), unclassified: r2(rp.byJurisdiction.unknown) },
  };
  if (rp.byJurisdiction.unknown > 0) incomplete.push({ path: "estimated_payments.by_jurisdiction.unclassified", reason: "payments_not_classified_federal_or_state" });
  if (rp.unassignedQuarter > 0) incomplete.push({ path: "estimated_payments.no_quarter_assigned", reason: "payments_without_a_quarter" });

  const res = args.reserves;
  if (!res) unavailable.push({ path: "tax_reserves.sources", reason: "not_calculated" });
  const tax_reserves = {
    /** Set aside, not paid. Never part of withholding or estimated payments. */
    recorded: r2(t.reserveSaved),
    used_for_estimated_payments: r2(t.reserveUsedForPayments),
    available: r2(t.reserveAvailable),
    sources: res
      ? { business_payments: r2(res.sources.businessTransactions), income_reserves: r2(res.sources.incomeReserves), investments: r2(res.sources.investments), manual: r2(res.sources.manual) }
      : null,
  };

  // ── Recorded income ──
  const i = args.income, inv = args.investments;
  const income_recorded = {
    basis: "recorded_activity_through_period_end",
    w2_wages: r2(i.w2), income_1099: r2(i.income1099),
    k1_total: r2(i.k1), k1_active: r2(i.k1Active), k1_passive: r2(i.k1Passive),
    net_capital_result: r2(i.investment), interest: r2(i.interest), dividends: r2(i.dividend),
    ordinary_losses: r2(i.ordinaryLosses), total: r2(i.total),
    investments: {
      short_term_realized: r2(inv.shortTerm), long_term_realized: r2(inv.longTerm), qualified_dividends: r2(inv.qualifiedDividends),
      capital_loss_deduction: r2(inv.capitalLossDeduction), capital_loss_carryforward: r2(inv.capitalLossCarryforward),
      review_item_count: inv.warnings.length,
    },
  };
  if (inv.warnings.length > 0) incomplete.push({ path: "income_recorded.investments", reason: "investment_records_need_review" });

  // ── Business (recorded) ──
  const group = (g: ReportBusinessGroup) => ({
    gross_receipts: r2(g.grossReceipts), total_expenses: r2(g.totalExpenses), deductible_expenses: r2(g.deductibleExpenses),
    non_deductible_adjustments: r2(g.adjustmentExpenses), expenses_needing_review: r2(g.reviewExpenses),
    net_profit: r2(g.netProfit), tax_adjusted_profit: r2(g.taxAdjustedProfit), mileage: r2(g.mileage), home_office: r2(g.homeOffice),
  });
  const d = args.dataset;
  const business_recorded = {
    schedule_c: group(d.scheduleC),
    k1_active: group(d.k1Active),
    by_business: d.worksheets.map((w) => ({
      id: aliasOf("business", w.companyId),
      kind: w.kind,
      owner: person(args.companyRoles.get(String(w.companyId))),
      ...group(w),
      expense_categories: w.categories.filter((c) => Number(c.amount) !== 0).map((c) => ({ category: c.label, amount: r2(Number(c.amount) || 0) })),
      review_flag_count: w.flags.length,
    })),
    passive_k1: d.passiveK1Rows.map((row) => ({ id: aliasOf("passive_k1", row.entity), income: r2(row.income) })),
    not_included: {
      converted_planner_records_awaiting_review: { count: d.pendingReview.count, amount: r2(d.pendingReview.amount) },
      expense_refunds_needing_review: { count: d.refundsNeedingReview.count, amount: r2(d.refundsNeedingReview.amount) },
    },
    disclosure_count: d.notes.length,
  };
  if (d.pendingReview.count > 0) incomplete.push({ path: "business_recorded.not_included.converted_planner_records_awaiting_review", reason: "records_awaiting_review_not_counted" });
  if (d.refundsNeedingReview.count > 0) incomplete.push({ path: "business_recorded.not_included.expense_refunds_needing_review", reason: "refunds_not_applied" });

  // ── Employers (canonical payroll reconciliation; one id per employer in both scopes) ──
  // A reconciliation key is the employer (plus `::spouse` for that person's own wage count):
  // both people at one employer share its alias and differ by `taxpayer`.
  const idOf = (key: string) => aliasOf("employer", key.replace(/::spouse$/, ""));
  const payroll = (key: "recorded" | "forecast", rec: AnnualPayrollTaxReconciliation | null) => {
    if (!rec) {
      unavailable.push({ path: `employers.${key}`, reason: noEstimateReason });
      return null;
    }
    const incomeRows = args.employerIncome?.[key];
    const incomeByKey = new Map((incomeRows ?? []).map((r) => [r.key, r]));
    const payrollByKey = new Map(rec.employers.map((e) => [e.key, e]));
    // The reconciliation prices Medicare on scheduled paychecks only; recorded
    // Medicare is not reported per employer, so it is unavailable, never $0.
    const recordedOnly = key === "recorded";
    const keys = new Set([...payrollByKey.keys(), ...incomeByKey.keys()]);
    const estimateWages = (key === "recorded" ? args.actualEstimate : args.forecastEstimate)?.w2Income;
    const gross = incomeRows ? r2(incomeRows.reduce((sum, e) => sum + e.wages, 0)) : null;
    const difference = gross != null && estimateWages != null ? r2(estimateWages - gross) : null;
    if (difference) incomplete.push({ path: `employers.${key}.reconciliation`, reason: "engine_w2_income_not_fully_attributed_to_selected_employer_records" });
    return {
      basis: key === "recorded" ? "canonical_selected_recorded_income" : "canonical_selected_income_plus_active_planner_occurrences",
      wage_definitions: { wages: "gross_w2_income_before_payroll_deductions", fica_wages: "gross_less_section_125_not_federal_taxable_wages",
        medicare_withheld: key === "recorded" ? "not_reported_per_employer_for_recorded_paychecks" : "expected_on_scheduled_paychecks_only" },
      reconciliation: { employer_gross_wages: gross, engine_w2_income: val(`employers.${key}.reconciliation.engine_w2_income`, estimateWages), unattributed_engine_w2_income: difference },
      employers: [...keys].map((k) => {
        const e = payrollByKey.get(k), income = incomeByKey.get(k);
        return {
        id: idOf(k), taxpayer: person(income?.taxpayer ?? e?.taxpayer),
        wages: val(`employers.${key}.${idOf(k)}.wages`, income?.wages, "canonical_employer_income_not_available"),
        fica_wages: val(`employers.${key}.${idOf(k)}.fica_wages`, e?.wages, "payroll_reconciliation_has_no_row_for_employer"),
        social_security_wages: val(`employers.${key}.${idOf(k)}.social_security_wages`, key === "recorded" ? e?.actualSocialSecurityWages : e?.socialSecurityWages), social_security_withheld: val(`employers.${key}.${idOf(k)}.social_security_withheld`, key === "recorded" ? e?.actualSocialSecurityWithheld : e?.socialSecurityWithheld),
        social_security_over_withheld_at_employer: val(`employers.${key}.${idOf(k)}.social_security_over_withheld_at_employer`, e?.socialSecurityOverWithheld),
        medicare_withheld: val(`employers.${key}.${idOf(k)}.medicare_withheld`, recordedOnly ? null : e?.medicareWithheld, "recorded_medicare_not_reported_per_employer"), additional_medicare_withheld: val(`employers.${key}.${idOf(k)}.additional_medicare_withheld`, recordedOnly ? null : e?.additionalMedicareWithheld, "recorded_medicare_not_reported_per_employer"),
      }; }),
      taxpayers: rec.taxpayers.map((p) => ({
        taxpayer: person(p.taxpayer), employer_count: p.employerCount,
        social_security_wages: r2(key === "recorded" ? p.actualSocialSecurityWages : p.socialSecurityWages), social_security_withheld: r2(key === "recorded" ? p.actualSocialSecurityWithheld : p.socialSecurityWithheld),
        social_security_maximum: r2(p.socialSecurityMaximum),
        excess_social_security_credit: r2(key === "recorded" ? p.actualExcessSocialSecurityCredit : p.anticipatedExcessSocialSecurityCredit),
      })),
    };
  };
  const employers = {
    recorded: payroll("recorded", args.payrollActual),
    forecast: payroll("forecast", args.payrollForecast),
    not_available_per_employer: ["federal_withholding", "state_withholding"],
  };
  incomplete.push({ path: "employers", reason: "federal_and_state_withholding_are_household_totals_not_split_by_employer" });

  // ── Income Planner: active scheduled payments (the forecast's own occurrences) ──
  const pl = args.planner;
  if (!pl) unavailable.push({ path: "income_planner", reason: "planner_outputs_not_available" });
  const businessIdOf = (key: string) => aliasOf("business", key);
  const plannerPayments = (pl?.payments ?? []).map((p) => ({
    date: p.date,
    payment_kind: p.kind,
    company_id: p.w2 ? idOf(p.employerKey) : businessIdOf(p.companyId ?? p.employerKey),
    income_type: p.incomeType,
    taxpayer: p.w2 ? person(p.taxpayer) : person(p.companyId ? args.companyRoles.get(p.companyId) : null),
    frequency: p.frequency, custom_interval_days: p.customIntervalDays,
    gross: p.gross, take_home: p.takeHome,
    withholding: {
      federal_income_tax: p.federal, state: p.state, social_security: p.socialSecurity, medicare: p.medicare, additional_medicare_included_in_medicare: p.additionalMedicare,
      social_security_basis: p.socialSecurityBasis, medicare_basis: p.medicareBasis,
    },
    retirement: {
      employee: p.employeeRetirement, employee_traditional: p.employeeTraditional, employee_roth: p.employeeRoth,
      employer: p.employerRetirement, employer_is_formula_estimate: p.employerEstimated,
      funding: { employee: p.fundingEmployee, employer: p.fundingEmployer, employer_reduces_take_home: p.employerReducesTakeHome },
    },
    mandatory_pension: { employee: p.pension, pre_tax: p.pensionPreTax, employer_funding: p.employerPension },
    hsa: p.hsa, healthcare: p.healthcare,
    other_deductions: { federal_pre_tax_total: p.federalPreTax, section_125_part: p.section125, after_tax: p.afterTax },
    tax_reserve: p.taxReserve,
  }));
  if (pl && pl.payments.some((p) => p.socialSecurityBasis === "not_classified" || p.medicareBasis === "not_classified"))
    incomplete.push({ path: "income_planner.payments.withholding", reason: "social_security_and_medicare_not_split_out_on_some_scheduled_w2_payments" });
  const pa = pl?.annual;
  const income_planner = {
    status: pl ? "available" as const : "unavailable" as const,
    basis: "active_scheduled_planner_payments_counted_by_the_forecast",
    definitions: {
      null_amount: "not_set_on_this_payment_not_zero",
      funding_null: "no_method_saved_employee_defaults_to_payroll_deduction_employer_follows_company_setting",
      federal_pre_tax_total: "pre_tax_amounts_the_forecast_removes_from_federal_wages_other_than_retirement_includes_w2_payroll_hsa_and_pre_tax_premiums",
      mandatory_pension: "outside_elective_retirement_and_its_limits_pre_tax_part_is_inside_federal_pre_tax_total",
      company_id: "same_alias_as_the_employers_and_business_recorded_sections_and_as_other_tax_years",
      payroll_withholding_basis: "calculated_is_the_standard_rate_through_the_employers_annual_limits_saved_on_schedule_is_the_schedules_own_amount_until_a_limit_changes_it_entered_is_kept_exactly_zero_included_not_classified_is_a_bonus_or_one_unsplit_tax_total_not_applicable_is_non_payroll_income",
      take_home: "expected_bank_deposit_after_each_withholding_and_deduction_once",
    },
    excluded_occurrences: pl ? { converted: 0, matched: 0, suggested: 0, skipped: 0, past_due: 0, duplicate: 0, ...pl.excluded } : null,
    payments: pl ? plannerPayments : null,
    monthly_totals: pl ? pl.monthly : null,
    annual_totals: pa ? {
      payment_count: pa.count, gross: r2(pa.grossIncome), w2_gross: r2(pa.w2Income), self_employment_gross: r2(pa.seIncome), other_gross: r2(pa.otherIncome),
      take_home: r2(pa.netIncome), federal_income_tax_withheld: r2(pa.federalWithheld), state_withheld: r2(pa.stateWithheld),
      employee_retirement: r2(pa.retirement401k), employer_retirement: r2(pa.employerRetirementContribution), hsa: r2(pa.hsaContribution),
      federal_pre_tax_total: r2(pa.preTaxDeductions), section_125_part: r2(pa.section125Deductions),
      self_employed_health_insurance: r2(pa.healthInsuranceDeduction), forecast_business_expenses: r2(pa.forecastBusinessExpenses),
    } : null,
  };

  // ── Retirement ──
  const ret = args.retirement;
  // Capacity is the Retirement Planner's result as it stands: `recorded` is
  // its actual run (through today), `forecast` its projected run (recorded
  // plus scheduled). Nothing is rebuilt from the tax estimate here.
  const room = args.retirementRoom ?? null;
  const capacity = (key: "recorded" | "forecast") => {
    const base = `retirement.remaining_capacity.employee_deferral.${key}`;
    if (!args.rulesSupported || !isRetirementYearSupported(args.taxYear)) {
      unavailable.push({ path: base, reason: noEstimateReason });
      return null;
    }
    if (!room) {
      unavailable.push({ path: base, reason: args.retirementRoomUnavailableReason || "retirement_planner_result_not_available" });
      return null;
    }
    const engine = key === "recorded" ? room.engine : room.engineProjected;
    if (!engine) {
      unavailable.push({ path: base, reason: "retirement_planner_projection_not_available" });
      return null;
    }
    return (["primary", "spouse"] as const).map((earner) => {
      const bucket = earner === "primary" ? engine.employee402g : engine.spouseEmployee402g;
      const recorded = earner === "primary" ? room.engine.employee402g : room.engine.spouseEmployee402g;
      const path = `${base}.${person(earner)}`;
      const reason = "no_plan_recorded_for_taxpayer";
      return { taxpayer: person(earner), annual_limit: val(`${path}.annual_limit`, bucket?.limit, reason),
        contributed: val(`${path}.contributed`, bucket?.contributed, reason),
        ...(key === "forecast" ? { of_which_scheduled: bucket ? r2(Math.max(0, bucket.contributed - (recorded?.contributed ?? 0))) : null } : {}),
        remaining: val(`${path}.remaining`, bucket?.remaining, reason),
        over_limit: bucket ? r2(Math.max(0, bucket.contributed - bucket.limit)) : null };
    });
  };
  unavailable.push(
    { path: "retirement.remaining_capacity.employer_and_self_employed_plans", reason: "not_calculated_in_reports" },
    { path: "retirement.remaining_capacity.ira", reason: "not_calculated_in_reports" },
  );
  const retirement = {
    basis: "recorded_contributions_through_period_end",
    employee_total: r2(ret.employeeTotal), employee_pre_tax: r2(ret.employeePretaxTotal), employee_roth: r2(ret.employeeRothTotal),
    employer_total: r2(ret.employerTotal), ira_total: r2(ret.iraTotal), total: r2(ret.total),
    /** Outside the elective limits and outside every total above. */
    mandatory_pension: { employee: r2(ret.pension.employee), employer: r2(ret.pension.employer) },
    by_taxpayer: ret.byEarner.map((e) => ({ taxpayer: e.earner as SnapshotTaxpayer, employee: r2(e.employee), employer: r2(e.employer), ira: r2(e.ira) })),
    not_in_totals: { needs_review: r2(ret.reviewTotal), possible_duplicates: r2(ret.possibleDuplicateAmount) },
    remaining_capacity: {
      /**
       * Shared 402(g) employee limit, as the Retirement Planner states it:
       * paycheck, business-income and standalone employee contributions
       * (traditional and Roth), money held pending verification included;
       * separate 457(b) and mandatory pension excluded.
       */
      employee_deferral: { source: "retirement_planner", recorded: capacity("recorded"), forecast: capacity("forecast") },
      employer_and_self_employed_plans: null,
      ira: null,
    },
  };
  if (ret.reviewTotal > 0 || ret.possibleDuplicateAmount > 0) incomplete.push({ path: "retirement.not_in_totals", reason: "retirement_records_need_review" });

  // ── Owner-level deductions (recorded) ──
  const dd = args.deductions;
  const dv = (name: string, key: string) => val(`deductions_recorded.${name}`, dd[key]);
  const deductions_recorded = {
    hsa_contributions: dv("hsa_contributions", "hsa"), hsa_deductible: dv("hsa_deductible", "hsaDeductible"),
    hsa_excess: dv("hsa_excess", "hsaExcess"), hsa_annual_limit: dv("hsa_annual_limit", "hsaLimit"),
    self_employed_health_insurance: dv("self_employed_health_insurance", "healthcare"),
    owner_level_total: dv("owner_level_total", "ownerLevelTotal"),
    informational_already_counted_elsewhere: {
      payroll_health_premiums: dv("payroll_health_premiums", "payrollHealthPremiums"),
      mileage: dv("mileage", "mileage"), home_office: dv("home_office", "homeOffice"),
    },
  };

  // ── Recommendations (planning estimates, not recorded activity) ──
  const recommendations = {
    quarterly_estimated_payments: args.quarters.map((q) => ({
      quarter: q.quarter,
      recommended_payment: val(`recommendations.quarterly_estimated_payments.${q.quarter}.recommended_payment`, q.recommended, t.available ? "not_calculated" : noEstimateReason),
      estimated_payments_recorded: val(`recommendations.quarterly_estimated_payments.${q.quarter}.estimated_payments_recorded`, q.paid),
      federal_withholding_applied: val(`recommendations.quarterly_estimated_payments.${q.quarter}.federal_withholding_applied`, q.federalWithheld, t.available ? "not_calculated" : noEstimateReason),
      scheduled_federal_withholding_applied: val(`recommendations.quarterly_estimated_payments.${q.quarter}.scheduled_federal_withholding_applied`, q.scheduledFederalWithheld, "not_calculated"),
    })),
    additional_reserve_funding_needed: val("recommendations.additional_reserve_funding_needed", t.fundingGap, t.available ? "not_calculated" : noEstimateReason),
    forecast_remaining_liability: estimates.forecast.remaining_liability ?? null,
    disclaimer: "Planning estimates from recorded and scheduled activity. Not tax advice and not a guarantee against penalties.",
  };

  return {
    schema: { name: AI_SNAPSHOT_SCHEMA_NAME, version: AI_SNAPSHOT_SCHEMA_VERSION },
    generated_at: args.generatedAt,
    tax_year: args.taxYear,
    tax_year_position: position,
    period: { from: `${args.taxYear}-01-01`, recorded_through: args.cutoff },
    units: { currency: "USD", amounts: "dollars_rounded_to_cents", rates: "percent" },
    scope: "household",
    filing_status: args.filingStatus || null,
    estimates,
    tax_summary_recorded,
    estimated_payments,
    tax_reserves,
    income_recorded,
    business_recorded,
    employers,
    income_planner,
    retirement,
    deductions_recorded,
    recommendations,
    data_quality: {
      null_means: "unavailable_not_zero",
      unavailable,
      incomplete,
    },
    aliases: {
      method: "one_way_hash_of_household_and_saved_company_identity",
      stable_across: ["tax_years", "company_renames", "record_order"],
      prefixes: { employer: "w2_employer", business: "1099_or_k1_business", passive_k1: "passive_k1_entity" },
      same_suffix_means_same_company: true,
    },
    privacy: { excluded: ["names", "saved_record_ids", "individual_transactions", "free_text_notes", "credentials", "debug_data"] },
  };
}

export type AiFinancialSnapshot = ReturnType<typeof buildAiFinancialSnapshot>;

export const aiSnapshotFilename = (taxYear: number, generatedAt: string) =>
  `paycheckmd-financial-snapshot-${taxYear}-v${AI_SNAPSHOT_SCHEMA_VERSION.split(".")[0]}-${generatedAt.slice(0, 10)}.json`;
