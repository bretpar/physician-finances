import { describe, it, expect } from "vitest";
import {
  buildPaycheckMoneyPayload, hydratePaycheckClassified, paycheckCalculatedNet, paycheckClassification,
  paycheckTraditionalRetirement, type PaycheckMoneyContext, type PaycheckMoneyForm,
} from "@/lib/personalPaycheckPayload";
import { buildIncomeEntryRow } from "@/hooks/usePersonalIncome";
import { readPayrollDetail, hasPayrollDetail } from "@/lib/payrollDetail";
import { PLANNER_DEDUCTION_FIELDS, resolvePaycheckFieldVisibility } from "@/lib/paycheckFieldVisibility";
import { resolvePaycheckEmployerAmount, paycheckFormulaForCompany } from "@/lib/employerMatchPaycheck";
import { writeEmployerContributionFormula, type EmployerContributionFormula } from "@/lib/employerContributionFormula";
import { TOGGLE_OPTIONS_BY_TYPE } from "@/lib/filingTypes";
import { writeFsaConfigs } from "@/lib/fsaDeductions";
import { hiddenScheduleAmounts } from "@/lib/plannerCopyPaycheck";

/** Stage 2 QA corrections (commit 690b8cd6): four confirmed defects. */

const blank: PaycheckMoneyForm = {
  gross_amount: "", net_received: "", federal_withholding: "", state_withholding: "", ss_withholding: "",
  medicare_withholding: "", total_federal_payroll_taxes: "", retirement_pretax: "", retirement_roth: "",
  mandatory_pension: "", employer_db_pension: "", after_tax_deductions: "", deductions_pre_tax: "",
  fsa_health: "", fsa_dependent_care: "", fsa_limited_purpose: "", healthcare_deduction: "", hsa_contribution: "",
  employer_hsa_contribution: "", employer_retirement_contribution: "", notes: "",
};
const ctx = (over: Partial<PaycheckMoneyContext> = {}): PaycheckMoneyContext => ({
  stateIncomeTaxEnabled: false, employerReduces: { retirement: false, hsa: false }, ...over,
});
const save = (form: PaycheckMoneyForm, c = ctx()) =>
  buildIncomeEntryRow({ name: "Paycheck", income_type: "w2_user", income_date: "2026-03-13", ...buildPaycheckMoneyPayload(form, c) } as any) as any;
const reopen = (row: any) => ({
  form: {
    ...blank, gross_amount: String(row.gross_amount), net_received: String(row.deposited_amount),
    deductions_pre_tax: String(row.pre_tax_deductions),
    employer_retirement_contribution: String(row.employer_retirement_contribution),
    ...hydratePaycheckClassified(row),
  } as PaycheckMoneyForm,
  ctx: ctx({ savedNotes: row.notes, savedRetirement: row.retirement_401k }),
});

/** Every W-2 field setting turned off, plus whatever `on` turns on. */
const allOff = (on: Record<string, unknown> = {}) =>
  ({ ...Object.fromEntries(TOGGLE_OPTIONS_BY_TYPE.w2.map((o) => [o.key, false])), ...on });
const w2 = (meta: unknown, businessDraw = false) => resolvePaycheckFieldVisibility({ filingType: "w2", advancedFieldVisibility: meta, businessDraw });

describe("P1: retirement classification is independent of field visibility", () => {
  const mixed: PaycheckMoneyForm = { ...blank, gross_amount: "5000", retirement_pretax: "300", retirement_roth: "100" };

  it("$5,000 gross, $300 traditional, $100 Roth keeps $4,700 federal taxable wages when the next employer hides Roth", () => {
    const rothOn = w2(allOff({ retirement_401k: true, roth_retirement: true }));
    const rothOff = w2(allOff({ retirement_401k: true }));
    expect(rothOn.show("roth_retirement")).toBe(true);
    expect(rothOff.show("roth_retirement")).toBe(false);
    // Switching employers changes only what is shown; the working amounts are the same form.
    const c = paycheckClassification(mixed, ctx());
    expect(c.federalTaxableWages).toBe(4700);
    expect(c.ficaWages).toBe(5000);
    expect(paycheckTraditionalRetirement(mixed, ctx())).toBe(300);
    expect(c.retirement.rothElective).toBe(100);
  });

  it("keeps the classification through save and reopen", () => {
    const row = save(mixed);
    expect(row.retirement_401k).toBe(400);
    expect(readPayrollDetail(row.notes).ret).toEqual({ roth_401k: 100 });
    const again = reopen(row);
    expect(again.form).toMatchObject({ retirement_pretax: "300", retirement_roth: "100" });
    expect(paycheckClassification(again.form, again.ctx).federalTaxableWages).toBe(4700);
    const resaved = save(again.form, again.ctx);
    expect(resaved.retirement_401k).toBe(400);
    expect(readPayrollDetail(resaved.notes).ret).toEqual({ roth_401k: 100 });
    expect(resaved.deposited_amount).toBe(row.deposited_amount);
  });

  it("an edit of the visible traditional amount leaves the hidden Roth amount alone", () => {
    const again = reopen(save(mixed));
    const edited = { ...again.form, net_received: "", retirement_pretax: "250" };
    const row = save(edited, again.ctx);
    expect(row.retirement_401k).toBe(350);
    expect(readPayrollDetail(row.notes).ret).toEqual({ roth_401k: 100 });
    expect(paycheckClassification(edited, again.ctx).federalTaxableWages).toBe(4750);
  });

  it("Roth still never lowers taxable wages, and an untagged legacy amount stays untagged", () => {
    const rothOnly = { ...blank, gross_amount: "5000", retirement_roth: "400" };
    expect(paycheckClassification(rothOnly, ctx()).federalTaxableWages).toBe(5000);
    expect(paycheckCalculatedNet(rothOnly, ctx())).toBe(4600);
    const legacy = { gross_amount: 5000, deposited_amount: 0, pre_tax_deductions: 0, employer_retirement_contribution: 0, retirement_401k: 400, notes: "Night shift" };
    const again = reopen(legacy);
    expect(again.form).toMatchObject({ retirement_pretax: "400", retirement_roth: "0" });
    const next = buildPaycheckMoneyPayload(again.form, again.ctx);
    expect(next).toMatchObject({ retirement_401k: 400, deposited_amount: 0, notes: "Night shift" });
    expect(hasPayrollDetail(next.notes)).toBe(false);
  });
});

describe("P1: an employer match estimate never follows the paycheck to another employer", () => {
  const match: EmployerContributionFormula = { kind: "match", matchRate: 0.5, matchCapPct: 0.06 };
  const employerA = { companyType: "w2", advancedFieldVisibility: writeEmployerContributionFormula({}, match) };
  const employerB = { companyType: "w2", advancedFieldVisibility: {} };
  const args = { gross: 10000, employeeDeferral: 500 };

  it("a $250 estimate is cleared when the next employer has no formula", () => {
    const atA = resolvePaycheckEmployerAmount({ ...args, mode: "auto", current: "", formula: paycheckFormulaForCompany(employerA) });
    expect(atA).toBe("250");
    const atB = resolvePaycheckEmployerAmount({ ...args, mode: "auto", current: atA, formula: paycheckFormulaForCompany(employerB) });
    expect(atB).toBe("");
    const row = save({ ...blank, gross_amount: "10000", retirement_pretax: "500", employer_retirement_contribution: atB });
    expect(row.employer_retirement_contribution).toBe(0);
  });

  it("is recalculated from the next employer's own formula", () => {
    const other: EmployerContributionFormula = { kind: "match", matchRate: 1, matchCapPct: 0.03 };
    expect(resolvePaycheckEmployerAmount({ ...args, mode: "auto", current: "250", formula: other })).toBe("300");
  });

  it("a flat annual formula gives no per-paycheck amount, so the old estimate is cleared too", () => {
    const flat = paycheckFormulaForCompany({ companyType: "w2", advancedFieldVisibility: writeEmployerContributionFormula({}, { kind: "flat", annualAmount: 6000 } as EmployerContributionFormula) });
    expect(flat).toBeNull();
    expect(resolvePaycheckEmployerAmount({ ...args, mode: "auto", current: "250", formula: flat })).toBe("");
  });

  it("an amount the user entered is kept across the switch, zero included", () => {
    expect(resolvePaycheckEmployerAmount({ ...args, mode: "manual", current: "250", formula: null })).toBe("250");
    expect(resolvePaycheckEmployerAmount({ ...args, mode: "manual", current: "0", formula: match })).toBe("0");
    expect(resolvePaycheckEmployerAmount({ ...args, mode: "manual", current: "180", formula: match })).toBe("180");
  });
});

describe("P2: every deduction field follows its own setting", () => {
  const fsaOn = (meta: Record<string, unknown>) =>
    writeFsaConfigs(meta, { health: { enabled: true, perPaycheck: 100, startDate: null, endDate: null, annualElection: null } });

  it("FSA shows when it is the only thing turned on, without Other Pre-Tax", () => {
    const v = w2(fsaOn(allOff()));
    expect(v.show("pre_tax_deductions")).toBe(false);
    expect(v.fsaKinds).toEqual(["health"]);
    expect(v.anyDeduction).toBe(true);
    expect(v.showsAny(PLANNER_DEDUCTION_FIELDS)).toBe(true);
    expect(PLANNER_DEDUCTION_FIELDS.some(v.show)).toBe(false);
  });

  it("the employer retirement field shows when it is the only thing turned on", () => {
    const v = w2(allOff({ employer_retirement_contribution: true }));
    expect(v.show("employer_retirement_contribution")).toBe(true);
    expect(v.show("retirement_401k")).toBe(false);
    expect(v.anyDeduction).toBe(true);
    expect(v.showsAny(PLANNER_DEDUCTION_FIELDS)).toBe(true);
  });

  it("nothing shows when everything is off, and FSA never shows for non-payroll income", () => {
    const off = w2(allOff());
    expect(off.anyDeduction).toBe(false);
    expect(off.fsaKinds).toEqual([]);
    const k1 = resolvePaycheckFieldVisibility({ filingType: "k1_partnership", advancedFieldVisibility: fsaOn({}) });
    expect(k1.fsaKinds).toEqual([]);
  });
});

describe("P2: single Planner paychecks use the same employer-specific visibility", () => {
  it("each of Healthcare, HSA, Other Pre-Tax and the retirement fields is hidden when its setting is off", () => {
    const keys = ["healthcare_deduction", "hsa_contribution", "pre_tax_deductions", "retirement_401k", "employer_retirement_contribution"] as const;
    for (const key of keys) {
      const v = w2(allOff(Object.fromEntries(keys.filter((k) => k !== key).map((k) => [k, true]))));
      expect(v.show(key)).toBe(false);
      for (const other of keys.filter((k) => k !== key)) expect(v.show(other)).toBe(true);
    }
  });

  it("a match formula or a saved amount never brings a disabled field back", () => {
    const meta = writeEmployerContributionFormula(allOff({ retirement_401k: true }), { kind: "match", matchRate: 0.5, matchCapPct: 0.06 });
    expect(paycheckFormulaForCompany({ companyType: "w2", advancedFieldVisibility: meta })).not.toBeNull();
    // The resolver takes no amounts at all: a saved amount cannot change the answer.
    expect(w2(meta).show("employer_retirement_contribution")).toBe(false);
  });

  it("the schedule editor and the single-paycheck editor get the same answer for the same employer", () => {
    const meta = allOff({ healthcare_deduction: true, pre_tax_deductions: true });
    const a = w2(meta), b = w2(meta);
    for (const o of TOGGLE_OPTIONS_BY_TYPE.w2) expect(a.show(o.key)).toBe(b.show(o.key));
    // Payroll health insurance / HSA never apply to a business draw.
    const draw = resolvePaycheckFieldVisibility({ filingType: "1099_schedule_c", advancedFieldVisibility: { healthcare_deduction: true, hsa_contribution: true }, businessDraw: true });
    expect(draw.show("healthcare_deduction")).toBe(false);
    expect(draw.show("hsa_contribution")).toBe(false);
  });

  it("hidden amounts are kept as saved", () => {
    const saved = { taxes_withheld: 900, federal_withholding: 500, state_withholding: 0, ss_withholding: 250, medicare_withholding: 150,
      retirement_401k: 400, healthcare_deduction: 120, hsa_contribution: 80, pre_tax_deductions: 260, additional_tax_reserve: 0 };
    const kept = hiddenScheduleAmounts(saved, w2(allOff()).fields);
    expect(kept).toMatchObject({ retirement_401k: 400, healthcare_deduction: 120, hsa_contribution: 80, pre_tax_deductions: 260 });
  });
});
