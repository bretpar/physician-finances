import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Reports from "@/pages/Reports";
import Callout from "@/components/dashboard/QuarterlyPaymentCallout";
import Tracker from "@/components/dashboard/QuarterlyTracker";
import { quarterCutoffs } from "@/lib/quarterCutoffs";
import { getLocalToday } from "@/lib/localDateStore";
import { resetSelectedFinancialYear, setSelectedFinancialYear } from "@/lib/financialYearStore";
import { buildRecordedEstimatedPayments, buildReportsTaxReserves } from "@/lib/reportsDataset";

const januaryPayment = {
  id: "jan", user_id: "fixture", organization_id: null, created_at: "", updated_at: "",
  payment_date: "2027-01-01", amount: 1234, jurisdiction: "federal",
  applied_tax_year: 2026, applied_quarter: "Q4", quarter: "Q4", notes: "",
} as const;
const payments = [
  januaryPayment,
  // Still ineligible after Q4 closes and its saved target takes effect.
  { ...januaryPayment, id: "later", payment_date: "2027-01-02", amount: 100 },
];
const savedTarget = { tax_year: 2026, quarter: 4, frozen_quarter_target: 31910.80 };
const mutate = vi.fn();
let states = [savedTarget];
const shared = () => ({
  // A higher live target in January ensures the saved cap is actually used.
  annualTaxLiability: getLocalToday() === "2026-12-31" ? 127643.20 : 140000,
  payments, transactions: [], personalEntries: [], incomeEntries: [],
  manualSavings: [{ savings_date: "2026-12-15", amount: 2000 }],
  ...quarterCutoffs({ taxYear: 2026, today: getLocalToday(), forecast: true }),
});

vi.mock("@tanstack/react-query", async importOriginal => ({
  ...await importOriginal<typeof import("@tanstack/react-query")>(),
  useQuery: ({ queryKey: [key] }: { queryKey: string[] }) => ({
    isSuccess: true, data: key === "tax_payments" ? payments : key === "quarter_dashboard_state" ? states : [],
  }),
  useQueryClient: () => ({}),
  useMutation: () => ({ mutate }),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/contexts/CompanyContext", () => ({ useCompanies: () => ({ companies: [], closureLookup: { periods: [] } }) }));
vi.mock("@/hooks/useAccountRole", () => ({ useAccountRole: () => ({ isDeveloper: false }) }));
vi.mock("@/hooks/useRetirementRoom", () => ({ useRetirementRoom: () => ({ inputQueries: [] }) }));
vi.mock("@/hooks/useQuarterRecommendationInput", () => ({ useQuarterRecommendationInput: () => shared() }));
vi.mock("@/hooks/useTaxEstimate", async importOriginal => ({
  ...await importOriginal<typeof import("@/hooks/useTaxEstimate")>(),
  useTaxEstimate: () => ({ actualEstimate: {}, taxYearContext: { rulesSupported: true }, reconciledYtdSummaries: [] }),
}));

afterEach(() => {
  vi.useRealTimers();
  resetSelectedFinancialYear();
  states = [savedTarget];
  mutate.mockClear();
});

it.each([
  [new Date(2026, 11, 31, 23, 59, 59), "$0.00", "$31,910.80", "$31,911", 2000],
  [new Date(2027, 0, 1, 0, 0, 0), "$1,234.00", "$30,676.80", "$30,677", 766],
] as const)("credits the January payment only on its local date at %s", (now, paid, estimate, rounded, available) => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  setSelectedFinancialYear(2026);
  const input = shared();
  const view = render(<MemoryRouter>
    <section aria-label="dashboard"><Callout {...input} /></section>
    <section aria-label="taxes"><Tracker {...input} companies={[]} initialView={{ year: 2026, quarter: 4 }} showRecommendedPayment /></section>
    <Reports />
  </MemoryRouter>);
  fireEvent.mouseDown(screen.getByRole("tab", { name: /Annual Tax Summary/ }), { button: 0 });
  const row = screen.getByRole("row", { name: /^Q4 / });
  expect(within(row).getAllByRole("cell")[1]).toHaveTextContent(paid);
  expect(row).toHaveTextContent(estimate);
  for (const name of ["dashboard", "taxes"]) {
    expect(screen.getByRole("region", { name })).toHaveTextContent(rounded);
  }
  expect(buildReportsTaxReserves(input, 2026, "2026-12-31", input.paymentCutoff).available).toBe(available);
  const nextYear = buildRecordedEstimatedPayments(payments, 2027, input.paymentCutoff);
  expect(nextYear.byQuarter.Q1).toBe(0);
  expect(nextYear.total).toBe(0);
  expect(mutate).not.toHaveBeenCalled();
  view.unmount();
});

it("freezes the gross closed-quarter target without deducting paid or future payments", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2027, 0, 1, 0, 0, 1));
  states = [];
  render(<MemoryRouter><Callout {...shared()} /></MemoryRouter>);
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(mutate).toHaveBeenCalledWith({ taxYear: 2026, quarter: 4, target: 35000 });
});
