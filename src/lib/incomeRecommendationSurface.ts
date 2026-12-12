/**
 * Canonical recommendation surface for a single income transaction.
 *
 * The Add/Edit Income modal shows `recommendedWithholding` from
 * `useWithholdingRecommendation` — that value is already NET of the taxes
 * entered on the form (`taxesAlreadyWithheld`) and is the value persisted on
 * the transaction row (`recommended_withholding`).
 *
 * The post-save "recommended / saved / additional" prompt compares a
 * recommendation against everything the user set aside, so it needs the GROSS
 * recommendation for the transaction. Deriving it from the same modal value
 * keeps all three surfaces (Add, Edit, post-save prompt) consistent instead of
 * mixing in a second engine (`useIncomeRecommendation.baseTaxEstimate`).
 *
 * Employer-side retirement/HSA contributions are intentionally excluded — they
 * never feed the employee reserve recommendation.
 */

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export interface CanonicalRecommendationInput {
  /** `recommendedWithholding` from useWithholdingRecommendation (net of taxesAlreadyWithheld). */
  recommendedWithholding: number;
  /** The same `taxesAlreadyWithheld` value that was fed into the modal recommendation. */
  taxesAlreadyWithheld: number;
  /** Optional fallback when the canonical recommendation is unavailable (gross basis). */
  fallbackGrossRecommendation?: number;
}

/**
 * Gross recommended reserve for the transaction — comparable against the total
 * amount the user saved/withheld for this transaction.
 */
export function resolveCanonicalRecommendation(input: CanonicalRecommendationInput): number {
  const rec = Number(input.recommendedWithholding) || 0;
  const withheld = Math.max(0, Number(input.taxesAlreadyWithheld) || 0);
  if (rec > 0) return round2(rec + withheld);
  // Over-withheld (rec <= 0) still means the recommendation is covered.
  if (rec < 0) return round2(Math.max(0, withheld + rec));
  const fallback = Number(input.fallbackGrossRecommendation) || 0;
  return round2(Math.max(0, fallback));
}

export interface AmountSavedInput {
  taxesWithheld: number;
  stateWithheld: number;
  ssWithheld: number;
  medicareWithheld: number;
  additionalTaxReserve: number;
  actualWithholding: number;
}

/** Total the user has set aside for this transaction. */
export function resolveAmountSavedForTransaction(input: AmountSavedInput): number {
  return round2(
    (Number(input.taxesWithheld) || 0) +
      (Number(input.stateWithheld) || 0) +
      (Number(input.ssWithheld) || 0) +
      (Number(input.medicareWithheld) || 0) +
      (Number(input.additionalTaxReserve) || 0) +
      (Number(input.actualWithholding) || 0),
  );
}

/** Remaining amount to set aside; 0 when already covered. */
export function resolveAdditionalNeeded(recommended: number, saved: number): number {
  return round2(Math.max(0, (Number(recommended) || 0) - (Number(saved) || 0)));
}

/**
 * Canonical event fields the after-save reminder needs. Both recommendation
 * hooks expose these straight from `computeCanonicalEventRecommendation`.
 */
export interface ReminderCanonicalSource {
  /** Event target + catch-up (what the event should have covered in total). */
  totalSuggestedReserve: number;
  /** Federal income-tax withholding credited (FICA already excluded). */
  creditedFederalWithholding: number;
  /** State withholding credited (already capped at this event's state tax). */
  creditedStateWithholding: number;
  /** False for already-received events — no actionable reminder. */
  isFutureOpportunity?: boolean;
  /**
   * The canonical funding result: the cash this event is still asked to set
   * aside AFTER credited withholding, the part assigned to payroll and the
   * annual W-4 method. This is the amount the form preview showed and the
   * saved recommendation stored, so the reminder must start from it. An
   * intentional 0 stays 0.
   */
  recommendedAdditionalReserve?: number | null;
  /** Federal part of this event assigned to paycheck withholding (payroll election). */
  fundedThroughPayroll?: number;
  /** W-2 paycheck whose shortfall is delivered through the annual W-4. */
  fundedByAnnualW4?: boolean;
}

export interface ReminderComparison {
  recommended: number;
  creditedWithholding: number;
  separatelyReserved: number;
  saved: number;
  additionalNeeded: number;
  /** Tax on this event the payroll plan carries; never asked for again as cash. */
  assignedToPayroll: number;
}

/**
 * The ONE after-save reminder comparison. Consumes canonical event outputs
 * only — pages must not rebuild targets or coverage. Social Security /
 * Medicare are never counted as savings, and state withholding is the
 * already-capped canonical credit (applied once).
 *
 * The reminder asks for exactly what the preview and the saved recommendation
 * asked for: `recommendedAdditionalReserve` less what the user already set
 * aside separately. It never rebuilds a gross target, so it cannot bring back
 * federal business tax assigned to payroll, or a W-2 shortfall the annual W-4
 * already carries. State reserves stay because they stay in that ask.
 */
export function buildReminderComparison(
  src: ReminderCanonicalSource,
  reserves: { additionalTaxReserve?: number; actualWithholding?: number } = {},
): ReminderComparison {
  const creditedWithholding = round2(
    Math.max(0, src.creditedFederalWithholding) + Math.max(0, src.creditedStateWithholding),
  );
  const separatelyReserved = round2(
    Math.max(0, Number(reserves.additionalTaxReserve) || 0) +
      Math.max(0, Number(reserves.actualWithholding) || 0),
  );
  const saved = round2(creditedWithholding + separatelyReserved);
  const assignedToPayroll = round2(Math.max(0, Number(src.fundedThroughPayroll) || 0));
  const historical = src.isFutureOpportunity === false;

  if (src.recommendedAdditionalReserve != null) {
    const ask = historical || src.fundedByAnnualW4
      ? 0
      : round2(Math.max(0, Number(src.recommendedAdditionalReserve) || 0));
    return {
      // Comparable against `saved`: the cash ask plus the withholding already credited.
      recommended: ask > 0 ? round2(ask + creditedWithholding) : 0,
      creditedWithholding,
      separatelyReserved,
      saved,
      additionalNeeded: resolveAdditionalNeeded(ask, separatelyReserved),
      assignedToPayroll,
    };
  }

  // Legacy callers without the canonical ask.
  const recommended = historical ? 0 : round2(Math.max(0, src.totalSuggestedReserve));
  return {
    recommended,
    creditedWithholding,
    separatelyReserved,
    saved,
    additionalNeeded: resolveAdditionalNeeded(recommended, saved),
    assignedToPayroll,
  };
}

export interface EventPayrollFunding {
  /** Federal tax on this event assigned to paycheck withholding. */
  assigned: number;
  /** Part the remaining paychecks can realistically withhold. */
  achievable: number;
  /** Part no paycheck can carry — genuinely unfunded, in no ask. */
  unfunded: number;
}

/**
 * Split one event's payroll-assigned federal tax into the part payroll can
 * actually carry and the part it cannot, using the household federal funding
 * plan's own assigned / achievable figures (`buildFederalFundingPlan`). An
 * assignment is never reported as funding: with no paycheck left and no
 * planned payroll funding, the whole assigned amount is unfunded. The unfunded
 * part is reported only — it is not added to the reserve ask, so the user's
 * election is not silently reversed and nothing is requested twice.
 *
 * `plan` is null when the plan is not available for the event's tax year; the
 * split is then unknown and reported as fully achievable = 0 / unfunded = 0.
 */
export function resolveEventPayrollFunding(
  assignedToPayroll: number,
  plan: { assignedToPayroll: number; achievableThroughPayroll: number } | null | undefined,
): EventPayrollFunding {
  const assigned = round2(Math.max(0, Number(assignedToPayroll) || 0));
  if (assigned <= 0 || !plan) return { assigned, achievable: 0, unfunded: 0 };
  const planAssigned = Math.max(0, Number(plan.assignedToPayroll) || 0);
  const planAchievable = Math.max(0, Number(plan.achievableThroughPayroll) || 0);
  // Nothing left for payroll to fund at the household level (already paid or
  // reserved): this event's share is covered, not unfunded.
  const share = planAssigned > 0.005 ? Math.min(1, planAchievable / planAssigned) : 1;
  const achievable = round2(assigned * share);
  return { assigned, achievable, unfunded: round2(assigned - achievable) };
}
