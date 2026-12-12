import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import { summarizeUnresolvedPaychecks } from "@/lib/w4PlannerScope";

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Math.round(n));

/**
 * Annual-forecast warning for planned paychecks that are unresolved: past
 * their date with nothing recorded (counted nowhere, so the forecast may be
 * low) or received but not yet confirmed as a match. Reads the W-4
 * calculation's own per-employer states; it adds nothing to income.
 */
export default function UnresolvedPaychecksNote({
  rows,
  projectedHouseholdGross,
  className,
}: {
  rows: ReadonlyArray<{ awaitingRecordPaychecks?: number; awaitingRecordGross?: number; receivedUnconfirmedPaychecks?: number }>;
  projectedHouseholdGross: number;
  className?: string;
}) {
  const s = summarizeUnresolvedPaychecks(rows, projectedHouseholdGross);
  if (!s.material) return null;
  return (
    <div className={cn("rounded-md border border-warning/40 bg-warning/5 p-3 space-y-1", className)} role="status" data-testid="unresolved-paychecks-note">
      <p className="text-xs font-semibold text-foreground">
        {s.awaitingRecordPaychecks} planned {s.awaitingRecordPaychecks === 1 ? "paycheck is" : "paychecks are"} waiting to be recorded
      </p>
      <p className="text-xs text-muted-foreground leading-relaxed">
        {usd(s.awaitingRecordGross)} of planned pay has passed its date with no paycheck recorded. It isn&apos;t counted as income or
        withholding yet, so your annual forecast may be low.
        {s.pendingMatchPaychecks > 0 && (
          <> {s.pendingMatchPaychecks} more planned {s.pendingMatchPaychecks === 1 ? "paycheck looks" : "paychecks look"} received but {s.pendingMatchPaychecks === 1 ? "is" : "are"} waiting for you to confirm the match.</>
        )}{" "}
        <Link to="/projected-income" className="text-primary underline-offset-2 hover:underline">Record, match or remove in the Income Planner</Link>
      </p>
    </div>
  );
}
