import { describe, it, expect } from "vitest";
import { checkPayrollArithmetic, savedPostTaxCents } from "@/lib/payrollConfirmation";
import { hiddenScheduleAmounts } from "@/lib/plannerCopyPaycheck";
import { readPayrollDetail } from "@/lib/payrollDetail";

describe("Phase 4C.1 payroll integrity", () => {
  it("paycheck confirmation subtracts the saved $25 post-tax deduction", () => {
    const entry = { notes: 'Shift pay\n[paycheckmd-detail:{"postTax":25}]' };
    const fields = {
      gross_amount: 10000, federal_withholding: 1500, ss_withholding: 620, medicare_withholding: 145,
      state_withholding: 0, retirement_401k: 500, healthcare_deduction: 300, hsa_contribution: 50,
      pre_tax_deductions: 196.18,
    };
    expect(savedPostTaxCents(entry)).toBe(2500);
    // Without the saved deduction the confirmation showed $6,688.82.
    expect(checkPayrollArithmetic(fields, null).calculatedNetCents).toBe(668882);
    const check = checkPayrollArithmetic(fields, 666382, savedPostTaxCents(entry));
    expect(check.calculatedNetCents).toBe(666382);
    expect(check.differenceCents).toBe(0);
    expect(check.issues).toEqual([]);
  });

  it("saving a schedule with hidden payroll fields keeps the saved amounts", () => {
    const notes = 'Note\n[paycheckmd-detail:{"ret":{"roth_401k":500}}]';
    const saved: any = {
      taxes_withheld: 2265, federal_withholding: 1500, state_withholding: 0, ss_withholding: 620,
      medicare_withholding: 145, retirement_401k: 500, healthcare_deduction: 0, hsa_contribution: 0,
      pre_tax_deductions: 50, additional_tax_reserve: 0, notes,
    };
    // The editor's payload for hidden retirement and pre-tax fields was 0.
    const payload: any = { retirement_401k: 0, pre_tax_deductions: 0, federal_withholding: 1500, hsa_contribution: 0, notes };
    const visible = { federal_withholding: true, hsa_contribution: true, state_withholding: true, healthcare_deduction: true, additional_tax_reserve: true };
    Object.assign(payload, hiddenScheduleAmounts(saved, visible));
    expect(payload.retirement_401k).toBe(500);
    expect(payload.pre_tax_deductions).toBe(50);
    // Classification and tax treatment travel with the notes, untouched.
    expect(readPayrollDetail(payload.notes).ret).toEqual({ roth_401k: 500 });
    // A visible field keeps what the user entered, an explicit zero included.
    const edited: any = { retirement_401k: 0 };
    Object.assign(edited, hiddenScheduleAmounts(saved, { ...visible, retirement_401k: true }));
    expect(edited.retirement_401k).toBe(0);
  });
});
