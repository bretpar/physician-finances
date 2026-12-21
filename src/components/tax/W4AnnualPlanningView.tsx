import { Link } from "react-router-dom";
import { AlertCircle, ArrowDown, ArrowUp, Check } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useCompanies } from "@/contexts/CompanyContext";
import { useW4Calculation } from "@/hooks/useW4Calculation";
import { useSelectedFinancialYear } from "@/lib/financialYearStore";
import { currentTaxYear } from "@/lib/taxYearContext";
import { reviewPaymentsPath } from "@/lib/reviewPaymentsLink";
import { CurrentExtraW4Field, employerSlug } from "@/components/tax/W4PaycheckAdjustmentCard";
import type { AnnualW4EmployerPlan } from "@/lib/w4AnnualPlan";

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Math.round(n));
const fmtCents = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
    Number.isFinite(n) ? n : 0,
  );

const BASELINE_SOURCE_LABEL: Record<string, string> = {
  planner: "From this employer's planned paychecks",
  settings: "From the expected withholding saved for this employer",
  history: "From paychecks recorded this year",
};

/**
 * Annual Planning mode of the W-4 Calculator.
 *
 * PRESENTATION ONLY: every figure is `useW4Calculation(...).annualPlan`.
 * Plans the selected year when it is the current or an upcoming year; a past
 * year has nothing left to plan, so the current year is used instead.
 */
export default function W4AnnualPlanningView() {
  const selectedYear = useSelectedFinancialYear();
  const planningYear = Math.max(selectedYear, currentTaxYear());
  const {
    annualPlan: plan,
    isCalculating,
    unavailable,
    retry,
    hasNonW2Income,
    fundBusinessTaxThroughPayroll,
    setFundBusinessTaxThroughPayroll,
    excludedUnclassifiedPayments,
    provisional,
  } = useW4Calculation({ taxYear: planningYear });
  const { updateCompany } = useCompanies();

  if (unavailable) {
    return (
      <Card>
        <CardContent className="p-4 space-y-2" role="alert" data-testid="w4-annual-unavailable">
          <p className="text-sm font-medium text-foreground flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-warning" />
            <span>Your annual W-4 plan isn&apos;t available right now.</span>
          </p>
          <p className="text-xs text-muted-foreground">
            Some of your saved records couldn&apos;t be loaded, so no amount is shown.
          </p>
          <Button size="sm" variant="outline" onClick={() => retry()}>Try again</Button>
        </CardContent>
      </Card>
    );
  }
  if (isCalculating) {
    return (
      <Card>
        <CardContent className="p-4">
          <p className="text-sm text-muted-foreground" role="status" data-testid="w4-annual-calculating">
            Calculating your annual W-4 plan…
          </p>
        </CardContent>
      </Card>
    );
  }
  if (plan.employers.length === 0) return null;

  const planned = plan.employers.filter((e) => e.hasIncome);
  const idle = plan.employers.filter((e) => !e.hasIncome);
  const incomplete = planned.filter((e) => e.missing.length > 0);
  const awaiting = planned.filter((e) => e.awaitingRecordPaychecks > 0);

  return (
    <div className="space-y-4" data-testid="w4-annual" data-tax-year={plan.taxYear} data-complete={plan.complete}>
      <p className="text-sm font-medium text-foreground">
        Plan for {plan.taxYear}
        {plan.taxYear === currentTaxYear() && (
          <span className="font-normal text-muted-foreground"> · choose next year in the year selector to plan it</span>
        )}
      </p>

      {!plan.complete && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 space-y-2" role="alert" data-testid="w4-annual-missing">
          <p className="text-sm font-medium text-foreground flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-warning" />
            <span>More information is needed before an annual amount can be recommended.</span>
          </p>
          <ul className="text-xs text-foreground space-y-1 list-disc pl-5">
            {plan.missingInputs.map((m) => (
              <li key={m}>
                {m} is missing.{" "}
                <Link to="/projected-income" className="font-medium underline underline-offset-2">Open the Income Planner</Link>
              </li>
            ))}
            {incomplete.map((e) => (
              <li key={e.streamId}>
                <span className="font-medium">{e.company}:</span> {e.missing.join(", ")}.{" "}
                <Link
                  to={e.companyId ? `/settings?company=${encodeURIComponent(e.companyId)}&open=withholding` : "/settings?section=companies"}
                  className="font-medium underline underline-offset-2"
                >
                  Open in Settings → Companies
                </Link>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            Missing amounts are never treated as $0, so no recommendation is shown for any employer until these are filled in.
          </p>
        </div>
      )}

      {provisional && excludedUnclassifiedPayments > 0.005 && (
        <p className="text-xs text-muted-foreground rounded-md border border-border bg-muted/30 p-2" data-testid="w4-annual-unclassified">
          {fmtCents(excludedUnclassifiedPayments)} in estimated payments is not marked Federal or State. Payments already made
          are not part of the annual plan, so the amounts below are unaffected.{" "}
          <Link to={reviewPaymentsPath(plan.taxYear)} className="font-medium underline underline-offset-2">Review payments</Link>
        </p>
      )}

      <div className="space-y-3">
        {planned.map((e) => (
          <EmployerCard
            key={e.streamId}
            employer={e}
            taxYear={plan.taxYear}
            readOnly={plan.taxYear > currentTaxYear()}
            onSaveCurrent={async (next) => {
              if (e.companyId) await updateCompany(e.companyId, { currentExtraW4Withholding: next }, { taxYear: plan.taxYear });
            }}
          />
        ))}
      </div>

      {idle.length > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="w4-annual-idle">
          No pay is planned or recorded for {plan.taxYear} from {idle.map((e) => e.company).join(", ")}, so{" "}
          {idle.length === 1 ? "it is" : "they are"} left out of this plan. Add the income in the Income Planner if you expect it.
        </p>
      )}

      {awaiting.length > 0 && (
        <p className="text-xs text-foreground rounded-md border border-warning/40 bg-warning/10 p-2" data-testid="w4-annual-awaiting">
          {awaiting.map((e) => `${e.company}: ${e.awaitingRecordPaychecks} planned paycheck${e.awaitingRecordPaychecks === 1 ? "" : "s"} (${fmt(e.awaitingRecordGross)})`).join("; ")}{" "}
          passed the planned date with nothing recorded. That pay is not counted in the annual figures above until it is recorded, matched or removed in the Income Planner.
        </p>
      )}

      <Card>
        <CardContent className="p-4 space-y-4">
          {plan.complete && plan.funding && (
            <div className="space-y-1 text-sm" data-testid="w4-annual-summary">
              <SummaryRow label={`Projected federal tax for ${plan.taxYear}`} value={fmtCents(plan.funding.liability.total)} />
              <SummaryRow
                label={plan.fundBusinessThroughPayroll ? "Funded through paychecks (wages, other income and business tax)" : "Funded through paychecks (wages and other income)"}
                value={fmtCents(plan.funding.payroll.obligation)}
              />
              <SummaryRow label="Regular payroll withholding across the year" value={fmtCents(plan.funding.payroll.futureBaselineW2Withholding)} />
              {plan.funding.payroll.additionalMedicareWithheld > 0.005 && (
                <SummaryRow label="Additional Medicare Tax withheld by employers" value={fmtCents(plan.funding.payroll.additionalMedicareWithheld)} />
              )}
              {plan.funding.payroll.excessSocialSecurityCredit > 0.005 && (
                <SummaryRow label="Extra Social Security credited on your federal return" value={fmtCents(plan.funding.payroll.excessSocialSecurityCredit)} />
              )}
              <SummaryRow label="Extra withholding needed for the year" value={fmtCents(plan.additionalNeeded)} bold />
              <SummaryRow label="Recommended Step 4(c) across the year" value={fmtCents(plan.recommendedAnnualStep4c)} />
              {plan.baselineOverwithholding > 0.005 && (
                <p className="text-xs text-muted-foreground pt-1" data-testid="w4-annual-overwithheld">
                  Regular payroll withholding alone is about {fmt(plan.baselineOverwithholding)} more than this share of your tax, so no
                  Step 4(c) amount is needed. Step 4(c) cannot go below $0.
                </p>
              )}
            </div>
          )}

          {hasNonW2Income && (
            <div className="rounded-md border border-border p-3 flex items-start justify-between gap-3">
              <div className="flex-1 min-w-0">
                <Label htmlFor="w4-annual-fund-business" className="text-sm font-medium text-foreground">
                  Fund business taxes through W-4 withholding
                </Label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {fundBusinessTaxThroughPayroll
                    ? "On: federal tax on business and 1099 income is included in the amounts above, as far as a year of paychecks can carry it. Your per-income savings suggestions then cover only state business tax, so the same tax is never asked for twice."
                    : "Off: the amounts above cover tax on wages and other income only. Federal tax on business and 1099 income stays with your business reserves and estimated payments."}
                </p>
              </div>
              <Switch
                id="w4-annual-fund-business"
                data-testid="w4-annual-fund-business-switch"
                checked={fundBusinessTaxThroughPayroll}
                onCheckedChange={setFundBusinessTaxThroughPayroll}
              />
            </div>
          )}

          {plan.complete && !plan.fundBusinessThroughPayroll && plan.businessFundedSeparately > 0.005 && (
            <p className="text-xs text-muted-foreground" data-testid="w4-annual-business-separate">
              {fmtCents(plan.businessFundedSeparately)} of federal tax on business and 1099 income for {plan.taxYear} is kept separate.
              Keep funding it through your business reserves and estimated payments; it is not in your W-4 amounts.
            </p>
          )}
          {plan.complete && plan.businessUnfunded > 0.005 && (
            <p className="text-xs text-foreground rounded-md border border-warning/40 bg-warning/10 p-2" data-testid="w4-annual-business-unfunded">
              {fmtCents(plan.businessUnfunded)} of federal tax on business income is more than a year of paychecks can realistically
              withhold. It is not in your W-4 amounts or your savings suggestions, so plan estimated payments for it.
            </p>
          )}

          <p className="text-xs text-muted-foreground">
            This plan does not make up for tax under-withheld earlier in the year or a balance from a prior year. Use Current-Year
            Catch-Up for that. W-4 withholding covers federal income tax only; Social Security, Medicare and state tax are separate.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function EmployerCard({
  employer: e,
  taxYear,
  readOnly,
  onSaveCurrent,
}: {
  employer: AnnualW4EmployerPlan;
  taxYear: number;
  readOnly: boolean;
  onSaveCurrent: (next: number) => Promise<void> | void;
}) {
  const slug = employerSlug(e.company);
  const ready = e.recommendedStep4c != null && e.change != null;
  const onTrack = e.change?.direction === "none";
  return (
    <Card data-testid={`w4-annual-card-${slug}`}>
      <CardContent className="p-4 space-y-4">
        <p className="text-base font-semibold text-foreground break-words [overflow-wrap:anywhere] leading-snug">{e.company}</p>

        <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <Figure label={`Anticipated ${taxYear} gross pay`} value={e.annualGross > 0 ? fmt(e.annualGross) : "Missing"} testId={`w4-annual-gross-${slug}`} raw={e.annualGross} />
          <Figure
            label="Paychecks in the year"
            value={e.annualPaychecks > 0 ? String(e.annualPaychecks) : "Missing"}
            hint={e.paycheckCountEstimated ? "Partly estimated from a year-to-date total" : undefined}
            testId={`w4-annual-paychecks-${slug}`}
            raw={e.annualPaychecks}
          />
          <Figure
            label="Regular federal withholding per paycheck"
            value={e.baselinePerPaycheck != null ? fmt(e.baselinePerPaycheck) : "Missing"}
            hint={e.baselineSource ? `${BASELINE_SOURCE_LABEL[e.baselineSource]}, before Step 4(c)` : undefined}
            testId={`w4-annual-baseline-${slug}`}
            raw={e.baselinePerPaycheck ?? undefined}
          />
          <Figure label="Current Step 4(c)" value={fmt(e.currentStep4c)} testId={`w4-annual-current-${slug}`} raw={e.currentStep4c} />
          <Figure
            label="Recommended recurring Step 4(c)"
            value={ready ? fmt(e.recommendedStep4c as number) : "Not available"}
            emphasis
            testId={`w4-annual-recommended-${slug}`}
            raw={e.recommendedStep4c ?? undefined}
          />
          <Figure
            label="Total federal withholding per paycheck"
            value={ready && e.totalPerPaycheck != null ? fmt(e.totalPerPaycheck) : "Not available"}
            testId={`w4-annual-total-${slug}`}
            raw={e.totalPerPaycheck ?? undefined}
          />
        </dl>

        {ready && e.change && (
          <div
            className={cn(
              "rounded-lg border p-3",
              e.change.direction === "increase" && "border-warning/40 bg-warning/10",
              e.change.direction !== "increase" && "border-success/40 bg-success/5",
            )}
            data-testid={`w4-annual-change-${slug}`}
            data-direction={e.change.direction}
            data-value={e.change.changeAmountPerPaycheck}
          >
            {onTrack ? (
              <p className="text-sm font-semibold text-success flex items-center gap-1.5">
                <Check className="h-4 w-4 shrink-0" />
                Your current Step 4(c) already fits the year. No change needed.
              </p>
            ) : (
              <p className={cn("text-sm font-semibold flex items-center gap-1.5", e.change.direction === "increase" ? "text-warning" : "text-success")}>
                {e.change.direction === "increase" ? <ArrowUp className="h-4 w-4 shrink-0" /> : <ArrowDown className="h-4 w-4 shrink-0" />}
                {e.change.direction === "increase" ? "Increase" : "Decrease"} Step 4(c) by {fmt(e.change.changeAmountPerPaycheck)} per paycheck
              </p>
            )}
            <p className="text-xs text-muted-foreground mt-1">
              Enter {fmt(e.recommendedStep4c as number)} in Form W-4 Step 4(c) for this employer and leave it there all year.
            </p>
          </div>
        )}

        {e.capacityFlag !== "ok" && (
          <p className="text-xs text-foreground rounded-md border border-warning/40 bg-warning/10 p-2" data-testid={`w4-annual-capacity-${slug}`}>
            {e.capacityFlag === "exceeds_net_pay"
              ? "This amount is more than the take-home pay in each paycheck, so it cannot be withheld in full. Plan estimated payments for the rest."
              : "This would take more than half of each paycheck in federal withholding. Consider covering part of it with estimated payments instead."}
          </p>
        )}

        {readOnly ? (
          <div className="rounded-lg border border-border bg-muted/30 p-3" data-testid={`w4-future-election-${slug}`}>
            <p className="text-sm font-medium text-foreground">Step 4(c) for {taxYear} is read-only here.</p>
            <p className="text-xs text-muted-foreground mt-1">
              Make future-year changes in Annual Financial Setup so your current-year employer election stays unchanged.
            </p>
            <Button asChild size="sm" variant="outline" className="mt-3">
              <Link to={`/annual-setup?year=${taxYear}`} data-testid={`w4-future-setup-${slug}`}>
                Open {taxYear} Annual Setup
              </Link>
            </Button>
          </div>
        ) : (
          <CurrentExtraW4Field slug={`annual-${slug}`} companyId={e.companyId} value={e.currentStep4c} onSave={onSaveCurrent} />
        )}
      </CardContent>
    </Card>
  );
}

function Figure({ label, value, hint, emphasis, testId, raw }: { label: string; value: string; hint?: string; emphasis?: boolean; testId: string; raw?: number }) {
  return (
    <div className={cn("rounded-lg border border-border p-3", emphasis ? "bg-primary/5 border-primary/30" : "bg-muted/30")}>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className={cn("tabular-nums text-foreground leading-tight mt-1", emphasis ? "text-2xl font-bold" : "text-base font-semibold")} data-testid={testId} data-value={raw}>
        {value}
      </dd>
      {hint && <p className="text-[11px] text-muted-foreground mt-1 leading-snug">{hint}</p>}
    </div>
  );
}

function SummaryRow({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={cn("flex items-center justify-between gap-3", bold && "font-semibold")}>
      <span className={bold ? "text-foreground" : "text-muted-foreground"}>{label}</span>
      <span className="tabular-nums text-foreground">{value}</span>
    </div>
  );
}
