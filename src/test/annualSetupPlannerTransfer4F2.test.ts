/**
 * Phase 4F.2: the approved plan as it lands in the Income Planner. One
 * existing employer with a January 2027 pay change, one newly added source.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
} from "@/hooks/useProjectedIncome";
import { prefillAnnualSetupDraft, rebaseDraftAfterActivation, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany } from "@/lib/annualSetup";
import { addSetupIncomeSource, updateSetupSource } from "@/lib/annualSetupEdits";
import { prepareAnnualSetupApproval } from "@/lib/annualSetupApproval";
import { applyActivationPlanToPlanner, plannerTransferDuplicates, plannerTransferMismatches } from "@/lib/annualSetupPlannerTransfer";
import { readPayrollDetail } from "@/lib/payrollDetail";
import { readRetirementFunding, withRetirementFunding } from "@/lib/paymentCashTreatment";

const companies: SetupCompany[] = [{ id: "cA", name: "Hospital A", companyType: "w2", payFrequency: "biweekly" }];
const hospital: any = {
  id: "sA", user_id: "u", organization_id: null, source_id: "cA", company: "Hospital A", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 20000, taxes_withheld: 6530, federal_withholding: 5000, state_withholding: 0, ss_withholding: 1240, medicare_withholding: 290,
  retirement_401k: 900, employer_retirement_contribution: 500, pre_tax_deductions: 150, healthcare_deduction: 200, hsa_contribution: 100,
  additional_tax_reserve: 0, forecast_expense_per_period: 0,
  notes: withRetirementFunding('Main job\n[paycheckmd-detail:{"dental":30,"ret":{"traditional_401k":600,"roth_401k":300}}]', { ee: "deducted", er: "addition" }),
};
const savedBonus: any = { id: "b0", stream_id: "sA", user_id: "u", organization_id: null, name: "Retention", amount: 5000, taxes_withheld: 1100, frequency: "one-time", scheduled_date: "2026-06-12", created_at: "", updated_at: "" };

function buildDraft(): { draft: AnnualSetupDraft; locumsKey: string } {
  let draft = prefillAnnualSetupDraft({ targetYear: 2027, streams: [hospital], companies, taxSettings: { filingStatus: "single" } });
  // Existing employer: a raise from January 1, 2027, and a bonus in March.
  draft = updateSetupSource(draft, draft.sources[0].key, (s) => ({
    ...s, action: "modify" as const, effectiveDate: "2027-01-01", grossPerPaycheck: 22000,
    bonuses: [{ id: "b1", name: "Quality bonus", amount: 8000, date: "2027-03-19", taxesWithheld: 1760 }],
  }));
  // New source: 1099 work paid monthly, with a tax reserve and planned expenses.
  const locums = addSetupIncomeSource(draft, { newCompany: { name: "Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" } });
  draft = updateSetupSource(locums.draft, locums.key, (s) => ({
    ...s, payFrequency: "monthly", effectiveDate: "2027-02-15", grossPerPaycheck: 4000,
    fields: { ...s.fields, taxReserve: 1200, expensePerPeriod: 300, retirement: 500 },
  }));
  return { draft, locumsKey: locums.key };
}
const saved = () => ({ streams: [structuredClone(hospital)], bonuses: [structuredClone(savedBonus)] });
const stage = (draft: AnnualSetupDraft, s = saved()) => stageAnnualSetup(draft, { ...s, companies });
const paychecksOf = (streams: any[], bonuses: any[], year: number, sc: any[] = companies as any[]) =>
  generateYearScopedProjectedPaychecks(
    streams, bonuses, [], [], [], [], employerRetirementReducesByStream(streams, sc), null, undefined,
    fsaConfigsByStream(streams, sc), year, healthcarePretaxByStream(streams, sc), sc,
  );
const amounts = (list: any[]) => list.map((p) => [p.streamId, p.type, p.date, p.grossAmount, p.taxesWithheld, p.federalWithholding, p.retirement401k, p.employerRetirementContribution, p.preTaxDeductions, p.healthcareDeduction, p.hsaContribution, p.netAmount]);

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 18, 12)); });
afterAll(() => { vi.useRealTimers(); });

describe("Phase 4F.2: approved plan transfer into the Income Planner", () => {
  const { draft, locumsKey } = buildDraft();
  const staged = stage(draft);
  const applied = applyActivationPlanToPlanner(staged.plan, saved());
  const successor = applied.streams.find((s) => s.id === staged.streamIdBySource[draft.sources[0].key])!;
  const locums = applied.streams.find((s) => s.id === staged.streamIdBySource[locumsKey])!;
  const old = applied.streams.find((s) => s.id === "sA")!;

  it("puts exactly the reviewed plan in the Planner", () => {
    expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
    expect(plannerTransferMismatches(staged, applied)).toEqual([]);
    expect(applied).toMatchObject({ endedStreams: 1, updatedStreams: 0, createdStreams: 2, createdBonuses: 1 });
  });

  it("existing employer: the raise starts with the first 2027 paycheck and 2026 is untouched", () => {
    expect(old.end_date).toBe("2027-01-07");
    expect({ ...old, end_date: null }).toEqual(hospital);
    expect(successor.start_date).toBe("2027-01-08");
    expect(successor.paycheck_amount).toBe(22000);
    expect(successor.source_id).toBe("cA");
    // Every 2026 paycheck reads as it did before approval.
    const before = paychecksOf([hospital], [savedBonus], 2026);
    const after = paychecksOf(applied.streams, applied.bonuses, 2026);
    expect(before.length).toBeGreaterThan(20);
    expect(amounts(after)).toEqual(amounts(before));
    // 2027: one paycheck per pay date, all on the new schedule at the new pay.
    const next = paychecksOf(applied.streams, applied.bonuses, 2027, staged.companies as any[]).filter((p: any) => p.type === "paycheck" && (p.streamId === "sA" || p.streamId === successor.id));
    const regular = next.filter((p: any) => p.streamId === successor.id && p.grossAmount === 22000);
    expect(next).toHaveLength(regular.length);
    expect(regular).toHaveLength(26);
    expect(new Set(regular.map((p: any) => p.date)).size).toBe(26);
    expect(regular[0].date).toBe("2027-01-08");
  });

  it("existing employer: retirement classification, funding methods, benefits and deductions carry over", () => {
    const detail = readPayrollDetail(successor.notes);
    expect(successor.retirement_401k).toBe(900);
    expect(detail.ret).toEqual({ traditional_401k: 600, roth_401k: 300 });
    expect(readRetirementFunding(successor.notes)).toEqual({ ee: "deducted", er: "addition" });
    expect(successor.employer_retirement_contribution).toBe(500);
    expect(detail.dental).toBe(30);
    expect(successor).toMatchObject({ healthcare_deduction: 200, hsa_contribution: 100, pre_tax_deductions: 150 });
    expect(successor.notes.startsWith("Main job")).toBe(true);
    expect(successor.federal_withholding).toBeGreaterThan(0);
    expect(successor.taxes_withheld).toBeCloseTo(successor.federal_withholding + successor.ss_withholding + successor.medicare_withholding, 2);
  });

  it("new source: its schedule arrives once with its pay, tax reserve and expenses", () => {
    expect(locums).toMatchObject({
      company: "Locums LLC", company_type: "1099", start_date: "2027-02-15", pay_frequency: "monthly", paycheck_amount: 4000,
      additional_tax_reserve: 1200, forecast_expense_per_period: 300, retirement_401k: 500, end_date: null,
    });
    expect(staged.plan.new_companies.map((c) => c.name)).toEqual(["Locums LLC"]);
    expect(locums.source_id).toBe(staged.plan.new_companies[0].id);
    expect(paychecksOf(applied.streams, applied.bonuses, 2026).some((p: any) => p.streamId === locums.id)).toBe(false);
  });

  it("applying the same plan again adds no schedule and no bonus", () => {
    const again = applyActivationPlanToPlanner(staged.plan, applied);
    expect(again).toMatchObject({ endedStreams: 0, createdStreams: 0, createdBonuses: 0 });
    expect(again.streams).toHaveLength(3);
    expect(again.bonuses.map((b) => b.id)).toEqual(["b0", "b1"]);
    // The rebased draft continues everything unchanged: a later approval transfers nothing.
    const rebased = rebaseDraftAfterActivation(draft, staged, () => "later");
    const restaged = stageAnnualSetup(rebased, { streams: applied.streams, bonuses: applied.bonuses, companies: staged.companies });
    expect(restaged.plan).toMatchObject({ end_streams: [], update_streams: [], new_streams: [], new_bonuses: [] });
  });

  it("blocks a schedule or bonus that is already in the Planner under another id", () => {
    const twin = { ...locums, id: "other-id" };
    expect(plannerTransferDuplicates(staged.plan, { streams: [hospital, twin], bonuses: [] }).map((d) => d.code)).toEqual(["duplicate_schedule"]);
    const sameBonus = { ...savedBonus, id: "b9", stream_id: successor.id, name: "quality bonus ", amount: 8000, scheduled_date: "2027-03-19" };
    expect(plannerTransferDuplicates(staged.plan, { streams: [hospital], bonuses: [sameBonus] }).map((d) => d.code)).toEqual(["duplicate_bonus"]);
    expect(plannerTransferDuplicates(staged.plan, saved())).toEqual([]);
  });

  it("approval preparation reports the transfer, refuses duplicates, and stays switched off", () => {
    const record = { id: "setup-0001", target_year: 2027, status: "draft" as const, revision: 2, draft_inputs: JSON.parse(JSON.stringify(draft)) };
    const base = { record, reviewedRevision: 2, draft, staged, baseline: { version: 1 }, today: "2026-12-18" };
    const ok = prepareAnnualSetupApproval({ ...base, savedStreams: saved().streams, savedBonuses: saved().bonuses });
    expect(ok.blockers).toEqual([]);
    expect(ok.transfer).toEqual({ endedStreams: 1, updatedStreams: 0, createdStreams: 2, createdBonuses: 1 });
    expect(ok.canActivate).toBe(false);
    const dup = prepareAnnualSetupApproval({ ...base, savedStreams: [hospital, { ...locums, id: "other-id" }], savedBonuses: [] });
    expect(dup.blockers.map((b) => b.code)).toContain("duplicate");
    expect(dup.request).toBeNull();
  });
});
