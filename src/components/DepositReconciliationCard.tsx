import { useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import ReviewPaymentDialog from "@/components/ReviewPaymentDialog";
import { buildDifferenceReview, type PaymentReview } from "@/lib/paymentResolution";
import {
  buildAcceptance, fromCents, isOpenForDeposits, RECONCILIATION_STATUS_LABEL, type ReconciliationStatus, type DifferenceAcceptance,
} from "@/lib/depositReconciliation";
import {
  useAcceptDepositDifference, useReopenDepositDifference, useDepositDifferenceAcceptances, type RecordReconciliation,
} from "@/hooks/useDepositReconciliation";
import { formatDateShort } from "@/lib/localDate";

const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

const STATUS_TONE: Record<ReconciliationStatus, string> = {
  unmatched: "bg-muted text-muted-foreground",
  partially_matched: "bg-warning/15 text-warning",
  reconciled: "bg-success/15 text-success",
  discrepancy: "bg-destructive/15 text-destructive",
  confirmed_difference: "bg-primary/10 text-primary",
};

export function ReconciliationStatusBadge({ status, className }: { status: ReconciliationStatus; className?: string }) {
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide", STATUS_TONE[status], className)}>
      {RECONCILIATION_STATUS_LABEL[status]}
    </span>
  );
}

/** Review Payment model for a linked paycheck or payment, from its existing reconciliation. */
export function reviewOfRecord(
  record: RecordReconciliation,
  extra: { gross?: number; entry?: Record<string, any> | null; acceptance?: DifferenceAcceptance | null } = {},
): PaymentReview {
  const r = record.reconciliation;
  const confirmed = r.status === "confirmed_difference";
  return buildDifferenceReview({
    key: record.acceptanceKey,
    groupId: record.groupId,
    label: record.label,
    date: record.date,
    gross: extra.gross ?? (Number(extra.entry?.gross_amount) || Number(extra.entry?.paycheck_amount) || fromCents(r.expectedCents)),
    entry: extra.entry,
    expectedCents: r.expectedCents,
    receivedCents: r.receivedCents,
    deposits: record.deposits
      .filter((d) => r.deposits.some((c) => c.id === d.id) || r.pendingDeposits.some((c) => c.id === d.id))
      .map((d) => ({ id: d.id, itemId: d.itemId, label: d.label, date: d.date ?? null, amount: Math.abs(d.amount), account: d.account, pending: d.pending })),
    confirmed,
    confirmedExplanation: confirmed ? (extra.acceptance?.reason === "partial_payment" ? [`Partial payment`, extra.acceptance?.explanation].filter(Boolean).join(" — ") : extra.acceptance?.explanation) : undefined,
    acceptanceStale: r.acceptanceStale,
  });
}

function DepositList({ record, onUnlinkDeposit, unlinkPending }: {
  record: RecordReconciliation;
  onUnlinkDeposit?: (itemId: string) => void;
  unlinkPending?: boolean;
}) {
  if (record.deposits.length === 0) {
    return <p className="text-xs text-muted-foreground">No bank deposits linked yet.</p>;
  }
  return (
    <ul className="space-y-1.5">
      {record.deposits.map((d) => (
        <li key={d.id} className="flex items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{d.label}</p>
            <p className="text-muted-foreground">
              {[
                d.account || "Bank account",
                d.date ? formatDateShort(d.date) : null,
                d.combinedDepositAmount != null ? `of ${usd(d.combinedDepositAmount)} deposited` : null,
                d.pending ? "Pending — not counted yet" : null,
              ].filter(Boolean).join(" · ")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <span className="tabular-nums font-medium text-foreground">{usd(Math.abs(d.amount))}</span>
            {onUnlinkDeposit && d.itemId && (
              <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" disabled={unlinkPending} onClick={() => onUnlinkDeposit(d.itemId!)}>
                Unlink
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Retirement funded after the deposit: it lowers cash on hand, never the expected bank deposit. */
export function AfterDepositRows({ record }: { record: RecordReconciliation }) {
  const after = record.afterDepositCents ?? 0;
  if (after <= 0) return null;
  return (
    <>
      <div className="flex justify-between gap-3"><dt className="min-w-0 text-muted-foreground">Retirement you fund after deposit</dt><dd className="shrink-0 tabular-nums">−{usd(fromCents(after))}</dd></div>
      <div className="flex justify-between gap-3" data-testid="remaining-cash-after-retirement"><dt className="min-w-0 text-muted-foreground">Remaining cash after retirement</dt><dd className="shrink-0 tabular-nums font-medium">{usd(fromCents(Math.max(0, record.reconciliation.expectedCents - after)))}</dd></div>
    </>
  );
}

function Totals({ record }: { record: RecordReconciliation }) {
  const r = record.reconciliation;
  const diff = r.differenceCents;
  return (
    <dl className="space-y-1 text-xs">
      <div className="flex justify-between"><dt className="text-muted-foreground">Expected bank deposit</dt><dd className="tabular-nums font-medium">{usd(fromCents(r.expectedCents))}</dd></div>
      <div className="flex justify-between"><dt className="text-muted-foreground">Total received</dt><dd className="tabular-nums font-medium">{usd(fromCents(r.receivedCents))}</dd></div>
      {diff !== 0 && (
        <div className="flex justify-between">
          <dt className="text-muted-foreground">{diff < 0 ? "Still outstanding" : "Received above expected"}</dt>
          <dd className={cn("tabular-nums font-semibold", diff < 0 ? "text-warning" : "text-destructive")}>{usd(fromCents(Math.abs(diff)))}</dd>
        </div>
      )}
      <AfterDepositRows record={record} />
    </dl>
  );
}

/**
 * Bank reconciliation for one paycheck or payment: expected net, each linked
 * deposit, total received and what is still open. Adding a deposit never
 * interrupts with a warning; the mismatch review appears only when the user
 * chooses to finish. Nothing here edits gross pay, withholding or deductions.
 */
export default function DepositReconciliationCard({
  record, onAddDeposit, onUnlinkDeposit, onReviewDetails, onEditAllocation, unlinkPending, className, gross, details,
}: {
  record: RecordReconciliation;
  /** Saved gross of the payment and its saved payroll detail, shown in Review Payment. */
  gross?: number;
  details?: Record<string, any> | null;
  /** Opens the combined-payment review for the deposit this paycheck is a share of. */
  onEditAllocation?: (depositEntryId: string) => void;
  onAddDeposit?: () => void;
  onUnlinkDeposit?: (itemId: string) => void;
  onReviewDetails?: () => void;
  unlinkPending?: boolean;
  className?: string;
}) {
  const [reviewOpen, setReviewOpen] = useState(false);
  const accept = useAcceptDepositDifference();
  const reopen = useReopenDepositDifference();
  const acceptance = useDepositDifferenceAcceptances().data?.get(record.acceptanceKey) ?? null;
  const r = record.reconciliation;
  const mismatch = r.deposits.length > 0 && r.differenceCents !== 0;

  return (
    <section className={cn("rounded-lg border border-border p-3 space-y-3", className)} data-testid="deposit-reconciliation">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Bank deposits</h3>
        <ReconciliationStatusBadge status={r.status} />
      </div>
      <DepositList record={record} onUnlinkDeposit={onUnlinkDeposit} unlinkPending={unlinkPending} />
      <Totals record={record} />
      {r.acceptanceStale && (
        <p className="text-xs text-destructive">The deposits or expected amount changed after you confirmed this difference. Please review it again.</p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {onAddDeposit && isOpenForDeposits(r) && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onAddDeposit}>
            {r.deposits.length === 0 ? "Link a deposit" : "Add another deposit"}
          </Button>
        )}
        {onEditAllocation && record.combinedDepositEntryId && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onEditAllocation(record.combinedDepositEntryId!)}>
            Edit combined payment
          </Button>
        )}
        {mismatch && r.status !== "confirmed_difference" && (
          <Button size="sm" className="h-7 text-xs" onClick={() => setReviewOpen(true)}>Finish reconciling</Button>
        )}
        {!(mismatch && r.status !== "confirmed_difference") && r.deposits.length > 0 && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setReviewOpen(true)}>Review payment</Button>
        )}
        {r.status === "confirmed_difference" && (
          <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={reopen.isPending} onClick={() => reopen.mutate(record.acceptanceKey)}>
            Reopen for more deposits
          </Button>
        )}
      </div>

      <ReviewPaymentDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        review={reviewOpen ? reviewOfRecord(record, { gross, entry: details, acceptance }) : null}
        pending={accept.isPending || reopen.isPending || unlinkPending}
        onAddDeposit={onAddDeposit ? () => { setReviewOpen(false); onAddDeposit(); } : undefined}
        onUnlinkDeposit={onUnlinkDeposit}
        onEditDetails={onReviewDetails ? () => { setReviewOpen(false); onReviewDetails(); } : undefined}
        onReopenDifference={() => reopen.mutate(record.acceptanceKey)}
        onConfirmDifference={({ reason, explanation }) =>
          accept.mutate(
            { key: record.acceptanceKey, acceptance: { ...buildAcceptance(fromCents(r.expectedCents), r.deposits), reason, ...(explanation.trim() ? { explanation: explanation.trim() } : {}) } },
            { onSuccess: () => setReviewOpen(false) },
          )
        }
      />
    </section>
  );
}

/**
 * Compact Income-page alert: paychecks or payments whose linked deposits do
 * not match and have not been accepted. Each item opens that record.
 */
export function DepositDiscrepancyAlert({
  records, onOpen, className,
}: {
  records: RecordReconciliation[];
  onOpen: (record: RecordReconciliation) => void;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  if (records.length === 0) return null;
  const count = records.length;
  return (
    <div className={cn("rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2", className)} role="status" data-testid="deposit-discrepancy-alert">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 text-xs text-foreground">
          <span className="font-semibold">{count} {count === 1 ? "payment has" : "payments have"} deposits that don&apos;t match</span>
          <span className="text-muted-foreground"> · review to confirm or correct</span>
        </p>
        <Button size="sm" variant="outline" className="h-7 shrink-0 text-xs" onClick={() => (count === 1 ? onOpen(records[0]) : setExpanded((v) => !v))}>
          {count === 1 || !expanded ? "Review" : "Hide"}
        </Button>
      </div>
      {expanded && count > 1 && (
        <ul className="mt-2 space-y-1">
          {records.map((rec) => (
            <li key={rec.canonicalId}>
              <button type="button" className="flex w-full items-center justify-between gap-2 rounded px-1 py-1 text-left text-xs hover:bg-destructive/10" onClick={() => onOpen(rec)}>
                <span className="truncate text-foreground">{rec.label}{rec.date ? ` · ${formatDateShort(rec.date)}` : ""}</span>
                <span className="shrink-0 tabular-nums font-medium text-destructive">
                  {rec.reconciliation.differenceCents > 0 ? "+" : "−"}{usd(fromCents(Math.abs(rec.reconciliation.differenceCents)))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Banner for a bank deposit released from a linked payment and awaiting a decision. */
export function ReleasedDepositNotice({
  onCountAsIncome, onLinkElsewhere, pending, className,
}: {
  onCountAsIncome: () => void;
  onLinkElsewhere?: () => void;
  pending?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("rounded-md border border-warning/40 bg-warning/5 p-3 space-y-2", className)} data-testid="released-deposit-notice">
      <p className="text-xs font-semibold text-foreground">Unlinked deposit — not counted as income</p>
      <p className="text-xs text-muted-foreground leading-relaxed">
        This deposit was removed from a payment that is already recorded, so it isn&apos;t counted again. Link it to the right payment, or count it as separate income if it really is.
      </p>
      <div className="flex flex-wrap gap-1.5">
        {onLinkElsewhere && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onLinkElsewhere}>Link to a payment</Button>}
        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={pending} onClick={onCountAsIncome}>Count as separate income</Button>
      </div>
    </div>
  );
}

