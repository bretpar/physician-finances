import { describe, expect, it } from "vitest";
import {
  normalizeAnnualSetupDraft, prefillAnnualSetupDraft, rebaseDraftAfterActivation, reconcileDraftWithSchedules, stageAnnualSetup,
  type AnnualSetupDraft, type SetupCompany,
} from "@/lib/annualSetup";
import { addSetupBenefitChange, setSetupFsa, setSetupSourceAction, updateSetupSource } from "@/lib/annualSetupEdits";
import { stableJson } from "@/lib/annualSetupApproval";
import { applyActivationPlanToCompanies, applyActivationPlanToPlanner } from "@/lib/annualSetupPlannerTransfer";
import { readPlannerFsa } from "@/lib/fsaDeductions";

/**
 * Reopening an approved Annual Setup: dated benefit changes the approval wrote to the
 * recurring schedules come back on page 2, and approving again adds nothing.
 * VA fixture: $134.61 healthcare FSA and $288.46 dependent care FSA each paycheck from
 * January 1, 2027, and dependent care lowered to $192.31 from July 1, 2027.
 */
const YEAR = 2027;
const TODAY = "2026-12-18";
const va: SetupCompany = { id: "va", name: "Veterans Affairs", companyType: "w2", payFrequency: "biweekly" };
const stream: any = {
  id: "sVA", user_id: "u", organization_id: null, source_id: "va", company: "Veterans Affairs", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-10-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 12979.2, taxes_withheld: 2831.71, federal_withholding: 1838.8, state_withholding: 0, ss_withholding: 804.71, medicare_withholding: 188.2,
  retirement_401k: 1220.04, employer_retirement_contribution: 649.96, pre_tax_deductions: 50, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
};
const prefill = (streams: any[], companies: SetupCompany[]) => prefillAnnualSetupDraft({ targetYear: YEAR, streams, companies });
const json = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const noChanges = (plan: any) => [plan.new_streams, plan.update_streams, plan.end_streams, plan.new_bonuses, plan.new_companies].every((l: unknown[]) => l.length === 0);

// The reviewed draft: the VA paycheck changes from January 1 with three dated benefit changes.
let reviewed: AnnualSetupDraft = setSetupSourceAction(prefill([stream], [va]), "sVA", "modify", TODAY);
reviewed = updateSetupSource(reviewed, "sVA", (s) => {
  let next = addSetupBenefitChange(s, { field: "fsa_health", effectiveDate: "2027-01-01", amount: 134.61 });
  next = addSetupBenefitChange(next, { field: "fsa_dependent_care", effectiveDate: "2027-01-01", amount: 288.46 });
  return addSetupBenefitChange(next, { field: "fsa_dependent_care", effectiveDate: "2027-07-01", amount: 192.31 });
});
const staged = stageAnnualSetup(reviewed, { streams: [stream], bonuses: [], companies: [va], today: TODAY });
const planner = applyActivationPlanToPlanner(staged.plan, { streams: [stream], bonuses: [] });
const employers = applyActivationPlanToCompanies(staged.plan, [va] as any) as any as SetupCompany[];
const approvedStreams = planner.streams as any[];
const [firstId, midId] = staged.streamIdsBySource.sVA.slice(1);
const first = approvedStreams.find((s) => s.id === firstId);
const mid = approvedStreams.find((s) => s.id === midId);
const nextDraft = json(rebaseDraftAfterActivation(reviewed, staged));
const reopen = (saved: AnnualSetupDraft, approved: unknown = saved) => {
  const fresh = prefill(approvedStreams, employers);
  return reconcileDraftWithSchedules(normalizeAnnualSetupDraft(json(saved), fresh), fresh, approved);
};
const restage = (draft: AnnualSetupDraft) => stageAnnualSetup(draft, { streams: approvedStreams, bonuses: [], companies: employers, today: TODAY });

describe("Annual Setup: approved dated benefit changes when the setup is reopened", () => {
  it("approval writes the FSA amounts to the schedules, the midyear change from its own pay date", () => {
    expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
    expect(readPlannerFsa(first.notes)).toEqual({ health: 134.61, dependent_care: 288.46 });
    expect(first.pre_tax_deductions).toBe(473.07); // $50 other pre-tax + $134.61 + $288.46
    expect(first.end_date < mid.start_date && mid.start_date >= "2027-07-01").toBe(true);
    expect(readPlannerFsa(mid.notes)).toEqual({ health: 134.61, dependent_care: 192.31 });
    expect(mid.pre_tax_deductions).toBe(376.92);
  });

  it("the draft saved by approval holds the applied deductions with their dates", () => {
    const sources = nextDraft.sources.filter((s) => s.companyId === "va");
    expect(sources.map((s) => s.key)).toEqual([firstId, midId]);
    expect(sources[0]).toMatchObject({ action: "unchanged", benefitChanges: [], fsa: { health: 134.61, dependent_care: 288.46 } });
    expect(sources[0].fields.otherPreTax).toBe(50);
    expect(sources[1]).toMatchObject({ action: "unchanged", benefitChanges: [], effectiveDate: mid.start_date, fsa: { health: 134.61, dependent_care: 192.31 } });
  });

  it("reopening shows exactly the approved setup, and approving again changes nothing", () => {
    const onScreen = reopen(nextDraft);
    expect(stableJson(onScreen)).toBe(stableJson(nextDraft));
    const again = restage(onScreen);
    expect(again.issues.filter((i) => i.level === "blocking")).toEqual([]);
    expect(noChanges(again.plan)).toBe(true);
    expect(applyActivationPlanToPlanner(again.plan, { streams: approvedStreams, bonuses: [] }).streams).toHaveLength(approvedStreams.length);
  });

  // A setup approved before this fix: the saved draft kept the pre-change amounts and no change list.
  const legacy: AnnualSetupDraft = {
    ...nextDraft,
    sources: nextDraft.sources.filter((s) => s.key !== midId).map((s) => (s.key === firstId ? (({ fsa: _fsa, ...rest }) => rest)(s) as any : s)),
  };

  it("restores the applied deductions on a setup approved earlier", () => {
    expect(legacy.sources.find((s) => s.key === firstId)!.fsa).toBeUndefined();
    const onScreen = reopen(legacy);
    const [a, b] = onScreen.sources.filter((s) => s.companyId === "va");
    expect(a.fsa).toEqual({ health: 134.61, dependent_care: 288.46 });
    expect(a.fields.otherPreTax).toBe(50);
    expect(b).toMatchObject({ streamId: midId, action: "unchanged", fsa: { health: 134.61, dependent_care: 192.31 } });
    expect(noChanges(restage(onScreen).plan)).toBe(true);
    // A later revision of the first schedule keeps the approved FSA amounts.
    const revised = restage(updateSetupSource(setSetupSourceAction(onScreen, firstId, "modify", TODAY), firstId, { grossPerPaycheck: 13000 }));
    expect(revised.issues.filter((i) => i.level === "blocking")).toEqual([]);
    expect(revised.plan.update_streams).toHaveLength(1);
    expect(revised.plan.update_streams[0].fields.pre_tax_deductions).toBe(473.07);
    expect(readPlannerFsa(String(revised.plan.update_streams[0].fields.notes))).toEqual({ health: 134.61, dependent_care: 288.46 });
  });

  it("keeps amounts edited since approval, a typed $0 included", () => {
    const edited = updateSetupSource(legacy, firstId, (s) => ({ ...setSetupFsa(s, "health", 0), fields: { ...s.fields, otherPreTax: 75 } }));
    const a = reopen(edited, legacy).sources.find((s) => s.key === firstId)!;
    expect(a.fsa).toEqual({ health: 0, dependent_care: 288.46 });
    expect(a.fields.otherPreTax).toBe(75);
  });
});
