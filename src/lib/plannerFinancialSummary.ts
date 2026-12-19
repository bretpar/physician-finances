/**
 * Planner "year at a glance" figures, assembled only from canonical inputs:
 *
 *  - income and tax: the full-year estimate (`forecastDebug.totalGrossIncome`,
 *    `forecastEstimate.totalTaxLiability`); without an estimate, the shared
 *    annual preview's planned gross, never a ledger sum.
 *  - recorded money: the estimate's own record selection for the full-year
 *    view (`recordSelection.actualPlusPlanned`), so a merged payment is one
 *    record and an uncounted or duplicate row is not read; year-to-date
 *    summaries at their reconciled remainder; standalone contributions as the
 *    estimate routes them (a contribution linked to a paycheck is not there).
 *  - planned money: `getProjectedTotals` and the still-active occurrences.
 *
 * Take-home also subtracts the mandatory after-tax employee pension once
 * (`pension`, in no other field and always withheld from the deposit per
 * `classifyPaycheck`); employer pension funding is informational, never cash.
 *
 * Presentation only. Classification comes from the payroll detail tag
 * (`splitEmployeeDeferral`), cash treatment from `resolvePaymentCashTreatment`.
 */
import { isInTaxYear } from "@/lib/taxYearScope";
import { readPayrollDetail, splitEmployeeDeferral, type PayrollDetail } from "@/lib/payrollDetail";
import { resolvePaymentCashTreatment } from "@/lib/paymentCashTreatment";
import { normalizeFilingType } from "@/lib/filingTypes";

type Row = Record<string, any>;
const pos = (v: unknown) => Math.max(0, Number(v) || 0);
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface PlannerSummarySplit { recorded: number; planned: number; total: number }

export interface PlannerFinancialSummary {
  /** Gross income of the full-year estimate (or the plan's gross when there is no estimate). */
  expectedAnnualIncome: number;
  /** Still-planned gross (active occurrences). */
  plannedIncome: number;
  projectedTaxes: number;
  retirement: {
    /** Employee plan contributions, traditional + Roth. */
    employee: PlannerSummarySplit;
    /** Roth part of `employee` (never a deduction). */
    employeeRoth: number;
    /** `employee` less the Roth part. */
    employeeTraditional: number;
    /** Part of `employee` taken out of pay before the deposit. */
    employeePaycheckFunded: number;
    /** Part of `employee` contributed separately (after the deposit, or a standalone contribution). */
    employeeSeparatelyFunded: number;
    /** Employer money. Never part of `employee`. */
    employer: PlannerSummarySplit;
    /** Part of `employer` that the payment or its company setting takes out of the owner's cash. */
    employerReducingCash: number;
    /** Employee pension is subtracted once in takeHome; employer pension funding is informational only. */
    pension: { employee: number; employer: number };
  };
  /** Employee and individual HSA money (employer HSA is not included). */
  hsa: PlannerSummarySplit;
  /** income − taxes − employee retirement − employee HSA − only the employer money that reduces cash − mandatory employee pension. */
  takeHome: number;
}

export interface PlannerFinancialSummaryInput {
  taxYear: number;
  /** `useTaxEstimate().recordSelection.actualPlusPlanned`. */
  selection?: { personalEntries?: readonly Row[]; linkedEnrichmentEntries?: readonly Row[] } | null;
  /** `useTaxEstimate().reconciledYtdSummariesForecast`. */
  ytdSummaries?: ReadonlyArray<{ retirement?: number; rothRetirement?: number }>;
  /** `useTaxEstimate().standaloneEmployeeRetirement.forecast`. */
  standaloneEmployee?: ReadonlyArray<{ amount: number }>;
  /** `useTaxEstimate().selfEmployedEmployerRetirement.forecast` (business payments and standalone). */
  selfEmployedEmployer?: ReadonlyArray<{ amount: number }>;
  /** Recorded HSA the estimate counts: payroll (W-2 and business payroll) and above-the-line (non-W-2 and individual). */
  recordedHsa?: { payroll: number; aboveLine: number } | null;
  /** `getProjectedTotals(...)` of the page's occurrences. */
  projectedTotals: { grossIncome: number; retirement401k: number; employerRetirementContribution: number; hsaContribution: number };
  /** The page's occurrences; only `active` ones are read (classification and cash treatment of planned money). */
  projectedPaychecks?: ReadonlyArray<{ matchStatus?: string; streamId?: string; retirement401k?: number; employerRetirementContribution?: number; payrollDetail?: PayrollDetail | null }>;
  /** `employerRetirementReducesByStream(...)`. */
  employerReducesByStream?: Record<string, boolean>;
  companies?: ReadonlyArray<Row>;
  /** `forecastDebug.totalGrossIncome`; null when there is no estimate. */
  estimateGrossIncome?: number | null;
  /** `forecastEstimate.totalTaxLiability`. */
  estimateTaxLiability?: number | null;
  /** `buildAnnualFinancialPreview(...).annual`, used for income only when there is no estimate. */
  planAnnual?: { grossCompensation: number; businessRevenue: number } | null;
}

const isW2Row = (e: Row) => {
  const filing = normalizeFilingType(e.income_type);
  return filing === "w2" || filing === "scorp_w2";
};
/** Does this employer amount come out of the owner's cash? The payment's own method wins over the company setting. */
const employerReduces = (method: string | undefined, companySetting: boolean) =>
  method ? method !== "addition" : companySetting;

export function buildPlannerFinancialSummary(input: PlannerFinancialSummaryInput): PlannerFinancialSummary {
  const companies = input.companies ?? [];
  let eeRecorded = 0, roth = 0, eeSeparate = 0, erRecorded = 0, erCash = 0, pensionEe = 0, pensionEr = 0;

  // Recorded payments, each once. Business-payment employer money on a
  // non-W-2 record is read from the estimate's own rows below.
  const seen = new Set<string>();
  const read = (e: Row, business: boolean) => {
    if (!isInTaxYear(e.income_date, input.taxYear)) return;
    const id = e.id != null ? String(e.id) : "";
    if (id) { if (seen.has(id)) return; seen.add(id); }
    const detail = readPayrollDetail(e.notes);
    const employee = pos(e.retirement_401k);
    const split = splitEmployeeDeferral(employee, detail);
    const treatment = resolvePaymentCashTreatment(e, companies as any);
    eeRecorded += employee;
    roth += split.sharedRoth + split.gov457Roth;
    if (treatment.retirementMadeSeparately) eeSeparate += employee;
    pensionEe += pos(detail.pension);
    pensionEr += pos(detail.employerDb);
    const employer = pos(e.employer_retirement_contribution);
    if (employer > 0 && employerReduces(treatment.funding?.er, treatment.employerRetirementReducesPaycheck)) erCash += employer;
    if (!business || isW2Row(e)) erRecorded += employer;
  };
  for (const e of input.selection?.personalEntries ?? []) read(e, false);
  for (const e of input.selection?.linkedEnrichmentEntries ?? []) read(e, true);
  for (const s of input.ytdSummaries ?? []) {
    eeRecorded += pos(s.retirement) + pos(s.rothRetirement);
    roth += pos(s.rothRetirement);
  }
  const standalone = (input.standaloneEmployee ?? []).reduce((s, r) => s + pos(r.amount), 0);
  eeRecorded += standalone;
  eeSeparate += standalone;
  erRecorded += (input.selfEmployedEmployer ?? []).reduce((s, r) => s + pos(r.amount), 0);

  // Planned: totals from the shared projected totals; the tag only classifies them.
  const eePlanned = pos(input.projectedTotals.retirement401k);
  const erPlanned = pos(input.projectedTotals.employerRetirementContribution);
  let plannedRoth = 0, plannedSeparate = 0, plannedErCash = 0, plannedPensionEe = 0, plannedPensionEr = 0;
  for (const p of input.projectedPaychecks ?? []) {
    if (p.matchStatus !== "active") continue;
    const split = splitEmployeeDeferral(p.retirement401k, p.payrollDetail);
    plannedRoth += split.sharedRoth + split.gov457Roth;
    if (p.payrollDetail?.fund?.ee === "after") plannedSeparate += pos(p.retirement401k);
    if (employerReduces(p.payrollDetail?.fund?.er, !!input.employerReducesByStream?.[p.streamId ?? ""])) plannedErCash += pos(p.employerRetirementContribution);
    plannedPensionEe += pos(p.payrollDetail?.pension);
    plannedPensionEr += pos(p.payrollDetail?.employerDb);
  }

  const split = (recorded: number, planned: number): PlannerSummarySplit => ({ recorded: r2(recorded), planned: r2(planned), total: r2(recorded + planned) });
  const employee = split(eeRecorded, eePlanned);
  const employer = split(erRecorded, erPlanned);
  const hsa = split(pos(input.recordedHsa?.payroll) + pos(input.recordedHsa?.aboveLine), pos(input.projectedTotals.hsaContribution));
  const employeeRoth = r2(Math.min(employee.total, roth + plannedRoth));
  const employeeSeparatelyFunded = r2(Math.min(employee.total, eeSeparate + plannedSeparate));
  const employerReducingCash = r2(Math.min(employer.total, erCash + plannedErCash));
  const pensionEmployee = r2(pensionEe + plannedPensionEe);

  const plannedIncome = pos(input.projectedTotals.grossIncome);
  const expectedAnnualIncome = input.estimateGrossIncome != null
    ? Number(input.estimateGrossIncome) || 0
    : r2(pos(input.planAnnual?.grossCompensation) + pos(input.planAnnual?.businessRevenue));
  const projectedTaxes = pos(input.estimateTaxLiability);

  return {
    expectedAnnualIncome, plannedIncome, projectedTaxes,
    retirement: {
      employee, employeeRoth, employeeTraditional: r2(employee.total - employeeRoth),
      employeePaycheckFunded: r2(employee.total - employeeSeparatelyFunded), employeeSeparatelyFunded,
      employer, employerReducingCash,
      pension: { employee: pensionEmployee, employer: r2(pensionEr + plannedPensionEr) },
    },
    hsa,
    takeHome: Math.max(0, r2(expectedAnnualIncome - projectedTaxes - employee.total - hsa.total - employerReducingCash - pensionEmployee)),
  };
}
