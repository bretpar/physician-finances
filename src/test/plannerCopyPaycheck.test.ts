import { describe, it, expect } from "vitest";
import { generateYearScopedProjectedPaychecks } from "@/hooks/useProjectedIncome";
import { buildPaycheckCopyTemplate, canCopyPaycheck } from "@/lib/plannerCopyPaycheck";
import { automaticPayrollParts, carryPayrollTaxTreatment, withAutomaticPayrollNote } from "../../supabase/functions/_shared/payrollTaxCore";
import { applyPayrollTax, ledgerFields as dailyLedgerFields, resolveOccurrence } from "../../supabase/functions/planner-convert-daily/calc";

/**
 * Copy Paycheck: a copied projected W-2 paycheck is a new, independent
 * one-time planned paycheck that goes through the regular Planner generator.
 */

const stream = (over: Record<string, unknown>): any => ({
  id: "s1", user_id: "u", organization_id: null, company: "Hospital", company_type: "w2",
  pay_frequency: "monthly", custom_interval_days: null, start_date: "2026-01-15", end_date: null,
  paycheck_amount: 10000, taxes_withheld: 2265, retirement_401k: 500, employer_retirement_contribution: 0,
  pre_tax_deductions: 100, is_active: true, include_in_tax: true, source_id: "c1", ui_income_subtype: "w2_user",
  federal_withholding: 1500, state_withholding: 0, ss_withholding: 620, medicare_withholding: 145,
  healthcare_deduction: 200, hsa_contribution: 50, additional_tax_reserve: 0, notes: "",
  forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: "", updated_at: "",
  ...over,
});
const generate = (streams: any[], year: number, opts: { overrides?: any[]; conversions?: any[]; entries?: any[] } = {}) =>
  generateYearScopedProjectedPaychecks(streams, [], opts.entries ?? [], opts.overrides ?? [], opts.conversions ?? [], [], undefined, null, undefined, undefined, year);
const gross = (rows: any[]) => Math.round(rows.filter((r) => !r.isSkipped).reduce((s, r) => s + r.grossAmount, 0) * 100) / 100;
const view = (rows: any[], streamId: string) => rows.filter((r) => r.streamId === streamId).map((r) => ({
  date: r.date, gross: r.grossAmount, tax: r.taxesWithheld, ss: r.ssWithholding, medicare: r.medicareWithholding,
  retirement: r.retirement401k, preTax: r.preTaxDeductions, status: r.matchStatus,
}));
/** What saving the copy editor does: hide internal notes in the form, carry them on save, and create a new row. */
const saveCopy = (template: any, date: string, id = "copy1") => stream({
  ...template, id, start_date: date,
  notes: carryPayrollTaxTreatment(withAutomaticPayrollNote(template.notes, false), template.notes),
});

describe("Copy Paycheck", () => {
  const original = stream({});
  const base2026 = generate([original], 2026);
  const source = base2026.find((p) => p.date === "2026-06-15")!;

  it("is offered for projected W-2 paychecks only", () => {
    expect(canCopyPaycheck(source, original)).toBe(true);
    expect(canCopyPaycheck({ ...source, type: "bonus" }, original)).toBe(false);
    expect(canCopyPaycheck({ ...source, isSkipped: true }, original)).toBe(false);
    expect(canCopyPaycheck(source, stream({ company_type: "1099" }))).toBe(false);
  });

  it("copies employer, pay, withholding, retirement and deductions, with no date, link or conversion data", () => {
    const t = buildPaycheckCopyTemplate({ entry: source, stream: original });
    expect(t).toMatchObject({
      company: "Hospital", company_type: "w2", source_id: "c1", ui_income_subtype: "w2_user",
      pay_frequency: "single", start_date: "", end_date: null,
      paycheck_amount: 10000, taxes_withheld: 2265, federal_withholding: 1500,
      ss_withholding: 620, medicare_withholding: 145, retirement_401k: 500,
      healthcare_deduction: 200, hsa_contribution: 50, pre_tax_deductions: 100,
      is_active: true, include_in_tax: true,
    });
    expect(Object.keys(t)).not.toContain("id");
    expect(JSON.stringify(t)).not.toMatch(/matched|linked|conversion|Converted to actual income/i);
  });

  it("copied to December 31, 2026 raises 2026 projected income by exactly the copied amount, once", () => {
    const copy = saveCopy(buildPaycheckCopyTemplate({ entry: source, stream: original }), "2026-12-31");
    const after = generate([original, copy], 2026);
    expect(gross(after) - gross(base2026)).toBe(10000);
    expect(after.filter((p) => p.streamId === "copy1")).toHaveLength(1);
    expect(after.find((p) => p.streamId === "copy1")!.date).toBe("2026-12-31");
    expect(generate([original, copy], 2027).filter((p) => p.streamId === "copy1")).toHaveLength(0);
  });

  it("leaves the original recurring schedule unchanged", () => {
    const snapshot = JSON.stringify(original);
    const copy = saveCopy(buildPaycheckCopyTemplate({ entry: source, stream: original }), "2026-12-31");
    expect(JSON.stringify(original)).toBe(snapshot);
    expect(view(generate([original, copy], 2026), "s1")).toEqual(view(base2026, "s1"));
  });

  it("editing or deleting the copy does not affect the original", () => {
    const copy = saveCopy(buildPaycheckCopyTemplate({ entry: source, stream: original }), "2026-12-31");
    const edited = { ...copy, paycheck_amount: 4000, taxes_withheld: 906, federal_withholding: 600, ss_withholding: 248, medicare_withholding: 58 };
    const afterEdit = generate([original, edited], 2026);
    expect(view(afterEdit, "s1")).toEqual(view(base2026, "s1"));
    expect(gross(afterEdit) - gross(base2026)).toBe(4000);
    const afterDelete = generate([original], 2026);
    expect(view(afterDelete, "s1")).toEqual(view(base2026, "s1"));
    expect(gross(afterDelete)).toBe(gross(base2026));
  });

  it("converting the original does not convert the copy, and the copy converts once on its own", () => {
    const copy = saveCopy(buildPaycheckCopyTemplate({ entry: source, stream: original }), "2026-12-31");
    const originalConverted = generate([original, copy], 2026, {
      conversions: [{ stream_id: "s1", occurrence_date: "2026-06-15", status: "converted", bonus_event_id: null, income_entry_id: "e1", transaction_id: null }],
    });
    expect(originalConverted.find((p) => p.streamId === "s1" && p.date === "2026-06-15")!.matchStatus).toBe("converted");
    expect(originalConverted.find((p) => p.streamId === "copy1")!.matchStatus).not.toBe("converted");
    const copyConverted = generate([original, copy], 2026, {
      conversions: [{ stream_id: "copy1", occurrence_date: "2026-12-31", status: "converted", bonus_event_id: null, income_entry_id: "e2", transaction_id: null }],
    });
    expect(copyConverted.filter((p) => p.streamId === "copy1")).toHaveLength(1);
    expect(copyConverted.find((p) => p.streamId === "copy1")!.matchStatus).toBe("converted");
    expect(copyConverted.filter((p) => p.streamId === "s1" && p.matchStatus === "converted")).toHaveLength(0);
  });

  it("copied to January 2027 belongs to 2027 only", () => {
    const copy = saveCopy(buildPaycheckCopyTemplate({ entry: source, stream: original }), "2027-01-08");
    const in2026 = generate([original, copy], 2026);
    expect(in2026.filter((p) => p.streamId === "copy1")).toHaveLength(0);
    expect(gross(in2026)).toBe(gross(base2026));
    const in2027 = generate([original, copy], 2027).filter((p) => p.streamId === "copy1");
    expect(in2027).toHaveLength(1);
    expect(in2027[0]).toMatchObject({ date: "2027-01-08", grossAmount: 10000 });
  });

  it("carries the paycheck's own Social Security, not a reduced amount after the annual limit", () => {
    // $20,000 a month reaches the 2026 wage base late in the year: December's Social Security is reduced.
    const high = stream({ paycheck_amount: 20000, federal_withholding: 4000, ss_withholding: 1240, medicare_withholding: 290, taxes_withheld: 5530, retirement_401k: 0, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0 });
    const rows = generate([high], 2026);
    const december = rows.find((p) => p.date === "2026-12-15")!;
    expect(december.ssWithholding).toBeLessThan(1240);
    expect(december.payrollTax?.additionalMedicare).toBeGreaterThan(0);
    const t = buildPaycheckCopyTemplate({ entry: december, stream: high });
    expect(t.ss_withholding).toBe(1240);
    expect(t.federal_withholding + t.ss_withholding + t.medicare_withholding).toBeCloseTo(t.taxes_withheld, 2);
    expect(automaticPayrollParts(t.notes)).toEqual({ socialSecurity: true, medicare: true });
    // Priced at its own date: in January 2027 both annual limits have started over.
    const january = generate([high, saveCopy(t, "2027-01-08")], 2027).find((p) => p.streamId === "copy1")!;
    expect(january.ssWithholding).toBe(1240);
    expect(january.payrollTax).toMatchObject({ socialSecurityFixed: false, medicareFixed: false, additionalMedicare: 0 });
  });

  it("copies a single-paycheck edit's amounts and keeps a typed-in employer amount manual", () => {
    const override: any = {
      id: "o1", stream_id: "s1", override_date: "2026-06-15", new_date: null, action: "modify",
      paycheck_amount: 12000, taxes_withheld: 2718, retirement_401k: 800, employer_retirement_contribution: 300,
      pre_tax_deductions: 350, has_detailed_breakdown: true, federal_withholding: 1800, state_withholding: 0,
      ss_withholding: 744, medicare_withholding: 174, healthcare_deduction: 200, hsa_contribution: 50,
      additional_tax_reserve: 0, notes: "\n[paycheckmd-employer:manual]",
    };
    const entry = generate([original], 2026, { overrides: [override] }).find((p) => p.date === "2026-06-15")!;
    const t = buildPaycheckCopyTemplate({ entry, stream: original, override });
    expect(t).toMatchObject({
      paycheck_amount: 12000, federal_withholding: 1800, ss_withholding: 744, medicare_withholding: 174,
      retirement_401k: 800, employer_retirement_contribution: 300,
      healthcare_deduction: 200, hsa_contribution: 50, pre_tax_deductions: 100,
    });
    expect(t.notes).toContain("[paycheckmd-employer:manual]");
    expect(t.notes).not.toContain("paycheckmd-payroll:auto");
  });

  it("keeps manual payroll overrides on December 31: $6,885 net, also after reopening and in daily conversion", () => {
    const original = stream({
      start_date: "2026-12-20", taxes_withheld: 2765, federal_withholding: 2000,
      retirement_401k: 300, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 50,
    });
    const override: any = {
      id: "o1", stream_id: "s1", override_date: "2026-12-20", new_date: null, action: "modify",
      paycheck_amount: 10000, taxes_withheld: 2765, retirement_401k: 300, employer_retirement_contribution: 0,
      pre_tax_deductions: 50, has_detailed_breakdown: true, federal_withholding: 2000, state_withholding: 0,
      ss_withholding: 620, medicare_withholding: 145, healthcare_deduction: 0, hsa_contribution: 50,
      additional_tax_reserve: 0, notes: "Typed payroll amounts",
    };
    // The employer is over both annual thresholds. The manual source keeps $620
    // Social Security and no Additional Medicare; losing that treatment changes
    // the copy's net by exactly $530.45 ($620 − $89.55 Additional Medicare).
    const entries = [{
      id: "ytd", income_date: "2026-12-01", company: "Hospital", source_id: "c1", paycheck_amount: 200000,
      income_type: "w2", status: "received", ss_withholding: 11439,
    }];
    const source = generate([original], 2026, { overrides: [override], entries }).find((p) => p.date === "2026-12-20")!;
    expect(source).toMatchObject({ ssWithholding: 620, medicareWithholding: 145, taxesWithheld: 2765, netAmount: 6885 });
    const t = buildPaycheckCopyTemplate({ entry: source, stream: original, override });
    expect(automaticPayrollParts(t.notes)).toEqual({ socialSecurity: false, medicare: false });
    const saved = saveCopy(t, "2026-12-31");
    const copy = generate([original, saved], 2026, { overrides: [override], entries }).find((p) => p.streamId === "copy1")!;
    expect(copy).toMatchObject({ ssWithholding: 620, medicareWithholding: 145, taxesWithheld: 2765, netAmount: 6885 });
    expect(copy.payrollTax).toMatchObject({ fixed: true, socialSecurityFixed: true, medicareFixed: true, additionalMedicare: 0 });

    const daily = applyPayrollTax(
      { ...resolveOccurrence(saved, undefined, "2026-12-31"), type: "paycheck" } as any,
      { w2: true, baseline: { actualWages: 200000, actualSocialSecurityWithheld: 11439 } },
    ) as any;
    expect(daily).toMatchObject({ ssWithholding: 620, medicareWithholding: 145, taxesWithheld: 2765 });
    expect(dailyLedgerFields(daily, false).deposited_amount).toBe(6885);
  });

  it("preserves explicit zero Social Security and Medicare overrides", () => {
    const original = stream({
      start_date: "2026-12-20", taxes_withheld: 2000, federal_withholding: 2000,
      ss_withholding: 0, medicare_withholding: 0, retirement_401k: 300,
      pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 50,
    });
    const override: any = {
      id: "o1", stream_id: "s1", override_date: "2026-12-20", new_date: null, action: "modify",
      paycheck_amount: 10000, taxes_withheld: 2000, retirement_401k: 300, employer_retirement_contribution: 0,
      pre_tax_deductions: 50, has_detailed_breakdown: true, federal_withholding: 2000, state_withholding: 0,
      ss_withholding: 0, medicare_withholding: 0, healthcare_deduction: 0, hsa_contribution: 50,
      additional_tax_reserve: 0, notes: "Intentional zero payroll tax",
    };
    const source = generate([original], 2026, { overrides: [override] }).find((p) => p.date === "2026-12-20")!;
    const saved = saveCopy(buildPaycheckCopyTemplate({ entry: source, stream: original, override }), "2026-12-31");
    const copy = generate([original, saved], 2026, { overrides: [override] }).find((p) => p.streamId === "copy1")!;
    expect(copy).toMatchObject({ ssWithholding: 0, medicareWithholding: 0, taxesWithheld: 2000, netAmount: 7650 });
    expect(copy.payrollTax).toMatchObject({ fixed: true, socialSecurityFixed: true, medicareFixed: true, additionalMedicare: 0 });
  });
});
