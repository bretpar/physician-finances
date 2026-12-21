import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
} from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import {
  applyRepresentativePaycheck, approvedFieldPreferences, normalizeAnnualSetupDraft, prefillAnnualSetupDraft, resolveSetupPaycheck,
  stageAnnualSetup, type AnnualSetupDraft, type SetupCompany,
} from "@/lib/annualSetup";
import { addSetupBenefitChange, addSetupDeductionField, setSetupRetirementKindAmount, setSetupSourceAction, updateSetupSource } from "@/lib/annualSetupEdits";
import { buildSetupRetirementSummary } from "@/lib/annualSetupRetirement";
import { computeEmployeeDeferralExclusion, employeeDeferralExclusionLimits } from "@/lib/employeeDeferralExclusion";
import { classifyPaycheck, readPayrollDetail, withPayrollDetail } from "@/lib/payrollDetail";
import { resolvePaycheckFieldVisibility } from "@/lib/paycheckFieldVisibility";
import {
  buildYtdClassified, hydrateYtdClassified, ytdDeferralResidual, ytdMirrorNotes, ytdSummaryPension,
} from "@/lib/ytdClassifiedPayroll";

/** Stage 4: payroll classifications in the Annual Financial Setup and in year-to-date summaries. */

const companies: SetupCompany[] = [{ id: "cA", name: "VA Medical Center", companyType: "w2", payFrequency: "biweekly" }];
const baseStream = (over: Record<string, unknown> = {}): any => ({
  id: "sA", user_id: "u", organization_id: null, source_id: "cA", company: "VA Medical Center", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 0, taxes_withheld: 0, federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0,
  retirement_401k: 0, employer_retirement_contribution: 0, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "", ...over,
});
/** The verified VA paycheck as a saved recurring schedule. */
const vaStream = baseStream({
  paycheck_amount: 12979.2, taxes_withheld: 2831.7, federal_withholding: 1838.8, ss_withholding: 804.71, medicare_withholding: 188.19,
  retirement_401k: 648.96, employer_retirement_contribution: 648.96,
  notes: withPayrollDetail("", { pension: 571.08, pension415: "excluded", employerDb: 2063.69, postTax: 54.4, ret: { traditional_tsp: 648.96 } }),
});
/** The audited $5,000 paycheck: $300 traditional, $100 Roth, $150 pension, $75 other after-tax. */
const mixedStream = baseStream({
  paycheck_amount: 5000, taxes_withheld: 882.5, federal_withholding: 500, ss_withholding: 310, medicare_withholding: 72.5,
  retirement_401k: 400, notes: withPayrollDetail("", { ret: { roth_401k: 100 }, pension: 150, postTax: 75 }),
});
const limits = employeeDeferralExclusionLimits(2027, null);
const modify = (stream: any) =>
  setSetupSourceAction(prefillAnnualSetupDraft({ targetYear: 2027, streams: [stream], companies, taxSettings: { filingStatus: "single" } }), "sA", "modify");
const ctx = (stream: any) => ({ streams: [structuredClone(stream)], bonuses: [], companies });

/** The year priced exactly as the wizard pages price it. */
function year(draft: AnnualSetupDraft, stream: any) {
  const staged = stageAnnualSetup(draft, ctx(stream));
  const sc = staged.companies as any[];
  const paychecks = generateYearScopedProjectedPaychecks(
    staged.streams, staged.bonuses, [], [], [], [], employerRetirementReducesByStream(staged.streams, sc), null, undefined,
    fsaConfigsByStream(staged.streams, sc), 2027, healthcarePretaxByStream(staged.streams, sc), sc,
  );
  const preview = buildAnnualFinancialPreview({
    taxYear: 2027, filingStatus: "single" as any, paychecks, streams: staged.streams, companies: sc, incomeEntries: [], conversions: [], employeeDeferralLimit: limits,
  });
  const retirement = buildSetupRetirementSummary({ draft, staged, paychecks, preview, sharedLimit: limits, governmental457Limit: limits, effectiveFrom: "2027-01-01" });
  return { staged, paychecks, preview, retirement };
}

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 16, 12)); });
afterAll(() => { vi.useRealTimers(); });

describe("Annual Setup: VA paycheck", () => {
  const draft = modify(vaStream);
  const source = draft.sources[0];
  const p = resolveSetupPaycheck(source, 2027);

  it("prefills pension, employer pension funding and other after-tax from the saved schedule", () => {
    expect(source.fields).toMatchObject({ retirement: 648.96, employerRetirement: 648.96, pension: 571.08, employerDb: 2063.69, postTax: 54.4 });
    expect(source.pension415).toBe("excluded");
    expect(source.retirementKinds).toEqual({ traditional_tsp: 648.96 });
  });

  it("keeps $12,330.24 federal taxable and $12,979.20 FICA wages; pension and employer funding change neither", () => {
    expect(p.federalTaxableWages).toBe(12330.24);
    expect(p.ficaWages).toBe(12979.2);
    expect(p.retirement).toBe(648.96);
    expect(p.pension).toBe(571.08);
    expect(p.employerDb).toBe(2063.69);
  });

  it("previews the net the shared paycheck rule gives for the same amounts", () => {
    const c = classifyPaycheck({
      gross: p.gross, retirement: p.retirement, preTaxDeductions: p.preTaxTotal, healthcare: p.healthcare, hsa: p.hsa,
      withholding: p.federal + p.state + p.socialSecurity + p.medicare, employerRetirement: p.employerRetirement,
      detail: { pension: p.pension, employerDb: p.employerDb, postTax: p.postTax, ret: p.retirementKinds },
    });
    expect(p.net).toBe(c.calculatedNetPay);
    // $8,873.06 on the paystub; the setup plans Medicare at 1.45% of wages ($188.20, one cent above the paystub's $188.19).
    expect(p.medicare).toBe(188.2);
    expect(p.net).toBe(8873.05);
    expect(c.retirement.mandatoryPensionAfterTax).toBe(571.08);
    expect(c.retirement.employeeElectiveTotal).toBe(648.96);
    expect(c.retirement.employerDefinedBenefit).toBe(2063.69);
  });

  it("the generated schedule keeps every classification and the Planner projects the same net", () => {
    const { staged, paychecks } = year(draft, vaStream);
    const next = staged.plan.new_streams[0].fields as any;
    expect(next.retirement_401k).toBe(648.96);
    expect(next.employer_retirement_contribution).toBe(648.96);
    expect(readPayrollDetail(next.notes)).toEqual({
      pension: 571.08, pension415: "excluded", employerDb: 2063.69, postTax: 54.4, ret: { traditional_tsp: 648.96 },
    });
    const planned = paychecks.filter((x) => x.streamId === staged.streamIdBySource.sA && x.type !== "bonus");
    expect(planned.length).toBeGreaterThan(0);
    expect(planned[0].netAmount).toBe(staged.paychecks.sA.net);
    expect(planned[0].retirement401k).toBe(648.96);
  });
});

describe("Annual Setup: traditional, Roth, pension and after-tax together", () => {
  const draft = modify(mixedStream);
  const source = draft.sources[0];

  it("traditional lowers taxable wages, Roth and the pension do not; all of them leave the deposit", () => {
    const p = resolveSetupPaycheck(source, 2027);
    expect(p.federalTaxableWages).toBe(4700);
    expect(p.ficaWages).toBe(5000);
    expect(p.net).toBe(5000 - 500 - 310 - 72.5 - 400 - 150 - 75);
    expect(p.net).toBe(3492.5);
  });

  it("the year's elective total is traditional + Roth against one limit; the pension is not an elective contribution", () => {
    const { retirement, staged } = year(draft, mixedStream);
    const me = retirement.people[0];
    const count = retirement.bySource.sA.paychecks;
    expect(retirement.bySource.sA.employee).toBe(400 * count);
    expect(me.shared.projected).toBe(400 * count);
    expect(me.roth).toBe(100 * count);
    expect(me.shared.limit).toBe(limits.primary);
    expect(readPayrollDetail((staged.plan.new_streams[0].fields as any).notes)).toMatchObject({ ret: { roth_401k: 100 }, pension: 150, postTax: 75 });
  });

  it("a Roth amount added on the retirement page never changes taxable wages", () => {
    const more = setSetupRetirementKindAmount(source, "roth_401k", 250);
    const p = resolveSetupPaycheck(more, 2027);
    expect(p.retirement).toBe(550);
    expect(p.federalTaxableWages).toBe(4700);
    expect(p.net).toBe(3342.5);
  });

  it("a pension change from a date starts a new schedule and earlier paychecks keep the earlier amount", () => {
    const changed = updateSetupSource(draft, "sA", (s) => addSetupBenefitChange(s, { field: "pension", effectiveDate: "2027-07-01", amount: 200 }));
    const staged = stageAnnualSetup(changed, ctx(mixedStream));
    const details = staged.plan.new_streams.map((s) => readPayrollDetail((s.fields as any).notes).pension);
    expect(details).toEqual([150, 200]);
  });

  it("a draft saved before pension amounts existed takes them from its saved schedule", () => {
    const { pension: _p, employerDb: _e, ...oldFields } = source.fields;
    const old = { ...draft, sources: [{ ...source, fields: oldFields }] };
    const restored = normalizeAnnualSetupDraft(JSON.parse(JSON.stringify(old)), prefillAnnualSetupDraft({ targetYear: 2027, streams: [mixedStream], companies }));
    expect(restored.sources[0].fields.pension).toBe(150);
    expect(resolveSetupPaycheck(restored.sources[0], 2027).net).toBe(3492.5);
    // An amount cleared in a current draft stays cleared.
    const cleared = { ...draft, sources: [{ ...source, fields: { ...source.fields, pension: 0 } }] };
    expect(normalizeAnnualSetupDraft(JSON.parse(JSON.stringify(cleared)), draft).sources[0].fields.pension).toBe(0);
  });
});

describe("Annual Setup: copy a previous paycheck", () => {
  const paycheck: any = {
    id: "p1", income_date: "2026-11-20", paycheck_amount: 5000, gross_amount: 5000, federal_withholding: 500, state_withholding: 0,
    ss_withholding: 310, medicare_withholding: 72.5, retirement_401k: 400, employer_retirement_contribution: 0, pre_tax_deductions: 0,
    healthcare_deduction: 0, hsa_contribution: 0, is_actual: true, status: "received", income_type: "w2_user", source_id: "cA", company: "VA Medical Center",
    notes: `Paid late${withPayrollDetail("", { ret: { roth_401k: 100 }, pension: 150, pension415: "counts", employerDb: 400, postTax: 75 })}`,
  };

  it("keeps the traditional / Roth split, pension, employer pension funding and after-tax amounts", () => {
    const base = setSetupSourceAction(prefillAnnualSetupDraft({ targetYear: 2027, streams: [baseStream({ paycheck_amount: 4000 })], companies }), "sA", "modify").sources[0];
    const applied = applyRepresentativePaycheck(base, paycheck, [paycheck]);
    expect(applied).not.toBeNull();
    const s = applied!.source;
    expect(s.fields).toMatchObject({ retirement: 400, pension: 150, employerDb: 400, postTax: 75 });
    expect(s.retirementKinds).toEqual({ roth_401k: 100 });
    expect(s.pension415).toBe("counts");
    const p = resolveSetupPaycheck(s, 2027);
    expect(p.federalTaxableWages).toBe(4700);
    expect(p.net).toBe(3492.5);
  });
});

describe("Annual Setup: employer field settings", () => {
  it("after-tax and pension fields follow their own employer settings", () => {
    const off = resolvePaycheckFieldVisibility({ filingType: "w2", advancedFieldVisibility: { pre_tax_deductions: true } });
    expect(off.show("after_tax_deductions")).toBe(false);
    expect(off.show("mandatory_pension")).toBe(false);
    const on = resolvePaycheckFieldVisibility({ filingType: "w2", advancedFieldVisibility: { mandatory_pension: true, employer_db_pension: true, after_tax_deductions: true } });
    expect([on.show("mandatory_pension"), on.show("employer_db_pension"), on.show("after_tax_deductions")]).toEqual([true, true, true]);
  });

  it("a deduction added in the plan turns on that field's own setting, and hiding changes no money", () => {
    const source = modify(mixedStream).sources[0];
    const shown = addSetupDeductionField(addSetupDeductionField(addSetupDeductionField(source, "pension"), "postTax"), "employerDb");
    expect(approvedFieldPreferences(shown)).toEqual({ mandatory_pension: true, after_tax_deductions: true, employer_db_pension: true });
    expect(resolveSetupPaycheck(shown, 2027)).toEqual(resolveSetupPaycheck(source, 2027));
  });
});

describe("Year-to-date summary: classified retirement", () => {
  it("a legacy summary stays traditional and saves exactly as before", () => {
    const legacy = { retirement_401k: 5000, notes: "" };
    expect(hydrateYtdClassified(legacy)).toEqual({ traditional: "5000", roth: "", pension: "", employerDb: "" });
    expect(buildYtdClassified(hydrateYtdClassified(legacy), legacy)).toMatchObject({ retirement_401k: 5000, notes: "" });
    expect(ytdDeferralResidual(legacy)).toMatchObject({ total: 5000, traditional: 5000, sharedTraditional: 5000, sharedRoth: 0 });
    expect(ytdMirrorNotes("Setup income through May 2026", legacy)).toBe("Setup income through May 2026");
  });

  it("saves traditional + Roth as one elective total, with the Roth part and the pension labelled apart", () => {
    const saved = buildYtdClassified({ traditional: "6000", roth: "4000", pension: "2500", employerDb: "" }, null);
    expect(saved.retirement_401k).toBe(10000);
    expect(readPayrollDetail(saved.notes)).toEqual({ ret: { roth_401k: 4000 }, pension: 2500 });
    expect(hydrateYtdClassified(saved)).toMatchObject({ traditional: "6000", roth: "4000", pension: "2500", employerDb: "" });
    expect(ytdSummaryPension(saved)).toBe(2500);
    // Editing keeps a Roth TSP label and clearing the Roth amount is explicit.
    const tsp = { retirement_401k: 1000, notes: withPayrollDetail("", { ret: { traditional_tsp: 600, roth_tsp: 400 } }) };
    expect(readPayrollDetail(buildYtdClassified({ traditional: "600", roth: "500", pension: "", employerDb: "" }, tsp).notes).ret).toEqual({ traditional_tsp: 600, roth_tsp: 500 });
    const cleared = buildYtdClassified({ traditional: "6000", roth: "", pension: "", employerDb: "" }, saved);
    expect(cleared.retirement_401k).toBe(6000);
    expect(ytdDeferralResidual(cleared)).toMatchObject({ traditional: 6000, sharedRoth: 0 });
  });

  it("only the traditional part lowers taxable wages; the pension is never an elective contribution", () => {
    const summary = buildYtdClassified({ traditional: "6000", roth: "4000", pension: "2500", employerDb: "" }, null);
    const r = ytdDeferralResidual(summary);
    expect(r.traditional).toBe(6000);
    expect(r.sharedRoth).toBe(4000);
    expect(r.total).toBe(10000);
  });

  it("recorded paychecks in the period replace their share once: nothing is counted twice or dropped", () => {
    const summary = buildYtdClassified({ traditional: "6000", roth: "4000", pension: "", employerDb: "" }, null);
    const paychecks = [
      { retirement_401k: 1000, notes: "" },
      { retirement_401k: 500, notes: withPayrollDetail("", { ret: { roth_401k: 500 } }) },
    ];
    const r = ytdDeferralResidual(summary, paychecks);
    expect(r).toMatchObject({ total: 8500, sharedTraditional: 5000, sharedRoth: 3500, traditional: 5000 });
    // Summary remainder + recorded paychecks = the summary's own totals.
    expect(r.sharedTraditional + 1000).toBe(6000);
    expect(r.sharedRoth + 500).toBe(4000);
  });

  it("an unclassified summary is reduced by the whole recorded amount, as before", () => {
    const paychecks = [{ retirement_401k: 1500, notes: withPayrollDetail("", { ret: { roth_401k: 500 } }) }];
    expect(ytdDeferralResidual({ retirement_401k: 5000, notes: "" }, paychecks)).toMatchObject({ total: 3500, traditional: 3500, sharedRoth: 0 });
    expect(ytdDeferralResidual({ retirement_401k: 1000, notes: "" }, paychecks)).toMatchObject({ total: 0, traditional: 0, sharedRoth: 0 });
  });

  it("recorded Roth above the summary's Roth never pushes the remainder past the summary total", () => {
    const summary = buildYtdClassified({ traditional: "3000", roth: "1000", pension: "", employerDb: "" }, null);
    const r = ytdDeferralResidual(summary, [{ retirement_401k: 2000, notes: withPayrollDetail("", { ret: { roth_401k: 2000 } }) }]);
    expect(r).toMatchObject({ total: 2000, sharedRoth: 0, sharedTraditional: 2000 });
  });

  it("a governmental 457(b) part keeps its own limit", () => {
    const summary = { retirement_401k: 9000, notes: withPayrollDetail("", { ret: { gov_457b: 4000, roth_403b: 2000 } }) };
    expect(ytdDeferralResidual(summary)).toMatchObject({ gov457Traditional: 4000, sharedRoth: 2000, sharedTraditional: 3000, traditional: 7000 });
  });

  it("traditional and Roth year-to-date amounts share the elective limit; only traditional within it is excluded", () => {
    const limit = { primary: 23500, spouse: 23500 };
    const r = ytdDeferralResidual(buildYtdClassified({ traditional: "20000", roth: "5000", pension: "9000", employerDb: "" }, null));
    const x = computeEmployeeDeferralExclusion({
      limit, confirmed: { primary: r.sharedTraditional, spouse: 0 }, roth: { primary: r.sharedRoth, spouse: 0 },
    });
    expect(x.confirmedExcluded).toBe(18500);
    expect(x.excess).toBe(1500);
  });

  it("the ledger copy carries the same labels and its deposit leaves out the pension", () => {
    const summary = buildYtdClassified({ traditional: "6000", roth: "4000", pension: "2500", employerDb: "8000" }, null);
    expect(readPayrollDetail(ytdMirrorNotes("Setup income through May 2026", summary))).toEqual({ ret: { roth_401k: 4000 }, pension: 2500, employerDb: 8000 });
    const hook = readFileSync("src/hooks/useYtdCatchup.ts", "utf8");
    expect(hook).toContain("- postTax - pension)");
    expect(hook).toContain("ytdMirrorNotes(friendlyNote, c)");
  });

  it("the tax estimate reconciles summaries through the shared rule", () => {
    const src = readFileSync("src/hooks/useTaxEstimate.ts", "utf8");
    expect(src).toContain("ytdDeferralResidual(c as any, overlapping)");
    expect(src).not.toContain('sum("retirement_401k")');
    expect(src).toContain("rothDeferrals[who] += c.split.sharedRoth");
    // Excess Social Security credit still comes from the one payroll reconciliation.
    expect(src).toContain("ytdPayrollResidual({");
    expect(src).toContain("excessSocialSecurityCredits(");
  });
});
