/**
 * Phase 3 — final payroll, retirement and reconciliation corrections.
 * Focused regression coverage for the confirmed defects only.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import {
  generateYearScopedProjectedPaychecks, plannedPayrollBaselines, type ProjectedPaycheck,
} from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import { recommendDeferralAdjustments } from "@/lib/annualPayrollTax";
import { buildOccurrenceLedgerFields } from "@/lib/plannerOccurrenceLedger";
import { hydrateOverridePayrollTax, finalizeOverridePayrollTax } from "@/lib/plannerPayrollOverride";
import { buildOverrideFinancials, withholdingDetailFields } from "@/pages/ProjectedIncome";
import { createPayrollConversionSequence, isAutomaticPayrollNotes } from "../../supabase/functions/_shared/payrollTaxCore";
import { applyPayrollTax, findLikelyRecordedMatch, resolveOccurrence } from "../../supabase/functions/planner-convert-daily/calc";

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2027, 10, 20, 12)); });
afterAll(() => { vi.useRealTimers(); });

const stream = (over: Record<string, unknown>): any => ({
  id: "s1", user_id: "u", organization_id: null, company: "Hospital", company_type: "w2",
  pay_frequency: "monthly", custom_interval_days: null, start_date: "2027-01-15", end_date: null,
  paycheck_amount: 0, taxes_withheld: 0, retirement_401k: 0, employer_retirement_contribution: 0,
  pre_tax_deductions: 0, is_active: true, include_in_tax: true, source_id: "c1", ui_income_subtype: "w2_user",
  federal_withholding: 0, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0,
  healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0, notes: "",
  forecast_expense_per_period: 0, forecast_expense_notes: "", created_at: "", updated_at: "",
  ...over,
});
const w2 = (over: Record<string, unknown>, gross: number, federal: number): any => {
  const ss = Math.round(gross * 6.2) / 100;
  const medicare = Math.round(gross * 1.45) / 100;
  return stream({
    paycheck_amount: gross, federal_withholding: federal, ss_withholding: ss, medicare_withholding: medicare,
    taxes_withheld: Math.round((federal + ss + medicare) * 100) / 100, ...over,
  });
};
const generate = (streams: any[], opts: { entries?: any[]; overrides?: any[]; companies?: any[]; year?: number } = {}) =>
  generateYearScopedProjectedPaychecks(streams, [], opts.entries ?? [], opts.overrides ?? [], [], [], undefined, null, undefined, undefined, opts.year ?? 2027, undefined, opts.companies);
const sum = (rows: any[], f: (r: any) => number) => Math.round(rows.reduce((s, r) => s + f(r), 0) * 100) / 100;
const recorded = (over: Record<string, unknown>) => ({
  id: "e1", income_date: "2027-10-01", company: "Hospital", source_id: "c1", paycheck_amount: 180000, income_type: "w2",
  status: "received", ss_withholding: 11160, ...over,
});

/* ── 1. Social Security occurrence editing ───────────────────────────── */
describe("editing one paycheck after the Social Security wage base is reached", () => {
  // $180,000 already recorded; $10,000 paychecks on Dec 3, 17 and 31.
  const s = w2({ id: "h", pay_frequency: "biweekly", start_date: "2027-12-03" }, 10000, 2000);
  const entries = [recorded({})];
  const rows = generate([s], { entries });
  const last = rows.find((r) => r.date === "2027-12-31")!;
  const form = (entry: ProjectedPaycheck, hydrated: ReturnType<typeof hydrateOverridePayrollTax>, over: Record<string, string> = {}) => ({
    detailed: false, tax_classified: true, taxes_withheld: String(entry.taxesWithheld), retirement_401k: "0",
    employer_retirement_contribution: "", pre_tax_deductions: "0", federal_withholding: String(entry.federalWithholding),
    ss_withholding: hydrated.ss_withholding, medicare_withholding: hydrated.medicare_withholding, state_withholding: "",
    healthcare_deduction: "", hsa_contribution: "", additional_tax_reserve: "", ...over,
  });
  const saveOverride = (entry: ProjectedPaycheck, over: Record<string, string>, newDate: string | null = null, gross = 10000) => {
    const hydrated = hydrateOverridePayrollTax(entry);
    const saved = finalizeOverridePayrollTax({ entry, hydrated, financials: buildOverrideFinancials(form(entry, hydrated, over)), grossAmount: gross, notes: "Holiday schedule" });
    return { saved, override: { id: "o1", stream_id: "h", override_date: entry.date, new_date: newDate, action: "modify", paycheck_amount: gross, ...saved.financials, notes: saved.notes } };
  };

  it("sequential withholding is $620, $142.60, then nothing", () => {
    expect(rows.map((r) => r.ssWithholding)).toEqual([620, 142.6, 0]);
  });

  it("the form opens with the calculated amounts, which add up to the total and the take-home pay", () => {
    const hydrated = hydrateOverridePayrollTax(last);
    // $200,000 already paid here by Dec 31: Medicare is $145 plus the 0.9% on this $10,000.
    expect(hydrated).toMatchObject({ ss_withholding: "", medicare_withholding: "235", automatic: true, ceilingApplied: true });
    expect(Number(last.federalWithholding) + 0 + 235).toBe(last.taxesWithheld);
    expect(last.netAmount).toBe(10000 - last.taxesWithheld);
  });

  it("a notes-only edit does not bring Social Security back", () => {
    const { saved, override } = saveOverride(last, {});
    expect(saved.automatic).toBe(true);
    expect(isAutomaticPayrollNotes(override.notes)).toBe(true);
    const edited = generate([s], { entries, overrides: [override] }).find((r) => r.date === "2027-12-31")!;
    expect(edited.isModified).toBe(true);
    expect(edited.ssWithholding).toBe(0);
    expect(edited.taxesWithheld).toBe(last.taxesWithheld);
    expect(edited.netAmount).toBe(last.netAmount);
  });

  it("a moved paycheck is priced in pay-date order at its new date", () => {
    const { override } = saveOverride(last, {}, "2027-12-01");
    const moved = generate([s], { entries, overrides: [override] });
    expect(moved.map((r) => [r.date, r.ssWithholding])).toEqual([["2027-12-01", 620], ["2027-12-03", 142.6], ["2027-12-17", 0]]);
  });

  it("an amount typed in for this paycheck is kept exactly", () => {
    const { saved, override } = saveOverride(last, { ss_withholding: "100" });
    expect(saved.automatic).toBe(false);
    expect(isAutomaticPayrollNotes(override.notes)).toBe(false);
    const edited = generate([s], { entries, overrides: [override] }).find((r) => r.date === "2027-12-31")!;
    expect(edited.ssWithholding).toBe(100);
    expect(edited.payrollTax?.socialSecurityFixed).toBe(true);
  });

  it("the scheduled job reads the same automatic marker", () => {
    const { override } = saveOverride(last, {});
    const occ = resolveOccurrence(s, override, "2027-12-31");
    const priced: any = applyPayrollTax({ ...occ, type: "paycheck" }, { w2: true, baseline: { actualWages: 200000, actualSocialSecurityWithheld: 11922.6 } });
    expect(priced.ssWithholding).toBe(0);
  });
});

/* ── 2. Employer × taxpayer × year ───────────────────────────────────── */
describe("independent employer and taxpayer wage accumulation", () => {
  it("spouses at the same employer each reach their own ceiling (two saved companies, same name)", () => {
    const me = w2({ id: "me", company: "Valley Hospital", source_id: "c-me" }, 20000, 4000);
    const partner = w2({ id: "sp", company: "Valley Hospital", source_id: "c-sp", ui_income_subtype: "w2_partner" }, 20000, 4000);
    const companies = [
      { id: "c-me", name: "Valley Hospital", employeeRole: "primary" },
      { id: "c-sp", name: "Valley Hospital", employeeRole: "spouse" },
    ];
    const rows = generate([me, partner], { companies });
    for (const id of ["me", "sp"]) expect(sum(rows.filter((r) => r.streamId === id), (r) => r.ssWithholding)).toBe(11922.6);
    expect(new Set(rows.map((r) => r.payrollTax!.employerKey)).size).toBe(2);
  });

  it("spouses at the same employer stay separate when only the name is known", () => {
    const me = w2({ id: "me", company: "Valley Hospital", source_id: null }, 20000, 4000);
    const partner = w2({ id: "sp", company: "Valley Hospital", source_id: null, ui_income_subtype: "w2_partner" }, 20000, 4000);
    const rows = generate([me, partner]);
    for (const id of ["me", "sp"]) expect(sum(rows.filter((r) => r.streamId === id), (r) => r.ssWithholding)).toBe(11922.6);
    // A recorded spouse paycheck counts only toward the spouse.
    const baselines = plannedPayrollBaselines([recorded({ source_id: null, company: "Valley Hospital", income_type: "w2_partner", ui_income_subtype: "w2_partner" })] as any, [me, partner], 2027);
    expect(baselines).toEqual([{ key: "name::valley hospital::spouse", actualWages: 180000, actualSocialSecurityWithheld: 11160 }]);
  });

  it("a recorded paycheck and a planned schedule resolve to the same employer by id or by unambiguous name", () => {
    const companies = [{ id: "c1", name: "Hospital" }];
    // Schedule saved without a company link, paycheck recorded with one.
    const unlinked = w2({ id: "h", source_id: null, pay_frequency: "biweekly", start_date: "2027-12-03" }, 10000, 2000);
    expect(generate([unlinked], { entries: [recorded({})], companies }).map((r) => r.ssWithholding)).toEqual([620, 142.6, 0]);
    // Schedule linked, paycheck recorded by name only.
    const linked = w2({ id: "h", pay_frequency: "biweekly", start_date: "2027-12-03" }, 10000, 2000);
    expect(generate([linked], { entries: [recorded({ source_id: null })] }).map((r) => r.ssWithholding)).toEqual([620, 142.6, 0]);
  });

  it("similar names are not merged, and another employer's ceiling stops nothing", () => {
    const linked = w2({ id: "h", company: "Valley Clinic", pay_frequency: "biweekly", start_date: "2027-12-03" }, 10000, 2000);
    const rows = generate([linked], { entries: [recorded({ source_id: null, company: "Valley Clinic East", paycheck_amount: 192300, ss_withholding: 11922.6 })] });
    expect(rows.map((r) => r.ssWithholding)).toEqual([620, 620, 620]);
  });
});

/* ── 3. Retirement contribution consistency ──────────────────────────── */
describe("employee deferrals across two employers — $1,500 + $1,000 monthly in 2027", () => {
  const a = w2({ id: "a", company: "Employer A", source_id: "ca", retirement_401k: 1500, employer_retirement_contribution: 300 }, 12000, 2000);
  const b = w2({ id: "b", company: "Employer B", source_id: "cb", start_date: "2027-01-20", retirement_401k: 1000, employer_retirement_contribution: 200 }, 8000, 1200);
  const companies = [{ id: "ca", name: "Employer A", companyType: "w2" }, { id: "cb", name: "Employer B", companyType: "w2" }];
  const previewOf = (streams: any[]) => {
    const paychecks = generate(streams);
    return { paychecks, preview: buildAnnualFinancialPreview({ taxYear: 2027, filingStatus: "single", paychecks, streams, companies, includeStatuses: ["active", "past_due"] }) };
  };
  const { paychecks, preview } = previewOf([a, b]);
  const me = preview.payrollTax.taxpayers[0];

  it("reports the limit, remaining capacity and projected excess without reducing the elections", () => {
    expect(me.employeeDeferrals).toBe(30000);
    expect(me.employeeDeferralLimit).toBe(25500);
    expect(me.employeeDeferralsOverLimit).toBe(4500);
    expect(me.employeeDeferralRemainingCapacity).toBe(0);
    expect(me.employerContributions).toBe(6000);
    expect(me.employeeDeferralLimitReachedOn).toBe("2027-11-15");
  });

  it("Planner, annual preview and conversion use the same saved elections", () => {
    expect(sum(paychecks, (r) => r.retirement401k)).toBe(30000);
    expect(preview.annual.employeeRetirement).toBe(30000);
    expect(preview.annual.employerRetirement).toBe(6000);
    expect(preview.annual.expectedDeposits).toBe(sum(paychecks, (r) => r.netAmount));
    const december = paychecks.find((r) => r.streamId === "a" && r.date === "2027-12-15")!;
    const ledger = buildOccurrenceLedgerFields(december as any);
    expect(ledger.retirement_401k).toBe(1500);
    expect(ledger.deposited_amount).toBe(preview.paychecks.find((r) => r.streamId === "a" && r.date === "2027-12-15")!.expectedDeposits);
    expect(preview.paychecks.filter((r) => r.deferralOverLimit).map((r) => r.date)).toEqual(["2027-11-15", "2027-11-20", "2027-12-15", "2027-12-20"]);
  });

  it("recommends a contribution change separately", () => {
    const [rec] = recommendDeferralAdjustments(preview.payrollTax);
    expect(rec).toMatchObject({ projectedExcess: 4500, effectiveFrom: "2027-01-15", unresolvedExcess: 0 });
    expect(rec.employers.map((e) => [e.name, e.currentPerPaycheck, e.suggestedPerPaycheck])).toEqual([["Employer A", 1500, 1275], ["Employer B", 1000, 850]]);
    const [midYear] = recommendDeferralAdjustments(preview.payrollTax, { effectiveFrom: "2027-07-01" });
    expect(midYear.employers.map((e) => e.suggestedPerPaycheck)).toEqual([1050, 700]);
  });

  it("a confirmed change from July updates later take-home pay and the projection, not earlier paychecks", () => {
    const change = (s: any, id: string, deferral: number) => [
      { ...s, end_date: "2027-06-30" },
      { ...s, id, start_date: s.start_date.replace("-01-", "-07-"), retirement_401k: deferral },
    ];
    const next = previewOf([...change(a, "a2", 1050), ...change(b, "b2", 700)]);
    const after = next.preview.payrollTax.taxpayers[0];
    expect(after.employeeDeferrals).toBe(25500);
    expect(after.employeeDeferralsOverLimit).toBe(0);
    expect(after.employerContributions).toBe(6000);
    expect(next.preview.annual.expectedDeposits).toBe(Math.round((preview.annual.expectedDeposits + 4500) * 100) / 100);
    const june = (rows: any[]) => rows.find((r) => r.date === "2027-06-15")!;
    expect(june(next.paychecks).netAmount).toBe(june(paychecks).netAmount);
    expect(next.paychecks.find((r) => r.date === "2027-07-15")!.netAmount).toBe(june(paychecks).netAmount + 450);
  });
});

/* ── 4. Scheduled conversion reconciliation ──────────────────────────── */
describe("scheduled conversion", () => {
  const s = w2({ id: "h", pay_frequency: "biweekly", start_date: "2027-11-05" }, 10000, 2000);

  it("waits when the Planner shows a likely recorded match ($10,100 recorded, $10,000 planned)", () => {
    const paid = recorded({ id: "paid", income_date: "2027-11-05", paycheck_amount: 10100, ss_withholding: 626.2 });
    const planner = generate([s], { entries: [paid] }).find((r) => r.date === "2027-11-05")!;
    expect(planner.matchStatus).toBe("suggested");
    const used = new Set<string>();
    const match = findLikelyRecordedMatch({ date: "2027-11-05", amount: 10000 }, s, [paid], { bucket: "personal", used });
    expect(match?.id).toBe("paid");
    // The recorded paycheck is claimed once; the next occurrence is not matched to it.
    expect(findLikelyRecordedMatch({ date: "2027-11-06", amount: 10000 }, s, [paid], { bucket: "personal", used })).toBeNull();
    // A row owned by another occurrence, another employer or a date far away is not a match.
    expect(findLikelyRecordedMatch({ date: "2027-11-05", amount: 10000 }, s, [paid], { bucket: "personal", used: new Set(), owners: new Map([["paid", "stream:other:2027-11-05"]]) })).toBeNull();
    expect(findLikelyRecordedMatch({ date: "2027-11-05", amount: 10000 }, s, [{ ...paid, source_id: "c9" }], { bucket: "personal", used: new Set() })).toBeNull();
    expect(findLikelyRecordedMatch({ date: "2027-11-19", amount: 10000 }, s, [paid], { bucket: "personal", used: new Set() })).toBeNull();
  });

  it("records two overdue $10,000 paychecks in order: $620, then $142.60", () => {
    const entries = [recorded({})];
    const planner = generate([s], { entries }).filter((r) => r.matchStatus === "past_due");
    expect(planner.map((r) => r.ssWithholding)).toEqual([620, 142.6]);

    const baseline = { actualWages: 180000, actualSocialSecurityWithheld: 11160 };
    const job = ["2027-11-05", "2027-11-19"].map((date) => {
      const priced: any = applyPayrollTax({ ...resolveOccurrence(s, undefined, date), type: "paycheck" }, { w2: true, baseline });
      baseline.actualWages += priced.ficaWages;
      baseline.actualSocialSecurityWithheld += priced.ssWithholding;
      return priced.ssWithholding;
    });
    expect(job).toEqual([620, 142.6]);
  });

  it("holds later paychecks of the same employer, person and year while an earlier one is unresolved", () => {
    const sequence = createPayrollConversionSequence();
    expect(sequence.mustWait("c1", "2027-11-19")).toBe(false);
    sequence.hold("c1", "2027-11-05");
    expect(sequence.mustWait("c1", "2027-11-19")).toBe(true);
    // Unrelated employers, the spouse at the same employer, another year and non-payroll income keep going.
    expect(sequence.mustWait("c2", "2027-11-19")).toBe(false);
    expect(sequence.mustWait("c1::spouse", "2027-11-19")).toBe(false);
    expect(sequence.mustWait("c1", "2028-01-14")).toBe(false);
    expect(sequence.mustWait(null, "2027-11-19")).toBe(false);
  });
});

/* ── 5. Payroll calculation transparency ─────────────────────────────── */
describe("paycheck withholding details", () => {
  it("lists each withholding, the total and a wage-base note that reconcile with the deposit", () => {
    const s = w2({ id: "h", pay_frequency: "biweekly", start_date: "2027-12-03" }, 10000, 2000);
    const rows = generate([s], { entries: [recorded({ paycheck_amount: 195000, ss_withholding: 11922.6 })] });
    const first = rows[0];
    const fields = withholdingDetailFields(first);
    expect(fields.map((f) => f.label)).toEqual([
      "− Federal income tax", "− Social Security", "Social Security wage base reached", "− Medicare", "− Additional Medicare (0.9%)", "Total withholding",
    ]);
    // $195,000 recorded + $10,000: $5,000 above $200,000 at this employer → $45 Additional Medicare.
    expect(fields.map((f) => f.value)).toEqual(["$2,000.00", "$0.00", "None withheld", "$145.00", "$45.00", "$2,190.00"]);
    expect(first.netAmount).toBe(10000 - 2190);
  });
});
