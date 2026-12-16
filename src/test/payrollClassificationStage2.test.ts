import { describe, it, expect } from "vitest";
import {
  buildPaycheckMoneyPayload, hydratePaycheckClassified, paycheckCalculatedNet, paycheckClassification,
  paycheckTraditionalRetirement, type PaycheckMoneyContext, type PaycheckMoneyForm,
} from "@/lib/personalPaycheckPayload";
import { buildIncomeEntryRow } from "@/hooks/usePersonalIncome";
import { resolveAdvancedVisibility, TOGGLE_OPTIONS_BY_TYPE, DEFAULT_TOGGLES_BY_TYPE } from "@/lib/filingTypes";
import { readPayrollDetail, hasPayrollDetail, classifyPaycheck, postTaxTotal } from "@/lib/payrollDetail";
import { buildPersonalPreviewInput } from "@/lib/personalIncomeRecommendationAdapters";
import { hiddenCopyAmounts } from "@/lib/plannerCopyPaycheck";

/** Stage 2: Personal Income Add / Edit save one shared net and the classified payroll fields. */

const blank: PaycheckMoneyForm = {
  gross_amount: "", net_received: "", federal_withholding: "", state_withholding: "", ss_withholding: "",
  medicare_withholding: "", total_federal_payroll_taxes: "", retirement_pretax: "", retirement_roth: "",
  mandatory_pension: "", employer_db_pension: "", after_tax_deductions: "", deductions_pre_tax: "",
  fsa_health: "", fsa_dependent_care: "", fsa_limited_purpose: "", healthcare_deduction: "", hsa_contribution: "",
  employer_hsa_contribution: "", employer_retirement_contribution: "", notes: "",
};
// Federal VA paycheck, exactly the deductions on the brief (none invented).
const VA: PaycheckMoneyForm = {
  ...blank,
  gross_amount: "12979.20", federal_withholding: "1838.80", ss_withholding: "804.71", medicare_withholding: "188.19",
  total_federal_payroll_taxes: "2831.70", retirement_pretax: "648.96", mandatory_pension: "571.08",
  after_tax_deductions: "54.40", employer_retirement_contribution: "648.96", employer_db_pension: "2063.69",
};
const ctx = (over: Partial<PaycheckMoneyContext> = {}): PaycheckMoneyContext => ({
  stateIncomeTaxEnabled: false, rothVisible: true, employerReduces: { retirement: false, hsa: false }, ...over,
});
/** The row the Add path inserts for a form. */
const savedRow = (form: PaycheckMoneyForm, c = ctx()) =>
  buildIncomeEntryRow({ name: "VA paycheck", income_type: "w2_user", income_date: "2026-03-13", ...buildPaycheckMoneyPayload(form, c) } as any) as any;
/** Reopen a saved row in the editor (what openEdit does). */
const reopen = (row: any, rothVisible = true): { form: PaycheckMoneyForm; ctx: PaycheckMoneyContext } => ({
  form: {
    ...blank,
    gross_amount: String(row.gross_amount), net_received: String(row.deposited_amount),
    federal_withholding: String(row.federal_withholding), ss_withholding: String(row.ss_withholding),
    medicare_withholding: String(row.medicare_withholding), total_federal_payroll_taxes: String(row.taxes_withheld),
    deductions_pre_tax: String(row.pre_tax_deductions), healthcare_deduction: String(row.healthcare_deduction),
    hsa_contribution: String(row.hsa_contribution), employer_hsa_contribution: String(row.employer_hsa_contribution),
    employer_retirement_contribution: String(row.employer_retirement_contribution),
    ...hydratePaycheckClassified(row, rothVisible),
  },
  ctx: ctx({ rothVisible, savedNotes: row.notes, savedRetirement: row.retirement_401k }),
});

describe("VA fixture: preview and saved fallback net agree", () => {
  it("saves the previewed net of $8,873.06 when Net Received is blank (was $9,498.54)", () => {
    const row = savedRow(VA);
    expect(paycheckCalculatedNet(VA, ctx())).toBe(8873.06);
    expect(row.deposited_amount).toBe(8873.06);
    expect(row.deposited_amount).not.toBe(9498.54);
  });

  it("keeps wages, withholding and every classified amount distinct", () => {
    const row = savedRow(VA);
    const c = paycheckClassification(VA, ctx());
    expect(c.gross).toBe(12979.2);
    expect(c.ficaWages).toBe(12979.2);
    expect(c.federalTaxableWages).toBe(12330.24);
    expect(c.calculatedNetPay).toBe(8873.06);
    expect(row).toMatchObject({
      gross_amount: 12979.2, federal_withholding: 1838.8, ss_withholding: 804.71, medicare_withholding: 188.19,
      taxes_withheld: 2831.7, retirement_401k: 648.96, employer_retirement_contribution: 648.96, pre_tax_deductions: 0,
    });
    expect(readPayrollDetail(row.notes)).toEqual({ pension: 571.08, postTax: 54.4, employerDb: 2063.69 });
    // Pension and employer DB funding are never elective or employer DC money.
    expect(c.retirement).toMatchObject({
      traditionalElective: 648.96, rothElective: 0, employeeElectiveTotal: 648.96, mandatoryPensionAfterTax: 571.08,
      employerDefinedContribution: 648.96, employerDefinedBenefit: 2063.69, pension415: "unverified",
    });
  });

  it("uses the same net when only the single total-tax field is filled in", () => {
    const totalOnly = { ...VA, federal_withholding: "", ss_withholding: "", medicare_withholding: "" };
    expect(savedRow(totalOnly).deposited_amount).toBe(8873.06);
  });
});

describe("explicit deposits", () => {
  it("keeps a typed deposit, zero included", () => {
    expect(savedRow({ ...VA, net_received: "8800" }).deposited_amount).toBe(8800);
    expect(savedRow({ ...VA, net_received: "0" }).deposited_amount).toBe(0);
    expect(savedRow({ ...VA, net_received: "0.00" }).deposited_amount).toBe(0);
  });

  it("does not rewrite a saved deposit when the row is reopened and saved", () => {
    const legacy = { ...savedRow(VA), deposited_amount: 9498.54 };
    const again = reopen(legacy);
    expect(buildPaycheckMoneyPayload(again.form, again.ctx).deposited_amount).toBe(9498.54);
  });

  it("subtracts employer amounts funded from the paycheck in preview and save alike", () => {
    const c = ctx({ employerReduces: { retirement: true, hsa: false } });
    expect(savedRow(VA, c).deposited_amount).toBe(paycheckCalculatedNet(VA, c));
    expect(paycheckCalculatedNet(VA, c)).toBe(8224.1);
  });
});

describe("edit and reopen", () => {
  it("round-trips every classified field unchanged", () => {
    const row = savedRow({ ...VA, retirement_roth: "200" });
    const again = reopen(row);
    expect(again.form).toMatchObject({
      retirement_pretax: "648.96", retirement_roth: "200", mandatory_pension: "571.08",
      employer_db_pension: "2063.69", after_tax_deductions: "54.4", notes: "",
    });
    const next = buildPaycheckMoneyPayload(again.form, again.ctx);
    expect(next.retirement_401k).toBe(848.96);
    expect(readPayrollDetail(next.notes)).toEqual(readPayrollDetail(row.notes));
  });

  it("keeps plan-specific kinds and the pension's saved §415 treatment through an edit", () => {
    const row = {
      ...savedRow(VA), retirement_401k: 948.96,
      notes: 'Shift pay\n[paycheckmd-detail:{"ret":{"traditional_tsp":648.96,"roth_tsp":300},"pension":571.08,"pension415":"excluded","dental":20,"postTax":54.4}]',
    };
    const again = reopen(row);
    expect(again.form.notes).toBe("Shift pay");
    const next = buildPaycheckMoneyPayload({ ...again.form, retirement_roth: "400", mandatory_pension: "600" }, again.ctx);
    expect(next.retirement_401k).toBe(1048.96);
    expect(readPayrollDetail(next.notes)).toEqual({
      ret: { traditional_tsp: 648.96, roth_tsp: 400 }, pension: 600, pension415: "excluded", dental: 20, postTax: 54.4,
    });
    expect(next.notes.startsWith("Shift pay\n")).toBe(true);
  });

  it("a new Roth amount takes the Roth version of the row's saved plan", () => {
    const row = { ...savedRow(VA), notes: '[paycheckmd-detail:{"ret":{"traditional_tsp":648.96}}]' };
    const again = reopen(row);
    const next = buildPaycheckMoneyPayload({ ...again.form, retirement_roth: "100" }, again.ctx);
    expect(readPayrollDetail(next.notes).ret).toEqual({ traditional_tsp: 648.96, roth_tsp: 100 });
  });
});

describe("hidden fields", () => {
  it("new retirement and pension fields are off by default and on only when the employer enables them", () => {
    const keys = ["roth_retirement", "mandatory_pension", "employer_db_pension", "after_tax_deductions"] as const;
    for (const type of ["w2", "scorp_w2"] as const) {
      const options = TOGGLE_OPTIONS_BY_TYPE[type].map((o) => o.key);
      const off = resolveAdvancedVisibility(type, {});
      for (const k of keys) {
        expect(options).toContain(k);
        expect(DEFAULT_TOGGLES_BY_TYPE[type]).not.toContain(k);
        expect(off[k]).toBe(false);
      }
    }
    const one = resolveAdvancedVisibility("w2", { mandatory_pension: true });
    expect(one.mandatory_pension).toBe(true);
    expect(one.employer_db_pension).toBe(false);
    expect(one.roth_retirement).toBe(false);
    // A saved amount or a match formula never turns a disabled field on.
    expect(resolveAdvancedVisibility("w2", { employer_retirement_contribution: false, employer_contribution_formula: { kind: "match" } } as any)
      .employer_retirement_contribution).toBe(false);
  });

  it("amounts of hidden fields survive an edit, still count, and reappear when re-enabled", () => {
    const row = savedRow({ ...VA, retirement_roth: "200" });
    // Every new field hidden: the employee field shows the whole elective amount.
    const hidden = reopen(row, false);
    expect(hidden.form.retirement_pretax).toBe("848.96");
    // The user changes only the gross; hidden amounts are saved back unchanged.
    const edited = { ...hidden.form, gross_amount: "13000", net_received: "" };
    const next = buildIncomeEntryRow({ name: "x", income_type: "w2_user", ...buildPaycheckMoneyPayload(edited, hidden.ctx) } as any) as any;
    expect(next.retirement_401k).toBe(848.96);
    expect(next.employer_retirement_contribution).toBe(648.96);
    expect(readPayrollDetail(next.notes)).toEqual(readPayrollDetail(row.notes));
    // Hidden pension, after-tax and Roth money still lower the saved net; Roth never lowers taxable wages.
    expect(next.deposited_amount).toBe(Math.round((13000 - 2831.7 - 848.96 - 571.08 - 54.4) * 100) / 100);
    expect(paycheckClassification(edited, hidden.ctx).federalTaxableWages).toBe(12351.04);
    // Re-enabled: the saved values come back.
    expect(reopen(next, true).form).toMatchObject({
      retirement_pretax: "648.96", retirement_roth: "200", mandatory_pension: "571.08",
      employer_db_pension: "2063.69", after_tax_deductions: "54.4",
    });
  });

  it("a copied Planner paycheck keeps hidden amounts and its classified detail", () => {
    const template: any = {
      taxes_withheld: 2831.7, federal_withholding: 1838.8, state_withholding: 0, ss_withholding: 804.71, medicare_withholding: 188.19,
      retirement_401k: 648.96, healthcare_deduction: 310, hsa_contribution: 50, pre_tax_deductions: 75, additional_tax_reserve: 0,
    };
    expect(hiddenCopyAmounts(template, { federal_withholding: true, state_withholding: true })).toEqual({
      retirement_401k: 648.96, healthcare_deduction: 310, hsa_contribution: 50, pre_tax_deductions: 75, additional_tax_reserve: 0,
    });
  });
});

describe("Roth and after-tax money never lower taxable wages", () => {
  const mixed = { ...VA, retirement_roth: "500" };
  it("taxable wages and the paycheck recommendation use the traditional amount only", () => {
    expect(paycheckClassification(mixed, ctx()).federalTaxableWages).toBe(12330.24);
    expect(paycheckClassification(mixed, ctx()).ficaWages).toBe(12979.2);
    expect(paycheckTraditionalRetirement(mixed, ctx())).toBe(648.96);
    const rec = buildPersonalPreviewInput(
      { ...mixed, income_type: "w2_user", retirement_pretax: String(paycheckTraditionalRetirement(mixed, ctx())) },
      { totalFederalPayrollTaxes: 2831.7, stateIncomeTaxEnabled: false, isFutureOpportunity: true },
    );
    expect(rec.retirement401k).toBe(648.96);
    expect(rec.preTaxDeductions).toBe(0);
  });

  it("Roth still leaves the paycheck and is saved inside the elective total", () => {
    const row = savedRow(mixed);
    expect(row.retirement_401k).toBe(1148.96);
    expect(row.deposited_amount).toBe(8373.06);
    expect(readPayrollDetail(row.notes).ret).toEqual({ roth_401k: 500 });
  });

  it("with the Roth field hidden, a saved Roth part is still excluded from the traditional amount", () => {
    const hidden = reopen(savedRow(mixed), false);
    expect(paycheckTraditionalRetirement(hidden.form, hidden.ctx)).toBe(648.96);
  });
});

describe("legacy records", () => {
  const legacy = {
    gross_amount: 10000, deposited_amount: 6500, federal_withholding: 1500, ss_withholding: 620, medicare_withholding: 145,
    taxes_withheld: 2265, pre_tax_deductions: 100, healthcare_deduction: 200, hsa_contribution: 0, employer_hsa_contribution: 0,
    employer_retirement_contribution: 250, retirement_401k: 500, notes: "Night shift",
  };
  it("an untagged row is saved back exactly: no tag, no reclassification", () => {
    for (const rothVisible of [true, false]) {
      const again = reopen(legacy, rothVisible);
      expect(again.form).toMatchObject({ retirement_pretax: "500", retirement_roth: "0", mandatory_pension: "0", employer_db_pension: "0", after_tax_deductions: "0" });
      const next = buildPaycheckMoneyPayload(again.form, again.ctx);
      expect(next).toMatchObject({ retirement_401k: 500, deposited_amount: 6500, pre_tax_deductions: 100, notes: "Night shift" });
      expect(hasPayrollDetail(next.notes)).toBe(false);
      expect(paycheckTraditionalRetirement(again.form, again.ctx)).toBe(500);
    }
  });

  it("matches the Stage 1 shared rule for the same amounts", () => {
    const row = savedRow(VA);
    const direct = classifyPaycheck({
      gross: row.gross_amount, retirement: row.retirement_401k, preTaxDeductions: row.pre_tax_deductions,
      withholding: row.taxes_withheld + row.state_withholding, employerRetirement: row.employer_retirement_contribution,
      detail: readPayrollDetail(row.notes),
    });
    expect(direct.calculatedNetPay).toBe(row.deposited_amount);
    expect(postTaxTotal(readPayrollDetail(row.notes))).toBe(625.48);
  });
});
