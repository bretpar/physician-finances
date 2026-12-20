/**
 * Annual Financial Setup, page 5: W-4 recommendations for the staged year.
 *
 * Not a calculation of its own. The staged plan's W-2 rows (the same dated
 * paychecks every setup page shows) and the plan's full-year tax estimate are
 * handed to the W-4 Annual Planning logic (`buildAnnualW4Plan`), which splits
 * the federal tax between paychecks and business funding and divides one
 * household amount across the employers, so no employer is asked twice.
 *
 * Nothing is saved and nothing in the draft is changed from here.
 * Pure and read-only.
 */
import type { TaxEstimate } from "./taxEngine";
import type { AnnualSetupDraft } from "./annualSetup";
import type { SetupPlanSourceRow } from "./annualSetupSummary";
import { buildAllocationFromEstimate } from "./canonicalEventRecommendation";
import { buildAnnualW4Plan, type AnnualW4EmployerPlan, type AnnualW4Plan } from "./w4AnnualPlan";

const cents = (x: number) => Math.round(x * 100) / 100;
const pos = (v: unknown) => Math.max(0, Number(v) || 0);

export interface SetupW4Employer extends AnnualW4EmployerPlan {
  /** The draft source to open on page 2; null for pay recorded outside the plan. */
  sourceKey: string | null;
  taxpayer: "primary" | "spouse";
  /** Federal withholding is a Form W-4 estimate (Step 4(c) is its own field); otherwise it is one entered amount. */
  usesW4Estimate: boolean;
  /** Federal withholding each paycheck as the plan stands today (Step 4(c) included). */
  plannedPerPaycheck: number | null;
}

export type SetupW4Status = "ready" | "no_w2" | "no_estimate" | "incomplete";

export interface SetupW4Recommendations {
  taxYear: number;
  status: SetupW4Status;
  employers: SetupW4Employer[];
  /** Federal income, self-employment, net investment and Additional Medicare tax for the year. */
  projectedFederalTax: number | null;
  /** The part of that tax paychecks are meant to cover. */
  payrollShare: number | null;
  /** Federal income tax the plan's paychecks withhold across the year (Step 4(c) included). */
  plannedWithholding: number;
  /** Additional Medicare withheld by employers and the Social Security credit on the return. */
  otherPayrollCredits: number;
  /** Tax paychecks are meant to cover that the planned withholding does not; 0 when covered. */
  shortfall: number | null;
  /** Planned withholding beyond the tax paychecks are meant to cover. */
  surplus: number | null;
  fundBusinessThroughPayroll: boolean;
  /** Federal tax on business income left to reserves and estimated payments. */
  businessFundedSeparately: number;
  /** Business tax assigned to paychecks that a year of paychecks cannot carry. */
  businessUnfunded: number;
  /** Tax reserves the plan sets aside while business tax is assigned to paychecks: the same tax funded twice. */
  reservesAlsoPlanned: number;
  /** Household-level reasons no amount is shown. */
  missingInputs: string[];
  plan: AnnualW4Plan;
}

export function buildSetupW4Recommendations(input: {
  draft: Pick<AnnualSetupDraft, "targetYear" | "sources">;
  /** `buildSetupPlanView(...).sources`. */
  sources: ReadonlyArray<SetupPlanSourceRow>;
  /** The plan's full-year estimate (`setupPlanEstimate`); null while it is unknown. */
  estimate: TaxEstimate | null | undefined;
  /** Whole-year Additional Medicare withheld and excess Social Security credit, from the same estimate. */
  additionalMedicareWithheld?: number;
  excessSocialSecurityCredit?: number;
  /** The saved "fund business taxes through W-4 withholding" choice. */
  fundBusinessThroughPayroll: boolean;
}): SetupW4Recommendations {
  const { draft, estimate } = input;
  const taxYear = draft.targetYear;
  const sourceByKey = new Map(draft.sources.map((s) => [s.key, s] as const));
  const w2 = input.sources.filter((r) => r.incomeType === "w2" && (r.amounts.grossCompensation > 0 || r.regularPaycheckCount > 0));

  const plan = buildAnnualW4Plan({
    taxYear,
    // The staged year is the whole schedule: recorded paychecks are already in it at their saved amounts.
    employers: w2.map((r) => ({
      streamId: r.key,
      company: r.name,
      companyId: sourceByKey.get(r.key)?.companyId ?? null,
      remainingPaychecks: r.regularPaycheckCount,
      remainingGross: r.amounts.grossCompensation,
      expectedNormalWithholding: r.amounts.federalWithholding,
      plannerYearPaychecks: r.regularPaycheckCount,
      plannerYearPaycheckGross: r.regularPaycheckGross,
      plannerYearFedWithholding: r.amounts.federalWithholding,
      currentExtraW4PerPaycheck: pos(sourceByKey.get(r.key)?.step4cExtra),
      recordedPaychecks: 0,
      recordedGross: 0,
      recordedCatchupGross: 0,
    })),
    allocation: estimate ? buildAllocationFromEstimate(estimate) : null,
    hasEstimate: !!estimate,
    federalIncomeTax: Number(estimate?.federalTax ?? 0),
    selfEmploymentTax: Number(estimate?.seTax?.total ?? 0),
    netInvestmentIncomeTax: Number(estimate?.niit ?? 0),
    additionalMedicareWageTax: Number(estimate?.additionalMedicareWageTax ?? 0),
    annualAdditionalMedicareWithheld: pos(input.additionalMedicareWithheld),
    annualExcessSocialSecurityCredit: pos(input.excessSocialSecurityCredit),
    personalStateTaxGross: Number(estimate?.personalStateTaxGross ?? 0),
    businessStateTaxGross: Number(estimate?.businessStateTaxGross ?? 0),
    fundBusinessThroughPayroll: input.fundBusinessThroughPayroll,
  });

  const taxpayerByKey = new Map(w2.map((r) => [r.key, r.taxpayer] as const));
  const employers: SetupW4Employer[] = plan.employers.map((e) => {
    const src = sourceByKey.get(e.streamId);
    return {
      ...e,
      sourceKey: src ? src.key : null,
      taxpayer: taxpayerByKey.get(e.streamId) ?? "primary",
      usesW4Estimate: src?.fields?.federal?.mode === "auto",
      plannedPerPaycheck: e.baselinePerPaycheck == null ? null : cents(e.baselinePerPaycheck + e.currentStep4c),
    };
  });

  const f = plan.funding;
  const status: SetupW4Status = plan.complete ? "ready" : w2.length === 0 ? "no_w2" : !estimate ? "no_estimate" : "incomplete";
  const elected = input.fundBusinessThroughPayroll;
  const reserves = cents(input.sources.filter((r) => r.incomeType !== "w2").reduce((s, r) => s + pos(r.amounts.taxReserves), 0));

  return {
    taxYear,
    status,
    employers,
    projectedFederalTax: f ? f.liability.total : null,
    payrollShare: f ? f.payroll.obligation : null,
    plannedWithholding: f
      ? cents(f.payroll.futureBaselineW2Withholding + f.payroll.futureCurrentStep4c)
      : cents(w2.reduce((s, r) => s + pos(r.amounts.federalWithholding), 0)),
    otherPayrollCredits: f ? cents(f.payroll.additionalMedicareWithheld + f.payroll.excessSocialSecurityCredit) : 0,
    shortfall: f ? cents(Math.max(0, f.payroll.signedGap)) : null,
    surplus: f ? cents(Math.max(0, -f.payroll.signedGap)) : null,
    fundBusinessThroughPayroll: elected,
    businessFundedSeparately: plan.businessFundedSeparately,
    businessUnfunded: plan.businessUnfunded,
    reservesAlsoPlanned: elected && f && f.business.assignedToPayroll > 0.005 ? reserves : 0,
    missingInputs: plan.missingInputs,
    plan,
  };
}
