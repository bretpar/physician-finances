import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import ConfirmPayrollDetailsDialog from "@/components/ConfirmPayrollDetailsDialog";
import { summarizeProvisionalPayroll } from "@/lib/payrollConfirmation";
import { formatDateShort } from "@/lib/localDate";
import type { PersonalIncomeEntry } from "@/hooks/usePersonalIncome";

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Math.round(n));

/**
 * Compact warning shown wherever tax figures are presented: some paychecks
 * hold a Planner estimate that was never confirmed against a pay statement.
 * They are counted as projected income only — never as actual income or as
 * taxes actually withheld — until each one is confirmed.
 */
export default function UnconfirmedPayrollNote({ entries, taxYear, className }: {
  entries: ReadonlyArray<any> | null | undefined;
  taxYear?: number | null;
  className?: string;
}) {
  const summary = useMemo(() => summarizeProvisionalPayroll(entries, taxYear), [entries, taxYear]);
  const [listOpen, setListOpen] = useState(false);
  const [target, setTarget] = useState<PersonalIncomeEntry | null>(null);
  if (summary.count === 0) return null;
  const one = summary.count === 1;
  return (
    <>
      <div
        className={cn("flex items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning/5 px-3 py-2", className)}
        role="status"
        data-testid="unconfirmed-payroll-note"
      >
        <p className="min-w-0 text-xs text-foreground">
          <span className="font-semibold">{summary.count} paycheck{one ? "" : "s"} with unconfirmed payroll</span>
          <span className="text-muted-foreground">
            {" "}· {usd(summary.gross)} estimated income and {usd(summary.federalWithholding + summary.stateWithholding)} estimated
            withholding count as projected only, not as actual income or taxes paid.
          </span>
        </p>
        <Button
          size="sm"
          variant="outline"
          className="h-7 shrink-0 text-xs"
          onClick={() => (one ? setTarget(summary.entries[0]) : setListOpen(true))}
        >
          {one ? "Confirm" : "Review"}
        </Button>
      </div>

      <Dialog open={listOpen} onOpenChange={setListOpen}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Unconfirmed payroll</DialogTitle>
            <DialogDescription>
              These paychecks were recorded from Planner estimates. Confirm each one against its pay statement to count it as actual income.
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-2">
            {summary.entries.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{e.name || e.company || "Paycheck"}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateShort(e.income_date)} · estimated gross {usd(Number(e.gross_amount) || 0)}
                  </p>
                </div>
                <Button size="sm" variant="outline" className="h-8 shrink-0 text-xs" onClick={() => { setListOpen(false); setTarget(e); }}>
                  Confirm payroll details
                </Button>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>

      <ConfirmPayrollDetailsDialog entry={target} open={!!target} onOpenChange={(o) => { if (!o) setTarget(null); }} />
    </>
  );
}
