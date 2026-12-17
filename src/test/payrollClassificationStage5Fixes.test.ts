import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withPayrollDetail } from "@/lib/payrollDetail";
import { buildReportsRetirement } from "@/lib/reportsRetirement";
import { computeRetirementSavingsSummary } from "@/lib/taxSavingsDeductions";
import { ledgerRetirementAmounts, retirementLedgerEntriesForYear, ytdDeferralResidual } from "@/lib/ytdClassifiedPayroll";

/** Stage 5 release blockers: Reports count year-to-date ledger copies; Tax Savings retirement stays in its financial year. */

const companies: any[] = [{ id: "cA", name: "VA Medical Center", companyType: "w2", payFrequency: "biweekly" }];
const paycheck = (over: Record<string, unknown>): any => ({
  id: "p1", income_date: "2026-03-13", paycheck_amount: 5000, gross_amount: 5000, retirement_401k: 400,
  employer_retirement_contribution: 0, is_actual: true, include_in_tax_estimate: true, include_in_cash_flow: true,
  status: "received", income_type: "w2_user", source_id: "cA", company: "VA Medical Center", notes: "", ...over,
});
/** A year-to-date summary's ledger copy exactly as `useYtdCatchup` saves it. */
const ledgerCopy = (over: Record<string, unknown>): any => paycheck({
  is_actual: true, include_in_tax_estimate: false, include_in_cash_flow: false, status: "received",
  origin_type: "ytd_catchup", entry_kind: "ytd_catchup", ...over,
});
const report = (paychecks: any[], extra: Record<string, unknown> = {}) =>
  buildReportsRetirement({ taxYear: 2026, cutoff: "2026-12-16", companies, paychecks, contributions: [], ...extra });

describe("Reports: year-to-date ledger copies saved outside the tax estimate", () => {
  const summaryNotes = withPayrollDetail("", { ret: { roth_401k: 1000 } });
  const recorded = paycheck({ id: "p2", retirement_401k: 400 });
  const residual = ytdDeferralResidual({ retirement_401k: 4000, notes: summaryNotes }, [recorded]);
  const ytdSummaries = [{ id: "y1", retirement: residual.traditional, rothRetirement: residual.sharedRoth }];
  const copy = ledgerCopy({ id: "m1", income_date: "2026-06-30", paycheck_amount: 60000, gross_amount: 60000, retirement_401k: 4000, notes: summaryNotes, linked_ytd_catchup_id: "y1" });

  it("the overlapping summary reports $4,000: $3,000 pre-tax and $1,000 Roth, counted once", () => {
    const r = report([copy, recorded], { ytdSummaries });
    expect(r.employeeTotal).toBe(4000);
    expect(r.employeePretaxTotal).toBe(3000);
    expect(r.employeeRothTotal).toBe(1000);
    expect(r.total).toBe(4000);
  });

  it("QA2 2026: a $30,000 summary recorded only on its ledger copy reports $30,000", () => {
    const qa2 = ledgerCopy({ id: "m2", income_date: "2026-11-30", retirement_401k: 30000, linked_ytd_catchup_id: "y2" });
    const r = report([qa2, paycheck({ id: "old", income_date: "2025-11-28", retirement_401k: 31200 })], { ytdSummaries: [{ id: "y2", retirement: 30000, rothRetirement: 0 }] });
    expect(r.employeeTotal).toBe(30000);
    expect(r.employeePretaxTotal).toBe(30000);
  });

  it("other rows saved outside the tax estimate stay out, and so does a copy whose summary the estimate does not count", () => {
    const excluded = paycheck({ id: "x1", include_in_tax_estimate: false, retirement_401k: 900 });
    expect(report([excluded, recorded], { ytdSummaries }).employeeTotal).toBe(400);
    expect(report([copy, recorded], { ytdSummaries: [] }).employeeTotal).toBe(400);
    expect(report([copy, recorded]).employeeTotal).toBe(400);
    // After the reporting cutoff, or merged away: still out.
    expect(report([{ ...copy, income_date: "2026-12-31" }, recorded], { ytdSummaries }).employeeTotal).toBe(400);
    expect(report([{ ...copy, status: "merged" }, recorded], { ytdSummaries }).employeeTotal).toBe(400);
  });

  it("the ledger copy adds retirement money only: the report still reads income with its own exclusion", () => {
    expect(readFileSync("src/lib/reportsIncomeSummary.ts", "utf8")).toContain("e.include_in_tax_estimate !== false");
    const lib = readFileSync("src/lib/reportsRetirement.ts", "utf8");
    expect(lib).toContain("e.include_in_tax_estimate === false && !isReconciledYtdLedgerCopy(e, args.ytdSummaries)");
    expect(lib).toContain("wages: e.include_in_tax_estimate === false ? 0 : num(e.paycheck_amount)");
  });
});

describe("Tax Savings: retirement deductions belong to the selected financial year", () => {
  // QA2: $30,000 on the 2026 summary's ledger copy, $31,200 of 2025 paychecks, one 2027 paycheck.
  const ledger = [
    ledgerCopy({ id: "m2", income_date: "2026-11-30", retirement_401k: 30000, linked_ytd_catchup_id: "y2" }),
    ...Array.from({ length: 26 }, (_, i) => paycheck({ id: `2025-${i}`, income_date: `2025-${String(1 + Math.floor(i / 2.2)).padStart(2, "0")}-15`, retirement_401k: 1200 })),
    paycheck({ id: "2027-1", income_date: "2027-01-08", retirement_401k: 1000, employer_retirement_contribution: 250 }),
    paycheck({ id: "none", income_date: "2026-05-01", retirement_401k: 0 }),
  ];
  const summaries = { 2026: [{ id: "y2", retirement: 30000, rothRetirement: 0 }], 2025: [], 2027: [] } as Record<number, any[]>;
  const deduction = (year: number) => {
    const entries = retirementLedgerEntriesForYear(ledger, year);
    const amounts = entries.map((e) => ledgerRetirementAmounts(e, summaries[year]));
    return computeRetirementSavingsSummary({
      standaloneAnnualizedTotal: 0,
      paycheckEmployeeTotal: amounts.reduce((s, a) => s + a.employee, 0),
      paycheckEmployeePretaxTotal: amounts.reduce((s, a) => s + a.pretax, 0),
      paycheckEmployerTotal: entries.reduce((s, e) => s + (Number(e.employer_retirement_contribution) || 0), 0),
    });
  };

  it("2026 deducts $30,000, not $61,200, and saves $9,600 at 32%, not $19,584", () => {
    const all = ledger.reduce((s, e) => s + Number(e.retirement_401k), 0);
    expect(all - 1000).toBe(61200); // what the unscoped card added up for 2025 + 2026
    const s = deduction(2026);
    expect(s.personalDeduction).toBe(30000);
    expect(s.personalDeduction * 0.32).toBe(9600);
    expect(61200 * 0.32).toBe(19584);
  });

  it("each year keeps its own records", () => {
    expect(deduction(2025).personalDeduction).toBe(31200);
    expect(deduction(2027)).toMatchObject({ personalDeduction: 1000, employerTotal: 250, contributionTotal: 1250 });
    expect(retirementLedgerEntriesForYear(ledger, 2026).map((e) => e.id)).toEqual(["m2"]);
    expect(retirementLedgerEntriesForYear(null, 2026)).toEqual([]);
  });

  it("the Tax Savings page scopes its paycheck retirement money to the selected year", () => {
    const page = readFileSync("src/pages/Mileage.tsx", "utf8");
    expect(page).toContain("retirementLedgerEntriesForYear(incomeEntries, currentYear)");
    expect(page).toContain("}, [incomeEntries, reconciledYtd, currentYear, uncountedRetirementRecords]);");
  });
});
