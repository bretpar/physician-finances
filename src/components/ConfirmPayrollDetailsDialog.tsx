import { useEffect, useMemo, useState } from "react";
import { AlertTriangle } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useUpdatePersonalIncome, type PersonalIncomeEntry } from "@/hooks/usePersonalIncome";
import { usePersonalReconciliations } from "@/hooks/useDepositReconciliation";
import { fromCents, toCents } from "@/lib/depositReconciliation";
import { parseDollarsToCents } from "@/lib/depositAllocation";
import { checkPayrollArithmetic, savedPostTaxCents, type PayrollFields } from "@/lib/payrollConfirmation";
import { formatDateShort } from "@/lib/localDate";

const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

const FIELDS: Array<{ key: keyof PayrollFields; label: string }> = [
  { key: "gross_amount", label: "Gross pay" },
  { key: "federal_withholding", label: "Federal income tax" },
  { key: "ss_withholding", label: "Social Security" },
  { key: "medicare_withholding", label: "Medicare" },
  { key: "state_withholding", label: "State tax" },
  { key: "retirement_401k", label: "Retirement (your contribution)" },
  { key: "healthcare_deduction", label: "Health insurance" },
  { key: "hsa_contribution", label: "HSA" },
  { key: "pre_tax_deductions", label: "Other pre-tax deductions (incl. FSA)" },
];

const num = (v: unknown) => Number(v) || 0;

function initialValues(e: Record<string, any>): Record<keyof PayrollFields, string> {
  const ss = num(e.ss_withholding);
  const medicare = num(e.medicare_withholding);
  let federal = num(e.federal_withholding);
  // A saved total with no split: the part not yet classified starts in the
  // federal income tax field for the user to check against the pay statement.
  const total = num(e.taxes_withheld);
  if (total > federal + ss + medicare + 0.004) federal = Math.max(0, total - ss - medicare);
  const v: PayrollFields = {
    gross_amount: num(e.gross_amount),
    federal_withholding: federal,
    ss_withholding: ss,
    medicare_withholding: medicare,
    state_withholding: num(e.state_withholding),
    retirement_401k: num(e.retirement_401k),
    healthcare_deduction: num(e.healthcare_deduction),
    hsa_contribution: num(e.hsa_contribution),
    pre_tax_deductions: num(e.pre_tax_deductions),
  };
  return Object.fromEntries(Object.entries(v).map(([k, n]) => [k, n.toFixed(2)])) as Record<keyof PayrollFields, string>;
}

/**
 * Confirm Payroll Details — the ONLY step that turns a provisional paycheck
 * (a Planner estimate saved to the ledger) into confirmed actual payroll.
 *
 * The user checks or corrects gross, withholding, retirement and deductions.
 * Calculated net and the actual allocated bank cash are shown side by side and
 * never written into one another: bank links and allocations are untouched.
 * Nothing is saved until the user presses Confirm.
 */
export default function ConfirmPayrollDetailsDialog({ entry, open, onOpenChange }: {
  entry: PersonalIncomeEntry | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const update = useUpdatePersonalIncome();
  const { byCanonical } = usePersonalReconciliations();
  const [values, setValues] = useState<Record<keyof PayrollFields, string> | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    if (open && entry) { setValues(initialValues(entry as any)); setAcknowledged(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entry?.id]);

  const recon = entry ? byCanonical.get(entry.id)?.reconciliation : undefined;
  const allocatedCents = recon && recon.deposits.length > 0 ? recon.receivedCents : null;

  const postTaxCents = savedPostTaxCents(entry as any);

  const parsed = useMemo(() => {
    if (!values) return null;
    const cents = Object.fromEntries(FIELDS.map((f) => [f.key, parseDollarsToCents(values[f.key])])) as Record<keyof PayrollFields, number>;
    const invalid = Object.values(cents).some((c) => !Number.isFinite(c));
    const fields = Object.fromEntries(FIELDS.map((f) => [f.key, invalid ? NaN : fromCents(cents[f.key])])) as unknown as PayrollFields;
    return { fields, invalid, check: checkPayrollArithmetic(fields, allocatedCents, postTaxCents) };
  }, [values, allocatedCents, postTaxCents]);

  if (!entry || !values || !parsed) return null;
  const { check, fields, invalid } = parsed;
  const blocking = invalid || toCents(fields.gross_amount) <= 0 || check.issues.some((i) => /negative|more than gross/.test(i));
  const cashMismatch = check.differenceCents != null && check.differenceCents !== 0;

  const confirm = () => {
    const saved: any = entry;
    const patch: any = {
      id: entry.id,
      gross_amount: fields.gross_amount,
      paycheck_amount: fields.gross_amount,
      federal_withholding: fields.federal_withholding,
      ss_withholding: fields.ss_withholding,
      medicare_withholding: fields.medicare_withholding,
      taxes_withheld: fromCents(check.federalTotalCents),
      state_withholding: fields.state_withholding,
      retirement_401k: fields.retirement_401k,
      healthcare_deduction: fields.healthcare_deduction,
      pre_tax_deductions: fields.pre_tax_deductions,
      // Net Received is the net these payroll figures produce — never the bank cash.
      deposited_amount: fromCents(check.calculatedNetCents),
      // Explicit confirmation: reportable from here on, no separate review step.
      needs_review: false,
      reviewed_at: new Date().toISOString(),
    };
    // Only touch the linked HSA record when the amount actually changed.
    if (toCents(fields.hsa_contribution) !== toCents(saved.hsa_contribution)) {
      patch.hsa_contribution = fields.hsa_contribution;
      patch.income_date = entry.income_date;
      patch.source_id = entry.source_id ?? null;
    }
    update.mutate(patch, { onSuccess: () => onOpenChange(false) });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!update.isPending) onOpenChange(o); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="confirm-payroll-dialog">
        <DialogHeader>
          <DialogTitle>Confirm payroll details</DialogTitle>
          <DialogDescription>
            {entry.name || entry.company || "Paycheck"} · {formatDateShort(entry.income_date)}. These figures are a Planner
            estimate. Check them against the pay statement, correct anything that differs, then confirm.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {FIELDS.map((f) => (
            <div key={f.key} className={cn(f.key === "gross_amount" && "sm:col-span-2")}>
              <Label htmlFor={`cp-${f.key}`} className="text-xs text-muted-foreground">{f.label}</Label>
              <Input
                id={`cp-${f.key}`}
                inputMode="decimal"
                className="mt-1 h-9 tabular-nums"
                value={values[f.key]}
                onChange={(ev) => { setValues({ ...values, [f.key]: ev.target.value }); setAcknowledged(false); }}
              />
            </div>
          ))}
        </div>

        <dl className="space-y-1 rounded-lg border border-border p-3 text-sm">
          {postTaxCents > 0 && (
            <div className="flex justify-between" data-testid="confirm-payroll-post-tax">
              <dt className="text-muted-foreground">After-tax deductions (saved)</dt>
              <dd className="tabular-nums font-medium">−{usd(fromCents(postTaxCents))}</dd>
            </div>
          )}
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Calculated net pay</dt>
            <dd className="tabular-nums font-medium">{invalid ? "—" : usd(fromCents(check.calculatedNetCents))}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Actual bank deposit allocated</dt>
            <dd className="tabular-nums font-medium">{allocatedCents == null ? "None linked" : usd(fromCents(allocatedCents))}</dd>
          </div>
          {check.differenceCents != null && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Difference</dt>
              <dd className={cn("tabular-nums font-semibold", check.differenceCents === 0 ? "text-success" : "text-warning")}>
                {check.differenceCents === 0 ? "None" : usd(fromCents(Math.abs(check.differenceCents)))}
              </dd>
            </div>
          )}
        </dl>

        {(invalid || check.issues.length > 0) && (
          <div className="rounded-md border border-warning/40 bg-warning/5 p-3 text-xs space-y-1" role="alert">
            <p className="flex items-center gap-1.5 font-semibold text-foreground">
              <AlertTriangle className="h-3.5 w-3.5 text-warning" /> These figures don&apos;t add up yet
            </p>
            {invalid && <p className="text-muted-foreground">Enter each amount as a number.</p>}
            {check.issues.map((i) => <p key={i} className="text-muted-foreground">{i}</p>)}
            {cashMismatch && !blocking && (
              <label className="flex cursor-pointer items-start gap-2 pt-1 text-foreground">
                <input type="checkbox" className="mt-0.5" checked={acknowledged} onChange={(ev) => setAcknowledged(ev.target.checked)} />
                <span>These are the figures on the pay statement. Keep the bank deposit as it is and leave the difference open on this paycheck.</span>
              </label>
            )}
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          Confirming saves these as your actual payroll figures. Linked bank deposits and allocations are not changed.
        </p>

        <DialogFooter>
          <Button variant="ghost" disabled={update.isPending} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={update.isPending || blocking || (cashMismatch && !acknowledged)} onClick={confirm}>
            {update.isPending ? "Saving…" : "Confirm payroll details"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
