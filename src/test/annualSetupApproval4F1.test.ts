/**
 * Phase 4F.1: approval preparation safeguards. Pure checks plus the gate that
 * keeps activation off until its database change is in place.
 */
import { describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a), from: vi.fn() } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u" } }) }));
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => null }));

import { prefillAnnualSetupDraft, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany } from "@/lib/annualSetup";
import { addSetupIncomeSource, updateSetupSource } from "@/lib/annualSetupEdits";
import {
  activationKeyFor, describeActivationFailure, prepareAnnualSetupApproval, type ApprovalSetupRecord,
} from "@/lib/annualSetupApproval";
import { submitAnnualSetupActivation } from "@/hooks/useAnnualSetup";

const TODAY = "2026-12-18";
const companies: SetupCompany[] = [{ id: "cA", name: "Hospital A", companyType: "w2", payFrequency: "biweekly" }];
const hospital: any = {
  id: "sA", user_id: "u", organization_id: null, source_id: "cA", company: "Hospital A", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 20000, taxes_withheld: 6530, federal_withholding: 5000, state_withholding: 0, ss_withholding: 1240, medicare_withholding: 290,
  retirement_401k: 900, employer_retirement_contribution: 500, pre_tax_deductions: 0, healthcare_deduction: 200, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
};
const baseline = { version: 1, targetYear: 2027 };

function base(): AnnualSetupDraft {
  const draft = prefillAnnualSetupDraft({ targetYear: 2027, streams: [hospital], companies, taxSettings: { filingStatus: "single" } });
  const locums = addSetupIncomeSource(draft, { newCompany: { name: "Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" } });
  return updateSetupSource(locums.draft, locums.key, (s) => ({ ...s, payFrequency: "monthly", effectiveDate: "2027-01-15", grossPerPaycheck: 4000 }));
}
const raise = (draft: AnnualSetupDraft, effectiveDate: string) =>
  updateSetupSource(draft, draft.sources[0].key, (s) => ({ ...s, action: "modify" as const, effectiveDate, grossPerPaycheck: 21000 }));
const stage = (draft: AnnualSetupDraft, lastRecordedDateByStream?: Record<string, string>) =>
  stageAnnualSetup(draft, { streams: [structuredClone(hospital)], bonuses: [], companies, lastRecordedDateByStream, today: TODAY });
/** The saved copy as the database returns it. */
const saved = (draft: AnnualSetupDraft, over: Partial<ApprovalSetupRecord> = {}): ApprovalSetupRecord => ({
  id: "setup-0001", target_year: 2027, status: "draft", revision: 4, draft_inputs: JSON.parse(JSON.stringify(draft)), ...over,
});
const prepare = (draft: AnnualSetupDraft, over: Partial<Parameters<typeof prepareAnnualSetupApproval>[0]> = {}) =>
  prepareAnnualSetupApproval({
    record: saved(draft), reviewedRevision: 4, draft, staged: stage(draft), baseline, savedStreams: [hospital], today: TODAY,
    idFactory: () => "next-id", ...over,
  });
const codes = (p: { blockers: Array<{ code: string }> }) => p.blockers.map((b) => b.code);

describe("Phase 4F.1: valid approval preparation", () => {
  it("builds one activation request for the saved revision and leaves the draft untouched", () => {
    const draft = raise(base(), "2027-01-01");
    const before = structuredClone(draft);
    const p = prepare(draft);
    expect(p.blockers).toEqual([]);
    expect(p.ready).toBe(true);
    expect(p.request).toMatchObject({ _setup_id: "setup-0001", _expected_revision: 4, _activation_key: "afs-setup-0001-r4", _baseline: baseline });
    // The 2026 schedule keeps every 2026 paycheck: it ends the day before the first 2027 pay date.
    expect(p.request!._plan.end_streams).toEqual([{ id: "sA", end_date: "2027-01-07" }]);
    expect(p.request!._plan.new_streams.every((s) => String(s.fields.start_date) >= "2027-01-01")).toBe(true);
    // Once applied, changed sources continue unchanged, so approving again adds nothing.
    expect(p.request!._next_draft.sources.every((s) => s.action === "unchanged")).toBe(true);
    expect(p.request!._next_draft.newCompanies).toEqual([]);
    expect(draft).toEqual(before);
  });

  it("uses the same key for a repeat of the same revision and a new key after the draft changes", () => {
    const draft = base();
    expect(prepare(draft).request!._activation_key).toBe(prepare(draft).request!._activation_key);
    expect(activationKeyFor("setup-0001", 5)).not.toBe(prepare(draft).request!._activation_key);
  });

  it("stays off and never calls the activation function while the activation database change is not in place", async () => {
    const p = prepare(raise(base(), "2027-01-01"));
    expect(p.ready).toBe(true);
    expect(p.canActivate).toBe(false);
    expect(p.pending.map((r) => r.code)).toEqual(["not_available"]);
    const result = await submitAnnualSetupActivation(p);
    expect(result.ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a plan that would write employer elections onto the company before its year begins", () => {
    // Staging never writes who works a job onto the employer itself; this guards a plan built another way.
    const raised = raise(base(), "2027-01-01");
    const draft = updateSetupSource(raised, raised.sources[0].key, (s) => ({ ...s, taxpayer: "spouse" as const }));
    const staged = stageAnnualSetup(draft, { streams: [structuredClone(hospital)], bonuses: [], companies, today: "2027-01-02" });
    expect(staged.plan.company_meta.some((m) => m.employee_role != null)).toBe(false);
    staged.plan.company_meta[0].employee_role = "spouse";
    expect(codes(prepare(draft, { staged }))).toEqual(["earlier_year_change"]);
  });

  it("never replaces the first approved baseline", () => {
    const draft = base();
    const record = saved(draft, { status: "active", revision: 4, active_revision: 3, first_approved_at: "2026-12-20T00:00:00Z" });
    const p = prepare(draft, { record, baseline: { version: 1, targetYear: 2027, changed: true } });
    expect(p.ready).toBe(true);
    expect(p.baselinePreserved).toBe(true);
    expect(p.request!._baseline).toBeNull();
  });
});

describe("Phase 4F.1: stale or blocked approval", () => {
  it("refuses a plan reviewed against an older saved revision", () => {
    const draft = base();
    const p = prepare(draft, { record: saved(draft, { revision: 5 }) });
    expect(codes(p)).toEqual(["stale_revision"]);
    expect(p.ready).toBe(false);
    expect(p.request).toBeNull();
  });

  it("refuses changes on screen that were not saved, and a setup that was never saved", () => {
    const draft = base();
    expect(codes(prepare(raise(draft, "2027-01-01"), { record: saved(draft) }))).toEqual(["unsaved_changes"]);
    expect(codes(prepare(draft, { record: null }))).toEqual(["not_saved"]);
  });

  it("refuses a plan with a blocking issue", () => {
    const draft = updateSetupSource(base(), base().sources[1].key, (s) => s);
    const broken = { ...draft, sources: draft.sources.map((s, i) => (i === 1 ? { ...s, grossPerPaycheck: 0, annualGross: 0 } : s)) } as AnnualSetupDraft;
    const p = prepare(broken);
    expect(codes(p)).toContain("blocking_issue");
    expect(p.request).toBeNull();
  });

  it("refuses a 2027 plan that would change 2026 paychecks", () => {
    const draft = raise(base(), "2026-12-20");
    const p = prepare(draft);
    expect(codes(p)).toContain("earlier_year_change");
    expect(p.blockers.find((b) => b.code === "earlier_year_change")!.message).toContain("2026");
    expect(p.request).toBeNull();
  });

  it("refuses to end a schedule before a paycheck that is already recorded", () => {
    const draft = raise(base(), "2027-01-01");
    // Staged before the January 8 paycheck was recorded; the fresh read knows about it.
    const p = prepare(draft, { lastRecordedDateByStream: { sA: "2027-01-08" } });
    expect(codes(p)).toEqual(["recorded_paycheck"]);
  });

  it("refuses a second approval of a plan that has not changed", () => {
    const draft = base();
    const record = saved(draft, { status: "active", revision: 4, active_revision: 4, first_approved_at: "2026-12-20T00:00:00Z" });
    const p = prepare(draft, { record });
    expect(p.alreadyApplied).toBe(true);
    expect(codes(p)).toContain("nothing_to_approve");
    expect(p.request).toBeNull();
  });

  it("refuses when no summary exists to keep as the first baseline", () => {
    expect(codes(prepare(base(), { baseline: null }))).toEqual(["summary_unavailable"]);
  });

  it("explains each failure and whether trying again is safe", () => {
    expect(describeActivationFailure({ code: "P0001", message: "This setup changed in another window. Reload it and review the plan again." }))
      .toMatchObject({ code: "stale", retryable: false, reload: true });
    expect(describeActivationFailure({ code: "PGRST202", message: "Could not find the function public.activate_annual_financial_setup" }))
      .toMatchObject({ code: "not_available", retryable: false });
    expect(describeActivationFailure(new TypeError("Failed to fetch"))).toMatchObject({ code: "connection", retryable: true });
    const rejected = describeActivationFailure({ code: "P0001", message: "A paycheck from Hospital A was already recorded after 2027-01-07. Choose a later date." });
    expect(rejected.code).toBe("rejected");
    expect(rejected.message).toContain("Nothing was changed.");
    expect(describeActivationFailure(null)).toMatchObject({ code: "unknown" });
  });
});
