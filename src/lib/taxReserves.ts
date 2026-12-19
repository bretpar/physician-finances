/**
 * One shared calculation for recorded tax reserves.
 *
 * A reserve is money set aside for taxes and not yet sent: the saved-for-taxes
 * amount on a business payment, the additional reserve on an income entry,
 * the amount saved on an investment entry and manual savings. Withholding and
 * submitted estimated payments are never reserves.
 *
 * Selection (which records count, each once) is the quarterly funding
 * selection in `buildQuarterRecommendation`; this module holds the single
 * funding rule every surface uses and adds quarters up for a tax year.
 */

const r2 = (n: number) => Math.round(n * 100) / 100;
const pos = (n: unknown) => Math.max(0, Number(n) || 0);

export interface ReserveFunding {
  /** Every reserve recorded in the period, before any payment. */
  gross: number;
  /** Recorded estimated payments treated as paid out of those reserves. */
  usedForPayments: number;
  /** gross − usedForPayments: reserves still set aside. */
  available: number;
}

/**
 * No record says which money paid an estimated payment. A payment is treated
 * as drawn from reserves only up to the reserves recorded in its own period
 * (the quarter it is applied to): the part of a payment beyond them was paid
 * from other money, and a payment never reduces another period's reserves.
 */
export function resolveReserveFunding(args: { gross: number; recordedPayments: number }): ReserveFunding {
  const gross = pos(args.gross);
  const usedForPayments = Math.min(gross, pos(args.recordedPayments));
  return { gross, usedForPayments, available: Math.max(0, gross - usedForPayments) };
}

/** What is still to be found once available reserves are applied to an amount still due. */
export function additionalFundingNeeded(amountStillDue: number, availableReserves: number): number {
  return Math.max(0, pos(amountStillDue) - pos(availableReserves));
}

/** The reserve figures of one quarter, as `buildQuarterRecommendation` returns them. */
export interface QuarterReserveFigures {
  savedFromBusinessTransactions: number;
  savedFromIncomeReserves: number;
  savedFromInvestments: number;
  manualTaxSavings: number;
  rawSavedThisQuarter: number;
  savedThisQuarter: number;
}

export interface TaxReserveSummary extends ReserveFunding {
  sources: {
    /** Saved-for-taxes on business payments (each merged payment once). */
    businessTransactions: number;
    /** Additional tax reserve on W-2 and business income entries. */
    incomeReserves: number;
    investments: number;
    manual: number;
  };
}

/** Adds the quarters of one tax year. Each quarter keeps its own funding boundary. */
export function summarizeTaxReserves(quarters: readonly QuarterReserveFigures[]): TaxReserveSummary {
  let gross = 0, available = 0, businessTransactions = 0, incomeReserves = 0, investments = 0, manual = 0;
  for (const q of quarters) {
    gross += pos(q.rawSavedThisQuarter);
    available += pos(q.savedThisQuarter);
    businessTransactions += pos(q.savedFromBusinessTransactions);
    incomeReserves += pos(q.savedFromIncomeReserves);
    investments += pos(q.savedFromInvestments);
    manual += pos(q.manualTaxSavings);
  }
  return {
    gross: r2(gross), available: r2(available), usedForPayments: r2(Math.max(0, gross - available)),
    sources: { businessTransactions: r2(businessTransactions), incomeReserves: r2(incomeReserves), investments: r2(investments), manual: r2(manual) },
  };
}
