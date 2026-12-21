import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { RetirementStep } from "@/components/annual-setup/RetirementStep";
import { prefillAnnualSetupDraft, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany } from "@/lib/annualSetup";
import { setSetupSourceAction } from "@/lib/annualSetupEdits";
import { withRetirementFunding } from "@/lib/paymentCashTreatment";
import { withPayrollDetail } from "@/lib/payrollDetail";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import { buildSetupRetirementSummary } from "@/lib/annualSetupRetirement";
import { employeeDeferralExclusionLimits } from "@/lib/employeeDeferralExclusion";
import { employerRetirementReducesByStream, generateYearScopedProjectedPaychecks } from "@/hooks/useProjectedIncome";

const companies: SetupCompany[] = [
  { id: "hospital", name: "Hospital", companyType: "w2" },
  { id: "practice", name: "Practice", companyType: "1099_schedule_c" },
];
const streams: any[] = companies.map((c, i) => ({
  id: `stream-${c.id}`, source_id: c.id, company: c.name, company_type: i ? "1099" : "w2", ui_income_subtype: i ? "1099_schedule_c" : "w2_user",
  user_id: "u", organization_id: null, is_active: true, include_in_tax: true, start_date: "2026-01-01", end_date: null,
  pay_frequency: "monthly", custom_interval_days: null, paycheck_amount: 10000,
  federal_withholding: i ? 0 : 1000, taxes_withheld: i ? 0 : 1765, state_withholding: 0, ss_withholding: i ? 0 : 620, medicare_withholding: i ? 0 : 145,
  retirement_401k: 1000, employer_retirement_contribution: 300, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
  additional_tax_reserve: 0, forecast_expense_per_period: 0,
  notes: withRetirementFunding(withPayrollDetail("", { ret: { [i ? "solo_401k_employee" : "traditional_401k"]: 1000 } }), { ee: "deducted", er: i ? "after" : "addition" }),
}));

vi.mock("@/components/annual-setup/useStagedSetupYear", () => ({
  useStagedSetupYear: (draft: AnnualSetupDraft, cs: SetupCompany[]) => {
    const staged = stageAnnualSetup(draft, { streams, bonuses: [], companies: cs });
    const limits = employeeDeferralExclusionLimits(draft.targetYear, null);
    const paychecks = generateYearScopedProjectedPaychecks(staged.streams, [], [], [], [], [], employerRetirementReducesByStream(staged.streams, cs), null, undefined, undefined, draft.targetYear);
    const preview = buildAnnualFinancialPreview({ taxYear: draft.targetYear, filingStatus: "single", paychecks, streams: staged.streams, companies: cs as any, incomeEntries: [], conversions: [], employeeDeferralLimit: limits });
    const retirement = buildSetupRetirementSummary({ draft, staged, paychecks, preview, sharedLimit: limits, governmental457Limit: limits, effectiveFrom: "2027-01-01" });
    return { staged, retirement };
  },
}));
afterEach(cleanup);

function mount() {
  let draft = prefillAnnualSetupDraft({ targetYear: 2027, companies, streams, taxSettings: { filingStatus: "single" } });
  for (const s of draft.sources) draft = setSetupSourceAction(draft, s.key, "modify");
  const onChange = vi.fn();
  function Harness() {
    const [value, setValue] = useState(draft);
    return <RetirementStep draft={value} companies={companies} onChange={(next) => { onChange(next); setValue(next); }} />;
  }
  render(<MemoryRouter><Harness /></MemoryRouter>);
  return { draft, onChange };
}

describe("Page 3 compact retirement cards", () => {
  it.each(["hospital", "practice"])("inherits %s contributions, keeps one pair of amount fields, and synchronizes edits without changing classification or funding", (id) => {
    const { draft, onChange } = mount();
    const company = companies.find((c) => c.id === id)!;
    const source = draft.sources.find((s) => s.companyId === id)!;
    const card = screen.getByTestId(`setup-retirement-${source.key}`);
    const trigger = within(card).getByRole("button", { name: new RegExp(company.name) });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveTextContent("$1,000.00");
    expect(trigger).toHaveTextContent("$12,000 employee / year");
    expect(trigger).toHaveTextContent("$3,600 employer / year");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    const q = within(card);
    expect(q.getAllByRole("spinbutton")).toHaveLength(2);
    expect(q.getByTestId("setup-retirement-amount")).toHaveValue(1000);
    const employer = q.getByLabelText(id === "hospital" ? "Employer contribution each paycheck" : "Employer (business) contribution each period");
    expect(employer).toHaveValue(300);
    expect(q.getByText(id === "hospital" ? /Paid in addition to your income/ : /Funded separately after deposit/)).toBeInTheDocument();
    const advanced = q.getByRole("button", { name: /Advanced settings/ });
    expect(advanced).toHaveAttribute("aria-expanded", "false");
    const annual = within(q.getByTestId("setup-retirement-annual-preview"));
    expect(annual.getByText("$12,000")).toBeInTheDocument();
    expect(annual.getByText("$3,600")).toBeInTheDocument();
    fireEvent.change(q.getByTestId("setup-retirement-amount"), { target: { value: "1100" } });
    expect(annual.getByText("$13,200")).toBeInTheDocument();
    const edited = onChange.mock.calls.at(-1)![0].sources.find((s: any) => s.key === source.key);
    expect(edited.retirementKinds).toEqual({ [id === "hospital" ? "traditional_401k" : "solo_401k_employee"]: 1100 });
    expect(edited.retirementFunding).toEqual(source.retirementFunding);
    fireEvent.change(employer, { target: { value: "400" } });
    expect(annual.getByText("$4,800")).toBeInTheDocument();
    fireEvent.click(advanced);
    // A single plan has no second editable total, even in Advanced settings.
    expect(q.getAllByRole("spinbutton")).toHaveLength(2);
    expect(q.getByTestId("setup-retirement-plan-row")).toHaveTextContent(id === "hospital" ? "401(k)" : "Solo 401(k)");
    expect(streams.find((s) => s.source_id === id).retirement_401k).toBe(1000);
  });
});
