/**
 * Accountant report dataset — December 7 year-end audit findings.
 * Recorded actuals only, authoritative gross once, reconciling categories,
 * Schedule C kept apart from K-1, and liability vs. reserves semantics.
 */
import { describe, it, expect } from "vitest";
import { buildReportsDataset, buildReportsTaxSummary } from "@/lib/reportsDataset";
import { buildReportsIncomeSummary } from "@/lib/reportsIncomeSummary";
import { reportCutoff } from "@/lib/reportsEligibility";
import { mapLegacyCategory } from "@/components/ExpenseCategoryCombobox";
import { pct } from "@/lib/taxPrepPdf";

const Y = 2026;
const companies = [
  { id: "c1", name: "Locums LLC", companyType: "1099_schedule_c" },
  { id: "c2", name: "Mileage Only LLC", companyType: "1099_schedule_c" },
  { id: "k1", name: "Partners LP", companyType: "k1_partnership", k1TaxTreatment: "active_partnership" },
  { id: "w2", name: "Hospital", companyType: "w2" },
];
const tx = (id: string, type: string, amount: number, date: string, over: Record<string, unknown> = {}) => ({
  id, transaction_type: type, amount, transaction_date: date, source_id: "c1", entity: "Locums LLC",
  status: "active", source_type: "manual", category: type === "income" ? "Income" : "Supplies", ...over,
});
const build = (transactions: any[], over: Record<string, unknown> = {}) =>
  buildReportsDataset({ taxYear: Y, cutoff: `${Y}-12-07`, transactions, companies, ...over });
const cat = (g: { categories: Array<{ id: string }> }, id: string) => g.categories.find((c) => c.id === id) as any;

describe("report eligibility — recorded actuals only", () => {
  it("cutoff is today in the current year and Dec 31 for past years", () => {
    expect(reportCutoff(2026, "2026-12-07")).toBe("2026-12-07");
    expect(reportCutoff(2025, "2026-12-07")).toBe("2025-12-31");
  });

  it("leaves out future-dated, unreviewed conversions, transfers, excluded and other-year rows everywhere", () => {
    const d = build([
      tx("ok", "income", 10_000, `${Y}-03-01`),
      tx("future", "income", 4_000, `${Y}-12-20`),
      tx("pending", "income", 3_000, `${Y}-05-01`, { origin_type: "planner_converted", needs_review: true }),
      tx("reviewed", "income", 2_000, `${Y}-05-02`, { origin_type: "planner_converted", needs_review: false }),
      tx("xfer", "transfer", 9_000, `${Y}-04-01`),
      tx("excluded", "expense", 800, `${Y}-04-02`, { excluded_from_reports: true }),
      tx("old", "income", 50_000, `${Y - 1}-05-01`),
      tx("exp", "expense", 500, `${Y}-06-01`),
    ]);
    expect(d.scheduleC.grossReceipts).toBe(12_000);
    expect(d.scheduleC.totalExpenses).toBe(500);
    expect(d.appendix.map((r) => r.amount).sort((a, b) => a - b)).toEqual([500, 2_000, 10_000]);
    expect(d.pendingReview).toEqual({ count: 1, amount: 3_000 });
    const income = buildReportsIncomeSummary({ taxYear: Y, cutoff: d.cutoff, transactions: d.eligibleTransactions, transactionsPrefiltered: true, personalEntries: [], companies });
    expect(income.income1099).toBe(12_000);
  });
});

describe("authoritative business gross", () => {
  it("reports the confirmed $17,770 gross once instead of the $14,542.98 surviving deposit", () => {
    const survivor = tx("dep", "income", 14_542.98, `${Y}-02-10`, { source_type: "plaid", linked_group_id: "g1" });
    const merged = tx("gross", "income", 17_770, `${Y}-02-10`, { status: "merged", linked_group_id: "g1" });
    const entry = { id: "e1", linked_transaction_id: "gross", paycheck_amount: 17_770, deposited_amount: 14_542.98, income_date: `${Y}-02-10`, status: "received" };
    const d = build([survivor], { transactionHistory: [survivor, merged], incomeEntries: [entry] });
    expect(d.scheduleC.grossReceipts).toBe(17_770);
    expect(d.worksheets[0].grossReceipts).toBe(17_770);
    expect(d.appendix).toHaveLength(1);
    expect(d.appendix[0].amount).toBe(17_770);
    expect(survivor.amount).toBe(14_542.98); // saved record untouched
  });
});

describe("business expense classification", () => {
  const d = build(
    [
      tx("i", "income", 20_000, `${Y}-01-15`),
      tx("legal", "expense", 1_200, `${Y}-02-01`, { category: "Professional Fees" }),
      tx("legal2", "expense", 300, `${Y}-02-02`, { category: "Legal and professional fees" }),
      tx("veh", "expense", 400, `${Y}-02-03`, { category: "Vehicle / Mileage" }),
      tx("meal", "expense", 1_000, `${Y}-02-04`, { category: "Meals" }),
      tx("equip", "expense", 6_000, `${Y}-02-05`, { category: "Medical Equipment" }),
      tx("odd", "expense", 50, `${Y}-02-06`, { category: "Something custom" }),
      tx("ki", "income", 9_000, `${Y}-03-01`, { source_id: "k1", entity: "Partners LP" }),
      tx("ke", "expense", 1_000, `${Y}-03-02`, { source_id: "k1", entity: "Partners LP", category: "Travel" }),
    ],
    {
      mileageEntries: [
        { company_id: "c1", year: Y, month: 3, miles: 1_000 },
        { company_id: "c2", year: Y, month: 4, miles: 500 },
        { company_id: "c2", year: Y - 1, month: 4, miles: 9_999 },
      ],
      homeOfficeDeductions: [{ company_id: "c2", include_in_tax_calculation: true, status: "active", allowed_amount: 750, tax_year: Y }],
    },
  );
  const locums = d.worksheets.find((w) => w.entity === "Locums LLC")!;
  const mileageOnly = d.worksheets.find((w) => w.entity === "Mileage Only LLC")!;

  it("maps legacy legal and vehicle labels onto the catalog rows", () => {
    expect(cat(locums, "legal_professional").amount).toBe(1_500);
    expect(mapLegacyCategory("Professional Fees")).toBe("Legal and professional fees");
    expect(mapLegacyCategory("Vehicle / Mileage")).toBe("Car and truck");
    expect(cat(locums, "other").amount).toBe(50);
  });

  it("category rows reconcile with per-business and combined totals", () => {
    for (const g of [locums, mileageOnly, d.scheduleC, d.k1Active]) {
      expect(g.categories.reduce((s, c) => s + c.amount, 0)).toBeCloseTo(g.totalExpenses, 2);
      expect(g.deductibleExpenses + g.adjustmentExpenses + g.reviewExpenses).toBeCloseTo(g.totalExpenses, 2);
    }
    expect(d.scheduleC.totalExpenses).toBeCloseTo(locums.totalExpenses + mileageOnly.totalExpenses, 2);
  });

  it("includes a business that has only mileage and home office, each counted once", () => {
    expect(mileageOnly.grossReceipts).toBe(0);
    expect(mileageOnly.homeOffice).toBe(750);
    expect(mileageOnly.mileage).toBeGreaterThan(0);
    expect(mileageOnly.totalExpenses).toBeCloseTo(mileageOnly.mileage + 750, 2);
  });

  it("meals are 50% established, equipment is flagged, and mileage + vehicle costs are not both claimed", () => {
    expect(cat(locums, "meals")).toMatchObject({ amount: 1_000, deductible: 500, adjustment: 500, review: 0 });
    expect(cat(locums, "supplies")).toMatchObject({ amount: 6_000, deductible: 0, review: 6_000 });
    const car = cat(locums, "car_truck");
    expect(car.amount).toBeCloseTo(locums.mileage + 400, 2);
    expect(car.deductible).toBeCloseTo(locums.mileage, 2);
    expect(car.review).toBe(400);
    expect(locums.flags.join(" ")).toMatch(/vehicle method needs review/);
  });

  it("keeps active K-1 out of the Schedule C table", () => {
    expect(d.scheduleC.grossReceipts).toBe(20_000);
    expect(d.k1Active.grossReceipts).toBe(9_000);
    expect(d.k1Active.totalExpenses).toBe(1_000);
    expect(d.worksheets.find((w) => w.entity === "Partners LP")!.kind).toBe("k1_active");
  });
});

describe("tax liability vs. reserves", () => {
  it("$1,200 liability − $100 withholding − $50 payments = $1,050 remaining; $500 reserves leave a $550 funding gap", () => {
    const t = buildReportsTaxSummary({
      estimate: { federalTax: 1_000, seTax: { total: 0 }, niit: 0, personalStateTaxGross: 200, personalStateWithheldCredited: 20, totalTaxLiability: 1_180, federalWithheld: 80, stateWithheld: 20, remainingLiability: 1_100 },
      paymentsMade: 50,
      reserveSaved: 500,
    });
    expect(t.withheld).toBe(100);
    expect(t.remaining).toBe(1_050);
    expect(t.fundingGap).toBe(550);
  });

  it("a year without an estimate reports unknown amounts, not zeros", () => {
    const t = buildReportsTaxSummary({ estimate: null, paymentsMade: 300, reserveSaved: 0 });
    expect(t.available).toBe(false);
    expect(t.totalLiability).toBeNull();
    expect(t.remaining).toBeNull();
    expect(t.paymentsMade).toBe(300);
  });
});

describe("effective tax rate formatting", () => {
  it("an engine percentage of 0.75 prints as 0.75%, not 75.00%", () => {
    expect(pct(0.75)).toBe("0.75%");
    expect(pct(16.1937)).toBe("16.19%");
  });
});
