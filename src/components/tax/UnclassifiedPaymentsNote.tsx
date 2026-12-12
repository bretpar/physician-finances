import { Link } from "react-router-dom";
import { reviewPaymentsPath } from "@/lib/reviewPaymentsLink";
import { cn } from "@/lib/utils";

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Math.round(n));

/**
 * Provisional marker for savings recommendations while some of the year's
 * estimated payments are not marked Federal or State.
 */
export default function UnclassifiedPaymentsNote({
  amount,
  taxYear,
  className,
  quarterly = false,
}: {
  amount: number;
  taxYear: number;
  className?: string;
  /** Quarterly payment surfaces: unmarked payments are NOT credited there. */
  quarterly?: boolean;
}) {
  if (!(amount > 0)) return null;
  return (
    <div className={cn("rounded-md border border-warning/40 bg-warning/5 p-3 space-y-1", className)} data-testid="unclassified-payments-note">
      <p className="text-xs font-semibold text-foreground">Provisional estimate</p>
      <p className="text-xs text-muted-foreground leading-relaxed">
        {usd(amount)} in {taxYear} estimated tax payments isn&apos;t marked Federal or State yet. {quarterly
          ? "It isn't counted toward your quarterly payment targets until each payment is marked, so the amounts below may be higher than what you still owe."
          : "It is counted here as tax already paid, so this amount may change once each payment is marked."}{" "}
        <Link to={reviewPaymentsPath(taxYear)} className="text-primary underline-offset-2 hover:underline">Review payments</Link>
      </p>
    </div>
  );
}
