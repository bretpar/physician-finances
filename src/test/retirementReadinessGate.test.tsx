/**
 * Release blocker: the retirement planner showed $9,264 of room while
 * standalone contributions were still loading. Amounts, history subtotals and
 * capacity are now withheld until every input has loaded.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { computeRetirementRoomView } from "@/lib/retirementRoomView";
import { reserveUnresolvedForCapacity } from "@/lib/retirementUnresolved";
import type { UncountedRetirementRecord } from "@/lib/taxRecordSelection";
import {
  createRetirementDisplayGate, resolveRetirementReadiness, retirementDisplayKey, retirementInputState,
  RETIREMENT_LOADING_MESSAGE,
} from "@/lib/retirementReadiness";
import { RetirementPlannerStatus } from "@/components/retirement/RetirementPlannerStatus";

const companies = [
  { id: "va", name: "Veterans Affairs", companyType: "w2" },
  { id: "wwep", name: "WWEP", companyType: "w2" },
];
const payroll = { incomeEntryId: "counted", companyId: "va", employee: 13_035.88, employer: 0, wages: 150_000, date: "2026-06-01", scheduled: false };
// The $500 contributed outside payroll, which arrives with the standalone contributions.
const standalone500 = { incomeEntryId: "standalone", companyId: "wwep", employee: 500, employer: 0, wages: 9_900, date: "2026-10-09", scheduled: false };
const may7 = { incomeEntryId: "may7", companyId: "wwep", employee: 750, employer: 0, wages: 6_840, date: "2026-05-07", scheduled: false };
const planned = { incomeEntryId: "planner:s:2026-12-24", companyId: "va", employee: 1_449.72, employer: 0, wages: 12_000, date: "2026-12-24", scheduled: true };
const unresolved: UncountedRetirementRecord[] = [{
  incomeEntryId: "may7", companyId: "wwep", companyName: "WWEP", date: "2026-05-07", employee: 750, employer: 0, reason: "merged_payment_unconfirmed",
}];

const remaining = (paychecks: any[], records: UncountedRetirementRecord[] = unresolved) =>
  computeRetirementRoomView({
    taxYear: 2026, companies, paychecks: reserveUnresolvedForCapacity(paychecks, records), standalone: [],
    ira: { traditionalContributed: 0, rothContributed: 0 }, includeProjection: true,
  }).engineProjected!.employee402g.remaining;

const loaded = { isLoading: false, isError: false, isFetching: false, data: [] };
const pending = { isLoading: true, isError: false, isFetching: true, data: undefined };
const readiness = (...inputs: any[]) => resolveRetirementReadiness(inputs.map(retirementInputState));
const KEY = retirementDisplayKey("user-1", 2026, "actual");
const valueOf = (d: any) => (d.status === "ready" ? d.value : null);

describe("retirement planner display gate", () => {
  it("the fully loaded account has $8,764.40 of employee room", () => {
    expect(remaining([payroll, standalone500, may7, planned])).toBeCloseTo(8_764.40, 2);
  });

  it("delayed standalone contributions: the partial $9,264.40 is never shown", () => {
    const gate = createRetirementDisplayGate<number>();
    const partial = remaining([payroll, may7, planned]);
    expect(partial).toBeCloseTo(9_264.40, 2);
    const early = gate(KEY, partial, readiness(loaded, pending, loaded));
    expect(early).toEqual({ status: "loading" });
    const done = gate(KEY, remaining([payroll, standalone500, may7, planned]), readiness(loaded, loaded, loaded));
    expect(done.status).toBe("ready");
    expect(valueOf(done)).toBeCloseTo(8_764.40, 2);
  });

  it("delayed verification: the unreserved $9,514.40 is never shown", () => {
    const gate = createRetirementDisplayGate<number>();
    const partial = remaining([payroll, standalone500, planned], []);
    expect(partial).toBeCloseTo(9_514.40, 2);
    // The tax estimate's inputs (which decide what is awaiting verification) are still loading.
    expect(gate(KEY, partial, resolveRetirementReadiness([{ isLoading: true }, retirementInputState(loaded)]))).toEqual({ status: "loading" });
  });

  it("delayed Planner inputs: room without the scheduled $1,449.72 is never shown", () => {
    const gate = createRetirementDisplayGate<number>();
    const partial = remaining([payroll, standalone500, may7]);
    expect(partial).toBeCloseTo(10_214.12, 2);
    expect(gate(KEY, partial, readiness(loaded, loaded, pending))).toEqual({ status: "loading" });
  });

  it("a query that has not returned data is not treated as an empty list", () => {
    expect(retirementInputState({ isLoading: false, data: undefined }).isLoading).toBe(true);
    expect(retirementInputState({ isLoading: false, data: [] }).isLoading).toBe(false);
  });

  it("a failed input gives an unavailable state, never a partial or older amount", () => {
    const gate = createRetirementDisplayGate<number>();
    gate(KEY, 8_764.40, readiness(loaded, loaded));
    const failed = { isLoading: false, isError: true, isFetching: false, data: [] };
    expect(gate(KEY, 9_264.40, readiness(loaded, failed))).toEqual({ status: "failed" });
    // The older settled value is dropped: a refresh right after the failure shows nothing stale.
    expect(gate(KEY, 9_264.40, readiness(loaded, { ...loaded, isFetching: true }))).toEqual({ status: "loading" });
  });

  it("a background refresh keeps the settled value and says it is refreshing", () => {
    const gate = createRetirementDisplayGate<number>();
    gate(KEY, 8_764.40, readiness(loaded, loaded));
    const during = gate(KEY, 9_264.40, readiness(loaded, { ...loaded, isFetching: true }));
    expect(during).toEqual({ status: "ready", value: 8_764.40, refreshing: true });
    expect(gate(KEY, 8_000, readiness(loaded, loaded))).toEqual({ status: "ready", value: 8_000, refreshing: false });
  });

  it("another account or tax year never receives the held value", () => {
    const gate = createRetirementDisplayGate<number>();
    gate(KEY, 8_764.40, readiness(loaded, loaded));
    const refreshing = readiness(loaded, { ...loaded, isFetching: true });
    expect(gate(retirementDisplayKey("user-2", 2026, "actual"), 1, refreshing)).toEqual({ status: "loading" });
    expect(gate(retirementDisplayKey("user-1", 2027, "actual"), 1, refreshing)).toEqual({ status: "loading" });
    expect(gate(retirementDisplayKey(null, 2026, "actual"), 1, refreshing)).toEqual({ status: "loading" });
  });
});

describe("RetirementPlannerStatus", () => {
  it("shows the calculating message while loading, with no dollar amount", () => {
    render(<RetirementPlannerStatus status="loading" />);
    expect(screen.getByRole("status").textContent).toBe(RETIREMENT_LOADING_MESSAGE);
    expect(RETIREMENT_LOADING_MESSAGE).toBe("Calculating retirement contributions and remaining capacity…");
    expect(document.body.textContent).not.toMatch(/\$/);
  });

  it("marks a background refresh", () => {
    render(<RetirementPlannerStatus status="refreshing" />);
    expect(screen.getByTestId("retirement-refreshing").textContent).toMatch(/Refreshing/);
  });

  it("offers a retry when inputs failed", () => {
    const onRetry = vi.fn();
    render(<RetirementPlannerStatus status="failed" onRetry={onRetry} />);
    expect(screen.getByRole("alert").textContent).toMatch(/unavailable/);
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
