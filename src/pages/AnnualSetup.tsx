/**
 * Annual Financial Setup wizard. Pages 1 to 4 are editable (draft only);
 * page 5 is the combined plan summary. Approval stays switched off. Five steps over the saved
 * draft model in src/lib/annualSetup.ts. Progress is saved to the setup
 * record's draft columns; active companies, schedules, paychecks and tax
 * settings are never changed here. Separate from first-time onboarding.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Check, Info, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useCompanies } from "@/contexts/CompanyContext";
import { useProjectedStreams } from "@/hooks/useProjectedIncome";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { useAnnualSetupRecords, useSaveAnnualSetupDraft } from "@/hooks/useAnnualSetup";
import {
  ANNUAL_SETUP_STEPS,
  normalizeAnnualSetupDraft,
  prefillAnnualSetupDraft,
  reconcileDraftWithSchedules,
  resolveAnnualSetupTarget,
  type AnnualSetupDraft,
} from "@/lib/annualSetup";
import { getTodayLocalDateString } from "@/lib/localDate";
import { CompaniesStep } from "@/components/annual-setup/CompaniesStep";
import { IncomeStep } from "@/components/annual-setup/IncomeStep";
import { RetirementStep } from "@/components/annual-setup/RetirementStep";
import { TaxProfileStep } from "@/components/annual-setup/TaxProfileStep";
import { PlanSummaryStep } from "@/components/annual-setup/PlanSummaryStep";

const TOTAL = ANNUAL_SETUP_STEPS.length;
const STEP_TITLES = ANNUAL_SETUP_STEPS.map((s) => s.replace(" and ", " & "));
const clampStep = (v: unknown) => Math.min(TOTAL, Math.max(1, Math.round(Number(v)) || 1));

const STEP_INTRO = [
  "Choose what happens to each employer and business. Open one to change it.",
  "Review the pay planned for each one. Open one to change its paychecks, withholding or benefits.",
  "Review what you and your employers contribute, against the yearly limits. Open one to change it.",
  "Your household tax details and the income you expect outside paychecks.",
  "Your whole year in one place. Go back to any step to change something; this summary updates.",
];

export default function AnnualSetup() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = getTodayLocalDateString();
  const thisYear = Number(today.slice(0, 4));

  const { available, records, isLoading: recordsLoading } = useAnnualSetupRecords();
  const { companies } = useCompanies();
  const { data: streams, isLoading: streamsLoading } = useProjectedStreams();
  const { data: taxSettings, isLoading: settingsLoading } = useTaxSettings();
  const save = useSaveAnnualSetupDraft();

  const requestedYear = Number(params.get("year"));
  const targetYear = requestedYear === thisYear || requestedYear === thisYear + 1
    ? requestedYear
    : resolveAnnualSetupTarget(today, records).targetYear;
  const record = records.find((r) => r.target_year === targetYear) ?? null;
  const step = clampStep(params.get("step") ?? record?.current_step ?? 1);

  const baseDraft = useMemo<AnnualSetupDraft>(() => {
    const ts: any = taxSettings ?? {};
    const fresh = prefillAnnualSetupDraft({
      targetYear,
      streams: streams ?? [],
      companies: (companies ?? []) as any,
      taxSettings: {
        filingStatus: ts.filingStatus,
        qualifyingChildrenCount: ts.qualifyingChildrenCount,
        otherDependentsCount: ts.otherDependentsCount,
        stateOfResidence: ts.stateOfResidence,
        deductionType: ts.deductionType,
        itemizedDeductionAmount: ts.itemizedDeductionAmount,
        priorYearTaxInputs: ts.priorYearTaxInputs,
      },
    });
    const saved = record?.draft_inputs;
    if (!saved || !Array.isArray((saved as any).sources)) return fresh;
    return reconcileDraftWithSchedules(normalizeAnnualSetupDraft(saved, fresh), fresh);
  }, [targetYear, streams, companies, taxSettings, record]);

  // Edits live in the draft only; saved companies, schedules and paychecks are never written here.
  const [edited, setEdited] = useState<AnnualSetupDraft | null>(null);
  useEffect(() => { setEdited(null); }, [targetYear]);
  const draft = edited && edited.targetYear === targetYear ? edited : baseDraft;

  const goTo = (next: number) =>
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set("year", String(targetYear));
      p.set("step", String(clampStep(next)));
      return p;
    }, { replace: true });

  // Saving is skipped (never faked) while the setup record is unavailable.
  const persist = async (nextStep: number): Promise<boolean> => {
    if (!available) return true;
    try {
      await save.mutateAsync({ existingId: record?.id ?? null, targetYear, currentStep: nextStep, draft });
      return true;
    } catch {
      toast.error("Your progress could not be saved. Please try again.");
      return false;
    }
  };

  const move = async (next: number) => {
    if (await persist(next)) {
      goTo(next);
      window.scrollTo({ top: 0 });
    }
  };

  const saveAndExit = async () => {
    if (await persist(step)) {
      if (available) toast.success(`Your ${targetYear} setup is saved. You can continue any time.`);
      navigate("/");
    }
  };

  if (recordsLoading || streamsLoading || settingsLoading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> Loading…
      </div>
    );
  }

  // The published app never shows a setup that cannot be saved.
  if (!available && !import.meta.env.DEV) {
    return (
      <div className="mx-auto max-w-xl space-y-4 py-10 text-center">
        <h1 className="text-xl font-semibold text-foreground">Annual Financial Setup</h1>
        <p className="text-sm text-muted-foreground">Annual Financial Setup isn't available yet. Your current plan is unchanged.</p>
        <Button asChild variant="outline"><Link to="/">Back to Dashboard</Link></Button>
      </div>
    );
  }

  return (
    <div data-testid="annual-setup-wizard" className="mx-auto max-w-3xl space-y-5 pb-12">
      <header>
        <p className="text-xs font-medium text-muted-foreground">{targetYear} Annual Financial Setup</p>
        <h1 className="mt-1 text-2xl font-semibold text-foreground">{STEP_TITLES[step - 1]}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{STEP_INTRO[step - 1]}</p>
      </header>

      <div>
        <p className="text-xs font-medium text-muted-foreground">Step {step} of {TOTAL}</p>
        <div className="mt-1 h-2 w-full rounded-full bg-muted" role="progressbar" aria-valuemin={1} aria-valuemax={TOTAL} aria-valuenow={step}>
          <div className="h-2 rounded-full bg-primary transition-all" style={{ width: `${(step / TOTAL) * 100}%` }} />
        </div>
        <ol className="mt-3 hidden gap-2 sm:grid sm:grid-cols-5">
          {STEP_TITLES.map((title, i) => {
            const n = i + 1;
            const done = n < step;
            return (
              <li key={title} aria-current={n === step ? "step" : undefined} className="flex items-start gap-1.5 text-xs">
                <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold ${n <= step ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                  {done ? <Check className="h-3 w-3" aria-hidden /> : n}
                </span>
                <span className={n === step ? "font-medium text-foreground" : "text-muted-foreground"}>{title}</span>
              </li>
            );
          })}
        </ol>
      </div>

      {!available && (
        <div className="flex gap-3 rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>Preview only: saving isn't switched on yet, so progress on this page is not kept.</p>
        </div>
      )}
      {record?.status === "active" && (
        <div className="flex gap-3 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
          <p>Your {targetYear} plan is already approved. This shows the details saved with it.</p>
        </div>
      )}

      <div className="flex gap-3 rounded-lg border border-border p-3 text-sm text-muted-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <p>
          {step <= 4
            ? "These details are filled in from what you already have. Changes you make here stay in this setup; your current income, paychecks and settings are not changed."
            : "This summary is built from your earlier answers. Nothing in your current income, paychecks or tax settings changes until you approve a plan, and approval isn't switched on yet."}
        </p>
      </div>

      <section className="space-y-3">
        {step === 1 && <CompaniesStep draft={draft} companies={(companies ?? []) as any} onChange={setEdited} />}
        {step === 2 && <IncomeStep draft={draft} companies={(companies ?? []) as any} onChange={setEdited} />}
        {step === 3 && <RetirementStep draft={draft} companies={(companies ?? []) as any} onChange={setEdited} />}
        {step === 4 && <TaxProfileStep draft={draft} onChange={setEdited} />}
        {step > 4 && <PlanSummaryStep draft={draft} companies={(companies ?? []) as any} onEditStep={move} />}
      </section>

      {step === TOTAL && (
        <p className="text-sm text-muted-foreground" data-testid="annual-setup-update-notice">
          Feel free to update your responses or financial information before January 1, {targetYear}, by visiting Settings → Annual
          Financial Setup. You can also make adjustments throughout the year as your financial situation changes.
        </p>
      )}

      <footer className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        <Button variant="ghost" onClick={saveAndExit} disabled={save.isPending} data-testid="annual-setup-save-exit">
          Save & Exit
        </Button>
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => move(step - 1)} disabled={step === 1 || save.isPending}>
            Back
          </Button>
          {step < TOTAL && (
            <Button className="flex-1 sm:flex-none" onClick={() => move(step + 1)} disabled={save.isPending}>
              Next
            </Button>
          )}
          {step === TOTAL && (
            // Approval stays off until its safeguards are verified; the summary above is what will be kept as the baseline.
            <Button className="flex-1 sm:flex-none" disabled title="Approving a plan isn't available yet" data-testid="annual-setup-approve">
              Approve {targetYear} plan
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}
