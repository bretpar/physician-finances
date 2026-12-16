/**
 * Source-level funding plan
 * ==========================================================================
 * The canonical annual allocation (src/lib/taxAllocation.ts) answers
 * "how much of the annual liability does each source OWE?".
 *
 * This module answers the next question:
 *   "how much of that owed amount is each source still responsible for
 *    FUNDING, after the coverage that legitimately belongs to it?"
 *
 * Why this exists
 * ---------------
 * The W-4 card used to compute its gap as a HOUSEHOLD residual:
 *
 *   gap = annual liability
 *       − all withholding − all savings − all estimated payments
 *       − (future business gross × a business rate)
 *
 * Any business responsibility that the business-rate term under-estimated
 * silently spilled into W-2 withholding, producing a W-4 ask many times larger
 * than the W-2 source's real deficit. Source funding must be computed per
 * source, from the canonical allocation, never as a leftover.
 *
 * Invariants (enforced by tests):
 *   I1. w2.allocated + nonW2.allocated + unallocatedTax = annual liability.
 *   I2. Each source's remaining need = its allocated responsibility − only the
 *       coverage attributed to it. No cross-source spill.
 *   I3. Household-level money (estimated payments, generic tax savings) is
 *       credited EXACTLY once: sum of source credits === amount counted.
 *   I4. Household reconciliation still holds:
 *       total coverage + total remaining need ≈ annual liability.
 */

import type { AnnualTaxAllocation } from "@/lib/taxAllocation";
import { ALLOCATION_BUCKETS } from "@/lib/canonicalEventRecommendation";

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const pos = (v: unknown) => Math.max(0, num(v));
const round2 = (n: number) => Math.round(n * 100) / 100;

export type FundingSourceKey = "w2" | "nonW2";

export interface SourceFunding {
  key: FundingSourceKey;
  label: string;
  /** Canonical allocated annual tax responsibility for this source. */
  allocatedResponsibility: number;
  /** Coverage that belongs to this source alone (withholding, own reserves). */
  directCoverage: number;
  /** Share of household estimated payments credited here. */
  estimatedPaymentCredit: number;
  /** Share of household generic tax savings credited here. */
  savingsCredit: number;
  /** directCoverage + estimatedPaymentCredit + savingsCredit. */
  totalCoverage: number;
  /** Still unfunded. Floored at 0 — this is what we may ask the user for. */
  remainingNeed: number;
  /** Signed (negative = over-funded). */
  signedNeed: number;
}

export interface SourceFundingPlan {
  annualLiability: number;
  w2: SourceFunding;
  nonW2: SourceFunding;
  /** Liability no bucket could carry (rounding / unmapped). Reported, never hidden. */
  unallocatedTax: number;
  /** Household estimated payments actually credited across the sources. */
  estimatedPaymentsCredited: number;
  /** Estimated payments beyond the uncovered responsibility (over-payment). */
  estimatedPaymentsUnapplied: number;
  savingsCredited: number;
  savingsUnapplied: number;
  totalCoverage: number;
  totalRemainingNeed: number;
  /** annualLiability − (totalCoverage + totalRemainingNeed). ~0 by construction. */
  householdReconciliationDifference: number;
}

export interface SourceFundingPlanInput {
  allocation: AnnualTaxAllocation;

  /** W-2 federal + state INCOME tax withheld YTD. Never FICA. */
  w2ActualWithheldYtd: number;
  /** Baseline withholding expected from remaining W-2 paychecks (no W-4 change). */
  w2ExpectedFutureBaselineWithholding: number;
  /** Reserves already set aside specifically against W-2 income. */
  w2ReservesSaved?: number;

  /** Taxes already PAID that are attributable to business/1099 income. */
  nonW2ActualPaidYtd?: number;
  /** Reserves already set aside specifically against business/1099 income. */
  nonW2ReservesSaved?: number;

  /** Household estimated tax payments made YTD (not source-attributed). */
  estimatedPaymentsMade?: number;
  /** Household "tax savings set aside" not attributable to one source. */
  householdSavingsSetAside?: number;
}

/**
 * Split `total` across `weights` pro-rata, capped at the sum of weights, so the
 * credit is used exactly once and never exceeds what is uncovered.
 */
function creditProRata(total: number, weights: number[]): { parts: number[]; used: number; unapplied: number } {
  const parts = weights.map(() => 0);
  const amount = pos(total);
  const capacity = weights.reduce((a, w) => a + pos(w), 0);
  if (amount <= 0 || capacity <= 0) {
    return { parts, used: 0, unapplied: round2(amount) };
  }
  const applied = Math.min(amount, capacity);
  let running = 0;
  let largest = 0;
  for (let i = 0; i < weights.length; i += 1) {
    if (pos(weights[i]) > pos(weights[largest])) largest = i;
  }
  for (let i = 0; i < weights.length; i += 1) {
    const w = pos(weights[i]);
    if (w <= 0) continue;
    parts[i] = round2((applied * w) / capacity);
    running = round2(running + parts[i]);
  }
  const residual = round2(applied - running);
  if (residual !== 0) parts[largest] = round2(parts[largest] + residual);
  return { parts, used: round2(applied), unapplied: round2(amount - applied) };
}

function bucketResponsibility(allocation: AnnualTaxAllocation, ids: string[]): number {
  return round2(
    (allocation?.sources ?? [])
      .filter((s) => ids.includes(s.sourceId))
      .reduce((a, s) => a + pos(s.totalAllocatedTaxResponsibility), 0),
  );
}

/**
 * Build the source funding plan. The ONLY supported way to derive a W-4 ask or
 * a business reserve plan.
 */
export function buildSourceFundingPlan(input: SourceFundingPlanInput): SourceFundingPlan {
  const allocation = input.allocation;
  const annualLiability = round2(pos(allocation?.projectedTaxLiability));

  const w2Allocated = bucketResponsibility(allocation, [ALLOCATION_BUCKETS.w2]);
  const nonW2Allocated = bucketResponsibility(allocation, [
    ALLOCATION_BUCKETS.business,
    ALLOCATION_BUCKETS.investment,
    ALLOCATION_BUCKETS.other,
  ]);
  const unallocatedTax = round2(annualLiability - w2Allocated - nonW2Allocated);

  const w2Direct = round2(
    pos(input.w2ActualWithheldYtd) +
      pos(input.w2ExpectedFutureBaselineWithholding) +
      pos(input.w2ReservesSaved),
  );
  const nonW2Direct = round2(pos(input.nonW2ActualPaidYtd) + pos(input.nonW2ReservesSaved));

  // Uncovered responsibility AFTER source-specific coverage. Household money is
  // then credited proportionally to what is still uncovered — a single,
  // predictable policy applied once.
  const uncovered = [Math.max(0, w2Allocated - w2Direct), Math.max(0, nonW2Allocated - nonW2Direct)];

  const est = creditProRata(input.estimatedPaymentsMade ?? 0, uncovered);
  const afterEst = [
    Math.max(0, uncovered[0] - est.parts[0]),
    Math.max(0, uncovered[1] - est.parts[1]),
  ];
  const sav = creditProRata(input.householdSavingsSetAside ?? 0, afterEst);

  const build = (
    key: FundingSourceKey,
    label: string,
    allocated: number,
    direct: number,
    idx: number,
  ): SourceFunding => {
    const estimatedPaymentCredit = est.parts[idx];
    const savingsCredit = sav.parts[idx];
    const totalCoverage = round2(direct + estimatedPaymentCredit + savingsCredit);
    const signedNeed = round2(allocated - totalCoverage);
    return {
      key,
      label,
      allocatedResponsibility: allocated,
      directCoverage: direct,
      estimatedPaymentCredit,
      savingsCredit,
      totalCoverage,
      remainingNeed: Math.max(0, signedNeed),
      signedNeed,
    };
  };

  const w2 = build("w2", "W-2 wages", w2Allocated, w2Direct, 0);
  const nonW2 = build("nonW2", "Business & other income", nonW2Allocated, nonW2Direct, 1);

  const totalCoverage = round2(w2.totalCoverage + nonW2.totalCoverage);
  const totalRemainingNeed = round2(w2.remainingNeed + nonW2.remainingNeed);
  // Over-funding on one source shows up as a negative signed need; the
  // household difference reports it rather than moving it to the other source.
  const householdReconciliationDifference = round2(
    annualLiability - (totalCoverage + totalRemainingNeed),
  );

  return {
    annualLiability,
    w2,
    nonW2,
    unallocatedTax,
    estimatedPaymentsCredited: est.used,
    estimatedPaymentsUnapplied: est.unapplied,
    savingsCredited: sav.used,
    savingsUnapplied: sav.unapplied,
    totalCoverage,
    totalRemainingNeed,
    householdReconciliationDifference,
  };
}

/**
 * Per-paycheck Step 4(c) additional withholding needed to close ONLY the W-2
 * source deficit, spread across eligible remaining W-2 paychecks.
 */
export function w2AdditionalWithholdingPerPaycheck(
  plan: SourceFundingPlan,
  remainingPaychecks: number,
): number {
  const n = Math.max(0, Math.floor(num(remainingPaychecks)));
  if (n <= 0) return 0;
  return round2(plan.w2.remainingNeed / n);
}

// ──────────────────────────────────────────────────────────────────────────
// FEDERAL funding plan — the only supported input for a W-4 recommendation.
// ──────────────────────────────────────────────────────────────────────────
//
// The household plan above mixes federal and state money. A Form W-4 only
// moves FEDERAL income-tax withholding, so the W-4 ask is built from federal
// liabilities and federal credits alone, split into two funding channels:
//
//   payroll  — W-2 wages + income with no funding mechanism of its own
//              (investments / other income; Form W-4 Step 4(a) territory)
//   business — business profit: its share of federal income tax + all
//              self-employment tax, funded by business reserves and
//              estimated payments
//
// Rules (enforced by tests):
//   F1. payroll + business obligations = total federal liability.
//   F2. Unfunded business tax NEVER moves into the payroll target unless the
//       user elected `fundBusinessThroughPayroll`.
//   F3. With the election on, the business reserve need is 0 — the same
//       obligation is never requested twice.
//   F4. Cash reserves and anticipated reserves are projected FUNDING. They
//       are never part of actual payments.
//   F5. State liability, state withholding and non-federal estimated
//       payments never enter this plan.

export interface FederalFundingPlanInput {
  /** Canonical allocation built from the same annual estimate as the figures below. */
  allocation: AnnualTaxAllocation;
  federalIncomeTax: number;
  selfEmploymentTax: number;
  netInvestmentIncomeTax?: number;
  /** Form 8959 Part I tax on wages. */
  additionalMedicareWageTax?: number;

  /** Federal INCOME tax withheld to date (never FICA, never state). */
  actualFederalWithheld: number;
  /** Additional Medicare Tax withheld to date (Form 8959 Part V). */
  actualAdditionalMedicareWithheld?: number;
  /** Additional Medicare Tax employers are expected to withhold on planned wages. */
  projectedAdditionalMedicareWithheld?: number;
  /** Excess Social Security credit already established by recorded paychecks. */
  actualExcessSocialSecurityCredit?: number;
  /** Further excess Social Security credit expected from planned paychecks. */
  projectedExcessSocialSecurityCredit?: number;
  /** Future W-2 federal withholding at current payroll settings, excluding Step 4(c). */
  futureBaselineW2Withholding: number;
  /** Step 4(c) already on file × remaining paychecks. */
  futureCurrentStep4c: number;

  /** Estimated payments recorded as FEDERAL and applied to this tax year. */
  federalEstimatedPayments: number;

  /** Cash set aside on business income records (covers federal and state). */
  businessCashReserved?: number;
  /** Household tax savings not tied to one source (covers federal and state). */
  householdCashReserved?: number;
  /** Reserves expected from future, unconverted Planner business income (all taxes). */
  anticipatedFutureBusinessReserves?: number;

  /** Gross state liabilities, used only to size the federal share of cash reserves. */
  personalStateTaxGross?: number;
  businessStateTaxGross?: number;

  /** Explicit user election. Default false. */
  fundBusinessThroughPayroll?: boolean;
  /**
   * The most ADDITIONAL federal withholding (beyond regular payroll
   * withholding) the remaining eligible paychecks can realistically carry —
   * see `payrollWithholdingCapacity`. 0 when no paycheck is left. Omitted =
   * capacity not evaluated (legacy callers): the whole assigned amount is
   * treated as coverable.
   */
  payrollAdditionalCapacity?: number | null;
}

/**
 * Realistic room for extra federal withholding on the paychecks still ahead:
 * per employer, up to `practicalShare` of remaining gross pay less the regular
 * withholding those paychecks already carry. An employer with no remaining
 * paycheck has no room.
 */
export function payrollWithholdingCapacity(
  rows: ReadonlyArray<{ remainingPaychecks?: number; remainingGross?: number; expectedNormalWithholding?: number }>,
  practicalShare: number,
): number {
  let capacity = 0;
  for (const r of rows) {
    if (pos(r.remainingPaychecks) <= 0) continue;
    capacity += Math.max(0, pos(r.remainingGross) * pos(practicalShare) - pos(r.expectedNormalWithholding));
  }
  return round2(capacity);
}

export interface FederalFundingPlan {
  liability: {
    federalIncomeTax: number;
    selfEmploymentTax: number;
    netInvestmentIncomeTax: number;
    additionalMedicareWageTax: number;
    total: number;
  };
  /** Allocated federal obligation by source. Sums to liability.total. */
  allocated: { w2: number; otherIncome: number; business: number };

  payroll: {
    /** W-2 + other-income obligation, plus the business transfer when elected. */
    obligation: number;
    /**
     * Business obligation the payroll channel carries under the election: the
     * assigned amount, limited to what remaining paychecks can withhold. The
     * rest stays in `business.unfunded` — it is in no W-4 ask.
     */
    businessFundedThroughPayroll: number;
    actualFederalWithheld: number;
    additionalMedicareWithheld: number;
    /** Excess Social Security credit (actual + projected): a federal payment credit, applied once. */
    excessSocialSecurityCredit: number;
    futureBaselineW2Withholding: number;
    futureCurrentStep4c: number;
    estimatedPaymentCredit: number;
    cashReservedCredit: number;
    /** Obligation − every credit except the Step 4(c) on file. Step-4(c)-invariant. */
    gapBeforeStep4c: number;
    /** Signed: positive = under-withheld. */
    signedGap: number;
    remainingGap: number;
    /** Total future W-2 withholding required (baseline + target Step 4(c)). */
    requiredFutureW2Withholding: number;
    /** Baseline payroll withholding alone exceeds the need; Step 4(c) cannot go below $0. */
    unavoidableBaselineOverwithholding: number;
  };

  business: {
    obligation: number;
    estimatedPaymentCredit: number;
    cashReserved: number;
    anticipatedFutureReserves: number;
    /** Still to be sent to the IRS for business tax (obligation − payments). */
    plannedFutureRemittances: number;
    /** What business reserves must still fund. 0 when assigned to payroll. */
    reserveNeed: number;
    /**
     * Not covered by payments, cash reserved, anticipated reserves or
     * achievable payroll withholding. Under the election this is the part of
     * the assigned amount the remaining paychecks cannot carry.
     */
    unfunded: number;
    /** The user elected to fund business tax through payroll (an assignment, not coverage). */
    payrollElected: boolean;
    /** Business tax ASSIGNED to payroll by the election (0 otherwise). */
    assignedToPayroll: number;
    /** Part of the assigned amount remaining paychecks can realistically withhold. */
    achievableThroughPayroll: number;
    /** Part already covered by withholding planned at current payroll settings. */
    coveredByPlannedWithholding: number;
    /** True only when the election is on AND the whole assigned amount is achievable. */
    fundedThroughPayroll: boolean;
  };

  /** Taxes actually paid: withholding to date + federal estimated payments. */
  actualPayments: number;
  /** liability.total − actualPayments. */
  actualPaymentBalance: number;
  /** Future withholding + cash reserved + anticipated reserves. Not payments. */
  projectedFunding: number;
  /** actualPaymentBalance − projectedFunding (before any new recommendation). Signed. */
  projectedFundingBalance: number;
  /** Federal liability nobody is yet funding once the W-4 recommendation is followed. */
  unfundedHouseholdLiability: number;
  /** Federal estimated payments / reserves beyond what either channel needed. */
  estimatedPaymentsUnapplied: number;
  cashReservedUnapplied: number;
}

function sourceOf(allocation: AnnualTaxAllocation, id: string) {
  return (allocation?.sources ?? []).find((s) => s.sourceId === id);
}

export function buildFederalFundingPlan(input: FederalFundingPlanInput): FederalFundingPlan {
  const federalIncomeTax = round2(pos(input.federalIncomeTax));
  const selfEmploymentTax = round2(pos(input.selfEmploymentTax));
  const netInvestmentIncomeTax = round2(pos(input.netInvestmentIncomeTax));
  const additionalMedicareWageTax = round2(pos(input.additionalMedicareWageTax));
  const total = round2(federalIncomeTax + selfEmploymentTax + netInvestmentIncomeTax + additionalMedicareWageTax);

  // ── Allocation: progressive tax is computed on combined income upstream;
  // here it is only split by each source's share of the taxable base. ──
  const w2Src = sourceOf(input.allocation, ALLOCATION_BUCKETS.w2);
  const bizSrc = sourceOf(input.allocation, ALLOCATION_BUCKETS.business);
  const w2Allocated = round2(pos(w2Src?.allocatedFederalIncomeTax) + additionalMedicareWageTax);
  // Self-employment tax belongs to the business in full, whatever the weights.
  const businessAllocated = round2(
    Math.min(total - w2Allocated, pos(bizSrc?.allocatedFederalIncomeTax) + selfEmploymentTax),
  );
  // Investments, other income, NIIT and any rounding residual.
  const otherAllocated = round2(total - w2Allocated - businessAllocated);

  const elected = input.fundBusinessThroughPayroll === true;

  // ── Federal share of mixed (federal + state) cash reserves ──
  const businessState = pos(input.businessStateTaxGross);
  const personalState = pos(input.personalStateTaxGross);
  const businessFederalShare =
    businessAllocated + businessState > 0 ? businessAllocated / (businessAllocated + businessState) : 1;
  const householdFederalShare =
    total + businessState + personalState > 0 ? total / (total + businessState + personalState) : 1;

  // ── Payroll direct coverage (Step 4(c) on file is applied last) ──
  const actualFederalWithheld = round2(pos(input.actualFederalWithheld));
  const actualAmt = round2(pos(input.actualAdditionalMedicareWithheld));
  const projectedAmt = round2(pos(input.projectedAdditionalMedicareWithheld));
  const additionalMedicareWithheld = round2(actualAmt + projectedAmt);
  const actualSsCredit = round2(pos(input.actualExcessSocialSecurityCredit));
  const projectedSsCredit = round2(pos(input.projectedExcessSocialSecurityCredit));
  const excessSocialSecurityCredit = round2(actualSsCredit + projectedSsCredit);
  const futureBaseline = round2(pos(input.futureBaselineW2Withholding));
  const step4c = round2(pos(input.futureCurrentStep4c));
  const payrollOwn = round2(w2Allocated + otherAllocated);
  const payrollDirect = round2(actualFederalWithheld + additionalMedicareWithheld + excessSocialSecurityCredit + futureBaseline);

  // ── Federal estimated payments: the business channel first (they are how
  // business tax is remitted), any excess to the payroll channel. ──
  const estPaid = round2(pos(input.federalEstimatedPayments));
  const estBusiness = Math.min(estPaid, businessAllocated);
  const payrollUncoveredAfterDirect = Math.max(0, payrollOwn - payrollDirect);
  const estPayroll = Math.min(round2(estPaid - estBusiness), payrollUncoveredAfterDirect);
  const estimatedPaymentsUnapplied = round2(estPaid - estBusiness - estPayroll);

  // ── Cash reserved (never a payment) ──
  const businessReservedFederal = round2(pos(input.businessCashReserved) * businessFederalShare);
  const businessUncoveredAfterEst = round2(businessAllocated - estBusiness);
  const businessReserveCredit = Math.min(businessReservedFederal, businessUncoveredAfterEst);
  const householdReservedFederal = round2(pos(input.householdCashReserved) * householdFederalShare);
  const hh = creditProRata(householdReservedFederal, [
    Math.max(0, payrollUncoveredAfterDirect - estPayroll),
    Math.max(0, businessUncoveredAfterEst - businessReserveCredit),
  ]);
  const payrollReserveCredit = hh.parts[0];
  const businessCashReserved = round2(businessReserveCredit + hh.parts[1]);
  const cashReservedUnapplied = round2(
    businessReservedFederal - businessReserveCredit + householdReservedFederal - hh.used,
  );

  // ── Business channel ──
  const businessRemainingAfterCash = Math.max(0, round2(businessUncoveredAfterEst - businessCashReserved));
  // The election ASSIGNS the remaining business tax to payroll. It is only
  // funded to the extent the paychecks still ahead can carry it: payroll's own
  // obligation (wages + other income) uses the available room first.
  const assignedToPayroll = elected ? businessRemainingAfterCash : 0;
  const payrollOwnGap = Math.max(0, round2(payrollUncoveredAfterDirect - estPayroll - payrollReserveCredit));
  const capacity = input.payrollAdditionalCapacity == null ? null : round2(pos(input.payrollAdditionalCapacity));
  const businessFundedThroughPayroll =
    capacity == null ? assignedToPayroll : Math.min(assignedToPayroll, Math.max(0, round2(capacity - payrollOwnGap)));
  const assignedUnfunded = round2(assignedToPayroll - businessFundedThroughPayroll);
  const anticipatedFutureReserves = elected
    ? 0
    : Math.min(
        round2(pos(input.anticipatedFutureBusinessReserves) * businessFederalShare),
        businessRemainingAfterCash,
      );
  const reserveNeed = elected ? 0 : businessRemainingAfterCash;
  const businessUnfunded = elected ? assignedUnfunded : round2(businessRemainingAfterCash - anticipatedFutureReserves);

  // ── Payroll channel ──
  const payrollObligation = round2(payrollOwn + businessFundedThroughPayroll);
  const gapBeforeStep4c = round2(payrollObligation - payrollDirect - estPayroll - payrollReserveCredit);
  const signedGap = round2(gapBeforeStep4c - step4c);
  const requiredFutureW2Withholding = round2(Math.max(0, gapBeforeStep4c) + futureBaseline);

  // ── Actual payments vs projected funding — two separate balances ──
  const actualPayments = round2(actualFederalWithheld + actualAmt + actualSsCredit + estPaid);
  const actualPaymentBalance = round2(total - actualPayments);
  const projectedFunding = round2(
    futureBaseline + step4c + projectedAmt + projectedSsCredit + payrollReserveCredit + businessCashReserved + anticipatedFutureReserves,
  );

  return {
    liability: { federalIncomeTax, selfEmploymentTax, netInvestmentIncomeTax, additionalMedicareWageTax, total },
    allocated: { w2: w2Allocated, otherIncome: otherAllocated, business: businessAllocated },
    payroll: {
      obligation: payrollObligation,
      businessFundedThroughPayroll,
      actualFederalWithheld,
      additionalMedicareWithheld,
      excessSocialSecurityCredit,
      futureBaselineW2Withholding: futureBaseline,
      futureCurrentStep4c: step4c,
      estimatedPaymentCredit: round2(estPayroll),
      cashReservedCredit: payrollReserveCredit,
      gapBeforeStep4c,
      signedGap,
      remainingGap: Math.max(0, signedGap),
      requiredFutureW2Withholding,
      unavoidableBaselineOverwithholding: Math.max(0, round2(-gapBeforeStep4c)),
    },
    business: {
      obligation: businessAllocated,
      estimatedPaymentCredit: round2(estBusiness),
      cashReserved: businessCashReserved,
      anticipatedFutureReserves,
      plannedFutureRemittances: round2(businessAllocated - estBusiness),
      reserveNeed,
      unfunded: businessUnfunded,
      payrollElected: elected,
      assignedToPayroll,
      achievableThroughPayroll: businessFundedThroughPayroll,
      // Withholding at current settings beyond payroll's own obligation.
      coveredByPlannedWithholding: Math.min(
        businessFundedThroughPayroll,
        Math.max(0, round2(payrollDirect + estPayroll + payrollReserveCredit + step4c - payrollOwn)),
      ),
      fundedThroughPayroll: elected && assignedUnfunded <= 0.005,
    },
    actualPayments,
    actualPaymentBalance,
    projectedFunding,
    projectedFundingBalance: round2(actualPaymentBalance - projectedFunding),
    unfundedHouseholdLiability: businessUnfunded,
    estimatedPaymentsUnapplied,
    cashReservedUnapplied,
  };
}
