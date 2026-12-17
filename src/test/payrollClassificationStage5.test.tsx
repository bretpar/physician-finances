import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import IncomeSourceCards from "@/components/tax-breakdown/IncomeSourceCards";
import { withPayrollDetail } from "@/lib/payrollDetail";
import { buildReportsRetirement } from "@/lib/reportsRetirement";
import { computeRetirementRoomView } from "@/lib/retirementRoomView";
import { ledgerRetirementAmounts, ytdDeferralResidual } from "@/lib/ytdClassifiedPayroll";

/** Stage 5: Reports, Tax Overview and the Retirement Planner read the same classified, reconciled retirement money. */

const companies: any[] = [{ id: "cA", name: "VA Medical Center", companyType: "w2", payFrequency: "biweekly" }];
const paycheck = (over: Record<string, unknown>): any => ({
  id: "p1", income_date: "2026-03-13", paycheck_amount: 5000, gross_amount: 5000, retirement_401k: 400,
  employer_retirement_contribution: 0, is_actual: true, status: "received", income_type: "w2_user", source_id: "cA",
  company: "VA Medical Center", notes: "", ...over,
});
const report = (paychecks: any[], extra: Record<string, unknown> = {}) =>
  buildReportsRetirement({ taxYear: 2026, cutoff: "2026-12-16", companies, paychecks, contributions: [], ...extra });

describe("Reports: classified retirement contributions", () => {
  it("lists traditional and Roth separately; both are employee contributions, only traditional is pre-tax", () => {
    const r = report([paycheck({ retirement_401k: 400, employer_retirement_contribution: 250, notes: withPayrollDetail("", { ret: { roth_401k: 100 } }) })]);
    expect(r.employeeTotal).toBe(400);
    expect(r.employeePretaxTotal).toBe(300);
    expect(r.employeeRothTotal).toBe(100);
    expect(r.employerTotal).toBe(250);
    expect(r.total).toBe(650);
    const employee = r.lines.filter((l) => l.side === "employee");
    expect(employee.map((l) => [l.label, l.amount])).toEqual([
      ["W-2 paycheck deferrals (employee)", 300],
      ["W-2 paycheck Roth deferrals (employee)", 100],
    ]);
    expect(employee[1].treatment).toMatch(/^Roth/);
  });

  it("a paycheck with no Roth recorded stays one pre-tax line, as before", () => {
    const r = report([paycheck({})]);
    expect(r.lines.map((l) => [l.label, l.amount])).toEqual([["W-2 paycheck deferrals (employee)", 400]]);
    expect(r.employeeRothTotal).toBe(0);
    expect(r.employeePretaxTotal).toBe(400);
  });

  it("the VA paycheck: pension and employer pension funding stay out of every retirement total", () => {
    const r = report([paycheck({
      paycheck_amount: 12979.2, retirement_401k: 648.96, employer_retirement_contribution: 648.96,
      notes: withPayrollDetail("", { ret: { traditional_tsp: 648.96 }, pension: 571.08, employerDb: 2063.69, postTax: 54.4 }),
    })]);
    expect(r.employeeTotal).toBe(648.96);
    expect(r.employeePretaxTotal).toBe(648.96);
    expect(r.employerTotal).toBe(648.96);
    expect(r.total).toBe(1297.92);
    expect(r.pension).toEqual({ employee: 571.08, employer: 2063.69, employeeInSummaries: 0, employerInSummaries: 0 });
    expect(r.notes.some((n) => n.includes("$571.08") && n.includes("$2,063.69"))).toBe(true);
  });

  it("a year-to-date summary and its overlapping paycheck are counted once: $4,000 total, $3,000 pre-tax, $1,000 Roth", () => {
    const summaryNotes = withPayrollDetail("", { ret: { roth_401k: 1000 } });
    const recorded = paycheck({ id: "p2", retirement_401k: 400 });
    const residual = ytdDeferralResidual({ retirement_401k: 4000, notes: summaryNotes }, [recorded]);
    const ytdSummaries = [{ id: "y1", retirement: residual.traditional, rothRetirement: residual.sharedRoth }];
    const mirror = paycheck({ id: "m1", income_date: "2026-06-30", retirement_401k: 4000, notes: summaryNotes, linked_ytd_catchup_id: "y1" });
    const r = report([mirror, recorded], { ytdSummaries });
    expect(r.employeeTotal).toBe(4000);
    expect(r.employeePretaxTotal).toBe(3000);
    expect(r.employeeRothTotal).toBe(1000);
  });

  it("leaves out paychecks after the cutoff and planned (not actual) paychecks", () => {
    const r = report([
      paycheck({}),
      paycheck({ id: "future", income_date: "2026-12-25", retirement_401k: 900 }),
      paycheck({ id: "planned", is_actual: false, retirement_401k: 700 }),
    ]);
    expect(r.employeeTotal).toBe(400);
  });
});

describe("Retirement Planner: limits from the same classified amounts", () => {
  it("traditional and Roth share the elective limit, the employer contribution is tracked apart, pension is in neither", () => {
    const e = paycheck({
      retirement_401k: 5000, employer_retirement_contribution: 2000,
      notes: withPayrollDetail("", { ret: { roth_401k: 2000 }, pension: 571.08, employerDb: 2063.69 }),
    });
    const amounts = ledgerRetirementAmounts(e);
    expect(amounts).toEqual({ employee: 5000, pretax: 3000 });
    const room = computeRetirementRoomView({
      taxYear: 2026,
      companies: [{ id: "cA", name: "VA Medical Center", companyType: "w2" }],
      paychecks: [{ incomeEntryId: e.id, companyId: "cA", employee: amounts.employee, employer: 2000, wages: 100000, date: e.income_date }],
      standalone: [], ira: { traditionalContributed: 0, rothContributed: 0 }, includeProjection: false,
    });
    expect(room.engine.employee402g.contributed).toBe(5000);
    expect(room.engine.employee402g.remaining).toBe(19500);
    const plan = room.engine.plans.find((p) => p.companyId === "cA")!;
    expect(plan.employerContribution).toBe(2000);
    expect(plan.totalAdditions).toBe(7000);
  });

  it("2027 keeps its own elective limit", () => {
    const room = computeRetirementRoomView({
      taxYear: 2027,
      companies: [{ id: "cA", name: "VA Medical Center", companyType: "w2" }],
      paychecks: [{ incomeEntryId: "p", companyId: "cA", employee: 5000, employer: 0, wages: 100000, date: "2027-02-01" }],
      standalone: [], ira: { traditionalContributed: 0, rothContributed: 0 }, includeProjection: false,
    });
    expect(room.engine.employee402g.limit).toBe(25500);
    expect(room.engine.employee402g.remaining).toBe(20500);
  });
});

describe("Tax Overview: wage card", () => {
  const w2 = (over: Record<string, unknown>): any => ({
    kind: "w2", companyName: "VA Medical Center", grossWages: 5000, actualGrossWages: 5000, plannedGrossWages: 0,
    federalWithheld: 0, stateWithheld: 0, preTaxDeductions: 0, retirement401k: 400, taxableWages: 4700, payrollHsa: 0, section125Deductions: 0, ...over,
  });

  it("subtracts only the traditional part and shows Roth without subtracting it", () => {
    render(<IncomeSourceCards sources={[w2({ rothRetirement401k: 100 })]} />);
    expect(screen.getByText("Pre-tax retirement contribution").parentElement?.textContent).toContain("−$300");
    expect(screen.getByText(/^Roth retirement contribution/).parentElement?.textContent).toContain("$100");
    expect(screen.getByText(/^Roth retirement contribution/).parentElement?.textContent).not.toContain("−");
    expect(screen.getByText("Taxable wages").parentElement?.textContent).toContain("$4,700");
  });

  it("a card with no Roth is unchanged", () => {
    render(<IncomeSourceCards sources={[w2({ taxableWages: 4600 })]} />);
    expect(screen.getByText("401(k) contribution").parentElement?.textContent).toContain("−$400");
    expect(screen.queryByText(/^Roth retirement contribution/)).toBeNull();
  });
});
