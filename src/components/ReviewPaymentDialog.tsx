import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatDateShort } from "@/lib/localDate";
import type { PaymentReview } from "@/lib/paymentResolution";

const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
const signed = (n: number) => (Math.abs(n) < 0.005 ? usd(0) : `${n > 0 ? "+" : "−"}${usd(Math.abs(n))}`);

function Row({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="min-w-0 text-muted-foreground">{label}</dt>
      <dd className={cn("shrink-0 tabular-nums", strong ? "font-semibold text-foreground" : "font-medium text-foreground", tone)}>{value}</dd>
    </div>
  );
}

export interface ReviewPaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  review: PaymentReview | null;
  pending?: boolean;
  /** difference: accept the mismatch as it stands. */
  onConfirmDifference?: (choice: { reason: "partial_payment" | "other"; explanation: string }) => void;
  onReopenDifference?: () => void;
  onAddDeposit?: () => void;
  onUnlinkDeposit?: (itemId: string) => void;
  /** Opens the payment's own form, where gross, withholding, retirement, deductions and expected net are corrected. */
  onEditDetails?: () => void;
}

/**
 * Review Payment: gross income, expected net and cash received shown side by
 * side and kept independent. The saved payment decides what is counted;
 * confirming a difference here only records that the mismatch is accepted and
 * never edits a paycheck, payment or deposit record.
 */
export default function ReviewPaymentDialog({
  open, onOpenChange, review, pending, onConfirmDifference, onReopenDifference,
  onAddDeposit, onUnlinkDeposit, onEditDetails,
}: ReviewPaymentDialogProps) {
  const [explanation, setExplanation] = useState("");
  const [partial, setPartial] = useState(false);

  const reviewKey = review?.key;
  useEffect(() => {
    if (!open || !review) return;
    setExplanation(review.confirmedExplanation ?? "");
    setPartial(false);
    // Reset only when a different payment is opened, not on every refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reviewKey]);

  const conflict = review?.mode === "conflict";
  if (!review) return null;

  const expectedNet = review.expectedNet;
  const difference = Math.round((review.depositsTotal - expectedNet) * 100) / 100;
  const d = review.details;
  const hasDetails = d.employeeRetirement > 0 || d.employerRetirement > 0 || d.withholding > 0 || d.deductions > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] gap-3 overflow-y-auto overflow-x-hidden p-4 sm:max-w-md sm:p-6 [&>*]:min-w-0" data-testid="review-payment-dialog">
        <DialogHeader>
          <DialogTitle>Review payment</DialogTitle>
          <DialogDescription>
            {review.title}{review.date ? ` · ${formatDateShort(review.date)}` : ""}
          </DialogDescription>
        </DialogHeader>

        {review.acceptanceStale && (
          <p role="status" className="rounded-md border border-warning/40 bg-warning/5 p-2 text-xs text-foreground">
            The deposits or expected amount changed after you confirmed this difference. Please review it again.
          </p>
        )}

        <dl className="space-y-1.5 text-sm" data-testid="review-payment-amounts">
          <Row label={conflict ? "Gross on your saved entry" : "Gross income (from the saved payment)"} value={usd(review.originalGross)} />
          <Row label="Counted as income" value={usd(review.countedNow)} tone={conflict && review.countedNow !== review.originalGross ? "text-destructive" : undefined} />
          <Row label="Expected bank deposit" value={usd(expectedNet)} />
        </dl>

        <section className="min-w-0 space-y-1.5 rounded-lg border border-border p-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Linked bank deposits</h3>
          {review.deposits.length === 0 ? (
            <p className="text-xs text-muted-foreground">No bank deposits linked yet.</p>
          ) : (
            <ul className="min-w-0 space-y-1 text-xs">
              {review.deposits.map((dep) => (
                <li key={dep.id} className="flex min-w-0 items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-muted-foreground">
                    {[dep.date ? formatDateShort(dep.date) : null, dep.label, dep.pending ? "pending" : null].filter(Boolean).join(" · ")}
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <span className="tabular-nums font-medium text-foreground">{usd(dep.amount)}</span>
                    {onUnlinkDeposit && dep.itemId && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" disabled={pending} onClick={() => onUnlinkDeposit(dep.itemId!)}>
                        Remove
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <dl className="space-y-1 border-t border-border pt-1.5 text-sm">
            <Row label={`Actual cash received (${review.deposits.length} deposit${review.deposits.length === 1 ? "" : "s"})`} value={usd(review.depositsTotal)} strong />
            <Row
              label="Difference from expected net" value={signed(difference)} strong
              tone={Math.abs(difference) < 0.005 ? "text-success" : "text-destructive"}
            />
          </dl>
          {onAddDeposit && (
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onAddDeposit}>Add a deposit</Button>
          )}
        </section>

        {hasDetails && (
          <section className="space-y-1 text-xs">
            <h3 className="font-semibold uppercase tracking-wide text-muted-foreground">Saved on this payment</h3>
            <dl className="space-y-1">
              {d.employeeRetirement > 0 && <Row label="Employee retirement" value={usd(d.employeeRetirement)} />}
              {d.employerRetirement > 0 && <Row label="Employer retirement" value={usd(d.employerRetirement)} />}
              {d.withholding > 0 && <Row label="Tax withholding" value={usd(d.withholding)} />}
              {d.deductions > 0 && <Row label="Other deductions" value={usd(d.deductions)} />}
            </dl>
          </section>
        )}

        {conflict && (
          <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">{review.blockedReason}</p>
        )}

        {!conflict && review.confirmed && (
          <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">
            You confirmed this difference{review.confirmedExplanation ? `: “${review.confirmedExplanation}”` : "."} Gross, withholding and deductions were not changed.
          </p>
        )}

        {!conflict && !review.confirmed && onConfirmDifference && Math.abs(review.difference) >= 0.005 && (
          <div className="space-y-1.5">
            <div className="flex items-start gap-2">
              <Checkbox id="review-payment-partial" checked={partial} onCheckedChange={(v) => setPartial(v === true)} className="mt-0.5" />
              <Label htmlFor="review-payment-partial" className="text-sm font-normal leading-snug">This was a partial payment</Label>
            </div>
            <Label htmlFor="review-payment-explanation" className="text-xs text-muted-foreground">Explanation</Label>
            <Textarea
              id="review-payment-explanation" value={explanation} onChange={(e) => setExplanation(e.target.value)} rows={2} maxLength={300}
              placeholder="Why the deposits differ from the expected net"
            />
          </div>
        )}

        <div className="flex flex-col gap-2">
          {!conflict && !review.confirmed && onConfirmDifference && Math.abs(review.difference) >= 0.005 && (
            <Button
              disabled={pending || (!partial && explanation.trim().length === 0)}
              onClick={() => onConfirmDifference({ reason: partial ? "partial_payment" : "other", explanation })}
            >
              Confirm this difference
            </Button>
          )}
          {!conflict && review.confirmed && onReopenDifference && (
            <Button variant="outline" disabled={pending} onClick={onReopenDifference}>Reopen</Button>
          )}
          {onEditDetails && (
            <Button variant="outline" onClick={onEditDetails}>Edit the payment</Button>
          )}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Review later</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
