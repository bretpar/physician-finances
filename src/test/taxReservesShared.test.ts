/**
 * One shared calculation for recorded tax reserves: gross, available and
 * additional funding needed, used by the quarterly tracker and Reports.
 */
import { describe, it, expect } from "vitest";
import { buildQuarterRecommendation } from "@/lib/quarterRecommendation";
import { additionalFundingNeeded, resolveReserveFunding, summarizeTaxReserves } from "@/lib/taxReserves";
import { buildReportsTaxReserves, buildReportsTaxSummary } from "@/lib/reportsDataset";

const Y = 2026;
const records = {
  // A business payment with $600 saved for taxes, its income entry with a $250 additional reserve.
  transactions: [{ id: "t1", transaction_type: "income", amount: 5_000, transaction_date: `${Y}-02-10`, status: "active", actual_withholding: 600 }],
  incomeEntries: [{ id: "e1", linked_transaction_id: "t1", income_date: `${Y}-02-10`, income_type: "1099", company: "Locums LLC", additional_tax_reserve: 250, federal_withholding: 0 }],
  // A W-2 paycheck: $900 federal withholding (never a reserve) and a $100 additional reserve.
  personalEntries: [{ id: "p1", income_date: `${Y}-03-05`, company: "Hospital", gross_amount: 6_000, federal_withholding: 900, additional_tax_reserve: 100 }],
  investmentEntries: [{ id: "i1", entry_date: `${Y}-03-20`, actual_tax_saved: 150 }],
  manualSavings: [{ savings_date: `${Y}-01-15`, amount: 400 }, { savings_date: `${Y}-07-01`, amount: 1_000 }],
} as any;
const payment = (amount: number, quarter: string, over: Record<string, unknown> = {}) =>
  ({ id: `${quarter}-${amount}`, amount, payment_date: `${Y}-04-10`, applied_tax_year: Y, applied_quarter: quarter, quarter, jurisdiction: "federal", ...over });
const reserves = (payments: any[] = [], cutoff = `${Y}-12-31`) => buildReportsTaxReserves({ ...records, payments }, Y, cutoff, `${Y + 1}-12-31`);

describe("multiple savings sources", () => {
  it("each source is counted once; withholding is not a reserve", () => {
    const r = reserves();
    expect(r.sources).toEqual({ businessTransactions: 600, incomeReserves: 350, investments: 150, manual: 1_400 });
    expect(r.gross).toBe(2_500);
    expect(r.available).toBe(2_500);
    expect(r.usedForPayments).toBe(0);
  });

  it("the report total equals the quarterly tracker's quarters added up", () => {
    const quarters = ([1, 2, 3, 4] as const).map((quarter) => buildQuarterRecommendation({ ...records, annualTaxLiability: 40_000, year: Y, quarter }));
    expect(quarters.map((q) => q.rawSavedThisQuarter)).toEqual([1_500, 0, 1_000, 0]);
    expect(summarizeTaxReserves(quarters).gross).toBe(reserves().gross);
    // Withholding stays on the paid side.
    expect(quarters[0].paidFromWithholding).toBe(900);
  });

  it("another tax year's records and records after the report cutoff are left out", () => {
    expect(buildReportsTaxReserves({ ...records, payments: [] }, Y + 1, `${Y + 1}-12-31`, `${Y + 1}-12-31`).gross).toBe(0);
    expect(reserves([], `${Y}-03-10`).gross).toBe(400 + 600 + 250 + 100);
  });
});

describe("a partial estimated payment funded from reserves", () => {
  it("a $900 Q1 payment leaves $600 of Q1's $1,500 and never touches Q3's $1,000", () => {
    const r = reserves([payment(900, "Q1")]);
    expect(r.gross).toBe(2_500);
    expect(r.usedForPayments).toBe(900);
    expect(r.available).toBe(1_600);
  });

  it("a payment larger than its quarter's reserves, or in a quarter with none, is not assumed to come from other reserves", () => {
    expect(reserves([payment(4_000, "Q1")]).available).toBe(1_000);
    expect(reserves([payment(4_000, "Q2")]).available).toBe(2_500);
    // A payment applied to another tax year draws on nothing here.
    expect(reserves([payment(900, "Q1", { applied_tax_year: Y + 1 })]).available).toBe(2_500);
  });

  it("Reports: the payment lowers the balance once and only available reserves cover the rest", () => {
    const r = reserves([payment(900, "Q1")]);
    const t = buildReportsTaxSummary({
      estimate: { federalTax: 10_000, seTax: { total: 0 }, niit: 0, totalTaxLiability: 10_000, federalWithheld: 900, stateWithheld: 0, remainingLiability: 8_200 },
      paymentsMade: 900, reserveSaved: r.gross, reserveAvailable: r.available,
    });
    expect(t.remaining).toBe(8_200);
    expect([t.reserveSaved, t.reserveUsedForPayments, t.reserveAvailable]).toEqual([2_500, 900, 1_600]);
    // Not 8,200 − 2,500: the $900 already sent cannot fund the balance again.
    expect(t.fundingGap).toBe(6_600);
  });

  it("the single funding rule", () => {
    expect(resolveReserveFunding({ gross: 1_500, recordedPayments: 900 })).toEqual({ gross: 1_500, usedForPayments: 900, available: 600 });
    expect(resolveReserveFunding({ gross: 1_500, recordedPayments: 4_000 })).toEqual({ gross: 1_500, usedForPayments: 1_500, available: 0 });
    expect(additionalFundingNeeded(2_000, 600)).toBe(1_400);
    expect(additionalFundingNeeded(500, 600)).toBe(0);
  });
});
