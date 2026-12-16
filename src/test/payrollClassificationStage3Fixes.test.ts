import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { generateYearScopedProjectedPaychecks } from "@/hooks/useProjectedIncome";
import { planFromPreviousPaycheck } from "@/lib/paycheckPlanMethods";
import { buildPlannerClassified, plannerClassifiedSource, previousPaycheckPlanSource } from "@/lib/plannerPaycheckDetail";
import { buildOccurrenceLedgerFields, conversionLedgerFields, plannerRecordNotes } from "@/lib/plannerOccurrenceLedger";
import { classifyPaycheck, readPayrollDetail, withPayrollDetail } from "@/lib/payrollDetail";
import { plannerFsaNotes, projectFsa, readFsaConfigs, readPlannerFsa, writeFsaConfigs } from "@/lib/fsaDeductions";
import { withManualPayrollNote } from "../../supabase/functions/_shared/payrollTaxCore";
import { ledgerFields as dailyLedgerFields, recordNotes as dailyRecordNotes, resolveOccurrence } from "../../supabase/functions/planner-convert-daily/calc";

/** Stage 3 QA fixes: plan from a previous paycheck, and the in-app automatic conversion's employer setting. */

const stream = (over: Record<string, unknown>): any => ({
  id: "s1", user_id: "u", organization_id: null, company: "Clinic", company_type: "w2",
  pay_frequency: "single", custom_interval_days: null, start_date: "2026-06-12", end_date: null,
  paycheck_amount: 0, taxes_withheld: 0, retirement_401k: 0, employer_retirement_contribution: 0,
  pre_tax_deductions: 0, is_active: true, include_in_tax: true, source_id: "c1", ui_income_subtype: "w2_user",
  federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0,
  healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0, notes: "",
  forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: "", updated_at: "",
  ...over,
});
const generate = (streams: any[]) =>
  generateYearScopedProjectedPaychecks(streams, [], [], [], [], [], undefined, null, undefined, undefined, 2026);

/** The $5,000 paycheck: $300 traditional, $100 Roth and $225 of after-tax money ($150 pension + $75 other). */
const recorded = (over: Record<string, unknown> = {}): any => ({
  id: "p1", income_date: "2026-05-15", paycheck_amount: 5000,
  federal_withholding: 500, ss_withholding: 310, medicare_withholding: 72.5, state_withholding: 0, taxes_withheld: 882.5,
  retirement_401k: 400, employer_retirement_contribution: 0, healthcare_deduction: 0, hsa_contribution: 0, pre_tax_deductions: 0,
  notes: withPayrollDetail("Paystub 5/15", { ret: { roth_401k: 100 }, pension: 150, pension415: "counts", employerDb: 200, postTax: 75 }),
  ...over,
});

/** The schedule the editor saves after "Copy a previous paycheck", with no further edits. */
const planned = (paycheck: any, peers: any[] = [paycheck]) => {
  const draft = planFromPreviousPaycheck({ paycheck, sameEmployerPaychecks: peers })!;
  const amount = (k: string) => (draft.fields as any)[k]?.amount ?? 0;
  const source = previousPaycheckPlanSource(paycheck, amount("retirement_401k"), peers);
  const classified = buildPlannerClassified(source.classified, plannerClassifiedSource(source));
  const s = stream({
    paycheck_amount: draft.grossPerPaycheck,
    federal_withholding: amount("federal_withholding"), ss_withholding: amount("ss_withholding"), medicare_withholding: amount("medicare_withholding"),
    taxes_withheld: amount("federal_withholding") + amount("ss_withholding") + amount("medicare_withholding"),
    pre_tax_deductions: amount("pre_tax_deductions"),
    retirement_401k: classified.retirement401k,
    notes: classified.withNotes(withManualPayrollNote(plannerFsaNotes("", source.fsaIncluded))),
  });
  return { draft, source, s };
};

describe("plan from a previous paycheck keeps its classifications", () => {
  it("the audited $5,000 paycheck plans $4,700 federal taxable wages and $3,492.50 net", () => {
    const { source, s } = planned(recorded());
    expect(source.classified).toEqual({
      retirement_401k: "300", retirement_roth: "100", mandatory_pension: "150", employer_db_pension: "200", after_tax_deductions: "75",
    });
    expect(s.retirement_401k).toBe(400);
    const [entry] = generate([s]);
    expect(classifyPaycheck({ gross: entry.grossAmount, retirement: entry.retirement401k, detail: entry.payrollDetail }).federalTaxableWages).toBe(4700);
    expect(entry.netAmount).toBe(3492.5);
    // Employer pension funding is carried but never lowers net pay.
    expect(entry.payrollDetail).toEqual({ ret: { roth_401k: 100 }, pension: 150, pension415: "counts", employerDb: 200, postTax: 75 });
  });

  it("without the classifications the same paycheck would plan $4,600 and $3,717.50 (the defect)", () => {
    const [entry] = generate([stream({
      paycheck_amount: 5000, federal_withholding: 500, ss_withholding: 310, medicare_withholding: 72.5, taxes_withheld: 882.5,
      retirement_401k: 400, notes: withManualPayrollNote(""),
    })]);
    expect(classifyPaycheck({ gross: entry.grossAmount, retirement: entry.retirement401k, detail: entry.payrollDetail }).federalTaxableWages).toBe(4600);
    expect(entry.netAmount).toBe(3717.5);
  });

  it("carries only the classification tags, never the paycheck's own note text", () => {
    const { source } = planned(recorded());
    expect(source.notes).not.toContain("Paystub");
    expect(readPayrollDetail(source.notes)).toEqual({ ret: { roth_401k: 100 }, pension: 150, pension415: "counts", employerDb: 200, postTax: 75 });
  });

  it("an unclassified legacy paycheck plans exactly as before, with no tag", () => {
    const { source, s } = planned(recorded({ notes: "plain" }));
    expect(source.classified.retirement_401k).toBe("400");
    expect(source.notes).toBe("");
    expect(readPayrollDetail(s.notes)).toEqual({});
    expect(generate([s])[0].netAmount).toBe(3717.5);
  });

  it("FSA inside the paycheck's pre-tax total is marked included, so the employer default is not added again", () => {
    const { source, s } = planned(recorded({ pre_tax_deductions: 250, fsa_health: 100, fsa_dependent_care: 0 }));
    expect(source.fsaIncluded).toEqual({ health: 100 });
    expect(readPlannerFsa(s.notes)).toEqual({ health: 100 });
    const cfg = readFsaConfigs(writeFsaConfigs({}, { health: { enabled: true, amount: 100 } } as any));
    expect(projectFsa(s.pre_tax_deductions, cfg, "2026-06-12", readPlannerFsa(s.notes))).toMatchObject({ preTaxDeductions: 250, fsaAddedAmount: 0 });
    // A paycheck with no FSA still follows the employer's setting.
    expect(planned(recorded({ pre_tax_deductions: 250 })).source.fsaIncluded).toEqual({});
  });

  it("when the usual deferral replaces one cut short by the annual limit, the split comes from a paycheck that recorded it", () => {
    const usual = (id: string, date: string) => recorded({ id, income_date: date, retirement_401k: 4000, notes: withPayrollDetail("", { ret: { roth_401k: 1000 } }) });
    const peers = ["01-15", "02-15", "03-15", "04-15", "05-15", "06-15"].map((d, i) => usual(`u${i}`, `2026-${d}`));
    const last = recorded({ id: "last", income_date: "2026-07-15", retirement_401k: 500, notes: withPayrollDetail("", { ret: { roth_401k: 500 } }) });
    const { draft, source } = planned(last, [...peers, last]);
    expect(draft.fields.retirement_401k).toEqual({ amount: 4000, provenance: "estimate" });
    expect(source.classified).toMatchObject({ retirement_401k: "3000", retirement_roth: "1000" });
  });
});

describe("in-app automatic conversion uses the employer-retirement-reduces-paycheck setting", () => {
  const va = buildPlannerClassified(
    { retirement_401k: "648.96", retirement_roth: "", mandatory_pension: "571.08", employer_db_pension: "2063.69", after_tax_deductions: "54.40" }, null,
  );
  const s = stream({
    company: "VA", paycheck_amount: 12979.2, taxes_withheld: 2831.7, federal_withholding: 1838.8, ss_withholding: 804.71, medicare_withholding: 188.19,
    retirement_401k: va.retirement401k, employer_retirement_contribution: 250, notes: va.withNotes(withManualPayrollNote("")),
  });
  const [entry] = generate([s]);
  const manual = (reduces: boolean) => buildOccurrenceLedgerFields({
    grossAmount: entry.grossAmount, taxesWithheld: entry.taxesWithheld, retirement401k: entry.retirement401k,
    employerRetirementContribution: entry.employerRetirementContribution, employerRetirementReducesPaycheck: reduces,
    preTaxDeductions: entry.preTaxDeductions, healthcareDeduction: entry.healthcareDeduction, hsaContribution: entry.hsaContribution,
    fsaDeductions: entry.fsaDeductions, federalWithholding: entry.federalWithholding, stateWithholding: entry.stateWithholding,
    ssWithholding: entry.ssWithholding, medicareWithholding: entry.medicareWithholding, stateSeparate: entry.stateSeparate,
    payrollDetail: entry.payrollDetail ?? null,
  });
  const daily = (reduces: boolean) => dailyLedgerFields({ ...resolveOccurrence(s, undefined, s.start_date), type: "paycheck" } as any, reduces);

  it("records $8,873.06 when the employer contribution does not come out of pay", () => {
    const inApp = conversionLedgerFields(entry, false);
    expect(inApp.deposited_amount).toBe(8873.06);
    expect(inApp).toEqual(manual(false));
    expect(daily(false)).toEqual(inApp);
  });

  it("records $8,623.06 when the $250 employer contribution is funded from compensation", () => {
    const inApp = conversionLedgerFields(entry, true);
    expect(inApp.deposited_amount).toBe(8623.06);
    expect(inApp.employer_retirement_contribution).toBe(250);
    expect(inApp).toEqual(manual(true));
    expect(daily(true)).toEqual(inApp);
  });

  it("an unset setting behaves as off, and a flag already on the occurrence cannot override the employer's setting", () => {
    expect(conversionLedgerFields(entry).deposited_amount).toBe(8873.06);
    expect(conversionLedgerFields({ ...entry, employerRetirementReducesPaycheck: true } as any, false).deposited_amount).toBe(8873.06);
  });

  it("employer pension funding stays informational in every path", () => {
    const notes = plannerRecordNotes(false, entry.payrollDetail);
    expect(readPayrollDetail(notes).employerDb).toBe(2063.69);
    expect(dailyRecordNotes({ ...resolveOccurrence(s, undefined, s.start_date), type: "paycheck" } as any)).toBe(notes);
    // Only the $250 defined-contribution amount moves net pay: 8,873.06 − 8,623.06.
    expect(Math.round((conversionLedgerFields(entry, false).deposited_amount - conversionLedgerFields(entry, true).deposited_amount) * 100) / 100).toBe(250);
  });

  it("the in-app conversion passes the setting for personal paychecks and business income alike", () => {
    const source = readFileSync(resolve(process.cwd(), "src/lib/plannerConversion.ts"), "utf8");
    expect(source.match(/conversionLedgerFields\(paycheck, args\.employerRetirementReducesPaycheck\)/g)).toHaveLength(2);
    expect(source).not.toContain("buildOccurrenceLedgerFields(");
    expect(source).toContain("employerRetirementReducesPaycheck: !!employerReduces[stream.id]");
  });
});
