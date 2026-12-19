import { describe, expect, it } from "vitest";
import {
  applyRepresentativePaycheck, normalizeAnnualSetupDraft, prefillAnnualSetupDraft, rebaseDraftAfterActivation, reconcileDraftWithSchedules,
  representativePaycheckCandidates, resolveSetupPaycheck, stageAnnualSetup, type SetupCompany,
} from "@/lib/annualSetup";
import {
  addSetupDeductionField, allowedSetupActions, companyRemovalOutcome, resolveSetupDeductionFields, setSetupSourceAction,
  setupCompanyRemovals, updateSetupSource,
} from "@/lib/annualSetupEdits";
import { readRetirementFunding } from "@/lib/paymentCashTreatment";
import { withPayrollDetail } from "@/lib/payrollDetail";

/** Annual Setup pages 1 and 2: Delete Company, inherited deduction fields, copying a recent paycheck. */

const FUND = { ee: "deducted", er: "addition" } as const;
// A VA-style employer: health premium and other pre-tax fields switched off in its settings.
const va: SetupCompany = {
  id: "va", name: "Veterans Affairs", companyType: "w2", payFrequency: "biweekly",
  advancedFieldVisibility: { healthcare_deduction: false, pre_tax_deductions: false, hsa_contribution: true, retirement_401k: true },
};
const idle: SetupCompany = { id: "idle", name: "Old Clinic", companyType: "w2", payFrequency: "biweekly" };
const stream: any = {
  id: "sVA", user_id: "u", organization_id: null, source_id: "va", company: "Veterans Affairs", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-10-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 12979.2, taxes_withheld: 2831.71, federal_withholding: 1838.8, state_withholding: 0, ss_withholding: 804.71, medicare_withholding: 188.2,
  retirement_401k: 1220.04, employer_retirement_contribution: 649.96, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: withPayrollDetail("", { fund: FUND }),
};
const row = (id: string, date: string, gross: number, over: Record<string, unknown> = {}): any => ({
  id, income_date: date, paycheck_amount: gross, gross_amount: gross, federal_withholding: gross > 5000 ? 1838.8 : 200, state_withholding: 0,
  ss_withholding: Math.round(gross * 6.2) / 100, medicare_withholding: Math.round(gross * 1.45) / 100,
  retirement_401k: gross > 5000 ? 648.96 : 0, employer_retirement_contribution: gross > 5000 ? 649.96 : 0,
  pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0, is_actual: true, status: "received", source_bucket: "personal",
  source_id: "va", company: "Veterans Affairs", origin_type: "planner_converted", needs_review: false,
  notes: `From planner\n[paycheckmd-employer:manual]${withPayrollDetail("", { fund: FUND })}`, ...over,
});
// Ten $2,000 paychecks from the earlier schedule, then the current pay from October.
const early = ["05-20", "06-03", "06-17", "07-01", "07-15", "07-29", "08-12", "08-26", "09-09", "09-23"].map((d, i) => row(`e${i}`, `2026-${d}`, 2000));
const current = ["10-23", "11-06", "11-20", "12-04", "12-18"].map((d, i) => row(`c${i}`, `2026-${d}`, 12979.2));
const entries = [
  ...early, ...current,
  row("jan", "2027-01-01", 12979.2),
  row("estimate", "2026-12-31", 12979.2, { needs_review: true }), // a Planner estimate nobody confirmed
  row("planned", "2026-12-11", 9999, { is_actual: false }),
  row("bonus", "2026-12-10", 5000, { name: "Year-end bonus" }),
  row("other", "2026-12-17", 7000, { source_id: "idle", company: "Old Clinic" }),
];
const draftFor = (companies: SetupCompany[] = [va, idle]) => prefillAnnualSetupDraft({ targetYear: 2027, streams: [stream], companies });
const vaSource = () => setSetupSourceAction(draftFor(), "sVA", "modify").sources.find((s) => s.key === "sVA")!;

describe("Copy a previous paycheck: VA-style employer whose pay changed during the year", () => {
  it("lists this employer's most recent recorded paychecks, newest first", () => {
    const list = representativePaycheckCandidates(entries, vaSource(), 2027, { today: "2026-12-18" });
    expect(list.map((c) => c.entry.id).slice(0, 5)).toEqual(["c4", "c3", "c2", "c1", "c0"]);
    expect(list.length).toBe(12);
    const ids = list.map((c) => c.entry.id);
    for (const left of ["estimate", "planned", "bonus", "other", "jan"]) expect(ids).not.toContain(left);
  });

  it("includes January of the plan year once it is recorded, after December", () => {
    const list = representativePaycheckCandidates(entries, vaSource(), 2027, { today: "2027-01-05" });
    expect(list.slice(0, 2).map((c) => c.entry.income_date)).toEqual(["2027-01-01", "2026-12-18"]);
  });

  it("shows a later correction, and keeps the paycheck a reopened draft was copied from", () => {
    const corrected = entries.map((e) => (e.id === "c4" ? { ...e, federal_withholding: 1900 } : e));
    expect(representativePaycheckCandidates(corrected, vaSource(), 2027, { today: "2026-12-18" })[0].entry.federal_withholding).toBe(1900);
    const reopened = { ...vaSource(), representativeEntryId: "e0" };
    const list = representativePaycheckCandidates(entries, reopened, 2027, { today: "2026-12-18" });
    expect(list[list.length - 1].entry.id).toBe("e0");
  });

  it("fills pay, withholding, retirement and funding methods from the paycheck, with new-year payroll taxes", () => {
    // December paycheck after the Social Security wage base was reached.
    const december = { ...entries.find((e) => e.id === "c4"), ss_withholding: 0 };
    const applied = applyRepresentativePaycheck(vaSource(), december, current)!;
    const s = applied.source;
    expect(s).toMatchObject({ method: "previous_paycheck", representativeEntryId: "c4", grossPerPaycheck: 12979.2, retirementFunding: FUND });
    expect(s.fields).toMatchObject({ federal: { mode: "copied", amount: 1838.8 }, retirement: 648.96, employerRetirement: 649.96 });
    const p = resolveSetupPaycheck(s, 2027);
    expect(p.socialSecurity).toBe(804.71); // 6.2% again in the new year
    expect(p.medicare).toBe(188.2);
    expect(p.employerRetirement).toBe(649.96);

    // Copying starts from the amount actually withheld; a Form W-4 estimate is chosen afterwards.
    const auto = { ...vaSource(), fields: { ...vaSource().fields, federal: { mode: "auto" as const, amount: 0 } } };
    expect(applyRepresentativePaycheck(auto, december, current)!.source.fields.federal).toEqual({ mode: "copied", amount: 1838.8 });
  });

  it("carries the funding methods into the staged schedule, and a reopened draft keeps later edits", () => {
    const copied = applyRepresentativePaycheck(vaSource(), { ...current[4], notes: withPayrollDetail("", { fund: { ee: "after", er: "addition" } }) }, current)!.source;
    const edited = { ...copied, effectiveDate: "2027-01-08", fields: { ...copied.fields, retirement: 900 } };
    const base = setSetupSourceAction(draftFor(), "sVA", "modify");
    const draft = updateSetupSource(base, "sVA", edited);
    const reopened = reconcileDraftWithSchedules(normalizeAnnualSetupDraft(JSON.parse(JSON.stringify(draft)), draftFor()), draftFor());
    const again = reopened.sources.find((x) => x.key === "sVA")!;
    expect(again.fields.retirement).toBe(900);
    expect(again.grossPerPaycheck).toBe(12979.2);
    expect(again.retirementFunding).toEqual({ ee: "after", er: "addition" });
    const staged = stageAnnualSetup(reopened, { streams: [stream], bonuses: [], companies: [va, idle], today: "2026-12-18" });
    const successor = staged.plan.new_streams[0];
    expect(readRetirementFunding(String(successor.fields.notes))).toEqual({ ee: "after", er: "addition" });
    expect(successor.fields.retirement_401k).toBe(900);
  });
});

describe("Payroll deductions follow the employer's saved field settings", () => {
  it("hides switched-off and unused fields without changing any amount", () => {
    const base = vaSource();
    const source = { ...base, fields: { ...base.fields, healthcare: 500 } };
    const fields = resolveSetupDeductionFields({ source, company: va });
    expect(fields.enabled("healthcare")).toBe(false);
    expect(fields.shown("healthcare")).toBe(false); // switched off at this employer
    expect(fields.hiddenWithAmount).toEqual(["healthcare"]); // still deducted, and said so
    for (const unused of ["hsa", "dental", "vision", "otherPreTax", "fsa_health", "fsa_dependent_care"] as const) expect(fields.shown(unused)).toBe(false);
    expect(fields.addable).toEqual(expect.arrayContaining(["healthcare", "hsa", "dental", "vision", "fsa_health"]));
    expect(resolveSetupPaycheck(source, 2027).healthcare).toBe(500);
  });

  it("shows a field the employer uses, and one added in this plan", () => {
    const base = vaSource();
    const withHsa = { ...base, fields: { ...base.fields, hsa: 150 } };
    expect(resolveSetupDeductionFields({ source: withHsa, company: va }).shown("hsa")).toBe(true);
    const added = addSetupDeductionField(base, "dental");
    const fields = resolveSetupDeductionFields({ source: added, company: va });
    expect(fields.shown("dental")).toBe(true);
    expect(fields.addable).not.toContain("dental");
    expect(resolveSetupPaycheck(added, 2027)).toEqual(resolveSetupPaycheck(base, 2027));
    // A field being edited stays open while its amount is cleared.
    expect(resolveSetupDeductionFields({ source: base, company: va, editing: ["hsa"] }).shown("hsa")).toBe(true);
  });
});

describe("Delete Company applies only after the plan is approved", () => {
  const draft = setSetupSourceAction(draftFor(), "company:idle", "delete");

  it("is offered for a saved company with nothing planned, never for a schedule", () => {
    expect(allowedSetupActions(draftFor().sources.find((s) => s.key === "company:idle")!)).toEqual(["none", "new", "delete"]);
    expect(allowedSetupActions(vaSource())).not.toContain("delete");
    expect(draft.sources.find((s) => s.key === "company:idle")!.action).toBe("delete");
  });

  it("changes nothing in the plan itself and is dated to the plan year", () => {
    const companies = [va, idle];
    const staged = stageAnnualSetup(draft, { streams: [stream], bonuses: [], companies, today: "2026-12-18" });
    const unchanged = stageAnnualSetup(draftFor(), { streams: [stream], bonuses: [], companies, today: "2026-12-18" });
    expect(staged.plan).toEqual(unchanged.plan);
    expect(staged.companies.map((c) => c.id)).toContain("idle");
    expect(setupCompanyRemovals(draft, "2026-12-18")).toEqual([{ companyId: "idle", companyName: "Old Clinic", closeOn: "2027-01-01" }]);
    expect(setupCompanyRemovals(draft, "2027-03-02")[0].closeOn).toBe("2027-03-02");
    expect(setupCompanyRemovals(draftFor(), "2026-12-18")).toEqual([]);
  });

  it("deletes only a company with no records; one with records is closed or kept", () => {
    expect(companyRemovalOutcome({ hasRecords: false, alreadyClosed: false, canClose: false })).toBe("delete");
    expect(companyRemovalOutcome({ hasRecords: true, alreadyClosed: false, canClose: true })).toBe("close");
    expect(companyRemovalOutcome({ hasRecords: true, alreadyClosed: false, canClose: false })).toBe("keep");
    expect(companyRemovalOutcome({ hasRecords: null, alreadyClosed: false, canClose: false })).toBe("keep"); // could not be checked
    expect(companyRemovalOutcome({ hasRecords: true, alreadyClosed: true, canClose: true })).toBe("keep");
  });

  it("leaves nothing planned afterwards, and drops the company once it is gone", () => {
    const staged = stageAnnualSetup(draft, { streams: [stream], bonuses: [], companies: [va, idle], today: "2026-12-18" });
    const next = rebaseDraftAfterActivation(draft, staged);
    expect(next.sources.find((s) => s.key === "company:idle")!.action).toBe("none");
    const afterDelete = reconcileDraftWithSchedules(next, draftFor([va]));
    expect(afterDelete.sources.map((s) => s.key)).toEqual(["sVA"]);
  });
});

describe("Reopening a draft while a company is missing from the list", () => {
  it("keeps income the user planned on a saved company", () => {
    const planned = setSetupSourceAction(draftFor(), "company:idle", "new");
    const edited = updateSetupSource(planned, "company:idle", { grossPerPaycheck: 3000 });
    const reopened = reconcileDraftWithSchedules(edited, draftFor([va]));
    expect(reopened.sources.find((s) => s.key === "company:idle")).toMatchObject({ action: "new", grossPerPaycheck: 3000 });
  });
});
