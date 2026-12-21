import { describe, it, expect } from "vitest";
import { generateYearScopedProjectedPaychecks } from "@/hooks/useProjectedIncome";
import { buildPaycheckCopyTemplate } from "@/lib/plannerCopyPaycheck";
import {
  buildPlannerClassified, hydratePlannerClassified, plannerClassifiedLines, plannerClassifiedSource, preTaxWithIncludedFsa,
  EMPTY_PLANNER_CLASSIFIED, type PlannerClassifiedForm,
} from "@/lib/plannerPaycheckDetail";
import { buildOccurrenceLedgerFields, plannerRecordNotes } from "@/lib/plannerOccurrenceLedger";
import { classifyPaycheck, hasPayrollDetail, occurrencePayrollDetail, readPayrollDetail } from "@/lib/payrollDetail";
import { hydratePaycheckClassified } from "@/lib/personalPaycheckPayload";
import { projectFsa, plannerFsaNotes, writeFsaConfigs, readFsaConfigs } from "@/lib/fsaDeductions";
import { PLANNER_DEDUCTION_FIELDS, resolvePaycheckFieldVisibility } from "@/lib/paycheckFieldVisibility";
import { TOGGLE_OPTIONS_BY_TYPE } from "@/lib/filingTypes";
import { buildOverrideFinancials, overrideTakeHome } from "@/pages/ProjectedIncome";
import { withManualPayrollNote } from "../../supabase/functions/_shared/payrollTaxCore";
import { ledgerFields as dailyLedgerFields, recordNotes as dailyRecordNotes, resolveOccurrence } from "../../supabase/functions/planner-convert-daily/calc";

/** Stage 3: the Personal Income payroll classifications in the Income Planner. */

const stream = (over: Record<string, unknown>): any => ({
  id: "s1", user_id: "u", organization_id: null, company: "VA", company_type: "w2",
  pay_frequency: "single", custom_interval_days: null, start_date: "2026-06-12", end_date: null,
  paycheck_amount: 0, taxes_withheld: 0, retirement_401k: 0, employer_retirement_contribution: 0,
  pre_tax_deductions: 0, is_active: true, include_in_tax: true, source_id: "c1", ui_income_subtype: "w2_user",
  federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0,
  healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0, notes: "",
  forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: "", updated_at: "",
  ...over,
});
const generate = (streams: any[], overrides: any[] = []) =>
  generateYearScopedProjectedPaychecks(streams, [], [], overrides, [], [], undefined, null, undefined, undefined, 2026);
const form = (over: Partial<PlannerClassifiedForm> = {}): PlannerClassifiedForm => ({ ...EMPTY_PLANNER_CLASSIFIED, ...over });

/** The verified VA paycheck, as typed into the schedule editor (withholding entered from the paystub). */
const vaForm = form({ retirement_401k: "648.96", mandatory_pension: "571.08", employer_db_pension: "2063.69", after_tax_deductions: "54.40" });
const vaStream = (over: Record<string, unknown> = {}) => {
  const c = buildPlannerClassified(vaForm, null);
  return stream({
    paycheck_amount: 12979.2, taxes_withheld: 2831.7, federal_withholding: 1838.8, ss_withholding: 804.71, medicare_withholding: 188.19,
    retirement_401k: c.retirement401k, employer_retirement_contribution: 648.96,
    notes: c.withNotes(withManualPayrollNote("")), ...over,
  });
};
/** What the app's manual conversion passes for one projected paycheck. */
const manualLedger = (e: any) => buildOccurrenceLedgerFields({
  grossAmount: e.grossAmount, taxesWithheld: e.taxesWithheld, retirement401k: e.retirement401k,
  employerRetirementContribution: e.employerRetirementContribution, preTaxDeductions: e.preTaxDeductions,
  healthcareDeduction: e.healthcareDeduction, hsaContribution: e.hsaContribution, fsaDeductions: e.fsaDeductions,
  federalWithholding: e.federalWithholding, stateWithholding: e.stateWithholding, ssWithholding: e.ssWithholding,
  medicareWithholding: e.medicareWithholding, stateSeparate: e.stateSeparate, payrollDetail: e.payrollDetail ?? null,
});
const daily = (s: any, ov?: any) => ({ ...resolveOccurrence(s, ov, s.start_date), type: "paycheck" }) as any;

describe("VA paycheck planned in the Income Planner", () => {
  const s = vaStream();
  const [entry] = generate([s]);

  it("projects the verified net of $8,873.06 with the entered withholding kept", () => {
    expect(entry.netAmount).toBe(8873.06);
    expect(entry.retirement401k).toBe(648.96);
    expect(entry.federalWithholding).toBe(1838.8);
    expect(entry.ssWithholding).toBe(804.71);
    expect(entry.medicareWithholding).toBe(188.19);
    expect(plannerClassifiedLines(entry.retirement401k, entry.payrollDetail)).toEqual({
      traditional: 648.96, roth: 0, pension: 571.08, pensionPretax: false, otherAfterTax: 54.4, employerDb: 2063.69,
    });
  });

  it("manual and automatic conversion record the same amounts, notes and net", () => {
    const manual = manualLedger(entry);
    const auto = dailyLedgerFields(daily(s), false);
    expect(manual.deposited_amount).toBe(8873.06);
    expect(auto.deposited_amount).toBe(8873.06);
    expect(auto).toEqual(manual);
    const notes = plannerRecordNotes(false, entry.payrollDetail);
    expect(dailyRecordNotes(daily(s))).toBe(notes);
    expect(readPayrollDetail(notes)).toEqual({ pension: 571.08, employerDb: 2063.69, postTax: 54.4 });
  });

  it("the recorded paycheck keeps $12,330.24 federal taxable and $12,979.20 FICA wages", () => {
    const row = manualLedger(entry);
    const c = classifyPaycheck({
      gross: row.gross_amount, retirement: row.retirement_401k, preTaxDeductions: row.pre_tax_deductions,
      withholding: row.taxes_withheld, employerRetirement: row.employer_retirement_contribution,
      detail: readPayrollDetail(plannerRecordNotes(false, entry.payrollDetail)),
    });
    expect(c.federalTaxableWages).toBe(12330.24);
    expect(c.ficaWages).toBe(12979.2);
    expect(c.retirement.employeeElectiveTotal).toBe(648.96);
    expect(c.retirement.mandatoryPensionAfterTax).toBe(571.08);
    expect(c.retirement.employerDefinedContribution).toBe(648.96);
    expect(c.retirement.employerDefinedBenefit).toBe(2063.69);
    expect(c.calculatedNetPay).toBe(8873.06);
    // Personal Income reopens the converted paycheck with the same classified amounts.
    expect(hydratePaycheckClassified({ retirement_401k: row.retirement_401k, notes: plannerRecordNotes(false, entry.payrollDetail) }))
      .toMatchObject({ retirement_pretax: "648.96", retirement_roth: "0", mandatory_pension: "571.08", employer_db_pension: "2063.69", after_tax_deductions: "54.4" });
  });
});

describe("traditional and Roth in the Planner editors", () => {
  const mixed = form({ retirement_401k: "300", retirement_roth: "100" });

  it("saves traditional + Roth as the employee amount and labels the Roth part", () => {
    const c = buildPlannerClassified(mixed, null);
    expect(c.retirement401k).toBe(400);
    expect(c.detail.ret).toEqual({ roth_401k: 100 });
    expect(c.postTax).toBe(0);
    const s = stream({ paycheck_amount: 5000, retirement_401k: c.retirement401k, notes: c.withNotes("My note") });
    expect(s.notes.startsWith("My note")).toBe(true);
    const [entry] = generate([s]);
    expect(classifyPaycheck({ gross: entry.grossAmount, retirement: entry.retirement401k, detail: entry.payrollDetail }).federalTaxableWages).toBe(4700);
  });

  it("reopens with the same amounts, and an unchanged save writes the same record (Roth field hidden or not)", () => {
    const first = buildPlannerClassified(mixed, null);
    const saved = { retirement_401k: first.retirement401k, notes: first.withNotes("") };
    const source = plannerClassifiedSource(saved);
    const reopened = hydratePlannerClassified(source);
    expect(reopened).toEqual({ ...EMPTY_PLANNER_CLASSIFIED, retirement_401k: "300", retirement_roth: "100" });
    const again = buildPlannerClassified(reopened, source);
    expect(again.retirement401k).toBe(400);
    expect(again.withNotes("")).toBe(saved.notes);
  });

  it("keeps a saved plan kind (Roth TSP stays Roth TSP)", () => {
    const source = plannerClassifiedSource({ retirement_401k: 700, notes: '\n[paycheckmd-detail:{"ret":{"traditional_tsp":500,"roth_tsp":200}}]' });
    const c = buildPlannerClassified({ ...hydratePlannerClassified(source), retirement_roth: "250" }, source);
    expect(c.retirement401k).toBe(750);
    expect(c.detail.ret).toEqual({ traditional_tsp: 500, roth_tsp: 250 });
  });

  it("a single-paycheck edit saves traditional + Roth and its take-home subtracts after-tax money once", () => {
    const f = {
      detailed: false, paycheck_amount: "5000", taxes_withheld: "1000", retirement_401k: "300", retirement_roth: "100",
      employer_retirement_contribution: "", pre_tax_deductions: "0", federal_withholding: "", ss_withholding: "",
      medicare_withholding: "", state_withholding: "", healthcare_deduction: "", hsa_contribution: "", additional_tax_reserve: "",
    };
    expect(buildOverrideFinancials(f).retirement_401k).toBe(400);
    expect(buildOverrideFinancials({ ...f, retirement_roth: undefined }).retirement_401k).toBe(300);
    expect(overrideTakeHome(f, false, 0, 75)).toBe(3525);
    expect(overrideTakeHome(f, false)).toBe(3600);
  });
});

describe("single-paycheck edits", () => {
  const s = vaStream({ pay_frequency: "monthly", start_date: "2026-01-12" });
  const date = "2026-06-12";
  const entry = generate([s]).find((p) => p.date === date)!;
  const source = { retirement401k: entry.retirement401k, detail: entry.payrollDetail ?? {}, hadTag: hasPayrollDetail(s.notes) };
  const override = (c: ReturnType<typeof buildPlannerClassified>) => ({
    id: "o1", stream_id: "s1", override_date: date, action: "modify", new_date: null, paycheck_amount: 12979.2,
    taxes_withheld: 2831.7, federal_withholding: 1838.8, ss_withholding: 804.71, medicare_withholding: 188.19, state_withholding: 0,
    retirement_401k: c.retirement401k, employer_retirement_contribution: 648.96, pre_tax_deductions: 0,
    healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0, has_detailed_breakdown: false,
    notes: c.withNotes(withManualPayrollNote("")),
  });

  it("opens with the schedule's classified amounts and saves them back unchanged", () => {
    const opened = hydratePlannerClassified(source);
    expect(opened).toEqual({ retirement_401k: "648.96", retirement_roth: "", mandatory_pension: "571.08", employer_db_pension: "2063.69", after_tax_deductions: "54.4" });
    const ov = override(buildPlannerClassified(opened, source));
    const edited = generate([s], [ov]).find((p) => p.date === date)!;
    expect(edited.netAmount).toBe(8873.06);
    expect(dailyLedgerFields(daily({ ...s, start_date: date }, ov), false)).toEqual(manualLedger(edited));
  });

  it("clearing the pension and after-tax amounts is an explicit zero that does not fall back to the schedule", () => {
    const c = buildPlannerClassified({ ...hydratePlannerClassified(source), mandatory_pension: "0", after_tax_deductions: "" }, source);
    const ov = override(c);
    expect(hasPayrollDetail(ov.notes)).toBe(true);
    expect(occurrencePayrollDetail(s.notes, ov.notes, true)).toEqual({ employerDb: 2063.69 });
    const edited = generate([s], [ov]).find((p) => p.date === date)!;
    expect(edited.netAmount).toBe(9498.54);
    expect(manualLedger(edited).deposited_amount).toBe(9498.54);
    expect(dailyLedgerFields(daily({ ...s, start_date: date }, ov), false).deposited_amount).toBe(9498.54);
    // Other paychecks of the schedule are untouched.
    expect(generate([s], [ov]).find((p) => p.date === "2026-07-12")!.netAmount).toBe(8873.06);
  });
});

describe("Copy Paycheck", () => {
  const s = vaStream({ pay_frequency: "monthly", start_date: "2026-01-12" });
  const entry = generate([s]).find((p) => p.date === "2026-06-12")!;
  const template = buildPaycheckCopyTemplate({ entry, stream: s });

  it("carries every classified amount and the manual withholding, and saves the same net", () => {
    const source = plannerClassifiedSource(template);
    expect(hydratePlannerClassified(source)).toEqual({ retirement_401k: "648.96", retirement_roth: "", mandatory_pension: "571.08", employer_db_pension: "2063.69", after_tax_deductions: "54.4" });
    const c = buildPlannerClassified(hydratePlannerClassified(source), source);
    const copy = stream({ ...template, id: "copy1", start_date: "2026-12-30", retirement_401k: c.retirement401k, notes: c.withNotes(template.notes) });
    expect(copy.notes).toBe(template.notes);
    const copied = generate([s, copy]).find((p) => p.streamId === "copy1")!;
    expect(copied.netAmount).toBe(8873.06);
    expect(copied.medicareWithholding).toBe(188.19);
    expect(manualLedger(copied).deposited_amount).toBe(8873.06);
    expect(dailyLedgerFields(daily(copy), false).deposited_amount).toBe(8873.06);
    // The original schedule is not changed by the copy.
    expect(generate([s, copy]).find((p) => p.streamId === "s1" && p.date === "2026-06-12")!.netAmount).toBe(8873.06);
  });

  it("keeps a mixed traditional / Roth split and a cleared amount stays cleared on the copy", () => {
    const mixed = buildPlannerClassified(form({ retirement_401k: "300", retirement_roth: "100", after_tax_deductions: "25" }), null);
    const src = stream({ paycheck_amount: 5000, retirement_401k: mixed.retirement401k, notes: mixed.withNotes("") });
    const t = buildPaycheckCopyTemplate({ entry: generate([src])[0], stream: src });
    const source = plannerClassifiedSource(t);
    const opened = hydratePlannerClassified(source);
    expect(opened).toMatchObject({ retirement_401k: "300", retirement_roth: "100", after_tax_deductions: "25" });
    const c = buildPlannerClassified({ ...opened, after_tax_deductions: "0" }, source);
    expect(c.retirement401k).toBe(400);
    expect(c.detail).toEqual({ ret: { roth_401k: 100 } });
    expect(c.postTax).toBe(0);
  });
});

describe("FSA with Other Pre-Tax hidden", () => {
  it("an entered FSA amount becomes the saved pre-tax total; unrelated deductions are kept", () => {
    expect(preTaxWithIncludedFsa(0, {}, { health: 100 })).toBe(100);
    expect(preTaxWithIncludedFsa(250, { health: 50 }, { health: 120 })).toBe(320);
    expect(preTaxWithIncludedFsa(250, { health: 50 }, { health: 50 })).toBe(250);
    // Blank again = use the employer's setting: only the unrelated part stays saved.
    expect(preTaxWithIncludedFsa(250, { health: 50 }, {})).toBe(200);
    expect(preTaxWithIncludedFsa(250, { health: 50 }, { health: 0 })).toBe(200);
  });

  it("is counted once in the projection, conversion and net", () => {
    const cfg = readFsaConfigs(writeFsaConfigs({}, { health: { enabled: true, amount: 40 } } as any));
    const included = { health: 100 };
    const preTax = preTaxWithIncludedFsa(0, {}, included);
    const p = projectFsa(preTax, cfg, "2026-06-12", included);
    expect(p).toMatchObject({ preTaxDeductions: 100, fsaAddedAmount: 0 });
    expect(p.fsaDeductions.health).toBe(100);
    const s = stream({ paycheck_amount: 5000, pre_tax_deductions: preTax, notes: plannerFsaNotes("", included) });
    const ledger = dailyLedgerFields(daily(s), false);
    expect(ledger.pre_tax_deductions).toBe(100);
    expect(ledger.deposited_amount).toBe(4900);
  });

  it("FSA and the classified fields each follow their own employer setting", () => {
    const off = Object.fromEntries(TOGGLE_OPTIONS_BY_TYPE.w2.map((o) => [o.key, false]));
    const v = resolvePaycheckFieldVisibility({ filingType: "w2", advancedFieldVisibility: writeFsaConfigs({ ...off, mandatory_pension: true }, { health: { enabled: true, amount: 0 } } as any) });
    expect(v.show("pre_tax_deductions")).toBe(false);
    expect(v.fsaKinds).toEqual(["health"]);
    expect(PLANNER_DEDUCTION_FIELDS.filter(v.show)).toEqual(["mandatory_pension"]);
  });
});

describe("legacy compatibility", () => {
  it("an untagged schedule saves with no tag and the same employee amount", () => {
    const source = plannerClassifiedSource({ retirement_401k: 500, notes: "Biweekly pay" });
    const opened = hydratePlannerClassified(source);
    expect(opened).toEqual({ ...EMPTY_PLANNER_CLASSIFIED, retirement_401k: "500" });
    const c = buildPlannerClassified(opened, source);
    expect(c.retirement401k).toBe(500);
    expect(c.withNotes("Biweekly pay")).toBe("Biweekly pay");
    expect(c.postTax).toBe(0);
  });

  it("keeps dental, vision and plan-specific pension treatment the editor does not show", () => {
    const notes = 'x\n[paycheckmd-detail:{"dental":40,"vision":8,"dentalVisionPretax":false,"pension":100,"pension415":"counts"}]';
    const source = plannerClassifiedSource({ retirement_401k: 0, notes });
    const c = buildPlannerClassified(hydratePlannerClassified(source), source);
    expect(c.detail).toEqual({ dental: 40, vision: 8, dentalVisionPretax: false, pension: 100, pension415: "counts" });
    expect(c.postTax).toBe(148);
    expect(c.withNotes("x")).toBe(notes);
  });
});
