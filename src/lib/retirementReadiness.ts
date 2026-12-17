/**
 * Display gate for the retirement planner.
 *
 * Contributed amounts, history subtotals and remaining capacity are built from
 * several saved inputs (paychecks, standalone contributions, payment
 * verification, Planner schedules). A figure built before all of them have
 * arrived is wrong, not "partial", so nothing is shown until every input has
 * loaded. A settled value is kept only for the account, year and income scope
 * it was calculated for.
 */
import { resolveInputReadiness, type InputQueryState, type InputReadiness } from "@/lib/inputReadiness";

export const RETIREMENT_LOADING_MESSAGE = "Calculating retirement contributions and remaining capacity…";
export const RETIREMENT_REFRESHING_MESSAGE = "Refreshing retirement contributions… showing the last calculated amounts.";
export const RETIREMENT_UNAVAILABLE_MESSAGE =
  "Retirement contributions and remaining capacity are unavailable because some of your records could not be loaded.";

export type RetirementDisplay<T> =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; value: T; refreshing: boolean };

/** A query counts as loaded only once it has returned data; "no data yet" is never "no records". */
export function retirementInputState(q: { isLoading?: boolean; isError?: boolean; isFetching?: boolean; data?: unknown }): InputQueryState {
  return { isLoading: !!q.isLoading || (q.data === undefined && !q.isError), isError: !!q.isError, isFetching: !!q.isFetching };
}

export function resolveRetirementReadiness(inputs: ReadonlyArray<InputQueryState | null | undefined>): InputReadiness {
  return resolveInputReadiness(inputs);
}

export function retirementDisplayKey(accountId: string | null | undefined, taxYear: number, scope = ""): string {
  return `${accountId ?? "none"}|${taxYear}|${scope}`;
}

/**
 * Returns what the planner may show. `live` is the value calculated from the
 * inputs as they are right now; it is only trusted when every input is loaded
 * and none is being re-read.
 */
export function createRetirementDisplayGate<T>(maxEntries = 8) {
  const settled = new Map<string, T>();
  return function resolve(key: string, live: T, readiness: InputReadiness): RetirementDisplay<T> {
    if (readiness.failed) { settled.delete(key); return { status: "failed" }; }
    if (readiness.isLoading) return { status: "loading" };
    if (!readiness.refreshing) {
      settled.delete(key);
      settled.set(key, live);
      if (settled.size > maxEntries) settled.delete(settled.keys().next().value as string);
      return { status: "ready", value: live, refreshing: false };
    }
    // Background refresh: only a value settled for this exact account/year is reused.
    return settled.has(key) ? { status: "ready", value: settled.get(key) as T, refreshing: true } : { status: "loading" };
  };
}
