/**
 * Revising an approved plan during its own year. Isolated fixture: a 2027 plan
 * approved in December 2026 with $75 additional withholding, revised to $125
 * on April 15, 2027.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  prefillAnnualSetupDraft, rebaseDraftAfterActivation, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany,
} from "@/lib/annualSetup";
import { applySetupW4Recommendation, setSetupSourceAction, updateSetupSource } from "@/lib/annualSetupEdits";
import { prepareAnnualSetupApproval } from "@/lib/annualSetupApproval";
import { applyActivationPlanToCompanies, applyActivationPlanToPlanner } from "@/lib/annualSetupPlannerTransfer";
import { companyForTaxYear } from "@/lib/companyYearElections";

const YEAR = 2027;
const DECEMBER = "2026-12-21";
const APRIL_15 = "2027-04-15";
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
const approve = (draft: AnnualSetupDraft, streams: any[], companies: any[], today: string, lastRecordedDateByStream?: Record<string, string>) => {
  const staged = stageAnnualSetup(draft, { streams: structuredClone(streams), bonuses: [], companies, today, lastRecordedDateByStream });
  expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
  return {
    staged,
    streams: applyActivationPlanToPlanner(staged.plan, { streams: structuredClone(streams), bonuses: [] }).streams as any[],
    companies: applyActivationPlanToCompanies(staged.plan, companies) as any[],
  };
};
const keyOf = (d: AnnualSetupDraft) => d.sources.find((s) => s.companyId === "emp" && s.action !== "none")!.key;
const at = (iso: string) => { vi.useFakeTimers(); vi.setSystemTime(new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)), 12)); };
afterAll(() => { vi.useRealTimers(); });

// December 2026: the 2027 plan is approved with $75.
at(DECEMBER);
const prefilled = prefillAnnualSetupDraft({ targetYear: YEAR, streams: [schedule2026], companies: [employer] });
const december = approve(prefilled, [schedule2026], [employer], DECEMBER);
const reopened = rebaseDraftAfterActivation(prefilled, december.staged);
const schedule2027 = december.streams.find((s) => s.id !== "s26");

// April 15, 2027: the recommendation of $125 is applied. Paychecks are recorded through April 2.
at(APRIL_15);
const revised = applySetupW4Recommendation(reopened, keyOf(reopened), 125);
const lastRecorded = { [schedule2027.id]: "2027-04-02" };
const april = approve(revised, december.streams, december.companies, APRIL_15, lastRecorded);

describe("effective date of a revision", () => {
  it("before the year begins a change keeps the January 1 date", () => {
    expect(prefilled.sources.find((s) => s.key === keyOf(prefilled))).toMatchObject({ action: "modify", effectiveDate: "2027-01-01" });
    expect(setSetupSourceAction(reopened, keyOf(reopened), "modify", DECEMBER).sources.find((s) => s.key === keyOf(reopened))!.effectiveDate).toBe("2027-01-01");
  });

  it("during the year, applying a W-4 recommendation or revising income defaults to today", () => {
    expect(revised.sources.find((s) => s.key === keyOf(revised))).toMatchObject({ action: "modify", effectiveDate: APRIL_15, step4cExtra: 125 });
    expect(setSetupSourceAction(reopened, keyOf(reopened), "modify", APRIL_15).sources.find((s) => s.key === keyOf(reopened))!.effectiveDate).toBe(APRIL_15);
  });

  it("a later date can be chosen and is kept", () => {
    const later = updateSetupSource(revised, keyOf(revised), { effectiveDate: "2027-06-01" });
    const staged = stageAnnualSetup(later, { streams: structuredClone(december.streams), bonuses: [], companies: december.companies, today: APRIL_15, lastRecordedDateByStream: lastRecorded });
    expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
    expect(staged.plan.new_streams[0].fields.start_date >= "2027-06-01").toBe(true);
    // A date already chosen ahead of today is not pulled back.
    const future = { ...reopened, sources: reopened.sources.map((s) => ({ ...s, effectiveDate: "2027-06-01" })) };
    expect(setSetupSourceAction(future, keyOf(future), "modify", APRIL_15).sources.find((s) => s.key === keyOf(future))!.effectiveDate).toBe("2027-06-01");
  });
});

describe("April 15, 2027: additional withholding revised from $75 to $125", () => {
  const successor = april.streams.find((s) => s.id !== "s26" && s.id !== schedule2027.id);

  it("previous paychecks are unchanged", () => {
    // The 2026 schedule is identical; the schedule in force until April keeps $75 and only gains an end date.
    expect(april.streams.find((s) => s.id === "s26")).toEqual(december.streams.find((s) => s.id === "s26"));
    const earlier = april.streams.find((s) => s.id === schedule2027.id);
    expect({ ...earlier, end_date: null }).toEqual({ ...schedule2027, end_date: null });
    expect(earlier.federal_withholding).toBe(75);
    // It ends the day before the first paycheck on or after April 15, after the last recorded paycheck.
    expect([earlier.end_date, successor.start_date]).toEqual(["2027-04-15", "2027-04-16"]);
    expect(earlier.end_date > lastRecorded[schedule2027.id]).toBe(true);
  });

  it("future paychecks withhold $125, on one new schedule with no duplicate", () => {
    expect(april.streams).toHaveLength(3);
    expect(april.staged.plan.new_streams).toHaveLength(1);
    expect(successor.federal_withholding).toBe(125);
    expect(successor.start_date >= APRIL_15).toBe(true);
    // Reopening what was approved and approving again adds nothing.
    const again = stageAnnualSetup(rebaseDraftAfterActivation(revised, april.staged), { streams: structuredClone(april.streams), bonuses: [], companies: april.companies, today: APRIL_15 });
    expect(again.plan.new_streams).toEqual([]);
    expect(again.plan.end_streams).toEqual([]);
  });

  it("the 2027 election is $125 and the 2026 election remains $75", () => {
    const company = april.companies[0];
    expect(companyForTaxYear(company, 2027)).toMatchObject({ currentExtraW4Withholding: 125, expectedFederalWithholdingPerPaycheck: 125 });
    expect(companyForTaxYear(company, 2026).currentExtraW4Withholding).toBe(75);
    expect(companyForTaxYear(company, 2025).currentExtraW4Withholding).toBe(75);
    // The employer's own saved value, which earlier years read, is not rewritten.
    const meta = april.staged.plan.company_meta.find((m) => m.id === "emp")!;
    expect(meta.current_extra_w4_withholding).toBeUndefined();
    expect(company.currentExtraW4Withholding).toBe(75);
  });

  it("the original approved baseline is kept", () => {
    const p = prepareAnnualSetupApproval({
      record: { id: "setup-fixture", target_year: YEAR, status: "active", revision: 2, active_revision: 1, draft_inputs: JSON.parse(JSON.stringify(revised)), first_approved_at: "2026-12-21T17:09:14Z" },
      reviewedRevision: 2, draft: revised, staged: april.staged, baseline: { version: 1, targetYear: YEAR },
      savedStreams: december.streams, today: APRIL_15, idFactory: () => "next-id", activationAvailable: true,
    });
    expect(p.blockers).toEqual([]);
    expect(p.request).toMatchObject({ _expected_revision: 2, _baseline: null });
  });
});
