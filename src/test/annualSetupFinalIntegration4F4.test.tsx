/**
 * Phase 4F.4: final Annual Financial Setup integration.
 *  - the daily conversion job attributes a paycheck by its own date;
 *  - the Approve request runs once, only when activation is available and
 *    every safeguard passes, and refreshes Planner, tax and setup data.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/** A stand-in for the setup record and the activation function's own duplicate protection. */
const db = vi.hoisted(() => ({ record: null as any, readError: null as any, rpcCalls: [] as any[], applied: 0, hold: null as null | Promise<void> }));
vi.mock("@/integrations/supabase/client", () => {
  const chain = (result: () => any) => {
    const q: any = { select: () => q, eq: () => q, is: () => q, order: () => q, limit: () => Promise.resolve(result()), maybeSingle: () => Promise.resolve(result()) };
    return q;
  };
  return {
    supabase: {
      from: (table: string) => table === "annual_financial_setups"
        ? chain(() => (db.readError ? { data: null, error: db.readError } : { data: db.record, error: null }))
        : chain(() => ({ data: [], error: null })),
      rpc: async (name: string, request: any) => {
        db.rpcCalls.push({ name, request });
        if (db.hold) await db.hold;
        const r = db.record;
        if (r.activation_key === request._activation_key && r.activation_result) return { data: { ...r.activation_result, retried: true }, error: null };
        if (r.revision !== request._expected_revision) return { data: null, error: { code: "P0001", message: "This setup changed in another window. Reload it and review the plan again." } };
        db.applied += 1;
        const result = { activation_key: request._activation_key, created_streams: request._plan.new_streams.length };
        db.record = {
          ...r, status: "active", draft_inputs: JSON.parse(JSON.stringify(request._next_draft)), revision: r.revision + 1, active_revision: r.revision + 1,
          activation_key: request._activation_key, activation_result: result, first_approved_at: r.first_approved_at ?? "2026-12-18T21:00:00Z",
        };
        return { data: result, error: null };
      },
    },
  };
});
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u" } }) }));
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => null }));

import { normalizeAnnualSetupDraft, prefillAnnualSetupDraft, reconcileDraftWithSchedules, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany } from "@/lib/annualSetup";
import { addSetupIncomeSource, updateSetupSource } from "@/lib/annualSetupEdits";
import { prepareAnnualSetupApproval, stableJson } from "@/lib/annualSetupApproval";
import { applyActivationPlanToCompanies, applyActivationPlanToPlanner } from "@/lib/annualSetupPlannerTransfer";
import { ANNUAL_SETUP_APPROVAL_REFRESH_KEYS, submitAnnualSetupActivation, useApproveAnnualSetup, usePrepareAnnualSetupApproval } from "@/hooks/useAnnualSetup";
import { applyPayrollTax, payrollIdentityForYear, resolveOccurrence } from "../../supabase/functions/planner-convert-daily/calc";

const companies: SetupCompany[] = [{ id: "cA", name: "Hospital A", companyType: "w2", payFrequency: "biweekly" }];
const hospital: any = {
  id: "sA", user_id: "u", organization_id: null, source_id: "cA", company: "Hospital A", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 20000, taxes_withheld: 6530, federal_withholding: 5000, state_withholding: 0, ss_withholding: 1240, medicare_withholding: 290,
  retirement_401k: 900, employer_retirement_contribution: 500, pre_tax_deductions: 0, healthcare_deduction: 200, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
};

describe("Phase 4F.4: daily conversion uses the paycheck's own date", () => {
  // Approved in December: the spouse takes over this job from January 1, 2027.
  const company = { id: "cA", name: "Hospital A", employee_role: "primary", advanced_field_visibility: { annual_elections: { "2027": { effectiveFrom: "2027-01-01", employeeRole: "spouse" } } } };
  const streams = [hospital];

  it("records a December 31, 2026 paycheck converted in January 2027 under December's taxpayer and year-to-date wages", () => {
    const runYear = 2027; // the job runs on January 4, 2027
    const y2026 = payrollIdentityForYear([company], streams, 2026);
    const y2027 = payrollIdentityForYear([company], streams, 2027);
    expect(y2026.taxpayerForStream(hospital)).toBe("primary");
    expect(y2027.taxpayerForStream(hospital)).toBe("spouse");

    // 2026 wages already recorded for this employer are above the Social Security wage base.
    const recorded2026 = { source_id: "cA", company: "Hospital A", income_type: "w2", ui_income_subtype: "w2_user" };
    const ytd2026 = new Map([[y2026.keyForEntry(recorded2026), { actualWages: 500000, actualSocialSecurityWithheld: 99999 }]]);

    const occ = { ...resolveOccurrence(hospital, undefined, "2026-12-31"), type: "paycheck" } as any;
    const occYear = Number(occ.date.slice(0, 4));
    const priced: any = applyPayrollTax(occ, { w2: true, baseline: ytd2026.get(payrollIdentityForYear([company], streams, occYear).keyForStream(hospital)) });
    expect(priced.ssWithholding).toBe(0); // wage base already reached by the same person in 2026

    // Keyed by the run date instead, the paycheck would land on the spouse with no 2026 wages.
    const wrong: any = applyPayrollTax(occ, { w2: true, baseline: ytd2026.get(payrollIdentityForYear([company], streams, runYear).keyForStream(hospital)) });
    expect(wrong.ssWithholding).toBeGreaterThan(0);
  });

  it("gives a January 2027 paycheck in the same run the approved 2027 assignment", () => {
    expect(payrollIdentityForYear([company], streams, 2027).keyForStream(hospital)).toBe("cA::spouse");
    expect(payrollIdentityForYear([company], streams, 2026).keyForStream(hospital)).toBe("cA");
  });

  it("the job never resolves who works a job from the run date", () => {
    const job = readFileSync("supabase/functions/planner-convert-daily/index.ts", "utf8");
    expect(job).not.toMatch(/resolveElectionRole|buildPayrollEmployerIdentity/);
    expect(job).toMatch(/identityFor\(occYear\)\.keyForStream\(stream\)/);
    expect(job).toMatch(/identityFor\(yearOf\(occ\.date\)\)\.keyForStream\(stream\)/);
    expect(job).toMatch(/identityFor\(year\)\.keyForEntry\(r\)/);
  });
});

describe("Phase 4F.4: approving a 2027 plan", () => {
  function plan(): AnnualSetupDraft {
    const draft = prefillAnnualSetupDraft({ targetYear: 2027, streams: [hospital], companies, taxSettings: { filingStatus: "single" } });
    const locums = addSetupIncomeSource(draft, { newCompany: { name: "Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" } });
    const withLocums = updateSetupSource(locums.draft, locums.key, (s) => ({ ...s, payFrequency: "monthly", effectiveDate: "2027-01-15", grossPerPaycheck: 4000 }));
    return updateSetupSource(withLocums, withLocums.sources[0].key, (s) => ({ ...s, action: "modify" as const, effectiveDate: "2027-01-01", grossPerPaycheck: 21000 }));
  }
  const stage = (draft: AnnualSetupDraft, streams = [structuredClone(hospital)]) => stageAnnualSetup(draft, { streams, bonuses: [], companies, today: "2026-12-18" });
  const baseline = { version: 1, targetYear: 2027 };

  let client: QueryClient;
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const input = (draft: AnnualSetupDraft, reviewedRevision = 4) => ({ setupId: "setup-0001", reviewedRevision, draft, staged: stage(draft), baseline, savedStreams: [hospital], savedBonuses: [] });

  let draft: AnnualSetupDraft; // ids are generated, so one plan per test
  beforeEach(() => {
    client = new QueryClient();
    draft = plan();
    Object.assign(db, { readError: null, rpcCalls: [], applied: 0, hold: null });
    db.record = { id: "setup-0001", target_year: 2027, status: "draft", revision: 4, draft_inputs: JSON.parse(JSON.stringify(draft)), active_revision: null, activation_key: null, first_approved_at: null };
  });

  it("approves once through the activation function and refreshes Planner, tax and setup data", async () => {
    const reloadCompanies = vi.fn(async () => undefined);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const prepare = renderHook(() => usePrepareAnnualSetupApproval(), { wrapper });
    const approve = renderHook(() => useApproveAnnualSetup({ reloadCompanies }), { wrapper });

    let prepared: any;
    await act(async () => { prepared = await prepare.result.current.mutateAsync(input(draft)); });
    expect(prepared.blockers).toEqual([]);
    expect(prepared.pending).toEqual([]);
    expect(prepared.canActivate).toBe(true);
    expect(db.rpcCalls).toEqual([]); // preparing writes nothing

    let outcome: any;
    await act(async () => { outcome = await approve.result.current.mutateAsync(prepared); });
    expect(outcome.ok).toBe(true);
    expect(db.rpcCalls).toHaveLength(1);
    expect(db.rpcCalls[0].name).toBe("activate_annual_financial_setup");
    expect(db.rpcCalls[0].request).toMatchObject({ _setup_id: "setup-0001", _expected_revision: 4, _activation_key: "afs-setup-0001-r4", _baseline: baseline });
    // Nothing in the request reaches before January 1, 2027.
    const sent = db.rpcCalls[0].request._plan;
    expect(sent.end_streams).toEqual([{ id: "sA", end_date: "2027-01-07" }]);
    expect(sent.new_streams.every((s: any) => String(s.fields.start_date) >= "2027-01-01")).toBe(true);

    const refreshed = invalidate.mock.calls.map((c) => JSON.stringify((c[0] as any).queryKey));
    for (const key of ANNUAL_SETUP_APPROVAL_REFRESH_KEYS) expect(refreshed).toContain(JSON.stringify(key));
    for (const key of ["projected_income_streams", "projected_bonus_events", "tax_settings", "tax_estimate", "annual-financial-setup"]) {
      expect(refreshed).toContain(JSON.stringify([key]));
    }
    expect(reloadCompanies).toHaveBeenCalledTimes(1);
    expect(db.record.status).toBe("active");
  });

  it("applies a double click once, and has nothing left to approve afterwards", async () => {
    const prepared = prepareAnnualSetupApproval({ ...input(draft), record: db.record, activationAvailable: true, today: "2026-12-18" });
    expect(prepared.canActivate).toBe(true);

    let release!: () => void;
    db.hold = new Promise<void>((resolve) => { release = resolve; });
    const first = submitAnnualSetupActivation(prepared);
    const second = submitAnnualSetupActivation(prepared);
    expect(await second).toMatchObject({ ok: false, message: "Your plan is already being approved." });
    release();
    expect((await first).ok).toBe(true);
    expect(db.rpcCalls).toHaveLength(1);
    expect(db.applied).toBe(1);

    // A retry after a lost reply uses the same key: answered from the saved result, applied once.
    db.hold = null;
    const retry = await submitAnnualSetupActivation(prepared);
    expect(retry).toMatchObject({ ok: true, result: { retried: true } });
    expect(db.applied).toBe(1);

    // The approved setup, re-read: the same plan cannot be approved again.
    const approvedDraft = db.record.draft_inputs as AnnualSetupDraft;
    const again = prepareAnnualSetupApproval({
      record: db.record, reviewedRevision: db.record.revision, draft: approvedDraft, staged: stage(approvedDraft), baseline,
      savedStreams: [hospital], activationAvailable: true, today: "2026-12-18",
    });
    expect(again.alreadyApplied).toBe(true);
    expect(again.blockers.map((b) => b.code)).toContain("nothing_to_approve");
    expect(again.canActivate).toBe(false);
    expect(await submitAnnualSetupActivation(again)).toMatchObject({ ok: false });
    expect(db.rpcCalls).toHaveLength(2); // only the two calls above
  });

  it("shows the approved setup as unchanged once the Planner and employers are re-read", () => {
    const prepared = prepareAnnualSetupApproval({ ...input(draft), record: db.record, activationAvailable: true, today: "2026-12-18" });
    const request = prepared.request!;
    // What the refreshed queries return after approval.
    const planner = applyActivationPlanToPlanner(request._plan, { streams: [hospital], bonuses: [] });
    const added = request._plan.new_companies.map((c: any) => ({ id: c.id, name: c.name, companyType: c.company_type, payFrequency: c.pay_frequency, employeeRole: c.employee_role, advancedFieldVisibility: c.advanced_field_visibility }));
    const employers = applyActivationPlanToCompanies(request._plan, [...companies, ...added] as any) as any;
    const fresh = prefillAnnualSetupDraft({ targetYear: 2027, streams: planner.streams as any, companies: employers, taxSettings: { filingStatus: "single" } });
    const saved = JSON.parse(JSON.stringify(request._next_draft));
    const onScreen = reconcileDraftWithSchedules(normalizeAnnualSetupDraft(saved, fresh), fresh);
    // No leftover entry for the 2026 schedule the new one replaced, so there is nothing new to approve.
    expect(stableJson(onScreen)).toBe(stableJson(saved));
    expect(onScreen.sources.filter((s) => s.companyName === "Hospital A")).toHaveLength(1);
  });

  it("does not activate when the activation database change is missing or a safeguard fails", async () => {
    const prepare = renderHook(() => usePrepareAnnualSetupApproval(), { wrapper });

    // Migration 0012 not applied: the setup record cannot be read.
    db.readError = { code: "42P01", message: 'relation "annual_financial_setups" does not exist' };
    await act(async () => { await expect(prepare.result.current.mutateAsync(input(draft))).rejects.toBeTruthy(); });
    const offline = prepareAnnualSetupApproval({ ...input(draft), record: null, today: "2026-12-18" });
    expect(offline.canActivate).toBe(false);
    expect(await submitAnnualSetupActivation(offline)).toMatchObject({ ok: false });

    // Available, but the saved setup changed since it was reviewed.
    db.readError = null;
    let stale: any;
    await act(async () => { stale = await prepare.result.current.mutateAsync(input(draft, 3)); });
    expect(stale.blockers.map((b: any) => b.code)).toEqual(["stale_revision"]);
    expect(stale.canActivate).toBe(false);
    expect(await submitAnnualSetupActivation(stale)).toMatchObject({ ok: false });
    expect(db.rpcCalls).toEqual([]);
  });
});
