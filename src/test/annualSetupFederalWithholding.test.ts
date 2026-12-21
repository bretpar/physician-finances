/**
 * Annual Setup page 2: federal withholding is a normal amount plus the
 * Form W-4 Step 4(c) additional amount, added once. Page 5 "Apply
 * Recommendation" writes the additional amount; approval stages the total on
 * the schedule and the Step 4(c) election for the plan's year.
 */
import { describe, expect, it, vi } from "vitest";
import {
  applyRepresentativePaycheck, normalizeAnnualSetupDraft, prefillAnnualSetupDraft, rebaseDraftAfterActivation, resolveSetupPaycheck, stageAnnualSetup,
  type SetupCompany, type SetupSource,
} from "@/lib/annualSetup";
import { applySetupW4Recommendation, setSetupSourceAction, updateSetupSource } from "@/lib/annualSetupEdits";
import { applyActivationPlanToCompanies, applyActivationPlanToPlanner } from "@/lib/annualSetupPlannerTransfer";
import { ANNUAL_ELECTIONS_KEY, companyForTaxYear } from "@/lib/companyYearElections";

const YEAR = 2027;
const company = (over: Partial<SetupCompany> = {}): SetupCompany => ({
  id: "optum", name: "Optum", companyType: "w2", payFrequency: "biweekly", currentExtraW4Withholding: 75, advancedFieldVisibility: {}, ...over,
} as SetupCompany);
const stream = (over: Record<string, unknown> = {}): any => ({
  id: "sO", user_id: "u", organization_id: null, source_id: "optum", company: "Optum", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 2000, taxes_withheld: 228, federal_withholding: 75, state_withholding: 0, ss_withholding: 124, medicare_withholding: 29,
  retirement_401k: 0, employer_retirement_contribution: 0, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "", ...over,
});
const paycheck = (over: Record<string, unknown> = {}): any => ({
  id: "p1", income_date: "2026-12-04", paycheck_amount: 2000, federal_withholding: 75, state_withholding: 0,
  ss_withholding: 124, medicare_withholding: 29, retirement_401k: 0, employer_retirement_contribution: 0,
  pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0, is_actual: true, status: "received", source_bucket: "personal",
  source_id: "optum", company: "Optum", needs_review: false, notes: "", ...over,
});
const draftFor = (s: any, c: SetupCompany) => prefillAnnualSetupDraft({ targetYear: YEAR, streams: [s], companies: [c] });
const source = (s: any = stream(), c: SetupCompany = company()): SetupSource => draftFor(s, c).sources.find((x) => x.key === "sO")!;

describe("Optum-style: $0 normal withholding with a carried-forward $75 Step 4(c)", () => {
  it("carries the employer's election forward and keeps normal withholding at $0", () => {
    const s = source();
    expect(s.step4cExtra).toBe(75);
    expect(s.fields.federal).toEqual({ mode: "copied", amount: 0 });
    expect(resolveSetupPaycheck(s, YEAR)).toMatchObject({ federalNormal: 0, federalAdditional: 75, federal: 75 });
  });

  it("copying the recorded paycheck separates the $75 and never counts it twice", () => {
    const recorded = paycheck();
    const copied = applyRepresentativePaycheck(source(), recorded, [recorded], 75)!.source;
    expect(copied.fields.federal).toEqual({ mode: "copied", amount: 0 });
    expect(copied.step4cExtra).toBe(75);
    expect(resolveSetupPaycheck(copied, YEAR).federal).toBe(75);
    // The recorded paycheck itself is untouched.
    expect(recorded.federal_withholding).toBe(75);
  });

  it("an intentional $0 stays $0 and is not replaced by an estimate", () => {
    const s: SetupSource = { ...source(), fields: { ...source().fields, federal: { mode: "entered", amount: 0 } } };
    expect(resolveSetupPaycheck(s, YEAR)).toMatchObject({ federalNormal: 0, federal: 75, federalProvenance: "entered" });
  });

  it("the election for the plan's year is the one carried forward", () => {
    const c = company({ currentExtraW4Withholding: 40, advancedFieldVisibility: { [ANNUAL_ELECTIONS_KEY]: { [YEAR]: { effectiveFrom: `${YEAR}-01-01`, extraW4: 75 } } } });
    expect(source(stream({ federal_withholding: 75 }), c).step4cExtra).toBe(75);
    // A 2026 paycheck is split by the 2026 election ($40); the plan then adds the 2027 election once.
    const recorded = paycheck({ federal_withholding: 240 });
    const copied = applyRepresentativePaycheck(source(stream(), c), recorded, [recorded], Number(companyForTaxYear(c, 2026).currentExtraW4Withholding))!.source;
    expect(resolveSetupPaycheck(copied, YEAR)).toMatchObject({ federalNormal: 200, federalAdditional: 75, federal: 275 });
  });

  it("no election: additional is blank ($0) and the recorded amount is all normal", () => {
    const c = company({ currentExtraW4Withholding: 0 });
    const s = source(stream({ federal_withholding: 180 }), c);
    expect(resolveSetupPaycheck(s, YEAR)).toMatchObject({ federalNormal: 180, federalAdditional: 0, federal: 180 });
  });
});

describe("a paycheck carrying both withholding amounts", () => {
  const both = () => source(stream({ paycheck_amount: 6000, federal_withholding: 875 }), company({ currentExtraW4Withholding: 125 }));

  it("splits $875 into $750 normal and $125 additional, total unchanged", () => {
    const recorded = paycheck({ paycheck_amount: 6000, federal_withholding: 875, ss_withholding: 372, medicare_withholding: 87 });
    const copied = applyRepresentativePaycheck(both(), recorded, [recorded], 125)!.source;
    expect(resolveSetupPaycheck(copied, YEAR)).toMatchObject({ federalNormal: 750, federalAdditional: 125, federal: 875 });
  });

  it("a Form W-4 estimate replaces only the normal amount", () => {
    const entered = resolveSetupPaycheck(both(), YEAR);
    const auto = resolveSetupPaycheck({ ...both(), fields: { ...both().fields, federal: { mode: "auto", amount: 0 } } }, YEAR);
    expect(entered.federal).toBe(875);
    expect(auto.federalAdditional).toBe(125);
    expect(auto.federal).toBeCloseTo(auto.federalNormal + 125, 2);
  });

  it("a draft saved before the split keeps its total", () => {
    const fresh = draftFor(stream({ paycheck_amount: 6000, federal_withholding: 875 }), company({ currentExtraW4Withholding: 125 }));
    const legacy = JSON.parse(JSON.stringify(fresh));
    delete legacy.sources[0].federalSplit;
    legacy.sources[0].fields.federal = { mode: "entered", amount: 875 };
    const loaded = normalizeAnnualSetupDraft(legacy, fresh);
    expect(resolveSetupPaycheck(loaded.sources[0], YEAR)).toMatchObject({ federalNormal: 750, federalAdditional: 125, federal: 875 });
    // Loading again does not take the amount out a second time.
    expect(resolveSetupPaycheck(normalizeAnnualSetupDraft(JSON.parse(JSON.stringify(loaded)), fresh).sources[0], YEAR).federal).toBe(875);
  });
});

describe("Apply Recommendation and approval", () => {
  const s = stream({ paycheck_amount: 6000, federal_withholding: 875 });
  const c = company({ currentExtraW4Withholding: 125 });

  it("updates only the additional withholding and recalculates the paycheck", () => {
    const applied = applySetupW4Recommendation(draftFor(s, c), "sO", 200);
    const src = applied.sources[0];
    expect(src.action).toBe("modify");
    expect(src.step4cExtra).toBe(200);
    expect(resolveSetupPaycheck(src, YEAR)).toMatchObject({ federalNormal: 750, federalAdditional: 200, federal: 950 });
  });

  it("approval stages the total on future paychecks and the Step 4(c) election for the plan's year", () => {
    const applied = applySetupW4Recommendation(draftFor(s, c), "sO", 200);
    const staged = stageAnnualSetup(applied, { streams: [s], bonuses: [], companies: [c], today: "2026-12-18" });
    expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
    const next = staged.plan.new_streams[0];
    expect((next.fields as any).federal_withholding).toBe(950);
    // The saved schedule is ended, not rewritten.
    expect(s.federal_withholding).toBe(875);
    const meta = staged.plan.company_meta.find((m) => m.id === "optum")!;
    // Approved before the plan's year: saved as that year's election, the running year keeps $125.
    expect(meta.current_extra_w4_withholding).toBeUndefined();
    expect((meta.patch[ANNUAL_ELECTIONS_KEY] as any)[String(YEAR)].extraW4).toBe(200);
  });

  it("leaves a draft alone for an unknown or non-W-2 source", () => {
    const d = setSetupSourceAction(draftFor(s, c), "sO", "modify");
    expect(applySetupW4Recommendation(d, "missing", 50)).toBe(d);
    const biz = updateSetupSource(d, "sO", { incomeType: "1099" });
    expect(applySetupW4Recommendation(biz, "sO", 50)).toBe(biz);
  });
});

describe("approving Optum's 2027 plan in December 2026", () => {
  const DECEMBER = "2026-12-21";
  // The 2026 schedule withholds nothing; the employer's Step 4(c) election is $75.
  const saved = stream({ federal_withholding: 0, taxes_withheld: 153 });
  const optum = { ...company(), expectedFederalWithholdingPerPaycheck: null } as any;
  const prefill = () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 21, 12));
    try { return prefillAnnualSetupDraft({ targetYear: YEAR, streams: [saved], companies: [optum] }); } finally { vi.useRealTimers(); }
  };
  const approve = (d: ReturnType<typeof prefill>, streams: any[], companies: any[]) => {
    const staged = stageAnnualSetup(d, { streams: structuredClone(streams), bonuses: [], companies, today: DECEMBER });
    expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
    return {
      staged,
      streams: applyActivationPlanToPlanner(staged.plan, { streams: structuredClone(streams), bonuses: [] }).streams as any[],
      companies: applyActivationPlanToCompanies(staged.plan, companies) as any[],
    };
  };
  const draft = prefill();
  const first = approve(draft, [saved], [optum]);

  it("starts the $75 total on 2027 paychecks and leaves the 2026 schedule as it was", () => {
    expect(resolveSetupPaycheck(draft.sources[0], YEAR)).toMatchObject({ federalNormal: 0, federalAdditional: 75, federal: 75 });
    expect(first.streams).toHaveLength(2);
    const [old, next] = [first.streams.find((s) => s.id === "sO"), first.streams.find((s) => s.id !== "sO")];
    expect(old.federal_withholding).toBe(0);
    // The 2026 schedule stops before the first 2027 pay date, which the new schedule takes over.
    expect(next.start_date).toBe("2027-01-08");
    expect(old.end_date < next.start_date).toBe(true);
    expect(next.federal_withholding).toBe(75);
  });

  it("saves both amounts as the 2027 election; current-year settings are untouched", () => {
    const meta = first.staged.plan.company_meta.find((m) => m.id === "optum")!;
    expect(meta.current_extra_w4_withholding).toBeUndefined();
    expect((meta.patch[ANNUAL_ELECTIONS_KEY] as any)[String(YEAR)]).toMatchObject({ extraW4: 75, federalNormal: 0 });
    const approved = first.companies[0];
    expect(approved.currentExtraW4Withholding).toBe(75);
    expect(approved.expectedFederalWithholdingPerPaycheck).toBeNull();
    expect(companyForTaxYear(approved, 2026).expectedFederalWithholdingPerPaycheck).toBeNull();
  });

  it("Taxes → W-4 reads the approved election for 2027 and carries it into 2028, whatever 2026 is later set to", () => {
    const later = { ...first.companies[0], currentExtraW4Withholding: 20 };
    for (const y of [2027, 2028]) {
      expect(companyForTaxYear(later, y)).toMatchObject({ currentExtraW4Withholding: 75, expectedFederalWithholdingPerPaycheck: 75 });
    }
    expect(companyForTaxYear(later, 2026).currentExtraW4Withholding).toBe(20);
    // A 2028 plan starts from the approved election.
    const next = prefillAnnualSetupDraft({ targetYear: 2028, streams: first.streams, companies: first.companies });
    expect(next.sources.find((s) => s.streamId && s.streamId !== "sO")!.step4cExtra).toBe(75);
  });

  it("reapproval changes the planned 2027 paychecks in place: no duplicate schedule, 2026 untouched", () => {
    const rebased = rebaseDraftAfterActivation(draft, first.staged);
    const key = rebased.sources.find((s) => s.companyId === "optum" && s.action === "unchanged")!.key;
    const second = approve(applySetupW4Recommendation(rebased, key, 120), first.streams, first.companies);
    expect(second.staged.plan.new_streams).toEqual([]);
    expect(second.streams).toHaveLength(2);
    expect(second.streams.find((s) => s.id === "sO").federal_withholding).toBe(0);
    expect(second.streams.find((s) => s.id !== "sO").federal_withholding).toBe(120);
    expect(companyForTaxYear(second.companies[0], YEAR)).toMatchObject({ currentExtraW4Withholding: 120, expectedFederalWithholdingPerPaycheck: 120 });
    expect(second.companies[0].currentExtraW4Withholding).toBe(75);
  });
});
