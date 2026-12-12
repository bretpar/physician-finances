import type { FilingStatus } from "@/lib/taxBrackets";
/**
 * Canonical per-event recommendation layer
 * ==========================================================================
 * ONE place where a user-facing "how much should this income event set aside /
 * withhold?" number is produced. Every recommendation surface (Personal Income,
 * Business Activity, the post-save RecommendationModal, incomeRecommendation
 * surface helpers) routes through this module so no screen can invent a
 * competing tax target.
 *
 * Pipeline (never reordered):
 *
 *   complete projected annual income
 *     → annual tax engine (`calculateFullEstimate`)      ← authority for tax law
 *     → canonical annual allocation (`buildAnnualTaxAllocation`)
 *     → source responsibility
 *     → THIS event's share (`computeEventTaxTarget`)
 *     → subtract coverage already credited to this event
 *     → optional prospective catch-up (clamped to the remaining liability)
 *
 * Isolation invariants preserved here:
 *   - SE tax only on self-employment bases (never W-2, never investments).
 *   - Business state tax (B&O) stays attached to the responsible business.
 *   - Personal state tax is exactly $0 when the setting is disabled, and is
 *     never applied to business profit (the engine excludes it from the
 *     personal state base).
 *   - Preferential income keeps the preferential allocation rate.
 *   - Employee FICA is never credited against the income-tax target.
 *   - Catch-up can never exceed the remaining annual liability, so quarterly
 *     acceleration redistributes the SAME obligation instead of adding a
 *     second one.
 *   - Historical events never receive catch-up (`isFutureOpportunity: false`).
 */

import { SE_INCOME_FACTOR, type TaxEstimate } from "@/lib/taxEngine";
import { isSETaxableEntity, type K1TaxTreatment } from "@/lib/k1TaxTreatment";
import { isW2FilingType, normalizeFilingType } from "@/lib/filingTypes";
import {
  buildAnnualTaxAllocation,
  computeEventTaxTarget,
  type AllocationSourceInput,
  type AllocationSourceType,
  type AnnualTaxAllocation,
  type EventTaxTarget,
} from "@/lib/taxAllocation";
import {
  getBusinessStateRateForEntry,
  getSelfEmploymentDollarBreakdown,
  getSavingsRateForIncomeBucket,
  getSelectedWithholdingProfileRate,
  type SavingsRateResult,
  type SavingsRateSettingsLike,
} from "@/lib/savingsRateSelection";

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const pos = (v: unknown) => Math.max(0, num(v));
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Synthetic source ids used by the annual allocation buckets. */
export const ALLOCATION_BUCKETS = {
  w2: "bucket:w2",
  business: "bucket:business",
  investment: "bucket:investment",
  other: "bucket:other",
} as const;

/**
 * Build the canonical annual allocation directly from an annual `TaxEstimate`.
 *
 * The buckets below exist purely to split the ALREADY-CALCULATED liability;
 * they never change any tax amount. Because the allocation rates are
 * (calculated tax ÷ combined base), bucket granularity does not affect the
 * per-event rate — only the correctness of the bases does.
 */
/**
 * Net-profit business state tax base for ONE event, attributed marginally
 * using the annual engine's own eligible gross/expense figures: the event's
 * base is how much the annual net-profit base grows when this event is added.
 * The annual estimate excludes the event being added/edited, so separately
 * recorded expenses not yet absorbed by other eligible gross reduce this
 * event once — never twice — and never beyond the event's own amount.
 */
export function netProfitBusinessStateBaseForEntry(
  estimate: TaxEstimate | null | undefined,
  entryNetBase: number,
): number {
  const annualGross = pos(estimate?.businessStateEligibleGross);
  const annualExpenses = pos(estimate?.businessStateEligibleExpenses);
  const without = Math.max(0, annualGross - annualExpenses);
  const withEntry = Math.max(0, annualGross + pos(entryNetBase) - annualExpenses);
  return Math.round((withEntry - without) * 100) / 100;
}

export function buildAllocationFromEstimate(
  estimate: TaxEstimate | null | undefined,
): AnnualTaxAllocation {
  const w2Base = pos(estimate?.w2TaxableIncomeBase ?? estimate?.w2Income);
  const businessOrdinaryBase = pos(estimate?.netBusinessProfit);
  const seBase = pos(estimate?.seIncome);
  const preferentialBase = pos(estimate?.preferentialTaxableIncome);
  const otherOrdinaryBase = Math.max(0, pos(estimate?.otherIncome) - preferentialBase);

  const sources: AllocationSourceInput[] = [
    {
      sourceId: ALLOCATION_BUCKETS.w2,
      sourceLabel: "W-2 wages",
      sourceType: "w2",
      projectedAnnualIncome: pos(estimate?.w2Income),
      allocableOrdinaryTaxBase: w2Base,
      // W-2 wages are the personal state tax base; business profit is not.
      personalStateTaxBase: w2Base,
    },
    {
      sourceId: ALLOCATION_BUCKETS.business,
      sourceLabel: "Business income",
      sourceType: "1099",
      projectedAnnualIncome: pos(estimate?.grossBusinessIncome),
      allocableOrdinaryTaxBase: businessOrdinaryBase,
      selfEmploymentBase: seBase,
      // Business state tax (B&O) belongs only to the business source.
      businessStateTaxBase: businessOrdinaryBase || pos(estimate?.grossBusinessIncome),
      personalStateTaxBase: 0,
    },
    {
      sourceId: ALLOCATION_BUCKETS.investment,
      sourceLabel: "Investments",
      sourceType: "investment",
      projectedAnnualIncome: preferentialBase,
      allocableOrdinaryTaxBase: 0,
      allocablePreferentialTaxBase: preferentialBase,
      personalStateTaxBase: preferentialBase,
    },
    {
      sourceId: ALLOCATION_BUCKETS.other,
      sourceLabel: "Other income",
      sourceType: "other",
      projectedAnnualIncome: otherOrdinaryBase,
      allocableOrdinaryTaxBase: otherOrdinaryBase,
      personalStateTaxBase: otherOrdinaryBase,
    },
  ];

  return buildAnnualTaxAllocation({ estimate, sources });
}

export type EventFundingMethod = "annual_w4" | "paycheck_target";

export interface CanonicalEventRecommendationInput {
  /** The annual estimate selected by the user's withholding method. */
  estimate: TaxEstimate | null | undefined;
  /**
   * Actual-only (YTD received) estimate. Used ONLY to label the Social
   * Security wage-limit badge as actual vs projected — never for tax dollars.
   */
  actualEstimate?: TaxEstimate | null;
  /** Pre-built allocation (optional — derived from `estimate` when omitted). */
  allocation?: AnnualTaxAllocation | null;
  taxSettings: SavingsRateSettingsLike | null | undefined;

  /** UI income type ('w2' | '1099' | 'K1' | 'paycheck' | ...). */
  incomeType: string;
  incomeBucket?: "personal" | "business";

  grossIncome: number;
  retirement401k?: number;
  /**
   * Employer-side Solo 401(k) / profit-sharing contribution for this event.
   * Reduces the FEDERAL taxable base only — never the self-employment tax base
   * (SE tax is computed on net business profit before retirement deductions).
   */
  employerRetirement401k?: number;
  preTaxDeductions?: number;
  /**
   * Deductions that reduce FEDERAL taxable income only (HSA contributions,
   * self-employed health insurance). Never reduce the SE-tax base.
   */
  federalOnlyDeductions?: number;
  /**
   * State withholding on this event. Credited only against this event's state
   * tax (personal state + business state), capped at that amount, so it can
   * never cancel federal or SE tax.
   */
  stateWithholding?: number;

  companyId?: string | null;
  applyBusinessStateTax?: boolean | null;
  includeSETaxInRecommendation?: boolean | null;
  /** Canonical K-1 treatment. Source of truth for K-1 SE-tax eligibility. */
  k1TaxTreatment?: K1TaxTreatment | null;
  isSelfEmploymentTaxable?: boolean | null;
  filingStatus?: FilingStatus | null;

  /** Preferential (LTCG / qualified dividend) portion of this event. */
  preferentialAmount?: number;

  /**
   * Coverage already credited to THIS event: federal income tax withheld +
   * state withholding when state tax is part of the target. MUST exclude
   * employee Social Security / Medicare.
   */
  creditedWithholding?: number;

  /** Prospective quarterly catch-up dollars offered for this event. */
  catchUpAmount?: number;
  /** False for historical / already-received events → catch-up is dropped. */
  isFutureOpportunity?: boolean;
  /**
   * Remaining annual tax after all counted credits. Caps the catch-up so
   * quarterly acceleration can never stack a second liability on top of the
   * event's allocated share.
   */
  annualRemainingTax?: number;

  /** W-2 funding mechanism. `annual_w4` = the W-4 card owns the deficit. */
  w2FundingMethod?: EventFundingMethod;

  /** Estimates unavailable → caller-supplied flat rate path. */
  forceFlatRatePct?: number | null;
}

export interface CanonicalEventRecommendation {
  allocation: AnnualTaxAllocation;
  target: EventTaxTarget;
  /** Tax this event is responsible for funding (before coverage/catch-up). */
  eventTaxTarget: number;
  /** Blended rate as a PERCENT of the event's taxable base (display only). */
  effectiveRatePct: number;
  /** Net taxable base for this event (gross − its pre-tax deductions). */
  netTaxableForEntry: number;
  /** Catch-up actually folded in, after future-event + liability clamping. */
  catchUpApplied: number;
  /** eventTaxTarget + catchUpApplied. */
  totalSuggestedReserve: number;
  /** Coverage credited to this event (FICA excluded by the caller). */
  creditedWithholding: number;
  /** Federal portion of `creditedWithholding`. */
  creditedFederalWithholding: number;
  /** State portion of `creditedWithholding` (capped at the event's state tax). */
  creditedStateWithholding: number;
  /** SE wage-base context for this event (null when no SE tax applies). */
  seWageBase: {
    /** True when no SE Social Security applies to this event. */
    limitReached: boolean;
    /** True when the limit depends on planned/projected W-2 wages. */
    projected: boolean;
  } | null;
  /** What we still ask the user to set aside for this event. Floored at 0. */
  recommendedWithholding: number;
  /** Signed version (negative = over-covered). */
  signedRecommendation: number;
  /** True when a W-2 deficit is delivered through the annual W-4 instead. */
  fundedByAnnualW4: boolean;
  /** Federal business tax on this event carried by W-4 withholding (election on); else 0. */
  fundedThroughPayroll: number;
  /** True when a flat rate that cannot be split into federal/state meets the
   *  payroll-funding election: no actionable reserve is produced. */
  manualReserveConflict: boolean;
  // ── Historical vs future eligibility (single centralized rule) ──────────
  /** False for events already received/completed. */
  isFutureOpportunity: boolean;
  /** This event's tax responsibility at the time (display only). */
  historicalTarget: number;
  /** Coverage credited to this historical event (display only). */
  historicalCoverage: number;
  /** Historical shortfall (target − coverage, floored at 0). Display only. */
  historicalShortfall: number;
  /** Actionable future funding ask. Always 0 for historical events. */
  recommendedFutureFunding: number;
  /** Component breakdown kept for existing tooltips / UI. */
  rateBreakdown: SavingsRateResult;
  methodLabel: string;
  basis: "flat_rate" | "canonical_allocation";
}


function resolveSourceType(incomeType: string, incomeBucket?: "personal" | "business"): AllocationSourceType {
  const raw = (incomeType ?? "").toLowerCase();
  if (raw.includes("investment") || raw.includes("dividend") || raw.includes("capital")) {
    return "investment";
  }
  const filing = normalizeFilingType(incomeType);
  if (isW2FilingType(filing) || incomeBucket === "personal") return "w2";
  if (filing === "scorp_w2") return "scorp_w2";
  if (raw.includes("k1")) return "k1";
  return "1099";
}

function isSETaxable(input: CanonicalEventRecommendationInput): boolean {
  if (input.isSelfEmploymentTaxable != null) return !!input.isSelfEmploymentTaxable;
  const raw = (input.incomeType ?? "").toLowerCase();
  const filing = raw.includes("k1") ? "k1_partnership" : normalizeFilingType(input.incomeType);
  return isSETaxableEntity({
    filingType: filing,
    k1TaxTreatment: input.k1TaxTreatment,
    includeSETaxInRecommendation: input.includeSETaxInRecommendation,
  });
}

/**
 * The single canonical per-event recommendation.
 */
export function computeCanonicalEventRecommendation(
  input: CanonicalEventRecommendationInput,
): CanonicalEventRecommendation | null {
  const gross = pos(input.grossIncome);
  if (gross <= 0) return null;

  const allocation = input.allocation ?? buildAllocationFromEstimate(input.estimate);
  const sourceType = resolveSourceType(input.incomeType, input.incomeBucket);
  const isW2 = sourceType === "w2" || sourceType === "scorp_w2";
  const bucket = input.incomeBucket ?? (isW2 ? "personal" : "business");

  const netTaxableForEntry = Math.max(
    0,
    gross - pos(input.retirement401k) - pos(input.preTaxDeductions) - pos(input.federalOnlyDeductions),
  );
  // Self-employment tax base: Solo 401(k) contributions (employee OR employer)
  // never reduce Schedule C profit / the SE base — matches the annual engine.
  const entrySeOwnBase = Math.max(0, gross - pos(input.preTaxDeductions));
  // Separately recorded SE-eligible operating expenses not yet absorbed by
  // other SE income (annual signed net SE < 0) reduce THIS event's marginal
  // SE base once — same marginal attribution as the business state tax.
  const priorSeNet = num(input.estimate?.seNetIncomeSigned);
  const seBaseForEntry =
    priorSeNet < 0 ? Math.max(0, priorSeNet + entrySeOwnBase) : entrySeOwnBase;
  // Employer Solo 401(k) money reduces federal taxable income but NOT the SE
  // tax base, so it is applied only to the federal / ordinary base below.
  const federalTaxableForEntry = Math.max(
    0,
    netTaxableForEntry - (isW2 ? 0 : pos(input.employerRetirement401k)),
  );
  const preferentialAmount = Math.min(pos(input.preferentialAmount), federalTaxableForEntry);
  const ordinaryTaxBase = Math.max(0, federalTaxableForEntry - preferentialAmount);

  const settings = input.taxSettings ?? {};
  const profile = getSelectedWithholdingProfileRate({
    taxSettings: settings,
    actualEstimate: input.estimate,
    currentPaceEstimate: input.estimate,
    forecastEstimate: input.estimate,
  });

  // Legacy component breakdown is still used by tooltips and the SE wage-base
  // explainer. It is DISPLAY metadata only — never the recommendation.
  const rateBreakdown = getSavingsRateForIncomeBucket({
    incomeBucket: bucket,
    incomeType: input.incomeType,
    taxSettings: settings,
    actualEstimate: input.estimate,
    currentPaceEstimate: input.estimate,
    forecastEstimate: input.estimate,
    companyId: input.companyId,
    applyBusinessStateTax: input.applyBusinessStateTax,
    includeSETaxInRecommendation: input.includeSETaxInRecommendation,
    k1TaxTreatment: input.k1TaxTreatment,
    isSelfEmploymentTaxable: input.isSelfEmploymentTaxable,
    filingStatus: input.filingStatus ?? undefined,
    entryGrossAmount: seBaseForEntry,
  });

  const flatRatePct =
    input.forceFlatRatePct != null
      ? Math.max(0, input.forceFlatRatePct)
      : profile.methodUsed === "flat_estimate"
        ? rateBreakdown.rate
        : null;

  let target: EventTaxTarget;
  let seWageBase: CanonicalEventRecommendation["seWageBase"] = null;
  let basis: CanonicalEventRecommendation["basis"];

  if (flatRatePct != null) {
    // Explicit user-chosen flat rate. Not a competing model of the tax law —
    // it is the user overriding the rate. Still funnelled through the same
    // event-target shape so downstream code has one contract.
    const totalFlat = round2(netTaxableForEntry * (flatRatePct / 100));
    target = {
      federalIncomeTax: totalFlat,
      personalStateTax: 0,
      selfEmploymentTax: 0,
      businessStateTax: 0,
      investmentTax: 0,
      total: totalFlat,
      effectiveRatePct: flatRatePct,
    };
    basis = "flat_rate";
  } else {
    const seApplies = !isW2 && sourceType !== "investment" && isSETaxable(input);
    const seDollars = seApplies
      ? getSelfEmploymentDollarBreakdown({
          incomeBucket: "business",
          incomeType: input.incomeType,
          taxSettings: settings,
          actualEstimate: input.estimate,
          currentPaceEstimate: input.estimate,
          forecastEstimate: input.estimate,
          companyId: input.companyId,
          applyBusinessStateTax: input.applyBusinessStateTax,
          includeSETaxInRecommendation: input.includeSETaxInRecommendation,
    k1TaxTreatment: input.k1TaxTreatment,
          isSelfEmploymentTaxable: input.isSelfEmploymentTaxable,
          filingStatus: input.filingStatus ?? undefined,
          entryGrossAmount: seBaseForEntry,
        })
      : null;
    if (seDollars) {
      const d = seDollars.wageBaseDetail;
      const limitReached = seDollars.socialSecurity <= 0 && d.entrySeBase > 0;
      // Badge status only (never the tax): actual earnings = actual SS-taxable
      // W-2 wages + actual net SE × 92.35%. Planned W-2 and projected SE only
      // decide whether the limit is "projected".
      let actualW2: number;
      let actualSeBase: number;
      if (input.actualEstimate) {
        actualW2 = pos(input.actualEstimate.seTax?.w2SsWagesUsed ?? input.actualEstimate.w2Income);
        actualSeBase = pos(input.actualEstimate.seTax?.netSEIncome ?? input.actualEstimate.seIncome) * SE_INCOME_FACTOR;
      } else {
        actualW2 = Math.max(0, d.w2WagesCounted - pos(input.estimate?.seTax?.plannedW2SsWagesUsed));
        actualSeBase = d.priorSeBaseCounted;
      }
      const actualRemaining = d.ssWageBase - actualW2 - actualSeBase;
      seWageBase = { limitReached, projected: limitReached && actualRemaining > 0 };
    }
    const businessStateRate =
      isW2 || sourceType === "investment"
        ? 0
        : getBusinessStateRateForEntry(settings, {
            companyId: input.companyId,
            applyBusinessStateTax: input.applyBusinessStateTax,
          }) / 100;

    target = computeEventTaxTarget({
      allocation,
      sourceType,
      ordinaryTaxBase,
      preferentialTaxBase: preferentialAmount,
      // Personal state tax never attaches to business profit — the annual
      // engine excludes it from the personal state base.
      personalStateTaxBase: isW2 || sourceType === "investment" ? ordinaryTaxBase : 0,
      selfEmploymentBase: seApplies ? seBaseForEntry : 0,
      selfEmploymentComponents: seDollars,
      businessStateTaxRate: businessStateRate,
      // Business state tax follows its OWN configured base (same as the annual
      // engine): gross receipts, or gross less business deductions. Retirement,
      // HSA and other federal-only deductions never reduce it.
      businessStateTaxBase:
        (settings as SavingsRateSettingsLike).businessStateTaxBase === "gross"
          ? gross
          : netProfitBusinessStateBaseForEntry(input.estimate, entrySeOwnBase),
    });
    basis = "canonical_allocation";
  }

  const eventTaxTarget = round2(target.total);

  // ── Catch-up: redistribution of the SAME remaining obligation ───────────
  const fundedByAnnualW4 = isW2 && input.w2FundingMethod === "annual_w4";
  const isFuture = input.isFutureOpportunity !== false;
  let catchUpApplied = isFuture && !fundedByAnnualW4 ? pos(input.catchUpAmount) : 0;
  if (input.annualRemainingTax != null) {
    catchUpApplied = Math.min(catchUpApplied, pos(input.annualRemainingTax));
  }
  catchUpApplied = round2(catchUpApplied);

  const creditedFederalWithholding = round2(pos(input.creditedWithholding));
  const eventStateTax = round2(num(target.personalStateTax) + num(target.businessStateTax));
  const creditedStateWithholding =
    basis === "flat_rate" ? 0 : round2(Math.min(pos(input.stateWithholding), eventStateTax));
  const creditedWithholding = round2(creditedFederalWithholding + creditedStateWithholding);
  let totalSuggestedReserve = round2(eventTaxTarget + catchUpApplied);
  // Annual-W-4 method: the W-4 card funds this source's deficit through Step
  // 4(c) withholding, so the paycheck surface must NOT also ask for savings.
  // Election "fund business taxes through W-4 withholding": the federal part
  // of a business event (income tax share + SE tax) is carried by the payroll
  // target, so the reserve ask must not request it again. State business tax
  // stays with the reserve.
  // Manual rate: the saved rate is the user's FEDERAL rate; self-employment tax
  // and business state tax are added to it as separate known components, so
  // the state part is kept and everything else is the federal part that
  // payroll already carries. The saved rate itself is never changed. A flat
  // rate with no component breakdown (`forceFlatRatePct`) cannot be split: it
  // is reported as a conflict and produces no actionable reserve.
  const payrollElected =
    (settings as SavingsRateSettingsLike).fundBusinessTaxThroughPayroll === true &&
    !isW2 && sourceType !== "investment";
  let fundedThroughPayroll = 0;
  let manualReserveConflict = false;
  if (payrollElected && basis === "canonical_allocation") {
    fundedThroughPayroll = Math.max(0, round2(num(target.federalIncomeTax) + num(target.selfEmploymentTax) - creditedFederalWithholding));
  } else if (payrollElected && input.forceFlatRatePct == null) {
    const statePct = pos(rateBreakdown.components.businessState) + pos(rateBreakdown.components.personalState);
    const stateDollars = Math.min(eventTaxTarget, round2(netTaxableForEntry * (statePct / 100)));
    fundedThroughPayroll = Math.max(0, round2(eventTaxTarget - stateDollars - creditedFederalWithholding));
  } else if (payrollElected) {
    manualReserveConflict = true;
  }
  // The quarterly catch-up is a share of the household shortfall. Under the
  // payroll election its federal part is already recovered by the W-4 ask
  // (annual remaining federal tax ÷ remaining paychecks), so a business event
  // keeps only the state share of the catch-up — $0 with no state tax.
  if (payrollElected && !manualReserveConflict && catchUpApplied > 0) {
    const stateDollars = Math.max(0, round2(eventTaxTarget - fundedThroughPayroll - creditedFederalWithholding));
    const stateShare = eventTaxTarget > 0 ? Math.min(1, stateDollars / eventTaxTarget) : 0;
    catchUpApplied = round2(catchUpApplied * stateShare);
    totalSuggestedReserve = round2(eventTaxTarget + catchUpApplied);
  }
  const signedRecommendation = fundedByAnnualW4
    ? 0
    : round2(totalSuggestedReserve - creditedWithholding - fundedThroughPayroll);

  // Historical events are history: they keep their target/coverage for
  // display but NEVER receive an actionable future funding ask. The part
  // funded through payroll is not a reserve shortfall on any event.
  const historicalShortfall = Math.max(0, round2(eventTaxTarget - creditedWithholding - fundedThroughPayroll));
  const recommendedFutureFunding = isFuture && !manualReserveConflict ? Math.max(0, signedRecommendation) : 0;

  return {
    allocation,
    target,
    eventTaxTarget,
    effectiveRatePct:
      netTaxableForEntry > 0 ? round2((eventTaxTarget / netTaxableForEntry) * 100) : 0,
    netTaxableForEntry: round2(netTaxableForEntry),
    catchUpApplied,
    totalSuggestedReserve,
    creditedWithholding,
    creditedFederalWithholding,
    creditedStateWithholding,
    seWageBase,
    recommendedWithholding: recommendedFutureFunding,
    signedRecommendation,
    fundedByAnnualW4,
    fundedThroughPayroll,
    manualReserveConflict,
    isFutureOpportunity: isFuture,
    historicalTarget: eventTaxTarget,
    historicalCoverage: creditedWithholding,
    historicalShortfall,
    recommendedFutureFunding,

    rateBreakdown: {
      ...rateBreakdown,
      // Report the rate the recommendation actually used.
      rate: flatRatePct != null ? flatRatePct : round2(target.effectiveRatePct),
    },
    methodLabel: profile.label,
    basis,
  };
}

/**
 * Canonical set-aside RATE (percent) for an income bucket.
 *
 * Replaces the legacy blended `getSavingsRateForIncomeBucket().rate` on
 * display surfaces (Dashboard, Tax Overview, the W-4 card's future business
 * reserve) so every screen quotes the same allocation the per-event
 * recommendation uses. Derived by running the canonical event pipeline on a
 * reference amount — never an independent formula.
 */
export function getCanonicalBucketRatePct(input: {
  estimate: TaxEstimate | null | undefined;
  taxSettings: SavingsRateSettingsLike | null | undefined;
  bucket: "personal" | "business";
  incomeType?: string;
  companyId?: string | null;
  applyBusinessStateTax?: boolean | null;
  includeSETaxInRecommendation?: boolean | null;
  filingStatus?: FilingStatus | null;
  /** Reference amount used to resolve wage-base-sensitive SE rates. */
  referenceAmount?: number;
}): number {
  const reference = pos(input.referenceAmount) || 10000;
  const rec = computeCanonicalEventRecommendation({
    estimate: input.estimate,
    taxSettings: input.taxSettings,
    incomeType: input.incomeType ?? (input.bucket === "personal" ? "w2" : "1099"),
    incomeBucket: input.bucket,
    grossIncome: reference,
    companyId: input.companyId,
    applyBusinessStateTax: input.applyBusinessStateTax,
    includeSETaxInRecommendation: input.includeSETaxInRecommendation ?? true,
    filingStatus: input.filingStatus ?? undefined,
    creditedWithholding: 0,
    catchUpAmount: 0,
    // A bucket rate is a pure rate — no W-4 funding gate, no catch-up.
    w2FundingMethod: "paycheck_target",
  });
  return rec ? round2(rec.effectiveRatePct) : 0;
}

/**
 * Canonical ORDINARY coverage a future Planner occurrence is expected to carry
 * (its normal reserve + applicable credited withholding, each once), with
 * quarterly catch-up disabled so this can feed catch-up without recursion.
 */
export function computeFutureOccurrenceOrdinaryCoverage(input: {
  estimate: TaxEstimate | null | undefined;
  taxSettings: SavingsRateSettingsLike | null | undefined;
  occurrence: {
    grossAmount: number;
    streamCompanyType?: string | null;
    streamSourceId?: string | null;
    retirement401k?: number;
    employerRetirementContribution?: number;
    preTaxDeductions?: number;
    taxesWithheld?: number;
    federalWithholding?: number;
    stateWithholding?: number;
    ssWithholding?: number;
    medicareWithholding?: number;
  };
  stateTaxIncludedInTarget: boolean;
  w2FundingMethod?: EventFundingMethod;
  filingStatus?: FilingStatus | null;
}): number {
  const o = input.occurrence;
  const incomeType = o.streamCompanyType || "w2";
  const isW2 = isW2FilingType(normalizeFilingType(incomeType));
  const fed = pos(o.federalWithholding);
  const fica = pos(o.ssWithholding) + pos(o.medicareWithholding);
  // Same precedence as getFederalIncomeTaxWithheld: FICA never credited.
  const creditedFederal = fica > 0 || fed > 0 ? fed : pos(o.taxesWithheld);
  const state = input.stateTaxIncludedInTarget ? pos(o.stateWithholding) : 0;
  const rec = computeCanonicalEventRecommendation({
    estimate: input.estimate,
    taxSettings: input.taxSettings,
    incomeType,
    incomeBucket: isW2 ? "personal" : "business",
    grossIncome: pos(o.grossAmount),
    retirement401k: o.retirement401k,
    employerRetirement401k: isW2 ? 0 : o.employerRetirementContribution,
    preTaxDeductions: o.preTaxDeductions,
    stateWithholding: state,
    companyId: o.streamSourceId ?? null,
    filingStatus: input.filingStatus ?? undefined,
    creditedWithholding: creditedFederal,
    catchUpAmount: 0,
    isFutureOpportunity: true,
    w2FundingMethod: input.w2FundingMethod ?? "annual_w4",
  });
  if (!rec) return 0;
  const reserve = rec.fundedByAnnualW4 ? 0 : pos(rec.recommendedWithholding);
  return round2(pos(rec.creditedWithholding) + reserve);
}
