/**
 * Annual W-4 planning.
 *
 * The catch-up calculation spreads what is still owed this year over the
 * paychecks that are left, which grows very large near year-end. This module
 * answers a different question: "what recurring Step 4(c) amount funds a
 * whole year of this income?".
 *
 * It is NOT a tax engine. The liability comes from the canonical annual
 * estimate, the payroll/business split from `buildFederalFundingPlan`, and the
 * per-employer split from `allocateStableW4Targets`. The only difference from
 * the catch-up path is the inputs:
 *   • every employer's FULL-YEAR pay and paycheck count, not the remainder;
 *   • baseline withholding = the employer's per-paycheck payroll withholding
 *     (before Step 4(c)) × the full-year paycheck count. The per-paycheck
 *     figure comes from the year's WHOLE Planner schedule (completed and
 *     remaining paychecks alike) or the explicitly saved employer setting,
 *     never from recorded history, so it does not move when paychecks are
 *     recorded or when the last planned paycheck passes. With neither source
 *     the employer is flagged as missing a baseline;
 *   • earlier-year pay estimated at setup (the same amount the liability
 *     forecast counts) is part of annual pay and the paycheck count;
 *   • no withholding to date, no estimated payments made and no cash already
 *     reserved, so a shortfall or surplus built up earlier in the year never
 *     changes the recurring amount.
 *
 * Pure and read-only.
 */
import type { AnnualTaxAllocation } from "@/lib/taxAllocation";
import { buildFederalFundingPlan, payrollWithholdingCapacity, type FederalFundingPlan } from "@/lib/sourceFundingPlan";
import {
  allocateStableW4Targets,
  computeW4RecommendedChange,
  resolveCurrentExtraW4,
  W4_PRACTICAL_WITHHOLDING_SHARE,
  type W4CapacityFlag,
  type W4RecommendedChange,
} from "@/lib/w4CurrentWithholding";

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const pos = (v: unknown) => Math.max(0, num(v));
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface AnnualW4EmployerInput {
  streamId: string;
  company: string;
  companyId?: string | null;
  /** Paychecks still scheduled in the year (Planner, or the saved fallback). */
  remainingPaychecks: number;
  remainingGross: number;
  /** Federal income-tax withholding on those paychecks, BEFORE Step 4(c). */
  expectedNormalWithholding: number;
  currentExtraW4PerPaycheck?: number;
  /** Regular paychecks already recorded in the year (lump-sum catch-up rows excluded). */
  recordedPaychecks: number;
  /** Gross recorded in the year, catch-up rows included. */
  recordedGross: number;
  /** Part of `recordedGross` that came from lump-sum year-to-date catch-up rows. */
  recordedCatchupGross: number;
  recentActualGrossPerPaycheck?: number | null;
  /** Average federal income tax actually withheld per recorded paycheck (includes any Step 4(c) in effect then). */
  recentActualFedPerPaycheck?: number | null;
  /** "Expected federal withholding per paycheck" saved for the employer. */
  savedFedPerPaycheck?: number | null;
  /** Pay dates in the year's whole Planner schedule (every status except skipped). */
  plannerYearPaychecks?: number;
  /** Gross of those planned paychecks (bonuses excluded). */
  plannerYearPaycheckGross?: number;
  /** Federal income tax planned on the year's whole schedule, bonuses and same-date supplemental paychecks included. */
  plannerYearFedWithholding?: number;
  /** Earlier-year pay still carried as a setup estimate by the liability forecast (already net of recorded pay). */
  onboardingHistoricalGross?: number;
  awaitingRecordPaychecks?: number;
  awaitingRecordGross?: number;
}

export type AnnualBaselineSource = "planner" | "settings" | "history";

export interface AnnualW4EmployerPlan {
  streamId: string;
  company: string;
  companyId: string | null;
  /** False when nothing is recorded, planned or saved for this employer in the year. */
  hasIncome: boolean;
  annualGross: number;
  annualPaychecks: number;
  /** Part of the count was estimated from a lump-sum year-to-date entry. */
  paycheckCountEstimated: boolean;
  /** Per-paycheck federal income-tax withholding before Step 4(c). Null when unknown. */
  baselinePerPaycheck: number | null;
  baselineSource: AnnualBaselineSource | null;
  annualBaselineWithholding: number;
  currentStep4c: number;
  /** Null until every needed input is known. */
  recommendedStep4c: number | null;
  totalPerPaycheck: number | null;
  change: W4RecommendedChange | null;
  capacityFlag: W4CapacityFlag;
  /** What must be entered before this employer can be planned. */
  missing: string[];
  /** Planned paychecks past their date with nothing recorded: counted nowhere. */
  awaitingRecordPaychecks: number;
  awaitingRecordGross: number;
}

export interface AnnualW4Plan {
  taxYear: number;
  employers: AnnualW4EmployerPlan[];
  /** True only when a recommendation was issued. */
  complete: boolean;
  /** Household-level reasons no recommendation is shown. */
  missingInputs: string[];
  funding: FederalFundingPlan | null;
  /** Extra withholding the year needs beyond every employer's baseline. */
  additionalNeeded: number;
  /** Baseline withholding alone is more than the payroll share of the tax. */
  baselineOverwithholding: number;
  /** Sum of recommended Step 4(c) × annual paychecks. */
  recommendedAnnualStep4c: number;
  /** Federal tax on business income left to business reserves and estimated payments. */
  businessFundedSeparately: number;
  /** Business tax assigned to payroll that a year of paychecks cannot carry. */
  businessUnfunded: number;
  fundBusinessThroughPayroll: boolean;
}

export interface AnnualW4PlanInput {
  taxYear: number;
  employers: ReadonlyArray<AnnualW4EmployerInput>;
  /** Canonical allocation and liability parts of the year's estimate; null when no estimate exists. */
  allocation: AnnualTaxAllocation | null;
  hasEstimate: boolean;
  federalIncomeTax: number;
  selfEmploymentTax: number;
  netInvestmentIncomeTax: number;
  additionalMedicareWageTax: number;
  /** Additional Medicare Tax employers withhold across the whole year (recorded + planned). */
  annualAdditionalMedicareWithheld: number;
  /** Full-year excess Social Security credit (several employers, one person). */
  annualExcessSocialSecurityCredit?: number;
  personalStateTaxGross?: number;
  businessStateTaxGross?: number;
  fundBusinessThroughPayroll: boolean;
}

function planEmployer(e: AnnualW4EmployerInput): AnnualW4EmployerPlan {
  const remainingPaychecks = Math.floor(pos(e.remainingPaychecks));
  const remainingGross = pos(e.remainingGross);
  const recordedPaychecks = Math.floor(pos(e.recordedPaychecks));
  const recordedGross = pos(e.recordedGross);
  const catchupGross = Math.min(recordedGross, pos(e.recordedCatchupGross));
  const current = resolveCurrentExtraW4(e.currentExtraW4PerPaycheck);

  const plannerYearPaychecks = Math.floor(pos(e.plannerYearPaychecks));
  const plannerYearPaycheckGross = pos(e.plannerYearPaycheckGross);
  const onboardingGross = pos(e.onboardingHistoricalGross);

  // Full-year schedule first, so the typical paycheck does not change as paychecks are recorded.
  const typicalGross = plannerYearPaychecks > 0 && plannerYearPaycheckGross > 0
    ? plannerYearPaycheckGross / plannerYearPaychecks
    : remainingPaychecks > 0 && remainingGross > 0
      ? remainingGross / remainingPaychecks
      : pos(e.recentActualGrossPerPaycheck);
  // A lump-sum year-to-date entry stands for an unknown number of paychecks.
  const catchupPaychecks = catchupGross > 0 && typicalGross > 0 ? Math.max(1, Math.round(catchupGross / typicalGross)) : 0;
  // Same for earlier-year pay still estimated from setup.
  const onboardingPaychecks = onboardingGross > 0 && typicalGross > 0 ? Math.max(1, Math.round(onboardingGross / typicalGross)) : 0;

  const annualGross = round2(recordedGross + remainingGross + onboardingGross);
  const annualPaychecks = recordedPaychecks + catchupPaychecks + onboardingPaychecks + remainingPaychecks;
  const hasIncome = annualGross > 0 || annualPaychecks > 0;

  let baselinePerPaycheck: number | null = null;
  let baselineSource: AnnualBaselineSource | null = null;
  if (plannerYearPaychecks > 0) {
    // The year's whole schedule: unchanged when a paycheck is recorded or the last one passes.
    baselinePerPaycheck = Math.max(0, pos(e.plannerYearFedWithholding) / plannerYearPaychecks - current);
    baselineSource = "planner";
  } else if (e.savedFedPerPaycheck != null && Number.isFinite(Number(e.savedFedPerPaycheck))) {
    baselinePerPaycheck = Math.max(0, num(e.savedFedPerPaycheck) - current);
    baselineSource = "settings";
  }
  // No fallback to recorded withholding: history would move the recurring amount.

  const missing: string[] = [];
  if (hasIncome) {
    if (annualGross <= 0) missing.push("anticipated annual pay");
    if (annualPaychecks <= 0) missing.push(catchupGross > 0 ? "number of paychecks in the year (only a year-to-date total is recorded)" : "pay schedule for the year");
    if (onboardingGross > 0 && onboardingPaychecks <= 0) missing.push("typical paycheck amount (needed to count paychecks earlier in the year)");
    if (baselinePerPaycheck == null) missing.push("expected federal withholding per paycheck (planned paychecks for the year or the saved employer amount; recorded paychecks are not used)");
  }

  return {
    streamId: e.streamId,
    company: e.company,
    companyId: e.companyId ?? null,
    hasIncome,
    annualGross,
    annualPaychecks,
    paycheckCountEstimated: catchupPaychecks > 0 || onboardingPaychecks > 0,
    baselinePerPaycheck: baselinePerPaycheck == null ? null : round2(baselinePerPaycheck),
    baselineSource,
    annualBaselineWithholding: baselinePerPaycheck == null ? 0 : round2(baselinePerPaycheck * annualPaychecks),
    currentStep4c: current,
    recommendedStep4c: null,
    totalPerPaycheck: null,
    change: null,
    capacityFlag: "ok",
    missing,
    awaitingRecordPaychecks: Math.floor(pos(e.awaitingRecordPaychecks)),
    awaitingRecordGross: round2(pos(e.awaitingRecordGross)),
  };
}

export function buildAnnualW4Plan(input: AnnualW4PlanInput): AnnualW4Plan {
  const employers = input.employers.map(planEmployer);
  const planned = employers.filter((e) => e.hasIncome);
  const missingInputs: string[] = [];
  if (!input.hasEstimate || !input.allocation) missingInputs.push(`A tax estimate for ${input.taxYear}`);
  if (planned.length === 0) missingInputs.push(`W-2 pay planned or recorded for ${input.taxYear}`);
  const employerIncomplete = planned.some((e) => e.missing.length > 0);

  const empty: AnnualW4Plan = {
    taxYear: input.taxYear,
    employers,
    complete: false,
    missingInputs,
    funding: null,
    additionalNeeded: 0,
    baselineOverwithholding: 0,
    recommendedAnnualStep4c: 0,
    businessFundedSeparately: 0,
    businessUnfunded: 0,
    fundBusinessThroughPayroll: input.fundBusinessThroughPayroll,
  };
  // One unknown employer would push its share onto the others, so nothing is
  // recommended until every employer with pay in the year is complete.
  if (missingInputs.length > 0 || employerIncomplete || !input.allocation) return empty;

  const rows = planned.map((e) => ({
    streamId: e.streamId,
    remainingPaychecks: e.annualPaychecks,
    remainingGross: e.annualGross,
    expectedNormalWithholding: e.annualBaselineWithholding,
  }));
  const funding = buildFederalFundingPlan({
    allocation: input.allocation,
    federalIncomeTax: input.federalIncomeTax,
    selfEmploymentTax: input.selfEmploymentTax,
    netInvestmentIncomeTax: input.netInvestmentIncomeTax,
    additionalMedicareWageTax: input.additionalMedicareWageTax,
    // Full-year view: nothing is "already paid" and nothing is "already saved".
    actualFederalWithheld: 0,
    actualAdditionalMedicareWithheld: 0,
    projectedAdditionalMedicareWithheld: input.annualAdditionalMedicareWithheld,
    actualExcessSocialSecurityCredit: 0,
    projectedExcessSocialSecurityCredit: input.annualExcessSocialSecurityCredit ?? 0,
    futureBaselineW2Withholding: rows.reduce((s, r) => s + r.expectedNormalWithholding, 0),
    futureCurrentStep4c: planned.reduce((s, e) => s + e.currentStep4c * e.annualPaychecks, 0),
    federalEstimatedPayments: 0,
    businessCashReserved: 0,
    householdCashReserved: 0,
    anticipatedFutureBusinessReserves: 0,
    personalStateTaxGross: input.personalStateTaxGross,
    businessStateTaxGross: input.businessStateTaxGross,
    fundBusinessThroughPayroll: input.fundBusinessThroughPayroll,
    payrollAdditionalCapacity: payrollWithholdingCapacity(rows, W4_PRACTICAL_WITHHOLDING_SHARE),
  });

  const targets = allocateStableW4Targets(rows, funding.payroll.requiredFutureW2Withholding);
  const byId = new Map(targets.map((t) => [t.streamId, t] as const));
  let recommendedAnnualStep4c = 0;
  const out = employers.map((e) => {
    if (!e.hasIncome) return e;
    const t = byId.get(e.streamId);
    const recommended = t?.step4cPerPaycheck ?? 0;
    recommendedAnnualStep4c += recommended * e.annualPaychecks;
    return {
      ...e,
      recommendedStep4c: recommended,
      totalPerPaycheck: round2((e.baselinePerPaycheck ?? 0) + recommended),
      change: computeW4RecommendedChange(recommended, e.currentStep4c),
      capacityFlag: t?.capacityFlag ?? "ok",
    };
  });

  return {
    taxYear: input.taxYear,
    employers: out,
    complete: true,
    missingInputs: [],
    funding,
    additionalNeeded: Math.max(0, funding.payroll.gapBeforeStep4c),
    baselineOverwithholding: funding.payroll.unavoidableBaselineOverwithholding,
    recommendedAnnualStep4c: round2(recommendedAnnualStep4c),
    businessFundedSeparately: funding.business.reserveNeed,
    businessUnfunded: funding.business.payrollElected ? funding.business.unfunded : 0,
    fundBusinessThroughPayroll: input.fundBusinessThroughPayroll,
  };
}
