import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatDateShort } from "@/lib/localDate";
import {
  RETIREMENT_OUTCOME_LABEL, expectedNetFor, previewPaymentResolution,
  type PaymentReview, type RetirementOutcome,
} from "@/lib/paymentResolution";

const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
const signed = (n: number) => (Math.abs(n) < 0.005 ? usd(0) : `${n > 0 ? "+" : "−"}${usd(Math.abs(n))}`);

const OUTCOME_HELP: Record<RetirementOutcome, string> = {
  withheld: "Counted once as an employee contribution from this payment.",
  separate: "Not counted from this payment. It counts only from its own contribution record.",
  not_contributed: "Not counted, and no longer held against your limits.",
  unverified: "Not counted, but still held against your contribution limits.",
};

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
  /** conflict: save the confirmed gross and retirement answer. */
  onConfirmResolution?: (choice: { gross: number; retirement: RetirementOutcome; explanation: string }) => void;
  onUndoResolution?: () => void;
  /** difference: accept the mismatch as it stands. */
  onConfirmDifference?: (choice: { reason: "partial_payment" | "other"; explanation: string }) => void;
  onReopenDifference?: () => void;
  onAddDeposit?: () => void;
  onUnlinkDeposit?: (itemId: string) => void;
  /** Opens the existing edit form, where gross and expected net are corrected. */
  onEditDetails?: () => void;
}

/**
 * Review Payment: gross income, expected net and cash received shown side by
 * side and kept independent. Confirming here saves a reversible answer; it
 * never edits a paycheck, payment or deposit record.
 */
export default function ReviewPaymentDialog({
  open, onOpenChange, review, pending, onConfirmResolution, onUndoResolution, onConfirmDifference, onReopenDifference,
  onAddDeposit, onUnlinkDeposit, onEditDetails,
}: ReviewPaymentDialogProps) {
  const [gross, setGross] = useState("");
  const [retirement, setRetirement] = useState<RetirementOutcome>("unverified");
  const [explanation, setExplanation] = useState("");
  const [partial, setPartial] = useState(false);

  const reviewKey = review?.key;
  useEffect(() => {
    if (!open || !review) return;
    const applied = review.resolution && !review.resolutionStale ? review.resolution : undefined;
    setGross(String(review.confirmedGross));
    setRetirement(applied?.retirement ?? (review.details.employeeRetirement > 0 ? "unverified" : "not_contributed"));
    setExplanation(applied?.explanation ?? review.confirmedExplanation ?? "");
    setPartial(false);
    // Reset only when a different payment is opened, not on every refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reviewKey]);

  const grossNum = Number(gross);
  const grossValid = Number.isFinite(grossNum) && grossNum > 0;
  const conflict = review?.mode === "conflict";
  const preview = useMemo(
    () => (review && conflict && grossValid ? previewPaymentResolution(review, { gross: grossNum, retirement }) : []),
    [review, conflict, grossValid, grossNum, retirement],
  );
  if (!review) return null;

  const applied = conflict && !!review.resolution && !review.resolutionStale;
  const expectedNet = conflict && grossValid ? expectedNetFor(review.details, grossNum, retirement) : review.expectedNet;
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

        {review.resolutionStale && (
          <p role="status" className="rounded-md border border-warning/40 bg-warning/5 p-2 text-xs text-foreground">
            The records behind this payment changed after you confirmed it, so that confirmation is no longer used. Please review it again.
          </p>
        )}
        {review.acceptanceStale && (
          <p role="status" className="rounded-md border border-warning/40 bg-warning/5 p-2 text-xs text-foreground">
            The deposits or expected amount changed after you confirmed this difference. Please review it again.
          </p>
        )}

        <dl className="space-y-1.5 text-sm" data-testid="review-payment-amounts">
          <Row label={conflict ? "Original planned gross" : "Gross income"} value={usd(review.originalGross)} />
          <Row label="Currently counted as income" value={usd(review.countedNow)} tone={conflict && !applied && review.countedNow !== review.originalGross ? "text-destructive" : undefined} />
          {conflict && review.resolvable ? (
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="review-payment-gross" className="min-w-0 font-normal text-muted-foreground">Confirmed actual gross</Label>
              <Input
                id="review-payment-gross" inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)}
                className="h-8 w-32 text-right tabular-nums" aria-invalid={!grossValid}
              />
            </div>
          ) : null}
          <Row label="Expected net payment" value={usd(expectedNet)} />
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

        {conflict && !review.resolvable && (
          <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">{review.blockedReason}</p>
        )}

        {conflict && review.resolvable && (
          <>
            {d.employeeRetirement + d.employerRetirement > 0 && (
              <fieldset className="space-y-1.5">
                <legend className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  The {usd(d.employeeRetirement + d.employerRetirement)} retirement was
                </legend>
                <RadioGroup value={retirement} onValueChange={(v) => setRetirement(v as RetirementOutcome)} className="gap-1.5">
                  {(Object.keys(RETIREMENT_OUTCOME_LABEL) as RetirementOutcome[]).map((o) => (
                    <div key={o} className="flex items-start gap-2">
                      <RadioGroupItem value={o} id={`retirement-${o}`} className="mt-0.5" />
                      <Label htmlFor={`retirement-${o}`} className="min-w-0 text-sm font-normal leading-snug">
                        {RETIREMENT_OUTCOME_LABEL[o]}
                        {retirement === o && <span className="block text-xs text-muted-foreground">{OUTCOME_HELP[o]}</span>}
                      </Label>
                    </div>
                  ))}
                </RadioGroup>
              </fieldset>
            )}

            <section className="space-y-1 rounded-lg bg-muted p-3 text-xs" data-testid="review-payment-preview">
              <h3 className="font-semibold uppercase tracking-wide text-muted-foreground">What confirming changes</h3>
              {preview.map((r) => (
                <div key={r.label}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 text-muted-foreground">{r.label}</span>
                    <span className="shrink-0 tabular-nums font-medium text-foreground">
                      {r.label.startsWith("Linked deposits") ? `${signed(r.before)} → ${signed(r.after)}` : `${usd(r.before)} → ${usd(r.after)}`}
                    </span>
                  </div>
                  {r.note && <p className="text-muted-foreground">{r.note}</p>}
                </div>
              ))}
              <p className="pt-1 text-muted-foreground">
                Your saved payment, deposits and retirement records stay exactly as they are. You can undo this at any time.
              </p>
            </section>
          </>
        )}

        {!conflict && review.confirmed && (
          <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">
            You confirmed this difference{review.confirmedExplanation ? `: “${review.confirmedExplanation}”` : "."} Gross, withholding and deductions were not changed.
          </p>
        )}

        {((conflict && review.resolvable) || (!conflict && !review.confirmed && onConfirmDifference && Math.abs(review.difference) >= 0.005)) && (
          <div className="space-y-1.5">
            {!conflict && (
              <div className="flex items-start gap-2">
                <Checkbox id="review-payment-partial" checked={partial} onCheckedChange={(v) => setPartial(v === true)} className="mt-0.5" />
                <Label htmlFor="review-payment-partial" className="text-sm font-normal leading-snug">This was a partial payment</Label>
              </div>
            )}
            <Label htmlFor="review-payment-explanation" className="text-xs text-muted-foreground">
              Explanation{conflict ? " (optional)" : ""}
            </Label>
            <Textarea
              id="review-payment-explanation" value={explanation} onChange={(e) => setExplanation(e.target.value)} rows={2} maxLength={300}
              placeholder={conflict ? "For your records" : "Why the deposits differ from the expected net"}
            />
          </div>
        )}

        <div className="flex flex-col gap-2">
          {conflict && review.resolvable && onConfirmResolution && (
            <Button disabled={pending || !grossValid} onClick={() => onConfirmResolution({ gross: grossNum, retirement, explanation })}>
              {applied ? "Update confirmation" : "Confirm payment"}
            </Button>
          )}
          {applied && onUndoResolution && (
            <Button variant="outline" disabled={pending} onClick={onUndoResolution}>Undo confirmation</Button>
          )}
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
            <Button variant="outline" onClick={onEditDetails}>Correct gross or expected net</Button>
          )}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Review later</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
