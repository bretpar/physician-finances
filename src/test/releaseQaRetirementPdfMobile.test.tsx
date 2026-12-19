/**
 * Codex release QA (after 258dcba0): one retirement selection on every surface,
 * standalone contributions named by company, excess Social Security in the Tax
 * Preparation PDF, and phone-width rows that wrap labels but never amounts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const textCalls: Array<string | string[]> = [];
const tableBodies: any[][][] = [];
vi.mock("jspdf", () => {
  class FakeDoc {
    internal = { pageSize: { getWidth: () => 612, getHeight: () => 792 }, getNumberOfPages: () => 1 };
    setFont() {} setFontSize() {} setTextColor() {} setDrawColor() {} setFillColor() {} setLineWidth() {}
    line() {} roundedRect() {} rect() {} addPage() {} setPage() {} save() {}
    getNumberOfPages() { return 1; }
    /** ~4.6pt per character at the 8pt label size. */
    splitTextToSize(t: string, width: number) {
      const max = Math.max(1, Math.floor(width / 4.6));
      const lines: string[] = [];
      let line = "";
      for (const word of t.split(" ")) {
        if (line && (line + " " + word).length > max) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
      }
      if (line) lines.push(line);
      return lines;
    }
    text(t: string | string[]) { textCalls.push(t); }
    output(kind: string) { return kind === "blob" ? new Blob(["pdf"], { type: "application/pdf" }) : ""; }
  }
  return { default: FakeDoc };
});
vi.mock("jspdf-autotable", () => ({ default: (_doc: unknown, opts: { body: any[][] }) => { tableBodies.push(opts.body); } }));

import { exportTaxPrepPdf, type TaxPrepPdfInput } from "@/lib/taxPrepPdf";
import { buildReportsTaxSummary } from "@/lib/reportsDataset";
import { buildReportsRetirement } from "@/lib/reportsRetirement";
import { resolveLineageForTaxContext } from "@/lib/lineageContext";
import { describeUncountedRetirement, findUncountedRetirementRecords, selectLinkedEnrichmentEntries } from "@/lib/taxRecordSelection";
import { splitRetirementDeduction } from "@/lib/taxBreakdownReconciliation";
import AgiReconciliationPanel from "@/components/tax-breakdown/AgiReconciliationPanel";
import type { TaxBreakdownResult } from "@/hooks/useTaxBreakdown";

// ── 1. The May 7 record: planned $6,840 payment with a $750 employee
// contribution, merged into three bank deposits; the surviving $3,180 deposit
// carries its own income entry with withholding saved on it, so two records
// compete to be the payment and nothing is settled automatically.
const tx = (over: Record<string, unknown>): any => ({
  transaction_type: "income", entity: "WWEP", source_id: "wwep", company_type: "1099_schedule_c",
  transaction_date: "2026-05-07", excluded_from_reports: false, ...over,
});
const entry = (over: Record<string, unknown>): any => ({
  company: "WWEP", source_id: "wwep", income_type: "1099", income_date: "2026-05-07", status: "received",
  is_actual: true, include_in_tax_estimate: true, retirement_401k: 0, employer_retirement_contribution: 0, ...over,
});
const history = [
  tx({ id: "planned", amount: 6840, status: "merged", source_type: "merged", linked_group_id: "g1" }),
  tx({ id: "dep-3360", amount: 3360, status: "merged", source_type: "plaid", linked_group_id: "g1" }),
  tx({ id: "dep-3180", amount: 3180, status: "active", source_type: "plaid", linked_group_id: "g1" }),
  tx({ id: "dep-300", amount: 300, status: "merged", source_type: "plaid", linked_group_id: "g1" }),
  // A second payment whose lineage IS proven: saved Net Received equals the surviving deposit.
  tx({ id: "planned-2", amount: 10000, status: "merged", source_type: "manual", linked_group_id: "g2", transaction_date: "2026-06-05" }),
  tx({ id: "dep-9000", amount: 9000, status: "active", source_type: "plaid", linked_group_id: "g2", transaction_date: "2026-06-05" }),
];
const stranded = entry({ id: "e-may", linked_transaction_id: "planned", paycheck_amount: 6840, deposited_amount: 0, retirement_401k: 750 });
const survivorEntry = entry({ id: "e-dep", linked_transaction_id: "dep-3180", paycheck_amount: 3180, deposited_amount: 300, federal_withholding: 400 });
const proven = entry({ id: "e-june", linked_transaction_id: "planned-2", paycheck_amount: 10000, deposited_amount: 9000, retirement_401k: 1000, income_date: "2026-06-05" });
const allEntries = [stranded, survivorEntry, proven];
const active = history.filter((t) => t.status === "active");

function selection(entries = allEntries) {
  // The estimate's own steps: active-only counted entries, then merge lineage.
  const activeIds = new Set(active.map((t) => t.id));
  const lineage = resolveLineageForTaxContext({
    activeTransactions: active, transactionHistory: history, allIncomeEntries: entries,
    countedIncomeEntries: entries.filter((e) => activeIds.has(e.linked_transaction_id)),
  });
  const uncounted = findUncountedRetirementRecords({
    allIncomeEntries: entries, transactionHistory: history,
    countedIncomeEntries: lineage.incomeEntries, countedTransactions: lineage.transactions, taxYear: 2026,
  });
  return { lineage, uncounted };
}

describe("Retirement money on a merged payment record", () => {
  it("is left out by the canonical selection and reported with its reason, never added", () => {
    const { lineage, uncounted } = selection();
    const counted = selectLinkedEnrichmentEntries(lineage.incomeEntries as any[], lineage.transactions as any[]);
    expect(counted.reduce((s, e: any) => s + Number(e.retirement_401k || 0), 0)).toBe(1000);
    expect(uncounted).toEqual([{
      incomeEntryId: "e-may", companyId: "wwep", companyName: "WWEP", date: "2026-05-07",
      employee: 750, employer: 0, reason: "merged_payment_unconfirmed",
    }]);
  });

  it("does not flag a merged payment whose lineage is proven: it is counted once", () => {
    const { lineage, uncounted } = selection();
    expect(lineage.incomeEntries.some((e: any) => e.id === "e-june")).toBe(true);
    expect(uncounted.some((r) => r.incomeEntryId === "e-june")).toBe(false);
  });

  it("stays in its own tax year and ignores entries that carry no retirement money", () => {
    const { uncounted } = selection([{ ...stranded, income_date: "2025-05-07" }, survivorEntry, { ...stranded, id: "e-none", retirement_401k: 0 }]);
    expect(uncounted).toEqual([]);
  });

  it("Reports discloses it in a note and keeps every total unchanged", () => {
    const companies: any[] = [{ id: "wwep", name: "WWEP", companyType: "1099_schedule_c" }];
    const { lineage, uncounted } = selection();
    const paychecks = selectLinkedEnrichmentEntries(lineage.incomeEntries as any[], lineage.transactions as any[]);
    const base = { taxYear: 2026, cutoff: "2026-12-17", companies, paychecks, contributions: [] };
    const without = buildReportsRetirement(base);
    const withNote = buildReportsRetirement({ ...base, uncountedRecords: uncounted });
    expect(withNote.employeeTotal).toBe(1000);
    expect(withNote.total).toBe(without.total);
    expect(withNote.notes.filter((n) => n.startsWith("Recorded but not counted"))).toEqual([describeUncountedRetirement(uncounted)]);
    expect(describeUncountedRetirement(uncounted)).toContain("$750.00 employee for WWEP dated 2026-05-07");
    expect(buildReportsRetirement({ ...base, cutoff: "2026-04-30", uncountedRecords: uncounted }).notes.some((n) => n.startsWith("Recorded but not counted"))).toBe(false);
    expect(describeUncountedRetirement([])).toBeNull();
  });
});

// ── 2. Standalone contributions keep their company line.
describe("Retirement deduction detail", () => {
  const detail = {
    selfEmployedEmployer: [{ companyName: "WWEP", amount: 5_000 }],
    employeeByCompany: [{ companyName: "WWEP", amount: 3_725 }, { companyName: "Optum", amount: 2_000 }],
    standaloneEmployeeByCompany: [{ companyName: "WWEP", amount: 500 }],
    recordedNotDeducted: [{ companyName: "WWEP", amount: 750 }],
  };

  it("attributes a standalone employee contribution to its company, with nothing left as 'other'", () => {
    const s = splitRetirementDeduction({ retirement401k: 11_225, retirementDetail: detail });
    expect(s.selfEmployedEmployer).toBe(5_000); // the verified Solo 401(k) employer deduction
    expect(s.employee).toBe(6_225);
    expect(s.standaloneCompanies).toEqual([{ companyName: "WWEP", amount: 500 }]);
    expect(s.unattributed).toBe(0);
    expect(s.limitAdjustment).toBe(0);
  });

  it("names a genuine annual-limit adjustment separately from standalone money", () => {
    const s = splitRetirementDeduction({ retirement401k: 10_725, retirementDetail: detail });
    expect(s.limitAdjustment).toBe(-500);
    expect(s.unattributed).toBe(0);
    const sum = [...s.employeeCompanies, ...s.standaloneCompanies].reduce((t, c) => t + c.amount, 0);
    expect(sum + s.limitAdjustment + s.unattributed).toBe(s.employee);
  });

  it("keeps recorded-but-not-deducted money out of every sum", () => {
    const s = splitRetirementDeduction({ retirement401k: 11_225, retirementDetail: detail });
    expect(s.recordedNotDeducted).toEqual([{ companyName: "WWEP", amount: 750 }]);
    expect(s.employee + s.selfEmployedEmployer).toBe(11_225);
  });

  const panelData = (retirement401k: number) => ({
    mode: "actual", totalReturnIncomeBeforeAdjustments: 200_000, w2PreTaxDeductions: 0, w2TaxableIncomeBase: 0,
    preTaxDeductions: 0, retirement401k, healthInsuranceDeduction: 0, studentLoanInterestDeduction: 0,
    seDeductibleHalf: 0, agi: 200_000 - retirement401k, deductionApplied: 0, totalTaxableIncome: 200_000 - retirement401k,
    plannedRetirement: 0, deductionSourceBreakdown: "", actualHealthInsuranceDeduction: 0,
    projectedHealthInsuranceDeduction: 0, seTax: { netSEIncome: 0, seBase: 0, total: 0 }, retirementDetail: detail,
  }) as unknown as TaxBreakdownResult;

  it("shows the company line and the not-deducted line, and no catch-all label", () => {
    render(<AgiReconciliationPanel data={panelData(11_225)} />);
    fireEvent.click(screen.getByText("Retirement contributions"));
    expect(screen.getByText("WWEP — contributed outside payroll")).toBeInTheDocument();
    expect(screen.getByText(/Recorded but not deducted — WWEP/)).toBeInTheDocument();
    expect(screen.queryByText("Other contributions and annual-limit adjustments")).toBeNull();
    expect(screen.queryByText(/Annual-limit adjustment/)).toBeNull();
  });

  it("wraps labels and keeps every amount on one line at phone widths", () => {
    render(<AgiReconciliationPanel data={panelData(10_725)} />);
    fireEvent.click(screen.getByText("Retirement contributions"));
    const label = screen.getByText(/Annual-limit adjustment/);
    expect(label.className).toContain("break-words");
    const amount = label.nextElementSibling as HTMLElement;
    expect(amount.textContent).toBe("-$500.00");
    expect(amount.className).toContain("whitespace-nowrap");
    expect(screen.getByRole("button", { name: /AGI then flows into taxable income/ }).className).toContain("whitespace-normal");
  });
});

// ── 3. Tax Preparation PDF.
describe("Tax Preparation PDF: excess Social Security credit and headings", () => {
  const summary = buildReportsTaxSummary({
    estimate: { federalTax: 60_000, seTax: { total: 8_000 }, niit: 0, totalTaxLiability: 68_000, federalWithheld: 30_000, stateWithheld: 0, excessSocialSecurityCredit: 1_250, remainingLiability: 36_750 },
    paymentsMade: 12_000, paymentsByJurisdiction: { federal: 12_000, state: 0, unknown: 0 }, reserveSaved: 0,
  });
  const input = (tax: TaxPrepPdfInput["tax"]): TaxPrepPdfInput => ({
    taxYear: "2026", companyLabel: "All Companies", filingStatus: "single", taxableIncome: 200_000, effectiveRatePercent: 20,
    income: { w2: 200_000, income1099: 0, k1: 0, k1Active: 0, k1Passive: 0, investment: 0, interest: 0, dividend: 0, total: 200_000 },
    business: { grossReceipts: 0, categories: [], totalExpenses: 0, netProfit: 0 },
    deductions: { hsa: 0, retirement401k: 0, mileage: 0, homeOffice: 0, healthcare: 0 },
    tax, quarters: [],
  });
  const flat = () => textCalls.flatMap((t) => (Array.isArray(t) ? t : [t]));
  const totals = () => tableBodies.flat().map((row) => row.map((c) => (typeof c === "string" ? c : c?.content ?? "")));
  beforeEach(() => { textCalls.length = 0; tableBodies.length = 0; });

  it("payment and credit rows reconcile to the remaining balance", () => {
    expect(summary.remaining).toBe(68_000 - 30_000 - 1_250 - 12_000);
  });

  it("shows the credit in the opening summary and in the annual totals", () => {
    exportTaxPrepPdf(input(summary as TaxPrepPdfInput["tax"]));
    const text = flat();
    expect(text).toContain("EXCESS SOCIAL SECURITY CREDIT");
    expect(text.some((t) => /^\$1,250(\.00)?$/.test(t))).toBe(true);
    const row = totals().find((r) => r[0] === "Excess Social Security credit (several employers)");
    expect(row?.[1]).toMatch(/^\$1,250(\.00)?$/);
  });

  it("leaves the credit out when there is none", () => {
    exportTaxPrepPdf(input({ ...(summary as TaxPrepPdfInput["tax"]), excessSocialSecurityCredit: 0 }));
    expect(flat()).not.toContain("EXCESS SOCIAL SECURITY CREDIT");
    expect(totals().some((r) => String(r[0]).startsWith("Excess Social Security"))).toBe(false);
  });

  it("wraps the estimated-payments heading inside its card instead of clipping it", () => {
    exportTaxPrepPdf(input(summary as TaxPrepPdfInput["tax"]));
    const heading = textCalls.find((t) => Array.isArray(t) && t.join(" ") === "ESTIMATED PAYMENTS MADE (FEDERAL + STATE + NOT CLASSIFIED)") as string[];
    expect(heading.length).toBeGreaterThan(1);
    const cardInner = (612 - 2 * 40 - 24) / 3 - 24;
    for (const line of heading) expect(line.length * 4.6).toBeLessThanOrEqual(cardInner + 4.6);
  });
});
