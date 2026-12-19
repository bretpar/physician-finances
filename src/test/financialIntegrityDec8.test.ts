/**
 * December 8 audit — four confirmed financial integrity corrections.
 */
import { describe, it, expect } from "vitest";
import { buildConfirmMatchPatch, isImportedOnlyIncomeRow } from "@/lib/confirmMatchPatch";
import { computeBusinessSummary } from "@/lib/businessSummary";
import { buildReportsDataset, buildReportsTaxSummary, buildRecordedEstimatedPayments } from "@/lib/reportsDataset";
import { buildProfitLoss } from "@/lib/reportsProfitLoss";
import { buildReportsRetirement } from "@/lib/reportsRetirement";
import { applySameYearRefunds } from "@/lib/signedExpense";

// ── 1. Saved-paycheck overwrite protection ────────────────────────────────
describe("confirming a Planner match never overwrites a saved paycheck", () => {
  const planner = { gross_amount: 4_000, paycheck_amount: 4_000, federal_withholding: 0, retirement_401k: 100, taxes_withheld: 0, pre_tax_deductions: 0, additional_tax_reserve: 0 };
  const stream = { company: "Optum", source_id: "co1", ui_income_subtype: "w2" };
  const saved = {
    id: "ie1", company: "Optum", source_id: "co1", origin_type: "manual", income_date: "2026-11-14", notes: "Nov 14 pay",
    gross_amount: 5_000, paycheck_amount: 5_000, deposited_amount: 3_650, federal_withholding: 850, retirement_401k: 500,
    additional_tax_reserve: 0, state_withholding: 0,
  };
  const patchFor = (row: Record<string, unknown>) => buildConfirmMatchPatch({ existing: row, conversionId: "conv", plannerFields: planner, stream });
  const FIN = ["gross_amount", "paycheck_amount", "deposited_amount", "federal_withholding", "retirement_401k", "additional_tax_reserve", "state_withholding", "income_date", "notes"];

  it.each([
    ["blank company", { ...saved, company: "" }],
    ["retained plaid_import origin", { ...saved, origin_type: "plaid_import" }],
    ["linked transaction with a legacy Imported-from note", { ...saved, linked_transaction_id: "t1", notes: "Imported from Chase (personal account)" }],
    ["all three indicators together", { ...saved, company: "", origin_type: "plaid_import", linked_transaction_id: "t1", notes: "Imported from Chase" }],
  ])("%s: saved 5,000 gross, 850 withholding and 500 retirement stay; nothing financial is proposed", (_label, row) => {
    expect(isImportedOnlyIncomeRow(row)).toBe(false);
    const patch = patchFor(row);
    for (const k of FIN) expect(k in patch).toBe(false);
    const after = { ...row, ...patch } as Record<string, unknown>;
    expect(after.gross_amount).toBe(5_000);
    expect(after.federal_withholding).toBe(850);
    expect(after.retirement_401k).toBe(500);
    expect(after.origin_planner_conversion_id).toBe("conv");
  });

  it("an imported row whose withholding was saved as an explicit zero but whose gross was edited is preserved", () => {
    const row = { origin_type: "plaid_import", linked_transaction_id: "t1", notes: "Imported from Chase", company: "DFAS", gross_amount: 5_000, paycheck_amount: 5_000, deposited_amount: 3_650, federal_withholding: 0 };
    expect(patchFor(row).gross_amount).toBeUndefined();
    expect(patchFor(row).retirement_401k).toBeUndefined();
  });

  it("a blank-company saved paycheck only gains its missing identity", () => {
    const patch = patchFor({ ...saved, company: "", source_id: null });
    expect(patch.company).toBe("Optum");
    expect(patch.source_id).toBe("co1");
  });

  it("a genuine unedited bank import is still enriched", () => {
    const raw = { id: "ie2", company: "DFAS-CLEVELAND", origin_type: "plaid_import", linked_transaction_id: "t1", notes: "Imported from Chase (personal account)", gross_amount: 3_294.27, paycheck_amount: 3_294.27, deposited_amount: 3_294.27, needs_review: true };
    expect(isImportedOnlyIncomeRow(raw)).toBe(true);
    const after = { ...raw, ...patchFor(raw) } as Record<string, unknown>;
    expect(after.gross_amount).toBe(4_000);
    expect(after.retirement_401k).toBe(100);
    expect(after.deposited_amount).toBe(3_294.27);
    expect(after.company).toBe("Optum");
    // Once confirmed it is no longer a raw import: a second confirmation changes nothing financial.
    expect(isImportedOnlyIncomeRow(after)).toBe(false);
  });
});

// ── 2. Signed business expense refunds ────────────────────────────────────
describe("expense refunds reduce expenses", () => {
  const companies = [{ id: "c1", name: "Locums LLC", companyType: "1099_schedule_c" }];
  const tx = (id: string, type: string, amount: number, date: string, over: Record<string, unknown> = {}) => ({
    id, transaction_type: type, amount, transaction_date: date, source_id: "c1", entity: "Locums LLC",
    status: "active", source_type: "manual", category: type === "income" ? "Income" : "Supplies", ...over,
  });
  const fixture = [tx("i", "income", 100_000, "2026-02-01"), tx("e", "expense", 10_000, "2026-03-01"), tx("r", "expense", -2_000, "2026-04-01")];

  it("$100,000 revenue, $10,000 supplies, $2,000 refund: $8,000 net expense and $92,000 profit everywhere", () => {
    const summary = computeBusinessSummary({ transactions: fixture, companies, taxYear: 2026 }); // Business Activity, Dashboard
    expect(summary.txExpenses).toBe(8_000);
    expect(summary.profit).toBe(92_000);

    const d = buildReportsDataset({ taxYear: 2026, cutoff: "2026-12-31", companies, transactions: fixture }); // Annual summary, PDF, CSV
    expect(d.scheduleC.totalExpenses).toBe(8_000);
    expect(d.scheduleC.netProfit).toBe(92_000);
    expect(d.scheduleC.categories.find((c) => c.id === "supplies")!.amount).toBe(8_000);
    expect(d.scheduleC.deductibleExpenses).toBe(8_000);
    expect(d.appendix.find((a) => a.amount === -2_000)!.note).toMatch(/reduces/);

    const pl = buildProfitLoss({ transactions: fixture, companies, from: "2026-01-01", to: "2026-12-31" }); // Profit & Loss
    expect(pl.totalExpenses).toBe(8_000);
    expect(pl.netProfit).toBe(92_000);

    expect(applySameYearRefunds(fixture.filter((t) => t.transaction_type === "expense")).total).toBe(8_000); // Tax Overview reducers
  });

  it("a meals refund inherits the 50% treatment of the expense it reverses", () => {
    const d = buildReportsDataset({
      taxYear: 2026, cutoff: "2026-12-31", companies,
      transactions: [tx("i", "income", 100_000, "2026-02-01"), tx("m", "expense", 10_000, "2026-03-01", { category: "Meals" }), tx("mr", "expense", -2_000, "2026-03-05", { category: "Meals" })],
    });
    expect(d.scheduleC.deductibleExpenses).toBe(4_000);
    expect(d.scheduleC.adjustmentExpenses).toBe(4_000);
  });

  it("a refund with no matching same-year expense is flagged, not applied", () => {
    const rows = [tx("i", "income", 100_000, "2026-02-01"), tx("e", "expense", 500, "2026-03-01"), tx("old", "expense", -2_000, "2026-01-10")];
    const summary = computeBusinessSummary({ transactions: rows, companies, taxYear: 2026 });
    expect(summary.txExpenses).toBe(500);
    expect(summary.refundsNeedingReview).toBe(2_000);
    const d = buildReportsDataset({ taxYear: 2026, cutoff: "2026-12-31", companies, transactions: rows });
    expect(d.scheduleC.totalExpenses).toBe(500);
    expect(d.scheduleC.grossReceipts).toBe(100_000);
    expect(d.refundsNeedingReview).toEqual({ count: 1, amount: 2_000 });
    expect(d.notes.join(" ")).toMatch(/prior-year/);
    expect(buildProfitLoss({ transactions: rows, companies, from: "2026-01-01", to: "2026-12-31" }).refundsNeedingReview.amount).toBe(2_000);
  });

  it("a refund in another year or category does not reduce this one", () => {
    const rows = [tx("e", "expense", 10_000, "2026-03-01"), tx("r", "expense", -2_000, "2026-04-01", { category: "Travel" })];
    expect(applySameYearRefunds(rows).total).toBe(10_000);
  });
});

// ── 3. Liability, withholding and payments ────────────────────────────────
describe("each tax credit is applied exactly once", () => {
  it("$1,000 federal + $200 gross state; $80 + $20 withheld; $50 paid; $500 reserves", () => {
    const t = buildReportsTaxSummary({
      estimate: { federalTax: 1_000, seTax: { total: 0 }, niit: 0, personalStateTaxGross: 200, personalStateWithheldCredited: 20, totalTaxLiability: 1_180, federalWithheld: 80, stateWithheld: 20, remainingLiability: 1_050 },
      paymentsMade: 50, reserveSaved: 500,
    });
    expect(t.totalLiability).toBe(1_200);
    expect(t.state).toBe(200);
    expect(t.remaining).toBe(1_050);
    expect(t.fundingGap).toBe(550);
  });

  it("state withholding beyond the state tax is not credited against federal tax", () => {
    const t = buildReportsTaxSummary({ estimate: { federalTax: 1_000, seTax: { total: 0 }, niit: 0, personalStateTaxGross: 10, personalStateWithheldCredited: 10, totalTaxLiability: 1_000, federalWithheld: 0, stateWithheld: 50, remainingLiability: 1_000 }, paymentsMade: 0, reserveSaved: 0 });
    expect(t.remaining).toBe(1_000);
    expect(t.stateWithholdingNotCredited).toBe(40);
  });

  it("Q1 estimated payments of $50 stay $50; withholding is never added; cutoff and applied year hold", () => {
    const p = buildRecordedEstimatedPayments([
      { amount: 50, payment_date: "2026-04-10", applied_tax_year: 2026, applied_quarter: "Q1" },
      { amount: 900, payment_date: "2026-12-20", applied_tax_year: 2026, applied_quarter: "Q4" }, // after cutoff
      { amount: 700, payment_date: "2026-01-15", applied_tax_year: 2025, applied_quarter: "Q4" }, // applied to another year
    ], 2026, "2026-12-08");
    expect(p.byQuarter.Q1).toBe(50);
    expect(p.byQuarter.Q4).toBe(0);
    expect(p.total).toBe(50);
  });
});

// ── 4. Retirement owner-level reconciliation ──────────────────────────────
describe("owner-level standalone retirement uses the deduplicated records", () => {
  const companies = [{ id: "w2", name: "Hospital", companyType: "w2", employeeRole: "primary", payFrequency: "biweekly" }, { id: "c1", name: "Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" }];
  const pay = (id: string, date: string) => ({ id, source_id: "w2", company: "Hospital", income_date: date, paycheck_amount: 5_000, retirement_401k: 500, employer_retirement_contribution: 0, status: "received", is_actual: true });
  const one = (id: string, over: Record<string, unknown>) => ({ id, account_type: "401k", contribution_type: "employee", company_id: "w2", contribution_amount: 500, frequency: "one_time", contribution_date: "2026-03-01", start_date: "2026-03-01", ...over });
  const r = buildReportsRetirement({
    taxYear: 2026, cutoff: "2026-12-08", companies,
    paychecks: [pay("p1", "2026-03-01"), pay("p2", "2026-06-01")],
    contributions: [
      one("linked", { linked_income_entry_id: "p1" }),
      one("unlinked", { contribution_date: "2026-06-01", start_date: "2026-06-01" }),
      one("solo", { account_type: "solo_401k", company_id: "c1", contribution_amount: 3_000, contribution_date: "2026-09-01", start_date: "2026-09-01" }),
    ],
  });

  it("the $500 record linked to payroll is excluded", () => {
    expect(r.standaloneEmployee.recorded).toBe(3_000);
  });
  it("the $500 unlinked possible duplicate stays as a review item, not an added amount", () => {
    expect(r.standaloneEmployee.possibleDuplicate).toBe(500);
    expect(r.possibleDuplicateAmount).toBe(500);
  });
  it("paycheck deferrals are unchanged", () => {
    expect(r.lines.find((l) => /^W-2 paycheck deferrals/.test(l.label))!.amount).toBe(1_000);
  });
});
