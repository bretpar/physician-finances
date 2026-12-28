/**
 * December 28 audit:
 *  1. quarterly reserves follow the Actual Only / Forecast cutoff, and an
 *     estimated payment counts only from its payment date (Reports' rule),
 *     under the tax quarter it is assigned to;
 *  2. the shared local date refreshes at midnight and on app resume.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { buildQuarterRecommendation } from "@/lib/quarterRecommendation";
import { quarterCutoffs } from "@/lib/quarterCutoffs";
import { summarizeTaxReserves } from "@/lib/taxReserves";
import { buildReportsTaxReserves, paymentReportCutoff } from "@/lib/reportsDataset";
import { reportCutoff } from "@/lib/reportsEligibility";
import { startLocalDateRefresh } from "@/lib/localDateStore";
import { resetSelectedFinancialYear, setSelectedFinancialYear, useFinancialYear } from "@/lib/financialYearStore";

const records = {
  transactions: [], incomeEntries: [], personalEntries: [], investmentEntries: [],
  // $450 already set aside; $200 dated later in the quarter.
  manualSavings: [{ savings_date: "2026-12-10", amount: 450 }, { savings_date: "2026-12-30", amount: 200 }],
} as any;
const at = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(y, m - 1, d, 12); };
const quarter = (today: string, forecast: boolean, payments: any[] = [], year = 2026, q: 1 | 2 | 3 | 4 = 4) =>
  buildQuarterRecommendation({
    ...records, payments, annualTaxLiability: 8_000, year, quarter: q, now: at(today),
    ...quarterCutoffs({ taxYear: year, today, forecast }),
  });

describe("quarterly reserves follow the selected view", () => {
  it("Actual Only shows $450 available and Forecast $650", () => {
    expect(quarter("2026-12-28", false).savedThisQuarter).toBe(450);
    expect(quarter("2026-12-28", true).savedThisQuarter).toBe(650);
  });

  it("Actual Only quarters add up to the Reports reserve total", () => {
    const today = "2026-12-28";
    const quarters = ([1, 2, 3, 4] as const).map((q) => quarter(today, false, [], 2026, q));
    const reports = buildReportsTaxReserves({ ...records, payments: [] }, 2026, reportCutoff(2026, today), paymentReportCutoff(today));
    expect(summarizeTaxReserves(quarters).available).toBe(reports.available);
    expect(reports.available).toBe(450);
  });

  it("a future estimated payment reduces reserves and the recommendation only from its payment date", () => {
    const future = [{ id: "p", amount: 100, payment_date: "2026-12-30", applied_tax_year: 2026, applied_quarter: "Q4", quarter: "Q4", jurisdiction: "federal" }];
    const before = quarter("2026-12-28", false, future);
    const none = quarter("2026-12-28", false);
    expect(before.savedThisQuarter).toBe(450);
    expect(before.estimatedPaymentsMade).toBe(0);
    expect(before.recommendedPaymentToMake).toBe(none.recommendedPaymentToMake);
    const onDate = quarter("2026-12-30", false, future);
    expect(onDate.estimatedPaymentsMade).toBe(100);
    expect(onDate.savedThisQuarter).toBe(650 - 100);
    expect(onDate.recommendedPaymentToMake).toBe(quarter("2026-12-30", false).recommendedPaymentToMake - 100);
  });

  it("a January 1 payment assigned to Q4 is credited from January 1, under 2026 Q4, once", () => {
    const jan = [{ id: "j", amount: 300, payment_date: "2027-01-01", applied_tax_year: 2026, applied_quarter: "Q4", quarter: "Q4", jurisdiction: "federal" }];
    expect(quarter("2026-12-31", false, jan).estimatedPaymentsMade).toBe(0);
    expect(quarter("2026-12-31", true, jan).estimatedPaymentsMade).toBe(0);
    const q4 = quarter("2027-01-01", false, jan);
    expect(q4.estimatedPaymentsMade).toBe(300);
    expect(q4.savedThisQuarter).toBe(350);
    // Not credited to any other quarter of 2026 or to 2027.
    for (const q of [1, 2, 3] as const) expect(quarter("2027-01-01", false, jan, 2026, q).estimatedPaymentsMade).toBe(0);
    expect(quarter("2027-01-01", false, jan, 2027, 1).estimatedPaymentsMade).toBe(0);
  });
});

describe("year rollover", () => {
  afterEach(() => { vi.useRealTimers(); resetSelectedFinancialYear(); });

  it("an open 2027 forecast becomes the current year at midnight", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 30));
    setSelectedFinancialYear(2027);
    const stop = startLocalDateRefresh();
    const { result } = renderHook(() => useFinancialYear());
    expect([result.current.year, result.current.position]).toEqual([2027, "future"]);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect([result.current.year, result.current.position]).toEqual([2027, "current"]);
    expect(result.current.context.today).toBe("2027-01-01");
    expect(result.current.context.asOf).toBe("2027-01-01");
    stop();
  });

  it("resuming the app on January 1 refreshes the year and keeps a selected historical year", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 31, 18, 0, 0));
    const stop = startLocalDateRefresh();
    const { result } = renderHook(() => useFinancialYear());
    expect([result.current.year, result.current.position]).toEqual([2026, "current"]);
    // The device slept: no timer ran, the clock moved on, the app comes back.
    vi.setSystemTime(new Date(2027, 0, 1, 8, 0, 0));
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect([result.current.year, result.current.position]).toEqual([2027, "current"]);

    vi.setSystemTime(new Date(2026, 11, 31, 18, 0, 0));
    act(() => { window.dispatchEvent(new Event("focus")); setSelectedFinancialYear(2025); });
    expect([result.current.year, result.current.position]).toEqual([2025, "past"]);
    vi.setSystemTime(new Date(2027, 0, 1, 8, 0, 0));
    act(() => { window.dispatchEvent(new Event("pageshow")); });
    expect([result.current.year, result.current.position]).toEqual([2025, "past"]);
    expect(result.current.context.today).toBe("2027-01-01");
    stop();
  });
});
