/**
 * Retirement settings simplification: funding methods are chosen once in
 * Company Settings and applied to new payments; entry forms show amounts only;
 * saved payments keep their own funding; tax labels say Pre-tax / Post-tax.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TOGGLE_OPTIONS_BY_TYPE } from "@/lib/filingTypes";
import {
  EMPLOYEE_FUNDING_LABELS, EMPLOYER_FUNDING_LABELS, EMPLOYEE_RETIREMENT_FUNDING_KEY, employerFundingSettingsPatch,
  resolveFormFunding, resolveRetirementFundingDefaults,
} from "@/lib/paymentCashTreatment";

describe("terminology", () => {
  it("names the pension field 'Mandatory employee retirement / pension contribution' and uses no 'after-tax' label", () => {
    for (const type of ["w2", "scorp_w2"] as const) {
      const labels = TOGGLE_OPTIONS_BY_TYPE[type].map((o) => o.label);
      expect(labels).toContain("Mandatory employee retirement / pension contribution");
      expect(labels).toContain("Other post-tax deductions");
    }
    const all = Object.values(TOGGLE_OPTIONS_BY_TYPE).flat().map((o) => o.label).join("|");
    expect(all).not.toMatch(/after[- ]tax/i);
  });

  it("funding labels separate payroll deductions from separately funded contributions", () => {
    expect(EMPLOYEE_FUNDING_LABELS.deducted).toMatch(/^Payroll deduction/);
    expect(EMPLOYEE_FUNDING_LABELS.after).toMatch(/^Funded separately/);
    expect(EMPLOYER_FUNDING_LABELS.deducted).toMatch(/^Payroll deduction/);
    expect(EMPLOYER_FUNDING_LABELS.after).toMatch(/^Funded separately/);
    expect(EMPLOYER_FUNDING_LABELS.addition).toMatch(/in addition to my pay/);
  });
});

describe("entry forms no longer offer funding dropdowns", () => {
  it.each(["src/pages/PersonalIncome.tsx", "src/pages/ProjectedIncome.tsx", "src/pages/BusinessActivity.tsx"])("%s", (file) => {
    expect(readFileSync(file, "utf8")).not.toContain("RetirementFundingSelect");
  });
  it("Company Settings keeps both funding settings", () => {
    const settings = readFileSync("src/pages/Settings.tsx", "utf8");
    expect(settings).toContain("settings-company-employee_retirement_funding");
    expect(settings).toContain("settings-company-employer_retirement_funding");
  });
});

describe("funding follows the company for new payments and the payment for saved ones", () => {
  const company = { employer_retirement_contribution: true, [EMPLOYEE_RETIREMENT_FUNDING_KEY]: "after", ...employerFundingSettingsPatch("deducted") };
  const untouched = { employee: "" as const, employer: "" as const };

  it("a new payment takes the company's funding methods with nothing picked in the form", () => {
    const defaults = resolveRetirementFundingDefaults("w2", company);
    expect(defaults).toEqual({ employee: "after", employer: "deducted" });
    const r = resolveFormFunding({ chosen: untouched, defaults, employeeAmount: 500, employerAmount: 250 });
    expect(r.effective).toEqual({ ee: "after", er: "deducted" });
    expect(r.toSave).toEqual({ ee: "after", er: "deducted" });
  });

  it("a saved payment keeps its own methods after Company Settings change", () => {
    const saved = { ee: "deducted" as const, er: "addition" as const };
    // Editing passes no company defaults, whatever the company now says.
    const r = resolveFormFunding({ chosen: untouched, saved, defaults: null, employerReduces: true, employeeAmount: 500, employerAmount: 250 });
    expect(r.effective).toEqual(saved);
    expect(r.toSave).toEqual(saved);
  });

  it("a legacy saved payment with no methods is not given the new company default", () => {
    const r = resolveFormFunding({ chosen: untouched, saved: null, defaults: null, employerReduces: false, employeeAmount: 500, employerAmount: 250 });
    expect(r.effective).toEqual({ ee: "deducted", er: "addition" });
    expect(r.toSave).toBeUndefined();
  });
});
