import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { buildQuarterRecommendation } from "@/lib/quarterRecommendation";
import InvestmentIncome from "@/pages/InvestmentIncome";

const state = vi.hoisted(() => ({
  estimate: null as any, loading: false, failed: false, entries: [] as any[],
  add: vi.fn(), update: vi.fn(),
}));
vi.mock("@/hooks/useInvestmentIncome", async (load) => ({
  ...await load<typeof import("@/hooks/useInvestmentIncome")>(),
  useInvestmentIncomeEntries: () => ({ data: state.entries, isLoading: false }),
  useAddInvestmentIncomeEntry: () => ({ mutate: state.add }),
  useUpdateInvestmentIncomeEntry: () => ({ mutate: state.update }),
  useDeleteInvestmentIncomeEntry: () => ({ mutate: vi.fn() }),
  useConfirmInvestmentDuplicate: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/useTaxSettings", () => ({
  useTaxSettings: () => ({ data: {} }), useUpdateTaxSettings: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/useTaxEstimate", () => ({ useTaxEstimate: () => ({
  forecastEstimate: state.estimate, actualEstimate: state.estimate,
  isLoading: state.loading, inputsFailed: state.failed,
}) }));
vi.mock("@/hooks/useInvestmentPosition", () => ({ useInvestmentPosition: () => ({
  taxYear: 2026, actual: {}, fullYear: { ambiguities: [], records: [] },
}) }));

const dates = ["2026-02-01", "2026-05-01", "2026-07-01", "2026-10-01"];
// Synthetic reproduction of Codex's supplied totals (not live account data):
// positive weights sum to $100k; a loss quarter reduces old year net to $91,818.204281.
const loss = 100_000 - 100_000 * 7_640 / 8_320.79;
const transactions = [
  ...[30_000, 0, 40_000, 30_000].map((amount, i) => ({ transaction_type: "income", transaction_date: dates[i], amount })),
  { transaction_type: "expense", transaction_date: dates[1], amount: loss },
];
const target = (quarter: 1 | 2 | 3 | 4, extra = {}) => buildQuarterRecommendation({
  year: 2026, quarter, quarterMethod: "dynamic", annualTaxLiability: 7_640,
  transactions, now: new Date(2026, 0, 1), ...extra,
});

describe("quarterly allocation normalization", () => {
  it("reproduces $8,320.79 before normalization and allocates exactly $7,640 after", () => {
    expect(7_640 * 100_000 / (100_000 - loss)).toBeCloseTo(8_320.79, 2);
    const targets = ([1, 2, 3, 4] as const).map(q => target(q).quarterTarget);
    expect(targets).toEqual([2292, 0, 3056, 2292]);
    expect(targets.reduce((a, b) => a + b, 0)).toBeCloseTo(7_640, 2);
  });
  it("keeps frozen-quarter caps and prior payment accounting", () => {
    expect(target(1, { now: new Date(2026, 6, 1), frozenQuarterTarget: 1000 }).quarterTarget).toBe(1000);
    const paid = target(3, { now: new Date(2026, 7, 1), payments: [{ applied_quarter: "Q3", applied_tax_year: 2026, payment_date: "2026-07-02", jurisdiction: "federal", amount: 500 }] });
    expect(paid.quarterTarget).toBe(3056);
    expect(paid.paidThisQuarter).toBe(500);
    expect(paid.recommendedPaymentToMake).toBe(2556);
    expect(target(1, { quarterMethod: "even" }).quarterTarget).toBe(1910);
  });
  it("keeps zero-weight years at zero and excludes other-year income", () => {
    expect(target(1, { transactions: [{ transaction_type: "expense", transaction_date: dates[0], amount: 100 }] }).quarterTarget).toBe(0);
    expect(target(1, { transactions: [...transactions, { transaction_type: "income", transaction_date: "2027-02-01", amount: 999999 }] }).quarterTarget).toBe(2292);
  });
});

beforeEach(() => {
  cleanup(); state.estimate = null; state.loading = false; state.failed = false;
  state.entries = []; state.add.mockClear(); state.update.mockClear();
});
const mount = () => render(<MemoryRouter><InvestmentIncome /></MemoryRouter>);
function newGain(amount = "1000") {
  mount(); fireEvent.click(screen.getByTestId("investment-add-entry"));
  fireEvent.change(screen.getByLabelText("Stock / asset name or ticker"), { target: { value: "QA" } });
  fireEvent.change(screen.getByLabelText("Taxable amount"), { target: { value: amount } });
}
describe("investment recommendation form readiness", () => {
  it.each(["loading", "failed", "missing"])("blocks a new gain when estimates are %s", reason => {
    state.loading = reason === "loading"; state.failed = reason === "failed";
    newGain();
    expect(screen.getByRole("button", { name: /^Save Entry$/ })).toBeDisabled();
    expect(screen.getByRole("status").textContent).toMatch(/household tax estimates|recommendation is unavailable/i);
    fireEvent.click(screen.getByRole("button", { name: /^Save Entry$/ }));
    expect(state.add).not.toHaveBeenCalled();
  });
  it("allows a legitimate calculated zero recommendation", () => {
    state.estimate = { federalTax: 0, niit: 0 };
    newGain();
    fireEvent.click(screen.getByRole("button", { name: /^Save Entry$/ }));
    expect(state.add.mock.calls[0][0].tax_recommendation).toBe(0);
  });
  it("allows losses without household pricing", () => {
    newGain("-1000");
    fireEvent.click(screen.getByRole("button", { name: /^Save Entry$/ }));
    expect(state.add.mock.calls[0][0].taxable_amount).toBe(-1000);
  });
  it("preserves an edit's saved recommendation when inputs are unavailable", () => {
    state.failed = true;
    state.entries = [{ id: "saved", entry_date: dates[0], investment_income_type: "short_term_sale", asset_name_or_ticker: "QA", taxable_amount: 1000, tax_recommendation: 240, tax_rate_used: .24, notes: "" }];
    mount(); fireEvent.click(screen.getByRole("button", { name: /^Edit QA$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    const payload = state.update.mock.calls[0][0];
    expect(payload.id).toBe("saved");
    expect(payload).not.toHaveProperty("tax_recommendation");
    expect(payload).not.toHaveProperty("tax_rate_used");
    expect(payload).not.toHaveProperty("tax_method_used");
  });
});
