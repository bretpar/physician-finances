/**
 * Accountant report — remaining material gaps after the December 7 audit:
 * recorded vs tax-adjusted profit, recorded retirement contributions,
 * range-driven Profit & Loss with signed corrections.
 */
import { describe, it, expect } from "vitest";
import { buildReportsDataset } from "@/lib/reportsDataset";
import { buildReportsRetirement } from "@/lib/reportsRetirement";
import { buildProfitLoss } from "@/lib/reportsProfitLoss";

const companies = [
  { id: "c1", name: "Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" },
  { id: "w2", name: "Hospital", companyType: "w2", employeeRole: "primary", payFrequency: "biweekly" },
  { id: "sp", name: "Spouse Clinic", companyType: "w2", employeeRole: "spouse" },
  { id: "k1", name: "Partners LP", companyType: "k1_partnership", k1TaxTreatment: "active_partnership", employeeRole: "primary" },
];
const tx = (id: string, type: string, amount: number, date: string, over: Record<string, unknown> = {}) => ({
  id, transaction_type: type, amount, transaction_date: date, source_id: "c1", entity: "Locums LLC",
  status: "active", source_type: "manual", category: type === "income" ? "Income" : "Supplies", ...over,
});

describe("recorded vs tax-adjusted business profit", () => {
  it("$100,000 revenue with $10,000 meals: recorded profit $90,000, tax-adjusted $95,000", () => {
    const d = buildReportsDataset({
      taxYear: 2026, cutoff: "2026-12-31", companies,
      transactions: [tx("i", "income", 100_000, "2026-02-01"), tx("m", "expense", 10_000, "2026-03-01", { category: "Meals" })],
    });
    const g = d.scheduleC;
    expect(g.netProfit).toBe(90_000);
    expect(g.deductibleExpenses).toBe(5_000);
    expect(g.adjustmentExpenses).toBe(5_000);
    expect(g.reviewExpenses).toBe(0); // the other 50% is not held out as potentially deductible
    expect(g.taxAdjustedProfit).toBe(95_000);
    expect(Object.fromEntries(g.reconciliation.map((r) => [r.key, r.amount]))).toEqual({
      recorded_income: 100_000, recorded_expenses: 10_000, recorded_profit: 90_000,
      deductible: 5_000, adjustments: 5_000, review: 0, tax_adjusted_profit: 95_000,
    });
    expect(d.notes.join(" ")).toMatch(/does not yet apply these deductibility adjustments/);
  });

  it("uncertain equipment is listed for review and never assumed deductible", () => {
    const g = buildReportsDataset({
      taxYear: 2026, cutoff: "2026-12-31", companies,
      transactions: [tx("i", "income", 20_000, "2026-02-01"), tx("e", "expense", 6_000, "2026-03-01", { category: "Medical Equipment" })],
    }).scheduleC;
    expect(g.netProfit).toBe(14_000);
    expect(g.reviewExpenses).toBe(6_000);
    expect(g.adjustmentExpenses).toBe(0);
    expect(g.taxAdjustedProfit).toBe(20_000);
  });
});

describe("recorded retirement contributions", () => {
  const pay = (id: string, date: string, over: Record<string, unknown> = {}) => ({
    id, source_id: "w2", company: "Hospital", income_date: date, paycheck_amount: 5_000,
    retirement_401k: 500, employer_retirement_contribution: 150, status: "received", is_actual: true, ...over,
  });
  const r = buildReportsRetirement({
    taxYear: 2026, cutoff: "2026-12-07", companies,
    paychecks: [
      pay("p1", "2026-03-01"),
      pay("p2", "2026-06-01"),
      pay("future", "2026-12-20"),
      pay("lastYear", "2025-06-01"),
      pay("pending", "2026-07-01", { origin_type: "planner_converted", needs_review: true }),
      pay("spouse", "2026-04-01", { source_id: "sp", company: "Spouse Clinic", retirement_401k: 300, employer_retirement_contribution: 0 }),
      pay("biz", "2026-05-01", { source_id: "c1", company: "Locums LLC", retirement_401k: 1_000, employer_retirement_contribution: 2_000 }),
      pay("part", "2026-05-02", { source_id: "k1", company: "Partners LP", retirement_401k: 0, employer_retirement_contribution: 700 }),
    ],
    contributions: [
      { id: "s1", account_type: "solo_401k", contribution_type: "employer", company_id: "c1", contribution_amount: 4_000, frequency: "one_time", contribution_date: "2026-09-01", start_date: "2026-09-01" },
      { id: "s2", account_type: "roth_ira", contribution_type: "personal", company_id: null, contribution_amount: 7_000, frequency: "one_time", contribution_date: "2026-02-01", start_date: "2026-02-01" },
      { id: "s3", account_type: "solo_401k", contribution_type: "employee", company_id: "c1", contribution_amount: 9_000, frequency: "one_time", contribution_date: "2026-12-30", start_date: "2026-12-30" },
      { id: "mirror", account_type: "401k", contribution_type: "employee", company_id: "w2", contribution_amount: 500, frequency: "one_time", contribution_date: "2026-03-01", start_date: "2026-03-01", linked_income_entry_id: "p1" },
    ],
  });
  const line = (earner: string, label: RegExp) => r.lines.find((l) => l.earner === earner && label.test(l.label));

  it("includes paycheck deferrals and employer money through the cutoff only", () => {
    expect(line("taxpayer", /^W-2 paycheck deferrals/)!.amount).toBe(1_000); // p1 + p2; future, last year, pending excluded
    expect(line("taxpayer", /^W-2 employer contributions/)!.amount).toBe(300);
  });

  it("separates taxpayer and spouse, employee and employer", () => {
    expect(line("spouse", /^W-2 paycheck deferrals/)!.amount).toBe(300);
    expect(r.byEarner.find((e) => e.earner === "spouse")).toMatchObject({ employee: 300, employer: 0 });
  });

  it("includes 1099 / Solo 401(k) and partnership amounts with standalone records, future ones excluded", () => {
    expect(line("taxpayer", /^1099 \/ Solo 401\(k\) employee contributions/)!.amount).toBe(1_000);
    expect(line("taxpayer", /^1099 \/ Solo 401\(k\) employer contributions \(recorded with pay\)/)!.amount).toBe(2_000);
    expect(line("taxpayer", /standalone Solo 401\(k\)/)!.amount).toBe(4_000);
    expect(line("taxpayer", /^Partnership employer contributions/)!.amount).toBe(700);
    expect(r.lines.some((l) => l.amount === 9_000)).toBe(false);
  });

  it("classifies Roth where the record establishes it and counts a linked payroll mirror once", () => {
    expect(line("not_recorded", /Roth IRA/)).toMatchObject({ amount: 7_000, treatment: "Roth (after-tax)" });
    expect(r.employeeTotal).toBe(2_300);
    expect(r.employerTotal).toBe(7_000);
    expect(r.iraTotal).toBe(7_000);
  });
});

describe("Profit & Loss follows the selected range", () => {
  const base = {
    companies,
    transactions: [
      tx("i26", "income", 10_000, "2026-03-10"),
      tx("e26", "expense", 1_000, "2026-03-11"),
      tx("refund", "expense", -200, "2026-04-01"),
      tx("i27", "income", 5_000, "2027-01-15"),
    ],
    mileageEntries: [
      { company_id: "c1", year: 2026, month: 3, miles: 100 }, // $0.725
      { company_id: "c1", year: 2026, month: 8, miles: 100 }, // $0.76
      { company_id: "c1", year: 2027, month: 1, miles: 100 },
    ],
    homeOfficeDeductions: [
      { company_id: "c1", tax_year: 2026, include_in_tax_calculation: true, status: "active", allowed_amount: 600 },
      { company_id: "c1", tax_year: 2027, include_in_tax_calculation: true, status: "active", allowed_amount: 999 },
    ],
  };

  it("a 2026 range opened in 2027 uses 2026 mileage at 2026 rates and 2026 home office", () => {
    const pl = buildProfitLoss({ ...base, from: "2026-01-01", to: "2026-12-31" });
    expect(pl.grossIncome).toBe(10_000);
    expect(pl.mileageDeduction).toBe(148.5);
    expect(pl.homeOfficeDeduction).toBe(600);
    expect(pl.totalExpenses).toBe(800 + 148.5 + 600);
    expect(pl.netProfit).toBe(10_000 - 1_548.5);
  });

  it("only the months inside the range count toward mileage", () => {
    expect(buildProfitLoss({ ...base, from: "2026-03-01", to: "2026-03-31" }).mileageDeduction).toBe(72.5);
  });

  it("keeps the sign of a refund instead of adding it as an expense", () => {
    const pl = buildProfitLoss({ ...base, from: "2026-01-01", to: "2026-12-31" });
    expect(pl.byCategory["Supplies"]).toBe(800);
    expect(pl.expenseCredits).toBe(200);
  });
});
