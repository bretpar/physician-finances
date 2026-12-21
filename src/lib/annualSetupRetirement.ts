/**
 * Annual Financial Setup, page 3: the year's retirement contributions of a
 * staged draft against each person's annual limits. Pure and read-only.
 *
 * The shared employee limit (401(k), 403(b), Solo 401(k) and unclassified
 * money) comes from the same payroll reconciliation the Planner uses; a
 * governmental 457(b) has its own separate limit and is totalled apart with
 * the shared `splitEmployeeDeferral` classification. Nothing is capped: an
 * election above a limit is reported as anticipated excess.
 */
import type { ProjectedPaycheck } from "@/hooks/useProjectedIncome";
import type { AnnualFinancialPreview } from "./annualFinancialPreview";
import { recommendDeferralAdjustments, type DeferralAdjustmentRecommendation, type Taxpayer } from "./annualPayrollTax";
import type { AnnualSetupDraft, StagedAnnualSetup } from "./annualSetup";
import type { DeferralByTaxpayer } from "./employeeDeferralExclusion";
import { normalizeFilingType } from "./filingTypes";
import { mandatoryPensionPreTax, mandatoryPensionTotal, readPayrollDetail, retirementCashSplit, splitEmployeeDeferral } from "./payrollDetail";

const cents = (x: number) => Math.round(x * 100) / 100;
const n = (v: unknown) => Math.max(0, Number(v) || 0);

export interface RetirementLimitBucket {
  /** Infinity when the year's limits are not published. */
  limit: number;
  projected: number;
  remaining: number;
  /** Projected contributions above the limit if no election changes. */
  excess: number;
}

export interface SetupRetirementPerson {
  taxpayer: Taxpayer;
  /** 401(k), 403(b), Solo 401(k) and unclassified employee money: one shared limit. */
  shared: RetirementLimitBucket;
  /** Governmental 457(b): its own limit, never mixed with the shared one. */
  governmental457: RetirementLimitBucket;
  /** Part of the two totals above that is Roth (never reduces taxable income). */
  roth: number;
  employerContributions: number;
}

export interface SetupRetirementSourceYear {
  paychecks: number;
  employee: number;
  employer: number;
  /** Mandatory employee retirement / pension contributions: never an elective deferral, in no limit above. */
  mandatory: number;
  /** Part of `mandatory` that is pre-tax (lowers federal taxable wages only). */
  mandatoryPreTax: number;
  /** Employer pension funding (informational). */
  employerPension: number;
  /** Part of `employee` + `employer` paid separately after the deposit, outside regular payroll. */
  outsidePayroll: number;
}

export interface SetupRetirementSummary {
  people: SetupRetirementPerson[];
  bySource: Record<string, SetupRetirementSourceYear>;
  /** Existing over-limit suggestions, with the draft sources each employer line maps to. */
  recommendations: Array<DeferralAdjustmentRecommendation & { sourceKeysByEmployer: Record<string, string[]> }>;
}

const bucket = (limit: number, projected: number): RetirementLimitBucket => ({
  limit,
  projected: cents(projected),
  remaining: Number.isFinite(limit) ? cents(Math.max(0, limit - projected)) : 0,
  excess: Number.isFinite(limit) ? cents(Math.max(0, projected - limit)) : 0,
});

export function buildSetupRetirementSummary(input: {
  draft: AnnualSetupDraft;
  staged: StagedAnnualSetup;
  /** The staged year's Planner occurrences (`generateYearScopedProjectedPaychecks`). */
  paychecks: ReadonlyArray<ProjectedPaycheck>;
  preview: AnnualFinancialPreview;
  /** Recorded income, for 457(b) money already recorded in the target year. */
  incomeEntries?: ReadonlyArray<Record<string, any>>;
  sharedLimit: DeferralByTaxpayer;
  governmental457Limit: DeferralByTaxpayer;
  /** Earliest date a suggested change may start. */
  effectiveFrom?: string;
}): SetupRetirementSummary {
  const { draft, staged, preview } = input;
  const yearPrefix = `${draft.targetYear}-`;
  const sourceByStream = new Map<string, string>();
  for (const s of draft.sources) for (const id of staged.streamIdsBySource[s.key] ?? []) sourceByStream.set(id, s.key);
  const sourceByKey = new Map(draft.sources.map((s) => [s.key, s] as const));

  const companyKeyByStream = new Map<string, string>();
  const businessStream = new Set<string>();
  for (const row of preview.paychecks) {
    companyKeyByStream.set(row.streamId, `${row.kind}:${row.companyKey}`);
    if (row.kind !== "w2") businessStream.add(row.streamId);
  }
  const taxpayerByCompany = new Map<string, Taxpayer>(preview.companies.map((c) => [`${c.kind}:${c.companyKey}`, c.taxpayer]));
  const taxpayerOf = (streamId: string): Taxpayer => {
    const viaPreview = taxpayerByCompany.get(companyKeyByStream.get(streamId) ?? "");
    if (viaPreview) return viaPreview;
    return sourceByKey.get(sourceByStream.get(streamId) ?? "")?.taxpayer === "spouse" ? "spouse" : "primary";
  };

  const zero = () => ({ primary: 0, spouse: 0 }) as Record<Taxpayer, number>;
  const sharedOutsidePayroll = zero(); // Solo 401(k) and other business-paycheck deferrals
  const gov457 = zero();
  const roth = zero();
  const employerBusiness = zero();
  const bySource: Record<string, SetupRetirementSourceYear> = {};

  for (const p of input.paychecks) {
    if (p.matchStatus !== "active" || p.isSkipped || !p.date.startsWith(yearPrefix)) continue;
    const who = taxpayerOf(p.streamId);
    const split = splitEmployeeDeferral(p.retirement401k, p.payrollDetail);
    gov457[who] += split.gov457Traditional + split.gov457Roth;
    roth[who] += split.sharedRoth + split.gov457Roth;
    if (businessStream.has(p.streamId)) {
      sharedOutsidePayroll[who] += split.sharedTraditional + split.sharedRoth;
      employerBusiness[who] += n(p.employerRetirementContribution);
    }
    const key = sourceByStream.get(p.streamId);
    if (key) {
      const row = (bySource[key] ??= { paychecks: 0, employee: 0, employer: 0, mandatory: 0, mandatoryPreTax: 0, employerPension: 0, outsidePayroll: 0 });
      row.paychecks += 1;
      row.employee = cents(row.employee + n(p.retirement401k));
      row.employer = cents(row.employer + n(p.employerRetirementContribution));
      // Read from the same staged occurrence as the amounts above, so each is counted once.
      row.mandatory = cents(row.mandatory + mandatoryPensionTotal(p.payrollDetail));
      row.mandatoryPreTax = cents(row.mandatoryPreTax + mandatoryPensionPreTax(p.payrollDetail));
      row.employerPension = cents(row.employerPension + n(p.payrollDetail?.employerDb));
      row.outsidePayroll = cents(row.outsidePayroll + retirementCashSplit({
        employee: p.retirement401k, employer: p.employerRetirementContribution, funding: p.payrollDetail?.fund,
      }).afterDeposit);
    }
  }
  // 457(b) money already recorded in the target year (the shared-limit side is in the reconciliation).
  for (const e of input.incomeEntries ?? []) {
    if (!String(e.income_date || "").startsWith(yearPrefix) || e.is_actual === false || e.source_bucket === "business") continue;
    const filing = normalizeFilingType(e.income_type);
    if (filing !== "w2" && filing !== "scorp_w2") continue;
    const split = splitEmployeeDeferral(e.retirement_401k, readPayrollDetail(e.notes));
    const who: Taxpayer = e.ui_income_subtype === "w2_partner" ? "spouse" : "primary";
    gov457[who] += split.gov457Traditional + split.gov457Roth;
  }

  const people: SetupRetirementPerson[] = [];
  for (const who of ["primary", "spouse"] as Taxpayer[]) {
    const t = preview.payrollTax.taxpayers.find((x) => x.taxpayer === who);
    const sharedProjected = n(t?.employeeDeferrals) + sharedOutsidePayroll[who];
    const employer = n(t?.employerContributions) + employerBusiness[who];
    if (sharedProjected + gov457[who] + employer <= 0) continue;
    people.push({
      taxpayer: who,
      shared: bucket(input.sharedLimit[who], sharedProjected),
      governmental457: bucket(input.governmental457Limit[who], gov457[who]),
      roth: cents(roth[who]),
      employerContributions: cents(employer),
    });
  }

  const streamsByEmployer = new Map<string, Set<string>>();
  for (const row of preview.paychecks) {
    if (row.kind !== "w2") continue;
    const key = sourceByStream.get(row.streamId);
    if (!key) continue;
    streamsByEmployer.set(row.companyKey, (streamsByEmployer.get(row.companyKey) ?? new Set()).add(key));
  }
  const recommendations = recommendDeferralAdjustments(preview.payrollTax, { effectiveFrom: input.effectiveFrom }).map((r) => ({
    ...r,
    sourceKeysByEmployer: Object.fromEntries(r.employers.map((e) => [e.employerKey, [...(streamsByEmployer.get(e.employerKey) ?? [])]])),
  }));
  return { people, bySource, recommendations };
}
