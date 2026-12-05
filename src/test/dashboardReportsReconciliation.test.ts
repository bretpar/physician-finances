/**
 * Dashboard Business Profit and Reports Annual Tax Summary must use the
 * canonical, tax-year-scoped figures (confirmed QA fixtures).
 */
import { describe, it, expect } from "vitest";
import { computeBusinessSummary } from "@/lib/businessSummary";
import { buildReportsIncomeSummary } from "@/lib/reportsIncomeSummary";

const Y = 2026;
const wage = { source_bucket: "personal", income_type: "w2", ui_income_subtype: "w2_user", tax_category: "w2", company: "Hospital", include_in_tax_estimate: true };
const base = { taxYear: Y, transactions: [], companies: [], filingStatus: "single" };

describe("Dashboard Business Profit — tax-year scope", () => {
  const companies = [{ id: "biz", companyType: "1099_schedule_c" }];
  const tx = (id: string, type: string, amount: number, date: string) =>
    ({ id, transaction_type: type, amount, transaction_date: date, source_id: "biz", status: "active", source_type: "manual" });

  it("$50,000 prior-year revenue and no current-year activity shows $0", () => {
    const transactions = [tx("old", "income", 50_000, `${Y - 1}-05-01`), tx("old-exp", "expense", 9_000, `${Y - 1}-05-02`)];
    for (const asOf of [`${Y}-06-30`, null]) {
      const s = computeBusinessSummary({ transactions, companies, taxYear: Y, asOf });
      expect(s.revenue).toBe(0);
      expect(s.profit).toBe(0);
    }
  });

  it("Actual Only stops at today; Full Year keeps future-dated records; revenue stays distinct from profit", () => {
    const transactions = [
      tx("a", "income", 10_000, `${Y}-02-01`), tx("b", "expense", 2_000, `${Y}-03-01`),
      tx("c", "income", 4_000, `${Y}-11-01`), tx("next", "income", 7_000, `${Y + 1}-01-05`),
    ];
    const actual = computeBusinessSummary({ transactions, companies, taxYear: Y, asOf: `${Y}-06-30` });
    expect(actual.revenue).toBe(10_000);
    expect(actual.profit).toBe(8_000);
    const full = computeBusinessSummary({ transactions, companies, taxYear: Y, asOf: null });
    expect(full.revenue).toBe(14_000);
    expect(full.profit).toBe(12_000);
  });
});

describe("Reports Annual Tax Summary — canonical income", () => {
  const w2 = { ...wage, id: "w", income_date: `${Y}-01-15`, gross_amount: 400_000 };

  it("$400,000 W-2 + $10,000 ordinary − $5,000 ordinary loss = $405,000", () => {
    const r = buildReportsIncomeSummary({
      ...base,
      personalEntries: [
        w2,
        { id: "o", income_date: `${Y}-02-01`, gross_amount: 10_000, income_type: "other", tax_category: "ordinary", include_in_tax_estimate: true },
        { id: "l", income_date: `${Y}-03-01`, gross_amount: 5_000, income_type: "loss", tax_category: "loss", include_in_tax_estimate: true },
        { ...w2, id: "prior", income_date: `${Y - 1}-06-01`, gross_amount: 100_000 },
      ],
    });
    expect(r.w2).toBe(400_000);
    expect(r.ordinaryLosses).toBe(5_000);
    expect(r.investment).toBe(0);
    expect(r.total).toBe(405_000);
  });

  it("$400,000 W-2 + legacy stock $100,000 proceeds − $80,000 basis = $420,000", () => {
    const r = buildReportsIncomeSummary({
      ...base,
      personalEntries: [w2],
      stockTransactions: [
        { id: "s", sale_date: `${Y}-04-01`, total_sale_amount: 100_000, cost_basis: 80_000, gain_loss: 20_000, sale_type: "long_term", notes: "" },
        { id: "s-old", sale_date: `${Y - 1}-04-01`, total_sale_amount: 60_000, cost_basis: 10_000, gain_loss: 50_000, sale_type: "long_term", notes: "" },
      ],
    });
    expect(r.investment).toBe(20_000);
    expect(r.total).toBe(420_000);
  });

  it("limits a net capital loss to $3,000 and counts a confirmed duplicate once", () => {
    const loss = buildReportsIncomeSummary({
      ...base,
      personalEntries: [w2],
      stockTransactions: [{ id: "s", sale_date: `${Y}-04-01`, total_sale_amount: 10_000, cost_basis: 30_000, gain_loss: -20_000, sale_type: "short_term", notes: "" }],
    });
    expect(loss.investment).toBe(-3_000);
    expect(loss.total).toBe(397_000);

    const dupArgs = {
      ...base,
      personalEntries: [w2],
      stockTransactions: [{ id: "s", sale_date: `${Y}-04-01`, total_sale_amount: 100_000, cost_basis: 80_000, gain_loss: 20_000, sale_type: "short_term", notes: "" }],
      investmentEntries: [{ id: "i", entry_date: `${Y}-04-01`, investment_income_type: "short_term_sale", asset_name_or_ticker: "VTI", sale_proceeds: 100_000, cost_basis: 80_000, taxable_amount: 20_000, notes: "" }],
    };
    const unconfirmed = buildReportsIncomeSummary(dupArgs);
    expect(unconfirmed.investment).toBe(40_000);
    const key = unconfirmed.investmentPosition.ambiguities.find((a) => a.type === "suspected_duplicate")!.confirmKey!;
    expect(buildReportsIncomeSummary({ ...dupArgs, confirmedDuplicateKeys: [key] }).investment).toBe(20_000);
  });
});
