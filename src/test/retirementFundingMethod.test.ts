/**
 * Retirement funding method (cash only): deducted before deposit, contributed
 * after deposit, or employer-funded in addition to pay. It decides the
 * expected bank deposit and remaining cash, never the saved amounts, their
 * classification, deductibility or limits.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({}), auth: {} } }));
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => "org" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/contexts/CompanyContext", () => ({ useCompanies: () => ({ companies: [] }) }));

import { expectedNetFromRecord, fromCents, retirementCashOfRecord } from "@/lib/depositReconciliation";
import {
  cashTreatmentResolver, employerFundingSettingsPatch, readRetirementFunding, resolveFormFunding, resolvePaymentCashTreatment,
  resolveRetirementFundingDefaults, withRetirementFunding, withRetirementSeparate,
} from "@/lib/paymentCashTreatment";
import { buildBusinessReconciliation, buildPersonalReconciliation } from "@/hooks/useDepositReconciliation";
import { buildOccurrenceLedgerFields, plannerRecordNotes } from "@/lib/plannerOccurrenceLedger";
import { classifyPaycheck, readPayrollDetail, retirementCashSplit, withPayrollDetail } from "@/lib/payrollDetail";
import { buildPaycheckMoneyPayload, hydratePaycheckClassified, paycheckCalculatedNet } from "@/lib/personalPaycheckPayload";
import { buildPlannerClassified, plannerClassifiedSource, previousPaycheckPlanSource } from "@/lib/plannerPaycheckDetail";
import { ledgerFields, recordNotes } from "../../supabase/functions/planner-convert-daily/calc";
import { EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY } from "@/lib/filingTypes";

const company = (id: string, companyType: string, extra: Record<string, unknown> = {}) => ({
  id, name: id, companyType, advancedFieldVisibility: { retirement_401k: true, employer_retirement_contribution: true, ...extra } as any,
});
const fundNotes = (fund: Record<string, string>, notes = "") => withRetirementFunding(notes, fund as any);
const deposit = (amount: number, id = "dep") => ({
  id, amount, transaction_type: "income", status: "merged", source_type: "plaid", origin_type: "manual", vendor: "ACH", transaction_date: "2026-05-08", linked_group_id: "g",
});
const payTx = (amount: number, source_id: string, o: Record<string, any> = {}) => ({
  id: "pay", amount, transaction_type: "income", status: "active", source_type: "manual", origin_type: "manual", source_id, vendor: source_id,
  transaction_date: "2026-05-07", linked_group_id: "g", ...o,
});
const items = (txs: any[]) => txs.map((t) => ({ itemId: t.id, transaction: t, source: t.source_type === "plaid" ? "imported" : "manual", isCanonical: t.id === "pay" })) as any[];
const reconcileBusiness = (entry: any, tx: any, deposits: any[], companies: any[]) =>
  buildBusinessReconciliation(tx, items([tx, ...deposits]), new Map([["pay", entry]]), undefined, undefined, undefined, cashTreatmentResolver(companies))!;

describe("Scenario A — WWEP 1099, Solo 401(k) employer contribution funded after deposit", () => {
  const wwep = company("wwep", "1099_schedule_c");
  const entry = (o: Record<string, any> = {}) => ({
    id: "e", linked_transaction_id: "pay", source_id: "wwep", income_type: "1099_schedule_c", paycheck_amount: 3360, gross_amount: 3360,
    deposited_amount: 0, retirement_401k: 0, employer_retirement_contribution: 400, taxes_withheld: 0, notes: fundNotes({ er: "after" }), ...o,
  });

  it("expected bank deposit $3,360, difference $0, remaining cash $2,960", () => {
    const rec = reconcileBusiness(entry(), payTx(3360, "wwep"), [deposit(3360)], [wwep]);
    expect(fromCents(rec.reconciliation.expectedCents)).toBe(3360);
    expect(fromCents(rec.reconciliation.differenceCents)).toBe(0);
    expect(rec.reconciliation.status).toBe("reconciled");
    expect(fromCents(rec.afterDepositCents!)).toBe(400);
    expect(fromCents(rec.reconciliation.expectedCents - rec.afterDepositCents!)).toBe(2960);
  });

  it("before the fix: the same payment under 'reduces my paycheck' expected $2,960 and showed a false +$400", () => {
    const legacy = entry({ notes: "" });
    const on = company("wwep", "1099_schedule_c", { [EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY]: true });
    const rec = reconcileBusiness(legacy, payTx(3360, "wwep"), [deposit(3360)], [on]);
    expect(fromCents(rec.reconciliation.expectedCents)).toBe(2960);
    expect(fromCents(rec.reconciliation.differenceCents)).toBe(400);
    // Correcting the method on the payment itself settles it, whatever the company setting says.
    const fixed = reconcileBusiness(entry({ deposited_amount: 2960 }), payTx(3360, "wwep"), [deposit(3360)], [on]);
    expect(fromCents(fixed.reconciliation.expectedCents)).toBe(3360);
    expect(fixed.reconciliation.status).toBe("reconciled");
  });

  it("the $400 stays an employer contribution; nothing saved on the payment changes", () => {
    const e = entry();
    const before = JSON.stringify(e);
    const cash = retirementCashOfRecord(e, resolvePaymentCashTreatment(e, [wwep]));
    expect(cash).toMatchObject({ employerFunding: "after", fromDeposit: 0, afterDeposit: 400 });
    expect(e.employer_retirement_contribution).toBe(400);
    expect(JSON.stringify(e)).toBe(before);
  });
});

describe("Scenario B — Vituity K-1, retirement deducted before deposit", () => {
  const vituity = company("vituity", "k1_partnership");
  const entry = {
    id: "e", linked_transaction_id: "pay", source_id: "vituity", income_type: "k1_partnership", paycheck_amount: 10000, gross_amount: 10000,
    deposited_amount: 0, retirement_401k: 1000, employer_retirement_contribution: 0, taxes_withheld: 0, notes: fundNotes({ ee: "deducted" }),
  };
  it("expected bank deposit $9,000, difference $0, remaining cash $9,000", () => {
    const rec = reconcileBusiness(entry, payTx(10000, "vituity"), [deposit(9000)], [vituity]);
    expect(fromCents(rec.reconciliation.expectedCents)).toBe(9000);
    expect(fromCents(rec.reconciliation.differenceCents)).toBe(0);
    expect(fromCents(rec.reconciliation.expectedCents - (rec.afterDepositCents ?? 0))).toBe(9000);
    // Gross (the K-1 income figure) is untouched: the deposit is cash, not income.
    expect(entry.gross_amount).toBe(10000);
  });
});

describe("Scenario C — W-2 payroll", () => {
  const paycheck = {
    id: "p", source_id: "hospital", income_type: "w2", gross_amount: 5000, paycheck_amount: 5000, deposited_amount: 0,
    taxes_withheld: 0, retirement_401k: 500, employer_retirement_contribution: 250, notes: fundNotes({ ee: "deducted", er: "addition" }),
  };
  it("employee 401(k) deducted, employer match in addition: expected bank deposit $4,500, total retirement $750", () => {
    const treatmentOf = cashTreatmentResolver([company("hospital", "w2")]);
    const rec = buildPersonalReconciliation(paycheck, null, undefined, undefined, undefined, treatmentOf)!;
    expect(fromCents(rec.reconciliation.expectedCents)).toBe(4500);
    expect(rec.afterDepositCents).toBe(0);
    expect(paycheck.retirement_401k + paycheck.employer_retirement_contribution).toBe(750);
  });
  it("the match never reduces the deposit even if the company setting later says 'reduces my paycheck'", () => {
    const on = cashTreatmentResolver([company("hospital", "w2", { [EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY]: true })]);
    expect(expectedNetFromRecord(paycheck, { treatment: on(paycheck) })).toBe(4500);
  });
  it("wages and classified retirement are identical under every funding method", () => {
    const base = { gross: 5000, retirement: 500, employerRetirement: 250, withholding: 0 };
    const plain = classifyPaycheck(base);
    for (const fund of [{ ee: "after" }, { er: "after" }, { ee: "after", er: "deducted" }, { ee: "deducted", er: "addition" }] as any[]) {
      const c = classifyPaycheck({ ...base, detail: { fund } });
      expect(c.federalTaxableWages).toBe(plain.federalTaxableWages);
      expect(c.federalTaxableWages).toBe(4500);
      expect(c.ficaWages).toBe(plain.ficaWages);
      expect(c.retirement).toEqual(plain.retirement);
    }
    expect(classifyPaycheck({ ...base, detail: { fund: { ee: "after" } } }).calculatedNetPay).toBe(5000);
    expect(plain.calculatedNetPay).toBe(4500);
  });
});

describe("Scenario D — a genuine discrepancy is still a discrepancy", () => {
  const wwep = company("wwep", "1099_schedule_c");
  const entry = {
    id: "e", linked_transaction_id: "pay", source_id: "wwep", income_type: "1099_schedule_c", paycheck_amount: 3360, gross_amount: 3360,
    deposited_amount: 0, retirement_401k: 0, employer_retirement_contribution: 400, taxes_withheld: 0, notes: fundNotes({ er: "after" }),
  };
  it("deposit $3,000 against expected $3,360: −$360, open for review (not explained away by the $400)", () => {
    const rec = reconcileBusiness(entry, payTx(3360, "wwep"), [deposit(3000)], [wwep]);
    expect(fromCents(rec.reconciliation.expectedCents)).toBe(3360);
    expect(fromCents(rec.reconciliation.differenceCents)).toBe(-360);
    expect(["partially_matched", "discrepancy"]).toContain(rec.reconciliation.status);
    // Several deposits still add up against the same expected amount.
    const two = reconcileBusiness(entry, payTx(3360, "wwep"), [deposit(3000), deposit(360, "dep2")], [wwep]);
    expect(two.reconciliation.status).toBe("reconciled");
  });
  it("a deposit short by exactly the retirement amount is not auto-resolved", () => {
    const rec = reconcileBusiness(entry, payTx(3360, "wwep"), [deposit(2960)], [wwep]);
    expect(fromCents(rec.reconciliation.differenceCents)).toBe(-400);
    expect(rec.reconciliation.status).not.toBe("reconciled");
  });
});

describe("one shared rule, no double subtraction", () => {
  it("each dollar is either taken from the deposit or funded afterwards, never both", () => {
    for (const ee of ["deducted", "after"] as const) for (const er of ["deducted", "after", "addition"] as const) {
      const c = retirementCashSplit({ employee: 500, employer: 250, funding: { ee, er } });
      const inAddition = er === "addition" ? 250 : 0;
      expect(c.fromDeposit + c.afterDeposit + inAddition).toBe(750);
    }
  });
  it("Planner occurrence, in-app conversion and the daily job save the same net", () => {
    const detail = { fund: { ee: "after", er: "after" } } as any;
    const app = buildOccurrenceLedgerFields({ grossAmount: 3360, taxesWithheld: 0, retirement401k: 200, employerRetirementContribution: 400, preTaxDeductions: 0, healthcareDeduction: 0, hsaContribution: 0, payrollDetail: detail, employerRetirementReducesPaycheck: true } as any);
    const daily = ledgerFields({ amount: 3360, taxesWithheld: 0, retirement401k: 200, employerRetirement: 400, preTaxDeductions: 0, healthcareDeduction: 0, hsaContribution: 0, payrollDetail: detail, type: "paycheck" } as any, true);
    expect(app.deposited_amount).toBe(3360);
    expect(daily.deposited_amount).toBe(3360);
    expect(app.retirement_401k).toBe(200);
    expect(app.employer_retirement_contribution).toBe(400);
    // The method rides with the recorded payment, so reconciliation agrees with the saved net.
    expect(readPayrollDetail(plannerRecordNotes(false, detail)).fund).toEqual(detail.fund);
    expect(readPayrollDetail(recordNotes({ type: "paycheck", payrollDetail: detail } as any)).fund).toEqual(detail.fund);
  });
});

describe("employer defaults and per-payment overrides", () => {
  it("the employer default extends the existing setting; no second switch", () => {
    expect(resolveRetirementFundingDefaults("w2", { employer_retirement_contribution: true })).toEqual({ employee: "deducted", employer: "addition" });
    expect(resolveRetirementFundingDefaults("k1_partnership", { employer_retirement_contribution: true, [EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY]: true }).employer).toBe("deducted");
    const after = { employer_retirement_contribution: true, ...employerFundingSettingsPatch("after"), employee_retirement_funding: "after" };
    expect(after[EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY]).toBe(false);
    expect(resolveRetirementFundingDefaults("1099_schedule_c", after)).toEqual({ employee: "after", employer: "after" });
    expect(employerFundingSettingsPatch("deducted")[EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY]).toBe(true);
  });

  it("a new payment takes the defaults; a saved payment keeps its own when defaults change", () => {
    const defaults = { employee: "after", employer: "after" } as const;
    const fresh = resolveFormFunding({ chosen: {}, defaults, employeeAmount: 500, employerAmount: 400 });
    expect(fresh.toSave).toEqual({ ee: "after", er: "after" });
    // Saved as "in addition to pay"; the default later becomes "after deposit".
    const saved = resolveFormFunding({ chosen: {}, saved: { er: "addition" }, employeeAmount: 0, employerAmount: 400 });
    expect(saved.effective.er).toBe("addition");
    expect(saved.toSave).toEqual({ er: "addition" });
    // The user's pick on the payment wins over both.
    expect(resolveFormFunding({ chosen: { employer: "deducted" }, saved: { er: "addition" }, defaults, employerAmount: 400 }).toSave).toEqual({ er: "deducted" });
  });

  it("a legacy payment (no method) behaves exactly as before and is not stamped on re-save", () => {
    const legacy = { gross_amount: 5000, retirement_401k: 300, employer_retirement_contribution: 250, taxes_withheld: 0, source_id: "c", income_type: "k1_partnership", notes: "typed note" };
    const on = cashTreatmentResolver([company("c", "k1_partnership", { [EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY]: true })]);
    const off = cashTreatmentResolver([company("c", "k1_partnership", { employee_retirement_funding: "after", employer_retirement_funding: "after" })]);
    expect(expectedNetFromRecord(legacy, { treatment: on(legacy) })).toBe(4450);
    // New "after deposit" defaults never reach a payment that has no method of its own.
    expect(expectedNetFromRecord(legacy, { treatment: off(legacy) })).toBe(4700);
    expect(resolveFormFunding({ chosen: {}, employerReduces: true, employeeAmount: 300, employerAmount: 250 })).toEqual({ effective: { ee: "deducted", er: "deducted" }, toSave: undefined });
    // The earlier "made separately" marker still reads as contributed after deposit.
    expect(readRetirementFunding(withRetirementSeparate("n", true))).toEqual({ ee: "after" });
    const marked = { ...legacy, notes: withRetirementSeparate("", true) };
    expect(expectedNetFromRecord(marked, { treatment: off(marked) })).toBe(5000);
  });

  it("a typed or bank-matched Net Received is kept; only an earlier formula estimate follows a corrected method", () => {
    const base = { gross_amount: 5000, retirement_401k: 300, employer_retirement_contribution: 250, taxes_withheld: 0, notes: fundNotes({ ee: "after", er: "addition" }) };
    expect(expectedNetFromRecord({ ...base, deposited_amount: 4700 })).toBe(5000); // old estimate (employee deducted)
    expect(expectedNetFromRecord({ ...base, deposited_amount: 4812.34 })).toBe(4812.34); // the user's own amount
  });
});

describe("persistence: save, reopen, copy and convert keep the method", () => {
  const form = {
    gross_amount: "5000", net_received: "", federal_withholding: "", ss_withholding: "", medicare_withholding: "", total_federal_payroll_taxes: "",
    state_withholding: "", retirement_pretax: "500", retirement_roth: "", mandatory_pension: "", employer_db_pension: "", after_tax_deductions: "",
    deductions_pre_tax: "", fsa_health: "", fsa_dependent_care: "", fsa_limited_purpose: "", healthcare_deduction: "", hsa_contribution: "",
    employer_hsa_contribution: "", employer_retirement_contribution: "250", notes: "my note",
  } as any;
  const ctx = { stateIncomeTaxEnabled: false, employerReduces: { retirement: false, hsa: false } };

  it("Personal Income: a picked method is saved in the paycheck and comes back on reopen", () => {
    const picked = { ...form, funding_employee: "after", funding_employer: "after" };
    expect(paycheckCalculatedNet(picked, ctx)).toBe(5000);
    const saved = buildPaycheckMoneyPayload(picked, ctx);
    expect(saved.deposited_amount).toBe(5000);
    expect(saved.retirement_401k).toBe(500);
    expect(saved.employer_retirement_contribution).toBe(250);
    expect(readPayrollDetail(saved.notes).fund).toEqual({ ee: "after", er: "after" });
    expect(hydratePaycheckClassified({ retirement_401k: 500, notes: saved.notes }).notes).toBe("my note");
    // Reopen and save without touching the method: unchanged.
    const again = buildPaycheckMoneyPayload(form, { ...ctx, savedNotes: saved.notes, savedRetirement: 500 });
    expect(readPayrollDetail(again.notes).fund).toEqual({ ee: "after", er: "after" });
    expect(again.deposited_amount).toBe(5000);
    expect(expectedNetFromRecord({ ...again, id: "p" })).toBe(5000);
  });

  it("Personal Income: an untouched legacy paycheck is saved without a method", () => {
    const saved = buildPaycheckMoneyPayload(form, { ...ctx, savedNotes: "old", savedRetirement: 500 });
    expect(readPayrollDetail(saved.notes).fund).toBeUndefined();
    expect(saved.deposited_amount).toBe(4500);
  });

  it("Planner: schedule edit, single-paycheck edit and 'copy a previous paycheck' keep the method", () => {
    const classified = { retirement_401k: "500", retirement_roth: "", mandatory_pension: "", employer_db_pension: "", after_tax_deductions: "" };
    const built = buildPlannerClassified({ ...classified, funding_employer: "after" }, null, { employerAmount: 250, defaults: { employee: "deducted", employer: "addition" } });
    expect(built.detail.fund).toEqual({ er: "after" });
    const streamNotes = built.withNotes("plan");
    // Re-edit by a form that never touches funding (and has no employer field).
    const source = plannerClassifiedSource({ retirement_401k: 500, notes: streamNotes });
    expect(buildPlannerClassified(classified, source).detail.fund).toEqual({ er: "after" });
    // A plan made from a recorded paycheck carries that paycheck's method.
    const copy = previousPaycheckPlanSource({ retirement_401k: 500, notes: withPayrollDetail("", { fund: { ee: "after" } }, true) } as any, [] as any);
    expect(readPayrollDetail(copy.notes).fund).toEqual({ ee: "after" });
  });

  it("business payment notes: the method is added without disturbing other payroll detail or the visible note", () => {
    const notes = withRetirementFunding(withPayrollDetail("visible", { postTax: 25 }), { er: "after" });
    expect(readPayrollDetail(notes)).toEqual({ postTax: 25, fund: { er: "after" } });
    expect(withRetirementFunding(notes, undefined)).toBe(withPayrollDetail("visible", { postTax: 25 }));
    expect(withRetirementFunding(withRetirementSeparate("visible", true), { ee: "after" })).not.toContain("paycheckmd-retirement:separate");
  });
});
