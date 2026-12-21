import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateField } from "@/components/DateField";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useUpsertYtdCatchup, type YtdCatchupEntry, type YtdCatchupOwnerPerson, type YtdCatchupSourceType } from "@/hooks/useYtdCatchup";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import type { IncomeProfileType } from "@/lib/onboarding";
import { useOptionalCompanies } from "@/contexts/CompanyContext";
import { resolveIncomeEarnerFor, earnerToOwnerPerson } from "@/lib/incomeEarner";
import { buildYtdClassified, hydrateYtdClassified, hydrateYtdOtherPretax } from "@/lib/ytdClassifiedPayroll";
import { mandatoryPensionTaxForYear } from "@/lib/companyYearElections";

interface Props {
  initial?: YtdCatchupEntry;
  onSaved?: () => void;
  onCancel?: () => void;
  incomeProfileType?: IncomeProfileType;
  filingStatus?: "single" | "married_filing_jointly" | "head_of_household";
  lockedCompanyName?: string;
  lockedSourceType?: YtdCatchupSourceType;
  saveLabel?: string;
}

const num = (v: string) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

export function YtdCatchupForm({ initial, onSaved, onCancel, incomeProfileType, filingStatus, lockedCompanyName, lockedSourceType, saveLabel }: Props) {
  const upsert = useUpsertYtdCatchup();
  const { data: incomeEntries } = useIncomeEntries();
  const { data: taxSettings } = useTaxSettings();
  const stateEnabled = !!taxSettings && (taxSettings as any).stateTaxEnabled !== false;

  const taxYear = new Date().getFullYear();
  const yearStart = `${taxYear}-01-01`;
  const today = new Date().toISOString().split("T")[0];

  // Determine the locked / default source type from the profile or explicit prop.
  const lockedSource: YtdCatchupSourceType | null =
    lockedSourceType ?? (
      incomeProfileType === "w2_only" ? "w2"
      : incomeProfileType === "business_only" ? "1099_k1"
      : null
    );

  const [sourceType, setSourceType] = useState<YtdCatchupSourceType>(
    initial?.source_type ?? lockedSource ?? "w2"
  );

  // Keep sourceType in sync if profile locks it after mount.
  useEffect(() => {
    if (lockedSource && sourceType !== lockedSource && !initial) {
      setSourceType(lockedSource);
    }
  }, [lockedSource, initial, sourceType]);

  const [companyName, setCompanyName] = useState(initial?.company_name ?? lockedCompanyName ?? "");
  const companiesCtx = useOptionalCompanies();
  const effectiveFilingStatus = filingStatus ?? (taxSettings as any)?.filingStatus ?? "single";
  const isMfj = effectiveFilingStatus === "married_filing_jointly";
  const [ownerPerson, setOwnerPerson] = useState<YtdCatchupOwnerPerson>(
    (initial?.owner_person as YtdCatchupOwnerPerson) ?? "taxpayer",
  );
  const [periodStart, setPeriodStart] = useState(initial?.period_start ?? yearStart);
  const [periodEnd, setPeriodEnd] = useState(initial?.period_end ?? today);
  const [grossIncome, setGrossIncome] = useState(String(initial?.gross_income ?? ""));
  const [businessExpenses, setBusinessExpenses] = useState(String(initial?.business_expenses ?? ""));

  const [fedWh, setFedWh] = useState(String(initial?.federal_withholding ?? ""));
  const [stateWh, setStateWh] = useState(String(initial?.state_withholding ?? ""));
  const [ssWh, setSsWh] = useState(String(initial?.ss_withholding ?? ""));
  const [medWh, setMedWh] = useState(String(initial?.medicare_withholding ?? ""));
  const [showPretax, setShowPretax] = useState(false);
  // Traditional and Roth are held apart; the saved retirement amount is their sum and the
  // Roth part, the pension and employer pension funding are labelled in the summary's notes.
  const savedClassified = useMemo(() => hydrateYtdClassified(initial), [initial]);
  const [r401k, setR401k] = useState(initial ? savedClassified.traditional : "");
  const [rothRetirement, setRothRetirement] = useState(savedClassified.roth);
  const [pension, setPension] = useState(savedClassified.pension);
  const [hsa, setHsa] = useState(String(initial?.hsa_contribution ?? ""));
  const [healthcare, setHealthcare] = useState(String(initial?.healthcare_premiums ?? ""));
  const [dental, setDental] = useState(String(initial?.dental_vision ?? ""));
  // A pre-tax mandatory contribution has its own field; it is never shown inside Other pre-tax.
  const [otherPretax, setOtherPretax] = useState(initial ? String(hydrateYtdOtherPretax(initial)) : "");
  // Pre-tax / Post-tax: the user's pick, else the saved summary's own, else this employer's setting for the year.
  const [pensionTaxChoice, setPensionTaxChoice] = useState<"pretax" | "posttax" | null>(null);
  const employerPensionTax = useMemo(() => {
    const name = companyName.trim().toLowerCase();
    const company = name ? (companiesCtx?.companies ?? []).find((c: any) => [c.name, c.nickname].some((n) => String(n ?? "").trim().toLowerCase() === name)) : undefined;
    return mandatoryPensionTaxForYear((company as any)?.advancedFieldVisibility, taxYear);
  }, [companyName, companiesCtx?.companies, taxYear]);
  const pensionTax = pensionTaxChoice ?? savedClassified.pensionTax ?? employerPensionTax;
  const [showPosttax, setShowPosttax] = useState(false);
  const [postTax, setPostTax] = useState(String(initial?.post_tax_deductions ?? ""));
  const [error, setError] = useState<string | null>(null);

  const overlap = useMemo(() => {
    if (!incomeEntries?.length) return 0;
    return incomeEntries.filter((e) => e.income_date >= periodStart && e.income_date <= periodEnd).length;
  }, [incomeEntries, periodStart, periodEnd]);

  const isW2Source = sourceType === "w2";
  const is1099OnlyProfile = incomeProfileType === "business_only";
  const isW2OnlyProfile = incomeProfileType === "w2_only";
  const showSourceDropdown = !lockedSource;
  const showPretaxSection = isW2Source; // pre-tax payroll deductions only meaningful for W-2

  const description = isW2OnlyProfile
    ? "Enter your year-to-date W-2 income and taxes withheld from your most recent paystub."
    : is1099OnlyProfile
      ? "Enter your year-to-date business income. Use gross income before expenses, and enter any estimated taxes already paid."
      : "Add each income source you have earned from this year. Add W-2 paystub totals and any 1099/K-1 gross income and taxes already paid.";

  const companyLabel = isW2Source ? "Employer name" : "Company / business name";
  const companyPlaceholder = isW2Source ? "e.g. Providence" : "e.g. Consulting LLC";
  const fedLabel = isW2Source ? "Federal withheld YTD" : "Federal estimated taxes paid YTD";
  const stateLabel = isW2Source ? "State withheld YTD" : "State estimated taxes paid YTD";

  const [localSaving, setLocalSaving] = useState(false);
  const isSaving = upsert.isPending || localSaving;

  const submit = async () => {
    if (isSaving) return; // guard against duplicate submits
    const trimmedName = companyName.trim();
    // Breadcrumb: confirms which entry's save handler fired. The companion
    // END_YTD_SAVE log below proves mutateAsync actually ran for every
    // employer (not just the first), so the multi-W-2 YTD bug can't
    // silently regress without showing up in console output.
    console.info(`BEGIN_YTD_SAVE ${trimmedName || "(unnamed)"}`, {
      sourceType,
      gross: grossIncome,
      isEdit: !!initial,
    });
    setError(null);
    if (!trimmedName) {
      console.info(`END_YTD_SAVE ${trimmedName || "(unnamed)"} validation:missing_company`);
      return setError(isW2Source ? "Enter the employer name." : "Enter the company or business name.");
    }
    if (periodEnd < periodStart) {
      console.info(`END_YTD_SAVE ${trimmedName} validation:bad_period`);
      return setError("End date cannot be before start date.");
    }
    // For 1099/business sources, zero (or empty) YTD gross is allowed —
    // it represents "no catch-up needed for this source". The mirror
    // ledger writer skips creating any rows when gross/expenses/withholding
    // are all zero, so no fake $1 income is required to save the source.
    if (isW2Source && grossIncome.trim() === "") {
      console.info(`END_YTD_SAVE ${trimmedName} validation:missing_gross`);
      return setError("Enter your total gross income year-to-date.");
    }
    const gross = num(grossIncome);
    if (gross < 0) {
      console.info(`END_YTD_SAVE ${trimmedName} validation:zero_gross`);
      return setError("Gross income cannot be negative.");
    }
    if (isW2Source && gross <= 0) {
      console.info(`END_YTD_SAVE ${trimmedName} validation:zero_gross`);
      return setError("Gross income must be greater than zero.");
    }
    if (isW2Source && fedWh.trim() === "") {
      console.info(`END_YTD_SAVE ${trimmedName} validation:missing_fed`);
      return setError("Enter federal tax withheld year-to-date (enter 0 if none).");
    }
    const negs = [fedWh, stateWh, ssWh, medWh, r401k, rothRetirement, pension, hsa, healthcare, dental, otherPretax, postTax].map(num);
    if (negs.some((n) => n < 0)) {
      console.info(`END_YTD_SAVE ${trimmedName} validation:negative`);
      return setError("Withholdings and deductions cannot be negative.");
    }

    const classified = buildYtdClassified(
      isW2Source
        ? { traditional: r401k, roth: rothRetirement, pension, employerDb: savedClassified.employerDb, pensionTax }
        : { traditional: "", roth: "", pension: "", employerDb: "" },
      initial,
    );
    setLocalSaving(true);
    try {
      // Outer safety timeout — guarantees the button re-enables even if
      // the underlying mutation/promise somehow never settles. The
      // mutation itself enforces tighter per-step timeouts and surfaces
      // the failing step in its error message.
      await Promise.race([
        upsert.mutateAsync({
          id: initial?.id,
          tax_year: taxYear,
          source_type: sourceType,
          // Existing rows keep their owner; new rows default from the linked
          // company's Income earner (companies.employee_role).
          owner_person: initial?.owner_person
            ?? earnerToOwnerPerson(resolveIncomeEarnerFor({ companyName: trimmedName }, companiesCtx?.companies ?? [])),
          company_name: trimmedName,
          period_start: periodStart,
          period_end: periodEnd,
          gross_income: gross,
          business_expenses: sourceType === "1099_k1" ? Math.max(0, num(businessExpenses)) : 0,
          federal_withholding: num(fedWh),
          state_withholding: num(stateWh),
          ss_withholding: isW2Source ? num(ssWh) : 0,
          medicare_withholding: isW2Source ? num(medWh) : 0,
          retirement_401k: classified.retirement_401k,
          // Sent only when there is something to label, so an untouched legacy summary is saved as before.
          ...(classified.notes !== String(initial?.notes ?? "") ? { notes: classified.notes } : {}),
          hsa_contribution: isW2Source ? num(hsa) : 0,
          healthcare_premiums: isW2Source ? num(healthcare) : 0,
          dental_vision: isW2Source ? num(dental) : 0,
          // The pre-tax mandatory contribution is a labelled part of this total, counted once.
          other_pretax: isW2Source ? Math.round((num(otherPretax) + classified.preTaxPension) * 100) / 100 : 0,
          post_tax_deductions: num(postTax),
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Save timed out. Please check your connection and try again.")), 30000),
        ),
      ]);
      console.info(`END_YTD_SAVE ${trimmedName} ok`);
      onSaved?.();
    } catch (e: any) {
      const msg = e?.message || "Could not save catch-up entry. Please try again.";
      console.error(`END_YTD_SAVE ${trimmedName} error`, e);
      setError(msg);
    } finally {
      setLocalSaving(false);
    }
  };


  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{description}</p>

      <div className="grid gap-3 sm:grid-cols-2">
        {showSourceDropdown && (
          <div>
            <Label>Income source type</Label>
            <Select value={sourceType} onValueChange={(v) => setSourceType(v as YtdCatchupSourceType)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="w2">W-2 employer</SelectItem>
                <SelectItem value="1099_k1">1099 / K-1 company</SelectItem>
                <SelectItem value="other">Other income</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        {lockedCompanyName ? (
          <div className={showSourceDropdown ? "" : "sm:col-span-2"}>
            <Label>{companyLabel}</Label>
            <p
              data-testid="ytd-catchup-company-name-readonly"
              className="mt-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm font-medium text-foreground"
            >
              {lockedCompanyName}
            </p>
          </div>
        ) : (
          <div className={showSourceDropdown ? "" : "sm:col-span-2"}>
            <Label htmlFor="ytd-company-name">{companyLabel}</Label>
            <Input
              id="ytd-company-name"
              data-testid="ytd-catchup-company-name"
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder={companyPlaceholder}
            />
          </div>
        )}
        {/* MVP: spouse-specific W-2 attribution deferred. All MFJ W-2 entries
            persist as household W-2 income (owner_person defaults to "taxpayer"
            and mirrors to ui_income_subtype "w2_user"). Re-enable once Paychecks
            and Tax Overview support You/Spouse breakdowns end-to-end. */}
        {false && isW2Source && isMfj && (
          <div className="sm:col-span-2">
            <Label>Whose W-2 is this?</Label>
            <Select value={ownerPerson} onValueChange={(v) => setOwnerPerson(v as YtdCatchupOwnerPerson)}>
              <SelectTrigger data-testid="ytd-catchup-owner-person-select"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="taxpayer" data-testid="ytd-catchup-owner-person-taxpayer">You (Taxpayer)</SelectItem>
                <SelectItem value="spouse" data-testid="ytd-catchup-owner-person-spouse">Spouse</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        <div>
          <Label>Period start</Label>
          <DateField value={periodStart} onChange={setPeriodStart} />
        </div>
        <div>
          <Label>Period end</Label>
          <DateField value={periodEnd} onChange={setPeriodEnd} />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="ytd-gross-income">{sourceType === "1099_k1" ? "Total gross business revenue YTD" : "Total gross income YTD"}</Label>
          <Input id="ytd-gross-income" data-testid="ytd-catchup-gross-income" type="number" inputMode="decimal" value={grossIncome} onChange={(e) => setGrossIncome(e.target.value)} placeholder="0.00" />
        </div>
        {sourceType === "1099_k1" && (
          <>
            <div className="sm:col-span-2">
              <Label htmlFor="ytd-business-expenses">YTD business expenses</Label>
              <Input
                id="ytd-business-expenses"
                data-testid="ytd-catchup-business-expenses"
                type="number"
                inputMode="decimal"
                value={businessExpenses}
                onChange={(e) => setBusinessExpenses(e.target.value)}
                placeholder="0.00"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Deductible business expenses already incurred this year (mileage, supplies, fees, etc.).
              </p>
            </div>
            <div className="sm:col-span-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">YTD net business profit</span>
                <span data-testid="ytd-catchup-net-profit" className="font-semibold text-foreground">
                  {(Math.max(0, num(grossIncome) - num(businessExpenses))).toLocaleString(undefined, { style: "currency", currency: "USD" })}
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Gross revenue minus business expenses. Tax estimates use this net profit, not gross revenue.
              </p>
            </div>
          </>
        )}

        <div>
          <Label htmlFor="ytd-fed-withheld">{fedLabel}</Label>
          <Input id="ytd-fed-withheld" data-testid="ytd-catchup-federal-withheld" type="number" inputMode="decimal" value={fedWh} onChange={(e) => setFedWh(e.target.value)} placeholder="0.00" />
        </div>
        {stateEnabled && (
          <div>
            <Label htmlFor="ytd-state-withheld">{stateLabel}</Label>
            <Input id="ytd-state-withheld" data-testid="ytd-catchup-state-withheld" type="number" inputMode="decimal" value={stateWh} onChange={(e) => setStateWh(e.target.value)} placeholder="0.00" />
          </div>
        )}
        {isW2Source && (
          <>
            <div>
              <Label htmlFor="ytd-ss-withheld">Social Security YTD <span className="text-xs text-muted-foreground">(optional)</span></Label>
              <Input id="ytd-ss-withheld" data-testid="ytd-catchup-ss-withheld" type="number" inputMode="decimal" value={ssWh} onChange={(e) => setSsWh(e.target.value)} placeholder="0.00" />
            </div>
            <div>
              <Label htmlFor="ytd-medicare-withheld">Medicare YTD <span className="text-xs text-muted-foreground">(optional)</span></Label>
              <Input id="ytd-medicare-withheld" data-testid="ytd-catchup-medicare-withheld" type="number" inputMode="decimal" value={medWh} onChange={(e) => setMedWh(e.target.value)} placeholder="0.00" />
            </div>
          </>
        )}
      </div>

      {/* Pre-tax deductions (W-2 only) */}
      {showPretaxSection && (
        <div className="rounded-lg border border-border p-3">
          <button type="button" className="flex w-full items-center justify-between text-sm font-medium" onClick={() => setShowPretax((v) => !v)}>
            <span>Pre-tax deductions, retirement, and benefits</span>
            {showPretax ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          {showPretax && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div><Label htmlFor="ytd-retirement-traditional">401(k) / 403(b) / TSP (traditional)</Label><Input id="ytd-retirement-traditional" data-testid="ytd-catchup-retirement-traditional" type="number" inputMode="decimal" value={r401k} onChange={(e) => setR401k(e.target.value)} placeholder="0.00" /></div>
              <div>
                <Label htmlFor="ytd-retirement-roth">Roth 401(k) / 403(b) / TSP</Label>
                <Input id="ytd-retirement-roth" data-testid="ytd-catchup-retirement-roth" type="number" inputMode="decimal" value={rothRetirement} onChange={(e) => setRothRetirement(e.target.value)} placeholder="0.00" />
                <p className="mt-1 text-xs text-muted-foreground">Counts toward your yearly contribution limit. It does not lower taxable wages.</p>
              </div>
              <div><Label>HSA</Label><Input type="number" inputMode="decimal" value={hsa} onChange={(e) => setHsa(e.target.value)} placeholder="0.00" /></div>
              <div><Label>Health insurance</Label><Input type="number" inputMode="decimal" value={healthcare} onChange={(e) => setHealthcare(e.target.value)} placeholder="0.00" /></div>
              <div><Label>Dental / vision</Label><Input type="number" inputMode="decimal" value={dental} onChange={(e) => setDental(e.target.value)} placeholder="0.00" /></div>
              <div className="sm:col-span-2"><Label>Other pre-tax</Label><Input type="number" inputMode="decimal" value={otherPretax} onChange={(e) => setOtherPretax(e.target.value)} placeholder="0.00" /></div>
            </div>
          )}
        </div>
      )}

      {/* Post-tax deductions */}
      <div className="rounded-lg border border-border p-3">
        <button type="button" className="flex w-full items-center justify-between text-sm font-medium" onClick={() => setShowPosttax((v) => !v)}>
          <span>Post-tax deductions YTD <span className="text-xs text-muted-foreground">(optional)</span></span>
          {showPosttax ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>
        {showPosttax && (
          <div className="mt-3">
            <Label>Total post-tax deductions</Label>
            <Input type="number" inputMode="decimal" value={postTax} onChange={(e) => setPostTax(e.target.value)} placeholder="0.00" />
            {isW2Source && (
              <div className="mt-3">
                <Label htmlFor="ytd-mandatory-pension">Mandatory employee retirement / pension contributions</Label>
                <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                  <Input id="ytd-mandatory-pension" data-testid="ytd-catchup-mandatory-pension" type="number" inputMode="decimal" value={pension} onChange={(e) => setPension(e.target.value)} placeholder="0.00" />
                  <Select value={pensionTax} onValueChange={(v) => setPensionTaxChoice(v as "pretax" | "posttax")}>
                    <SelectTrigger className="sm:w-36" aria-label="Mandatory contribution tax treatment" data-testid="ytd-catchup-mandatory-pension-tax"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="pretax">Pre-tax</SelectItem>
                      <SelectItem value="posttax">Post-tax</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  For example TRS (pre-tax) or FERS (post-tax). Enter it only here, not in the totals above, Other pre-tax or retirement contributions.
                  {pensionTax === "pretax" ? " Pre-tax lowers federal taxable wages, not Social Security or Medicare wages." : " Post-tax lowers take-home pay only."}
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {overlap > 0 && (
        <Alert>
          <AlertDescription>
            Heads up: {overlap} existing income {overlap === 1 ? "entry falls" : "entries fall"} inside this catch-up period.
            Those may be double-counted with your YTD catch-up. Consider deleting them or shortening the period.
          </AlertDescription>
        </Alert>
      )}

      {error && <p data-testid="ytd-catchup-error" role="alert" className="text-sm text-destructive">{error}</p>}

      <div className="flex justify-end gap-2 pt-2">
        {onCancel && <Button type="button" variant="ghost" onClick={onCancel} disabled={isSaving}>Cancel</Button>}
        <Button type="button" data-testid="ytd-catchup-save" onClick={submit} disabled={isSaving}>{isSaving ? "Saving…" : initial ? "Save changes" : (saveLabel ?? "Save catch-up")}</Button>
      </div>
    </div>
  );
}
