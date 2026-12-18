/**
 * Annual Financial Setup, page 1: what happens to each employer and business
 * in the target year. Every choice is written to the draft only.
 */
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DateField } from "@/components/DateField";
import type { AnnualSetupDraft, SetupAction, SetupCompany, SetupSource, SetupTaxpayer } from "@/lib/annualSetup";
import {
  addSetupIncomeSource, allowedSetupActions, isAddedSource, removeAddedSetupSource, setSetupSourceAction, updateSetupSource,
} from "@/lib/annualSetupEdits";
import type { FilingType } from "@/lib/filingTypes";
import { getTodayLocalDateString } from "@/lib/localDate";
import { Field, SETUP_INCOME_TYPE_LABEL, SourceSection } from "./SetupFields";

const NEW_COMPANY = "__new__";
const NEW_TYPES: Array<{ value: FilingType; label: string }> = [
  { value: "w2", label: "W-2 employer" },
  { value: "1099_schedule_c", label: "1099 business" },
  { value: "k1_partnership", label: "K-1 partnership" },
];

const longDate = (iso: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "no date yet";

function actionText(action: SetupAction, year: number, removal?: { canClose: boolean; closeOn: string }): { label: string; detail: string } {
  switch (action) {
    case "unchanged": return { label: "Continue unchanged", detail: `Pay and deductions stay as they are in ${year}.` };
    case "modify": return { label: `Change for ${year}`, detail: "Pay, schedule or deductions change from a date you choose. Earlier paychecks keep today's amounts." };
    case "end": return { label: "End this income", detail: "No paychecks are planned after the last pay date. Its history stays." };
    case "new": return { label: `Plan recurring pay for ${year}`, detail: "Set up its paychecks on the next page." };
    case "delete": return {
      label: "Delete Company",
      detail: `Removed only when you approve this plan. A company with past records is not erased: ${removal?.canClose
        ? `its history stays and it is closed from ${longDate(removal.closeOn)}`
        : "it stays saved with its history and nothing planned"}.`,
    };
    default: return { label: "No recurring pay planned", detail: "The company stays saved with nothing planned." };
  }
}

function summaryFor(s: SetupSource, year: number): string {
  if (s.action === "modify") return `Changing ${longDate(s.effectiveDate)}`;
  if (s.action === "end") return `Ending ${longDate(s.effectiveDate)}`;
  if (s.action === "new") return `New · starts ${longDate(s.effectiveDate)}`;
  if (s.action === "unchanged") return `Continues in ${year}`;
  if (s.action === "delete") return "Delete when approved";
  return "Nothing planned";
}

const DATE_LABEL: Partial<Record<SetupAction, string>> = { modify: "Change starts on", end: "Last pay date", new: "First pay date" };

export function CompaniesStep({ draft, companies, onChange, canCloseCompanies = false }: {
  /** The account can close a company (same rule as Settings). */
  canCloseCompanies?: boolean;
  draft: AnnualSetupDraft;
  companies: ReadonlyArray<SetupCompany>;
  onChange: (next: AnnualSetupDraft) => void;
}) {
  const year = draft.targetYear;
  const today = getTodayLocalDateString();
  // The same date the removal uses after approval.
  const removal = { canClose: canCloseCompanies, closeOn: today > `${year}-01-01` ? today : `${year}-01-01` };
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [companyChoice, setCompanyChoice] = useState<string>(NEW_COMPANY);
  const [name, setName] = useState("");
  const [type, setType] = useState<FilingType>("w2");
  const [role, setRole] = useState<SetupTaxpayer>("primary");

  const nameTaken = companyChoice === NEW_COMPANY && !!name.trim() && (
    companies.some((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase()) ||
    draft.newCompanies.some((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase())
  );
  const canAdd = companyChoice !== NEW_COMPANY || (!!name.trim() && !nameTaken);

  const add = () => {
    if (!canAdd) return;
    const saved = companyChoice === NEW_COMPANY ? null : companies.find((c) => c.id === companyChoice) ?? null;
    const result = addSetupIncomeSource(draft, saved ? { company: saved } : { newCompany: { name, companyType: type, employeeRole: role } });
    onChange(result.draft);
    setOpenKey(result.key);
    setAdding(false);
    setName("");
    setCompanyChoice(NEW_COMPANY);
  };

  return (
    <>
      {draft.sources.length === 0 && (
        <p className="glass-card rounded-xl p-4 text-sm text-muted-foreground">No employers or businesses are saved yet. Add your first income source below.</p>
      )}
      {draft.sources.map((s) => {
        const actions = allowedSetupActions(s);
        const who = s.incomeType === "w2" ? (s.taxpayer === "spouse" ? " · Spouse" : " · You") : "";
        return (
          <SourceSection
            key={s.key}
            testId={`setup-company-${s.key}`}
            title={s.companyName}
            subtitle={`${SETUP_INCOME_TYPE_LABEL[s.incomeType] ?? "Income"}${who}`}
            summary={summaryFor(s, year)}
            defaultOpen={openKey === s.key}
          >
            {actions.length > 1 ? (
              <RadioGroup
                value={s.action}
                onValueChange={(v) => onChange(setSetupSourceAction(draft, s.key, v as SetupAction))}
                className="gap-3"
                aria-label={`Plan for ${s.companyName} in ${year}`}
              >
                {actions.map((a) => {
                  const t = actionText(a, year, removal);
                  const id = `${s.key}-${a}`;
                  return (
                    <div key={a} className="flex items-start gap-3">
                      <RadioGroupItem value={a} id={id} className="mt-0.5" />
                      <Label htmlFor={id} className="cursor-pointer space-y-0.5 font-normal">
                        <span className="block text-sm font-medium text-card-foreground">{t.label}</span>
                        <span className="block text-xs text-muted-foreground">{t.detail}</span>
                      </Label>
                    </div>
                  );
                })}
              </RadioGroup>
            ) : (
              <p className="text-sm text-muted-foreground">New income for {year}. Set up its paychecks on the next page.</p>
            )}

            {DATE_LABEL[s.action] && (
              <Field label={DATE_LABEL[s.action]!} className="max-w-xs">
                <DateField
                  value={s.effectiveDate}
                  defaultMonth={`${year}-01-01`}
                  onChange={(v) => onChange(updateSetupSource(draft, s.key, { effectiveDate: v }))}
                />
              </Field>
            )}

            {isAddedSource(s) && (
              <Button
                type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive"
                onClick={() => onChange(removeAddedSetupSource(draft, s.key))}
              >
                <Trash2 className="mr-1.5 h-4 w-4" aria-hidden /> Remove this new income
              </Button>
            )}
          </SourceSection>
        );
      })}

      {adding ? (
        <div className="glass-card space-y-4 rounded-xl p-4" data-testid="setup-add-source-form">
          <h3 className="text-sm font-semibold text-card-foreground">Add an income source for {year}</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Company">
              <Select value={companyChoice} onValueChange={setCompanyChoice}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NEW_COMPANY}>A new employer or business</SelectItem>
                  {companies.map((c) => <SelectItem key={c.id} value={c.id}>{c.nickname || c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            {companyChoice === NEW_COMPANY && (
              <>
                <Field label="Name" hint={nameTaken ? "This is already one of your companies. Choose it from the list instead." : undefined}>
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Employer or business name" maxLength={120} />
                </Field>
                <Field label="Type of income">
                  <Select value={type} onValueChange={(v) => setType(v as FilingType)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{NEW_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
                {type === "w2" && (
                  <Field label="Whose job is this?">
                    <Select value={role} onValueChange={(v) => setRole(v as SetupTaxpayer)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="primary">Mine</SelectItem>
                        <SelectItem value="spouse">My spouse's</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              </>
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" onClick={add} disabled={!canAdd} data-testid="setup-add-source-confirm">Add</Button>
            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="outline" onClick={() => setAdding(true)} data-testid="setup-add-source">
          <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Add an income source
        </Button>
      )}
    </>
  );
}
