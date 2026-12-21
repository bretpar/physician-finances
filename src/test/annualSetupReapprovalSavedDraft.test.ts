/**
 * Reapproval after saving and reopening. Isolated fixture: the approved plan is
 * saved revision 23 with $420 additional withholding; revision 24 was saved
 * afterwards with $75. The saved, unapproved revision must be approvable and
 * must reach the Planner and the plan year's W-4 election once.
 */
import { describe, expect, it, vi } from "vitest";
import {
  prefillAnnualSetupDraft, rebaseDraftAfterActivation, resolveSetupPaycheck, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany,
} from "@/lib/annualSetup";
import { applySetupW4Recommendation } from "@/lib/annualSetupEdits";
import { prepareAnnualSetupApproval, setupApprovalState, type ApprovalSetupRecord } from "@/lib/annualSetupApproval";
import { applyActivationPlanToCompanies, applyActivationPlanToPlanner } from "@/lib/annualSetupPlannerTransfer";
import { ANNUAL_ELECTIONS_KEY, companyForTaxYear } from "@/lib/companyYearElections";

const YEAR = 2027;
const TODAY = "2026-12-21";
const employer = {
  id: "emp", name: "Fixture Health", companyType: "w2", payFrequency: "biweekly", currentExtraW4Withholding: 75,
  expectedFederalWithholdingPerPaycheck: null, advancedFieldVisibility: {},
} as unknown as SetupCompany;
const schedule2026: any = {
  id: "s26", user_id: "u", organization_id: null, source_id: "emp", company: "Fixture Health", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 2000, taxes_withheld: 153, federal_withholding: 0, state_withholding: 0, ss_withholding: 124, medicare_withholding: 29,
  retirement_401k: 0, employer_retirement_contribution: 0, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
};
const approve = (draft: AnnualSetupDraft, streams: any[], companies: any[]) => {
  const staged = stageAnnualSetup(draft, { streams: structuredClone(streams), bonuses: [], companies, today: TODAY });
  expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
  return {
    staged,
    streams: applyActivationPlanToPlanner(staged.plan, { streams: structuredClone(streams), bonuses: [] }).streams as any[],
    companies: applyActivationPlanToCompanies(staged.plan, companies) as any[],
  };
};
const sourceKey = (d: AnnualSetupDraft) => d.sources.find((s) => s.companyId === "emp" && s.action !== "none")!.key;

// Revision 23: approved with $420. Revision 24: saved afterwards with $75, never approved.
vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 21, 12));
const prefilled = prefillAnnualSetupDraft({ targetYear: YEAR, streams: [schedule2026], companies: [employer] });
vi.useRealTimers();
const rev23 = applySetupW4Recommendation(prefilled, sourceKey(prefilled), 420);
const approved23 = approve(rev23, [schedule2026], [employer]);
const reopened23 = rebaseDraftAfterActivation(rev23, approved23.staged);
const rev24 = applySetupW4Recommendation(reopened23, sourceKey(reopened23), 75);
const record = (over: Partial<ApprovalSetupRecord> = {}): ApprovalSetupRecord => ({
  id: "setup-fixture", target_year: YEAR, status: "active", revision: 24, active_revision: 23,
  draft_inputs: JSON.parse(JSON.stringify(rev24)), first_approved_at: "2026-12-21T17:09:14Z", ...over,
});

describe("approval state of a saved setup", () => {
  it("revision 24 saved over approved revision 23 is not 'already approved', even with nothing unsaved", () => {
    expect(setupApprovalState(record(), false)).toBe("saved_changes");
  });
  it("is approved only when the saved revision is the approved one", () => {
    expect(setupApprovalState(record({ revision: 23 }), false)).toBe("approved");
    expect(setupApprovalState(record({ revision: 23 }), true)).toBe("unsaved_changes");
    expect(setupApprovalState(record({ active_revision: null }), false)).toBe("saved_changes");
    expect(setupApprovalState(record({ status: "draft", active_revision: null }), false)).toBe("not_approved");
    expect(setupApprovalState(null, true)).toBe("not_approved");
  });
});

describe("reopening saved revision 24 ($75) over approved revision 23 ($420)", () => {
  it("fixture: the approved plan carries $420 on 2027 paychecks and in the 2027 election", () => {
    expect(approved23.streams).toHaveLength(2);
    expect(approved23.streams.find((s) => s.id !== "s26").federal_withholding).toBe(420);
    expect(companyForTaxYear(approved23.companies[0], YEAR).currentExtraW4Withholding).toBe(420);
  });

  it("passes every approval check and keeps the first approved baseline", () => {
    const staged = stageAnnualSetup(rev24, { streams: structuredClone(approved23.streams), bonuses: [], companies: approved23.companies, today: TODAY });
    const p = prepareAnnualSetupApproval({
      record: record(), reviewedRevision: 24, draft: rev24, staged, baseline: { version: 1, targetYear: YEAR },
      savedStreams: approved23.streams, today: TODAY, idFactory: () => "next-id", activationAvailable: true,
    });
    expect(p.blockers).toEqual([]);
    expect(p.alreadyApplied).toBe(false);
    expect(p.ready).toBe(true);
    expect(p.request).toMatchObject({ _setup_id: "setup-fixture", _expected_revision: 24, _baseline: null });
    expect(p.request!._plan.new_streams).toEqual([]);
  });

  it("still refuses an unchanged approved revision and a stale one", () => {
    const staged = stageAnnualSetup(rev24, { streams: structuredClone(approved23.streams), bonuses: [], companies: approved23.companies, today: TODAY });
    const prep = (over: Partial<ApprovalSetupRecord>, reviewedRevision: number) => prepareAnnualSetupApproval({
      record: record(over), reviewedRevision, draft: rev24, staged, baseline: null, savedStreams: approved23.streams, today: TODAY, activationAvailable: true,
    }).blockers.map((b) => b.code);
    expect(prep({ active_revision: 24 }, 24)).toContain("nothing_to_approve");
    expect(prep({}, 23)).toContain("stale_revision");
  });

  it("transfers $75 to the 2027 Planner paychecks and the 2027 W-4 election, with no duplicate schedule", () => {
    expect(resolveSetupPaycheck(rev24.sources.find((s) => s.key === sourceKey(rev24))!, YEAR)).toMatchObject({ federalNormal: 0, federalAdditional: 75, federal: 75 });
    const again = approve(rev24, approved23.streams, approved23.companies);
    expect(again.staged.plan.new_streams).toEqual([]);
    expect(again.streams).toHaveLength(2);
    expect(again.streams.map((s) => s.id).sort()).toEqual(approved23.streams.map((s) => s.id).sort());
    expect(again.streams.find((s) => s.id !== "s26").federal_withholding).toBe(75);
    // The 2026 schedule and the running year's employer setting are as they were.
    expect(again.streams.find((s) => s.id === "s26")).toEqual(approved23.streams.find((s) => s.id === "s26"));
    const meta = again.staged.plan.company_meta.find((m) => m.id === "emp")!;
    expect(Object.keys(meta.patch[ANNUAL_ELECTIONS_KEY] as object)).toEqual([String(YEAR)]);
    expect(companyForTaxYear(again.companies[0], YEAR)).toMatchObject({ currentExtraW4Withholding: 75, expectedFederalWithholdingPerPaycheck: 75 });
    expect(again.companies[0].currentExtraW4Withholding).toBe(75);
    expect(companyForTaxYear(again.companies[0], 2026).expectedFederalWithholdingPerPaycheck).toBeNull();
  });
});
