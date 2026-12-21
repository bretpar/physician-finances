import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { RetirementStep } from "@/components/annual-setup/RetirementStep";
import { prefillAnnualSetupDraft, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany } from "@/lib/annualSetup";
import { setSetupSourceAction } from "@/lib/annualSetupEdits";
import { withRetirementFunding } from "@/lib/paymentCashTreatment";
import { readPayrollDetail, withPayrollDetail } from "@/lib/payrollDetail";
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

function mount(transform: (draft: AnnualSetupDraft) => AnnualSetupDraft = (draft) => draft) {
  let draft = prefillAnnualSetupDraft({ targetYear: 2027, companies, streams, taxSettings: { filingStatus: "single" } });
  for (const s of draft.sources) draft = setSetupSourceAction(draft, s.key, "modify");
  draft = transform(draft);
  const onChange = vi.fn();
  function Harness() {
    const [value, setValue] = useState(draft);
    return <RetirementStep draft={value} companies={companies} onChange={(next) => { onChange(next); setValue(next); }} />;
  }
  render(<MemoryRouter><Harness /></MemoryRouter>);
  return { draft, onChange };
}

describe("Page 3 compact retirement cards", () => {
  it("edits Solo 401(k) employee and employer funding independently without changing amounts or classification", () => {
    Element.prototype.scrollIntoView = vi.fn();
    const { draft, onChange } = mount();
    const source = draft.sources.find((s) => s.companyId === "practice")!;
    const card = screen.getByTestId(`setup-retirement-${source.key}`);
    fireEvent.click(within(card).getByRole("button", { name: /Practice/ }));
    fireEvent.click(within(card).getByRole("button", { name: /Advanced settings/ }));
    expect(within(card).getByTestId("setup-retirement-employee-funding")).toHaveTextContent("Payroll deduction");
    expect(within(card).getByTestId("setup-retirement-employer-funding")).toHaveTextContent("Funded separately");
    fireEvent.keyDown(within(card).getByTestId("setup-retirement-employee-funding"), { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: "Funded separately (I contribute after I'm paid)" }));
    fireEvent.keyDown(within(card).getByTestId("setup-retirement-employer-funding"), { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: "Payroll deduction (reduces my pay)" }));
    const next = onChange.mock.calls.at(-1)![0] as AnnualSetupDraft;
    const edited = next.sources.find((s) => s.key === source.key)!;
    expect(edited.retirementFunding).toEqual({ ee: "after", er: "deducted" });
    expect(edited.retirementKinds).toEqual(source.retirementKinds);
    expect(edited.fields).toEqual(source.fields);
    const staged = stageAnnualSetup(next, { streams, bonuses: [], companies });
    const scheduled = staged.streams.find((s) => s.id === staged.streamIdBySource[source.key])!;
    expect(readPayrollDetail(scheduled.notes).fund).toEqual({ ee: "after", er: "deducted" });
    expect(readPayrollDetail(scheduled.notes).ret).toEqual({ solo_401k_employee: 1000 });
    const paychecks = generateYearScopedProjectedPaychecks(staged.streams, [], [], [], [], [], employerRetirementReducesByStream(staged.streams, companies), null, undefined, undefined, 2027);
    const p = paychecks.find((p) => p.streamId === scheduled.id)!;
    expect(p.retirement401k).toBe(1000);
    expect(p.employerRetirementContribution).toBe(300);
    expect(p.netAmount).toBe(9700);
    const activation = staged.plan.new_streams.find((s) => s.id === scheduled.id)!;
    expect(readPayrollDetail(String(activation.fields.notes)).fund).toEqual({ ee: "after", er: "deducted" });
    expect(streams.find((s) => s.source_id === "practice").employer_retirement_contribution).toBe(300);
  });

  it.each(["employee", "employer"])("supports a business with only %s contributions without assuming both", (side) => {
    const { draft } = mount((d) => ({ ...d, sources: d.sources.map((s) => s.companyId !== "practice" ? s : {
      ...s, retirementKinds: side === "employee" ? s.retirementKinds : {},
      fields: { ...s.fields, retirement: side === "employee" ? 1000 : 0, employerRetirement: side === "employer" ? 300 : 0 },
    }) }));
    const source = draft.sources.find((s) => s.companyId === "practice")!;
    const card = screen.getByTestId(`setup-retirement-${source.key}`);
    fireEvent.click(within(card).getByRole("button", { name: /Practice/ }));
    expect(within(card).getAllByRole("spinbutton")).toHaveLength(1);
    fireEvent.click(within(card).getByRole("button", { name: /Advanced settings/ }));
    expect(within(card).getByRole("button", { name: side === "employee" ? "Add employer contribution" : "Add employee contribution" })).toBeInTheDocument();
  });

  it("stamps company funding defaults on a new business schedule while draft choices win", () => {
    const cs = companies.map((c) => c.id !== "practice" ? c : { ...c, advancedFieldVisibility: { employee_retirement_funding: "after", employer_retirement_contribution: true, employer_retirement_reduces_paycheck: true } });
    let draft = prefillAnnualSetupDraft({ targetYear: 2027, companies: cs, streams: [] });
    const source = draft.sources.find((s) => s.companyId === "practice")!;
    draft = setSetupSourceAction(draft, source.key, "new");
    draft = { ...draft, sources: draft.sources.map((s) => s.key !== source.key ? s : { ...s, grossPerPaycheck: 10000, fields: { ...s.fields, retirement: 1000, employerRetirement: 300 } }) };
    const staged = stageAnnualSetup(draft, { streams: [], bonuses: [], companies: cs });
    const scheduled = staged.streams.find((s) => s.id === staged.streamIdBySource[source.key])!;
    expect(readPayrollDetail(scheduled.notes).fund).toEqual({ ee: "after", er: "deducted" });
    const revised = stageAnnualSetup({ ...draft, sources: draft.sources.map((s) => s.key !== source.key ? s : { ...s, retirementFunding: { er: "after" } }) }, { streams: [], bonuses: [], companies: cs });
    expect(readPayrollDetail(revised.streams.find((s) => s.id === revised.streamIdBySource[source.key])!.notes).fund).toEqual({ ee: "after", er: "after" });
  });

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
