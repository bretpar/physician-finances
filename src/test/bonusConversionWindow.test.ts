import { describe, expect, it } from "vitest";
import { rolloverScanStart } from "@/lib/plannerConversion";
import { generateYearScopedProjectedPaychecks } from "@/hooks/useProjectedIncome";
import { generateOccurrences, payrollIdentityForYear } from "../../supabase/functions/planner-convert-daily/calc";

const stream: any = {
  id: "s1", company: "Hospital", company_type: "w2", source_id: "c1", ui_income_subtype: "w2_user",
  is_active: true, include_in_tax: true, pay_frequency: "irregular", start_date: "2025-01-01",
  end_date: null, paycheck_amount: 0, taxes_withheld: 0, retirement_401k: 0,
  employer_retirement_contribution: 0, pre_tax_deductions: 0, notes: "",
};
const bonus = (frequency: string, scheduled_date: string): any => ({
  id: "b1", stream_id: "s1", amount: 1000, taxes_withheld: 100, frequency, scheduled_date,
});
function frontendDates(b: any, today: string) {
  const start = rolloverScanStart(today);
  const year = Number(today.slice(0, 4));
  const generate = (y: number) => generateYearScopedProjectedPaychecks(
    [stream], [b], [], [], [], [], undefined, null, undefined, undefined, y,
  );
  return [...(Number(start.slice(0, 4)) < year ? generate(year - 1) : []), ...generate(year)]
    .filter((p) => p.type === "bonus" && p.date >= start && p.date <= today).map((p) => p.date);
}
function dailyDates(b: any, today: string) {
  return generateOccurrences([stream], [b], [], today).filter((p) => p.type === "bonus").map((p) => p.date);
}

describe("automatic bonus conversion window", () => {
  it.each(["one-time", "annual", "quarterly"])("excludes unsupported historical %s bonus payments", (frequency) => {
    const b = bonus(frequency, "2025-01-15");
    const expected = frequency === "quarterly" ? ["2027-01-15", "2027-04-15", "2027-07-15"] : [];
    expect(dailyDates(b, "2027-07-20")).toEqual(expected);
    expect(frontendDates(b, "2027-07-20")).toEqual(expected);
  });

  it.each(["one-time", "annual", "quarterly"])("retains only the intentional year-end rollover for %s bonuses", (frequency) => {
    const b = bonus(frequency, "2026-12-31");
    expect(dailyDates(b, "2027-01-05")).toEqual(["2026-12-31"]);
    expect(frontendDates(b, "2027-01-05")).toEqual(["2026-12-31"]);
    expect(dailyDates(b, "2027-02-01")).toEqual([]);
    expect(frontendDates(b, "2027-02-01")).toEqual([]);
  });

  it("attributes a rollover bonus to its payment year, not the job's year", () => {
    const [occ] = generateOccurrences([stream], [bonus("one-time", "2026-12-31")], [], "2027-01-05");
    const companies = [{ id: "c1", name: "Hospital", employee_role: "primary", advanced_field_visibility: {
      annual_elections: { "2027": { effectiveFrom: "2027-01-01", employeeRole: "spouse" } },
    } }];
    const identity = payrollIdentityForYear(companies, [stream], Number(occ.date.slice(0, 4)));
    expect(occ.date).toBe("2026-12-31");
    expect(identity.year).toBe(2026);
    expect(identity.taxpayerForStream(stream)).toBe("primary");
    expect(payrollIdentityForYear(companies, [stream], 2027).taxpayerForStream(stream)).toBe("spouse");
  });
});