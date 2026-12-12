import { useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useTaxSettings, useUpdateTaxSettings } from "@/hooks/useTaxSettings";
import { computeSafeHarbor, resolvePriorYearTaxInput } from "@/lib/safeHarbor";
import type { FederalCoverage } from "@/lib/federalCoverage";

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

/**
 * Federal estimated-tax safe-harbor check for one tax year. Prior-year tax
 * and AGI are saved per tax year; nothing is inferred when they are missing.
 */
export default function SafeHarborCard({
  taxYear,
  currentYearFederalTax,
  coverage,
  currentYearIsFinished,
}: {
  taxYear: number;
  /** Federal income tax + self-employment tax + NIIT for `taxYear`. */
  currentYearFederalTax: number;
  /** Actual federal coverage only — see buildFederalCoverage. */
  coverage: FederalCoverage;
  currentYearIsFinished: boolean;
}) {
  const { data: settings } = useTaxSettings();
  const update = useUpdateTaxSettings();
  const prior = resolvePriorYearTaxInput({ taxYear, byYear: settings?.priorYearTaxInputs, legacyLastYearTax: settings?.lastYearTax });
  const [tax, setTax] = useState("");
  const [agi, setAgi] = useState("");
  const [isFinal, setIsFinal] = useState(false);

  useEffect(() => {
    setTax(prior.priorYearTax != null ? String(prior.priorYearTax) : "");
    setAgi(prior.priorYearAgi != null ? String(prior.priorYearAgi) : "");
    setIsFinal(prior.basis === "final");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taxYear, prior.priorYearTax, prior.priorYearAgi, prior.basis]);

  const result = computeSafeHarbor({
    filingStatus: settings?.filingStatus,
    currentYearTax: currentYearFederalTax,
    totalPaid: coverage.actualFederalCoverage,
    prior,
  });
  const priorYear = taxYear - 1;
  const parse = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));
  const dirty =
    parse(tax) !== prior.priorYearTax || parse(agi) !== prior.priorYearAgi || isFinal !== (prior.basis === "final");

  const save = () => {
    if (!settings?.id) return;
    update.mutate({
      id: settings.id,
      // Other years' saved figures are kept untouched.
      priorYearTaxInputs: {
        ...(settings.priorYearTaxInputs || {}),
        [String(taxYear)]: { priorYearTax: parse(tax), priorYearAgi: parse(agi), basis: isFinal ? "final" : "estimated" },
      },
    });
  };

  return (
    <Card data-testid="safe-harbor-card">
      <CardContent className="p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-foreground">{taxYear} estimated-tax safe harbor (federal)</h2>
          <p className="text-xs text-muted-foreground mt-1">
            The required amount for the year is the smaller of 90% of {taxYear} tax or 100% of {priorYear} tax
            (110% when {priorYear} AGI was over {fmt(result.highAgiThreshold)}).
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 text-sm">
          <div>
            <p className="text-xs text-muted-foreground">90% of {taxYear} tax{currentYearIsFinished ? "" : " (estimate)"}</p>
            <p className="mt-1 font-semibold tabular-nums">{fmt(result.currentYear90)}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">
              {result.priorYearMultiplier ? `${result.priorYearMultiplier === 1.1 ? "110%" : "100%"} of ${priorYear} tax` : `${priorYear} tax test`}
              {result.priorYearBasis === "estimated" ? " (estimate)" : result.priorYearBasis === "final" ? " (filed return)" : ""}
            </p>
            <p className="mt-1 font-semibold tabular-nums">{result.priorYearAmount != null ? fmt(result.priorYearAmount) : "Not recorded"}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Required amount for {taxYear}</p>
            <p className="mt-1 font-semibold tabular-nums text-primary" data-testid="safe-harbor-required">{fmt(result.requiredAnnualPayment)}</p>
          </div>
        </div>

        <p className="text-sm text-foreground" data-testid="safe-harbor-status">
          {result.totalMeetsRequiredAmount
            ? `Recorded federal withholding and federal payments for ${taxYear} (${fmt(result.totalPaid)}) reach this amount.`
            : `Recorded federal withholding and federal payments for ${taxYear} (${fmt(result.totalPaid)}) are ${fmt(result.shortfall)} below this amount.`}
        </p>

        <div className="rounded-md border border-border p-3 text-sm space-y-1" data-testid="safe-harbor-coverage">
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Recorded federal withholding</span><span className="tabular-nums">{fmt(coverage.actualFederalWithholding)}</span></div>
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Federal estimated payments</span><span className="tabular-nums">{fmt(coverage.federalEstimatedPayments)}</span></div>
          <div className="flex justify-between gap-3 font-semibold"><span>Actual federal coverage</span><span className="tabular-nums" data-testid="safe-harbor-actual-coverage">{fmt(coverage.actualFederalCoverage)}</span></div>
          {coverage.projectedFederalWithholding > 0 && (
            <div className="flex justify-between gap-3 pt-1 text-muted-foreground"><span>Projected federal withholding (planned, not yet received — not counted)</span><span className="tabular-nums" data-testid="safe-harbor-projected">{fmt(coverage.projectedFederalWithholding)}</span></div>
          )}
          {coverage.excludedStatePayments > 0 && (
            <div className="flex justify-between gap-3 text-muted-foreground"><span>State estimated payments (not counted)</span><span className="tabular-nums">{fmt(coverage.excludedStatePayments)}</span></div>
          )}
          {coverage.excludedUnclassifiedPayments > 0 && (
            <div className="flex justify-between gap-3 text-muted-foreground"><span>Payments not classified as federal or state (not counted)</span><span className="tabular-nums">{fmt(coverage.excludedUnclassifiedPayments)}</span></div>
          )}
          {coverage.excludedUnreviewedDraftWithholding > 0 && (
            <div className="flex justify-between gap-3 text-muted-foreground"><span>Withholding on paychecks awaiting review (not counted)</span><span className="tabular-nums">{fmt(coverage.excludedUnreviewedDraftWithholding)}</span></div>
          )}
        </div>
        {coverage.incomplete && (
          <p className="text-sm text-amber-700 dark:text-amber-400" data-testid="safe-harbor-incomplete">
            Federal coverage may be incomplete.
            {coverage.excludedUnclassifiedPayments > 0 && ` ${coverage.excludedUnclassifiedCount} payment${coverage.excludedUnclassifiedCount === 1 ? "" : "s"} (${fmt(coverage.excludedUnclassifiedPayments)}) ${coverage.excludedUnclassifiedCount === 1 ? "has" : "have"} no federal or state designation — edit ${coverage.excludedUnclassifiedCount === 1 ? "it" : "them"} in the payment list below to classify.`}
            {coverage.excludedUnreviewedDraftWithholding > 0 && " Some paychecks are still awaiting review."}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="sh-prior-tax">{priorYear} total tax</Label>
            <Input id="sh-prior-tax" type="number" min="0" step="1" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} placeholder="Not recorded" />
          </div>
          <div>
            <Label htmlFor="sh-prior-agi">{priorYear} adjusted gross income</Label>
            <Input id="sh-prior-agi" type="number" min="0" step="1" inputMode="decimal" value={agi} onChange={(e) => setAgi(e.target.value)} placeholder="Not recorded" />
          </div>
        </div>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <label className="flex items-center gap-2 text-sm text-foreground">
            <Checkbox checked={isFinal} onCheckedChange={(v) => setIsFinal(v === true)} />
            These are the figures from my filed {priorYear} return
          </label>
          <Button size="sm" onClick={save} disabled={!dirty || update.isPending}>Save {priorYear} figures</Button>
        </div>

        <ul className="space-y-1 text-xs text-muted-foreground list-disc pl-4">
          {result.notes.map((n, i) => <li key={i}>{n}</li>)}
          <li>Only recorded federal withholding and payments marked Federal count here. State payments, unclassified payments, projected withholding and tax reserves do not.</li>
        </ul>
      </CardContent>
    </Card>
  );
}
