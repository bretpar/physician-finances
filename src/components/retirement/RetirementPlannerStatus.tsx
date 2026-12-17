import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RETIREMENT_LOADING_MESSAGE, RETIREMENT_REFRESHING_MESSAGE, RETIREMENT_UNAVAILABLE_MESSAGE } from "@/lib/retirementReadiness";

/** Shown in place of (loading, failed) or above (refreshing) the retirement planner's amounts. */
export function RetirementPlannerStatus({ status, onRetry }: { status: "loading" | "failed" | "refreshing"; onRetry?: () => void }) {
  if (status === "failed") {
    return <div role="alert" data-testid="retirement-unavailable" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
      <p className="break-words text-foreground">{RETIREMENT_UNAVAILABLE_MESSAGE}</p>
      {onRetry && <Button type="button" variant="outline" size="sm" className="min-h-11 gap-2" onClick={onRetry}><RefreshCw className="h-4 w-4" /> Try again</Button>}
    </div>;
  }
  const refreshing = status === "refreshing";
  return <p role="status" aria-live="polite" data-testid={refreshing ? "retirement-refreshing" : "retirement-loading"}
    className={`flex items-start gap-2 break-words text-muted-foreground ${refreshing ? "text-xs" : "rounded-md border border-border bg-muted/40 p-3 text-sm"}`}>
    <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />
    <span>{refreshing ? RETIREMENT_REFRESHING_MESSAGE : RETIREMENT_LOADING_MESSAGE}</span>
  </p>;
}
