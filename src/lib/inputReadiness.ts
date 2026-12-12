/**
 * Shared readiness rule for calculations built from several saved inputs.
 *
 * A request that failed is NOT an empty result: no payments loaded is
 * different from "no payments". Guidance is issued only when every required
 * input has loaded successfully; a failure gives an unavailable/retry state.
 */
export interface InputQueryState {
  isLoading?: boolean;
  isError?: boolean;
  isFetching?: boolean;
}

export type InputReadinessStatus = "loading" | "failed" | "ready";

export interface InputReadiness {
  status: InputReadinessStatus;
  /** At least one input has never loaded yet. */
  isLoading: boolean;
  /** At least one input's latest request failed (even if older data is cached). */
  failed: boolean;
  /** Every input has loaded, and at least one is being re-read in the background. */
  refreshing: boolean;
}

export function resolveInputReadiness(
  queries: ReadonlyArray<InputQueryState | null | undefined>,
  extra: { loading?: boolean; failed?: boolean } = {},
): InputReadiness {
  const failed = !!extra.failed || queries.some((q) => !!q?.isError);
  const isLoading = !!extra.loading || queries.some((q) => !!q?.isLoading);
  const refreshing = !isLoading && !failed && queries.some((q) => !!q?.isFetching);
  return { status: failed ? "failed" : isLoading ? "loading" : "ready", isLoading, failed, refreshing };
}

/**
 * Keeps the last fully loaded value while inputs are re-read in the background.
 *
 * During a refresh the requests return one at a time, so a value rebuilt from
 * a half-refreshed set (a new paycheck without its Planner conversion, say)
 * would briefly differ from both the old and the new result. The held value is
 * returned until every request has come back; a failure drops it, because a
 * failed request must never be answered from older data.
 */
export function createSettledHold<T>(maxEntries = 16) {
  const held = new Map<string, T>();
  return function resolve(key: string, live: T | null, readiness: InputReadiness): T | null {
    if (readiness.failed) { held.delete(key); return live; }
    if (readiness.status === "ready" && !readiness.refreshing) {
      if (live != null) {
        held.delete(key);
        held.set(key, live);
        if (held.size > maxEntries) held.delete(held.keys().next().value as string);
      }
      return live;
    }
    if (readiness.refreshing && held.has(key)) return held.get(key) as T;
    return live;
  };
}
