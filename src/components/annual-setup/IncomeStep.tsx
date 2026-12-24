/**
 * Annual Financial Setup, page 2: the paychecks and business income planned
 * for each continuing or new source. Edits go to the draft only; the preview
 * stages the draft over copies of the saved schedules and prices it with the
 * Planner's own generator and the shared annual preview.
 */
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { DateField } from "@/components/DateField";
import type { PreviewAmounts } from "@/lib/annualFinancialPreview";
import {
  applyRepresentativePaycheck, representativePaycheckCandidates, resolveSetupPaycheck, SETUP_BENEFIT_FIELDS, setupBenefitLabel,
  setupEmployerFsa, type AnnualSetupDraft, type SetupBenefitField, type SetupCompany, type SetupIssue,
  type SetupPaycheckPreview, type SetupSource,
} from "@/lib/annualSetup";
import {
  addSetupBenefitChange, addSetupDeductionField, endSetupDeduction, hideSetupDeductionField, removeSetupBenefitChange, resolveSetupDeductionFields, setSetupFsa,
  setSetupMethod, setSetupSourceAction, updateSetupBenefitChange, updateSetupSource,
} from "@/lib/annualSetupEdits";
import { companyForTaxYear } from "@/lib/companyYearElections";
import { FSA_KINDS, FSA_LABELS, type FsaKind } from "@/lib/fsaDeductions";
import type { PaycheckPlanMethod } from "@/lib/paycheckPlanMethods";
import type { W4FilingStatus } from "@/lib/federalWithholdingEstimate";
import {
  Field, MoneyField, PreviewRow, SETUP_FREQUENCIES, SETUP_INCOME_TYPE_LABEL, setupFrequencyLabel, setupMoney, SetupSubsection, SourceSection,
} from "./SetupFields";
import { RetirementInputs } from "./RetirementInputs";
import { useStagedSetupYear } from "./useStagedSetupYear";

const money2 = (v: number) => setupMoney(v, 2);
const shortDate = (iso: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "no date yet";

const METHODS: Array<{ value: PaycheckPlanMethod; label: string }> = [
  { value: "previous_paycheck", label: "Copy a previous paycheck" },
  { value: "annual_compensation", label: "Annual pay" },
  { value: "gross_per_paycheck", label: "Pay each paycheck" },
];

interface Props {
  draft: AnnualSetupDraft;
  companies: ReadonlyArray<SetupCompany>;
  onChange: (next: AnnualSetupDraft) => void;
}

export function IncomeStep({ draft, companies, onChange }: Props) {
  const year = draft.targetYear;
  const companyById = useMemo(() => new Map(companies.map((c) => [c.id, c] as const)), [companies]);
  // Staged copy of the plan (saved schedules are never changed) and its year, priced once.
  const { staged, yearFor, incomeEntries } = useStagedSetupYear(draft, companies);
  // Arriving from a W-4 recommendation on page 5 (withholding) or an Edit link on page 3 (benefits and deductions).
  const [params] = useSearchParams();
  const focusKey = params.get("source");
  const focusSection = params.get("section") === "deductions" ? "deductions" : "withholding";
  useEffect(() => {
    if (!focusKey) return;
    document.querySelector(`[data-testid="setup-income-${focusKey}"]`)?.scrollIntoView?.({ block: "start" });
  }, [focusKey]);

  const shown = draft.sources.filter((s) => s.action !== "none" && s.action !== "delete");
  if (shown.length === 0) {
    return <p className="glass-card rounded-xl p-4 text-sm text-muted-foreground">No recurring pay is planned for {year} yet. Go back to add an income source.</p>;
  }

  const general = staged.issues.filter((i) => !i.sourceKey);
  return (
    <>
      {general.map((i) => <IssueLine key={i.message} issue={i} />)}
      {shown.map((s) => (
        <SourceEditor
          key={s.key}
          source={s}
          draft={draft}
          company={s.companyId ? companyById.get(s.companyId) ?? null : null}
          issues={staged.issues.filter((i) => i.sourceKey === s.key)}
          yearTotals={yearFor(s)}
          stagedPaycheck={staged.paychecks[s.key] ?? null}
          incomeEntries={incomeEntries}
          focused={s.key === focusKey}
          focusSection={focusSection}
          fundingNotes={staged.streams.find((stream) => stream.id === staged.streamIdBySource[s.key])?.notes}
          onSource={(patch) => onChange(updateSetupSource(draft, s.key, patch))}
          onStartChange={() => onChange(setSetupSourceAction(draft, s.key, "modify"))}
        />
      ))}
    </>
  );
}

function IssueLine({ issue }: { issue: SetupIssue }) {
  return (
    <div className={`flex gap-2 rounded-lg border p-3 text-sm ${issue.level === "blocking" ? "border-destructive/30 bg-destructive/5 text-destructive" : "border-border bg-muted/40 text-muted-foreground"}`}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <p>{issue.message}</p>
    </div>
  );
}

function SourceEditor({ source, draft, company, issues, yearTotals, stagedPaycheck, incomeEntries, focused, focusSection, fundingNotes, onSource, onStartChange }: {
  source: SetupSource;
  draft: AnnualSetupDraft;
  company: SetupCompany | null;
  issues: SetupIssue[];
  yearTotals: PreviewAmounts | null;
  /** The first paycheck of the staged plan: the same figures the year preview is priced from. */
  stagedPaycheck: SetupPaycheckPreview | null;
  incomeEntries: any[];
  /** Opened from a W-4 recommendation: the section and its withholding start open. */
  focused?: boolean;
  /** Which group opens with it. */
  focusSection?: "withholding" | "deductions";
  /** Notes of the staged schedule: its saved retirement funding methods. */
  fundingNotes?: string | null;
  onSource: (patch: Partial<SetupSource> | ((s: SetupSource) => SetupSource)) => void;
  onStartChange: () => void;
}) {
  const year = draft.targetYear;
  const isW2 = source.incomeType === "w2";
  const amountLabel = isW2 ? "Gross pay" : source.incomeType === "1099" ? "Revenue" : source.incomeType === "k1" ? "Taxable income" : "Income";
  const editable = source.action === "modify" || source.action === "new";
  const f = source.fields;

  // FSA a kind not set here follows the employer's own dated settings.
  const fsaDefaults = useMemo(() => setupEmployerFsa(source, company, source.effectiveDate) ?? null, [source.incomeType, company, source.effectiveDate]);
  // One calculation for the paycheck and the year: the staged plan's own paycheck, whatever fields are shown.
  const paycheck = useMemo(
    () => stagedPaycheck ?? resolveSetupPaycheck(source, year, undefined, fsaDefaults ?? undefined),
    [stagedPaycheck, source, year, fsaDefaults],
  );
  const candidates = useMemo(
    () => (isW2 && editable
      ? representativePaycheckCandidates(incomeEntries, source, year, { companyNames: [company?.name, company?.nickname] })
      : []),
    [isW2, editable, incomeEntries, source.companyId, source.companyName, source.representativeEntryId, company?.name, company?.nickname, year],
  );
  const [copyNotes, setCopyNotes] = useState<string[]>([]);

  const setField = (patch: Partial<SetupSource["fields"]>) => onSource((s) => ({ ...s, fields: { ...s.fields, ...patch } }));
  const status =
    source.action === "end" ? `Ends ${shortDate(source.effectiveDate)}`
      : source.action === "modify" ? `Changing ${shortDate(source.effectiveDate)}`
        : source.action === "new" ? `New · starts ${shortDate(source.effectiveDate)}`
          : source.streamId && source.effectiveDate > `${year}-01-01` ? `Continues unchanged · from ${shortDate(source.effectiveDate)}`
            : "Continues unchanged";
  const summary = source.action === "end" ? undefined : (
    <span className="flex flex-col items-end gap-0.5">
      <span className="flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="text-base font-semibold leading-tight text-card-foreground sm:text-lg">{money2(paycheck.gross)}</span>
        <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{amountLabel}</span>
      </span>
      <span className="text-xs font-normal text-muted-foreground">{setupFrequencyLabel(source.payFrequency)}</span>
    </span>
  );

  // Deductions follow the employer's saved field settings; unused ones stay out of the way until added. Presentation only.
  const [editing, setEditing] = useState<SetupBenefitField[]>([]);
  const fields = useMemo(
    () => resolveSetupDeductionFields({
      source, company, newCompanyType: draft.newCompanies.find((c) => c.id === source.companyId)?.companyType ?? null,
      employerFsa: fsaDefaults, editing,
    }),
    [source, company, draft.newCompanies, fsaDefaults, editing],
  );
  const show = { state: fields.showState, reserve: true };
  const fieldShown = fields.shown;
  const benefitAmount = fields.amount;
  /** A field being typed in stays open while its amount is cleared. */
  const keep = (b: SetupBenefitField) => setEditing((prev) => (prev.includes(b) ? prev : [...prev, b]));

  // Amounts kept in the plan although this company's field preferences hide them.
  const hidden: string[] = [];
  if (editable) {
    if (isW2 && !show.state && f.state.amount > 0) hidden.push(`State withholding ${money2(f.state.amount)}`);
    if (isW2) for (const b of fields.hiddenWithAmount) hidden.push(`${setupBenefitLabel(b)} ${money2(benefitAmount(b))}`);
  }
  const addable = fields.addable;
  const dvShown = fieldShown("dental") || fieldShown("vision");
  const shownDeductions = SETUP_BENEFIT_FIELDS.filter((b) => fieldShown(b));
  const deductionTotal = shownDeductions.filter((b) => b !== "employerDb").reduce((sum, b) => sum + benefitAmount(b), 0);
  const isBusiness = source.incomeType === "1099" || source.incomeType === "k1";
  // The one place recurring retirement contributions are entered; page 3 reads the same draft fields.
  const retirementInputs = (
    <RetirementInputs source={source} year={year} company={company} paycheck={paycheck} fundingNotes={fundingNotes} onSource={onSource} />
  );
  const retirementSummary = `Retirement ${money2(paycheck.retirement)}${paycheck.employerRetirement > 0 ? ` + ${money2(paycheck.employerRetirement)} employer` : ""}`;

  /** Under one deduction: end it from a date (default January 1), or hide a field added here. Hiding keeps the amount. */
  const actions = (b: SetupBenefitField) => {
    const ended = (source.benefitChanges ?? []).some((c) => c.field === b && !(c.amount > 0));
    const canEnd = benefitAmount(b) > 0 && !ended;
    const canHide = (source.shownDeductions ?? []).includes(b) && !(fields.enabled(b) && benefitAmount(b) > 0);
    if (!canEnd && !canHide) return null;
    return (
      <div className="flex flex-wrap gap-x-3 text-xs">
        {canEnd && (
          <button type="button" className="text-primary underline-offset-2 hover:underline" data-testid={`setup-deduction-end-${b}`} onClick={() => onSource((s) => endSetupDeduction(s, b, year))}>
            End from {shortDate(`${year}-01-01`)}
          </button>
        )}
        {canHide && (
          <button type="button" className="text-muted-foreground underline-offset-2 hover:underline" onClick={() => onSource((s) => hideSetupDeductionField(s, b))}>
            Hide field (keeps the amount)
          </button>
        )}
      </div>
    );
  };

  return (
    <SourceSection
      testId={`setup-income-${source.key}`}
      title={source.companyName}
      subtitle={`${SETUP_INCOME_TYPE_LABEL[source.incomeType] ?? "Income"}${isW2 ? (source.taxpayer === "spouse" ? " · Spouse" : " · You") : ""}`}
      summary={summary}
      defaultOpen={focused}
      compact
    >
      <p className="text-xs text-muted-foreground" data-testid={`setup-income-status-${source.key}`}>{status}</p>
      {issues.map((i) => <IssueLine key={i.message} issue={i} />)}

      {source.action === "end" && (
        <p className="text-sm text-muted-foreground">
          The last paycheck planned from {source.companyName || "this income"} is on or before {shortDate(source.effectiveDate)}. Change this on the previous page.
        </p>
      )}

      {source.action === "unchanged" && (
        <>
          <div className="divide-y divide-border">
            <PreviewRow label="Pay schedule" value={setupFrequencyLabel(source.payFrequency)} />
            <PreviewRow label={`${amountLabel} each ${isW2 ? "paycheck" : "period"}`} value={money2(paycheck.gross)} />
            {isW2 && <PreviewRow label="Federal withholding each paycheck" value={money2(paycheck.federal)} />}
            {isW2 && <PreviewRow label="Your retirement contribution each paycheck" value={money2(paycheck.retirement)} />}
            {isW2 && <PreviewRow label="Employer retirement contribution each paycheck" value={money2(paycheck.employerRetirement)} />}
            {isW2 && paycheck.pension > 0 && <PreviewRow label={`Mandatory retirement / pension each paycheck (${paycheck.pensionPreTax > 0 ? "pre-tax" : "post-tax"})`} value={money2(paycheck.pension)} />}
            {isW2 && <PreviewRow label="Expected deposit each paycheck" value={money2(paycheck.net)} />}
            {!isW2 && <PreviewRow label="Planned expenses each period" value={money2(f.expensePerPeriod)} />}
            {!isW2 && <PreviewRow label="Tax reserve each period" value={money2(f.taxReserve)} />}
          </div>
          <Button type="button" variant="outline" size="sm" onClick={onStartChange} data-testid="setup-income-start-change">
            Change for {year}
          </Button>
        </>
      )}

      {editable && (
        <>
          <SetupSubsection
            testId="setup-section-paycheck"
            title={isW2 ? "Paycheck details" : "Payment details"}
            summary={`${money2(paycheck.gross)} · ${setupFrequencyLabel(source.payFrequency)} · from ${shortDate(source.effectiveDate)}`}
          >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={source.action === "new" ? "First pay date" : "Change starts on"}>
              <DateField value={source.effectiveDate} defaultMonth={`${year}-01-01`} onChange={(v) => onSource({ effectiveDate: v })} />
            </Field>
            <Field label={isW2 ? "Pay schedule" : "How often it is paid"}>
              <Select value={source.payFrequency} onValueChange={(v) => onSource({ payFrequency: v, customIntervalDays: v === "custom" ? source.customIntervalDays || 14 : null })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{SETUP_FREQUENCIES.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            {source.payFrequency === "custom" && (
              <Field label="Days between payments">
                <Input type="number" min={1} value={source.customIntervalDays ?? 14} onChange={(e) => onSource({ customIntervalDays: Math.max(1, Math.round(Number(e.target.value)) || 14) })} />
              </Field>
            )}
          </div>

          {isW2 && (
            <>
              <RadioGroup
                aria-label="How to set up this paycheck" value={source.method}
                onValueChange={(v) => { setCopyNotes([]); onSource((s) => setSetupMethod(s, v as PaycheckPlanMethod, year)); }}
                className="flex flex-wrap gap-x-5 gap-y-2"
              >
                {METHODS.map((m) => (
                  <div key={m.value} className="flex items-center gap-2">
                    <RadioGroupItem value={m.value} id={`${source.key}-${m.value}`} />
                    <Label htmlFor={`${source.key}-${m.value}`} className="cursor-pointer text-sm font-normal text-card-foreground">{m.label}</Label>
                  </div>
                ))}
              </RadioGroup>

              <div className="grid gap-3 sm:grid-cols-2">
                {source.method === "previous_paycheck" && (
                  <Field
                    label="Paycheck to copy"
                    className="sm:col-span-2"
                    hint={candidates.length === 0 ? "No recorded paychecks from this employer yet." : copyNotes.length ? copyNotes.join(" ") : "Fills in the amounts recorded on that paycheck."}
                  >
                    <Select
                      value={source.representativeEntryId ?? ""}
                      disabled={candidates.length === 0}
                      onValueChange={(id) => {
                        const pick = candidates.find((c) => c.entry.id === id);
                        if (!pick) return;
                        // The Step 4(c) election in force in the paycheck's own year is the additional part of its federal amount.
                        const paidYear = Number(String(pick.entry.income_date).slice(0, 4));
                        const recordedStep4c = company && paidYear ? Number(companyForTaxYear(company, paidYear).currentExtraW4Withholding) || 0 : null;
                        const applied = applyRepresentativePaycheck(source, pick.entry, candidates.map((c) => c.entry), recordedStep4c);
                        if (!applied) return;
                        setCopyNotes([...(pick.reason ? [pick.reason] : []), ...applied.notes]);
                        onSource(() => applied.source);
                      }}
                    >
                      <SelectTrigger><SelectValue placeholder="Choose a paycheck" /></SelectTrigger>
                      <SelectContent>
                        {candidates.map((c) => (
                          <SelectItem key={c.entry.id} value={c.entry.id}>{shortDate(c.entry.income_date)} · {money2(Number(c.entry.paycheck_amount) || 0)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                )}
                {source.method === "annual_compensation" ? (
                  <MoneyField
                    label={`Gross pay for ${year}`}
                    testId="setup-annual-compensation"
                    value={source.annualCompensation}
                    onChange={(v) => onSource({ annualCompensation: v, grossProvenance: "entered" })}
                    hint={paycheck.payDatesInYear ? `${money2(paycheck.gross)} each paycheck over ${paycheck.payDatesInYear} pay dates.` : undefined}
                  />
                ) : (
                  <MoneyField
                    label="Gross pay each paycheck"
                    testId="setup-gross-per-paycheck"
                    value={source.grossPerPaycheck}
                    onChange={(v) => onSource({ grossPerPaycheck: v, grossProvenance: "entered" })}
                  />
                )}
              </div>

            </>
          )}
          {!isW2 && (
            <div className="grid gap-3 sm:grid-cols-2">
              <MoneyField
                label={source.incomeType === "k1" ? "Taxable income each period" : "Income each period"}
                testId="setup-gross-per-paycheck"
                value={source.grossPerPaycheck}
                onChange={(v) => onSource({ grossPerPaycheck: v, method: "gross_per_paycheck", grossProvenance: "entered" })}
              />
              {(source.incomeType === "1099" || source.incomeType === "k1") && (
                <MoneyField label="Business expenses each period" value={f.expensePerPeriod} onChange={(v) => setField({ expensePerPeriod: v })} />
              )}
              {show.reserve && (
                <MoneyField label="Set aside for tax each period" value={f.taxReserve} onChange={(v) => setField({ taxReserve: v })} />
              )}
              {source.incomeType === "k1" && (
                <MoneyField label="Cash distributed each period" value={f.distributionPerPeriod} onChange={(v) => setField({ distributionPerPeriod: v })} hint="For available cash only. Empty = same as taxable income." />
              )}
            </div>
          )}
          </SetupSubsection>

          {isW2 && (
            <>
              <SetupSubsection
                testId="setup-section-withholding" title="Withholding" defaultOpen={focused && focusSection !== "deductions"}
                summary={`Federal ${money2(paycheck.federal)}${paycheck.federalAdditional > 0 ? ` (incl. ${money2(paycheck.federalAdditional)} additional)` : ""} · Social Security ${money2(paycheck.socialSecurity)} · Medicare ${money2(paycheck.medicare)}${paycheck.state > 0 ? ` · State ${money2(paycheck.state)}` : ""}`}
              >
                <div className="grid gap-3 sm:grid-cols-3" data-testid="setup-federal-fields">
                  <div className="space-y-1">
                    <MoneyField
                      label="Normal federal withholding" testId="setup-federal-withholding"
                      value={f.federal.mode === "auto" ? paycheck.federalNormal : f.federal.amount}
                      onChange={(v) => setField({ federal: { mode: "entered", amount: v } })}
                    />
                    <ModeLine
                      testId="setup-federal-mode"
                      text={f.federal.mode === "auto" ? (paycheck.federalEstimateMissing ? "No estimate available; last known amount." : "Estimated from Form W-4.") : f.federal.mode === "copied" ? "From your recorded paycheck, before Step 4(c)." : "Entered amount."}
                      action={f.federal.mode === "auto" ? "Enter the amount" : "Estimate from Form W-4"}
                      onAction={() => setField({ federal: f.federal.mode === "auto" ? { mode: "entered", amount: paycheck.federalNormal } : { mode: "auto", amount: f.federal.amount } })}
                    />
                  </div>
                  <MoneyField
                    label="Additional W-4 withholding" testId="setup-federal-additional" value={source.step4cExtra}
                    onChange={(v) => onSource({ step4cExtra: v })} hint="Form W-4 Step 4(c). Blank counts as $0."
                  />
                  <Field label="Total federal withholding" hint="Normal plus additional.">
                    <div className="flex h-10 items-center rounded-md border border-border bg-muted/40 px-3 text-sm font-medium text-card-foreground" data-testid="setup-federal-total">
                      {money2(paycheck.federal)}
                    </div>
                  </Field>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <MoneyField
                      label="Social Security" testId="setup-social-security" value={paycheck.socialSecurity}
                      onChange={(v) => setField({ socialSecurity: { mode: "entered", amount: v } })}
                    />
                    <ModeLine
                      testId="setup-social-security-mode"
                      text={paycheck.socialSecurityFixed ? "Kept at this amount every paycheck." : "Calculated; stops at the yearly limit."}
                      action={paycheck.socialSecurityFixed ? "Calculate automatically" : undefined}
                      onAction={() => setField({ socialSecurity: { mode: "auto", amount: 0 } })}
                    />
                  </div>
                  <div className="space-y-1">
                    <MoneyField
                      label="Medicare" testId="setup-medicare" value={paycheck.medicare}
                      onChange={(v) => setField({ medicare: { mode: "entered", amount: v } })}
                    />
                    <ModeLine
                      testId="setup-medicare-mode"
                      text={paycheck.medicareFixed ? "Kept at this amount every paycheck." : "Calculated automatically."}
                      action={paycheck.medicareFixed ? "Calculate automatically" : undefined}
                      onAction={() => setField({ medicare: { mode: "auto", amount: 0 } })}
                    />
                  </div>
                  {show.state && (
                    <MoneyField label="State withholding" value={f.state.amount} onChange={(v) => setField({ state: { mode: "entered", amount: v } })} />
                  )}
                </div>
                {f.federal.mode === "auto" && (
                  <div className="grid gap-3 sm:grid-cols-2" data-testid="setup-w4-fields">
                    <Field label="Form W-4 filing status">
                      <Select value={source.w4.filingStatus} onValueChange={(v) => onSource((s) => ({ ...s, w4: { ...s.w4, filingStatus: v as W4FilingStatus } }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="single">Single or married filing separately</SelectItem>
                          <SelectItem value="married_filing_jointly">Married filing jointly</SelectItem>
                          <SelectItem value="head_of_household">Head of household</SelectItem>
                        </SelectContent>
                      </Select>
                    </Field>
                    <div className="flex items-center gap-2 self-end pb-2.5">
                      <Checkbox id={`${source.key}-step2`} checked={source.w4.step2Checked} onCheckedChange={(c) => onSource((s) => ({ ...s, w4: { ...s.w4, step2Checked: c === true } }))} />
                      <Label htmlFor={`${source.key}-step2`} className="text-sm font-normal">Step 2 box checked (two jobs or a working spouse)</Label>
                    </div>
                    <MoneyField label="Step 3: credits for dependents (yearly)" value={source.w4.step3Credits} onChange={(v) => onSource((s) => ({ ...s, w4: { ...s.w4, step3Credits: v } }))} />
                    <MoneyField label="Step 4(a): other income (yearly)" value={source.w4.step4aOtherIncome} onChange={(v) => onSource((s) => ({ ...s, w4: { ...s.w4, step4aOtherIncome: v } }))} />
                    <MoneyField label="Step 4(b): deductions (yearly)" value={source.w4.step4bDeductions} onChange={(v) => onSource((s) => ({ ...s, w4: { ...s.w4, step4bDeductions: v } }))} />
                  </div>
                )}
                <p className="text-xs text-muted-foreground" data-testid="setup-withholding-note">
                  A Form W-4 estimate looks only at this employer's pay, not your household's combined income. Coordinated W-4 recommendations come later in your financial plan.
                </p>
              </SetupSubsection>

              <SetupSubsection
                testId="setup-section-deductions" title="Benefits and deductions each paycheck" defaultOpen={focused && focusSection === "deductions"}
                summary={`${retirementSummary}${shownDeductions.length ? ` · ${shownDeductions.length} other · ${money2(deductionTotal)}` : ""}`}
              >
                {retirementInputs}
                {(fieldShown("pension") || fieldShown("employerDb")) && (
                  <div className="grid gap-3 sm:grid-cols-2" data-testid="setup-mandatory-retirement">
                    {fieldShown("pension") && (
                      <div className="space-y-2">
                        <MoneyField
                          label="Mandatory employee retirement / pension contribution" testId="setup-mandatory-pension" value={f.pension}
                          onChange={(v) => { keep("pension"); setField({ pension: v }); }}
                          hint={source.pensionPretax
                            ? "Lowers federal taxable wages, not Social Security or Medicare wages. Separate from 401(k) limits."
                            : "Lowers your deposit, not your taxable wages. Separate from 401(k) limits."}
                        />
                        <Select value={source.pensionPretax ? "pretax" : "posttax"} onValueChange={(v) => onSource({ pensionPretax: v === "pretax", pensionPretaxChosen: true })}>
                          <SelectTrigger className="h-9 text-xs" aria-label="Mandatory contribution tax treatment" data-testid="setup-mandatory-pension-tax"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="pretax">Pre-tax</SelectItem>
                            <SelectItem value="posttax">Post-tax</SelectItem>
                          </SelectContent>
                        </Select>
                        {actions("pension")}
                      </div>
                    )}
                    {fieldShown("employerDb") && (
                      <div className="space-y-2">
                        <MoneyField
                          label="Employer pension funding" testId="setup-employer-db-pension" value={f.employerDb}
                          onChange={(v) => { keep("employerDb"); setField({ employerDb: v }); }}
                          hint="For your records; not deducted from your pay."
                        />
                        {actions("employerDb")}
                      </div>
                    )}
                  </div>
                )}
                {shownDeductions.some((b) => b !== "pension" && b !== "employerDb") && (
                  <p className="text-xs font-medium text-muted-foreground">Other benefits and deductions</p>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  {fieldShown("healthcare") && (
                    <div className="space-y-2">
                      <MoneyField label="Healthcare premium" testId="setup-healthcare" value={f.healthcare} onChange={(v) => { keep("healthcare"); setField({ healthcare: v }); }} />
                      <div className="flex items-center gap-2">
                        <Switch id={`${source.key}-hc-pretax`} checked={source.healthcarePretax} onCheckedChange={(c) => onSource({ healthcarePretax: c })} />
                        <Label htmlFor={`${source.key}-hc-pretax`} className="text-xs font-normal text-muted-foreground">Taken before tax</Label>
                      </div>
                      {actions("healthcare")}
                    </div>
                  )}
                  {fieldShown("hsa") && (
                    <div className="space-y-2">
                      <MoneyField label="HSA contribution" value={f.hsa} onChange={(v) => { keep("hsa"); setField({ hsa: v }); }} />
                      {actions("hsa")}
                    </div>
                  )}
                  {fieldShown("dental") && (
                    <div className="space-y-2">
                      <MoneyField label="Dental" value={f.dental} onChange={(v) => { keep("dental"); setField({ dental: v }); }} />
                      {actions("dental")}
                    </div>
                  )}
                  {fieldShown("vision") && (
                    <div className="space-y-2">
                      <MoneyField label="Vision" value={f.vision} onChange={(v) => { keep("vision"); setField({ vision: v }); }} />
                      {actions("vision")}
                    </div>
                  )}
                  {dvShown && (
                    <div className="flex items-center gap-2 sm:col-span-2">
                      <Switch id={`${source.key}-dv-pretax`} checked={f.dentalVisionPretax} onCheckedChange={(c) => setField({ dentalVisionPretax: c })} />
                      <Label htmlFor={`${source.key}-dv-pretax`} className="text-xs font-normal text-muted-foreground">Dental and vision taken before tax</Label>
                    </div>
                  )}
                  {FSA_KINDS.filter((k: FsaKind) => fieldShown(`fsa_${k}`)).map((k: FsaKind) => {
                    const explicit = source.fsa?.[k] != null;
                    const value = benefitAmount(`fsa_${k}`);
                    return (
                      <div key={k} className="space-y-2">
                        <MoneyField
                          label={FSA_LABELS[k]}
                          value={value}
                          onChange={(v) => { keep(`fsa_${k}`); onSource((s) => setSetupFsa(s, k, v)); }}
                          hint={!explicit && value > 0 ? "From this employer's FSA settings." : undefined}
                        />
                        {actions(`fsa_${k}`)}
                      </div>
                    );
                  })}
                  {fieldShown("otherPreTax") && (
                    <div className="space-y-2">
                      <MoneyField label="Other pre-tax deductions" value={f.otherPreTax} onChange={(v) => { keep("otherPreTax"); setField({ otherPreTax: v }); }} />
                      {actions("otherPreTax")}
                    </div>
                  )}
                  {fieldShown("postTax") && (
                    <div className="space-y-2">
                      <MoneyField label="Post-tax deductions" value={f.postTax} onChange={(v) => { keep("postTax"); setField({ postTax: v }); }} />
                      {actions("postTax")}
                    </div>
                  )}
                </div>
                {addable.length > 0 && (
                  <div className="sm:max-w-xs">
                    <Select value="" onValueChange={(v) => onSource((s) => addSetupDeductionField(s, v as SetupBenefitField))}>
                      <SelectTrigger data-testid="setup-add-deduction" aria-label="Add payroll deduction"><SelectValue placeholder="Add payroll deduction" /></SelectTrigger>
                      <SelectContent>
                        {addable.map((b) => (
                          <SelectItem key={b} value={b}>{setupBenefitLabel(b)}{benefitAmount(b) > 0 ? ` · ${money2(benefitAmount(b))} now` : ""}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </SetupSubsection>

              <SetupSubsection
                testId="setup-section-benefit-changes" title={`Benefit changes during ${year}`}
                summary={(source.benefitChanges ?? []).length ? `${(source.benefitChanges ?? []).length} planned` : "None"}
              >
                <BenefitChanges source={source} year={year} onSource={onSource} />
              </SetupSubsection>
            </>
          )}

          {!isW2 && (isBusiness || paycheck.retirement > 0 || paycheck.employerRetirement > 0) && (
            <SetupSubsection
              testId="setup-section-deductions" title="Benefits and deductions each period" defaultOpen={focused && focusSection === "deductions"}
              summary={retirementSummary}
            >
              {retirementInputs}
            </SetupSubsection>
          )}

          {hidden.length > 0 && (
            <p className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground" data-testid="setup-hidden-amounts">
              Still deducted, but hidden by this company's field settings: {hidden.join(", ")}. Choose it under "Add payroll deduction" to change or end it.
            </p>
          )}

          <div className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
            <div>
              <p className="text-xs font-medium text-muted-foreground">{isW2 ? "One paycheck" : "One period"}</p>
              <div className="mt-1 divide-y divide-border">
                <PreviewRow label={amountLabel} value={money2(paycheck.gross)} />
                {isW2 && <PreviewRow label="Federal withholding" value={money2(paycheck.federal)} />}
                {isW2 && paycheck.state > 0 && <PreviewRow label="State withholding" value={money2(paycheck.state)} />}
                {isW2 && <PreviewRow label="Social Security and Medicare" value={money2(paycheck.socialSecurity + paycheck.medicare)} />}
                {isW2 && <PreviewRow label="Your retirement contribution" value={money2(paycheck.retirement)} />}
                {isW2 && <PreviewRow label="Employer retirement contribution (not deducted)" value={money2(paycheck.employerRetirement)} />}
                {isW2 && <PreviewRow label="Benefits and deductions" value={money2(paycheck.healthcare + paycheck.hsa + paycheck.preTaxTotal + paycheck.postTax + paycheck.pension - paycheck.pensionPreTax)} />}
                {isW2 && paycheck.employerDb > 0 && <PreviewRow label="Employer pension funding (not deducted)" value={money2(paycheck.employerDb)} />}
                {isW2 && <PreviewRow label="Expected deposit" value={money2(paycheck.net)} strong />}
                {!isW2 && <PreviewRow label="Planned expenses" value={money2(f.expensePerPeriod)} />}
                {!isW2 && <PreviewRow label="Set aside for tax" value={money2(f.taxReserve)} />}
              </div>
            </div>
            <div>
              <p className="text-xs font-medium text-muted-foreground">All of {year}</p>
              {yearTotals ? (
                <div className="mt-1 divide-y divide-border">
                  <PreviewRow label={isW2 ? "Paychecks" : "Payments"} value={String(yearTotals.paycheckCount)} />
                  {isW2 ? (
                    <>
                      <PreviewRow label="Gross pay" value={setupMoney(yearTotals.grossCompensation)} />
                      <PreviewRow label="Federal withholding" value={setupMoney(yearTotals.federalWithholding)} />
                      <PreviewRow label="Social Security and Medicare" value={setupMoney(yearTotals.socialSecurity + yearTotals.medicare)} />
                      <PreviewRow label="Your retirement contributions" value={setupMoney(yearTotals.employeeRetirement)} />
                      <PreviewRow label="Employer retirement contributions" value={setupMoney(yearTotals.employerRetirement)} />
                      <PreviewRow label="Expected deposits" value={setupMoney(yearTotals.expectedDeposits)} strong />
                    </>
                  ) : (
                    <>
                      <PreviewRow label={amountLabel} value={setupMoney(yearTotals.businessRevenue + yearTotals.grossCompensation)} />
                      {source.incomeType === "k1" && <PreviewRow label="Cash distributed" value={setupMoney(yearTotals.expectedDeposits)} />}
                      <PreviewRow label="Planned expenses" value={setupMoney(yearTotals.businessExpenses)} />
                      <PreviewRow label="Set aside for tax" value={setupMoney(yearTotals.taxReserves)} />
                      <PreviewRow label="Available cash" value={setupMoney(yearTotals.availableCash)} strong />
                    </>
                  )}
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">Year totals appear once the details above are complete.</p>
              )}
            </div>
          </div>
        </>
      )}
    </SourceSection>
  );
}

/** How an amount is set, with the one action that switches it. */
function ModeLine({ text, action, onAction, testId }: { text: string; action?: string; onAction: () => void; testId: string }) {
  return (
    <p className="text-xs text-muted-foreground" data-testid={testId}>
      {text}{" "}
      {action && <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={onAction}>{action}</button>}
    </p>
  );
}

/** Benefits that begin, change or end on their own dates at this employer. */
function BenefitChanges({ source, year, onSource }: {
  source: SetupSource;
  year: number;
  onSource: (patch: Partial<SetupSource> | ((s: SetupSource) => SetupSource)) => void;
}) {
  const [field, setField] = useState<SetupBenefitField>("hsa");
  const yearStart = `${year}-01-01`;
  const [date, setDate] = useState(yearStart);
  const [amount, setAmount] = useState(0);
  const changes = [...(source.benefitChanges ?? [])].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">Earlier paychecks keep the earlier amount. Enter 0 to end a benefit.</p>
      {changes.map((c) => (
        <div key={c.id} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm" data-testid="setup-benefit-change">
          <span className="flex flex-wrap items-center gap-2 text-card-foreground">
            <span>{setupBenefitLabel(c.field)} {c.amount > 0 ? `becomes ${money2(c.amount)} each paycheck` : "ends"} from</span>
            <span className="w-40">
              <DateField value={c.effectiveDate} defaultMonth={yearStart} onChange={(v) => v && onSource((s) => updateSetupBenefitChange(s, c.id, { effectiveDate: v }))} />
            </span>
          </span>
          <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Remove this change" onClick={() => onSource((s) => removeSetupBenefitChange(s, c.id))}>
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      ))}
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
        <Field label="Benefit">
          <Select value={field} onValueChange={(v) => setField(v as SetupBenefitField)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{SETUP_BENEFIT_FIELDS.map((b) => <SelectItem key={b} value={b}>{setupBenefitLabel(b)}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field label="From">
          <DateField value={date} defaultMonth={`${year}-01-01`} onChange={setDate} />
        </Field>
        <MoneyField label="New amount each paycheck" value={amount} onChange={setAmount} />
        <Button
          type="button" variant="outline" disabled={!date} data-testid="setup-benefit-add"
          onClick={() => { onSource((s) => addSetupBenefitChange(s, { field, effectiveDate: date, amount })); setDate(yearStart); setAmount(0); }}
        >
          <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Add
        </Button>
      </div>
    </div>
  );
}
