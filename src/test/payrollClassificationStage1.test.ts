import { describe, it, expect } from "vitest";
import {
  classifyPaycheck, mandatoryPensionTotal, normalizePayrollDetail, otherAfterTaxTotal, postTaxTotal,
  readPayrollDetail, splitEmployeeDeferral, withPayrollDetail, type PayrollDetail,
} from "@/lib/payrollDetail";
import { paycheckSection125 } from "@/lib/w2PayrollTax";
import { computeEstimatedNet } from "@/lib/estimatedNet";
import { buildOccurrenceLedgerFields } from "@/lib/plannerOccurrenceLedger";

// Federal VA paystub. Only amounts printed on the stub are entered.
const VA_DETAIL: PayrollDetail = {
  ret: { traditional_tsp: 648.96 },
  pension: 571.08,
  postTax: 54.4,
  employerDb: 2063.69,
};
const VA = {
  gross: 12979.2, retirement: 648.96, withholding: 1838.8 + 804.71 + 188.19,
  employerRetirement: 648.96, detail: VA_DETAIL,
};

describe("Stage 1 paycheck classification", () => {
  it("VA fixture: gross and FICA wages, traditional TSP, federal taxable wages", () => {
    const c = classifyPaycheck(VA);
    expect(c.gross).toBe(12979.2);
    expect(c.ficaWages).toBe(12979.2);
    expect(c.federalTaxableWages).toBe(12330.24);
    expect(c.retirement.traditionalElective).toBe(648.96);
    expect(c.retirement.employeeElectiveTotal).toBe(648.96);
    expect(c.retirement.rothElective).toBe(0);
  });

  it("VA fixture: pension and employer funding stay out of elective and DC amounts", () => {
    const c = classifyPaycheck(VA);
    expect(c.retirement.mandatoryPensionAfterTax).toBe(571.08);
    expect(c.retirement.pension415).toBe("unverified");
    expect(c.retirement.pensionAnnualAdditions).toBe(0);
    expect(c.retirement.employerDefinedContribution).toBe(648.96);
    expect(c.retirement.employerDefinedBenefit).toBe(2063.69);
    expect(c.otherAfterTax).toBe(54.4);
    // Employee cash: TSP + pension + life insurance. No employer money.
    expect(c.employeeCashDeductions).toBe(1274.44);
    expect(c.employerFundedFromCompensation).toBe(0);
    // Net from the stub's own deductions only (not asserted against a deposit).
    expect(c.calculatedNetPay).toBe(8873.06);
  });

  it("mixed traditional and Roth: only traditional lowers taxable wages; both leave net pay and FICA wages alone", () => {
    const c = classifyPaycheck({
      gross: 10000, retirement: 1500, withholding: 2000,
      detail: { ret: { traditional_tsp: 900, roth_tsp: 600 } },
    });
    expect(c.federalTaxableWages).toBe(9100);
    expect(c.ficaWages).toBe(10000);
    expect(c.retirement.traditionalElective).toBe(900);
    expect(c.retirement.rothElective).toBe(600);
    expect(c.calculatedNetPay).toBe(6500);
  });

  it("TSP shares the 401(k)/403(b) limit; governmental 457(b) keeps its own", () => {
    const split = splitEmployeeDeferral(1000, { ret: { traditional_tsp: 400, roth_tsp: 100, gov_457b: 300, roth_gov_457b: 200 } });
    expect(split).toEqual({ sharedTraditional: 400, sharedRoth: 100, gov457Traditional: 300, gov457Roth: 200, unclassified: 0 });
  });

  it("pension §415 treatment is plan-specific and never an elective deferral", () => {
    const base = { gross: 5000, retirement: 0 };
    const counts = classifyPaycheck({ ...base, detail: { pension: 200, pension415: "counts" } });
    const excluded = classifyPaycheck({ ...base, detail: { pension: 200, pension415: "excluded" } });
    const unknown = classifyPaycheck({ ...base, detail: { pension: 200 } });
    expect(counts.retirement.pensionAnnualAdditions).toBe(200);
    expect(excluded.retirement.pensionAnnualAdditions).toBe(0);
    expect(excluded.retirement.pension415).toBe("excluded");
    expect(unknown.retirement.pension415).toBe("unverified");
    for (const c of [counts, excluded, unknown]) {
      expect(c.retirement.employeeElectiveTotal).toBe(0);
      expect(c.federalTaxableWages).toBe(5000);
      expect(c.ficaWages).toBe(5000);
      expect(c.calculatedNetPay).toBe(4800);
    }
    expect(splitEmployeeDeferral(0, { pension: 200 }).sharedTraditional).toBe(0);
  });

  it("after-tax deductions lower net pay only, in the shared total every surface subtracts", () => {
    const detail: PayrollDetail = { postTax: 25, pension: 100, dental: 40, vision: 10, dentalVisionPretax: false };
    expect(otherAfterTaxTotal(detail)).toBe(75);
    expect(mandatoryPensionTotal(detail)).toBe(100);
    expect(postTaxTotal(detail)).toBe(175);
    const c = classifyPaycheck({ gross: 4000, withholding: 800, detail });
    expect(c.federalTaxableWages).toBe(4000);
    expect(c.ficaWages).toBe(4000);
    expect(c.calculatedNetPay).toBe(3025);
    // Planner conversion and the paycheck form reach the same net.
    const ledger = buildOccurrenceLedgerFields({ grossAmount: 4000, taxesWithheld: 800, payrollDetail: detail } as any);
    expect(ledger.deposited_amount).toBe(3025);
    expect(computeEstimatedNet({
      gross: 4000, federal: 800, ss: 0, medicare: 0, aggregateFederalPayrollTaxes: 0, state: 0,
      retirement: 0, otherPreTax: 0, healthcare: 0, hsa: 0, postTax: postTaxTotal(detail),
    })).toBe(3025);
  });

  it("FSA and Section 125 treatment is unchanged; unrestricted Other Pre-Tax stays in FICA wages", () => {
    const c = classifyPaycheck({
      gross: 6000, retirement: 500, preTaxDeductions: 400, fsa: 150, hsa: 100, healthcare: 200, healthcarePretax: true,
      detail: { dental: 30, vision: 20 },
    });
    expect(c.section125).toBe(500); // 150 FSA + 50 dental/vision + 100 HSA + 200 premium
    expect(c.ficaWages).toBe(5500);
    expect(c.federalTaxableWages).toBe(4800); // 6000 − 400 − 100 − 200 − 500
    expect(c.section125).toBe(paycheckSection125({
      pre_tax_deductions: 400, fsa_health: 150, hsa_contribution: 100, healthcare_deduction: 200,
      notes: withPayrollDetail("", { dental: 30, vision: 20 }),
    }, true));
  });

  it("employer DC funded from compensation still lowers net; employer DB never does", () => {
    const input = { gross: 5000, withholding: 1000, employerRetirement: 300, detail: { employerDb: 900 } };
    expect(classifyPaycheck(input).calculatedNetPay).toBe(4000);
    const funded = classifyPaycheck({ ...input, employerRetirementReducesPaycheck: true });
    expect(funded.calculatedNetPay).toBe(3700);
    expect(funded.employerFundedFromCompensation).toBe(300);
    expect(funded.retirement.employerDefinedContribution).toBe(300);
    expect(funded.retirement.employerDefinedBenefit).toBe(900);
  });

  it("legacy rows: no tag and old tags behave exactly as before", () => {
    const legacy = classifyPaycheck({ gross: 8000, retirement: 400, preTaxDeductions: 200, withholding: 1000 });
    expect(legacy.federalTaxableWages).toBe(7400);
    expect(legacy.ficaWages).toBe(8000);
    expect(legacy.retirement.traditionalElective).toBe(400);
    expect(legacy.retirement.unclassified).toBe(400);
    expect(legacy.retirement.pension415).toBeNull();
    expect(legacy.calculatedNetPay).toBe(6400);

    const old = '[paycheckmd-detail:{"dental":40,"vision":8,"postTax":25,"ret":{"roth_401k":500}}]';
    const detail = readPayrollDetail(old);
    expect(detail).toEqual({ dental: 40, vision: 8, postTax: 25, ret: { roth_401k: 500 } });
    expect(postTaxTotal(detail)).toBe(25);
    expect(withPayrollDetail("", detail)).toBe(`\n${old}`);
    // Unknown or invalid new values are dropped, never guessed.
    expect(normalizePayrollDetail({ pension: -5, pension415: "counts", employerDb: "x" })).toEqual({});
    expect(normalizePayrollDetail({ pension: 10, pension415: "exempt" })).toEqual({ pension: 10 });
  });
});
