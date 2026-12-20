/**
 * Annual Setup page 5: W-4 recommendations come from the W-4 Annual Planning
 * logic over the staged year. Two household shapes: several W-2 employers, and
 * W-2 pay next to 1099 income under both business tax-funding choices.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
} from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import { prefillAnnualSetupDraft, stageAnnualSetup, type AnnualSetupDraft } from "@/lib/annualSetup";
import { addSetupIncomeSource, updateSetupSource } from "@/lib/annualSetupEdits";
import { buildSetupPlanView } from "@/lib/annualSetupSummary";
import { buildSetupW4Recommendations } from "@/lib/annualSetupW4";
import { calculateFullEstimate } from "@/lib/taxEngine";

const YEAR = 2027;
const tax = { totalLiability: 0, federalLiability: 0, stateLiability: 0, federalWithholding: 0, stateWithholding: 0, recordedEstimatedPayments: 0 };

function addW2(draft: AnnualSetupDraft, name: string, patch: (s: any) => any) {
  const added = addSetupIncomeSource(draft, { newCompany: { name, companyType: "w2", employeeRole: "primary" } });
  return { draft: updateSetupSource(added.draft, added.key, (s) => patch({ ...s, effectiveDate: `${YEAR}-01-15` })), key: added.key };
}

/** The staged year and its estimate, the way page 5 assembles them. */
function recommend(draft: AnnualSetupDraft, opts: { seIncome?: number; fundBusinessThroughPayroll?: boolean } = {}) {
  const staged = stageAnnualSetup(draft, { streams: [], bonuses: [], companies: [] });
  const sc = staged.companies as any[];
  const paychecks = generateYearScopedProjectedPaychecks(
    staged.streams, staged.bonuses, [], [], [], [], employerRetirementReducesByStream(staged.streams, sc), null, undefined,
    fsaConfigsByStream(staged.streams, sc), YEAR, healthcarePretaxByStream(staged.streams, sc), sc,
  );
  const preview = buildAnnualFinancialPreview({
    taxYear: YEAR, filingStatus: "single" as any, paychecks, streams: staged.streams, companies: sc, incomeEntries: [], conversions: [],
  });
  const view = buildSetupPlanView({ draft, staged, preview, tax });
  const se = opts.seIncome ?? 0;
  const estimate = calculateFullEstimate({
    totalIncome: view.w2Compensation + se, w2Income: view.w2Compensation, seIncome: se, preTaxDeductions: 0, retirement401k: 0,
    businessDeductions: 0, mileageDeduction: 0, taxesWithheld: view.annual.federalWithholding, filingStatus: "single", lastYearTax: 0, taxYear: YEAR,
  });
  const w4 = buildSetupW4Recommendations({
    draft, sources: view.sources, estimate, fundBusinessThroughPayroll: opts.fundBusinessThroughPayroll === true,
    excessSocialSecurityCredit: preview.anticipatedExcessSocialSecurityCredit,
  });
  return { w4, view, staged };
}

const empty = () => prefillAnnualSetupDraft({ targetYear: YEAR, streams: [], companies: [], taxSettings: { filingStatus: "single" } });

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 19, 12)); });
afterAll(() => { vi.useRealTimers(); });

describe("multi-employer W-2 household", () => {
  // Hospital: federal withholding entered as an amount. Clinic: a Form W-4 estimate, which only sees its own pay.
  function household() {
    const a = addW2(empty(), "Hospital A", (s) => ({ ...s, payFrequency: "biweekly", grossPerPaycheck: 7000, fields: { ...s.fields, federal: { mode: "entered", amount: 900 } } }));
    const b = addW2(a.draft, "Clinic B", (s) => ({ ...s, payFrequency: "monthly", grossPerPaycheck: 6000 }));
    return { draft: b.draft, hospital: a.key, clinic: b.key };
  }

  it("shows the year's federal tax, planned withholding and the shortfall, and divides one amount across the employers", () => {
    const h = household();
    const { w4, view } = recommend(h.draft);
    expect(w4.status).toBe("ready");
    expect(w4.employers.map((e) => e.sourceKey)).toEqual([h.hospital, h.clinic]);
    expect(w4.plannedWithholding).toBeCloseTo(view.annual.federalWithholding, 2);
    expect(w4.payrollShare).toBe(w4.projectedFederalTax);
    expect(w4.shortfall).toBeGreaterThan(0);
    expect(w4.surplus).toBe(0);
    expect(w4.shortfall).toBeCloseTo(w4.projectedFederalTax! - w4.plannedWithholding - w4.otherPayrollCredits, 2);

    // Following every employer's line covers the shortfall once: never more than whole-dollar rounding per paycheck.
    const asked = w4.employers.reduce((s, e) => s + e.recommendedStep4c! * e.annualPaychecks, 0);
    const paychecksInYear = w4.employers.reduce((s, e) => s + e.annualPaychecks, 0);
    expect(Math.abs(asked - w4.shortfall!)).toBeLessThanOrEqual(paychecksInYear * 0.5);
    for (const e of w4.employers) {
      expect(e.change!.direction).toBe("increase");
      expect(e.totalPerPaycheck).toBeCloseTo(e.plannedPerPaycheck! + e.change!.changeAmountPerPaycheck, 2);
    }
    expect(w4.employers.find((e) => e.sourceKey === h.hospital)!.usesW4Estimate).toBe(false);
    expect(w4.employers.find((e) => e.sourceKey === h.clinic)!.usesW4Estimate).toBe(true);
  });

  it("editing the draft as suggested updates the projection and leaves nothing more to ask", () => {
    const h = household();
    const before = recommend(h.draft).w4;
    const hospital = before.employers.find((e) => e.sourceKey === h.hospital)!;
    const clinic = before.employers.find((e) => e.sourceKey === h.clinic)!;

    // Entered amount: the federal figure itself is raised. W-4 estimate: Step 4(c) is set.
    let draft = updateSetupSource(h.draft, h.hospital, (s) => ({ ...s, fields: { ...s.fields, federal: { mode: "entered", amount: hospital.totalPerPaycheck! } } }));
    draft = updateSetupSource(draft, h.clinic, { step4cExtra: clinic.recommendedStep4c! });
    const after = recommend(draft).w4;

    expect(after.projectedFederalTax).toBe(before.projectedFederalTax);
    expect(after.plannedWithholding).toBeGreaterThan(before.plannedWithholding);
    expect(after.shortfall! + after.surplus!).toBeLessThanOrEqual(38 * 0.5);
    // The clinic's Step 4(c) is on file, so its line reads "already fits"; nothing asks for the same money again.
    expect(after.employers.find((e) => e.sourceKey === h.clinic)!.change!.direction).toBe("none");
    const stillAsked = after.employers.reduce((s, e) => s + Math.max(0, e.recommendedStep4c! - e.currentStep4c) * e.annualPaychecks, 0);
    expect(stillAsked).toBeLessThanOrEqual(38 * 0.5);
  });

  it("the draft itself is never changed by the recommendation", () => {
    const h = household();
    const snapshot = JSON.stringify(h.draft);
    recommend(h.draft);
    expect(JSON.stringify(h.draft)).toBe(snapshot);
  });
});

describe("mixed W-2 and 1099 household", () => {
  function household() {
    const a = addW2(empty(), "Hospital A", (s) => ({ ...s, payFrequency: "biweekly", grossPerPaycheck: 7000, fields: { ...s.fields, federal: { mode: "entered", amount: 900 } } }));
    const locums = addSetupIncomeSource(a.draft, { newCompany: { name: "Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" } });
    const draft = updateSetupSource(locums.draft, locums.key, (s) => ({
      ...s, payFrequency: "monthly", effectiveDate: `${YEAR}-01-15`, grossPerPaycheck: 10000, fields: { ...s.fields, taxReserve: 2500 },
    }));
    return { draft, hospital: a.key };
  }

  it("business tax left to reserves and estimated payments is not asked for through the paycheck", () => {
    const { w4 } = recommend(household().draft, { seIncome: 120000 });
    expect(w4.status).toBe("ready");
    expect(w4.employers).toHaveLength(1);
    expect(w4.businessFundedSeparately).toBeGreaterThan(0);
    expect(w4.payrollShare! + w4.businessFundedSeparately).toBeCloseTo(w4.projectedFederalTax!, 2);
    expect(w4.shortfall).toBeCloseTo(Math.max(0, w4.payrollShare! - w4.plannedWithholding - w4.otherPayrollCredits), 2);
    expect(w4.reservesAlsoPlanned).toBe(0);
    const e = w4.employers[0];
    expect(Math.abs(e.recommendedStep4c! * e.annualPaychecks - w4.shortfall!)).toBeLessThanOrEqual(e.annualPaychecks * 0.5);
  });

  it("with business tax assigned to paychecks the ask grows, stays within what paychecks can carry, and the reserve is flagged", () => {
    const separate = recommend(household().draft, { seIncome: 120000 }).w4;
    const { w4 } = recommend(household().draft, { seIncome: 120000, fundBusinessThroughPayroll: true });
    expect(w4.businessFundedSeparately).toBe(0);
    expect(w4.payrollShare).toBeGreaterThan(separate.payrollShare!);
    expect(w4.payrollShare! + w4.businessUnfunded).toBeCloseTo(w4.projectedFederalTax!, 2);
    expect(w4.employers[0].recommendedStep4c!).toBeGreaterThan(separate.employers[0].recommendedStep4c!);
    expect(w4.reservesAlsoPlanned).toBe(30000);
  });
});

describe("no recommendation without the inputs", () => {
  it("no estimate means no amount for any employer, never $0", () => {
    const a = addW2(empty(), "Hospital A", (s) => ({ ...s, payFrequency: "biweekly", grossPerPaycheck: 7000, fields: { ...s.fields, federal: { mode: "entered", amount: 900 } } }));
    const staged = stageAnnualSetup(a.draft, { streams: [], bonuses: [], companies: [] });
    const sc = staged.companies as any[];
    const paychecks = generateYearScopedProjectedPaychecks(staged.streams, staged.bonuses, [], [], [], [], employerRetirementReducesByStream(staged.streams, sc), null, undefined, fsaConfigsByStream(staged.streams, sc), YEAR, healthcarePretaxByStream(staged.streams, sc), sc);
    const preview = buildAnnualFinancialPreview({ taxYear: YEAR, filingStatus: "single" as any, paychecks, streams: staged.streams, companies: sc, incomeEntries: [], conversions: [] });
    const view = buildSetupPlanView({ draft: a.draft, staged, preview, tax });
    const w4 = buildSetupW4Recommendations({ draft: a.draft, sources: view.sources, estimate: null, fundBusinessThroughPayroll: false });
    expect(w4.status).toBe("no_estimate");
    expect(w4.shortfall).toBeNull();
    expect(w4.employers[0].recommendedStep4c).toBeNull();
  });
});
