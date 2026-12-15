import { describe, it, expect } from "vitest";
import { generateYearScopedProjectedPaychecks } from "@/hooks/useProjectedIncome";
import { buildPaycheckCopyTemplate, hiddenCopyAmounts } from "@/lib/plannerCopyPaycheck";
import { readPlannerFsa } from "@/lib/fsaDeductions";
import { readPayrollDetail } from "@/lib/payrollDetail";
import { plannerEmployerMode } from "@/lib/employerMatchPaycheck";

/**
 * Copy Paycheck is an exact duplicate: every supported payroll field of the
 * selected paycheck (its effective amounts, single-paycheck edits included)
 * is on the saved copy, whether or not the editor shows the field.
 */

const DETAIL = '\n[paycheckmd-detail:{"dental":40,"vision":8,"postTax":25,"ret":{"traditional_401k":300,"roth_401k":200}}]';
const stream = (over: Record<string, unknown>): any => ({
  id: "s1", user_id: "u", organization_id: null, company: "Hospital", company_type: "w2",
  pay_frequency: "monthly", custom_interval_days: null, start_date: "2026-01-15", end_date: null,
  paycheck_amount: 10000, taxes_withheld: 2265, retirement_401k: 500, employer_retirement_contribution: 250,
  // Other pre-tax 148 = 100 other + 40 dental + 8 vision (dental and vision are included in it).
  pre_tax_deductions: 148, is_active: true, include_in_tax: true, source_id: "c1", ui_income_subtype: "w2_user",
  federal_withholding: 1500, state_withholding: 320, ss_withholding: 620, medicare_withholding: 145,
  healthcare_deduction: 200, hsa_contribution: 50, additional_tax_reserve: 75,
  notes: `Night shift differential\n[paycheckmd-employer:manual]${DETAIL}`,
  forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: "", updated_at: "",
  ...over,
});
// Employer FSA settings: all three types, effective only through June 2026.
const FSA = {
  health: { enabled: true, perPaycheck: 100, startDate: "2026-01-01", endDate: "2026-06-30" },
  dependent_care: { enabled: true, perPaycheck: 200, startDate: "2026-01-01", endDate: "2026-06-30" },
  limited_purpose: { enabled: true, perPaycheck: 30, startDate: "2026-01-01", endDate: "2026-06-30" },
} as any;
const generate = (streams: any[], year: number, overrides: any[] = []) =>
  generateYearScopedProjectedPaychecks(streams, [], [], overrides, [], [], undefined, null, undefined,
    Object.fromEntries(streams.map((s) => [s.id, FSA])), year);

const ALL_VISIBLE = {
  taxes_withheld: true, federal_withholding: true, state_withholding: true, ss_withholding: true, medicare_withholding: true,
  retirement_401k: true, healthcare_deduction: true, hsa_contribution: true, pre_tax_deductions: true, additional_tax_reserve: true,
};
const ALL_HIDDEN = Object.fromEntries(Object.keys(ALL_VISIBLE).map((k) => [k, false]));

/**
 * What the editor's save does for a copy: a field the Settings show is saved
 * from the editor (`edits` = what the user changed), a hidden field would be
 * saved as zero, and `hiddenCopyAmounts` puts the copied amount back.
 */
const AMOUNT_KEYS = ["taxes_withheld", "federal_withholding", "state_withholding", "ss_withholding", "medicare_withholding",
  "retirement_401k", "healthcare_deduction", "hsa_contribution", "pre_tax_deductions", "additional_tax_reserve"] as const;
const saveCopy = (template: any, date: string, visible: Record<string, boolean> = ALL_VISIBLE, edits: Record<string, number> = {}) => {
  const payload: any = { ...template, start_date: date };
  for (const k of AMOUNT_KEYS) {
    const shown = k === "ss_withholding" || k === "medicare_withholding" || k === "taxes_withheld"
      ? visible[k] || visible.federal_withholding : visible[k];
    payload[k] = shown ? (edits[k] ?? template[k]) : 0;
  }
  Object.assign(payload, hiddenCopyAmounts(template, visible));
  return stream({ ...payload, id: "copy1" });
};

/** Every supported payroll field of one generated paycheck. */
const fields = (p: any) => ({
  gross: p.grossAmount,
  federal: p.federalWithholding,
  state: p.stateWithholding,
  socialSecurity: p.ssWithholding,
  medicareIncludingAdditional: p.medicareWithholding,
  additionalMedicare: p.payrollTax?.additionalMedicare ?? 0,
  totalFederalTax: p.taxesWithheld,
  employeeRetirement: p.retirement401k,
  employerRetirement: p.employerRetirementContribution,
  employerEstimated: !!p.employerMatchEstimated,
  healthInsurance: p.healthcareDeduction,
  hsa: p.hsaContribution,
  fsaHealth: p.fsaDeductions?.health,
  fsaDependentCare: p.fsaDeductions?.dependent_care,
  fsaLimitedPurpose: p.fsaDeductions?.limited_purpose,
  preTaxTotalIncludingFsa: p.preTaxDeductions,
  dental: p.payrollDetail?.dental,
  vision: p.payrollDetail?.vision,
  postTax: p.payrollDetail?.postTax,
  retirementKinds: p.payrollDetail?.ret,
  taxReserve: p.additionalTaxReserve,
  netPay: p.netAmount,
});

describe("Copy Paycheck: exact duplicate of every payroll field", () => {
  const original = stream({});
  const base = generate([original], 2026);
  const source = base.find((p) => p.date === "2026-06-15")!;

  it("the fixture carries every supported field", () => {
    expect(fields(source)).toMatchObject({
      gross: 10000, federal: 1500, state: 320, socialSecurity: expect.any(Number), employeeRetirement: 500,
      employerRetirement: 250, healthInsurance: 200, hsa: 50, fsaHealth: 100, fsaDependentCare: 200, fsaLimitedPurpose: 30,
      preTaxTotalIncludingFsa: 478, dental: 40, vision: 8, postTax: 25,
      retirementKinds: { traditional_401k: 300, roth_401k: 200 }, taxReserve: 75,
    });
    expect(source.netAmount).toBeGreaterThan(0);
  });

  it("copied to December 31, 2026: field by field identical to the original paycheck", () => {
    const t = buildPaycheckCopyTemplate({ entry: source, stream: original });
    const after = generate([original, saveCopy(t, "2026-12-31")], 2026);
    const copy = after.filter((p) => p.streamId === "copy1");
    expect(copy).toHaveLength(1);
    expect(copy[0].date).toBe("2026-12-31");
    // FSA settings ended in June: the copy still carries the copied FSA amounts.
    expect(fields(copy[0])).toEqual(fields(source));
  });

  it("identical with every deduction and withholding field hidden in Settings (HSA $50 is not saved as $0)", () => {
    const t = buildPaycheckCopyTemplate({ entry: source, stream: original });
    const saved = saveCopy(t, "2026-12-31", ALL_HIDDEN);
    expect(saved.hsa_contribution).toBe(50);
    for (const k of AMOUNT_KEYS) expect(saved[k]).toBe((t as any)[k]);
    const copy = generate([original, saved], 2026).find((p) => p.streamId === "copy1")!;
    expect(fields(copy)).toEqual(fields(source));
  });

  it("identical with only the HSA field hidden", () => {
    const t = buildPaycheckCopyTemplate({ entry: source, stream: original });
    const saved = saveCopy(t, "2026-12-31", { ...ALL_VISIBLE, hsa_contribution: false });
    const copy = generate([original, saved], 2026).find((p) => p.streamId === "copy1")!;
    expect(fields(copy)).toEqual(fields(source));
  });

  it("keeps the FSA breakdown, payroll detail, manual employer amount and the user's note; drops nothing else in", () => {
    const t = buildPaycheckCopyTemplate({ entry: source, stream: original });
    expect(readPlannerFsa(t.notes)).toEqual({ health: 100, dependent_care: 200, limited_purpose: 30 });
    expect(readPayrollDetail(t.notes)).toEqual({ dental: 40, vision: 8, postTax: 25, ret: { traditional_401k: 300, roth_401k: 200 } });
    expect(plannerEmployerMode(t)).toBe("manual");
    expect(t.notes).toContain("Night shift differential");
    expect(Object.keys(t)).not.toContain("id");
    expect(JSON.stringify(t)).not.toMatch(/matched|linked|conversion|transaction|Converted to actual income/i);
  });

  it("uses a single-paycheck edit's amounts, not the schedule's, including explicit zeros", () => {
    const override: any = {
      id: "o1", stream_id: "s1", override_date: "2026-06-15", new_date: null, action: "modify",
      paycheck_amount: 12000, taxes_withheld: 2718, retirement_401k: 0, employer_retirement_contribution: 0,
      // Detailed edit: the pre-tax total holds health 180 + HSA 0 + other 60 (of which health FSA 0, dependent care 60).
      pre_tax_deductions: 240, has_detailed_breakdown: true, federal_withholding: 1800, state_withholding: 0,
      ss_withholding: 744, medicare_withholding: 174, healthcare_deduction: 180, hsa_contribution: 0,
      additional_tax_reserve: 0,
      notes: '\n[paycheckmd-fsa:{"health":0,"dependent_care":60,"limited_purpose":0}]\n[paycheckmd-employer:manual]\n[paycheckmd-detail:{}]',
    };
    const edited = generate([original], 2026, [override]).find((p) => p.date === "2026-06-15")!;
    const t = buildPaycheckCopyTemplate({ entry: edited, stream: original, override });
    expect(t).toMatchObject({
      paycheck_amount: 12000, federal_withholding: 1800, state_withholding: 0, ss_withholding: 744, medicare_withholding: 174,
      retirement_401k: 0, employer_retirement_contribution: 0, healthcare_deduction: 180, hsa_contribution: 0,
      pre_tax_deductions: 60, additional_tax_reserve: 0,
    });
    // Explicit zeros stay explicit: no employer estimate, no FSA from Settings, no schedule detail.
    expect(plannerEmployerMode(t)).toBe("manual");
    expect(readPlannerFsa(t.notes)).toEqual({ health: 0, dependent_care: 60, limited_purpose: 0 });
    expect(readPayrollDetail(t.notes)).toEqual({});
    // Saved into March, when the employer's FSA settings are active: still the copied amounts.
    const copy = generate([original, saveCopy(t, "2026-03-31", ALL_HIDDEN)], 2026, [override]).find((p) => p.streamId === "copy1")!;
    expect(fields(copy)).toMatchObject({
      gross: 12000, federal: 1800, state: 0, employeeRetirement: 0, employerRetirement: 0, employerEstimated: false,
      healthInsurance: 180, hsa: 0, fsaHealth: 0, fsaDependentCare: 60, fsaLimitedPurpose: 0,
      preTaxTotalIncludingFsa: 60, taxReserve: 0,
    });
    expect(copy.payrollDetail ?? {}).toEqual({});
  });

  it("keeps intentional edits made before saving, zero included, and leaves hidden fields as copied", () => {
    const t = buildPaycheckCopyTemplate({ entry: source, stream: original });
    const saved = saveCopy(t, "2026-12-31", { ...ALL_VISIBLE, hsa_contribution: false },
      { retirement_401k: 0, healthcare_deduction: 175, state_withholding: 0 });
    expect(saved).toMatchObject({ retirement_401k: 0, healthcare_deduction: 175, state_withholding: 0, hsa_contribution: 50 });
    const copy = generate([original, saved], 2026).find((p) => p.streamId === "copy1")!;
    expect(fields(copy)).toMatchObject({ employeeRetirement: 0, healthInsurance: 175, state: 0, hsa: 50, federal: 1500 });
  });

  it("is counted exactly once, in the year of its date, and the original schedule is unchanged", () => {
    const snapshot = JSON.stringify(original);
    const t = buildPaycheckCopyTemplate({ entry: source, stream: original });
    const total = (rows: any[]) => rows.filter((r) => !r.isSkipped).reduce((s, r) => s + r.grossAmount, 0);
    const with2026 = generate([original, saveCopy(t, "2026-12-31", ALL_HIDDEN)], 2026);
    expect(total(with2026) - total(base)).toBe(10000);
    expect(with2026.filter((p) => p.streamId === "copy1")).toHaveLength(1);
    expect(generate([original, saveCopy(t, "2026-12-31", ALL_HIDDEN)], 2027).filter((p) => p.streamId === "copy1")).toHaveLength(0);
    expect(JSON.stringify(original)).toBe(snapshot);
    expect(with2026.filter((p) => p.streamId === "s1").map(fields)).toEqual(base.map(fields));
  });
});
