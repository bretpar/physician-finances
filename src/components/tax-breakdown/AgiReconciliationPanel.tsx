import { useState } from "react";
import { ChevronDown, CircleDollarSign } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { TaxBreakdownResult } from "@/hooks/useTaxBreakdown";
import { buildTaxBreakdownReconciliation } from "@/lib/taxBreakdownReconciliation";

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);

interface ReconciliationRow {
  id: string;
  label: string;
  amount: number;
  op: "start" | "subtract" | "equals";
  details: { label: string; value: number | string; indent?: boolean; strong?: boolean }[];
}

function DrillRow({ row }: { row: ReconciliationRow }) {
  const [open, setOpen] = useState(false);
  const sign = row.op === "subtract" ? "−" : row.op === "equals" ? "=" : "";

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button className="w-full rounded-md px-3 py-2 text-left transition-colors hover:bg-muted/60">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="w-4 shrink-0 text-center font-mono text-xs text-muted-foreground">{sign}</span>
              <span className={cn("min-w-0 break-words text-sm", row.op === "equals" ? "font-semibold text-foreground" : "text-muted-foreground")}>{row.label}</span>
              {row.details.length > 0 && <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")} />}
            </div>
            <span className={cn("shrink-0 whitespace-nowrap tabular-nums text-sm", row.op === "equals" ? "font-bold text-foreground" : "font-medium text-foreground")}>
              {fmt(row.amount)}
            </span>
          </div>
        </button>
      </CollapsibleTrigger>
      {row.details.length > 0 && (
        <CollapsibleContent className="pb-2 pl-1 pr-0 min-[375px]:pl-5 min-[375px]:pr-1 sm:px-9">
          <div className="rounded-md border border-border bg-muted/30 p-2 min-[375px]:p-3 space-y-1.5">
            {row.details.map((detail, i) => (
              <div key={`${detail.label}-${i}`} className={cn("flex flex-wrap items-start justify-between gap-x-3 gap-y-0.5 text-xs", detail.indent && "pl-2 min-[375px]:pl-4")}>
                <span className={cn("min-w-[8.5rem] flex-1 break-words [hyphens:none]", detail.strong ? "font-medium text-foreground" : "text-muted-foreground")}>{detail.label}</span>
                <span className={cn("text-right font-medium tabular-nums text-foreground", typeof detail.value === "number" ? "ml-auto shrink-0 whitespace-nowrap" : "min-w-0 break-words")}>
                  {typeof detail.value === "number" ? fmt(detail.value) : detail.value}
                </span>
              </div>
            ))}
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

export default function AgiReconciliationPanel({ data }: { data: TaxBreakdownResult }) {
  const recon = buildTaxBreakdownReconciliation(data);
  const ret = recon.retirement;
  const retirementDetails: ReconciliationRow["details"] = [
    { label: "Deductible employee retirement contributions", value: ret.employee, strong: true },
    ...ret.employeeCompanies.map((c) => ({ label: c.companyName, value: c.amount, indent: true })),
    ...ret.standaloneCompanies.map((c) => ({ label: `${c.companyName} — contributed outside payroll`, value: c.amount, indent: true })),
    ...(ret.unattributed > 0 && (ret.employeeCompanies.length > 0 || ret.standaloneCompanies.length > 0)
      ? [{ label: "Other contributions not tied to a company", value: ret.unattributed, indent: true }]
      : []),
    ...(ret.limitAdjustment < 0
      ? [{ label: "Annual-limit adjustment (recorded above the limit, not deducted)", value: ret.limitAdjustment, indent: true }]
      : []),
    { label: "Deductible self-employed employer contributions", value: ret.selfEmployedEmployer, strong: true },
    ...ret.employerCompanies.map((c) => ({ label: c.companyName, value: c.amount, indent: true })),
    { label: "Total retirement deduction", value: ret.total, strong: true },
    ...ret.recordedNotDeducted.map((c) => ({
      label: `Recorded but not deducted — ${c.companyName} (awaiting verification of a merged payment; held against contribution limits only)`,
      value: c.amount,
    })),
    { label: "Planned portion of employee contributions (before Roth and limits)", value: data.plannedRetirement },
  ];
  const incomeRows: ReconciliationRow[] = recon.hasEngineIncome
    ? [
        {
          id: "gross-income",
          label: "Total gross income",
          amount: recon.grossIncome,
          op: "start",
          details: [
            { label: "W-2 gross income", value: data.engineW2Income ?? 0 },
            { label: "Business gross income", value: data.engineGrossBusinessIncome ?? 0 },
            { label: "Other income (including investments)", value: data.engineOtherIncome ?? 0 },
          ],
        },
        ...(Math.abs(recon.businessExpenses) > 0.005
          ? [{
              id: "business-expenses",
              label: "Business expenses",
              amount: recon.businessExpenses,
              op: "subtract" as const,
              details: [
                { label: "Expenses, mileage and home office", value: recon.businessExpenses },
                { label: "Net business profit", value: data.engineNetBusinessProfit ?? 0 },
              ],
            }]
          : []),
        ...(recon.w2PreTax > 0.005
          ? [{
              id: "w2-pretax",
              label: "W-2 payroll pre-tax deductions",
              amount: recon.w2PreTax,
              op: "subtract" as const,
              details: [
                { label: "Taken from paychecks before federal income tax", value: recon.w2PreTax },
                { label: "W-2 taxable income after payroll deductions", value: data.w2TaxableIncomeBase },
              ],
            }]
          : []),
        {
          id: "return-income",
          label: "Total return income",
          amount: recon.returnIncome,
          op: "equals",
          details: [],
        },
      ]
    : [
        {
          id: "return-income",
          label: "Total return income",
          amount: data.totalReturnIncomeBeforeAdjustments,
          op: "start",
          details: [
            { label: "Net business profit", value: data.totalBusinessProfit },
            { label: "W-2 gross income", value: data.totalW2Income },
            { label: "W-2 pre-tax deductions already removed", value: data.w2PreTaxDeductions },
            { label: "W-2 taxable income after payroll deductions", value: data.w2TaxableIncomeBase },
            { label: "Other income", value: data.totalOtherIncome + data.totalShortTermGains + data.totalLongTermGains },
          ],
        },
      ];
  const rows: ReconciliationRow[] = [
    ...incomeRows,
    {
      id: "non-w2-pretax",
      label: "Non-W-2 pre-tax deductions",
      amount: data.preTaxDeductions,
      op: "subtract",
      details: [
        { label: "Non-W-2 pre-tax deductions only", value: data.preTaxDeductions },
        { label: "Where deductions came from", value: data.deductionSourceBreakdown || "No source details available" },
      ],
    },
    {
      id: "retirement",
      label: "Retirement contributions",
      amount: data.retirement401k,
      op: "subtract",
      details: retirementDetails,
    },
    {
      id: "health",
      label: "Health insurance deduction",
      amount: data.healthInsuranceDeduction,
      op: "subtract",
      details: [
        { label: "Actual health insurance deduction", value: data.actualHealthInsuranceDeduction },
        { label: "Projected health insurance deduction", value: data.projectedHealthInsuranceDeduction },
      ],
    },
    ...(data.studentLoanInterestDeduction > 0
      ? [{
          id: "student-loan-interest",
          label: "Student Loan Interest",
          amount: data.studentLoanInterestDeduction,
          op: "subtract" as const,
          details: [
            { label: "Deductible after cap and phase-out", value: data.studentLoanInterestDeduction },
            { label: "Statutory maximum", value: 2500 },
          ],
        }]
      : []),
    {
      id: "half-se",
      label: "½ self-employment tax deduction",
      amount: data.seDeductibleHalf,
      op: "subtract",
      details: [
        { label: "Net SE income", value: data.seTax.netSEIncome },
        { label: "SE tax base", value: data.seTax.seBase },
        { label: "Total SE tax", value: data.seTax.total },
        { label: "Deductible half", value: data.seDeductibleHalf },
      ],
    },
    {
      id: "agi",
      label: "Adjusted Gross Income (AGI)",
      amount: data.agi,
      op: "equals",
      details: [
        { label: "Formula", value: "Total gross income − every row above" },
      ],
    },
  ];

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <CircleDollarSign className="h-4 w-4 text-primary" />
              How adjusted gross income is calculated
            </CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">Click any row to see the values behind it.</p>
          </div>
          <Badge variant="secondary" className="shrink-0 text-[10px]">{data.mode === "forecast" ? "Planned" : "Actual"}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-1">
        {rows.map((row) => <DrillRow key={row.id} row={row} />)}
        <div className="pt-2">
          <Button variant="ghost" size="sm" className="h-auto justify-start whitespace-normal px-0 text-left text-xs text-muted-foreground hover:bg-transparent">
            AGI then flows into taxable income after the standard or itemized deduction and any qualified business income deduction.
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}