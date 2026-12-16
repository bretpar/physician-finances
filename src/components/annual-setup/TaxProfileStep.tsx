/**
 * Annual Financial Setup, page 4: the household tax profile and the income
 * anticipated outside paychecks for the target year. Everything here is a
 * forecast kept in the draft: the saved Tax Profile, recorded investment
 * transactions and active settings are never changed.
 */
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DateField } from "@/components/DateField";
import type { AnnualSetupDraft, SetupForecastIncome } from "@/lib/annualSetup";
import {
  addSetupOneTimeEvent, removeSetupOneTimeEvent, updateSetupForecastIncome, updateSetupOneTimeEvent, updateSetupTaxProfile,
} from "@/lib/annualSetupEdits";
import { Field, MoneyField, PreviewRow, setupMoney } from "./SetupFields";

type RecurringKey = Exclude<keyof SetupForecastIncome, "oneTimeEvents">;
const INVESTMENT_FIELDS: Array<{ key: RecurringKey; label: string; hint?: string }> = [
  { key: "interest", label: "Interest" },
  { key: "ordinaryDividends", label: "Ordinary dividends", hint: "Dividends that are not qualified." },
  { key: "qualifiedDividends", label: "Qualified dividends", hint: "Taxed at the lower long-term rates." },
  { key: "shortTermGains", label: "Short-term capital gains", hint: "Held one year or less. Taxed as ordinary income." },
  { key: "longTermGains", label: "Long-term capital gains", hint: "Held more than one year." },
];

function CountField({ label, value, onChange, testId }: { label: string; value: number; onChange: (v: number) => void; testId?: string }) {
  return (
    <Field label={label}>
      <Input type="number" inputMode="numeric" min={0} step={1} data-testid={testId} value={value > 0 ? value : ""} placeholder="0" onChange={(e) => onChange(Math.max(0, Math.round(Number(e.target.value)) || 0))} />
    </Field>
  );
}

/** A dollar amount that may be unknown (empty), which is different from $0. */
function OptionalMoney({ label, value, onChange, hint, testId }: { label: string; value: number | null; onChange: (v: number | null) => void; hint?: string; testId?: string }) {
  return (
    <Field label={label} hint={hint}>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
        <Input
          type="number" inputMode="decimal" min={0} step="1" className="pl-7" data-testid={testId} placeholder="Not entered"
          value={value == null ? "" : value}
          onChange={(e) => onChange(e.target.value === "" ? null : Math.max(0, Number(e.target.value) || 0))}
        />
      </div>
    </Field>
  );
}

export function TaxProfileStep({ draft, onChange }: { draft: AnnualSetupDraft; onChange: (next: AnnualSetupDraft) => void }) {
  const year = draft.targetYear;
  const p = draft.taxProfile;
  const f = draft.forecastIncome;
  const setProfile = (patch: Partial<typeof p>) => onChange(updateSetupTaxProfile(draft, patch));
  const events = f.oneTimeEvents ?? [];
  const yearEvents = events.filter((e) => e.date.startsWith(`${year}-`));
  const recurringInvestment = f.interest + f.ordinaryDividends + f.qualifiedDividends + f.shortTermGains + f.longTermGains;
  const oneTimeTotal = yearEvents.reduce((s, e) => s + (Number(e.amount) || 0), 0);

  return (
    <>
      <section className="glass-card space-y-4 rounded-xl p-4" data-testid="setup-tax-profile">
        <h3 className="text-sm font-semibold text-card-foreground">Household for {year}</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Filing status">
            <Select value={p.filingStatus} onValueChange={(v) => setProfile({ filingStatus: v })}>
              <SelectTrigger data-testid="setup-filing-status" aria-label="Filing status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="single">Single</SelectItem>
                <SelectItem value="married_filing_jointly">Married Filing Jointly</SelectItem>
                <SelectItem value="married_filing_separately">Married Filing Separately</SelectItem>
                <SelectItem value="head_of_household">Head of Household</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="State of residence">
            <Input value={p.stateOfResidence} maxLength={32} placeholder="e.g. WA, CA, TX" onChange={(e) => setProfile({ stateOfResidence: e.target.value })} />
          </Field>
          <CountField label="Qualifying children" testId="setup-children" value={p.qualifyingChildrenCount} onChange={(v) => setProfile({ qualifyingChildrenCount: v })} />
          <CountField label="Other dependents" value={p.otherDependentsCount} onChange={(v) => setProfile({ otherDependentsCount: v })} />
          <Field label="Deduction type">
            <Select value={p.deductionType} onValueChange={(v) => setProfile({ deductionType: v === "itemized" ? "itemized" : "standard" })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="standard">Standard Deduction</SelectItem>
                <SelectItem value="itemized">Itemized Deduction</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {p.deductionType === "itemized" && (
            <MoneyField label={`Itemized deductions expected in ${year}`} value={p.itemizedDeductionAmount} onChange={(v) => setProfile({ itemizedDeductionAmount: v })} />
          )}
        </div>
        <p className="text-xs text-muted-foreground">{draft.taxProfileProvenance}</p>
      </section>

      <section className="glass-card space-y-4 rounded-xl p-4" data-testid="setup-prior-year">
        <div>
          <h3 className="text-sm font-semibold text-card-foreground">Your {year - 1} tax return</h3>
          <p className="mt-1 text-xs text-muted-foreground">Used to work out how much must be paid during {year} to avoid an underpayment penalty.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <OptionalMoney label={`${year - 1} total tax`} testId="setup-prior-tax" value={p.priorYearTax} onChange={(v) => setProfile({ priorYearTax: v })} />
          <OptionalMoney label={`${year - 1} adjusted gross income`} testId="setup-prior-agi" value={p.priorYearAgi} onChange={(v) => setProfile({ priorYearAgi: v })} />
          <Field label="These figures are" hint={p.priorYearBasis === "final" ? "Taken from the return you filed." : "An estimate. Update them once your return is filed."}>
            <Select value={p.priorYearBasis} onValueChange={(v) => setProfile({ priorYearBasis: v === "final" ? "final" : "estimated" })}>
              <SelectTrigger data-testid="setup-prior-basis"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="estimated">Estimated (return not filed yet)</SelectItem>
                <SelectItem value="final">From my filed return</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
      </section>

      <section className="glass-card space-y-4 rounded-xl p-4" data-testid="setup-forecast-income">
        <div>
          <h3 className="text-sm font-semibold text-card-foreground">Investment income expected through {year}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Yearly totals you expect, as a forecast only. Your recorded investment transactions are not changed, and once income is recorded for {year} it replaces this forecast rather than adding to it.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {INVESTMENT_FIELDS.map((row) => (
            <MoneyField key={row.key} label={row.label} hint={row.hint} testId={`setup-forecast-${row.key}`} value={f[row.key]} onChange={(v) => onChange(updateSetupForecastIncome(draft, { [row.key]: v }))} />
          ))}
          <MoneyField
            label="Other taxable income"
            hint="Recurring income not covered elsewhere, for the whole year."
            testId="setup-forecast-otherIncome"
            value={f.otherIncome}
            onChange={(v) => onChange(updateSetupForecastIncome(draft, { otherIncome: v }))}
          />
        </div>
      </section>

      <section className="glass-card space-y-4 rounded-xl p-4" data-testid="setup-one-time-events">
        <div>
          <h3 className="text-sm font-semibold text-card-foreground">One-time events</h3>
          <p className="mt-1 text-xs text-muted-foreground">A single expected amount on a date, such as selling an investment or a one-off payment. Kept apart from the yearly totals above.</p>
        </div>
        {events.map((e) => (
          <div key={e.id} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2" data-testid="setup-one-time-event">
            <Field label="What it is">
              <Input value={e.label} maxLength={80} placeholder="e.g. Sale of rental property" onChange={(ev) => onChange(updateSetupOneTimeEvent(draft, e.id, { label: ev.target.value }))} />
            </Field>
            <Field label="Expected date" hint={e.date && !e.date.startsWith(`${year}-`) ? `Not in ${year}, so it is left out of this plan.` : undefined}>
              <DateField value={e.date} defaultMonth={`${year}-01-01`} onChange={(v) => onChange(updateSetupOneTimeEvent(draft, e.id, { date: v }))} />
            </Field>
            <MoneyField label="Taxable amount" value={e.amount} onChange={(v) => onChange(updateSetupOneTimeEvent(draft, e.id, { amount: v }))} />
            <div className="flex items-end gap-2">
              <Field label="Taxed as" className="flex-1">
                <Select value={e.treatment} onValueChange={(v) => onChange(updateSetupOneTimeEvent(draft, e.id, { treatment: v === "long_term" ? "long_term" : "ordinary" }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ordinary">Ordinary income or short-term gain</SelectItem>
                    <SelectItem value="long_term">Long-term capital gain</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label="Remove this event" onClick={() => onChange(removeSetupOneTimeEvent(draft, e.id))}>
                <Trash2 className="h-4 w-4" aria-hidden />
              </Button>
            </div>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" onClick={() => onChange(addSetupOneTimeEvent(draft))} data-testid="setup-add-one-time-event">
          <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Add a one-time event
        </Button>
        <div className="divide-y divide-border border-t border-border pt-1">
          <PreviewRow label={`Investment income expected in ${year}`} value={setupMoney(recurringInvestment)} />
          <PreviewRow label="Other taxable income" value={setupMoney(f.otherIncome)} />
          <PreviewRow label="One-time events" value={setupMoney(oneTimeTotal)} />
          <PreviewRow label="Anticipated outside paychecks" value={setupMoney(recurringInvestment + f.otherIncome + oneTimeTotal)} strong />
        </div>
      </section>
    </>
  );
}
