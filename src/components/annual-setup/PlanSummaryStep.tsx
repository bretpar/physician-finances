/**
 * Annual Financial Setup, page 5: the combined plan summary. Read-only: it
 * shows the same staged year pages 2 and 3 use, priced with the shared tax
 * estimate. Nothing is saved or applied from here.
 */
import { useEffect, useMemo, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useTaxPayments } from "@/hooks/useTaxPayments";
import { useProjectedBonuses, useProjectedStreams } from "@/hooks/useProjectedIncome";
import { plannerTransferDuplicates } from "@/lib/annualSetupPlannerTransfer";
import { activationScopeBlockers } from "@/lib/annualSetupApproval";
import { annualSetupAssumptions, type AnnualSetupDraft, type SetupCompany, type StagedAnnualSetup } from "@/lib/annualSetup";
import { getTodayLocalDateString } from "@/lib/localDate";
import { buildSetupPlanView, prepareSetupBaseline, setupForecastIncomeFromInputs, setupMonthName, setupPlanEstimate, setupTaxFiguresFromEstimate, type SetupPlanSourceRow } from "@/lib/annualSetupSummary";
import { cn } from "@/lib/utils";
import { PreviewRow, SETUP_INCOME_TYPE_LABEL, setupMoney, SourceSection } from "./SetupFields";
import { useStagedSetupYear } from "./useStagedSetupYear";

function Card({ title, step, onEdit, children, testId }: { title: string; step?: number; onEdit?: (step: number) => void; children: ReactNode; testId?: string }) {
  return (
    <div className="glass-card rounded-xl p-4" data-testid={testId}>
      <div className="mb-1 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-card-foreground">{title}</h2>
        {step && onEdit && (
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => onEdit(step)}>Change</Button>
        )}
      </div>
      <div className="divide-y divide-border/60">{children}</div>
    </div>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="pt-2 text-xs text-muted-foreground">{children}</p>;
const day = (iso: string) => `${setupMonthName(Number(iso.slice(5, 7)) - 1)} ${Number(iso.slice(8, 10))}`;

function SourceBreakdown({ row }: { row: SetupPlanSourceRow }) {
  const a = row.amounts;
  const who = row.taxpayer === "spouse" ? " · Spouse" : "";
  if (row.incomeType === "w2") {
    return (
      <SourceSection title={row.name} subtitle={`${SETUP_INCOME_TYPE_LABEL.w2}${who}`} summary={`${setupMoney(a.expectedDeposits)} deposited`} testId={`plan-source-${row.key}`}>
        <div className="divide-y divide-border/60">
          <PreviewRow label={`Gross pay (${a.paycheckCount} paychecks)`} value={setupMoney(a.grossCompensation)} />
          <PreviewRow label="Federal withholding" value={setupMoney(a.federalWithholding)} />
          <PreviewRow label="State withholding" value={setupMoney(a.stateWithholding)} />
          <PreviewRow label="Social Security" value={setupMoney(a.socialSecurity)} />
          <PreviewRow label="Medicare" value={setupMoney(a.medicare)} />
          <PreviewRow label="Your retirement contributions" value={setupMoney(a.employeeRetirement)} />
          <PreviewRow label="Other payroll deductions" value={setupMoney(a.payrollDeductions)} />
          <PreviewRow label="Expected deposits" value={setupMoney(a.expectedDeposits)} strong />
          <PreviewRow label="Employer retirement contributions" value={setupMoney(a.employerRetirement)} />
        </div>
        <Note>
          Employer contributions go to your retirement account, not your deposits.
          {row.socialSecurityStopsOn && ` Social Security withholding stops with the ${day(row.socialSecurityStopsOn)} paycheck.`}
        </Note>
      </SourceSection>
    );
  }
  const k1 = row.incomeType === "k1";
  return (
    <SourceSection
      title={row.name}
      subtitle={`${SETUP_INCOME_TYPE_LABEL[row.incomeType] ?? "Income"}${who}`}
      summary={`${setupMoney(a.availableCash)} available`}
      testId={`plan-source-${row.key}`}
    >
      <div className="divide-y divide-border/60">
        <PreviewRow label={k1 ? "Taxable income" : "Revenue"} value={setupMoney(row.taxableIncome)} />
        <PreviewRow label={k1 ? "Cash distributions" : "Cash received"} value={setupMoney(row.cashReceipts)} />
        <PreviewRow label="Business expenses" value={setupMoney(a.businessExpenses)} />
        <PreviewRow
          label={`Set aside for tax${row.reservePct != null && a.taxReserves > 0 ? ` (${row.reservePct}% of ${k1 ? "taxable income" : "revenue"})` : ""}`}
          value={setupMoney(a.taxReserves)}
        />
        <PreviewRow label="Available cash after allocations" value={setupMoney(a.availableCash)} strong />
      </div>
      {k1 && <Note>Tax is calculated on the taxable income; your cash follows the distributions.</Note>}
    </SourceSection>
  );
}

/** The plan exactly as shown on this page, for the Approve button. */
export interface PlanApprovalContext {
  draft: AnnualSetupDraft;
  staged: StagedAnnualSetup;
  /** Null until the tax estimate has finished calculating. */
  baseline: unknown | null;
  /** Problems shown on the page that the user must fix first. */
  blockingCount: number;
}

export function PlanSummaryStep({ draft, companies, onEditStep, onApprovalContext }: {
  draft: AnnualSetupDraft; companies: ReadonlyArray<SetupCompany>; onEditStep: (step: number) => void;
  onApprovalContext?: (context: PlanApprovalContext | null) => void;
}) {
  const year = draft.targetYear;
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "monthly" ? "monthly" : "annual";
  const setView = (next: "annual" | "monthly") =>
    setParams((prev) => { const p = new URLSearchParams(prev); p.set("view", next); return p; }, { replace: true });

  const { staged, preview } = useStagedSetupYear(draft, companies);
  // The shared tax estimate, priced on the staged schedules and this draft's tax profile. Nothing is saved.
  const planOverride = useMemo(
    () => ({ streams: staged.streams, bonuses: staged.bonuses, companies: staged.companies as any[], assumptions: annualSetupAssumptions(draft) }),
    [staged, draft],
  );
  const taxResult = useTaxEstimate({ taxYear: year, planOverride });
  const taxLoading = taxResult.isLoading;
  // Always the full-year estimate, whatever the Actual Only / Projected display choice is.
  const estimate = setupPlanEstimate(taxResult);
  const forecastIncome = useMemo(() => setupForecastIncomeFromInputs(taxResult.canonicalInputs), [taxResult.canonicalInputs]);
  const { data: payments } = useTaxPayments();
  const recordedPayments = useMemo(
    () => (payments ?? []).filter((p) => p.applied_tax_year === year).map((p) => ({ date: p.payment_date, amount: Number(p.amount) || 0 })),
    [payments, year],
  );

  const tax = useMemo(() => {
    if (!preview) return null;
    const recordedTotal = recordedPayments.reduce((s, p) => s + p.amount, 0);
    return setupTaxFiguresFromEstimate(estimate, preview, recordedTotal, { recordedPayments, forecastIncome: estimate ? forecastIncome : null });
  }, [preview, estimate, recordedPayments, forecastIncome]);
  const plan = useMemo(() => (preview && tax ? buildSetupPlanView({ draft, staged, preview, tax }) : null), [draft, staged, preview, tax]);

  const { data: savedStreams } = useProjectedStreams();
  const { data: savedBonuses } = useProjectedBonuses();
  // Problems in the plan, plus anything that would reach back before this plan's own year.
  const blocking = useMemo(() => {
    const seen = new Set<string>();
    return [
      ...staged.issues.filter((i) => i.level === "blocking"),
      ...activationScopeBlockers({ plan: staged.plan, targetYear: year, savedStreams: savedStreams ?? [] }),
      ...plannerTransferDuplicates(staged.plan, { streams: savedStreams ?? [], bonuses: savedBonuses ?? [] }),
    ].filter((i) => (seen.has(i.message) ? false : (seen.add(i.message), true)));
  }, [staged, year, savedStreams, savedBonuses]);

  // What approval keeps as the first baseline: this page's own figures, once the estimate is in.
  const baseline = useMemo(() => {
    if (!preview || !tax || !estimate || taxLoading) return null;
    try { return prepareSetupBaseline({ draft, staged, preview, tax, approvedOn: getTodayLocalDateString() }); } catch { return null; }
  }, [draft, staged, preview, tax, estimate, taxLoading]);
  useEffect(() => {
    onApprovalContext?.(plan ? { draft, staged, baseline, blockingCount: blocking.length } : null);
  }, [onApprovalContext, plan, draft, staged, baseline, blocking.length]);
  useEffect(() => () => onApprovalContext?.(null), [onApprovalContext]);

  if (!plan) {
    return <div className="glass-card rounded-xl p-4 text-sm text-muted-foreground">The plan summary could not be calculated. Go back and review the earlier steps.</div>;
  }

  const f = plan.funding;
  const a = plan.annual;
  const w2Deposits = plan.sources.filter((s) => s.incomeType === "w2").reduce((s, r) => s + r.amounts.expectedDeposits, 0);
  const otherCash = a.expectedDeposits - w2Deposits;
  const paymentsBeyondReserves = f.recordedEstimatedPayments + f.plannedEstimatedPayments - f.paymentsFundedByReserves;
  const taxValue = f.liability != null ? setupMoney(f.liability) : taxLoading ? "Calculating…" : "Not available";

  return (
    <div className="space-y-3" data-testid="annual-setup-plan-summary">
      {blocking.length > 0 && (
        <div className="flex gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm" data-testid="plan-blocking-issues">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
          <div>
            <p className="font-medium text-foreground">Fix these before the plan can be approved</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">{blocking.map((i, n) => <li key={n}>{i.message}</li>)}</ul>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {plan.recordedPaycheckCount > 0
            ? `${plan.recordedPaycheckCount} of ${plan.paycheckCount} payments are already recorded; everything else is an estimate.`
            : "Every amount here is an estimate from your plan."}
        </p>
        <div className="inline-flex shrink-0 rounded-lg border border-border p-0.5" role="tablist" aria-label="Summary period">
          {(["annual", "monthly"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn("rounded-md px-3 py-1 text-xs font-medium", view === v ? "bg-primary text-primary-foreground" : "text-muted-foreground")}
            >
              {v === "annual" ? "Year" : "By month"}
            </button>
          ))}
        </div>
      </div>

      {view === "annual" ? (
        <>
          <Card title={`${year} income`} step={2} onEdit={onEditStep} testId="plan-income">
            <PreviewRow label="Total projected income" value={setupMoney(plan.totalProjectedIncome)} strong />
            <PreviewRow label="W-2 pay" value={setupMoney(plan.w2Compensation)} />
            {(plan.business1099.revenue > 0 || plan.business1099.expenses > 0) && (
              <>
                <PreviewRow label="1099 revenue" value={setupMoney(plan.business1099.revenue)} />
                <PreviewRow label="1099 expenses" value={`−${setupMoney(plan.business1099.expenses)}`} />
                <PreviewRow label="1099 profit" value={setupMoney(plan.business1099.profit)} />
              </>
            )}
            {plan.k1.taxableIncome > 0 && (
              <>
                <PreviewRow label="K-1 taxable income" value={setupMoney(plan.k1.taxableIncome)} />
                <PreviewRow label="K-1 cash distributions" value={setupMoney(plan.k1.cashDistributions)} />
              </>
            )}
            {plan.recordedInvestmentIncome > 0 && <PreviewRow label="Investment income already recorded" value={setupMoney(plan.recordedInvestmentIncome)} />}
            <PreviewRow
              label={plan.recordedInvestmentIncome > 0 ? "Investment income still anticipated" : "Investment income (anticipated)"}
              value={setupMoney(plan.investmentIncome - plan.recordedInvestmentIncome)}
            />
            <PreviewRow label="Other anticipated income" value={setupMoney(plan.otherIncome)} />
            <Note>Total projected income is what you are taxed on. Cash you receive is shown below.</Note>
          </Card>

          <Card title="Cash" testId="plan-cash">
            <PreviewRow label="Expected paycheck deposits" value={setupMoney(w2Deposits)} />
            {otherCash > 0 && <PreviewRow label="Business cash received" value={setupMoney(otherCash)} />}
            {a.businessExpenses > 0 && <PreviewRow label="Business expenses" value={`−${setupMoney(a.businessExpenses)}`} />}
            <PreviewRow label="Set aside for tax" value={`−${setupMoney(a.taxReserves)}`} />
            {paymentsBeyondReserves > 0 && <PreviewRow label="Estimated payments beyond what is set aside" value={`−${setupMoney(paymentsBeyondReserves)}`} />}
            <PreviewRow label="Available cash after planned allocations" value={setupMoney(plan.availableCashAfterAllocations)} strong />
            <Note>Money set aside for tax is still yours until a payment is made. Investment and other anticipated income is not included in cash.</Note>
          </Card>

          <Card title="Retirement" step={3} onEdit={onEditStep} testId="plan-retirement">
            <PreviewRow label="Your contributions" value={setupMoney(a.employeeRetirement)} />
            <PreviewRow label="Employer contributions" value={setupMoney(a.employerRetirement)} />
            <Note>Employer contributions are not part of your cash.</Note>
          </Card>

          <Card title="How your tax is covered" step={4} onEdit={onEditStep} testId="plan-tax-funding">
            <PreviewRow label="Estimated household tax for the year" value={taxValue} strong />
            <PreviewRow label="Federal withholding from paychecks" value={setupMoney(f.federalWithholding)} />
            {f.stateWithholding > 0 && <PreviewRow label="State withholding from paychecks" value={setupMoney(f.stateWithholding)} />}
            {f.anticipatedExcessSocialSecurityCredit > 0 && (
              <PreviewRow label="Extra Social Security credited on your return" value={setupMoney(f.anticipatedExcessSocialSecurityCredit)} />
            )}
            <PreviewRow label="Estimated payments already made" value={setupMoney(f.recordedEstimatedPayments)} />
            <PreviewRow label="Estimated payments planned" value={setupMoney(f.plannedEstimatedPayments)} />
            <PreviewRow
              label={f.paymentsFundedByReserves > 0 ? "Set aside for tax, after payments made from it" : "Set aside for tax (not yet paid)"}
              value={setupMoney(f.reservesAfterPayments)}
            />
            {f.gap != null && (
              <PreviewRow
                label={f.gap > 0 ? "Still to cover" : "Covered beyond the estimate"}
                value={setupMoney(f.gap > 0 ? f.gap : f.surplus ?? 0)}
                strong
              />
            )}
            <Note>
              {taxLoading && f.liability == null && <Loader2 className="mr-1 inline h-3 w-3 animate-spin" aria-hidden />}
              The tax figure is an estimate of federal and state income tax and self-employment tax for the household. Money set aside is a
              reserve, not a payment. Social Security and Medicare taken from paychecks are not part of it. Suggestions for changing your
              withholding or reserves are not included here.
            </Note>
          </Card>

          <div className="flex items-center justify-between pt-2">
            <h2 className="text-sm font-semibold text-foreground">By employer and business</h2>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => onEditStep(1)}>Change</Button>
          </div>
          {plan.sources.length === 0 && <p className="text-sm text-muted-foreground">No pay is planned for {year} yet.</p>}
          {plan.sources.map((row) => <SourceBreakdown key={row.key} row={row} />)}
        </>
      ) : (
        <>
          {plan.months.map((m) => (
            <SourceSection
              key={m.month}
              title={setupMonthName(m.month)}
              subtitle={m.paycheckCount === 0 ? "No payments" : `${m.paycheckCount} ${m.paycheckCount === 1 ? "payment" : "payments"}${m.notes.length > 0 ? " · changes this month" : ""}`}
              summary={`${setupMoney(m.availableCash)} available`}
              testId={`plan-month-${m.month + 1}`}
            >
              <div className="divide-y divide-border/60">
                <PreviewRow label="Income" value={setupMoney(m.income)} />
                <PreviewRow label="Federal and state withholding" value={setupMoney(m.federalWithholding + m.stateWithholding)} />
                <PreviewRow label="Social Security and Medicare" value={setupMoney(m.socialSecurity + m.medicare)} />
                <PreviewRow label="Your retirement contributions" value={setupMoney(m.employeeRetirement)} />
                <PreviewRow label="Other payroll deductions" value={setupMoney(m.payrollDeductions)} />
                <PreviewRow label="Cash deposited" value={setupMoney(m.expectedDeposits)} />
                {m.businessExpenses > 0 && <PreviewRow label="Business expenses" value={`−${setupMoney(m.businessExpenses)}`} />}
                {m.taxReserves > 0 && <PreviewRow label="Set aside for tax" value={`−${setupMoney(m.taxReserves)}`} />}
                {m.paymentsBeyondReserves > 0 && <PreviewRow label="Estimated tax payment beyond what is set aside" value={`−${setupMoney(m.paymentsBeyondReserves)}`} />}
                <PreviewRow label="Available cash" value={setupMoney(m.availableCash)} strong />
                {m.estimatedPayments - m.paymentsBeyondReserves > 0 && (
                  <PreviewRow label="Estimated tax payment from money set aside" value={setupMoney(m.estimatedPayments - m.paymentsBeyondReserves)} />
                )}
                {m.employerRetirement > 0 && <PreviewRow label="Employer retirement contributions" value={setupMoney(m.employerRetirement)} />}
              </div>
              {m.notes.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">{m.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
              )}
            </SourceSection>
          ))}
          <Card title={`${year} total`} testId="plan-months-total">
            <PreviewRow label="Cash deposited" value={setupMoney(a.expectedDeposits)} />
            <PreviewRow label="Available cash after planned allocations" value={setupMoney(plan.availableCashAfterAllocations)} strong />
          </Card>
        </>
      )}
    </div>
  );
}
