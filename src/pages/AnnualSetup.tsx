/**
 * Annual Financial Setup wizard (structure only). Five steps over the saved
 * draft model in src/lib/annualSetup.ts. Progress is saved to the setup
 * record's draft columns; active companies, schedules, paychecks and tax
 * settings are never changed here. Separate from first-time onboarding.
 */
import { useMemo } from "react";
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
  type SetupSource,
} from "@/lib/annualSetup";
import { getTodayLocalDateString } from "@/lib/localDate";

const TOTAL = ANNUAL_SETUP_STEPS.length;
const STEP_TITLES = ANNUAL_SETUP_STEPS.map((s) => s.replace(" and ", " & "));
const money = (v: number) => (Number(v) || 0).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const clampStep = (v: unknown) => Math.min(TOTAL, Math.max(1, Math.round(Number(v)) || 1));

const INCOME_TYPE_LABEL: Record<string, string> = { w2: "W-2 employer", "1099": "1099 business", k1: "K-1 business", other: "Other income" };
const ACTION_LABEL: Record<string, string> = {
  unchanged: "Continues unchanged",
  modify: "Changing",
  end: "Ending",
  new: "New",
  none: "No recurring pay planned yet",
};
const FREQUENCY_LABEL: Record<string, string> = { weekly: "Weekly", biweekly: "Every two weeks", semimonthly: "Twice a month", monthly: "Monthly", quarterly: "Quarterly", annual: "Yearly" };
const FILING_LABEL: Record<string, string> = {
  single: "Single",
  married_joint: "Married filing jointly",
  married_filing_jointly: "Married filing jointly",
  married_separate: "Married filing separately",
  married_filing_separately: "Married filing separately",
  head_of_household: "Head of household",
};

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium text-card-foreground">{value}</span>
    </div>
  );
}

function SourceCard({ source, children }: { source: SetupSource; children?: React.ReactNode }) {
  return (
    <div className="glass-card rounded-xl p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-card-foreground">{source.companyName || "Unnamed income"}</h3>
        <span className="text-xs text-muted-foreground">
          {INCOME_TYPE_LABEL[source.incomeType] ?? "Income"}{source.incomeType === "w2" && source.taxpayer === "spouse" ? " · Spouse" : ""}
        </span>
      </div>
      {children && <div className="mt-2 divide-y divide-border">{children}</div>}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="glass-card rounded-xl p-4 text-sm text-muted-foreground">{children}</p>;
}

function StepBody({ step, draft }: { step: number; draft: AnnualSetupDraft }) {
  const paid = draft.sources.filter((s) => s.action !== "none");
  if (step === 1) {
    return draft.sources.length === 0 ? (
      <Empty>No employers or businesses are saved yet. You can add them in Settings.</Empty>
    ) : (
      <>
        {draft.sources.map((s) => (
          <SourceCard key={s.key} source={s}>
            <Row label={`Plan for ${draft.targetYear}`} value={ACTION_LABEL[s.action] ?? "—"} />
          </SourceCard>
        ))}
      </>
    );
  }
  if (step === 2) {
    return paid.length === 0 ? (
      <Empty>No recurring pay continues into {draft.targetYear} yet.</Empty>
    ) : (
      <>
        {paid.map((s) => (
          <SourceCard key={s.key} source={s}>
            <Row label="Pay schedule" value={FREQUENCY_LABEL[s.payFrequency] ?? s.payFrequency ?? "—"} />
            <Row label={s.incomeType === "w2" ? "Gross pay each paycheck" : "Income each period"} value={money(s.grossPerPaycheck)} />
            {s.incomeType === "w2" && <Row label="Federal withholding each paycheck" value={money(s.fields.federal.amount)} />}
          </SourceCard>
        ))}
      </>
    );
  }
  if (step === 3) {
    const w2 = paid.filter((s) => s.incomeType === "w2");
    return w2.length === 0 ? (
      <Empty>No paychecks with retirement contributions continue into {draft.targetYear} yet.</Empty>
    ) : (
      <>
        {w2.map((s) => (
          <SourceCard key={s.key} source={s}>
            <Row label="Your contribution each paycheck" value={money(s.fields.retirement)} />
            <Row label="Employer contribution each paycheck" value={money(s.fields.employerRetirement)} />
          </SourceCard>
        ))}
      </>
    );
  }
  if (step === 4) {
    const p = draft.taxProfile;
    return (
      <div className="glass-card rounded-xl p-4">
        <div className="divide-y divide-border">
          <Row label="Filing status" value={FILING_LABEL[p.filingStatus] ?? p.filingStatus} />
          <Row label="Qualifying children" value={String(p.qualifyingChildrenCount)} />
          <Row label="Other dependents" value={String(p.otherDependentsCount)} />
          <Row label="State of residence" value={p.stateOfResidence || "Not set"} />
          <Row label="Deductions" value={p.deductionType === "itemized" ? `Itemized · ${money(p.itemizedDeductionAmount)}` : "Standard deduction"} />
        </div>
        <p className="mt-3 text-xs text-muted-foreground">{draft.taxProfileProvenance}</p>
      </div>
    );
  }
  return (
    <div className="glass-card rounded-xl p-4">
      <div className="divide-y divide-border">
        <Row label="Employers and businesses" value={String(draft.sources.length)} />
        <Row label="With recurring pay planned" value={String(paid.length)} />
      </div>
      <p className="mt-3 text-sm text-muted-foreground">
        Your full {draft.targetYear} plan summary and approval will appear here. Until you approve a plan, nothing in your
        current income, paychecks or tax settings changes.
      </p>
    </div>
  );
}

const STEP_INTRO = [
  "The employers and businesses you already have, carried forward so nothing is retyped.",
  "The recurring pay planned for each one.",
  "The retirement contributions planned from each paycheck.",
  "Your household tax details for the year.",
  "A review of the whole plan before anything is applied.",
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

  const draft = useMemo<AnnualSetupDraft>(() => {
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
        <p>These details are filled in from what you already have. Editing them here is coming soon; for now, changes are made in Settings and the Income Planner.</p>
      </div>

      <section className="space-y-3">
        <StepBody step={step} draft={draft} />
      </section>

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
        </div>
      </footer>
    </div>
  );
}
