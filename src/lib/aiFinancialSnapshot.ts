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
 * businesses appear as `employer_1`, `business_1`, … within one snapshot.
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
import type { EmployeeDeferralExclusion } from "@/lib/employeeDeferralExclusion";
import { computeRetirementOpportunity, isRetirementYearSupported } from "@/lib/retirementOpportunityEngine";
import { buildReportCompanyResolver } from "@/lib/reportsCompany";
import { classifyPersonalIncome } from "@/lib/incomeClassification";
import { normalizeFilingType } from "@/lib/filingTypes";
import { buildIncomeClassifier } from "@/lib/incomeTransactionClassification";

export const AI_SNAPSHOT_SCHEMA_NAME = "paycheckmd.financial_snapshot";
export const AI_SNAPSHOT_SCHEMA_VERSION = "1.1.0";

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
  quarters: ReadonlyArray<{ quarter: string; recommended?: number; paid?: number; federalWithheld?: number }>;
  payrollActual: AnnualPayrollTaxReconciliation | null;
  payrollForecast: AnnualPayrollTaxReconciliation | null;
  employerIncome?: { recorded: SnapshotEmployerIncome[] | null; forecast: SnapshotEmployerIncome[] | null };
  employeeDeferrals?: { actual: EmployeeDeferralExclusion; forecast: EmployeeDeferralExclusion } | null;
  dateOfBirth?: string | null;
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
    by_business: d.worksheets.map((w, n) => ({
      id: `business_${n + 1}`,
      kind: w.kind,
      owner: person(args.companyRoles.get(String(w.companyId))),
      ...group(w),
      expense_categories: w.categories.filter((c) => Number(c.amount) !== 0).map((c) => ({ category: c.label, amount: r2(Number(c.amount) || 0) })),
      review_flag_count: w.flags.length,
    })),
    passive_k1: d.passiveK1Rows.map((row, n) => ({ id: `passive_k1_${n + 1}`, income: r2(row.income) })),
    not_included: {
      converted_planner_records_awaiting_review: { count: d.pendingReview.count, amount: r2(d.pendingReview.amount) },
      expense_refunds_needing_review: { count: d.refundsNeedingReview.count, amount: r2(d.refundsNeedingReview.amount) },
    },
    disclosure_count: d.notes.length,
  };
  if (d.pendingReview.count > 0) incomplete.push({ path: "business_recorded.not_included.converted_planner_records_awaiting_review", reason: "records_awaiting_review_not_counted" });
  if (d.refundsNeedingReview.count > 0) incomplete.push({ path: "business_recorded.not_included.expense_refunds_needing_review", reason: "refunds_not_applied" });

  // ── Employers (canonical payroll reconciliation; one id per employer in both scopes) ──
  const employerIds = new Map<string, string>();
  const idOf = (key: string) => {
    if (!employerIds.has(key)) employerIds.set(key, `employer_${employerIds.size + 1}`);
    return employerIds.get(key)!;
  };
  const payroll = (key: "recorded" | "forecast", rec: AnnualPayrollTaxReconciliation | null) => {
    if (!rec) {
      unavailable.push({ path: `employers.${key}`, reason: noEstimateReason });
      return null;
    }
    const incomeRows = args.employerIncome?.[key];
    const incomeByKey = new Map((incomeRows ?? []).map((r) => [r.key, r]));
    const payrollByKey = new Map(rec.employers.map((e) => [e.key, e]));
    const mixedRecordedPayroll = key === "recorded" && rec.paychecks.length > 0;
    if (mixedRecordedPayroll) incomplete.push({ path: "employers.recorded", reason: "canonical_payroll_reconciliation_includes_planned_paychecks_recorded_only_fica_and_medicare_unavailable" });
    const keys = new Set([...payrollByKey.keys(), ...incomeByKey.keys()]);
    const estimateWages = (key === "recorded" ? args.actualEstimate : args.forecastEstimate)?.w2Income;
    const gross = incomeRows ? r2(incomeRows.reduce((sum, e) => sum + e.wages, 0)) : null;
    const difference = gross != null && estimateWages != null ? r2(estimateWages - gross) : null;
    if (difference) incomplete.push({ path: `employers.${key}.reconciliation`, reason: "engine_w2_income_not_fully_attributed_to_selected_employer_records" });
    return {
      basis: key === "recorded" ? "canonical_selected_recorded_income" : "canonical_selected_income_plus_active_planner_occurrences",
      wage_definitions: { wages: "gross_w2_income_before_payroll_deductions", fica_wages: "gross_less_section_125_not_federal_taxable_wages" },
      reconciliation: { employer_gross_wages: gross, engine_w2_income: val(`employers.${key}.reconciliation.engine_w2_income`, estimateWages), unattributed_engine_w2_income: difference },
      employers: [...keys].map((k) => {
        const e = payrollByKey.get(k), income = incomeByKey.get(k);
        return {
        id: idOf(k), taxpayer: person(income?.taxpayer ?? e?.taxpayer),
        wages: val(`employers.${key}.${idOf(k)}.wages`, income?.wages, "canonical_employer_income_not_available"),
        fica_wages: val(`employers.${key}.${idOf(k)}.fica_wages`, mixedRecordedPayroll ? null : e?.wages, "recorded_only_payroll_wages_not_available"),
        social_security_wages: val(`employers.${key}.${idOf(k)}.social_security_wages`, key === "recorded" ? e?.actualSocialSecurityWages : e?.socialSecurityWages), social_security_withheld: val(`employers.${key}.${idOf(k)}.social_security_withheld`, key === "recorded" ? e?.actualSocialSecurityWithheld : e?.socialSecurityWithheld),
        social_security_over_withheld_at_employer: val(`employers.${key}.${idOf(k)}.social_security_over_withheld_at_employer`, e?.socialSecurityOverWithheld),
        medicare_withheld: val(`employers.${key}.${idOf(k)}.medicare_withheld`, mixedRecordedPayroll ? null : e?.medicareWithheld, "recorded_only_medicare_not_available"), additional_medicare_withheld: val(`employers.${key}.${idOf(k)}.additional_medicare_withheld`, mixedRecordedPayroll ? null : e?.additionalMedicareWithheld, "recorded_only_medicare_not_available"),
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

  // ── Retirement ──
  const ret = args.retirement;
  const capacity = (key: "recorded" | "forecast") => {
    const deferrals = key === "recorded" ? args.employeeDeferrals?.actual : args.employeeDeferrals?.forecast;
    if (!deferrals || !args.rulesSupported || !isRetirementYearSupported(args.taxYear)) {
      unavailable.push({ path: `retirement.remaining_capacity.employee_deferral.${key}`, reason: noEstimateReason });
      return null;
    }
    // The estimate has already classified/deduplicated 402(g) money (including
    // Roth, business and standalone). Use the Retirement Planner's bucket engine,
    // NOT the payroll-tax reconciliation, which does not receive these deferrals.
    const engine = computeRetirementOpportunity({ taxYear: args.taxYear, dateOfBirth: args.dateOfBirth,
      plans: (["primary", "spouse"] as const).map((earner) => ({
        earner, planKind: "401k", entityKind: "w2", companyName: "",
        employeeContribution: deferrals.confirmed[earner] + deferrals.planned[earner] + deferrals.standalone[earner] + deferrals.roth[earner], employerContribution: 0,
      })),
    });
    return (["primary", "spouse"] as const).map((earner) => {
      const bucket = earner === "primary" ? engine.employee402g : engine.spouseEmployee402g;
      const path = `retirement.remaining_capacity.employee_deferral.${key}.${person(earner)}`;
      return { taxpayer: person(earner), annual_limit: val(`${path}.annual_limit`, bucket?.limit),
        contributed: val(`${path}.contributed`, bucket?.contributed), remaining: val(`${path}.remaining`, bucket?.remaining),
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
      /** Shared 402(g) employee limit: canonical classified contributions, including business/standalone and Roth; excludes separate 457(b) and pension. */
      employee_deferral: { recorded: capacity("recorded"), forecast: capacity("forecast") },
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
    retirement,
    deductions_recorded,
    recommendations,
    data_quality: {
      null_means: "unavailable_not_zero",
      unavailable,
      incomplete,
    },
    privacy: { excluded: ["names", "saved_record_ids", "individual_transactions", "free_text_notes", "credentials", "debug_data"] },
  };
}

export type AiFinancialSnapshot = ReturnType<typeof buildAiFinancialSnapshot>;

export const aiSnapshotFilename = (taxYear: number, generatedAt: string) =>
  `paycheckmd-financial-snapshot-${taxYear}-v${AI_SNAPSHOT_SCHEMA_VERSION.split(".")[0]}-${generatedAt.slice(0, 10)}.json`;
