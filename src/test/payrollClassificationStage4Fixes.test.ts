import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyRepresentativePaycheck, prefillAnnualSetupDraft, resolveSetupPaycheck, type SetupCompany } from "@/lib/annualSetup";
import { setSetupSourceAction } from "@/lib/annualSetupEdits";
import { withPayrollDetail } from "@/lib/payrollDetail";
import { computeRetirementRoomView } from "@/lib/retirementRoomView";
import { computeRetirementSavingsSummary } from "@/lib/taxSavingsDeductions";
import { ledgerRetirementAmounts, ytdDeferralResidual } from "@/lib/ytdClassifiedPayroll";

/** Stage 4 QA fixes: a newly copied paycheck replaces the last one; the Retirement Planner counts reconciled year-to-date money. */

const companies: SetupCompany[] = [{ id: "cA", name: "VA Medical Center", companyType: "w2", payFrequency: "biweekly" }];
const stream: any = {
  id: "sA", user_id: "u", organization_id: null, source_id: "cA", company: "VA Medical Center", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 4000, taxes_withheld: 0, federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0,
  retirement_401k: 0, employer_retirement_contribution: 0, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
};
const paycheck = (over: Record<string, unknown>): any => ({
  income_date: "2026-11-20", paycheck_amount: 5000, gross_amount: 5000, federal_withholding: 500, state_withholding: 0,
  ss_withholding: 310, medicare_withholding: 72.5, retirement_401k: 400, employer_retirement_contribution: 0, pre_tax_deductions: 0,
  healthcare_deduction: 0, hsa_contribution: 0, is_actual: true, status: "received", income_type: "w2_user", source_id: "cA",
  company: "VA Medical Center", notes: "", ...over,
});

describe("Annual Setup: copying a different previous paycheck", () => {
  const first = paycheck({
    id: "p1", pre_tax_deductions: 100, fsa_health: 100,
    notes: withPayrollDetail("", { ret: { roth_401k: 100 }, pension: 150, employerDb: 400, postTax: 75 }),
  });
  const replacement = paycheck({ id: "p2", income_date: "2026-12-04" });
  const base = setSetupSourceAction(prefillAnnualSetupDraft({ targetYear: 2027, streams: [stream], companies }), "sA", "modify").sources[0];

  it("replaces the earlier paycheck's Roth and FSA instead of keeping them", () => {
    const afterFirst = applyRepresentativePaycheck(base, first, [first, replacement])!.source;
    expect(afterFirst.retirementKinds).toEqual({ roth_401k: 100 });
    expect(afterFirst.fsa?.health).toBe(100);

    const s = applyRepresentativePaycheck(afterFirst, replacement, [first, replacement])!.source;
    const p = resolveSetupPaycheck(s, 2027);
    const roth = Object.entries(p.retirementKinds).filter(([k]) => k.startsWith("roth")).reduce((sum, [, v]) => sum + Number(v), 0);
    expect(p.retirement - roth).toBe(400); // traditional
    expect(roth).toBe(0);
    expect(s.fsa).toEqual({ health: 0, dependent_care: 0, limited_purpose: 0 });
    expect(p.preTaxTotal).toBe(0);
    expect(p.federalTaxableWages).toBe(4600);
    expect(p.net).toBe(3717.5);
    expect(s.fields).toMatchObject({ pension: 0, employerDb: 0, postTax: 0, otherPreTax: 0 });
  });

  it("gives the same result as copying the replacement paycheck first", () => {
    const direct = resolveSetupPaycheck(applyRepresentativePaycheck(base, replacement, [replacement])!.source, 2027);
    const afterFirst = applyRepresentativePaycheck(base, first, [first, replacement])!.source;
    const swapped = resolveSetupPaycheck(applyRepresentativePaycheck(afterFirst, replacement, [first, replacement])!.source, 2027);
    expect(swapped).toEqual(direct);
  });
});

describe("Retirement Planner: reconciled year-to-date contributions", () => {
  // $4,000 summary ($3,000 traditional + $1,000 Roth) with a $400 paycheck recorded inside its period.
  const summary = { id: "y1", retirement_401k: 4000, notes: withPayrollDetail("", { ret: { roth_401k: 1000 } }) };
  const recorded = { id: "e1", retirement_401k: 400, notes: "", income_date: "2026-03-13" };
  const mirror = { id: "m1", retirement_401k: 4000, notes: summary.notes, linked_ytd_catchup_id: "y1", income_date: "2026-06-30" };
  const residual = ytdDeferralResidual(summary, [recorded]);
  // What useTaxEstimate publishes for the summary (reconciledYtdSummaries).
  const reconciled = [{ id: "y1", retirement: residual.traditional, rothRetirement: residual.sharedRoth + residual.gov457Roth }];
  const amounts = [mirror, recorded].map((e) => ledgerRetirementAmounts(e, reconciled));

  it("counts the summary and its overlapping paycheck once", () => {
    expect(amounts).toEqual([{ employee: 3600, pretax: 2600 }, { employee: 400, pretax: 400 }]);
    const room = computeRetirementRoomView({
      taxYear: 2026,
      companies: [{ id: "cA", name: "VA Medical Center", companyType: "w2" }],
      paychecks: [mirror, recorded].map((e, i) => ({ incomeEntryId: e.id, companyId: "cA", employee: amounts[i].employee, employer: 0, wages: 0, date: e.income_date })),
      standalone: [], ira: { traditionalContributed: 0, rothContributed: 0 }, includeProjection: false,
    });
    expect(room.engine.employee402g.contributed).toBe(4000);
    expect(room.engine.employee402g.remaining).toBe(20500);
  });

  it("only the traditional part is a pre-tax deduction", () => {
    const s = computeRetirementSavingsSummary({
      standaloneAnnualizedTotal: 0, paycheckEmployerTotal: 0,
      paycheckEmployeeTotal: amounts.reduce((t, a) => t + a.employee, 0),
      paycheckEmployeePretaxTotal: amounts.reduce((t, a) => t + a.pretax, 0),
    });
    expect(s.employeeTotal).toBe(4000);
    expect(s.personalDeduction).toBe(3000);
  });

  it("rows without a reconciled summary count as saved, and no pre-tax figure keeps the old deduction", () => {
    expect(ledgerRetirementAmounts(mirror, [])).toEqual({ employee: 4000, pretax: 3000 });
    expect(ledgerRetirementAmounts({ retirement_401k: 500, notes: "" })).toEqual({ employee: 500, pretax: 500 });
    expect(computeRetirementSavingsSummary({ standaloneAnnualizedTotal: 100, paycheckEmployeeTotal: 500, paycheckEmployerTotal: 50 }).personalDeduction).toBe(600);
  });

  it("the Retirement Planner reads its paycheck money through the reconciled rule", () => {
    const page = readFileSync("src/pages/Mileage.tsx", "utf8");
    expect(page).toContain("reconciledYtdSummariesForecast: reconciledYtd");
    // The deduction total on the page, and the shared room assembly both the page and the AI export read.
    const room = readFileSync("src/hooks/useRetirementRoom.ts", "utf8");
    expect((page + room).match(/ledgerRetirementAmounts\(/g)?.length).toBe(2);
    expect(room).toContain("ledgerRetirementAmounts(e, reconciledYtd).employee");
    expect(page).toContain("paycheckEmployeePretaxTotal: paycheckLinked.pretaxTotal");
  });
});
