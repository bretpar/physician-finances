import { cn } from "@/lib/utils";
import { formatDateShort } from "@/lib/localDate";
import { fromCents, RECONCILIATION_STATUS_LABEL } from "@/lib/depositReconciliation";
import { paymentInputRows } from "@/lib/authoritativePayment";
import type { PaymentCashTreatment } from "@/lib/paymentCashTreatment";
import type { RecordReconciliation } from "@/hooks/useDepositReconciliation";
import { AfterDepositRows } from "@/components/DepositReconciliationCard";

const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

/**
 * One payment and the bank deposits linked to it. Gross and every saved
 * input come from the payment record; the deposits are listed underneath as
 * cash received and are never counted as income of their own. Display only.
 */
export default function ConsolidatedPaymentDetails({ record, gross, entry, federalTotal, treatment, className }: {
  record: RecordReconciliation;
  gross: number;
  entry?: Record<string, any> | null;
  federalTotal?: number;
  /** Which saved retirement amounts come out of the expected deposit (labels only). */
  treatment?: PaymentCashTreatment;
  className?: string;
}) {
  const r = record.reconciliation;
  const diff = fromCents(r.differenceCents);
  const shown = record.deposits.filter((d) => d.active !== false);
  return (
    <div className={cn("min-w-0 space-y-2 text-xs", className)} data-testid="consolidated-payment-details">
      <dl className="space-y-1">
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Gross income (counted)</dt><dd className="shrink-0 font-semibold tabular-nums text-foreground">{usd(gross)}</dd></div>
        {paymentInputRows(entry, federalTotal, treatment).map((row) => (
          <div key={row.label} className="flex justify-between gap-3"><dt className="min-w-0 break-words text-muted-foreground">{row.label}</dt><dd className="shrink-0 tabular-nums text-foreground">{usd(row.amount)}</dd></div>
        ))}
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Expected bank deposit</dt><dd className="shrink-0 tabular-nums text-foreground">{usd(fromCents(r.expectedCents))}</dd></div>
        <AfterDepositRows record={record} />
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Deposits received ({r.deposits.length})</dt>
          <dd className="shrink-0 font-semibold tabular-nums text-foreground">{usd(fromCents(r.receivedCents))}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Status</dt>
          <dd className={cn("shrink-0 font-medium", r.status === "reconciled" || r.status === "confirmed_difference" ? "text-success" : r.status === "discrepancy" ? "text-destructive" : "text-foreground")}>
            {RECONCILIATION_STATUS_LABEL[r.status]}
            {r.differenceCents !== 0 ? ` · ${diff > 0 ? "+" : "−"}${usd(Math.abs(diff))}` : ""}
          </dd>
        </div>
      </dl>
      {shown.length > 0 && (
        <ul className="space-y-1 border-l-2 border-border pl-3" aria-label="Linked bank deposits">
          {shown.map((d) => (
            <li key={d.id} className="flex min-w-0 items-baseline justify-between gap-2">
              <span className="min-w-0 truncate text-muted-foreground">
                {[d.date ? formatDateShort(d.date) : null, d.label, d.pending ? "pending" : null].filter(Boolean).join(" · ")}
              </span>
              <span className="shrink-0 tabular-nums text-foreground">{usd(Math.abs(d.amount))}</span>
            </li>
          ))}
          <li className="text-muted-foreground">Bank deposits are cash received for this payment. They are not counted as separate income.</li>
        </ul>
      )}
    </div>
  );
}
