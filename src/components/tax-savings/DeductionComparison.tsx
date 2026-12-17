import type { TaxSavingsAnalysis } from "@/lib/taxSavingsLiability";
import { SavingsAmount, type SavingsFigureState } from "@/components/tax-savings/OpportunityCard";
import { cn } from "@/lib/utils";

/**
 * Standard versus itemized deductions, each with its deductible amount and the
 * federal tax it saves. Display only: every figure comes from `analyzeTaxSavings`.
 */
export function DeductionComparison({
  deduction,
  state,
  itemizedAvailable,
}: {
  deduction: TaxSavingsAnalysis["deduction"] | null;
  state: SavingsFigureState;
  /** False when itemized entry is not offered to this account. */
  itemizedAvailable: boolean;
}) {
  const applied = deduction?.type ?? null;
  const row = (kind: "standard" | "itemized", title: string) => {
    const figure = kind === "standard" ? deduction?.standard : deduction?.itemized;
    const isApplied = applied === kind;
    const missing = state === "ready" && kind === "itemized" && !figure;
    return (
      <div
        data-testid={`deduction-compare-${kind}`}
        className={cn("rounded-lg border p-3 space-y-2", isApplied ? "border-primary/40 bg-primary/5" : "border-border")}
      >
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium text-card-foreground">{title}</p>
          {isApplied && <span className="text-[11px] font-medium text-primary">Applied</span>}
        </div>
        {missing ? (
          <p className="text-xs text-muted-foreground">
            {itemizedAvailable ? "No itemized deductions entered yet." : "Itemized deduction entry is not available yet."}
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <SavingsAmount label="Deductible amount" amount={figure?.deductible ?? null} state={state} />
            <SavingsAmount label="Estimated tax savings" amount={figure?.savings ?? null} state={state} emphasis="savings" />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-3" data-testid="deduction-comparison">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {row("standard", "Standard deduction")}
        {row("itemized", "Itemized deductions")}
      </div>
      <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3">
        <div>
          <p className="text-sm font-medium text-card-foreground">Additional tax savings from itemizing</p>
          <p className="text-xs text-muted-foreground">
            {state !== "ready"
              ? "Compared with taking the standard deduction."
              : applied === "itemized"
                ? "Itemizing lowers your tax more than the standard deduction would."
                : "The standard deduction is larger, so it is the one applied."}
          </p>
        </div>
        <SavingsAmount
          label=""
          amount={deduction?.additionalFromItemizing ?? null}
          state={state}
          emphasis="savings"
          className="shrink-0 text-right"
          testId="deduction-itemizing-extra"
        />
      </div>
    </div>
  );
}
