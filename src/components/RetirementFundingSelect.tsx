import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { EMPLOYEE_FUNDING_LABELS, EMPLOYER_FUNDING_LABELS } from "@/lib/paymentCashTreatment";

/**
 * How a retirement contribution is funded (cash only): taken out before the
 * bank deposit, paid by the user after the deposit, or (employer side) paid
 * by the employer on top of pay. Never changes the amount or its tax treatment.
 */
export default function RetirementFundingSelect<T extends string>({ side, value, onChange, label, testId, className }: {
  side: "employee" | "employer";
  value: T;
  onChange: (value: T) => void;
  label?: string;
  testId?: string;
  className?: string;
}) {
  const options = side === "employee" ? EMPLOYEE_FUNDING_LABELS : EMPLOYER_FUNDING_LABELS;
  const text = label ?? (side === "employee" ? "Employee retirement funding" : "Employer retirement funding");
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <p className="text-[11px] text-muted-foreground">{text}</p>
      <Select value={value} onValueChange={(v) => onChange(v as T)}>
        <SelectTrigger className="h-8 text-[11px]" aria-label={text} data-testid={testId}><SelectValue /></SelectTrigger>
        <SelectContent>
          {Object.entries(options).map(([key, name]) => (
            <SelectItem key={key} value={key}>{name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
