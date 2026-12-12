import { useState } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import { summarizeUnresolvedPaychecks, type UnresolvedPlannerOccurrence } from "@/lib/w4PlannerScope";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogTitle, DialogDescription, DialogStickyHeader, DialogBody,
} from "@/components/ui/dialog";
import {
  useAddOverride, useUpdateOverride, useConfirmSuggestedMatch, useStreamOverrides,
} from "@/hooks/useProjectedIncome";

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Math.round(n));

const formatDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};

const plannerLink = (o: UnresolvedPlannerOccurrence, action?: "record" | "reschedule") => {
  const key = `${o.streamId}:${o.date}`;
  const params = new URLSearchParams({ highlight: key });
  if (action) params.set("resolve", `${key}:${action}`);
  return `/projected-income?${params.toString()}`;
};

/**
 * Compact annual-forecast warning for planned paychecks that are unresolved:
 * past their date with nothing recorded, or received but not yet confirmed as
 * a match. "Review" lists each one with the Planner's own actions. It reads
 * the W-4 calculation's per-employer states and adds nothing to income; the
 * list refreshes from the same data once an action is saved.
 */
export default function UnresolvedPaychecksNote({
  rows,
  occurrences,
  projectedHouseholdGross,
  className,
}: {
  rows: ReadonlyArray<{ awaitingRecordPaychecks?: number; awaitingRecordGross?: number; receivedUnconfirmedPaychecks?: number }>;
  occurrences: ReadonlyArray<UnresolvedPlannerOccurrence>;
  projectedHouseholdGross: number;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [skipConfirmKey, setSkipConfirmKey] = useState<string | null>(null);
  const { data: overrides } = useStreamOverrides();
  const addOverride = useAddOverride();
  const updateOverride = useUpdateOverride();
  const confirmSuggested = useConfirmSuggestedMatch();
  const busy = addOverride.isPending || updateOverride.isPending || confirmSuggested.isPending;

  const s = summarizeUnresolvedPaychecks(rows, projectedHouseholdGross);
  if (!s.material || occurrences.length === 0) return null;
  const count = occurrences.length;

  // Skips this ONE occurrence through the Planner's override record; the
  // recurring schedule is untouched and the date can be restored there.
  const skip = (o: UnresolvedPlannerOccurrence) => {
    const existing = (overrides || []).find(
      (ov: any) => ov.stream_id === o.streamId && (ov.new_date === o.date || ov.override_date === o.date),
    );
    if (existing) updateOverride.mutate({ id: (existing as any).id, action: "skip" } as any);
    else addOverride.mutate({ stream_id: o.streamId, override_date: o.date, action: "skip" });
    setSkipConfirmKey(null);
  };

  const confirmMatch = (o: UnresolvedPlannerOccurrence) => {
    const bucket = o.suggestedBucket ?? (o.suggestedTransactionId ? "business" : "personal");
    const ledgerId = bucket === "business" ? o.suggestedTransactionId : o.suggestedIncomeId;
    if (!ledgerId) return;
    confirmSuggested.mutate({ streamId: o.streamId, occurrenceDate: o.date, incomeEntryId: ledgerId, ledgerBucket: bucket });
  };

  return (
    <>
      <div
        className={cn("flex items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning/5 px-3 py-2", className)}
        role="status"
        data-testid="unresolved-paychecks-note"
      >
        <p className="min-w-0 text-xs text-foreground">
          <span className="font-semibold">
            {count} planned {count === 1 ? "paycheck needs" : "paychecks need"} review
          </span>
          <span className="text-muted-foreground"> · your annual forecast may be low</span>
        </p>
        <Button size="sm" variant="outline" className="h-7 shrink-0 text-xs" onClick={() => setOpen(true)}>
          Review
        </Button>
      </div>

      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setSkipConfirmKey(null); }}>
        <DialogContent scrollable className="sm:max-w-lg">
          <DialogStickyHeader>
            <DialogTitle>Review planned paychecks</DialogTitle>
            <DialogDescription>
              {count} planned {count === 1 ? "paycheck" : "paychecks"} to resolve
              {s.awaitingRecordGross > 0 && <> · {usd(s.awaitingRecordGross)} not counted as income yet</>}
            </DialogDescription>
          </DialogStickyHeader>
          <DialogBody className="space-y-2">
            {occurrences.map((o) => {
              const key = `${o.streamId}:${o.date}`;
              const awaiting = o.state === "awaiting_record";
              const canConfirm = !awaiting && !!(o.suggestedIncomeId || o.suggestedTransactionId);
              return (
                <div key={key} className="rounded-md border border-border p-3 space-y-2" data-testid="unresolved-paycheck-row">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{o.employer}</p>
                      <p className="text-xs text-muted-foreground">
                        Expected {formatDate(o.date)}{o.isBonus ? " · Bonus" : ""}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-semibold text-foreground">{usd(o.grossAmount)}</p>
                      <p className={cn("text-xs", awaiting ? "text-warning" : "text-primary")}>
                        {awaiting ? "Not recorded" : "Possible match found"}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {awaiting && (
                      <Button asChild size="sm" className="h-7 text-xs">
                        <Link to={plannerLink(o, "record")}>Record income</Link>
                      </Button>
                    )}
                    {canConfirm && (
                      <Button size="sm" className="h-7 text-xs" disabled={busy} onClick={() => confirmMatch(o)}>
                        Confirm match
                      </Button>
                    )}
                    {!o.isBonus && (
                      <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                        <Link to={plannerLink(o, "reschedule")}>Reschedule</Link>
                      </Button>
                    )}
                    {!o.isBonus && (skipConfirmKey === key ? (
                      <Button size="sm" variant="destructive" className="h-7 text-xs" disabled={busy} onClick={() => skip(o)}>
                        Skip this paycheck only
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy} onClick={() => setSkipConfirmKey(key)}>
                        Skip
                      </Button>
                    ))}
                    <Button asChild size="sm" variant="ghost" className="h-7 text-xs">
                      <Link to={plannerLink(o)}>{awaiting ? "Match existing income" : "View in Planner"}</Link>
                    </Button>
                  </div>
                </div>
              );
            })}
            <p className="text-xs text-muted-foreground leading-relaxed">
              Skipping removes only that one paycheck from your forecast. The recurring schedule stays, and you can restore the date in the Income Planner.
            </p>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
