import { describe, expect, it } from "vitest";
import { activationScopeBlockers } from "@/lib/annualSetupApproval";
import { plannerTransferDuplicates } from "@/lib/annualSetupPlannerTransfer";
import type { ActivationPlan } from "@/lib/annualSetup";

/** The app-side copies of the rules pending migration 0012 enforces in the database. */
const plan = (p: Partial<ActivationPlan>): ActivationPlan => ({
  new_companies: [], end_streams: [], update_streams: [], new_streams: [], new_bonuses: [], company_meta: [], prior_year_tax_input: null, ...p,
});
const hospital = { id: "s1", company: "Hospital A", source_id: "c1", start_date: "2026-01-09", end_date: null, pay_frequency: "biweekly", custom_interval_days: null, ui_income_subtype: "w2_user", is_active: true };
const successor = (start: string) => ({ id: "s2", source_id: "c1", fields: { company: "Hospital A", pay_frequency: "biweekly", ui_income_subtype: "w2_user", start_date: start, end_date: null } });

describe("Annual Setup: rules shared with pending migration 0012", () => {
  it("a successor may not run alongside the schedule it replaces", () => {
    const overlapping = plannerTransferDuplicates(plan({ new_streams: [successor("2027-01-08")] }), { streams: [hospital] as any });
    expect(overlapping.map((d) => d.code)).toEqual(["overlapping_schedule"]);
    const ended = plannerTransferDuplicates(plan({ end_streams: [{ id: "s1", end_date: "2027-01-07" }], new_streams: [successor("2027-01-08")] }), { streams: [hospital] as any });
    expect(ended).toEqual([]);
  });

  it("a one-time payment and another pay frequency for the same company are not overlaps", () => {
    const oneTime = { ...successor("2027-03-01"), fields: { ...successor("2027-03-01").fields, pay_frequency: "single" } };
    const monthly = { ...successor("2027-01-15"), id: "s3", fields: { ...successor("2027-01-15").fields, pay_frequency: "monthly" } };
    expect(plannerTransferDuplicates(plan({ new_streams: [oneTime, monthly] }), { streams: [hospital] as any })).toEqual([]);
  });

  it("a 2027 plan may not start pay after 2027 or reopen a schedule that ended in 2026", () => {
    const saved = [{ id: "s1", company: "Hospital A", start_date: "2026-01-09", end_date: "2026-06-30" }];
    const late = activationScopeBlockers({ targetYear: 2027, savedStreams: saved, plan: plan({
      new_streams: [successor("2028-01-05")],
      new_bonuses: [{ id: "b1", stream_id: "s1", name: "Bonus", amount: 1, scheduled_date: "2028-02-01" }],
      end_streams: [{ id: "s1", end_date: "2027-03-31" }],
    }) });
    expect(late.map((b) => b.code)).toEqual(["earlier_year_change", "earlier_year_change", "earlier_year_change"]);
    const inYear = activationScopeBlockers({ targetYear: 2027, savedStreams: [{ ...saved[0], end_date: null }], plan: plan({
      new_streams: [successor("2027-01-08")], end_streams: [{ id: "s1", end_date: "2027-01-07" }],
    }) });
    expect(inYear).toEqual([]);
  });
});
