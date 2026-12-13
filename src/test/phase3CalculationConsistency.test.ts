/**
 * Phase 3 — financial calculation consistency (Codex fixtures).
 * One payroll walk for Planner rows, the annual preview, manual conversion
 * and the scheduled job; one recurrence rule; totals from dated paychecks.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { addMonths, addWeeks, addDays, format, parseISO } from "date-fns";
import { generateYearScopedProjectedPaychecks, plannedPayrollBaselines } from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import { buildOccurrenceLedgerFields } from "@/lib/plannerOccurrenceLedger";
import { payDatesInYear, nextPayDate } from "@/lib/paySchedule";
import { rescaleAutomaticPayrollTax } from "@/lib/paycheckPlanMethods";
import { getTaxYearConfig, SUPPORTED_TAX_YEARS } from "@/lib/taxBrackets";
import {
  nextRecurringPayDate, socialSecurityWageBaseFor, walkPayrollTax,
} from "../../supabase/functions/_shared/payrollTaxCore";
import { resolveOccurrence, applyFsa, applyPayrollTax, ledgerFields } from "../../supabase/functions/planner-convert-daily/calc";

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 12, 12)); });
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
/** W-2 schedule with standard Social Security / Medicare and a fixed federal amount. */
const w2 = (over: Record<string, unknown>, gross: number, federal: number): any => {
  const ss = Math.round(gross * 6.2) / 100;
  const medicare = Math.round(gross * 1.45) / 100;
  return stream({
    paycheck_amount: gross, federal_withholding: federal, ss_withholding: ss, medicare_withholding: medicare,
    taxes_withheld: Math.round((federal + ss + medicare) * 100) / 100, ...over,
  });
};
const generate = (streams: any[], year: number, entries: any[] = [], conversions: any[] = [], overrides: any[] = []) =>
  generateYearScopedProjectedPaychecks(streams, [], entries, overrides, conversions, [], undefined, null, undefined, undefined, year);
const sum = (rows: any[], f: (r: any) => number) => Math.round(rows.reduce((s, r) => s + f(r), 0) * 100) / 100;

const primary = w2({ id: "primary", company: "Primary Hospital", source_id: "c1" }, 29166.67, 5400);
const secondary = w2({ id: "secondary", company: "Second Clinic", source_id: "c2", start_date: "2027-01-20" }, 6250, 500);
const companies = [
  { id: "c1", name: "Primary Hospital", companyType: "w2" },
  { id: "c2", name: "Second Clinic", companyType: "w2" },
];

describe("shared projected payroll calculation — 2027, $350,000 + $75,000", () => {
  const rows = generate([primary, secondary], 2027);
  const p = rows.filter((r) => r.streamId === "primary");
  const s = rows.filter((r) => r.streamId === "secondary");
  const december = p.find((r) => r.date === "2027-12-15")!;

  it("Planner paychecks: each employer withholds on its own wages", () => {
    expect(p).toHaveLength(12);
    expect(sum(p, (r) => r.ssWithholding)).toBe(11922.6);
    expect(sum(s, (r) => r.ssWithholding)).toBe(4650);
    expect(sum(rows, (r) => r.ssWithholding)).toBe(16572.6);
    // The second employer never stops because of the first employer's wages.
    expect(s.every((r) => r.ssWithholding === 387.5)).toBe(true);
    // Regular Medicare continues all year; the 0.9% is the primary employer's alone.
    expect(p.every((r) => r.medicareWithholding >= 422.92)).toBe(true);
    expect(sum(p, (r) => r.payrollTax!.additionalMedicare)).toBe(1350);
    expect(sum(s, (r) => r.payrollTax!.additionalMedicare)).toBe(0);
  });

  it("December 15 primary paycheck: Planner", () => {
    expect(december.ssWithholding).toBe(0);
    expect(december.medicareWithholding).toBe(685.42);
    expect(december.netAmount).toBe(23081.25);
  });

  it("December 15 primary paycheck: annual preview and anticipated credit", () => {
    const preview = buildAnnualFinancialPreview({ taxYear: 2027, filingStatus: "single", paychecks: rows, streams: [primary, secondary], companies });
    const row = preview.paychecks.find((r) => r.streamId === "primary" && r.date === "2027-12-15")!;
    expect(row.socialSecurity).toBe(0);
    expect(row.medicare).toBe(685.42);
    expect(row.expectedDeposits).toBe(23081.25);
    const hospital = preview.companies.find((c) => c.companyKey === "c1")!;
    expect(hospital.socialSecurity).toBe(11922.6);
    expect(preview.payrollTax.employers.find((e) => e.key === "c1")!.socialSecurityWithheld).toBe(11922.6);
    expect(preview.payrollTax.employers.find((e) => e.key === "c2")!.socialSecurityWithheld).toBe(4650);
    expect(preview.payrollTax.employers.find((e) => e.key === "c1")!.additionalMedicareWithheld).toBe(1350);
    // A federal return credit for the taxpayer — never part of a deposit.
    expect(preview.anticipatedExcessSocialSecurityCredit).toBe(4650);
    expect(preview.annual.expectedDeposits).toBe(sum(rows, (r) => r.netAmount));
  });

  it("December 15 primary paycheck: manual and in-app conversion", () => {
    const fields = buildOccurrenceLedgerFields(december as any);
    expect(fields.ss_withholding).toBe(0);
    expect(fields.medicare_withholding).toBe(685.42);
    expect(fields.deposited_amount).toBe(23081.25);
    expect(fields.federal_withholding).toBe(5400);
  });

  it("December 15 primary paycheck: scheduled conversion", () => {
    // The job records paychecks in pay-date order, carrying the employer's year-to-date forward.
    const baseline = { actualWages: 0, actualSocialSecurityWithheld: 0 };
    let last: any;
    for (const date of payDatesInYear(primary, 2027)) {
      const occ = applyFsa({ ...resolveOccurrence(primary, undefined, date), type: "paycheck" }, {}, true);
      last = applyPayrollTax(occ, { w2: true, baseline });
      const fields = ledgerFields(last, false);
      const planner = p.find((r) => r.date === date)!;
      expect([date, fields.ss_withholding, fields.medicare_withholding, fields.deposited_amount])
        .toEqual([date, planner.ssWithholding, planner.medicareWithholding, planner.netAmount]);
      baseline.actualWages += last.ficaWages;
      baseline.actualSocialSecurityWithheld += fields.ss_withholding;
    }
    const fields = ledgerFields(last, false);
    expect(fields.ss_withholding).toBe(0);
    expect(fields.medicare_withholding).toBe(685.42);
    expect(fields.deposited_amount).toBe(23081.25);
    expect(Math.round(baseline.actualSocialSecurityWithheld * 100) / 100).toBe(11922.6);
  });
});

describe("independent employer Social Security limits", () => {
  // Hospital: two schedules (a raise from July) share one accumulator and reach the base in August.
  const hospitalEarly = w2({ id: "h1", company: "Hospital", source_id: "h", start_date: "2027-01-08", end_date: "2027-06-30", pay_frequency: "biweekly" }, 12000, 2000);
  const hospitalRaise = w2({ id: "h2", company: "Hospital", source_id: "h", start_date: "2027-07-09", pay_frequency: "biweekly" }, 13000, 2200);
  // Group: reaches the base in October. Clinic: never. Spouse: counted on their own.
  const group = w2({ id: "g", company: "Group", source_id: "g", start_date: "2027-01-31" }, 20000, 3500);
  const clinic = w2({ id: "c", company: "Clinic", source_id: "c", start_date: "2027-01-10" }, 4000, 300);
  const spouse = w2({ id: "sp", company: "School", source_id: "sp", start_date: "2027-01-25", ui_income_subtype: "w2_partner" }, 9000, 900);
  const all = [hospitalEarly, hospitalRaise, group, clinic, spouse];
  const rows = generate(all, 2027);
  const of = (...ids: string[]) => rows.filter((r) => ids.includes(r.streamId));
  const stopsOn = (list: any[]) => list.find((r) => r.payrollTax.socialSecurityCeilingApplied)?.date ?? null;

  it("employers reach the limit at different times; one never does", () => {
    const hospital = of("h1", "h2");
    expect(sum(hospital, (r) => r.ssWithholding)).toBe(11922.6);
    expect(sum(of("g"), (r) => r.ssWithholding)).toBe(11922.6);
    expect(stopsOn(hospital)).toBe("2027-08-06");
    expect(stopsOn(of("g"))).toBe("2027-10-28");
    expect(stopsOn(of("c"))).toBeNull();
    expect(sum(of("c"), (r) => r.ssWithholding)).toBe(12 * 248);
    expect(sum(of("sp"), (r) => r.ssWithholding)).toBe(12 * 558);
  });

  it("the crossing paycheck withholds only on the wages left, then zero until the next year", () => {
    const hospital = of("h1", "h2");
    const i = hospital.findIndex((r) => r.date === "2027-08-06");
    const before = hospital.slice(0, i).reduce((s2, r) => s2 + r.grossAmount, 0);
    expect(hospital[i].ssWithholding).toBeCloseTo((192300 - before) * 0.062, 1);
    expect(hospital.slice(i + 1).every((r) => r.ssWithholding === 0)).toBe(true);
    // The raise did not restart the employer's count, and the next year starts again.
    expect(of("h2")[0].ssWithholding).toBe(806);
    expect(generate(all, 2028).every((r) => r.payrollTax === undefined || r.ssWithholding === r.payrollTax.savedSocialSecurity)).toBe(true);
  });

  it("excess withholding is a per-taxpayer return credit, not paycheck cash", () => {
    const preview = buildAnnualFinancialPreview({
      taxYear: 2027, filingStatus: "married_filing_jointly", paychecks: rows, streams: all,
      companies: [
        { id: "h", name: "Hospital", companyType: "w2" }, { id: "g", name: "Group", companyType: "w2" },
        { id: "c", name: "Clinic", companyType: "w2" }, { id: "sp", name: "School", companyType: "w2", employeeRole: "spouse" },
      ],
    });
    const me = preview.payrollTax.taxpayers.find((t) => t.taxpayer === "primary")!;
    const partner = preview.payrollTax.taxpayers.find((t) => t.taxpayer === "spouse")!;
    expect(me.anticipatedExcessSocialSecurityCredit).toBe(Math.round((11922.6 + 12 * 248) * 100) / 100);
    expect(partner.anticipatedExcessSocialSecurityCredit).toBe(0);
    expect(preview.annual.expectedDeposits).toBe(sum(rows, (r) => r.netAmount));
  });

  it("recorded wages continue the count and are never counted twice", () => {
    const entries = [
      { id: "e1", income_date: "2027-03-01", company: "Group", source_id: "g", paycheck_amount: 180000, income_type: "w2", status: "received", ss_withholding: 11160 },
    ];
    expect(plannedPayrollBaselines(entries as any, all, 2027)).toEqual([{ key: "g", actualWages: 180000, actualSocialSecurityWithheld: 11160 }]);
    const conversions = [{ stream_id: "g", bonus_event_id: null, occurrence_date: "2027-01-31", status: "converted", income_entry_id: "e1" }];
    const withActuals = generate([group], 2027, entries, conversions);
    const planned = withActuals.filter((r) => r.matchStatus === "active");
    // $12,300 of the base is left: the first planned paycheck takes it, the rest withhold nothing.
    expect(planned[0].ssWithholding).toBe(762.6);
    expect(planned.slice(1).every((r) => r.ssWithholding === 0)).toBe(true);
    // The recorded occurrence keeps its own amounts.
    expect(withActuals.find((r) => r.matchStatus === "converted")!.payrollTax).toBeUndefined();
  });

  it("a paycheck edited by hand keeps its amounts but its wages still count", () => {
    const edited = { id: "o", stream_id: "g", override_date: "2027-02-28", new_date: null, action: "modify", paycheck_amount: 150000,
      taxes_withheld: 40000, retirement_401k: 0, pre_tax_deductions: 0, federal_withholding: 30000, ss_withholding: 9300, medicare_withholding: 700, notes: "" };
    const list = generate([group], 2027, [], [], [edited]);
    const feb = list.find((r) => r.date === "2027-02-28")!;
    expect([feb.ssWithholding, feb.medicareWithholding]).toEqual([9300, 700]);
    expect(list.find((r) => r.date === "2027-04-28")!.ssWithholding).toBe(142.6);
    expect(list.find((r) => r.date === "2027-05-28")!.ssWithholding).toBe(0);
  });
});

describe("effective-dated compensation change", () => {
  it("$5,000 → $6,000 recalculates automatic Social Security and Medicare", () => {
    const before = { paycheck_amount: 5000, federal_withholding: 600, ss_withholding: 310, medicare_withholding: 72.5, taxes_withheld: 982.5 };
    const next = { ...before, paycheck_amount: 6000 };
    expect(rescaleAutomaticPayrollTax(before, next)).toEqual({ ss_withholding: 372, medicare_withholding: 87, taxes_withheld: 1059 });
  });
  it("amounts the user entered are left alone", () => {
    const before = { paycheck_amount: 5000, federal_withholding: 600, ss_withholding: 250, medicare_withholding: 72.5, taxes_withheld: 922.5 };
    expect(rescaleAutomaticPayrollTax(before, { ...before, paycheck_amount: 6000 })).toEqual({ medicare_withholding: 87, taxes_withheld: 937 });
    expect(rescaleAutomaticPayrollTax(before, { ...before, paycheck_amount: 6000, medicare_withholding: 80 })).toEqual({});
  });
});

describe("recurrence parity", () => {
  const ymd = (d: Date) => format(d, "yyyy-MM-dd");
  it("a January 31 monthly schedule pays February 28 and March 28 in the Planner and the scheduled job", () => {
    const planner = payDatesInYear({ start_date: "2027-01-31", pay_frequency: "monthly" }, 2027).slice(0, 3);
    expect(planner).toEqual(["2027-01-31", "2027-02-28", "2027-03-28"]);
    const job = [parseISO("2027-01-31")];
    for (let i = 0; i < 2; i++) job.push(nextRecurringPayDate(job[i], "monthly", null));
    expect(job.map(ymd)).toEqual(planner);
    expect(ymd(nextPayDate(parseISO("2027-01-31"), "monthly"))).toBe("2027-02-28");
  });
  it("matches the previous Planner rule for every frequency", () => {
    const previous = (d: Date, f: string, c?: number) =>
      f === "weekly" ? addWeeks(d, 1) : f === "monthly" ? addMonths(d, 1) : f === "quarterly" ? addMonths(d, 3)
        : f === "annual" ? addMonths(d, 12) : f === "custom" ? addDays(d, c || 14) : addWeeks(d, 2);
    for (const anchor of ["2026-01-29", "2026-01-30", "2026-01-31", "2026-03-31", "2026-11-30", "2027-12-31", "2028-02-29", "2026-03-07", "2026-10-30"]) {
      for (const [f, c] of [["weekly"], ["biweekly"], ["monthly"], ["quarterly"], ["annual"], ["custom", 10]] as Array<[string, number?]>) {
        let a = parseISO(anchor), b = parseISO(anchor);
        for (let i = 0; i < 30; i++) {
          a = previous(a, f, c); b = nextRecurringPayDate(b, f, c);
          expect([anchor, f, ymd(b)]).toEqual([anchor, f, ymd(a)]);
        }
      }
    }
  });
});

describe("annual and company totals from dated paychecks", () => {
  const grossByStream = (streams: any[], year: number) => {
    const preview = buildAnnualFinancialPreview({
      taxYear: year, filingStatus: "single", paychecks: generate(streams, year), streams,
      companies: [{ id: "c1", name: "Hospital", companyType: "w2" }],
      includeStatuses: ["active", "past_due", "suggested", "matched", "converted"],
    });
    const out: Record<string, number> = {};
    for (const r of preview.paychecks) out[r.streamId] = (out[r.streamId] || 0) + r.grossCompensation;
    return { out, preview };
  };

  it("27 biweekly payments of $10,000 total $270,000", () => {
    const s = w2({ id: "bw", pay_frequency: "biweekly", start_date: "2027-01-01" }, 10000, 2000);
    const { out, preview } = grossByStream([s], 2027);
    expect(out.bw).toBe(270000);
    expect(preview.annual.grossCompensation).toBe(270000);
    expect(preview.companies[0].paycheckCount).toBe(27);
    expect(sum(preview.months, (m) => m.grossCompensation)).toBe(270000);
  });

  it("an effective-dated schedule with twelve $6,000 payments totals $72,000", () => {
    const old = w2({ id: "old", start_date: "2026-01-15", end_date: "2026-12-31" }, 5000, 600);
    const successor = w2({ id: "new", start_date: "2027-01-15" }, 6000, 700);
    const { out, preview } = grossByStream([old, successor], 2027);
    expect((out.old || 0) + out.new).toBe(72000);
    expect(preview.companies).toHaveLength(1);
    expect(preview.companies[0].grossCompensation).toBe(72000);
    expect(preview.annual.grossCompensation).toBe(72000);
  });

  it("a confirmed recorded paycheck replaces its projection; employer money never reduces take-home", () => {
    const s = w2({ id: "m", employer_retirement_contribution: 400 }, 6000, 700);
    const entry = { id: "e1", income_date: "2027-01-15", company: "Hospital", source_id: "c1", paycheck_amount: 6500, income_type: "w2", status: "received",
      federal_withholding: 800, state_withholding: 0, ss_withholding: 403, medicare_withholding: 94.25, retirement_401k: 0, pre_tax_deductions: 0,
      healthcare_deduction: 0, hsa_contribution: 0, deposited_amount: 5202.75, needs_review: false, origin_planner_conversion_id: "pc1" };
    const conversions = [{ stream_id: "m", bonus_event_id: null, occurrence_date: "2027-01-15", status: "converted", income_entry_id: "e1" }];
    const paychecks = generate([s], 2027, [entry], conversions);
    const preview = buildAnnualFinancialPreview({
      taxYear: 2027, filingStatus: "single", paychecks, streams: [s], companies: [{ id: "c1", name: "Hospital", companyType: "w2" }],
      includeStatuses: ["active", "converted"], incomeEntries: [entry] as any, conversions: conversions as any,
    });
    expect(preview.paychecks).toHaveLength(12);
    expect(preview.annual.grossCompensation).toBe(6500 + 11 * 6000);
    expect(preview.paychecks[0].recorded).toBe(true);
    expect(preview.annual.employerRetirement).toBe(11 * 400);
    expect(preview.paychecks[1].expectedDeposits).toBe(6000 - 700 - 372 - 87);
  });
});

describe("shared rules", () => {
  it("the shared wage-base table matches the app's tax-year tables", () => {
    for (const year of SUPPORTED_TAX_YEARS) expect(socialSecurityWageBaseFor(year)).toBe(getTaxYearConfig(year).ssWageBase);
    expect(socialSecurityWageBaseFor(2031)).toBeNull();
  });
  it("estimated amounts still sum to exactly 6.2% of wages up to the base", () => {
    const paychecks = payDatesInYear({ start_date: "2027-01-08", pay_frequency: "biweekly" }, 2027)
      .map((date) => ({ date, employerKey: "a", ficaWages: 75000 / 26 }));
    expect(walkPayrollTax({ wageBase: 192300, paychecks }).employers[0].projectedSocialSecurityWithheld).toBe(4650);
  });
});
