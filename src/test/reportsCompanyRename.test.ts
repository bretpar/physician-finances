/**
 * Reports after a company rename: records keep the name they were saved with,
 * so every report follows the saved company id and shows the current name.
 */
import { describe, it, expect } from "vitest";
import { buildReportCompanyResolver } from "@/lib/reportsCompany";
import { buildProfitLoss } from "@/lib/reportsProfitLoss";
import { buildReportsDataset } from "@/lib/reportsDataset";
import { buildReportsIncomeSummary } from "@/lib/reportsIncomeSummary";

const Y = 2026;
const OLD = "Old Practice", NEW = "Renamed Practice LLC";
const company = (name: string) => [
  { id: "biz", name, companyType: "1099_schedule_c" },
  { id: "w2", name: "Hospital", companyType: "w2" },
];
const tx = (id: string, type: string, amount: number, date: string, over: Record<string, unknown> = {}) => ({
  id, transaction_type: type, amount, transaction_date: date, source_id: "biz", entity: OLD,
  status: "active", source_type: "manual", category: type === "income" ? "Income" : "Supplies", ...over,
});
// History saved under the old name, plus rows saved after the rename and one
// older record that carries only a name.
const history = [
  tx("i1", "income", 9_000, `${Y}-02-01`),
  tx("i2", "income", 6_500, `${Y}-05-01`),
  tx("e1", "expense", 1_200, `${Y}-03-01`),
  tx("e2", "expense", 300, `${Y}-06-01`, { category: "Office expense" }),
];
const afterRename = [
  ...history,
  tx("i3", "income", 2_000, `${Y}-09-01`, { entity: NEW }),
  tx("e3", "expense", 150, `${Y}-09-02`, { entity: NEW }),
];
const mileage = [{ company_id: "biz", year: Y, month: 4, miles: 100, deduction_amount: 70 }];

function reports(name: string, rows: any[], filter: string) {
  const companies = company(name);
  const pl = buildProfitLoss({ transactions: rows, companies, company: filter, from: `${Y}-01-01`, to: `${Y}-12-31`, mileageEntries: mileage });
  const d = buildReportsDataset({ taxYear: Y, cutoff: `${Y}-12-31`, transactions: rows, companies, companyFilter: filter, mileageEntries: mileage });
  const income = buildReportsIncomeSummary({ taxYear: Y, cutoff: d.cutoff, companyFilter: filter, transactions: d.eligibleTransactions, transactionsPrefiltered: true, personalEntries: [], companies });
  return {
    pl: { grossIncome: pl.grossIncome, totalExpenses: pl.totalExpenses, netProfit: pl.netProfit, byCategory: pl.byCategory },
    tax: { gross: d.scheduleC.grossReceipts, expenses: d.scheduleC.totalExpenses, income1099: income.income1099, rows: d.appendix.length },
  };
}

describe("Reports after renaming a 1099 company", () => {
  it("keeps identical Profit & Loss and Annual Tax Summary totals before and after the rename", () => {
    const before = reports(OLD, history, "all");
    const after = reports(NEW, history, "all");
    expect(before.pl.grossIncome).toBe(15_500);
    expect(before.pl.totalExpenses).toBeGreaterThanOrEqual(1_500);
    expect(after).toEqual(before);
    // Filtered to the company itself: the new name selects the same history.
    expect(reports(NEW, history, NEW)).toEqual(reports(OLD, history, OLD));
    expect(reports(NEW, history, NEW)).toEqual(before);
  });

  it("adds records saved under either name to one company", () => {
    const all = reports(NEW, afterRename, NEW);
    expect(all.pl.grossIncome).toBe(17_500);
    expect(all.tax.gross).toBe(17_500);
    expect(all.tax.income1099).toBe(17_500);
    expect(all.pl.totalExpenses).toBe(reports(NEW, history, NEW).pl.totalExpenses + 150);
    expect(all.tax.rows).toBe(6);
  });

  it("lists the renamed company once, under its current name", () => {
    const options = buildReportCompanyResolver(company(NEW)).options(afterRename);
    expect(options).toEqual(["Hospital", NEW]);
  });

  it("still places older records that carry only a name, and never moves them to another company", () => {
    const companies = company(NEW);
    const r = buildReportCompanyResolver(companies);
    // No saved id: matched by name, tolerant of case and spacing.
    expect(r.companyOf({ entity: ` ${NEW.toUpperCase()} ` })?.id).toBe("biz");
    // A saved id no company matches falls back to the saved name.
    expect(r.companyOf({ source_id: "gone", entity: "Hospital" })?.id).toBe("w2");
    // The old name with no id matches no company: listed on its own, not guessed.
    expect(r.companyOf({ entity: OLD })).toBeUndefined();
    expect(r.options([{ entity: OLD }])).toEqual(["Hospital", OLD, NEW]);
    expect(r.options([{ entity: "Unassigned" }])).toEqual(["Hospital", NEW]);
    // The saved id wins over a saved name that belongs to a different company.
    expect(r.nameOf({ source_id: "biz", entity: "Hospital" })).toBe(NEW);
  });
});
