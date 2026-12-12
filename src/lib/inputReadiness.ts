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
