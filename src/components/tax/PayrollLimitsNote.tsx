import { Info } from "lucide-react";
import { formatDate } from "@/lib/localDate";
import type { AnnualPayrollTaxReconciliation, DeferralAdjustmentRecommendation } from "@/lib/annualPayrollTax";

const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

const cents = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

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
  const payrollErrors = reconciliation.employers.filter((e) => e.socialSecurityOverWithheld >= 1);
  if (stopping.length === 0 && credits.length === 0 && payrollErrors.length === 0) return null;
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
        <div key={t.taxpayer} className="space-y-1.5 text-sm text-muted-foreground" data-testid={`social-security-credit-${t.taxpayer}`}>
          <p>
            {several ? (t.taxpayer === "spouse" ? "Spouse: about " : "You: about ") : "About "}
            <span className="font-medium text-foreground">{money(t.anticipatedExcessSocialSecurityCredit)}</span> more
            Social Security than the yearly maximum is expected to be withheld across {t.employerCount} employers. Each
            employer keeps withholding as usual, so paychecks do not change. The extra comes back as a credit on the
            federal tax return and is already counted in your tax estimate.
          </p>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 rounded-lg bg-background/60 p-3 text-xs">
            <dt>Withheld so far</dt>
            <dd className="text-right font-medium tabular-nums text-foreground">{cents(t.actualSocialSecurityWithheld)}</dd>
            <dt>Expected on remaining paychecks</dt>
            <dd className="text-right font-medium tabular-nums text-foreground">{cents(t.projectedSocialSecurityWithheld)}</dd>
            <dt>Yearly maximum for one person</dt>
            <dd className="text-right font-medium tabular-nums text-foreground">{cents(t.socialSecurityMaximum)}</dd>
            <dt className="font-medium text-foreground">Expected federal credit</dt>
            <dd className="text-right font-semibold tabular-nums text-foreground">{cents(t.anticipatedExcessSocialSecurityCredit)}</dd>
            {t.actualExcessSocialSecurityCredit >= 0.01 && (
              <>
                <dt>Already earned from recorded paychecks</dt>
                <dd className="text-right font-medium tabular-nums text-foreground">{cents(t.actualExcessSocialSecurityCredit)}</dd>
              </>
            )}
          </dl>
        </div>
      ))}
      {payrollErrors.map((e) => (
        <p key={`error-${e.key}`} className="text-sm text-muted-foreground" data-testid="social-security-single-employer">
          <span className="font-medium text-foreground capitalize">{e.name || e.key}</span> has recorded{" "}
          <span className="font-medium text-foreground">{cents(e.socialSecurityOverWithheld)}</span> more Social Security
          than one employer may withhold in a year. That is a payroll error for that employer to refund, so it is not
          counted as a federal credit.
        </p>
      ))}
    </div>
  );
}

/**
 * Employee retirement contributions against one person's yearly limit across
 * all employers. Shown only when the saved payroll elections go past the
 * limit: the plan keeps those elections (employers do not stop each other's
 * contributions), and a lower amount is suggested separately.
 */
export function RetirementLimitNote({
  reconciliation,
  recommendations = [],
}: {
  reconciliation: AnnualPayrollTaxReconciliation | null | undefined;
  recommendations?: DeferralAdjustmentRecommendation[];
}) {
  if (!reconciliation) return null;
  const over = reconciliation.taxpayers.filter((t) => t.employeeDeferralsOverLimit >= 1);
  if (over.length === 0) return null;
  const several = reconciliation.taxpayers.length > 1;
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-2" data-testid="retirement-limit-note">
      <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Info className="h-4 w-4 shrink-0 text-primary" />
        Retirement contribution limit in {reconciliation.taxYear}
      </p>
      {over.map((t) => {
        const rec = recommendations.find((r) => r.taxpayer === t.taxpayer);
        return (
          <div key={t.taxpayer} className="space-y-1 text-sm text-muted-foreground">
            <p>
              {several ? (t.taxpayer === "spouse" ? "Spouse: planned " : "You: planned ") : "Planned "}
              paycheck contributions add up to <span className="font-medium text-foreground">{money(t.employeeDeferrals)}</span>,
              which is <span className="font-medium text-foreground">{money(t.employeeDeferralsOverLimit)}</span> over the{" "}
              {money(t.employeeDeferralLimit)} yearly limit across all employers
              {t.employeeDeferralLimitReachedOn ? ` (reached around ${formatDate(t.employeeDeferralLimitReachedOn)})` : ""}.
              Employer contributions of {money(t.employerContributions)} are separate and do not count toward it.
            </p>
            <p>
              Each employer keeps taking the amount you elected, so the plan and paychecks still show it.
              {rec && rec.employers.length > 0 && (
                <>
                  {" "}To stay within the limit, from {formatDate(rec.effectiveFrom)} you could lower contributions to about{" "}
                  {rec.employers.map((e, i) => (
                    <span key={e.employerKey}>
                      {i > 0 ? (i === rec.employers.length - 1 ? " and " : ", ") : ""}
                      <span className="font-medium text-foreground">{money(e.suggestedPerPaycheck)}</span> per paycheck
                      {e.name ? <> at <span className="capitalize">{e.name}</span></> : null}
                    </span>
                  ))}
                  . Change the income from that date to apply it; take-home pay and the tax estimate update then.
                  {rec.unresolvedExcess >= 1 ? ` About ${money(rec.unresolvedExcess)} is already past the limit and cannot be fixed by later paychecks.` : ""}
                </>
              )}
            </p>
          </div>
        );
      })}
    </div>
  );
}
