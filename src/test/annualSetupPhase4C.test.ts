import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
} from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview, emptyPreviewAmounts } from "@/lib/annualFinancialPreview";
import { k1CashRow, prefillAnnualSetupDraft, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany } from "@/lib/annualSetup";
import {
  addSetupBenefitChange, addSetupDeductionField, addSetupIncomeSource, endSetupDeduction, hideSetupDeductionField, setSetupSourceAction,
  updateSetupSource,
} from "@/lib/annualSetupEdits";

const w2Stream = (over: Record<string, unknown>): any => ({
  id: "sA", user_id: "u", organization_id: null, source_id: "cA", company: "Company A", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 5000, taxes_withheld: 982.5, federal_withholding: 600, state_withholding: 0, ss_withholding: 310, medicare_withholding: 72.5,
  retirement_401k: 0, employer_retirement_contribution: 0, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "", ...over,
});
const r2 = (v: number) => Math.round(v * 100) / 100;

/** The year exactly as the setup's own preview prices it. */
function yearPreview(draft: AnnualSetupDraft, ctx: { streams: any[]; bonuses: any[]; companies: SetupCompany[] }) {
  const staged = stageAnnualSetup(draft, ctx);
  const sc = staged.companies as any[];
  const paychecks = generateYearScopedProjectedPaychecks(
    staged.streams, staged.bonuses, [], [], [], [], employerRetirementReducesByStream(staged.streams, sc), null, undefined,
    fsaConfigsByStream(staged.streams, sc), 2027, healthcarePretaxByStream(staged.streams, sc), sc,
  );
  const preview = buildAnnualFinancialPreview({
    taxYear: 2027, filingStatus: "single" as any, paychecks, streams: staged.streams, companies: sc, incomeEntries: [], conversions: [],
  });
  const totalsFor = (key: string) => {
    const ids = new Set(staged.streamIdsBySource[key] ?? []);
    const source = draft.sources.find((s) => s.key === key);
    const sum = emptyPreviewAmounts();
    for (const raw of preview.paychecks) {
      if (!ids.has(raw.streamId)) continue;
      const row = k1CashRow(raw, source);
      for (const k of Object.keys(sum) as Array<keyof typeof sum>) sum[k] = r2(sum[k] + (Number(row[k]) || 0));
    }
    return sum;
  };
  return { staged, preview, totalsFor };
}

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 16, 12)); });
afterAll(() => { vi.useRealTimers(); });

describe("Phase 4C: benefit effective dates", () => {
  const companies: SetupCompany[] = [
    { id: "cA", name: "Company A", companyType: "w2", payFrequency: "biweekly" },
    { id: "cB", name: "Company B", companyType: "w2", payFrequency: "biweekly" },
  ];
  const a = w2Stream({ healthcare_deduction: 200 });
  const b = w2Stream({ id: "sB", source_id: "cB", company: "Company B", start_date: "2026-01-16" });

  it("moves a $200 health deduction from Company A to Company B on January 1; first paychecks are later in January", () => {
    const saved = { streams: [structuredClone(a), structuredClone(b)], bonuses: [], companies };
    let draft = prefillAnnualSetupDraft({ targetYear: 2027, streams: [a, b], companies, taxSettings: { filingStatus: "single" } });
    draft = setSetupSourceAction(setSetupSourceAction(draft, "sA", "modify"), "sB", "modify");
    draft = updateSetupSource(draft, "sA", (s) => endSetupDeduction(s, "healthcare", 2027));
    draft = updateSetupSource(draft, "sB", (s) => addSetupBenefitChange(s, { field: "healthcare", effectiveDate: "2027-01-01", amount: 200 }));
    expect(draft.sources[0].benefitChanges?.[0]).toMatchObject({ field: "healthcare", effectiveDate: "2027-01-01", amount: 0 });

    const { staged, totalsFor } = yearPreview(draft, saved);
    expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
    const nextA = staged.plan.new_streams.find((s) => s.source_id === "cA")!;
    const nextB = staged.plan.new_streams.find((s) => s.source_id === "cB")!;
    expect(staged.plan.new_streams).toHaveLength(2);
    expect(String(nextA.fields.start_date) > "2027-01-01").toBe(true);
    expect(nextA.fields.healthcare_deduction).toBe(0);
    expect(nextB.fields.healthcare_deduction).toBe(200);
    expect(staged.paychecks.sA.healthcare).toBe(0);
    expect(staged.paychecks.sB.healthcare).toBe(200);
    // Every 2027 paycheck: none at A, $200 at B.
    const yearA = totalsFor("sA");
    const yearB = totalsFor("sB");
    expect(yearA.payrollDeductions).toBe(0);
    expect(yearB.payrollDeductions).toBe(200 * yearB.paycheckCount);
    // History: the saved schedules keep their amounts, and the staged copy of A's old schedule still deducts $200.
    expect(saved.streams).toEqual([a, b]);
    expect(staged.streams.find((s) => s.id === "sA")).toMatchObject({ healthcare_deduction: 200, end_date: "2027-01-07" });
  });
});

describe("Phase 4C: employer FSA is the same in the paycheck and the year, whatever is hidden", () => {
  const fsa = { fsa_deductions: { health: { enabled: true, perPaycheck: 125 } } };
  const run = (visibility: Record<string, unknown>) => {
    const companies: SetupCompany[] = [{ id: "cA", name: "Company A", companyType: "w2", payFrequency: "biweekly", advancedFieldVisibility: { ...fsa, ...visibility } }];
    const a = w2Stream({});
    let draft = prefillAnnualSetupDraft({ targetYear: 2027, streams: [a], companies, taxSettings: { filingStatus: "single" } });
    draft = updateSetupSource(setSetupSourceAction(draft, "sA", "modify"), "sA", (s) => ({ ...s, fields: { ...s.fields, federal: { mode: "auto", amount: 0 } } }));
    const { staged, totalsFor } = yearPreview(draft, { streams: [structuredClone(a)], bonuses: [], companies });
    return { paycheck: staged.paychecks.sA, year: totalsFor("sA") };
  };

  it("one paycheck times the pay dates equals the year, hidden or shown", () => {
    const hidden = run({ pre_tax_deductions: false });
    const shown = run({ pre_tax_deductions: true });
    expect(hidden).toEqual(shown);
    const { paycheck, year } = hidden;
    expect(paycheck.preTaxTotal).toBe(125);
    expect(paycheck.federalTaxableWages).toBe(4875);
    expect(paycheck.ficaWages).toBe(4875);
    expect(year.paycheckCount).toBe(26);
    expect(year.payrollDeductions).toBe(r2(125 * 26));
    expect(year.federalWithholding).toBe(r2(paycheck.federal * 26));
    expect(year.socialSecurity).toBe(r2(paycheck.socialSecurity * 26));
    expect(year.medicare).toBe(r2(paycheck.medicare * 26));
    expect(year.expectedDeposits).toBe(r2(paycheck.net * 26));
  });
});

describe("Phase 4C: business income", () => {
  it("a new K-1 source is taxed on its allocation and cash follows the distribution", () => {
    const base = prefillAnnualSetupDraft({ targetYear: 2027, streams: [], companies: [], taxSettings: { filingStatus: "single" } });
    const added = addSetupIncomeSource(base, { newCompany: { name: "Partners LLP", companyType: "k1_partnership", employeeRole: "primary" } });
    const draft = updateSetupSource(added.draft, added.key, (s) => ({
      ...s, payFrequency: "monthly", effectiveDate: "2027-01-15", grossPerPaycheck: 6100, fields: { ...s.fields, distributionPerPeriod: 3100 },
    }));
    const { staged, totalsFor } = yearPreview(draft, { streams: [], bonuses: [], companies: [] });
    expect(staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
    const year = totalsFor(added.key);
    expect(year.businessRevenue).toBe(73200);
    expect(year.expectedDeposits).toBe(37200);
    expect(year.availableCash).toBe(37200);
  });

  it("a new 1099 source carries its tax reserve, which lowers available cash only", () => {
    const base = prefillAnnualSetupDraft({ targetYear: 2027, streams: [], companies: [], taxSettings: { filingStatus: "single" } });
    const added = addSetupIncomeSource(base, { newCompany: { name: "Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" } });
    const draft = updateSetupSource(added.draft, added.key, (s) => ({
      ...s, payFrequency: "monthly", effectiveDate: "2027-01-15", grossPerPaycheck: 4000, fields: { ...s.fields, taxReserve: 1000 },
    }));
    const { staged, totalsFor } = yearPreview(draft, { streams: [], bonuses: [], companies: [] });
    expect(staged.plan.new_streams[0].fields.additional_tax_reserve).toBe(1000);
    const year = totalsFor(added.key);
    expect(year.businessRevenue).toBe(48000);
    expect(year.taxReserves).toBe(12000);
    expect(year.availableCash).toBe(36000);
  });
});

describe("Phase 4C: company-specific payroll deductions", () => {
  const companies: SetupCompany[] = [{
    id: "cA", name: "Company A", companyType: "w2", payFrequency: "biweekly", advancedFieldVisibility: { hsa_contribution: false, pre_tax_deductions: false },
  }];
  const a = w2Stream({ hsa_contribution: 100, pre_tax_deductions: 50 });
  const start = () => setSetupSourceAction(prefillAnnualSetupDraft({ targetYear: 2027, streams: [a], companies, taxSettings: { filingStatus: "single" } }), "sA", "modify");
  const ctx = () => ({ streams: [structuredClone(a)], bonuses: [], companies });

  it("prefills saved deductions; adding or hiding a field changes no amount and keeps the approved preference", () => {
    const before = stageAnnualSetup(start(), ctx());
    expect(before.plan.new_streams[0].fields).toMatchObject({ hsa_contribution: 100, pre_tax_deductions: 50 });
    expect(before.plan.company_meta[0].patch).not.toHaveProperty("hsa_contribution");

    const shown = updateSetupSource(start(), "sA", (s) => addSetupDeductionField(s, "hsa"));
    const staged = stageAnnualSetup(shown, ctx());
    expect(staged.plan.new_streams[0].fields).toMatchObject({ hsa_contribution: 100, pre_tax_deductions: 50 });
    expect(staged.plan.company_meta[0].patch).toMatchObject({ hsa_contribution: true });

    const hiddenAgain = stageAnnualSetup(updateSetupSource(shown, "sA", (s) => hideSetupDeductionField(s, "hsa")), ctx());
    expect(hiddenAgain.plan.new_streams[0].fields).toMatchObject({ hsa_contribution: 100, pre_tax_deductions: 50 });
  });

  it("ending a deduction defaults to January 1 of the target year; a later date keeps earlier paychecks", () => {
    const jan = updateSetupSource(start(), "sA", (s) => endSetupDeduction(s, "hsa", 2027));
    expect(jan.sources[0].benefitChanges?.[0].effectiveDate).toBe("2027-01-01");
    const stagedJan = stageAnnualSetup(jan, ctx());
    expect(stagedJan.issues.filter((i) => i.level === "blocking")).toEqual([]);
    expect(stagedJan.plan.new_streams).toHaveLength(1);
    expect(stagedJan.plan.new_streams[0].fields).toMatchObject({ hsa_contribution: 0, pre_tax_deductions: 50 });
    // Social Security and Medicare wages no longer exclude the ended HSA.
    expect(stagedJan.paychecks.sA.ficaWages).toBe(5000);

    const july = stageAnnualSetup(updateSetupSource(start(), "sA", (s) => endSetupDeduction(s, "hsa", 2027, "2027-07-01")), ctx());
    expect(july.plan.new_streams.map((s) => s.fields.hsa_contribution)).toEqual([100, 0]);
    // The saved schedule itself is never changed.
    expect(july.streams.find((s) => s.id === "sA")).toMatchObject({ hsa_contribution: 100, pre_tax_deductions: 50 });
  });
});
