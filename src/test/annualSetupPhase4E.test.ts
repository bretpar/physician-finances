import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
} from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview, emptyPreviewAmounts } from "@/lib/annualFinancialPreview";
import { prefillAnnualSetupDraft, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany } from "@/lib/annualSetup";
import { addSetupIncomeSource, updateSetupSource } from "@/lib/annualSetupEdits";
import { buildSetupPlanView, prepareSetupBaseline, setupTaxFiguresFromEstimate } from "@/lib/annualSetupSummary";

const r2 = (v: number) => Math.round(v * 100) / 100;
const companies: SetupCompany[] = [{ id: "cA", name: "Hospital A", companyType: "w2", payFrequency: "biweekly" }];
const hospital: any = {
  id: "sA", user_id: "u", organization_id: null, source_id: "cA", company: "Hospital A", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "biweekly", custom_interval_days: null, start_date: "2026-01-09", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 20000, taxes_withheld: 6530, federal_withholding: 5000, state_withholding: 0, ss_withholding: 1240, medicare_withholding: 290,
  retirement_401k: 900, employer_retirement_contribution: 500, pre_tax_deductions: 0, healthcare_deduction: 200, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
};

function plan(payments: AnnualSetupDraft["plannedPayments"] = []) {
  let draft = prefillAnnualSetupDraft({ targetYear: 2027, streams: [hospital], companies, taxSettings: { filingStatus: "single" } });
  const locums = addSetupIncomeSource(draft, { newCompany: { name: "Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" } });
  draft = updateSetupSource(locums.draft, locums.key, (s) => ({
    ...s, payFrequency: "monthly", effectiveDate: "2027-01-15", grossPerPaycheck: 4000, fields: { ...s.fields, taxReserve: 1000, expensePerPeriod: 500 },
  }));
  const partners = addSetupIncomeSource(draft, { newCompany: { name: "Partners LLP", companyType: "k1_partnership", employeeRole: "primary" } });
  draft = updateSetupSource(partners.draft, partners.key, (s) => ({
    ...s, payFrequency: "monthly", effectiveDate: "2027-01-15", grossPerPaycheck: 6100, fields: { ...s.fields, distributionPerPeriod: 3100 },
  }));
  draft = { ...draft, plannedPayments: payments, forecastIncome: { ...draft.forecastIncome, interest: 1500, longTermGains: 8000, otherIncome: 2000 } };
  const staged = stageAnnualSetup(draft, { streams: [structuredClone(hospital)], bonuses: [], companies });
  const sc = staged.companies as any[];
  const paychecks = generateYearScopedProjectedPaychecks(
    staged.streams, staged.bonuses, [], [], [], [], employerRetirementReducesByStream(staged.streams, sc), null, undefined,
    fsaConfigsByStream(staged.streams, sc), 2027, healthcarePretaxByStream(staged.streams, sc), sc,
  );
  const preview = buildAnnualFinancialPreview({
    taxYear: 2027, filingStatus: "single" as any, paychecks, streams: staged.streams, companies: sc, incomeEntries: [], conversions: [],
  });
  return { draft, staged, preview, keys: { locums: locums.key, partners: partners.key } };
}

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 16, 12)); });
afterAll(() => { vi.useRealTimers(); });

describe("Phase 4E: combined annual plan", () => {
  const tax = { totalLiability: 190000, federalLiability: 190000, stateLiability: 0, federalWithholding: 130000, stateWithholding: 0, recordedEstimatedPayments: 0 };

  it("keeps taxable income, cash, reserves and employer money apart, and every breakdown adds up to the year", () => {
    const p = plan();
    expect(p.staged.issues.filter((i) => i.level === "blocking")).toEqual([]);
    const view = buildSetupPlanView({ ...p, tax });

    expect(view.w2Compensation).toBe(520000);
    expect(view.business1099).toEqual({ revenue: 48000, expenses: 6000, profit: 42000 });
    expect(view.k1).toMatchObject({ taxableIncome: 73200, cashDistributions: 37200 });
    expect(view.investmentIncome).toBe(9500);
    expect(view.otherIncome).toBe(2000);
    expect(view.totalProjectedIncome).toBe(520000 + 48000 + 73200 + 9500 + 2000);

    // Sources and months each add up to the same annual totals.
    for (const rows of [view.sources.map((s) => s.amounts), view.months]) {
      const sum = emptyPreviewAmounts();
      for (const row of rows) for (const k of Object.keys(sum) as Array<keyof typeof sum>) sum[k] = r2(sum[k] + row[k]);
      expect(sum).toEqual(view.annual);
    }

    const w2 = view.sources.find((s) => s.key === "sA")!;
    const locums = view.sources.find((s) => s.key === p.keys.locums)!;
    const k1 = view.sources.find((s) => s.key === p.keys.partners)!;
    // Employer retirement is reported and is never cash.
    expect(w2.amounts.employerRetirement).toBe(13000);
    expect(w2.amounts.availableCash).toBe(w2.amounts.expectedDeposits);
    expect(w2.amounts.expectedDeposits).toBe(r2(
      520000 - w2.amounts.federalWithholding - w2.amounts.stateWithholding - w2.amounts.socialSecurity - w2.amounts.medicare
      - w2.amounts.employeeRetirement - w2.amounts.payrollDeductions,
    ));
    expect(locums).toMatchObject({ taxableIncome: 48000, cashReceipts: 48000, reservePct: 25 });
    expect(locums.amounts.availableCash).toBe(48000 - 6000 - 12000);
    expect(k1).toMatchObject({ taxableIncome: 73200, cashReceipts: 37200 });
    expect(k1.amounts.availableCash).toBe(37200);
    expect(view.availableCashAfterAllocations).toBe(r2(w2.amounts.expectedDeposits + 30000 + 37200));
  });

  it("follows the real pay dates: Social Security stops mid-year and the deposit rises", () => {
    const p = plan();
    const view = buildSetupPlanView({ ...p, tax });
    const w2 = view.sources.find((s) => s.key === "sA")!;
    expect(w2.socialSecurityStopsOn).toMatch(/^2027-/);
    const stopMonth = Number(w2.socialSecurityStopsOn!.slice(5, 7)) - 1;
    expect(view.months[stopMonth].notes.join(" ")).toContain("Social Security withholding stops at Hospital A");
    expect(view.months[11].socialSecurity).toBe(0);
    expect(view.months[0].socialSecurity).toBeGreaterThan(0);
    // A three-paycheck month is counted from its dates, not as a twelfth of the year.
    expect(view.months.some((m) => m.paycheckCount === 5)).toBe(true);
    expect(w2.amounts.socialSecurity).toBeLessThan(1240 * 26);
  });

  it("tax funding counts a reserve-funded payment once and reports the remaining gap", () => {
    const payments = [{ id: "p1", date: "2027-04-15", appliedTaxYear: 2027, quarter: "Q1" as const, jurisdiction: "federal" as const, amount: 4000 }];
    const p = plan(payments);
    const without = buildSetupPlanView({ ...plan(), tax });
    const view = buildSetupPlanView({ ...p, tax: { ...tax, recordedEstimatedPayments: 2500 } });
    const f = view.funding;
    expect(f).toMatchObject({ plannedReserves: 12000, plannedEstimatedPayments: 4000, paymentsFundedByReserves: 6500, reservesAfterPayments: 5500, recordedEstimatedPayments: 2500 });
    // The recorded $2,500 payment is paid out of the same reserves, so it is funding once, not twice.
    expect(f.totalFunding).toBe(r2(130000 + f.anticipatedExcessSocialSecurityCredit + 2500 + 4000 + 5500));
    expect(f.gap).toBe(r2(190000 - f.totalFunding));
    expect(f.surplus).toBe(0);
    // Paid out of the reserve: cash is not reduced a second time.
    expect(view.availableCashAfterAllocations).toBe(without.availableCashAfterAllocations);
    expect(view.months[3].plannedPayments).toBe(4000);
    // No liability, no gap claim.
    expect(buildSetupPlanView({ ...p, tax: { ...tax, totalLiability: null } }).funding.gap).toBeNull();
  });

  it("reads the shared estimate as a gross liability, with state withholding capped at state tax", () => {
    const p = plan();
    const figures = setupTaxFiguresFromEstimate(
      { totalTaxLiability: 151000, stateTax: 1000, federalWithheld: 130000, personalStateWithheldCredited: 9000, additionalMedicareWithheld: 2880 },
      p.preview, 0,
    );
    expect(figures).toMatchObject({ federalLiability: 150000, stateLiability: 10000, totalLiability: 160000, federalWithholding: 132880, stateWithholding: 9000 });
    const none = setupTaxFiguresFromEstimate(null, p.preview, 0);
    expect(none.totalLiability).toBeNull();
    expect(none.federalWithholding).toBe(p.preview.annual.federalWithholding);
  });

  it("prepares the baseline from the same plan without changing the draft", () => {
    const p = plan();
    const before = structuredClone(p.draft);
    const baseline = prepareSetupBaseline({ ...p, tax, approvedOn: "2026-12-16" });
    expect(baseline.paychecks).toHaveLength(p.preview.paychecks.length);
    expect(baseline.summary.k1CashDistributions).toBe(37200);
    expect(baseline.inputs).toEqual(before);
    expect(p.draft).toEqual(before);
  });
});
