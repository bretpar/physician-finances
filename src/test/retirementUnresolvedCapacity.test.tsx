/**
 * Release QA follow-up: retirement money recorded on an unconfirmed merged
 * payment is held against contribution limits (never deducted), shown apart
 * from counted money, and released or counted once the record is resolved.
 */
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { computeRetirementRoomView } from "@/lib/retirementRoomView";
import { buildPlannerHistory, sumAwaiting, sumRows } from "@/lib/retirementPlannerView";
import { describeReservedCapacity, reserveUnresolvedForCapacity, splitReservedContribution, unresolvedReserve } from "@/lib/retirementUnresolved";
import type { UncountedRetirementRecord } from "@/lib/taxRecordSelection";
import { RetirementPlanner } from "@/components/retirement/RetirementPlanner";
import AgiReconciliationPanel from "@/components/tax-breakdown/AgiReconciliationPanel";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { TaxBreakdownResult } from "@/hooks/useTaxBreakdown";

const record = (over: Partial<UncountedRetirementRecord> = {}): UncountedRetirementRecord => ({
  incomeEntryId: "may7", companyId: "wwep", companyName: "WWEP", date: "2026-05-07", employee: 750, employer: 0,
  reason: "merged_payment_unconfirmed", ...over,
});
const companies = [
  { id: "va", name: "Veterans Affairs", companyType: "w2" },
  { id: "wwep", name: "WWEP", companyType: "w2" },
];
const counted = { incomeEntryId: "counted", companyId: "va", employee: 13_535.88, employer: 0, wages: 150_000, date: "2026-06-01", scheduled: false };
const may7 = { incomeEntryId: "may7", companyId: "wwep", employee: 750, employer: 0, wages: 6_840, date: "2026-05-07", scheduled: false };
const planned = { incomeEntryId: "planner:s:2026-12-24", companyId: "va", employee: 1_449.72, employer: 0, wages: 12_000, date: "2026-12-24", scheduled: true };

function room(paychecks: any[], records: UncountedRetirementRecord[]) {
  return computeRetirementRoomView({
    taxYear: 2026, companies, paychecks: reserveUnresolvedForCapacity(paychecks, records), standalone: [],
    ira: { traditionalContributed: 0, rothContributed: 0 }, includeProjection: true,
  });
}
const meter = (view: ReturnType<typeof room>, records: UncountedRetirementRecord[]) => {
  const share = splitReservedContribution(view.engine.employee402g.contributed, unresolvedReserve(records).employee);
  const projected = view.engineProjected!.employee402g;
  return { ...share, limit: view.engine.employee402g.limit, scheduled: projected.contributed - view.engine.employee402g.contributed, remaining: projected.remaining };
};

describe("conservative retirement capacity for unresolved contributions", () => {
  it("holds the unresolved $750 against the $24,500 limit: $8,764.40 remaining", () => {
    const m = meter(room([counted, may7, planned], [record()]), [record()]);
    expect(m.limit).toBe(24_500);
    expect(m.counted).toBeCloseTo(13_535.88, 2);
    expect(m.awaiting).toBe(750);
    expect(m.scheduled).toBeCloseTo(1_449.72, 2);
    expect(m.remaining).toBeCloseTo(8_764.40, 2);
    expect(m.counted + m.awaiting + m.scheduled + m.remaining).toBeCloseTo(24_500, 2);
  });

  it("without the reserve the room would be overstated by exactly the unresolved amount", () => {
    const m = meter(room([counted, planned], []), []);
    expect(m.remaining).toBeCloseTo(9_514.40, 2);
  });

  it("resolution, confirmed: the amount moves from awaiting to counted and room does not change", () => {
    const m = meter(room([counted, may7, planned], []), []);
    expect(m.counted).toBeCloseTo(14_285.88, 2);
    expect(m.awaiting).toBe(0);
    expect(m.remaining).toBeCloseTo(8_764.40, 2);
  });

  it("resolution, corrected: removing the retirement amount releases the reserved room", () => {
    const corrected = { ...may7, employee: 0 };
    const m = meter(room([counted, corrected, planned], []), []);
    expect(m.counted).toBeCloseTo(13_535.88, 2);
    expect(m.awaiting).toBe(0);
    expect(m.remaining).toBeCloseTo(9_514.40, 2);
  });

  it("reserves employer money and the shared annual-additions total once, and adds no compensation", () => {
    const records = [record({ employer: 400 })];
    const reserved = reserveUnresolvedForCapacity([counted, { ...may7, employer: 400 }], records);
    expect(reserved.map((p) => p.wages)).toEqual([150_000, 0]);
    const view = room([counted, { ...may7, employer: 400 }], records);
    const wwep = view.engine.plans.filter((p) => p.companyId === "wwep");
    expect(wwep.reduce((s, p) => s + p.employerContribution, 0)).toBe(400);
    expect(wwep.reduce((s, p) => s + p.totalAdditions, 0)).toBe(1_150);
    expect(view.engine.plans.reduce((s, p) => s + p.totalAdditions, 0)).toBeCloseTo(13_535.88 + 1_150, 2);
    expect(unresolvedReserve(records, new Set(["wwep"]))).toEqual({ employee: 750, employer: 400 });
    expect(unresolvedReserve(records, new Set(["va"]))).toEqual({ employee: 0, employer: 0 });
    expect(splitReservedContribution(400, 400)).toEqual({ counted: 0, awaiting: 400 });
  });

  it("never reports more awaiting than the limit bucket holds, and explains the reserve", () => {
    expect(splitReservedContribution(500, 750)).toEqual({ counted: 0, awaiting: 500 });
    expect(describeReservedCapacity(0, String)).toBeNull();
    expect(describeReservedCapacity(750, (n) => `$${n}`)).toMatch(/\$750 is recorded on a payment that is not verified yet.*held against this limit.*not counted as a deduction/);
  });
});

describe("WWEP employee contribution history subtotals", () => {
  const args = {
    taxYear: 2026, todayISO: "2026-12-17", companies: [{ id: "wwep", companyType: "1099_schedule_c" }],
    paychecks: [
      { id: "p1", companyId: "wwep", date: "2026-03-05", employee: 1_475, employer: 0 },
      { id: "p2", companyId: "wwep", date: "2026-08-06", employee: 1_500, employer: 0 },
      { id: "may7", companyId: "wwep", date: "2026-05-07", employee: 750, employer: 0 },
    ],
    scheduledPaychecks: [],
    standalone: [{ id: "oct9", companyId: "wwep", accountType: "401k", accountLabel: "401(k)", contributionType: "employee", frequency: "one_time", date: "2026-10-09", perContribution: 500, actual: 500, scheduled: 0 }],
  };

  it("counted $3,475, awaiting verification $750, total recorded $4,225, every record kept", () => {
    const rows = buildPlannerHistory({ ...args, awaitingVerificationIds: ["may7"] }).filter((r) => r.category === "employee");
    expect(sumRows(rows, false)).toBe(3_475);
    expect(sumAwaiting(rows)).toBe(750);
    expect(sumRows(rows, false) + sumAwaiting(rows)).toBe(4_225);
    expect(rows.map((r) => r.recordId).sort()).toEqual(["may7", "oct9", "p1", "p2"]);
    const pending = rows.find((r) => r.recordId === "may7")!;
    expect([pending.amount, pending.awaitingVerification]).toEqual([750, true]);
    expect(pending.reviewNote).toMatch(/Awaiting verification/);
  });

  it("once resolved, the same record is counted and nothing is awaiting", () => {
    const rows = buildPlannerHistory(args).filter((r) => r.category === "employee");
    expect([sumRows(rows, false), sumAwaiting(rows)]).toEqual([4_225, 0]);
    expect(rows.some((r) => r.reviewNote)).toBe(false);
  });
});

describe("planner presentation", () => {
  it("shows counted, awaiting, scheduled and cautious remaining room with the reason", () => {
    const records = [record()];
    const view = room([counted, may7, planned], records);
    const history = buildPlannerHistory({
      taxYear: 2026, todayISO: "2026-12-17", companies: companies.map((c) => ({ id: c.id, companyType: c.companyType })),
      paychecks: [counted, may7].map((p) => ({ id: p.incomeEntryId, companyId: p.companyId, date: p.date, employee: p.employee, employer: 0 })),
      scheduledPaychecks: [], standalone: [], awaitingVerificationIds: ["may7"],
    });
    render(<MemoryRouter><RetirementPlanner room={view} history={history} unresolved={records} hasPlannerAccess
      companyName={(id) => companies.find((c) => c.id === id)?.name ?? null} /></MemoryRouter>);
    const section = screen.getByTestId("planner-employee");
    expect(section.textContent).toContain("Contributed$13,536");
    expect(section.textContent).toContain("Awaiting verification$750");
    expect(section.textContent).toContain("Scheduled$1,450");
    expect(section.textContent).toContain("Remaining$8,764");
    expect(screen.getByTestId("retirement-awaiting-note").textContent).toMatch(/held against this limit/);
    expect(screen.getByTestId("retirement-planner-summary").textContent).toContain("$13,536 contributed · $750 awaiting verification");
    fireEvent.click(screen.getByText("Contributions by job"));
    expect(section.textContent).toContain("$0 contributed · $750 awaiting verification · $750 total recorded");
  });

  it("shows no awaiting column or note when nothing is unresolved", () => {
    const view = room([counted, may7, planned], []);
    render(<MemoryRouter><RetirementPlanner room={view} history={[]} hasPlannerAccess companyName={() => "x"} /></MemoryRouter>);
    expect(screen.getByTestId("planner-employee").textContent).toContain("Contributed$14,286");
    expect(screen.queryByText("Awaiting verification")).toBeNull();
    expect(screen.queryByTestId("retirement-awaiting-note")).toBeNull();
  });
});

describe("320 px layout", () => {
  it("expanded retirement rows let the amount drop below a label that keeps whole words", () => {
    const data = {
      mode: "actual", totalReturnIncomeBeforeAdjustments: 200_000, w2PreTaxDeductions: 0, w2TaxableIncomeBase: 0,
      preTaxDeductions: 0, retirement401k: 3_475, healthInsuranceDeduction: 0, studentLoanInterestDeduction: 0,
      seDeductibleHalf: 0, agi: 196_525, deductionApplied: 0, totalTaxableIncome: 196_525, plannedRetirement: 0,
      deductionSourceBreakdown: "", actualHealthInsuranceDeduction: 0, projectedHealthInsuranceDeduction: 0,
      seTax: { netSEIncome: 0, seBase: 0, total: 0 },
      retirementDetail: { selfEmployedEmployer: [], employeeByCompany: [{ companyName: "WWEP", amount: 2_975 }],
        standaloneEmployeeByCompany: [{ companyName: "WWEP", amount: 500 }], recordedNotDeducted: [{ companyName: "WWEP", amount: 750 }] },
    } as unknown as TaxBreakdownResult;
    render(<AgiReconciliationPanel data={data} />);
    fireEvent.click(screen.getByText("Retirement contributions"));
    const label = screen.getByText(/Recorded but not deducted — WWEP \(awaiting verification/);
    expect(label.className).toContain("min-w-[8.5rem]");
    expect(label.className).toContain("flex-1");
    expect(label.parentElement!.className).toContain("flex-wrap");
    const amount = label.parentElement!.lastElementChild as HTMLElement;
    expect(amount.textContent).toBe("$750.00");
    expect(amount.className).toContain("whitespace-nowrap");
    // Narrow-only spacing: the 375 px and wider layout keeps its previous padding.
    expect(label.closest('[class*="min-[375px]:p-3"]')).not.toBeNull();
  });

  it("tooltips are attached to the page body and capped to the screen width even with a fixed width", () => {
    const { container } = render(<TooltipProvider><Tooltip open><TooltipTrigger>open</TooltipTrigger>
      <TooltipContent className="max-w-xs">tip text</TooltipContent></Tooltip></TooltipProvider>);
    const content = Array.from(document.body.querySelectorAll<HTMLElement>("[data-side], [data-state]")).find((el) => el.className.includes("max-w-xs"))!;
    expect(content).toBeTruthy();
    expect(container.contains(content)).toBe(false);
    expect(content.className).toContain("max-[340px]:!max-w-[calc(100vw-1rem)]");
    expect(content.className).toContain("break-words");
  });
});
