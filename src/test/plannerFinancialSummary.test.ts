/**
 * Planner "year at a glance": one summary from canonical inputs. Employee and
 * employer money stay apart, a merged payment counts once, and employer money
 * lowers take-home only when the payment or its company setting says so.
 */
import { describe, it, expect } from "vitest";
import { buildPlannerFinancialSummary } from "@/lib/plannerFinancialSummary";
import { selectLinkedEnrichmentEntries } from "@/lib/taxRecordSelection";
import { withPayrollDetail } from "@/lib/payrollDetail";

const Y = 2026;
const NONE = { grossIncome: 0, retirement401k: 0, employerRetirementContribution: 0, hsaContribution: 0 };

describe("W-2 payroll with employee and employer retirement contributions", () => {
  const companies = [{ id: "hosp", name: "Hospital", companyType: "w2", advancedFieldVisibility: {} }];
  // Two recorded paychecks: $1,000 employee ($600 traditional + $400 Roth), $500 employer match, $200 mandatory pension.
  const paycheck = (id: string, date: string) => ({
    id, income_date: date, income_type: "w2", source_id: "hosp", company: "Hospital",
    paycheck_amount: 10_000, retirement_401k: 1_000, employer_retirement_contribution: 500,
    notes: withPayrollDetail("", { ret: { traditional_401k: 600, roth_401k: 400 }, pension: 200, employerDb: 300 }),
  });
  const input = {
    taxYear: Y, companies,
    selection: { personalEntries: [paycheck("p1", `${Y}-01-15`), paycheck("p2", `${Y}-01-31`), { ...paycheck("old", `${Y - 1}-12-31`) }], linkedEnrichmentEntries: [] },
    recordedHsa: { payroll: 300, aboveLine: 0 },
    // Three planned paychecks left, the same election.
    projectedTotals: { grossIncome: 30_000, retirement401k: 3_000, employerRetirementContribution: 1_500, hsaContribution: 450 },
    projectedPaychecks: [1, 2, 3].map(() => ({ matchStatus: "active", streamId: "s1", retirement401k: 1_000, employerRetirementContribution: 500, payrollDetail: { ret: { traditional_401k: 600, roth_401k: 400 }, pension: 200 } })),
    employerReducesByStream: { s1: false },
    estimateGrossIncome: 50_000, estimateTaxLiability: 9_000,
  };
  const s = buildPlannerFinancialSummary(input);

  it("employee and employer contributions are separate, recorded + planned, this tax year only", () => {
    expect(s.retirement.employee).toEqual({ recorded: 2_000, planned: 3_000, total: 5_000 });
    expect(s.retirement.employer).toEqual({ recorded: 1_000, planned: 1_500, total: 2_500 });
  });

  it("traditional and Roth stay apart; mandatory pension is in neither", () => {
    expect([s.retirement.employeeTraditional, s.retirement.employeeRoth]).toEqual([3_000, 2_000]);
    expect(s.retirement.pension).toEqual({ employee: 1_000, employer: 600 });
    expect(s.retirement.employeePaycheckFunded).toBe(5_000);
  });

  it("the employer match does not reduce take-home", () => {
    expect(s.retirement.employerReducingCash).toBe(0);
    expect(s.hsa).toEqual({ recorded: 300, planned: 450, total: 750 });
    // Mandatory pension (2 recorded + 3 planned × $200) is withheld from pay, so it lowers take-home too.
    expect(s.takeHome).toBe(50_000 - 9_000 - 5_000 - 750 - 1_000);
  });

  it("a payment saved as 'deducted before deposit' keeps its own funding; the company setting covers the rest", () => {
    const own = { ...paycheck("p3", `${Y}-02-15`), notes: withPayrollDetail("", { fund: { er: "deducted", ee: "after" } }) };
    const one = buildPlannerFinancialSummary({ ...input, selection: { personalEntries: [...input.selection.personalEntries, own], linkedEnrichmentEntries: [] } });
    expect(one.retirement.employerReducingCash).toBe(500);
    expect(one.retirement.employeeSeparatelyFunded).toBe(1_000);
    expect(one.takeHome).toBe(50_000 - 9_000 - 6_000 - 750 - 500 - 1_000);
    // Company setting on: legacy payments and its planned paychecks follow it; "in addition to pay" still wins.
    const on = [{ ...companies[0], advancedFieldVisibility: { employer_retirement_contribution: true, employer_retirement_reduces_paycheck: true } }];
    const addition = { ...paycheck("p4", `${Y}-02-28`), notes: withPayrollDetail("", { fund: { er: "addition" } }) };
    const all = buildPlannerFinancialSummary({ ...input, companies: on, employerReducesByStream: { s1: true }, selection: { personalEntries: [...input.selection.personalEntries, addition], linkedEnrichmentEntries: [] } });
    expect(all.retirement.employer.total).toBe(3_000);
    expect(all.retirement.employerReducingCash).toBe(2_500);
  });
});

describe("mixed W-2, 1099 and K-1 income with a reconciled payment", () => {
  const companies = [
    { id: "hosp", name: "Hospital", companyType: "w2" },
    { id: "loc", name: "Locums LLC", companyType: "1099_schedule_c" },
    { id: "lp", name: "Partners LP", companyType: "k1_partnership" },
  ];
  // The 1099 payment was merged with its bank deposit: the merged row and its entry are not counted again.
  const transactions = [
    { id: "t1", transaction_type: "income", status: "active", amount: 8_000, transaction_date: `${Y}-03-01`, source_id: "loc" },
    { id: "t1dup", transaction_type: "income", status: "merged", amount: 7_200, transaction_date: `${Y}-03-02`, source_id: "loc" },
    { id: "t2", transaction_type: "income", status: "active", amount: 20_000, transaction_date: `${Y}-04-01`, source_id: "lp" },
  ];
  const entries = [
    { id: "e1", linked_transaction_id: "t1", income_date: `${Y}-03-01`, income_type: "1099_schedule_c", source_id: "loc", retirement_401k: 1_500, employer_retirement_contribution: 2_000 },
    { id: "e1dup", linked_transaction_id: "t1dup", income_date: `${Y}-03-02`, income_type: "1099_schedule_c", source_id: "loc", retirement_401k: 1_500, employer_retirement_contribution: 2_000 },
    { id: "e2", linked_transaction_id: "t2", income_date: `${Y}-04-01`, income_type: "k1_partnership", source_id: "lp", retirement_401k: 0 },
  ];
  const linked = selectLinkedEnrichmentEntries(entries as any, transactions as any);
  const w2 = { id: "p1", income_date: `${Y}-02-15`, income_type: "w2", source_id: "hosp", paycheck_amount: 12_000, retirement_401k: 900, employer_retirement_contribution: 450 };
  const s = buildPlannerFinancialSummary({
    taxYear: Y, companies,
    // The same paycheck arriving twice is read once.
    selection: { personalEntries: [w2, w2], linkedEnrichmentEntries: linked },
    ytdSummaries: [{ retirement: 400, rothRetirement: 100 }],
    // As the estimate routes them: one standalone employee contribution (a
    // contribution linked to a paycheck is not in this list) and the
    // self-employed employer money of the counted 1099 payment.
    standaloneEmployee: [{ amount: 700 }],
    selfEmployedEmployer: [{ amount: 2_000 }],
    recordedHsa: { payroll: 200, aboveLine: 1_000 },
    projectedTotals: NONE,
    estimateGrossIncome: 40_000, estimateTaxLiability: 8_000,
  });

  it("the reconciled payment's retirement counts once", () => {
    expect(linked.map((e: any) => e.id)).toEqual(["e1", "e2"]);
    // 900 W-2 + 1,500 from the 1099 payment + 500 year-to-date remainder + 700 standalone.
    expect(s.retirement.employee.total).toBe(3_600);
    expect(s.retirement.employeeRoth).toBe(100);
    expect(s.retirement.employeeSeparatelyFunded).toBe(700);
    // 450 W-2 match + 2,000 self-employed employer money, not 4,450.
    expect(s.retirement.employer.total).toBe(2_450);
  });

  it("income, tax, HSA and take-home use the estimate's figures", () => {
    expect(s.expectedAnnualIncome).toBe(40_000);
    expect(s.hsa.total).toBe(1_200);
    expect(s.retirement.employerReducingCash).toBe(0);
    expect(s.takeHome).toBe(40_000 - 8_000 - 3_600 - 1_200);
  });

  it("without an estimate, income is the shared annual preview's plan, never a ledger sum", () => {
    const noEstimate = buildPlannerFinancialSummary({ taxYear: Y, projectedTotals: NONE, estimateGrossIncome: null, planAnnual: { grossCompensation: 30_000, businessRevenue: 12_000 } });
    expect(noEstimate.expectedAnnualIncome).toBe(42_000);
    expect(noEstimate.projectedTaxes).toBe(0);
  });
});

describe("VA-style paycheck with a mandatory after-tax pension contribution", () => {
  const companies = [{ id: "va", name: "VA Medical Center", companyType: "w2", advancedFieldVisibility: {} }];
  // Recorded VA paycheck: TSP deferral + employer match, $500 mandatory
  // after-tax pension, $1,500 employer defined-benefit funding.
  const detail = { ret: { traditional_tsp: 648.96 }, pension: 500, employerDb: 1_500 };
  const recorded = {
    id: "va1", income_date: `${Y}-03-15`, income_type: "w2", source_id: "va", company: "VA Medical Center",
    paycheck_amount: 12_979.20, retirement_401k: 648.96, employer_retirement_contribution: 648.96,
    notes: withPayrollDetail("", detail),
  };
  const planned = { matchStatus: "active", streamId: "va-stream", retirement401k: 648.96, employerRetirementContribution: 648.96, payrollDetail: detail };
  const input = {
    taxYear: Y, companies,
    selection: { personalEntries: [recorded], linkedEnrichmentEntries: [] },
    projectedTotals: { grossIncome: 12_979.20, retirement401k: 648.96, employerRetirementContribution: 648.96, hsaContribution: 0 },
    projectedPaychecks: [planned],
    estimateGrossIncome: 25_958.40, estimateTaxLiability: 4_000,
  };

  it("take-home subtracts the employee pension exactly once, on top of the TSP deferral", () => {
    const s = buildPlannerFinancialSummary(input);
    // 2 × $648.96 elective deferral and 2 × $500 pension stay separate.
    expect(s.retirement.employee.total).toBe(1_297.92);
    expect(s.retirement.pension).toEqual({ employee: 1_000, employer: 3_000 });
    expect(s.retirement.employerReducingCash).toBe(0);
    // 25,958.40 gross − 4,000 tax − 1,297.92 deferral − 1,000 pension.
    expect(s.takeHome).toBe(19_660.48);
    // Removing the pension must move take-home by exactly the pension, no more.
    const noPension = buildPlannerFinancialSummary({
      ...input,
      selection: { personalEntries: [{ ...recorded, notes: withPayrollDetail("", { ...detail, pension: 0 }) }], linkedEnrichmentEntries: [] },
      projectedPaychecks: [{ ...planned, payrollDetail: { ...detail, pension: 0 } }],
    });
    expect(noPension.takeHome - s.takeHome).toBe(1_000);
  });

  it("employer pension funding never reduces take-home", () => {
    const s = buildPlannerFinancialSummary(input);
    const noEmployerDb = buildPlannerFinancialSummary({
      ...input,
      selection: { personalEntries: [{ ...recorded, notes: withPayrollDetail("", { ...detail, employerDb: 0 }) }], linkedEnrichmentEntries: [] },
      projectedPaychecks: [{ ...planned, payrollDetail: { ...detail, employerDb: 0 } }],
    });
    expect(noEmployerDb.takeHome).toBe(s.takeHome);
    expect(noEmployerDb.retirement.pension.employer).toBe(0);
    expect(noEmployerDb.retirement.employer.total).toBe(s.retirement.employer.total);
  });
});
