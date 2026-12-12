import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFinancialYear, financialYearOptions, FINANCIAL_YEAR_POSITION_LABEL } from "@/lib/financialYearStore";
import { currentTaxYear } from "@/lib/taxYearContext";

/**
 * The one shared financial-year control, shown in the page header. Every
 * financial page reads the same selection, so it survives navigation.
 */
export default function FinancialYearSelector({ allowFutureYear = true }: { allowFutureYear?: boolean }) {
  const { year, setYear, position } = useFinancialYear();
  const thisYear = currentTaxYear();
  const options = financialYearOptions(thisYear, [year]).filter((y) => allowFutureYear || y <= thisYear || y === year);

  return (
    <div className="flex items-center gap-2 shrink-0" data-testid="financial-year-selector" data-year={year} data-position={position}>
      {position !== "current" && (
        <span className="hidden sm:inline text-[11px] font-medium text-muted-foreground" data-testid="financial-year-position">
          {FINANCIAL_YEAR_POSITION_LABEL[position]}
        </span>
      )}
      <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
        <SelectTrigger className="h-8 w-[116px] text-xs" aria-label="Financial year">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          {options.map((y) => (
            <SelectItem key={y} value={String(y)}>
              {y}{y === thisYear ? " · now" : y > thisYear ? " · plan" : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
