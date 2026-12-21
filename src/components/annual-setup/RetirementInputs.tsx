/**
 * Annual Financial Setup: the recurring retirement contribution inputs of one
 * employer or business. They live on page 2 under Benefits and deductions and
 * edit the same draft fields the paycheck, the year and page 3 are priced
 * from, so nothing is entered or calculated twice.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import RetirementFundingSelect from "@/components/RetirementFundingSelect";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { SetupCompany, SetupPaycheckPreview, SetupSource } from "@/lib/annualSetup";
import {
  addSetupRetirementKind, changeSetupRetirementKind, removeSetupRetirementKind,
  setSetupRetirementAmount, setSetupRetirementKindAmount, setSetupRetirementPercent,
} from "@/lib/annualSetupEdits";
import { estimatePaycheckEmployerMatch, paycheckFormulaForCompany } from "@/lib/employerMatchPaycheck";
import { isGovernmental457Kind, isRothKind, RETIREMENT_KINDS, type RetirementKind } from "@/lib/payrollDetail";
import { readRetirementFunding, resolveFormFunding, resolvePaymentCashTreatment, resolveRetirementFundingDefaults } from "@/lib/paymentCashTreatment";
import { ADVANCED_FIELDS_BY_TYPE, normalizeFilingType, resolveAdvancedVisibility } from "@/lib/filingTypes";
import { settingsLink } from "@/lib/settingsDeepLink";
import { Field, MoneyField, setupMoney, SetupSubsection } from "./SetupFields";

const money2 = (v: number) => setupMoney(v, 2);

type Plan = "401k" | "tsp" | "403b" | "gov457" | "solo";
const PLAN_LABEL: Record<Plan, string> = { "401k": "401(k)", tsp: "TSP", "403b": "403(b)", gov457: "Governmental 457(b)", solo: "Solo 401(k)" };
const PLANS = Object.keys(PLAN_LABEL) as Plan[];
const planOf = (k: RetirementKind): Plan =>
  isGovernmental457Kind(k) ? "gov457" : k.includes("solo") ? "solo" : k.includes("tsp") ? "tsp" : k.includes("403b") ? "403b" : "401k";
const kindOf = (plan: Plan, roth: boolean): RetirementKind =>
  plan === "gov457" ? (roth ? "roth_gov_457b" : "gov_457b")
    : plan === "solo" ? (roth ? "roth_solo_401k_employee" : "solo_401k_employee")
      : plan === "tsp" ? (roth ? "roth_tsp" : "traditional_tsp")
      : plan === "403b" ? (roth ? "roth_403b" : "traditional_403b")
        : roth ? "roth_401k" : "traditional_401k";

/** How the employer / business contribution reaches the plan, in the saved funding method's own words. */
export function setupEmployerFundingHint(input: { source: SetupSource; company: SetupCompany | null; fundingNotes?: string | null }) {
  const { source, company, fundingNotes } = input;
  const isW2 = source.incomeType === "w2";
  const isBusiness = source.incomeType === "1099" || source.incomeType === "k1";
  const filingType = normalizeFilingType(company?.companyType ?? source.incomeType);
  const cashTreatment = resolvePaymentCashTreatment(
    { source_id: source.companyId, company: source.companyName, notes: fundingNotes, income_type: company?.companyType },
    company ? [company] : [],
  );
  const funding = resolveFormFunding({
    chosen: {},
    saved: { ...readRetirementFunding(fundingNotes), ...source.retirementFunding },
    defaults: isBusiness && !source.streamId && !source.representativeEntryId ? resolveRetirementFundingDefaults(filingType, company?.advancedFieldVisibility) : undefined,
    employerReduces: cashTreatment.employerRetirementReducesPaycheck,
  }).effective;
  const hint = funding.er === "deducted"
    ? `Deducted from your ${isW2 ? "paycheck" : "payment"} before deposit, using the existing funding method.`
    : funding.er === "after"
      ? "Funded separately after deposit, using the existing funding method. It does not reduce the deposit itself."
      : "Paid in addition to your income, using the existing funding method. It does not reduce your deposit.";
  return { funding, hint };
}

export function RetirementInputs({ source, year, company, paycheck, fundingNotes, onSource }: {
  source: SetupSource;
  year: number;
  company: SetupCompany | null;
  paycheck: SetupPaycheckPreview;
  /** Notes of the staged schedule: its saved funding methods. */
  fundingNotes?: string | null;
  onSource: (patch: Partial<SetupSource> | ((s: SetupSource) => SetupSource)) => void;
}) {
  const isW2 = source.incomeType === "w2";
  const isBusiness = source.incomeType === "1099" || source.incomeType === "k1";
  const filingType = normalizeFilingType(company?.companyType ?? source.incomeType);
  const visibility = resolveAdvancedVisibility(filingType, company?.advancedFieldVisibility);
  const supportedFields = ADVANCED_FIELDS_BY_TYPE[filingType];
  const [addedEmployee, setAddedEmployee] = useState(false);
  const [addedEmployer, setAddedEmployer] = useState(false);
  const showEmployee = !isBusiness || addedEmployee || visibility.retirement_401k || paycheck.retirement > 0 || Object.keys(source.retirementKinds).length > 0;
  const showEmployer = !isBusiness || addedEmployer || visibility.employer_retirement_contribution || source.fields.employerRetirement > 0;
  const percentMode = source.retirementPercent != null;
  const kinds = paycheck.retirementKinds ?? {};
  const kindKeys = RETIREMENT_KINDS.filter((k) => kinds[k] != null);
  const classified = kindKeys.reduce((s, k) => s + (Number(kinds[k]) || 0), 0);
  const unclassified = Math.max(0, Math.round((paycheck.retirement - classified) * 100) / 100);
  const unused = RETIREMENT_KINDS.filter((k) => kinds[k] == null);

  const formula = isW2 ? paycheckFormulaForCompany(company as any) : null;
  const matchEstimate = formula ? estimatePaycheckEmployerMatch(formula, paycheck.gross, paycheck.retirement) : null;
  const { funding, hint: employerFundingHint } = setupEmployerFundingHint({ source, company, fundingNotes });
  const each = isW2 ? "paycheck" : "period";

  const planRow = (kind: RetirementKind | null, amount: number) => {
    const plan: Plan | "" = kind ? planOf(kind) : "";
    const roth = kind ? isRothKind(kind) : false;
    return (
      <div key={kind ?? "unclassified"} className="grid gap-3 sm:grid-cols-[1.4fr_1fr_1fr_auto] sm:items-end" data-testid="setup-retirement-plan-row">
        <Field label="Plan">
          <Select value={plan} onValueChange={(v) => onSource((s) => changeSetupRetirementKind(s, kind, kindOf(v as Plan, roth)))}>
            <SelectTrigger><SelectValue placeholder="Choose the plan" /></SelectTrigger>
            <SelectContent>{PLANS.map((p) => <SelectItem key={p} value={p}>{PLAN_LABEL[p]}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field label="Tax treatment">
          <Select
            value={kind ? (roth ? "roth" : "traditional") : ""}
            disabled={!kind}
            onValueChange={(v) => kind && onSource((s) => changeSetupRetirementKind(s, kind, kindOf(planOf(kind), v === "roth")))}
          >
            <SelectTrigger><SelectValue placeholder="Traditional" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="traditional">Traditional (before tax)</SelectItem>
              <SelectItem value="roth">Roth (post-tax)</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        {kind && kindKeys.length > 1 && !percentMode ? (
          <MoneyField label={`Plan allocation each ${each}`} value={amount} onChange={(v) => onSource((s) => setSetupRetirementKindAmount(s, kind, v))} />
        ) : (
          <Field label={`Plan allocation each ${each}`}><p className="flex h-10 items-center text-sm font-medium text-card-foreground">{money2(amount)}</p></Field>
        )}
        {kind && kindKeys.length > 1 ? (
          <Button type="button" variant="ghost" size="icon" className="h-10 w-10" aria-label="Stop contributing to this plan" onClick={() => onSource((s) => removeSetupRetirementKind(s, kind))}>
            <X className="h-4 w-4" aria-hidden />
          </Button>
        ) : <span className="hidden sm:block sm:w-10" />}
      </div>
    );
  };

  return (
    <div className="space-y-3" data-testid="setup-retirement-inputs">
      <p className="text-xs font-medium text-muted-foreground">Retirement contributions</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {showEmployee && <MoneyField
          label={`Your contribution each ${each}`}
          testId="setup-retirement-amount"
          value={paycheck.retirement}
          onChange={(v) => onSource((s) => setSetupRetirementAmount(percentMode ? setSetupRetirementPercent(s, null, year) : s, v))}
          hint={percentMode ? `Currently ${source.retirementPercent}% of gross pay. Editing this amount switches to dollars; change the percentage in Advanced settings.` : kindKeys.length > 1 ? "Changing the amount keeps each plan's share." : undefined}
        />}
        {showEmployer && <MoneyField
          label={isW2 ? "Employer contribution each paycheck" : "Employer (business) contribution each period"}
          testId="setup-retirement-employer-amount"
          value={source.fields.employerRetirement}
          onChange={(v) => onSource((s) => ({ ...s, fields: { ...s.fields, employerRetirement: v } }))}
          hint={
            matchEstimate != null && !(source.fields.employerRetirement > 0)
              ? `Left empty, your saved match formula estimates ${money2(matchEstimate)} each paycheck. ${employerFundingHint}`
              : employerFundingHint
          }
        />}
      </div>
      {isW2 && company && (
        <p className="text-xs text-muted-foreground">
          The match formula is set in <Link to={settingsLink("employer-match", company.id)} className="text-primary underline-offset-2 hover:underline">Settings</Link>.
        </p>
      )}
      <SetupSubsection title="Advanced settings" summary="Plan, tax treatment and allocations" testId="setup-retirement-advanced">
        {isBusiness && (
          <div className="space-y-3" data-testid="setup-retirement-business-funding">
            <p className="text-xs text-muted-foreground">Use either or both contributions only if your plan supports them. Funding changes cash timing, not classification or tax treatment.</p>
            <div className="flex flex-wrap gap-2">
              {!showEmployee && supportedFields.includes("retirement_401k") && <Button type="button" variant="outline" size="sm" onClick={() => setAddedEmployee(true)}>Add employee contribution</Button>}
              {!showEmployer && supportedFields.includes("employer_retirement_contribution") && <Button type="button" variant="outline" size="sm" onClick={() => setAddedEmployer(true)}>Add employer contribution</Button>}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {showEmployee && <RetirementFundingSelect side="employee" label="Employee contribution funding" testId="setup-retirement-employee-funding" value={funding.ee}
                onChange={(ee) => onSource((s) => ({ ...s, retirementFunding: { ...funding, ...s.retirementFunding, ee } }))} />}
              {showEmployer && <RetirementFundingSelect side="employer" label="Employer / business contribution funding" testId="setup-retirement-employer-funding" value={funding.er}
                onChange={(er) => onSource((s) => ({ ...s, retirementFunding: { ...funding, ...s.retirementFunding, er } }))} />}
            </div>
          </div>
        )}
        {showEmployee && <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Your contribution is entered as">
              <Select
                value={percentMode ? "percent" : "amount"}
                onValueChange={(v) => onSource((s) => {
                  if (v === "amount") return setSetupRetirementPercent(s, null, year);
                  const pct = paycheck.gross > 0 ? Math.round((paycheck.retirement / paycheck.gross) * 10000) / 100 : 0;
                  return setSetupRetirementPercent(s, pct, year);
                })}
              >
                <SelectTrigger data-testid="setup-retirement-mode"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="amount">A dollar amount each paycheck</SelectItem>
                  <SelectItem value="percent">A percent of gross pay</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            {percentMode ? (
              <Field label="Percent of gross pay" hint={`${money2(paycheck.retirement)} on ${money2(paycheck.gross)} gross pay. It follows the pay set above.`}>
                <div className="relative">
                  <Input
                    type="number" inputMode="decimal" min={0} max={100} step="0.1" className="pr-7" data-testid="setup-retirement-percent"
                    value={source.retirementPercent || ""} placeholder="0"
                    onChange={(e) => onSource((s) => setSetupRetirementPercent(s, Number(e.target.value) || 0, year))}
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">%</span>
                </div>
              </Field>
            ) : null}
          </div>

          <div className="space-y-3">
            <p className="text-xs font-medium text-muted-foreground">Plan and tax treatment</p>
            {kindKeys.map((k) => planRow(k, Number(kinds[k]) || 0))}
            {(kindKeys.length === 0 || unclassified > 0) && planRow(null, unclassified)}
            {kindKeys.length === 0 && paycheck.retirement > 0 && (
              <p className="text-xs text-muted-foreground">No plan is chosen yet, so this is counted as a traditional 401(k) contribution.</p>
            )}
            {kindKeys.length > 0 && unused.length > 0 && (
              <div className="sm:max-w-xs">
                <Select value="" onValueChange={(v) => onSource((s) => addSetupRetirementKind(s, v as RetirementKind))}>
                  <SelectTrigger aria-label="Add another plan" data-testid="setup-retirement-add-plan">
                    <span className="flex items-center gap-1.5 text-muted-foreground"><Plus className="h-4 w-4" aria-hidden /> Add another plan</span>
                  </SelectTrigger>
                  <SelectContent>
                    {unused.map((k) => <SelectItem key={k} value={k}>{PLAN_LABEL[planOf(k)]} · {isRothKind(k) ? "Roth" : "Traditional"}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
        </>}
      </SetupSubsection>
    </div>
  );
}
