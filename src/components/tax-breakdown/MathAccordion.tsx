import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TaxBreakdownResult } from "@/hooks/useTaxBreakdown";
import { calcW2PayrollTax } from "@/lib/w2PayrollTax";
import { ACTIVE_TAX_YEAR } from "@/lib/taxBrackets";
import { buildTaxBreakdownReconciliation } from "@/lib/taxBreakdownReconciliation";

function InfoHint({ text }: { text: string }) {
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="More info"
            className="inline-flex items-center text-muted-foreground hover:text-foreground"
          >
            <Info className="h-3 w-3" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs text-xs">
          {text}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

const fmtSmall = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);

function Step({
  label,
  value,
  op,
  bold,
  planned,
  hint,
}: {
  label: string;
  value: string;
  op?: "add" | "subtract" | "equals";
  bold?: boolean;
  planned?: boolean;
  hint?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm py-1.5">
      <div className="flex min-w-0 items-center gap-2">
        {op && (
          <span className="w-4 shrink-0 text-center text-muted-foreground font-mono text-xs">
            {op === "add" ? "+" : op === "subtract" ? "−" : "="}
          </span>
        )}
        <span className={cn("min-w-0 break-words", bold ? "font-semibold" : "text-muted-foreground", planned && "italic")}>{label}</span>
        {hint && <InfoHint text={hint} />}
      </div>
      <span className={cn("shrink-0 whitespace-nowrap tabular-nums", bold ? "font-bold" : "font-medium", planned && "text-primary")}>{value}</span>
    </div>
  );
}

// ─── Standalone section components (drop into any collapsed container) ───

export function TaxableIncomeMath({ data }: { data: TaxBreakdownResult }) {
  const showPlanned = data.mode === "forecast" && data.plannedTotalIncome > 0;
  const recon = buildTaxBreakdownReconciliation(data);
  return (
    <div className="space-y-0">
      {showPlanned ? (
        <>
          {(data.actualW2Income > 0 || data.plannedW2Income > 0) && (
            <>
              <Step label="Actual W-2 wages" value={fmt(data.actualW2Income)} op="add" />
              {data.plannedW2Income > 0 && (
                <Step label="Planned W-2 wages" value={fmt(data.plannedW2Income)} op="add" planned />
              )}
            </>
          )}
          {(data.actualBusinessRevenue > 0 || data.plannedBusinessRevenue > 0) && (
            <>
              <Step label="Actual business profit" value={fmt(data.actualBusinessRevenue - data.totalBusinessExpenses)} op="add" />
              {data.plannedBusinessRevenue > 0 && (
                <Step label="Planned business revenue" value={fmt(data.plannedBusinessRevenue)} op="add" planned />
              )}
            </>
          )}
          {data.totalShortTermGains > 0 && (
            <Step label="Short-term capital gains" value={fmt(data.totalShortTermGains)} op="add" />
          )}
          {data.totalLongTermGains > 0 && (
            <Step label="Long-term capital gains" value={fmt(data.totalLongTermGains)} op="add" />
          )}
          {(data.actualOtherIncome > 0 || data.plannedOtherIncome > 0) && (
            <>
              <Step label="Actual other income" value={fmt(data.actualOtherIncome)} op="add" />
              {data.plannedOtherIncome > 0 && (
                <Step label="Planned other income" value={fmt(data.plannedOtherIncome)} op="add" planned />
              )}
            </>
          )}
        </>
      ) : (
        <>
          {data.totalW2Income > 0 && <Step label="W-2 wages" value={fmt(data.totalW2Income)} op="add" />}
          {data.totalBusinessProfit !== 0 && (
            <Step label="Business profit" value={fmt(data.totalBusinessProfit)} op="add" />
          )}
          {data.totalShortTermGains > 0 && (
            <Step label="Short-term capital gains" value={fmt(data.totalShortTermGains)} op="add" />
          )}
          {data.totalLongTermGains > 0 && (
            <Step label="Long-term capital gains" value={fmt(data.totalLongTermGains)} op="add" />
          )}
          {data.totalOtherIncome > 0 && (
            <Step label="Other income" value={fmt(data.totalOtherIncome)} op="add" />
          )}
        </>
      )}
      <div className="border-t border-border my-1" />
      {recon.hasEngineIncome ? (
        <Step label="Total income after business expenses" value={fmt(recon.incomeAfterBusinessExpenses)} op="equals" bold />
      ) : (
        <Step label="Total gross income" value={fmt(data.totalGrossIncome)} op="equals" bold />
      )}
      <div className="h-2" />
      {recon.w2PreTax > 0.005 && (
        <Step label="W-2 payroll pre-tax deductions" value={fmt(recon.w2PreTax)} op="subtract" />
      )}
      {data.preTaxDeductions > 0 && (
        <Step label="Pre-tax deductions" value={fmt(data.preTaxDeductions)} op="subtract" />
      )}
      {data.retirement401k > 0 && (
        <Step label="Retirement contributions" value={fmt(data.retirement401k)} op="subtract" />
      )}
      {data.healthInsuranceDeduction > 0 && (
        <Step label="Health insurance deduction" value={fmt(data.healthInsuranceDeduction)} op="subtract" />
      )}
      {data.studentLoanInterestDeduction > 0 && (
        <Step label="Student loan interest" value={fmt(data.studentLoanInterestDeduction)} op="subtract" />
      )}
      {data.seDeductibleHalf > 0 && (
        <Step label="½ self-employment tax" value={fmt(data.seDeductibleHalf)} op="subtract" />
      )}
      <div className="border-t border-border my-1" />
      <Step label="Adjusted Gross Income (AGI)" value={fmt(data.agi)} op="equals" bold />
      <div className="h-2" />
      <Step
        label={data.deductionType === "itemized" ? "Itemized deduction" : "Standard deduction"}
        value={fmt(recon.deductionUsed)}
        op="subtract"
      />
      {recon.qbiUsed > 0.005 && (
        <Step label="Qualified business income deduction" value={fmt(recon.qbiUsed)} op="subtract" />
      )}
      <div className="border-t border-border my-1" />
      <Step label="Taxable ordinary income" value={fmt(data.taxableOrdinaryIncome)} op="equals" />
      {data.taxableLTCG > 0 && (
        <Step label="Taxable long-term gains" value={fmt(data.taxableLTCG)} op="equals" />
      )}
      <Step label="Total taxable income" value={fmt(data.totalTaxableIncome)} op="equals" bold />
      <div className="h-2" />
      <Step label="Federal tax before credits" value={fmt(data.federalTaxBeforeCredits)} op="equals" />
      {data.dependentCredits > 0 && (
        <Step
          label={`Child & dependent credits (${data.qualifyingChildrenCount} child${data.qualifyingChildrenCount === 1 ? "" : "ren"}, ${data.otherDependentsCount} other)`}
          value={fmt(data.dependentCredits)}
          op="subtract"
        />
      )}
      {showPlanned && (
        <p className="text-[11px] text-muted-foreground italic pt-2">
          Planned amounts are projected · based on current plan assumptions
        </p>
      )}
    </div>
  );
}

export function BracketBreakdownMath({ data }: { data: TaxBreakdownResult }) {
  const filingLabel =
    data.filingStatus === "married_filing_jointly" ? "Married Filing Jointly" : "Single";
  const showPlanned = data.mode === "forecast" && data.plannedTotalIncome > 0;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-xs text-muted-foreground flex-wrap">
        <span>Filing status:</span>
        <Badge variant="secondary" className="text-[10px]">{filingLabel}</Badge>
        {showPlanned && (
          <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">
            Includes planned income
          </Badge>
        )}
      </div>
      {showPlanned && (
        <p className="text-xs text-muted-foreground">
          Planned income is added to taxable income, which may push you into a higher bracket.
        </p>
      )}
      {data.ordinaryBracketCalc.lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">No taxable ordinary income.</p>
      ) : (
        <div className="space-y-1">
          {data.ordinaryBracketCalc.lines.map((line, i) => (
            <div key={i} className="flex justify-between text-sm py-1">
              <span className="text-muted-foreground">
                <span className="font-medium text-foreground">
                  {(line.rate * 100).toFixed(0)}%
                </span>{" "}
                bracket: {fmt(line.amountInBracket)} taxed
              </span>
              <span className="tabular-nums font-medium">{fmtSmall(line.taxInBracket)}</span>
            </div>
          ))}
          <div className="border-t border-border pt-1.5 flex justify-between text-sm font-semibold">
            <span>Total ordinary income tax</span>
            <span className="tabular-nums">{fmt(data.ordinaryBracketCalc.total)}</span>
          </div>
        </div>
      )}
      {data.taxableLTCG > 0 && (
        <div className="mt-3 pt-3 border-t border-border space-y-1">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
            Long-term capital gains
          </p>
          <p className="text-xs text-muted-foreground">
            LTCG sits on top of ordinary income and uses its own 0% / 15% / 20% bracket schedule.
          </p>
          <div className="flex justify-between text-sm font-semibold pt-1">
            <span>Long-term capital gains tax</span>
            <span className="tabular-nums">{fmt(data.ltcgBracketCalc.total)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

export function W2PayrollTaxMath({ data }: { data: TaxBreakdownResult }) {
  if (data.totalW2Income <= 0) return null;
  // FICA wages exclude Section 125 (payroll HSA + qualified health premiums).
  // Pre-tax 401(k) is intentionally NOT excluded — it remains FICA-taxable.
  const fica = calcW2PayrollTax({
    grossW2Wages: data.totalW2Income,
    filingStatus: data.filingStatus,
    taxYear: data.taxYear,
    payrollHsa: data.w2PayrollHsa,
    qualifiedSection125Premiums: Math.max(
      0,
      data.w2Section125Deductions - data.w2PayrollHsa,
    ),
  });
  // Social Security is per person: spouses never share one wage base.
  const people = data.payrollTaxpayers ?? [];
  const socialSecurityTotal = people.length > 0 ? people.reduce((s, t) => s + t.socialSecurityWithheld, 0) : fica.ssTax;
  return (
    <div className="space-y-0">
      <p className="text-xs text-muted-foreground pb-2">
        Employee-side FICA shown for transparency. These amounts are
        typically withheld by your employer and are <em>separate</em> from
        federal/state income-tax withholding.
      </p>

      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground pt-1">
        Social Security
      </p>
      {people.length > 0 ? (
        <>
          <Step
            label="Social Security annual wage cap (per person, per employer)"
            value={fmt(fica.ssWageCap)}
            op="equals"
            hint="Each person has their own wage base, and each employer counts only the wages it pays. Wages above the cap are not subject to the 6.2% Social Security tax."
          />
          {people.map((t) => {
            const who = people.length > 1 ? (t.taxpayer === "spouse" ? "Spouse — " : "You — ") : "";
            return (
              <div key={t.taxpayer}>
                <Step
                  label={`${who}Social Security wages`}
                  value={fmt(t.socialSecurityWages)}
                  op="equals"
                  hint="This person's own W-2 wages subject to Social Security, counted separately at each employer. Pre-tax 401(k) is still included; only Section 125 items (HSA via payroll, qualified health premiums) are excluded."
                />
                <Step
                  label={`${who}Social Security withheld`}
                  value={fmt(t.socialSecurityWithheld)}
                  op="add"
                  bold
                  hint={`Employee share. One person's yearly maximum is ${fmt(t.socialSecurityMaximum)}. The employer pays a matching amount (not shown).`}
                />
                {t.excessSocialSecurityCredit > 0.005 && (
                  <Step
                    label={`${who}Above the yearly maximum across ${t.employerCount} employers (federal credit)`}
                    value={fmt(t.excessSocialSecurityCredit)}
                    op="equals"
                    hint="Each employer withholds on its own, so together they took more than one person's maximum. The extra is credited on the federal return and is already counted under Payments and withholding."
                  />
                )}
                {t.singleEmployerOverWithholding > 0.005 && (
                  <Step
                    label={`${who}Over the maximum at a single employer (not a credit)`}
                    value={fmt(t.singleEmployerOverWithholding)}
                    op="equals"
                    hint="One employer recorded more than the yearly maximum by itself. That employer has to refund it, so it is not counted as a federal credit."
                  />
                )}
              </div>
            );
          })}
        </>
      ) : (
        <>
          <Step
            label="Social Security taxable wages used"
            value={fmt(fica.ssTaxableWages)}
            op="equals"
            hint="Gross W-2 wages, capped at the annual Social Security wage base. Pre-tax 401(k) is still FICA-taxable; only Section 125 items (HSA via payroll, qualified health premiums) are excluded from wages."
          />
          <Step
            label="Social Security annual wage cap applied"
            value={fmt(fica.ssWageCap)}
            op="equals"
            hint="Statutory annual wage base for the active tax year. Wages above this cap are not subject to the 6.2% Social Security tax."
          />
          {fica.ssWagesAboveCap > 0 && (
            <Step
              label="Wages above SS cap (not SS-taxed)"
              value={fmt(fica.ssWagesAboveCap)}
              op="equals"
              hint="These wages are excluded from Social Security but still flow into Medicare below."
            />
          )}
          <Step
            label={`Social Security tax (6.2% × taxable wages)${fica.ssCapReached ? " — capped" : ""}`}
            value={fmt(fica.ssTax)}
            op="add"
            bold
            hint="Employee share: 6.2% of Social Security taxable wages. Employer pays a matching 6.2% (not shown)."
          />
        </>
      )}

      <div className="border-t border-border my-2" />

      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground pt-1">
        Medicare
      </p>
      <Step
        label="Medicare taxable wages used"
        value={fmt(fica.medicareTaxableWages)}
        op="equals"
        hint="Medicare has no wage cap — it continues on all wages, including those above the Social Security cap."
      />
      <Step
        label="Medicare tax (1.45% × all wages)"
        value={fmt(fica.medicareTax)}
        op="add"
        bold
        hint="Employee share: 1.45% of all Medicare-taxable wages. Employer pays a matching 1.45% (not shown)."
      />
      {fica.additionalMedicareTax > 0 && (
        <Step
          label={`Additional Medicare (0.9% on wages over ${fmt(fica.additionalMedicareThreshold)})`}
          value={fmt(fica.additionalMedicareTax)}
          op="add"
          hint="Employee-only 0.9% surtax on wages above the filing-status threshold ($200k single, $250k MFJ). Not matched by employer."
        />
      )}

      <div className="border-t border-border my-1" />
      <Step
        label="Total employee payroll tax"
        value={fmt(fica.totalPayrollTax - fica.ssTax + socialSecurityTotal)}
        op="equals"
        bold
      />
      <p className="text-[11px] text-muted-foreground pt-2">
        Shown separately from federal and state income-tax withholding.
      </p>
    </div>
  );
}

export function SETaxMath({ data }: { data: TaxBreakdownResult }) {
  if (data.seTax.total <= 0 && data.seTax.netSEIncome <= 0) return null;
  const showPlanned = data.mode === "forecast" && data.plannedTotalIncome > 0;
  const se = data.seTax;
  const w2WagesCounted = showPlanned ? se.totalW2SsWagesUsed : se.w2SsWagesUsed;
  const ssCovered =
    se.ssWageCap > 0 && w2WagesCounted >= se.ssWageCap && se.ssTax === 0;
  const hasAdditionalMedicare = se.additionalMedicare > 0;
  const hasState = (data.stateTax ?? 0) > 0;

  return (
    <div className="space-y-4">
      {/* 1. Status card — the headline answer */}
      <div
        className={cn(
          "rounded-lg border p-4",
          ssCovered
            ? "border-emerald-200 bg-emerald-50 dark:border-emerald-900/50 dark:bg-emerald-950/30"
            : "border-amber-200 bg-amber-50 dark:border-amber-900/50 dark:bg-amber-950/30",
        )}
      >
        <p
          className={cn(
            "text-sm font-semibold",
            ssCovered
              ? "text-emerald-800 dark:text-emerald-300"
              : "text-amber-900 dark:text-amber-300",
          )}
        >
          {ssCovered
            ? "✅ Social Security already covered"
            : "⚠️ Set aside Social Security on your business income"}
        </p>
        <p className="text-sm text-foreground/80 mt-1 leading-relaxed">
          {ssCovered
            ? "Your W-2 payroll withholding has already reached the annual Social Security wage limit. You do not need to set aside additional Social Security tax from your self-employment income."
            : `Your W-2 wages haven't hit the annual Social Security wage limit yet, so a portion of your business income is still subject to the 12.4% Social Security tax.`}
        </p>
      </div>

      {/* 2. Plain-language wage-limit facts */}
      <div className="rounded-lg border border-border p-3 space-y-0">
        <Step
          label="Annual Social Security wage limit"
          value={fmt(se.ssWageCap)}
          hint="The maximum amount of wages that can be taxed for Social Security in a year. Anything above this is not subject to Social Security tax."
        />
        <Step
          label="W-2 wages counted toward the Social Security limit"
          value={fmt(w2WagesCounted)}
          hint="Your FICA-taxable W-2 wages (gross W-2 minus Section 125 items like payroll HSA and health premiums) that have already been applied to the annual limit."
        />
        <Step
          label="Remaining wage base"
          value={fmt(se.ssRemainingBase)}
          hint="How much room is left under the Social Security wage limit before business income starts being taxed for Social Security."
        />
      </div>

      {/* 3. What this means for additional business income */}
      {se.netSEIncome > 0 && (
        <div className="rounded-lg border border-border p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
            Additional business income
          </p>
          <Step label="Net business income" value={fmt(se.netSEIncome)} />
          <div className="border-t border-border my-1" />
          <Step label="Social Security tax" value={fmt(se.ssTax)} bold />
          <Step
            label={ssCovered ? "Medicare tax (still applies)" : "Medicare tax"}
            value={fmt(se.medicareTax)}
            bold
          />
          {hasAdditionalMedicare && (
            <Step
              label="Additional Medicare tax (0.9%)"
              value={fmt(se.additionalMedicare)}
              hint="An extra 0.9% surtax that applies once combined wages and self-employment earnings exceed $200k (single) or $250k (MFJ)."
            />
          )}
          <div className="border-t border-border my-1" />
          <Step label="Total self-employment tax" value={fmt(se.total)} op="equals" bold />
        </div>
      )}

      {/* 4. What you need to save */}
      <div className="rounded-lg border border-primary/20 bg-primary/5 p-4">
        <p className="text-sm font-semibold text-foreground">What you need to save</p>
        <ul className="mt-2 space-y-1.5 text-sm text-foreground/85">
          {ssCovered ? (
            <li>✅ No additional Social Security tax</li>
          ) : (
            <li>• Social Security tax on business income up to the wage limit</li>
          )}
          <li className="text-xs text-muted-foreground pt-1">Continue saving for:</li>
          <li>• Medicare tax</li>
          {hasAdditionalMedicare && <li>• Additional Medicare tax (0.9%)</li>}
          <li>• Federal income tax</li>
          {hasState && <li>• State income tax</li>}
        </ul>
      </div>

      {/* 5. Full math — hidden by default */}
      <Accordion type="single" collapsible className="w-full">
        <AccordionItem value="show-calc" className="border rounded-lg">
          <AccordionTrigger className="text-xs px-3 py-2 hover:no-underline">
            Show calculation
          </AccordionTrigger>
          <AccordionContent className="px-3 pb-3">
            <div className="space-y-0">
              <p className="text-xs text-muted-foreground pb-2">
                Estimated · based on current inputs
                {showPlanned && " (includes planned income)"}
              </p>
              <Step label="Net self-employment income" value={fmt(se.netSEIncome)} op="equals" />
              <Step label="× 92.35% (SE base)" value={fmt(se.seBase)} op="equals" />
              <div className="border-t border-border my-1" />
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground pt-1">
                Social Security
              </p>
              <Step
                label="Annual Social Security wage base"
                value={fmt(se.ssWageCap)}
                op="equals"
                hint="Statutory wage base for the active tax year. W-2 wages consume this base first; only the remainder is available for SE Social Security."
              />
              {showPlanned ? (
                <>
                  <Step
                    label="Actual W-2 wages counted toward the limit"
                    value={fmt(se.actualW2SsWagesUsed)}
                    op="subtract"
                    hint="Actual (YTD) FICA-taxable W-2 wages: gross W-2 minus Section 125 (payroll HSA + qualified health premiums), i.e. the Box-3 equivalent."
                  />
                  {se.plannedW2SsWagesUsed > 0 && (
                    <Step
                      label="Planned W-2 wages counted toward the limit"
                      value={fmt(se.plannedW2SsWagesUsed)}
                      op="subtract"
                      planned
                      hint="Planned (future) FICA-taxable W-2 wages projected for the rest of the year, applied against the same wage base."
                    />
                  )}
                  <Step
                    label="Social Security wage base already used"
                    value={fmt(se.totalW2SsWagesUsed)}
                    op="equals"
                    hint="Sum of actual + planned FICA wages consumed against the Social Security wage base."
                  />
                </>
              ) : (
                <Step
                  label="W-2 wages counted toward the Social Security limit"
                  value={fmt(se.w2SsWagesUsed)}
                  op="subtract"
                  hint="FICA-taxable W-2 wages: gross W-2 minus Section 125 (payroll HSA + qualified health premiums), i.e. the Box-3 equivalent."
                />
              )}
              <Step
                label="Remaining Social Security wage base"
                value={fmt(se.ssRemainingBase)}
                op="equals"
              />
              <Step
                label="SE base subject to Social Security"
                value={fmt(se.ssTaxableBase)}
                op="equals"
                hint="Smaller of the SE base and the remaining wage base."
              />
              <Step label="Social Security tax (12.4%)" value={fmt(se.ssTax)} op="add" bold />
              {ssCovered && (
                <p className="text-[11px] text-muted-foreground italic pt-1">
                  W-2 wages have used the full Social Security wage base. Additional
                  business earnings remain subject to Medicare tax.
                </p>
              )}

              <div className="border-t border-border my-2" />
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground pt-1">
                Medicare
              </p>
              <Step label="Medicare tax (2.9% on SE base)" value={fmt(se.medicareTax)} op="add" bold />
              <Step
                label="Additional Medicare Tax (0.9% over threshold)"
                value={fmt(se.additionalMedicare)}
                op="add"
                hint="Employee-only 0.9% surtax on combined FICA + SE earnings above the filing-status threshold ($200k single / $250k MFJ). Excluded from the deductible half of SE tax."
              />

              <div className="border-t border-border my-1" />
              <Step label="Total self-employment tax" value={fmt(se.total)} op="equals" bold />
              <Step
                label="Deductible employer-equivalent portion (½ of SS + regular Medicare)"
                value={fmt(se.deductibleHalf)}
                op="equals"
                hint="IRC §164(f). Additional Medicare Tax is an employee-only surtax with no employer match and is excluded from this deduction."
              />
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  );
}


export function CapitalGainsMath({ data }: { data: TaxBreakdownResult }) {
  if (data.totalShortTermGains <= 0 && data.totalLongTermGains <= 0) return null;
  return (
    <div className="space-y-0">
      {data.totalShortTermGains > 0 && (
        <Step label="Short-term gains (taxed as ordinary income)" value={fmt(data.totalShortTermGains)} />
      )}
      {data.totalLongTermGains > 0 && (
        <Step label="Long-term gains (preferential rates)" value={fmt(data.totalLongTermGains)} />
      )}
      <div className="border-t border-border my-1" />
      <Step
        label="Net gains used in tax calculation"
        value={fmt(data.totalShortTermGains + data.totalLongTermGains)}
        op="equals"
        bold
      />
      <p className="text-xs text-muted-foreground pt-2">
        Short-term gains are folded into ordinary income. Long-term gains are taxed separately at 0%, 15%, or 20% based on total taxable income.
      </p>
    </div>
  );
}

// Default export kept for back-compat (single accordion card)
export default function MathAccordion({ data }: { data: TaxBreakdownResult }) {
  const filingLabel =
    data.filingStatus === "married_filing_jointly" ? "Married Filing Jointly" : "Single";
  const showPlanned = data.mode === "forecast" && data.plannedTotalIncome > 0;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2">
          Calculation details
          {showPlanned && (
            <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">
              Planned Income
            </Badge>
          )}
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Filing status: <span className="font-medium text-foreground">{filingLabel}</span> · {data.taxYear ?? ACTIVE_TAX_YEAR} tax year
        </p>
      </CardHeader>
      <CardContent className="pt-0">
        <Accordion type="multiple" className="w-full">
          <AccordionItem value="taxable">
            <AccordionTrigger className="text-sm">Taxable income calculation</AccordionTrigger>
            <AccordionContent><TaxableIncomeMath data={data} /></AccordionContent>
          </AccordionItem>
          <AccordionItem value="brackets">
            <AccordionTrigger className="text-sm">Tax bracket breakdown</AccordionTrigger>
            <AccordionContent><BracketBreakdownMath data={data} /></AccordionContent>
          </AccordionItem>
          {data.totalW2Income > 0 && (
            <AccordionItem value="w2-payroll">
              <AccordionTrigger className="text-sm">W-2 payroll tax (Social Security &amp; Medicare)</AccordionTrigger>
              <AccordionContent><W2PayrollTaxMath data={data} /></AccordionContent>
            </AccordionItem>
          )}
          {data.seTax.total > 0 && (
            <AccordionItem value="se">
              <AccordionTrigger className="text-sm">Self-employment tax breakdown</AccordionTrigger>
              <AccordionContent><SETaxMath data={data} /></AccordionContent>
            </AccordionItem>
          )}
          {(data.totalShortTermGains > 0 || data.totalLongTermGains > 0) && (
            <AccordionItem value="capgains">
              <AccordionTrigger className="text-sm">Capital gains breakdown</AccordionTrigger>
              <AccordionContent><CapitalGainsMath data={data} /></AccordionContent>
            </AccordionItem>
          )}
        </Accordion>
      </CardContent>
    </Card>
  );
}
