/**
 * Phase 4 final integration: regressions for the defects confirmed in QA of
 * the annual setup plan summary (page 5).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
} from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import { prefillAnnualSetupDraft, remainingForecastIncome, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany } from "@/lib/annualSetup";
import { addSetupIncomeSource, updateSetupSource } from "@/lib/annualSetupEdits";
import { buildSetupPlanView, setupForecastIncomeFromInputs, setupPlanEstimate, setupTaxFiguresFromEstimate } from "@/lib/annualSetupSummary";
import { SETUP_PREVIEW_STATUSES } from "@/components/annual-setup/useStagedSetupYear";

const r2 = (v: number) => Math.round(v * 100) / 100;
const companies: SetupCompany[] = [{ id: "cA", name: "Hospital A", companyType: "w2", payFrequency: "monthly" }];
const hospital: any = {
  id: "sA", user_id: "u", organization_id: null, source_id: "cA", company: "Hospital A", company_type: "w2", ui_income_subtype: "w2_user",
  pay_frequency: "monthly", custom_interval_days: null, start_date: "2027-01-15", end_date: null, is_active: true, include_in_tax: true,
  paycheck_amount: 39000, taxes_withheld: 11983.5, federal_withholding: 9000, state_withholding: 0, ss_withholding: 2418, medicare_withholding: 565.5,
  retirement_401k: 1000, employer_retirement_contribution: 500, pre_tax_deductions: 0, healthcare_deduction: 200, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: "",
};
/** The January paycheck as it was actually saved: different gross, manual withholding, a deduction hidden in the wizard. */
const recordedJanuary: any = {
  id: "e1", income_date: "2027-01-15", company: "Hospital A", source_id: "cA", income_type: "w2", ui_income_subtype: "w2_user", source_bucket: "personal",
  is_actual: true, paycheck_amount: 27000, federal_withholding: 6100, state_withholding: 0, ss_withholding: 1674, medicare_withholding: 391.5,
  retirement_401k: 1500, employer_retirement_contribution: 750, pre_tax_deductions: 310, healthcare_deduction: 200, hsa_contribution: 0,
  deposited_amount: 16824.5, additional_tax_reserve: 0, notes: "",
};
const conversion: any = { id: "k1", stream_id: "sA", occurrence_date: "2027-01-15", bonus_event_id: null, status: "converted", income_entry_id: "e1", transaction_id: null };

function plan(opts: { reserve?: number; entries?: any[]; conversions?: any[]; forecast?: Partial<AnnualSetupDraft["forecastIncome"]> } = {}) {
  let draft = prefillAnnualSetupDraft({ targetYear: 2027, streams: [hospital], companies, taxSettings: { filingStatus: "single" } });
  let locumsKey = "";
  if (opts.reserve) {
    const locums = addSetupIncomeSource(draft, { newCompany: { name: "Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" } });
    locumsKey = locums.key;
    draft = updateSetupSource(locums.draft, locums.key, (s) => ({
      ...s, payFrequency: "monthly", effectiveDate: "2027-03-20", grossPerPaycheck: 9000, fields: { ...s.fields, taxReserve: opts.reserve },
    }));
  }
  draft = { ...draft, forecastIncome: { ...draft.forecastIncome, ...opts.forecast } };
  const staged = stageAnnualSetup(draft, { streams: [structuredClone(hospital)], bonuses: [], companies });
  const sc = staged.companies as any[];
  const entries = opts.entries ?? [];
  const conversions = opts.conversions ?? [];
  const paychecks = generateYearScopedProjectedPaychecks(
    staged.streams, staged.bonuses, entries, [], conversions, [], employerRetirementReducesByStream(staged.streams, sc), null, undefined,
    fsaConfigsByStream(staged.streams, sc), 2027, healthcarePretaxByStream(staged.streams, sc), sc,
  );
  const preview = buildAnnualFinancialPreview({
    taxYear: 2027, filingStatus: "single" as any, paychecks, streams: staged.streams, companies: sc, incomeEntries: entries, conversions,
    includeStatuses: SETUP_PREVIEW_STATUSES, includeUnlinkedRecorded: true,
  });
  return { draft, staged, preview, locumsKey };
}

const noTax = { totalLiability: null, federalLiability: null, stateLiability: null, federalWithholding: 0, stateWithholding: 0, recordedEstimatedPayments: 0 };

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2027, 1, 10, 12)); });
afterAll(() => { vi.useRealTimers(); });

describe("Phase 4 final: annual plan corrections", () => {
  it("prices page 5 with the full-year estimate even when the app shows Actual Only", () => {
    const fullYear = { totalTaxLiability: 130943.31, stateTax: 0, federalWithheld: 90000 };
    const actualOnly = { totalTaxLiability: 0, stateTax: 0, federalWithheld: 0 };
    // What useTaxEstimate returns in Actual Only mode: `estimate` is the actual figure.
    const picked = setupPlanEstimate({ estimate: actualOnly, forecastEstimate: fullYear });
    expect(picked).toBe(fullYear);
    const p = plan();
    expect(setupTaxFiguresFromEstimate(picked, p.preview, 0).totalLiability).toBe(130943.31);
    // No full-year estimate yet: unknown, never $0.
    expect(setupTaxFiguresFromEstimate(setupPlanEstimate({ estimate: actualOnly, forecastEstimate: null }), p.preview, 0).totalLiability).toBeNull();
  });

  it("counts a converted paycheck once, at its saved amounts, in employer, monthly and annual totals", () => {
    const p = plan({ entries: [recordedJanuary], conversions: [conversion] });
    const view = buildSetupPlanView({ ...p, tax: noTax });
    // 11 planned paychecks of $39,000 + the recorded $27,000 one.
    expect(view.w2Compensation).toBe(456000);
    expect(view.paycheckCount).toBe(12);
    expect(view.recordedPaycheckCount).toBe(1);

    const january = view.months[0];
    expect(january.grossCompensation).toBe(27000);
    expect(january.federalWithholding).toBe(6100);       // manual withholding kept
    expect(january.employeeRetirement).toBe(1500);
    expect(january.employerRetirement).toBe(750);
    expect(january.payrollDeductions).toBe(510);          // includes the hidden $310 deduction
    expect(january.expectedDeposits).toBe(16824.5);

    const employer = view.sources.find((s) => s.key === "sA")!;
    expect(employer.amounts.grossCompensation).toBe(456000);
    expect(employer.recordedCount).toBe(1);
    expect(r2(view.months.reduce((s, m) => s + m.grossCompensation, 0))).toBe(456000);
    expect(r2(view.months.reduce((s, m) => s + m.expectedDeposits, 0))).toBe(view.annual.expectedDeposits);
  });

  it("adds a recorded paycheck outside any schedule once, under the same employer", () => {
    const offCycle = { ...recordedJanuary, id: "e2", income_date: "2027-01-29", paycheck_amount: 5000, deposited_amount: 3500, federal_withholding: 1000, retirement_401k: 0, employer_retirement_contribution: 0, pre_tax_deductions: 0, healthcare_deduction: 0 };
    const p = plan({ entries: [recordedJanuary, offCycle], conversions: [conversion] });
    const view = buildSetupPlanView({ ...p, tax: noTax });
    expect(p.preview.paychecks.filter((r) => r.recorded)).toHaveLength(2);
    expect(view.w2Compensation).toBe(461000);
    expect(view.sources.filter((s) => s.incomeType === "w2")).toHaveLength(1);
    expect(view.sources[0].amounts.grossCompensation).toBe(461000);
  });

  it("lets recorded interest replace its share of the anticipated interest", () => {
    const forecast = { interest: 2500, ordinaryDividends: 0, qualifiedDividends: 0, shortTermGains: 0, longTermGains: 4000, otherIncome: 0,
      oneTimeEvents: [
        { id: "a", name: "Past bonus", date: "2027-01-20", amount: 9000, treatment: "ordinary" },
        { id: "b", name: "Later sale", date: "2027-06-01", amount: 5000, treatment: "ordinary" },
      ] } as any;
    const addOn = remainingForecastIncome({ forecast, taxYear: 2027, today: "2027-02-10", recordedOrdinaryInvestment: 600, recordedPreferentialInvestment: 0 });
    expect(addOn.recordedOrdinaryInvestment).toBe(600);
    expect(addOn.ordinaryInvestment).toBe(1900);
    // Long-term gains are a separate category: recorded interest does not reduce them.
    expect(addOn.preferentialInvestment).toBe(4000);
    // The one-time event whose date has passed is no longer anticipated.
    expect(addOn.otherIncome).toBe(5000);

    // Page 5 reads the same figures the tax estimate counted.
    const p = plan({ forecast });
    const fromEngine = setupForecastIncomeFromInputs({ includePlannedTaxInputs: { forecastIncomeAddOn: addOn } });
    const view = buildSetupPlanView({ ...p, tax: { ...noTax, forecastIncome: fromEngine } });
    expect(view.recordedInvestmentIncome).toBe(600);
    expect(view.investmentIncome).toBe(600 + 1900 + 4000); // $2,500 interest in total, not $3,100
    expect(view.otherIncome).toBe(5000);
    expect(view.totalProjectedIncome).toBe(r2(view.w2Compensation + 6500 + 5000));
  });

  it("takes the part of a recorded payment the reserves do not cover out of that month's cash", () => {
    const p = plan({ reserve: 2340 }); // 10 payments × $2,340 = $23,400 set aside
    const base = buildSetupPlanView({ ...p, tax: noTax });
    expect(base.funding.plannedReserves).toBe(23400);

    const tax = { ...noTax, recordedEstimatedPayments: 25000, recordedPayments: [{ date: "2027-09-15", amount: 25000 }] };
    const view = buildSetupPlanView({ ...p, tax });
    expect(view.funding.paymentsFundedByReserves).toBe(23400);
    expect(view.funding.reservesAfterPayments).toBe(0);
    // The payment counts once as funding: reserves it used are not added again.
    expect(view.funding.totalFunding).toBe(25000);
    expect(view.availableCashAfterAllocations).toBe(r2(base.availableCashAfterAllocations - 1600));

    const september = view.months[8];
    expect(september.estimatedPayments).toBe(25000);
    expect(september.paymentsBeyondReserves).toBe(1600);
    expect(september.availableCash).toBe(r2(base.months[8].availableCash - 1600));
    expect(view.months.filter((m) => m.month !== 8).every((m, i) => m.availableCash === base.months.filter((b) => b.month !== 8)[i].availableCash)).toBe(true);
    expect(r2(view.months.reduce((s, m) => s + m.availableCash, 0))).toBe(view.availableCashAfterAllocations);

    // A payment the reserves fully cover leaves cash alone.
    const covered = buildSetupPlanView({ ...p, tax: { ...noTax, recordedEstimatedPayments: 20000, recordedPayments: [{ date: "2027-09-15", amount: 20000 }] } });
    expect(covered.availableCashAfterAllocations).toBe(base.availableCashAfterAllocations);
    expect(covered.funding.reservesAfterPayments).toBe(3400);
  });
});
