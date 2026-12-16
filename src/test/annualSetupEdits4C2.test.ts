import { describe, expect, it } from "vitest";
import { prefillAnnualSetupDraft, resolveSetupPaycheck, stageAnnualSetup, type SetupCompany } from "@/lib/annualSetup";
import {
  addSetupBenefitChange, addSetupIncomeSource, removeAddedSetupSource, setSetupFsa, setSetupSourceAction, updateSetupSource,
} from "@/lib/annualSetupEdits";

const company: SetupCompany = { id: "c1", name: "General Hospital", companyType: "w2", employeeRole: "spouse", payFrequency: "biweekly" };
const stream: any = {
  id: "s1", user_id: "u", organization_id: null, source_id: "c1", company: "General Hospital", company_type: "w2", ui_income_subtype: "w2_partner",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-02", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 5000, taxes_withheld: 1000, federal_withholding: 600, state_withholding: 0, ss_withholding: 310, medicare_withholding: 72.5,
  retirement_401k: 500, employer_retirement_contribution: 0, pre_tax_deductions: 50, healthcare_deduction: 200, hsa_contribution: 100,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "My notes",
};
const ctx = () => ({ streams: [structuredClone(stream)], bonuses: [], companies: [company] });
const base = () => prefillAnnualSetupDraft({ targetYear: 2027, streams: [stream], companies: [company], taxSettings: { filingStatus: "single" } });

describe("Annual setup page 1: companies and employment (draft only)", () => {
  it("continue unchanged produces no changes and keeps company and taxpayer", () => {
    const draft = base();
    const staged = stageAnnualSetup(draft, ctx());
    expect(draft.sources[0]).toMatchObject({ action: "unchanged", companyId: "c1", taxpayer: "spouse" });
    expect(staged.plan).toMatchObject({ end_streams: [], update_streams: [], new_streams: [], new_companies: [] });
    expect(staged.issues).toEqual([]);
  });

  it("ending on a date ends the staged copy only", () => {
    const saved = ctx();
    const before = structuredClone(saved.streams);
    const draft = updateSetupSource(setSetupSourceAction(base(), "s1", "end"), "s1", { effectiveDate: "2027-03-12" });
    const staged = stageAnnualSetup(draft, saved);
    expect(staged.plan.end_streams).toEqual([{ id: "s1", end_date: "2027-03-12" }]);
    expect(saved.streams).toEqual(before);
  });

  it("a change keeps identity, taxpayer and hidden amounts, and starts a successor from the date", () => {
    let draft = setSetupSourceAction(base(), "s1", "modify");
    draft = updateSetupSource(draft, "s1", { grossPerPaycheck: 6000, grossProvenance: "entered" });
    const staged = stageAnnualSetup(draft, ctx());
    expect(staged.plan.end_streams).toHaveLength(1);
    const next = staged.plan.new_streams[0];
    expect(next.source_id).toBe("c1");
    expect(next.fields).toMatchObject({
      paycheck_amount: 6000, ui_income_subtype: "w2_partner", retirement_401k: 500, pre_tax_deductions: 50, healthcare_deduction: 200, hsa_contribution: 100,
    });
    expect(String(next.fields.notes)).toContain("My notes");
  });

  it("adds and removes a new income source inside the draft", () => {
    const added = addSetupIncomeSource(base(), { newCompany: { name: " Locums LLC ", companyType: "1099_schedule_c", employeeRole: "primary" } });
    const draft = updateSetupSource(added.draft, added.key, (s) => ({ ...s, payFrequency: "monthly", grossPerPaycheck: 4000, fields: { ...s.fields, expensePerPeriod: 300, taxReserve: 1000 } }));
    const staged = stageAnnualSetup(draft, ctx());
    expect(staged.plan.new_companies).toHaveLength(1);
    expect(staged.plan.new_companies[0]).toMatchObject({ name: "Locums LLC", company_type: "1099_schedule_c" });
    expect(staged.plan.new_streams[0].fields).toMatchObject({ paycheck_amount: 4000, forecast_expense_per_period: 300, additional_tax_reserve: 1000 });
    const removed = removeAddedSetupSource(draft, added.key);
    expect(removed.sources).toHaveLength(1);
    expect(removed.newCompanies).toEqual([]);
    // A saved source is never removed.
    expect(removeAddedSetupSource(draft, "s1").sources).toHaveLength(2);
  });
});

describe("Annual setup page 2: benefits on explicit dates", () => {
  it("a benefit ending on a date splits the plan; earlier paychecks keep the amount", () => {
    let draft = setSetupSourceAction(base(), "s1", "modify");
    draft = updateSetupSource(draft, "s1", (s) => addSetupBenefitChange(s, { field: "hsa", effectiveDate: "2027-07-01", amount: 0 }));
    const staged = stageAnnualSetup(draft, ctx());
    expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
    const [first, second] = staged.plan.new_streams;
    expect(first.fields.hsa_contribution).toBe(100);
    expect(second.fields.hsa_contribution).toBe(0);
    expect(second.fields.healthcare_deduction).toBe(200);
    expect(String(first.fields.end_date) < String(second.fields.start_date)).toBe(true);
    expect(String(second.fields.start_date) >= "2027-07-01").toBe(true);
    expect(staged.streamIdsBySource.s1).toHaveLength(3);
  });

  it("an explicit FSA amount is pre-tax and outside Social Security and Medicare wages", () => {
    const source = { ...setSetupSourceAction(base(), "s1", "modify").sources[0] };
    const without = resolveSetupPaycheck(source, 2027);
    const withFsa = resolveSetupPaycheck(setSetupFsa(source, "health", 100), 2027);
    expect(withFsa.preTaxTotal).toBe(without.preTaxTotal + 100);
    expect(withFsa.ficaWages).toBe(without.ficaWages - 100);
  });
});
