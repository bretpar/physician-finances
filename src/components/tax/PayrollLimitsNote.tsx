import { Info } from "lucide-react";
import { formatDate } from "@/lib/localDate";
import type { AnnualPayrollTaxReconciliation } from "@/lib/annualPayrollTax";

const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/**
 * Plain-language summary of the year's payroll-tax limits: when each employer
 * is expected to stop withholding Social Security, and any Social Security
 * withheld above one person's yearly maximum across several employers.
 * Renders nothing when neither applies.
 */
export function PayrollLimitsNote({ reconciliation }: { reconciliation: AnnualPayrollTaxReconciliation | null | undefined }) {
  if (!reconciliation) return null;
  const stopping = reconciliation.employers.filter((e) => e.socialSecurityStopsOn);
  const credits = reconciliation.taxpayers.filter((t) => t.anticipatedExcessSocialSecurityCredit >= 1);
  if (stopping.length === 0 && credits.length === 0) return null;
  const several = reconciliation.taxpayers.length > 1;
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-2" data-testid="payroll-limits-note">
      <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Info className="h-4 w-4 shrink-0 text-primary" />
        Social Security limit in {reconciliation.taxYear}
      </p>
      {stopping.map((e) => (
        <p key={e.key} className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground capitalize">{e.name || e.key}</span> is expected to stop taking
          Social Security around {formatDate(e.socialSecurityStopsOn!)}, once pay there reaches {money(reconciliation.socialSecurityWageBase)}.
        </p>
      ))}
      {credits.map((t) => (
        <p key={t.taxpayer} className="text-sm text-muted-foreground">
          {several ? (t.taxpayer === "spouse" ? "Spouse: about " : "You: about ") : "About "}
          <span className="font-medium text-foreground">{money(t.anticipatedExcessSocialSecurityCredit)}</span> more
          Social Security than the yearly maximum is expected to be withheld across {t.employerCount} employers. Each
          employer keeps withholding as usual, so paychecks do not change. The extra comes back as a credit on the
          federal tax return.
        </p>
      ))}
    </div>
  );
}
