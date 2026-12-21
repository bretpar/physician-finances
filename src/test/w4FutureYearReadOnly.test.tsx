import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import W4AnnualPlanningView from "@/components/tax/W4AnnualPlanningView";

const mocks = vi.hoisted(() => ({
  selectedYear: 2027,
  updateCompany: vi.fn(),
}));

vi.mock("@/lib/financialYearStore", () => ({
  useSelectedFinancialYear: () => mocks.selectedYear,
}));
vi.mock("@/lib/taxYearContext", () => ({
  currentTaxYear: () => 2026,
}));
vi.mock("@/contexts/CompanyContext", () => ({
  useCompanies: () => ({ updateCompany: mocks.updateCompany }),
}));
vi.mock("@/hooks/useW4Calculation", () => ({
  useW4Calculation: ({ taxYear }: { taxYear: number }) => ({
    annualPlan: planFor(taxYear),
    isCalculating: false,
    unavailable: false,
    retry: vi.fn(),
    hasNonW2Income: false,
    fundBusinessTaxThroughPayroll: false,
    setFundBusinessTaxThroughPayroll: vi.fn(),
    excludedUnclassifiedPayments: 0,
    provisional: false,
  }),
}));

function planFor(taxYear: number) {
  return {
    taxYear,
    complete: true,
    missingInputs: [],
    funding: null,
    additionalNeeded: 0,
    baselineOverwithholding: 0,
    recommendedAnnualStep4c: 0,
    businessFundedSeparately: 0,
    businessUnfunded: 0,
    fundBusinessThroughPayroll: false,
    employers: [{
      streamId: "optum-stream",
      company: "Optum",
      companyId: "optum",
      hasIncome: true,
      annualGross: 60000,
      annualPaychecks: 26,
      paycheckCountEstimated: false,
      baselinePerPaycheck: 0,
      baselineSource: "planner",
      annualBaselineWithholding: 0,
      currentStep4c: 75,
      recommendedStep4c: 100,
      totalPerPaycheck: 100,
      change: { direction: "increase", changeAmountPerPaycheck: 25 },
      capacityFlag: "ok",
      missing: [],
      awaitingRecordPaychecks: 0,
      awaitingRecordGross: 0,
    }],
  };
}

afterEach(cleanup);
beforeEach(() => {
  mocks.selectedYear = 2027;
  mocks.updateCompany.mockReset();
});

describe("future-year W-4 elections", () => {
  it("keeps future elections read-only while current-year editing still saves the employer setting", () => {
    const { rerender } = render(<MemoryRouter><W4AnnualPlanningView /></MemoryRouter>);

    expect(screen.getByTestId("w4-annual")).toHaveAttribute("data-tax-year", "2027");
    expect(screen.queryByTestId("w4-current-extra-annual-optum")).not.toBeInTheDocument();
    expect(screen.getByTestId("w4-future-election-optum")).toHaveTextContent("2027");
    expect(screen.getByRole("link", { name: "Open 2027 Annual Setup" })).toHaveAttribute("href", "/annual-setup?year=2027");
    expect(mocks.updateCompany).not.toHaveBeenCalled();

    mocks.selectedYear = 2026;
    rerender(<MemoryRouter><W4AnnualPlanningView /></MemoryRouter>);
    const input = screen.getByTestId("w4-current-extra-annual-optum");
    fireEvent.change(input, { target: { value: "125" } });
    fireEvent.blur(input);
    expect(mocks.updateCompany).toHaveBeenCalledWith("optum", { currentExtraW4Withholding: 125 }, { taxYear: 2026 });
  });
});
