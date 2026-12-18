import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDateShort } from "@/lib/localDate";
import type { ConnectPlan } from "@/lib/connectToPayment";

const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

/**
 * Connect selected bank deposits to one payment. The payment keeps its own
 * gross, taxes, retirement and deductions; the deposits become cash received
 * for it. Nothing is written until the user confirms.
 */
export default function ConnectToPaymentDialog({ open, onOpenChange, plan, selected, pending, onConnect, onRecordNew }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plan: ConnectPlan;
  selected: ReadonlyArray<{ id: string; vendor?: string | null; transaction_date?: string | null; amount: number }>;
  pending?: boolean;
  /** Link the deposits to this payment (the selected payment, or the one chosen in the list). */
  onConnect: (paymentId: string) => void;
  /** Open the usual Add Income form; the deposits are connected once that payment is saved. */
  onRecordNew: () => void;
}) {
  const [target, setTarget] = useState("");
  useEffect(() => { if (open) setTarget(plan.paymentId ?? ""); }, [open, plan.paymentId]);
  const own = plan.paymentId ? selected.find((t) => t.id === plan.paymentId) : undefined;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] gap-3 overflow-y-auto overflow-x-hidden p-4 sm:max-w-md sm:p-6 [&>*]:min-w-0" data-testid="connect-to-payment-dialog">
        <DialogHeader>
          <DialogTitle>Connect to payment</DialogTitle>
          <DialogDescription>
            The payment keeps its own gross income, taxes, retirement and deductions. Deposits are recorded as cash received for it and are not counted again.
          </DialogDescription>
        </DialogHeader>

        <section className="min-w-0 space-y-1 rounded-lg border border-border p-3 text-xs">
          <h3 className="font-semibold uppercase tracking-wide text-muted-foreground">Bank deposits ({plan.depositIds.length})</h3>
          <ul className="space-y-1">
            {selected.filter((t) => plan.depositIds.includes(t.id)).map((t) => (
              <li key={t.id} className="flex min-w-0 items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-muted-foreground">{[t.transaction_date ? formatDateShort(t.transaction_date) : null, t.vendor || "Bank deposit"].filter(Boolean).join(" · ")}</span>
                <span className="shrink-0 tabular-nums text-foreground">{usd(Math.abs(t.amount))}</span>
              </li>
            ))}
          </ul>
          <div className="flex justify-between gap-2 border-t border-border pt-1 text-sm">
            <span className="text-muted-foreground">Total deposits</span>
            <span className="font-semibold tabular-nums text-foreground">{usd(plan.depositsTotal)}</span>
          </div>
        </section>

        {plan.blocked ? (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-foreground">{plan.blocked}</p>
        ) : own ? (
          <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">
            These deposits will be connected to <span className="font-medium text-foreground">{own.vendor || "the selected payment"}</span>
            {own.transaction_date ? ` (${formatDateShort(own.transaction_date)})` : ""}.
          </p>
        ) : (
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Which payment are these deposits for?</legend>
            {plan.candidates.length === 0 ? (
              <p className="text-xs text-muted-foreground">No recorded payment near these dates. Record the payment first; the deposits are connected to it when you save.</p>
            ) : (
              <RadioGroup value={target} onValueChange={setTarget} className="max-h-56 gap-1.5 overflow-y-auto">
                {plan.candidates.map((c) => (
                  <div key={c.id} className="flex items-start gap-2">
                    <RadioGroupItem value={c.id} id={`connect-${c.id}`} className="mt-0.5" />
                    <Label htmlFor={`connect-${c.id}`} className="flex min-w-0 flex-1 items-baseline justify-between gap-2 text-sm font-normal leading-snug">
                      <span className="min-w-0 truncate">{[c.date ? formatDateShort(c.date) : null, c.label].filter(Boolean).join(" · ")}</span>
                      <span className="shrink-0 tabular-nums">{usd(c.gross)}</span>
                    </Label>
                  </div>
                ))}
              </RadioGroup>
            )}
          </fieldset>
        )}

        <div className="flex flex-col gap-2">
          {!plan.blocked && (
            <Button disabled={pending || !target} onClick={() => onConnect(target)}>Connect {plan.depositIds.length === 1 ? "deposit" : `${plan.depositIds.length} deposits`}</Button>
          )}
          {!plan.blocked && !own && (
            <Button variant="outline" disabled={pending} onClick={onRecordNew}>Record a new payment for these deposits</Button>
          )}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
