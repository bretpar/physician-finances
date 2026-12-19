import { describe, expect, it } from "vitest";
import {
  applyRepresentativePaycheck, approvedFieldPreferences, normalizeAnnualSetupDraft, prefillAnnualSetupDraft, resolveSetupPaycheck,
  stageAnnualSetup, type SetupCompany, type SetupSource,
} from "@/lib/annualSetup";
import { addSetupDeductionField, resolveSetupDeductionFields, setSetupSourceAction, updateSetupSource } from "@/lib/annualSetupEdits";
import { generateProjectedPaychecks } from "@/hooks/useProjectedIncome";
import { withPayrollDetail } from "@/lib/payrollDetail";

/** Annual Setup page 2: copying recorded payroll amounts, editable payroll taxes, adding a deduction. */

// A VA-style employer: health premium, other pre-tax and state withholding switched off in its settings.
const va: SetupCompany = {
  id: "va", name: "Veterans Affairs", companyType: "w2", payFrequency: "biweekly",
  advancedFieldVisibility: { healthcare_deduction: false, pre_tax_deductions: false, state_withholding: false, retirement_401k: true },
};
const stream: any = {
  id: "sVA", user_id: "u", organization_id: null, source_id: "va", company: "Veterans Affairs", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-10-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 12979.2, taxes_withheld: 2831.71, federal_withholding: 1838.8, state_withholding: 0, ss_withholding: 804.71, medicare_withholding: 188.2,
  retirement_401k: 648.96, employer_retirement_contribution: 649.96, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
};
const paycheck = (over: Record<string, unknown> = {}): any => ({
  id: "p1", income_date: "2026-12-04", paycheck_amount: 12979.2, federal_withholding: 1838.8, state_withholding: 0,
  ss_withholding: 804.71, medicare_withholding: 188.2, retirement_401k: 648.96, employer_retirement_contribution: 649.96,
  pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0, is_actual: true, status: "received", source_bucket: "personal",
  source_id: "va", company: "Veterans Affairs", needs_review: false, notes: "From planner", ...over,
});
const draft = () => setSetupSourceAction(prefillAnnualSetupDraft({ targetYear: 2027, streams: [stream], companies: [va] }), "sVA", "modify");
const vaSource = (): SetupSource => draft().sources.find((s) => s.key === "sVA")!;
const stage = (source: SetupSource) =>
  stageAnnualSetup(updateSetupSource(draft(), "sVA", () => source), { streams: [stream], bonuses: [], companies: [va], today: "2026-12-18" });

describe("Copy a previous paycheck uses the recorded payroll amounts", () => {
  it("takes the federal amount withheld instead of a Form W-4 estimate, and keeps every deduction", () => {
    const estimating = { ...vaSource(), fields: { ...vaSource().fields, federal: { mode: "auto" as const, amount: 0 } } };
    // A VA paycheck with a health premium, an after-tax pension contribution, dental and vision.
    const recorded = paycheck({
      healthcare_deduction: 310.5, pre_tax_deductions: 42, ss_withholding: 802.11, medicare_withholding: 187.59,
      notes: `From planner${withPayrollDetail("", { pension: 571.08, dental: 30, vision: 12, dentalVisionPretax: true, postTax: 25, fund: { ee: "deducted", er: "addition" } })}`,
    });
    const s = applyRepresentativePaycheck(estimating, recorded, [recorded])!.source;
    expect(s.fields).toMatchObject({
      federal: { mode: "copied", amount: 1838.8 }, retirement: 648.96, employerRetirement: 649.96,
      healthcare: 310.5, pension: 571.08, dental: 30, vision: 12, postTax: 25, otherPreTax: 0,
    });
    const p = resolveSetupPaycheck(s, 2027);
    expect(p).toMatchObject({ federal: 1838.8, healthcare: 310.5, pension: 571.08, preTaxTotal: 42, postTax: 25, retirement: 648.96 });
    // Recorded Social Security and Medicare match the standard calculation, so they stay calculated (the new year's limit applies).
    expect(p).toMatchObject({ socialSecurityFixed: false, medicareFixed: false });
    // Shown for editing although this employer's settings hide the health premium.
    const fields = resolveSetupDeductionFields({ source: s, company: va });
    for (const b of ["healthcare", "pension", "dental", "vision", "postTax"] as const) expect(fields.shown(b)).toBe(true);
    expect(fields.hiddenWithAmount).toEqual([]);
    // The staged schedule carries the same amounts.
    const fieldsOut = stage(s).plan.new_streams[0].fields;
    expect(fieldsOut).toMatchObject({ federal_withholding: 1838.8, healthcare_deduction: 310.5, pre_tax_deductions: 42, ss_withholding: 802.11, medicare_withholding: 187.59, retirement_401k: 648.96 });
    expect(String(fieldsOut.notes)).toContain('"pension":571.08');
  });

  it("keeps a recorded Social Security amount that differs from the standard one, on every paycheck of the year", () => {
    const s = applyRepresentativePaycheck(vaSource(), paycheck({ ss_withholding: 820 }), [])!.source;
    expect(s.fields.socialSecurity).toEqual({ mode: "copied", amount: 820 });
    expect(s.fields.medicare).toEqual({ mode: "auto", amount: 0 });
    const staged = stage(s);
    expect(staged.paychecks.sVA).toMatchObject({ socialSecurity: 820, socialSecurityFixed: true, medicare: 188.2, medicareFixed: false });
    const planned = generateProjectedPaychecks(staged.streams as any, [], [], [], [], [], undefined, null, undefined, undefined, 2027)
      .filter((p) => p.streamId !== "sVA" && p.type === "paycheck");
    expect(planned.length).toBeGreaterThan(20);
    expect(new Set(planned.map((p) => p.ssWithholding))).toEqual(new Set([820]));

    // "Calculate automatically" returns to the standard rule: the yearly limit stops Social Security late in the year.
    const automatic = stage({ ...s, fields: { ...s.fields, socialSecurity: { mode: "auto", amount: 0 } } });
    const walked = generateProjectedPaychecks(automatic.streams as any, [], [], [], [], [], undefined, null, undefined, undefined, 2027)
      .filter((p) => p.streamId !== "sVA" && p.type === "paycheck");
    expect(walked[0].ssWithholding).toBe(804.71);
    expect(walked[walked.length - 1].ssWithholding).toBe(0);
    expect(String(automatic.plan.new_streams[0].fields.notes)).not.toContain("paycheckmd-payroll");
  });

  it("keeps amounts typed afterwards when the draft is reopened", () => {
    const copied = applyRepresentativePaycheck(vaSource(), paycheck(), [])!.source;
    const edited = { ...copied, fields: { ...copied.fields, medicare: { mode: "entered" as const, amount: 200 }, federal: { mode: "entered" as const, amount: 2000 } } };
    const saved = JSON.parse(JSON.stringify(updateSetupSource(draft(), "sVA", () => edited)));
    const again = normalizeAnnualSetupDraft(saved, draft()).sources.find((x) => x.key === "sVA")!;
    expect(resolveSetupPaycheck(again, 2027)).toMatchObject({ federal: 2000, medicare: 200, medicareFixed: true, socialSecurity: 804.71 });
  });
});

describe("Add payroll deduction", () => {
  it("offers every deduction category, and an added health premium is deducted before tax", () => {
    const base = vaSource();
    expect(resolveSetupDeductionFields({ source: base, company: va }).addable).toEqual(expect.arrayContaining([
      "healthcare", "dental", "vision", "hsa", "fsa_health", "fsa_dependent_care", "fsa_limited_purpose", "otherPreTax", "postTax", "pension", "employerDb",
    ]));
    const added = addSetupDeductionField(base, "healthcare");
    expect(resolveSetupDeductionFields({ source: added, company: va }).shown("healthcare")).toBe(true);
    // The premium's "Taken before tax" switch sits beside the field.
    const withPremium = { ...added, healthcarePretax: true, fields: { ...added.fields, healthcare: 250 } };
    const before = resolveSetupPaycheck(base, 2027);
    const after = resolveSetupPaycheck(withPremium, 2027);
    expect(after.healthcare).toBe(250);
    expect(after.federalTaxableWages).toBe(before.federalTaxableWages - 250);
    expect(after.net).toBeCloseTo(before.net - 250 + (before.socialSecurity - after.socialSecurity) + (before.medicare - after.medicare), 2);
    expect(stage(withPremium).plan.new_streams[0].fields.healthcare_deduction).toBe(250);
    expect(approvedFieldPreferences(withPremium)).toMatchObject({ healthcare_deduction: true });
  });
});

describe("State withholding reminder", () => {
  const note = (company: SetupCompany) =>
    stageAnnualSetup(setSetupSourceAction(prefillAnnualSetupDraft({ targetYear: 2027, streams: [stream], companies: [company] }), "sVA", "modify"),
      { streams: [stream], bonuses: [], companies: [company], today: "2026-12-18" }).issues.some((i) => /state withholding/i.test(i.message));

  it("is left out for an employer whose settings switch state withholding off", () => {
    expect(note(va)).toBe(false);
    expect(note({ ...va, advancedFieldVisibility: { ...va.advancedFieldVisibility, state_withholding: true } })).toBe(true);
  });
});
