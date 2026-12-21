/**
 * Annual Financial Setup, page 3: retirement elections for each employer and
 * business. The amounts are the same draft fields page 2 prices, so nothing
 * is entered twice. Elections are never capped: contributions above a limit
 * are shown as anticipated excess, with the existing suggestion to lower them.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import RetirementFundingSelect from "@/components/RetirementFundingSelect";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  resolveSetupPaycheck, setupEmployerFsa, withSetupRetirementTotal,
  type AnnualSetupDraft, type SetupCompany, type SetupPaycheckPreview, type SetupSource,
} from "@/lib/annualSetup";
import {
  addSetupRetirementKind, applySetupDeferralAdjustment, changeSetupRetirementKind, removeSetupDeferralAdjustment, removeSetupRetirementKind,
  setSetupRetirementAmount, setSetupRetirementKindAmount, setSetupRetirementPercent, setSetupSourceAction, updateSetupSource,
} from "@/lib/annualSetupEdits";
import type { RetirementLimitBucket, SetupRetirementSourceYear, SetupRetirementSummary } from "@/lib/annualSetupRetirement";
import { estimatePaycheckEmployerMatch, paycheckFormulaForCompany } from "@/lib/employerMatchPaycheck";
import { isGovernmental457Kind, isRothKind, RETIREMENT_KINDS, type RetirementKind } from "@/lib/payrollDetail";
import { readRetirementFunding, resolveFormFunding, resolvePaymentCashTreatment, resolveRetirementFundingDefaults } from "@/lib/paymentCashTreatment";
import { ADVANCED_FIELDS_BY_TYPE, normalizeFilingType, resolveAdvancedVisibility } from "@/lib/filingTypes";
import { settingsLink } from "@/lib/settingsDeepLink";
import { Field, MoneyField, PreviewRow, SETUP_INCOME_TYPE_LABEL, setupMoney, SourceSection, SetupSubsection } from "./SetupFields";
import { useStagedSetupYear } from "./useStagedSetupYear";

const money2 = (v: number) => setupMoney(v, 2);
const shortDate = (iso: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "no date yet";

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

interface Props {
  draft: AnnualSetupDraft;
  companies: ReadonlyArray<SetupCompany>;
  onChange: (next: AnnualSetupDraft) => void;
}

export function RetirementStep({ draft, companies, onChange }: Props) {
  const year = draft.targetYear;
  const companyById = useMemo(() => new Map(companies.map((c) => [c.id, c] as const)), [companies]);
  const { staged, retirement } = useStagedSetupYear(draft, companies);
  const shown = draft.sources.filter((s) => s.action !== "none" && s.action !== "delete" && s.action !== "end");

  if (shown.length === 0) {
    return <p className="glass-card rounded-xl p-4 text-sm text-muted-foreground">No income continues into {year} yet, so there are no retirement contributions to plan.</p>;
  }

  const spouseShown = (retirement?.people ?? []).some((p) => p.taxpayer === "spouse");
  const applyRecommendation = (rec: SetupRetirementSummary["recommendations"][number]) => {
    let next = draft;
    for (const e of rec.employers) {
      const share = e.currentPerPaycheck > 0 ? e.suggestedPerPaycheck / e.currentPerPaycheck : 0;
      for (const key of rec.sourceKeysByEmployer[e.employerKey] ?? []) {
        const paycheck = staged.paychecks[key];
        const source = draft.sources.find((s) => s.key === key);
        if (!source) continue;
        const current = paycheck?.retirement ?? source.fields.retirement;
        if (!(current > 0)) continue;
        // Rounded down so the suggested year never lands above the limit.
        next = applySetupDeferralAdjustment(next, key, rec.effectiveFrom, Math.floor(current * share * 100 + 1e-6) / 100);
      }
    }
    onChange(next);
  };

  return (
    <>
      {retirement?.people.map((p) => (
        <div key={p.taxpayer} className="glass-card space-y-3 rounded-xl p-4" data-testid={`setup-retirement-limits-${p.taxpayer}`}>
          <h3 className="text-sm font-semibold text-card-foreground">
            {p.taxpayer === "spouse" ? "Your spouse" : spouseShown ? "You" : "Your contributions"} in {year}
          </h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <LimitBlock title="401(k), 403(b) and Solo 401(k)" hint="These plans share one yearly employee limit across all employers." bucket={p.shared} />
            {p.governmental457.projected > 0 && (
              <LimitBlock title="Governmental 457(b)" hint="Its own yearly limit, separate from the 401(k) and 403(b) limit." bucket={p.governmental457} />
            )}
          </div>
          <div className="divide-y divide-border border-t border-border pt-1">
            {p.roth > 0 && <PreviewRow label="Of your contributions, Roth (taxed now)" value={setupMoney(p.roth)} />}
            <PreviewRow label="Employer contributions" value={setupMoney(p.employerContributions)} />
          </div>
        </div>
      ))}

      {retirement?.recommendations.map((rec) => (
        <div key={rec.taxpayer} className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-4" data-testid="setup-retirement-recommendation">
          <div>
            <h3 className="text-sm font-semibold text-card-foreground">
              Suggested change{rec.taxpayer === "spouse" ? " for your spouse" : ""}: stay within the {setupMoney(rec.employeeDeferralLimit)} limit
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              At today's elections, {setupMoney(rec.projectedDeferrals)} is contributed in {year}, {setupMoney(rec.projectedExcess)} above the limit.
              Your elections stay as they are unless you apply this.
            </p>
          </div>
          <div className="divide-y divide-border">
            {rec.employers.map((e) => (
              <PreviewRow
                key={e.employerKey}
                label={`${e.name || "Employer"} · ${e.paychecks} paychecks from ${shortDate(rec.effectiveFrom)}`}
                value={`${money2(e.currentPerPaycheck)} → ${money2(e.suggestedPerPaycheck)}`}
              />
            ))}
          </div>
          {rec.unresolvedExcess > 0 && (
            <p className="text-xs text-muted-foreground">Even at $0 from that date, {setupMoney(rec.unresolvedExcess)} would remain above the limit.</p>
          )}
          <Button type="button" size="sm" onClick={() => applyRecommendation(rec)} data-testid="setup-retirement-apply">
            Apply to paychecks from {shortDate(rec.effectiveFrom)}
          </Button>
        </div>
      ))}

      {shown.map((s) => {
        const company = s.companyId ? companyById.get(s.companyId) ?? null : null;
        return (
          <RetirementSource
            key={s.key}
            source={s}
            year={year}
            company={company}
            paycheck={staged.paychecks[s.key] ?? resolveSetupPaycheck(s, year, undefined, setupEmployerFsa(s, company, s.effectiveDate))}
            yearRow={retirement?.bySource[s.key] ?? null}
            fundingNotes={staged.streams.find((stream) => stream.id === staged.streamIdBySource[s.key])?.notes}
            adjustment={draft.deferralAdjustments.find((a) => a.sourceKey === s.key) ?? null}
            onSource={(patch) => onChange(updateSetupSource(draft, s.key, patch))}
            onStartChange={() => onChange(setSetupSourceAction(draft, s.key, "modify"))}
            onRemoveAdjustment={() => onChange(removeSetupDeferralAdjustment(draft, s.key))}
          />
        );
      })}
    </>
  );
}

function LimitBlock({ title, hint, bucket }: { title: string; hint: string; bucket: RetirementLimitBucket }) {
  const known = Number.isFinite(bucket.limit);
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      <div className="mt-1 divide-y divide-border">
        <PreviewRow label="Projected for the year" value={setupMoney(bucket.projected)} />
        <PreviewRow label="Yearly limit" value={known ? setupMoney(bucket.limit) : "Not published yet"} />
        {known && <PreviewRow label="Room left" value={setupMoney(bucket.remaining)} strong />}
      </div>
      {bucket.excess > 0 && (
        <p className="mt-2 flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive" data-testid="setup-retirement-excess">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>{setupMoney(bucket.excess)} above the limit. Your elections are not reduced, and an employer may not stop them for you. The excess is taxable.</span>
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function RetirementSource({ source, year, company, paycheck, yearRow, fundingNotes, adjustment, onSource, onStartChange, onRemoveAdjustment }: {
  source: SetupSource;
  year: number;
  company: SetupCompany | null;
  paycheck: SetupPaycheckPreview;
  yearRow: SetupRetirementSourceYear | null;
  fundingNotes?: string | null;
  adjustment: { effectiveDate: string; perPaycheck: number } | null;
  onSource: (patch: Partial<SetupSource> | ((s: SetupSource) => SetupSource)) => void;
  onStartChange: () => void;
  onRemoveAdjustment: () => void;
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
  const editable = source.action === "modify" || source.action === "new";
  const percentMode = source.retirementPercent != null;
  const kinds = paycheck.retirementKinds ?? {};
  const kindKeys = RETIREMENT_KINDS.filter((k) => kinds[k] != null);
  const classified = kindKeys.reduce((s, k) => s + (Number(kinds[k]) || 0), 0);
  const unclassified = Math.max(0, Math.round((paycheck.retirement - classified) * 100) / 100);
  const unused = RETIREMENT_KINDS.filter((k) => kinds[k] == null);

  const formula = isW2 ? paycheckFormulaForCompany(company as any) : null;
  const matchEstimate = formula ? estimatePaycheckEmployerMatch(formula, paycheck.gross, paycheck.retirement) : null;

  // The paycheck once an accepted contribution change starts. Same calculation as page 2.
  const after = useMemo(
    () => (adjustment ? resolveSetupPaycheck(withSetupRetirementTotal(source, adjustment.perPaycheck), year, undefined, setupEmployerFsa(source, company, adjustment.effectiveDate)) : null),
    [adjustment, source, year, company],
  );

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
  const employerFunding = funding.er;
  const employerFundingHint = employerFunding === "deducted"
    ? `Deducted from your ${isW2 ? "paycheck" : "payment"} before deposit, using the existing funding method.`
    : employerFunding === "after"
      ? "Funded separately after deposit, using the existing funding method. It does not reduce the deposit itself."
      : "Paid in addition to your income, using the existing funding method. It does not reduce your deposit.";
  const who = isW2 ? (source.taxpayer === "spouse" ? " · Spouse" : " · You") : "";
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
          <MoneyField label={isW2 ? "Plan allocation each paycheck" : "Plan allocation each period"} value={amount} onChange={(v) => onSource((s) => setSetupRetirementKindAmount(s, kind, v))} />
        ) : (
          <Field label={isW2 ? "Plan allocation each paycheck" : "Plan allocation each period"}><p className="flex h-10 items-center text-sm font-medium text-card-foreground">{money2(amount)}</p></Field>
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
    <div className="[&>div>button]:flex-wrap [&>div>button>span:last-child]:w-full sm:[&>div>button>span:last-child]:w-auto [&>div>button>span:last-child]:justify-between [&>div>button>span:last-child>span]:whitespace-pre-line">
      <SourceSection
        testId={`setup-retirement-${source.key}`}
        title={source.companyName}
        subtitle={`${SETUP_INCOME_TYPE_LABEL[source.incomeType] ?? "Income"}${who}`}
        summary={`${money2(paycheck.retirement)} / ${isW2 ? "paycheck" : "period"}${yearRow ? `\n${setupMoney(yearRow.employee)} employee / year · ${setupMoney(yearRow.employer)} employer / year` : ""}`}
        defaultOpen={false}
        compact
      >
        {!editable && (
          <>
            <p className="text-xs text-muted-foreground">These contributions follow Page 2 and the existing company settings. Choose Change to edit the draft.</p>
            <p className="text-xs text-muted-foreground">{employerFundingHint}</p>
            <Button type="button" variant="outline" size="sm" onClick={onStartChange} data-testid="setup-retirement-start-change">Change for {year}</Button>
          </>
        )}

        {editable && (
          <>
            <p className="text-xs text-muted-foreground">Shared with Page 2; changes update the same draft.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {showEmployee && <MoneyField
                label={`Your contribution each ${isW2 ? "paycheck" : "period"}`}
                testId="setup-retirement-amount"
                value={paycheck.retirement}
                onChange={(v) => onSource((s) => setSetupRetirementAmount(percentMode ? setSetupRetirementPercent(s, null, year) : s, v))}
                hint={percentMode ? `Currently ${source.retirementPercent}% of gross pay. Editing this amount switches to dollars; change the percentage in Advanced settings.` : kindKeys.length > 1 ? "Changing the amount keeps each plan's share." : undefined}
              />}
              {showEmployer && <MoneyField
                label={isW2 ? "Employer contribution each paycheck" : "Employer (business) contribution each period"}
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
                <div className="self-end pb-2.5 text-xs text-muted-foreground">
                  The match formula is set in <Link to={settingsLink("employer-match", company.id)} className="text-primary underline-offset-2 hover:underline">Settings</Link>.
                </div>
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
                  <Field label="Percent of gross pay" hint={`${money2(paycheck.retirement)} on ${money2(paycheck.gross)} gross pay. It follows the pay set on the previous page.`}>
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

            {adjustment && after && (
              <div className="space-y-2 rounded-lg border border-primary/20 bg-primary/5 p-3" data-testid="setup-retirement-adjustment">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-sm text-card-foreground">
                    From {shortDate(adjustment.effectiveDate)}, your contribution becomes {money2(adjustment.perPaycheck)} each paycheck. Earlier paychecks keep {money2(paycheck.retirement)}.
                  </p>
                  <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={onRemoveAdjustment}>Undo</Button>
                </div>
              </div>
            )}
          </>
        )}
        <div className="rounded-lg border border-border p-3" data-testid="setup-retirement-annual-preview">
          <p className="text-xs font-medium text-muted-foreground">All of {year}</p>
          {yearRow ? (
            <div className="mt-1 divide-y divide-border">
              <PreviewRow label="Employee contributions" value={setupMoney(yearRow.employee)} strong />
              <PreviewRow label={isW2 ? "Employer contributions" : "Employer / business contributions"} value={setupMoney(yearRow.employer)} strong />
            </div>
          ) : <p className="mt-2 text-xs text-muted-foreground">Year totals appear once the pay on Page 2 is complete.</p>}
        </div>
      </SourceSection>
    </div>
  );
}
