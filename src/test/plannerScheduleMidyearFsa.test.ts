import { describe, expect, it } from "vitest";
import { plannerFsaNotes, readPlannerFsa } from "@/lib/fsaDeductions";
import { planCompensationChange } from "@/lib/annualEmploymentPlan";
import { resolvePaycheckFieldVisibility } from "@/lib/paycheckFieldVisibility";
import { plannerOtherPreTax, plannerPreTaxTotal, resolvePlannerScheduleFields } from "@/lib/plannerScheduleFields";
import { generateProjectedPaychecks, getProjectedTotals, type ProjectedIncomeStream } from "@/hooks/useProjectedIncome";
import { buildOccurrenceLedgerFields } from "@/lib/plannerOccurrenceLedger";
import { applyFsa, applyPayrollTax, ledgerFields, resolveOccurrence } from "../../supabase/functions/planner-convert-daily/calc";

const YEAR = 2027;
const base = { id: "a", company: "Hospital", company_type: "w2", source_id: "co", ui_income_subtype: "w2_user", pay_frequency: "monthly", start_date: "2027-01-15",
  end_date: null, paycheck_amount: 10000, taxes_withheld: 1500, federal_withholding: 1500, state_withholding: 0, ss_withholding: 0, medicare_withholding: 0,
  retirement_401k: 0, employer_retirement_contribution: 0, healthcare_deduction: 0, hsa_contribution: 0, additional_tax_reserve: 0,
  is_active: true, include_in_tax: true, custom_interval_days: null,
  // $200 dependent care FSA each paycheck plus $50 of other pre-tax deductions.
  pre_tax_deductions: plannerPreTaxTotal(50, 0, { dependent_care: 200 }), notes: plannerFsaNotes("", { dependent_care: 200 }) } as unknown as ProjectedIncomeStream;

/** What the editor saves for "Dependent Care FSA $400, changes start July 1": other pre-tax is kept, the FSA part is replaced. */
function midyearChange() {
  const plan = planCompensationChange({ stream: base as any, effectiveDate: "2027-07-01" });
  if (plan.ok === false) throw new Error(plan.reason);
  const other = plannerOtherPreTax(base.pre_tax_deductions, 0, readPlannerFsa(base.notes));
  const included = { dependent_care: 400 };
  const successor = { ...base, id: "b", start_date: plan.successorStartDate, pre_tax_deductions: plannerPreTaxTotal(other, 0, included), notes: plannerFsaNotes(base.notes || "", included) } as ProjectedIncomeStream;
  const earlier = { ...base, end_date: plan.endExisting.end_date } as ProjectedIncomeStream;
  return { plan, other, earlier, successor };
}
const project = (streams: ProjectedIncomeStream[]) =>
  generateProjectedPaychecks(streams, [], [], [], [], [], undefined, null, undefined, {}, YEAR).sort((x, y) => x.date.localeCompare(y.date));

describe("Planner recurring paycheck editor: midyear dependent care FSA change", () => {
  it("keeps the unrelated pre-tax amount and starts on the next pay date", () => {
    const { plan, other, earlier, successor } = midyearChange();
    expect(other).toBe(50);
    expect(plan.successorStartDate).toBe("2027-07-15");
    expect(earlier.end_date).toBe("2027-07-14");
    expect(successor.pre_tax_deductions).toBe(450);
  });

  it("updates take-home pay and taxes from the change date only", () => {
    const { earlier, successor } = midyearChange();
    const before = project([base]);
    const after = project([earlier, successor]);
    expect(after).toHaveLength(12);
    const first = after.filter((p) => p.date < "2027-07-15");
    const later = after.filter((p) => p.date >= "2027-07-15");
    expect(first).toHaveLength(6);
    expect(later).toHaveLength(6);
    // Earlier paychecks are exactly what they were.
    first.forEach((p, i) => {
      expect(p.fsaDeductions?.dependent_care).toBe(200);
      expect(p.preTaxDeductions).toBe(250);
      expect(p.netAmount).toBe(before[i].netAmount);
    });
    // Later paychecks: $200 more FSA, Social Security and Medicare fall with the wages (7.65% of $200 = $15.30).
    later.forEach((p, i) => {
      const was = before[i + 6];
      expect(p.fsaDeductions?.dependent_care).toBe(400);
      expect(p.preTaxDeductions).toBe(450);
      const fica = (x: typeof p) => (x.ssWithholding ?? 0) + (x.medicareWithholding ?? 0);
      expect(fica(was) - fica(p)).toBeCloseTo(15.3, 2);
      expect(was.netAmount - p.netAmount).toBeCloseTo(200 - 15.3, 2);
    });
    // Year: federal taxable wages fall by 6 × $200, counted once.
    const companies = [{ id: "co", companyType: "w2" }];
    const tBefore = getProjectedTotals(before, [base], companies);
    const tAfter = getProjectedTotals(after, [earlier, successor], companies);
    expect(tAfter.w2Income).toBe(tBefore.w2Income);
    expect(tAfter.preTaxDeductions - tBefore.preTaxDeductions).toBeCloseTo(1200, 2);
    expect(tAfter.section125Deductions - tBefore.section125Deductions).toBeCloseTo(1200, 2);
    expect(tBefore.netIncome - tAfter.netIncome).toBeCloseTo(6 * (200 - 15.3), 2);
  });

  it("records later paychecks with the new amount, by hand and in the daily job", () => {
    const { earlier, successor } = midyearChange();
    const after = project([earlier, successor]);
    for (const [date, stream, fsa, preTax] of [["2027-06-15", earlier, 200, 250], ["2027-08-15", successor, 400, 450]] as const) {
      const p = after.find((x) => x.date === date)!;
      const client = buildOccurrenceLedgerFields(p);
      expect(client).toMatchObject({ fsa_dependent_care: fsa, pre_tax_deductions: preTax, deposited_amount: p.netAmount });
      const daily = ledgerFields(applyPayrollTax(applyFsa(resolveOccurrence(stream as any, undefined, date), { fsa_deductions: {} }, true), { w2: true }), false);
      expect(daily).toMatchObject({ fsa_dependent_care: fsa, pre_tax_deductions: preTax, deposited_amount: client.deposited_amount });
    }
  });

  it("shows fields the employer enables or the schedule carries, and nothing else", () => {
    const off = { pre_tax_deductions: false, hsa_contribution: false, healthcare_deduction: false, after_tax_deductions: false };
    const visibility = resolvePaycheckFieldVisibility({ filingType: "w2" as any, advancedFieldVisibility: off });
    expect(visibility.show("hsa_contribution")).toBe(false);
    const carried = resolvePlannerScheduleFields({ visibility, saved: { ...base, hsa_contribution: 150 } as any, isW2: true });
    expect(carried.fields.hsa_contribution).toBe(true);
    expect(carried.fields.pre_tax_deductions).toBe(true); // $50 other pre-tax carried
    expect(carried.fields.healthcare_deduction).toBe(false);
    expect(carried.fsaKinds).toEqual(["dependent_care"]);
    // A new schedule follows Company Settings only.
    const fresh = resolvePlannerScheduleFields({ visibility, saved: null, isW2: true });
    expect(fresh.carried).toEqual([]);
    expect(fresh.fsaKinds).toEqual([]);
  });
});
