/**
 * Annual Financial Setup, page 2: the paychecks and business income planned
 * for each continuing or new source. Edits go to the draft only; the preview
 * stages the draft over copies of the saved schedules and prices it with the
 * Planner's own generator and the shared annual preview.
 */
import { useMemo, useState } from "react";
import { AlertTriangle, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { DateField } from "@/components/DateField";
import { useCompanies } from "@/contexts/CompanyContext";
import { useIncomeEntries } from "@/hooks/useIncome";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
  usePlannerConversions, useProjectedBonuses, useProjectedStreams, useStreamOverrides,
} from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview, emptyPreviewAmounts, type PreviewAmounts } from "@/lib/annualFinancialPreview";
import {
  applyRepresentativePaycheck, k1CashRow, representativePaycheckCandidates, resolveSetupPaycheck, SETUP_BENEFIT_FIELDS, setupBenefitLabel,
  setupEmployerFsa, stageAnnualSetup, type AnnualSetupDraft, type SetupBenefitField, type SetupCompany, type SetupIssue,
  type SetupPaycheckPreview, type SetupSource,
} from "@/lib/annualSetup";
import {
  addSetupBenefitChange, addSetupDeductionField, endSetupDeduction, hideSetupDeductionField, removeSetupBenefitChange, setSetupFsa,
  setSetupMethod, setSetupSourceAction, updateSetupBenefitChange, updateSetupSource,
} from "@/lib/annualSetupEdits";
import { employerMatchFormulaByStream } from "@/lib/employerMatchPaycheck";
import { normalizeFilingType, resolveAdvancedVisibility } from "@/lib/filingTypes";
import { FSA_KINDS, FSA_LABELS, type FsaKind } from "@/lib/fsaDeductions";
import type { PaycheckPlanMethod } from "@/lib/paycheckPlanMethods";
import type { W4FilingStatus } from "@/lib/federalWithholdingEstimate";
import {
  Field, MoneyField, PreviewRow, SETUP_FREQUENCIES, SETUP_INCOME_TYPE_LABEL, setupFrequencyLabel, setupMoney, SourceSection,
} from "./SetupFields";

const money2 = (v: number) => setupMoney(v, 2);
const shortDate = (iso: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "no date yet";

const METHODS: Array<{ value: PaycheckPlanMethod; label: string; detail: string }> = [
  { value: "previous_paycheck", label: "Copy a previous paycheck", detail: "Start from a confirmed paycheck from this employer." },
  { value: "annual_compensation", label: "Annual pay", detail: "Enter pay for the year; it is spread over the year's pay dates." },
  { value: "gross_per_paycheck", label: "Pay each paycheck", detail: "Enter the gross amount of one paycheck." },
];

interface Props {
  draft: AnnualSetupDraft;
  companies: ReadonlyArray<SetupCompany>;
  onChange: (next: AnnualSetupDraft) => void;
}

/** Fields this company's own preferences show. Presentation only: hidden amounts stay in the draft. */
function visibilityFor(source: SetupSource, company: SetupCompany | null, draft: AnnualSetupDraft) {
  const newCompany = draft.newCompanies.find((c) => c.id === source.companyId);
  const fallback = source.incomeType === "w2" ? "w2" : source.incomeType === "k1" ? "k1_partnership" : source.incomeType === "1099" ? "1099_schedule_c" : "other";
  const filingType = normalizeFilingType((company?.companyType as string) ?? newCompany?.companyType ?? fallback);
  const v = resolveAdvancedVisibility(filingType, (company?.advancedFieldVisibility ?? undefined) as any) as Record<string, boolean>;
  return {
    state: !!v.state_withholding,
    healthcare: !!v.healthcare_deduction,
    hsa: !!v.hsa_contribution,
    preTax: !!v.pre_tax_deductions,
    // The tax reserve is a planning input of this setup, not a company field preference.
    reserve: true,
  };
}

export function IncomeStep({ draft, companies, onChange }: Props) {
  const year = draft.targetYear;
  const { closureLookup } = useCompanies();
  const { data: streams } = useProjectedStreams();
  const { data: bonuses } = useProjectedBonuses();
  const { data: overrides } = useStreamOverrides();
  const { data: conversions } = usePlannerConversions();
  const { data: incomeEntries } = useIncomeEntries();

  const companyById = useMemo(() => new Map(companies.map((c) => [c.id, c] as const)), [companies]);

  // Staged copy of the plan (saved schedules are never changed) and its year, priced once.
  const staged = useMemo(() => {
    const lastRecordedDateByStream: Record<string, string | undefined> = {};
    for (const c of conversions ?? []) {
      if (!c.stream_id || c.bonus_event_id || (!c.income_entry_id && !c.transaction_id)) continue;
      if (!lastRecordedDateByStream[c.stream_id] || c.occurrence_date > lastRecordedDateByStream[c.stream_id]!) lastRecordedDateByStream[c.stream_id] = c.occurrence_date;
    }
    return stageAnnualSetup(draft, { streams: streams ?? [], bonuses: bonuses ?? [], companies, lastRecordedDateByStream });
  }, [draft, streams, bonuses, companies, conversions]);

  const yearByStream = useMemo(() => {
    const out = new Map<string, PreviewAmounts>();
    try {
      const sc = staged.companies as any[];
      const paychecks = generateYearScopedProjectedPaychecks(
        staged.streams, staged.bonuses, (incomeEntries ?? []) as any, overrides ?? [], (conversions ?? []) as any, [],
        employerRetirementReducesByStream(staged.streams, sc), closureLookup, employerMatchFormulaByStream(staged.streams, sc),
        fsaConfigsByStream(staged.streams, sc), year, healthcarePretaxByStream(staged.streams, sc), sc,
      );
      const preview = buildAnnualFinancialPreview({
        taxYear: year, filingStatus: (draft.taxProfile.filingStatus || "single") as any, paychecks, streams: staged.streams, companies: sc,
        incomeEntries: (incomeEntries ?? []) as any, conversions: (conversions ?? []) as any,
      });
      const sourceByStream = new Map<string, SetupSource>();
      for (const s of draft.sources) for (const id of staged.streamIdsBySource[s.key] ?? []) sourceByStream.set(id, s);
      for (const raw of preview.paychecks) {
        // K-1: cash follows the distribution; the taxable allocation is untouched.
        const row = k1CashRow(raw, sourceByStream.get(raw.streamId));
        const sum = out.get(row.streamId) ?? emptyPreviewAmounts();
        for (const k of Object.keys(sum) as Array<keyof PreviewAmounts>) sum[k] = Math.round((sum[k] + (Number(row[k]) || 0)) * 100) / 100;
        out.set(row.streamId, sum);
      }
    } catch {
      // The year preview is informational; the per-paycheck figures above it still show.
    }
    return out;
  }, [staged, incomeEntries, overrides, conversions, closureLookup, year, draft.taxProfile.filingStatus]);

  const yearFor = (source: SetupSource): PreviewAmounts | null => {
    const ids = staged.streamIdsBySource[source.key] ?? [];
    let total: PreviewAmounts | null = null;
    for (const id of ids) {
      const row = yearByStream.get(id);
      if (!row) continue;
      total = total ?? emptyPreviewAmounts();
      for (const k of Object.keys(total) as Array<keyof PreviewAmounts>) total[k] = Math.round((total[k] + row[k]) * 100) / 100;
    }
    return total;
  };

  const shown = draft.sources.filter((s) => s.action !== "none");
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
          incomeEntries={(incomeEntries ?? []) as any[]}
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

function SourceEditor({ source, draft, company, issues, yearTotals, stagedPaycheck, incomeEntries, onSource, onStartChange }: {
  source: SetupSource;
  draft: AnnualSetupDraft;
  company: SetupCompany | null;
  issues: SetupIssue[];
  yearTotals: PreviewAmounts | null;
  /** The first paycheck of the staged plan: the same figures the year preview is priced from. */
  stagedPaycheck: SetupPaycheckPreview | null;
  incomeEntries: any[];
  onSource: (patch: Partial<SetupSource> | ((s: SetupSource) => SetupSource)) => void;
  onStartChange: () => void;
}) {
  const year = draft.targetYear;
  const isW2 = source.incomeType === "w2";
  const editable = source.action === "modify" || source.action === "new";
  const show = visibilityFor(source, company, draft);
  const f = source.fields;

  // FSA a kind not set here follows the employer's own dated settings.
  const fsaDefaults = useMemo(() => setupEmployerFsa(source, company, source.effectiveDate) ?? null, [source.incomeType, company, source.effectiveDate]);
  // One calculation for the paycheck and the year: the staged plan's own paycheck, whatever fields are shown.
  const paycheck = useMemo(
    () => stagedPaycheck ?? resolveSetupPaycheck(source, year, undefined, fsaDefaults ?? undefined),
    [stagedPaycheck, source, year, fsaDefaults],
  );
  const candidates = useMemo(
    () => (isW2 && editable ? representativePaycheckCandidates(incomeEntries, source, year) : []),
    [isW2, editable, incomeEntries, source.companyId, source.companyName, year],
  );
  const [copyNotes, setCopyNotes] = useState<string[]>([]);

  const setField = (patch: Partial<SetupSource["fields"]>) => onSource((s) => ({ ...s, fields: { ...s.fields, ...patch } }));
  const status =
    source.action === "end" ? `Ends ${shortDate(source.effectiveDate)}`
      : source.action === "modify" ? `Changing ${shortDate(source.effectiveDate)}`
        : source.action === "new" ? `New · starts ${shortDate(source.effectiveDate)}`
          : "Continues unchanged";
  const summary = source.action === "end" ? undefined : `${setupMoney(paycheck.gross)} · ${setupFrequencyLabel(source.payFrequency)}`;

  // A deduction shows when the company's field preferences show it or it was added here. Presentation only.
  const groupShown = (b: SetupBenefitField) => (b === "healthcare" ? show.healthcare : b === "hsa" ? show.hsa : show.preTax);
  const fieldShown = (b: SetupBenefitField) => groupShown(b) || (source.shownDeductions ?? []).includes(b);
  const benefitAmount = (b: SetupBenefitField): number => {
    if (b.startsWith("fsa_")) {
      const k = b.slice(4) as FsaKind;
      return source.fsa?.[k] != null ? Number(source.fsa[k]) || 0 : fsaDefaults?.[k] ?? 0;
    }
    return Number((f as any)[b]) || 0;
  };

  // Amounts kept in the plan although this company's field preferences hide them.
  const hidden: string[] = [];
  if (editable) {
    if (isW2 && !show.state && f.state.amount > 0) hidden.push(`State withholding ${money2(f.state.amount)}`);
    if (isW2) for (const b of SETUP_BENEFIT_FIELDS) if (!fieldShown(b) && benefitAmount(b) > 0) hidden.push(`${setupBenefitLabel(b)} ${money2(benefitAmount(b))}`);
  }
  const addable = SETUP_BENEFIT_FIELDS.filter((b) => !fieldShown(b));
  const dvShown = fieldShown("dental") || fieldShown("vision");

  /** Under one deduction: end it from a date (default January 1), or hide a field added here. Hiding keeps the amount. */
  const actions = (b: SetupBenefitField) => {
    const ended = (source.benefitChanges ?? []).some((c) => c.field === b && !(c.amount > 0));
    const canEnd = benefitAmount(b) > 0 && !ended;
    const canHide = (source.shownDeductions ?? []).includes(b) && !groupShown(b);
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
      subtitle={`${SETUP_INCOME_TYPE_LABEL[source.incomeType] ?? "Income"}${isW2 ? (source.taxpayer === "spouse" ? " · Spouse" : " · You") : ""} · ${status}`}
      summary={summary}
      defaultOpen={editable}
    >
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
            <PreviewRow label={isW2 ? "Gross pay each paycheck" : "Income each period"} value={money2(paycheck.gross)} />
            {isW2 && <PreviewRow label="Federal withholding each paycheck" value={money2(paycheck.federal)} />}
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
          <div className="grid gap-4 sm:grid-cols-2">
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

          {isW2 ? (
            <>
              <div className="space-y-3">
                <p className="text-xs font-medium text-muted-foreground">How to set up this paycheck</p>
                <RadioGroup value={source.method} onValueChange={(v) => { setCopyNotes([]); onSource((s) => setSetupMethod(s, v as PaycheckPlanMethod, year)); }} className="gap-3">
                  {METHODS.map((m) => (
                    <div key={m.value} className="flex items-start gap-3">
                      <RadioGroupItem value={m.value} id={`${source.key}-${m.value}`} className="mt-0.5" />
                      <Label htmlFor={`${source.key}-${m.value}`} className="cursor-pointer space-y-0.5 font-normal">
                        <span className="block text-sm font-medium text-card-foreground">{m.label}</span>
                        <span className="block text-xs text-muted-foreground">{m.detail}</span>
                      </Label>
                    </div>
                  ))}
                </RadioGroup>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                {source.method === "previous_paycheck" && (
                  <Field
                    label="Paycheck to copy"
                    className="sm:col-span-2"
                    hint={candidates.length === 0 ? "No confirmed paychecks from this employer yet. Choose another way above." : copyNotes.length ? copyNotes.join(" ") : undefined}
                  >
                    <Select
                      value={source.representativeEntryId ?? ""}
                      disabled={candidates.length === 0}
                      onValueChange={(id) => {
                        const pick = candidates.find((c) => c.entry.id === id);
                        if (!pick) return;
                        const applied = applyRepresentativePaycheck(source, pick.entry, candidates.map((c) => c.entry));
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

              <div className="space-y-3">
                <p className="text-xs font-medium text-muted-foreground">Withholding</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Federal income tax">
                    <Select
                      value={f.federal.mode === "auto" ? "auto" : "entered"}
                      onValueChange={(v) => setField({ federal: v === "auto" ? { mode: "auto", amount: f.federal.amount } : { mode: "entered", amount: paycheck.federal } })}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto">Estimate from Form W-4</SelectItem>
                        <SelectItem value="entered">Enter the amount</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                  {f.federal.mode === "auto" ? (
                    <Field label="Estimated each paycheck" hint={paycheck.federalEstimateMissing ? `${paycheck.federalEstimateMissing} The last known amount is used.` : "Calculated from the Form W-4 entries below."}>
                      <p className="flex h-10 items-center text-sm font-medium text-card-foreground">{money2(paycheck.federal)}</p>
                    </Field>
                  ) : (
                    <MoneyField
                      label="Federal withholding each paycheck"
                      value={f.federal.amount}
                      onChange={(v) => setField({ federal: { mode: "entered", amount: v } })}
                      hint={f.federal.mode === "copied" ? "From your saved paycheck." : undefined}
                    />
                  )}
                  {f.federal.mode === "auto" && (
                    <>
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
                      <MoneyField label="Step 4(c): extra each paycheck" value={source.step4cExtra} onChange={(v) => onSource({ step4cExtra: v })} />
                    </>
                  )}
                  {show.state && (
                    <MoneyField label="State withholding each paycheck" value={f.state.amount} onChange={(v) => setField({ state: { mode: "entered", amount: v } })} />
                  )}
                </div>
              </div>

              <div className="space-y-3">
                <p className="text-xs font-medium text-muted-foreground">Benefits and deductions each paycheck</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  {fieldShown("healthcare") && (
                    <div className="space-y-2">
                      <MoneyField label="Health premium" value={f.healthcare} onChange={(v) => setField({ healthcare: v })} />
                      <div className="flex items-center gap-2">
                        <Switch id={`${source.key}-hc-pretax`} checked={source.healthcarePretax} onCheckedChange={(c) => onSource({ healthcarePretax: c })} />
                        <Label htmlFor={`${source.key}-hc-pretax`} className="text-xs font-normal text-muted-foreground">Taken before tax</Label>
                      </div>
                      {actions("healthcare")}
                    </div>
                  )}
                  {fieldShown("hsa") && (
                    <div className="space-y-2">
                      <MoneyField label="HSA contribution" value={f.hsa} onChange={(v) => setField({ hsa: v })} />
                      {actions("hsa")}
                    </div>
                  )}
                  {fieldShown("dental") && (
                    <div className="space-y-2">
                      <MoneyField label="Dental" value={f.dental} onChange={(v) => setField({ dental: v })} />
                      {actions("dental")}
                    </div>
                  )}
                  {fieldShown("vision") && (
                    <div className="space-y-2">
                      <MoneyField label="Vision" value={f.vision} onChange={(v) => setField({ vision: v })} />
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
                          onChange={(v) => onSource((s) => setSetupFsa(s, k, v))}
                          hint={!explicit && value > 0 ? "From this employer's FSA settings." : undefined}
                        />
                        {actions(`fsa_${k}`)}
                      </div>
                    );
                  })}
                  {fieldShown("otherPreTax") && (
                    <div className="space-y-2">
                      <MoneyField label="Other pre-tax deductions" value={f.otherPreTax} onChange={(v) => setField({ otherPreTax: v })} />
                      {actions("otherPreTax")}
                    </div>
                  )}
                  {fieldShown("postTax") && (
                    <div className="space-y-2">
                      <MoneyField label="After-tax deductions" value={f.postTax} onChange={(v) => setField({ postTax: v })} />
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
                {(f.retirement > 0 || f.employerRetirement > 0) && (
                  <p className="text-xs text-muted-foreground">
                    Retirement stays at {money2(f.retirement)} from you and {money2(f.employerRetirement)} from your employer each paycheck. It is reviewed on the next page.
                  </p>
                )}
              </div>

              <BenefitChanges source={source} year={year} onSource={onSource} />
            </>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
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
                <MoneyField label="Set aside for tax each period" value={f.taxReserve} onChange={(v) => setField({ taxReserve: v })} hint="Cash you plan to hold back. It is not a tax payment." />
              )}
              {source.incomeType === "k1" && (
                <MoneyField label="Cash distributed each period" value={f.distributionPerPeriod} onChange={(v) => setField({ distributionPerPeriod: v })} hint="Used for available cash only. Tax is calculated on the taxable income. Leave empty when they are the same." />
              )}
            </div>
          )}

          {hidden.length > 0 && (
            <p className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground" data-testid="setup-hidden-amounts">
              Still deducted in this plan, but hidden by this company's field settings: {hidden.join(", ")}. Hiding a field does not end a deduction. To change or end one, choose it under "Add payroll deduction".
            </p>
          )}

          <div className="grid gap-4 rounded-lg border border-border p-3 sm:grid-cols-2">
            <div>
              <p className="text-xs font-medium text-muted-foreground">{isW2 ? "One paycheck" : "One period"}</p>
              <div className="mt-1 divide-y divide-border">
                <PreviewRow label={isW2 ? "Gross pay" : "Income"} value={money2(paycheck.gross)} />
                {isW2 && <PreviewRow label="Federal withholding" value={money2(paycheck.federal)} />}
                {isW2 && paycheck.state > 0 && <PreviewRow label="State withholding" value={money2(paycheck.state)} />}
                {isW2 && <PreviewRow label="Social Security and Medicare" value={money2(paycheck.socialSecurity + paycheck.medicare)} />}
                {isW2 && <PreviewRow label="Retirement and benefits" value={money2(paycheck.retirement + paycheck.healthcare + paycheck.hsa + paycheck.preTaxTotal + paycheck.postTax)} />}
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
                      <PreviewRow label="Expected deposits" value={setupMoney(yearTotals.expectedDeposits)} strong />
                    </>
                  ) : (
                    <>
                      <PreviewRow label={source.incomeType === "k1" ? "Taxable income" : "Income"} value={setupMoney(yearTotals.businessRevenue + yearTotals.grossCompensation)} />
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
      <div>
        <p className="text-xs font-medium text-muted-foreground">Benefits that start or stop during {year}</p>
        <p className="text-xs text-muted-foreground">Paychecks before the date keep the earlier amount. Enter 0 to end a benefit. A date before the first paycheck applies from that first paycheck.</p>
      </div>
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
