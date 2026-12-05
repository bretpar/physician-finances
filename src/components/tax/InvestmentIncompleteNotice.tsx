import { Link } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { useInvestmentPosition } from "@/hooks/useInvestmentPosition";

/**
 * Shown wherever the tax estimate is displayed while a sale in this tax year
 * has neither a cost basis nor a realized gain. Such a sale is left out of
 * taxable income (missing basis is never assumed to be $0), so the estimate
 * may be too low. Disappears as soon as the record is completed.
 */
export function InvestmentIncompleteNotice({ className = "" }: { className?: string }) {
  const { fullYear } = useInvestmentPosition();
  const count = fullYear.ambiguities.filter((a) => a.type === "missing_basis" && a.understatesTax).length;
  if (count === 0) return null;
  return (
    <div
      data-testid="investment-incomplete-notice"
      role="status"
      className={`flex gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm ${className}`}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
      <div className="min-w-0 space-y-1">
        <p className="font-medium text-foreground">Tax estimate may be incomplete</p>
        <p className="text-xs text-muted-foreground">
          {count === 1 ? "1 investment sale has" : `${count} investment sales have`} no cost basis or realized gain
          recorded, so {count === 1 ? "it is" : "they are"} not counted yet. Your estimated taxes may be understated.
        </p>
        <Link to="/investments?review=missing-basis" className="inline-block text-xs font-medium text-primary underline underline-offset-2">
          Review and add the missing details
        </Link>
      </div>
    </div>
  );
}
