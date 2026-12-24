/**
 * Annual Financial Setup wizard. Pages 1 to 4 are editable (draft only);
 * page 5 is the combined plan summary, where the plan is approved. Five steps over the saved
 * draft model in src/lib/annualSetup.ts. Progress is saved to the setup
 * record's draft columns; active companies, schedules and tax settings change
 * only through the approval request on page 5, never from editing. Separate from first-time onboarding.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, Check, Info, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useCompanies } from "@/contexts/CompanyContext";
import { useProjectedBonuses, useProjectedStreams } from "@/hooks/useProjectedIncome";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";
import { closedCompanyIdsOn } from "@/lib/companyClosure";
import { useAnnualSetupRecords, useApproveAnnualSetup, usePrepareAnnualSetupApproval, useSaveAnnualSetupDraft } from "@/hooks/useAnnualSetup";
import { plannerApprovalAllowed, plannerApprovalTitle, setupApprovalState, stableJson, type ApprovalPreparation } from "@/lib/annualSetupApproval";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
import { PlanSummaryStep, type PlanApprovalContext } from "@/components/annual-setup/PlanSummaryStep";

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

/** What approval will do in the Income Planner, in one sentence. */
function approvalSummary(prepared: ApprovalPreparation | null, year: number): string {
  const t = prepared?.transfer;
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = t ? [
    t.createdStreams > 0 ? `add ${count(t.createdStreams, "income schedule", "income schedules")}` : "",
    t.updatedStreams > 0 ? `update ${count(t.updatedStreams, "income schedule", "income schedules")}` : "",
    t.endedStreams > 0 ? `end ${count(t.endedStreams, "income schedule", "income schedules")}` : "",
    t.createdBonuses > 0 ? `add ${count(t.createdBonuses, "bonus", "bonuses")}` : "",
  ].filter(Boolean) : [];
  return parts.length > 0
    ? `This will ${parts.join(", ")} in your Income Planner and apply your ${year} tax details.`
    : `This will apply your ${year} tax details. Your Income Planner schedules stay as they are.`;
}

export default function AnnualSetup() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = getTodayLocalDateString();
  const thisYear = Number(today.slice(0, 4));

  const { available, records, isLoading: recordsLoading } = useAnnualSetupRecords();
  const { companies, reload: reloadCompanies, closurePeriods, loading: companiesLoading } = useCompanies();
  const { data: savedBonuses } = useProjectedBonuses();
  const { data: streams, isLoading: streamsLoading } = useProjectedStreams();
  const { data: taxSettings, isLoading: settingsLoading } = useTaxSettings();
  const { accessStatus } = useFeatureAccess();
  const plannerAccess = accessStatus("pageIncomePlanner");
  const save = useSaveAnnualSetupDraft();
  const prepareApproval = usePrepareAnnualSetupApproval();
  // All accounts can close their authorized companies after approval.
  const approvePlan = useApproveAnnualSetup({ reloadCompanies, canCloseCompanies: true });
  // The plan as page 5 shows it; approval sends exactly this.
  const [planContext, setPlanContext] = useState<PlanApprovalContext | null>(null);
  const onApprovalContext = useCallback((context: PlanApprovalContext | null) => setPlanContext(context), []);
  const [prepared, setPrepared] = useState<ApprovalPreparation | null>(null);
  const [approvalIssues, setApprovalIssues] = useState<string[]>([]);

  const requestedYear = Number(params.get("year"));
  const targetYear = requestedYear === thisYear || requestedYear === thisYear + 1
    ? requestedYear
    : resolveAnnualSetupTarget(today, records).targetYear;
  const record = records.find((r) => r.target_year === targetYear) ?? null;
  const step = clampStep(params.get("step") ?? record?.current_step ?? 1);
  const wizardRef = useRef<HTMLDivElement>(null);
  const navigationRef = useRef<HTMLElement>(null);
  const [navigationHeight, setNavigationHeight] = useState(100);
  const loading = recordsLoading || streamsLoading || settingsLoading || companiesLoading;
  const focusedSource = step === 2 ? params.get("source") : null;

  // The app scrolls inside <main>, not the browser window. Let employer deep
  // links keep their own scroll target after the step has mounted.
  useLayoutEffect(() => {
    if (loading || focusedSource) return;
    const scroller = wizardRef.current?.closest("main");
    if (scroller) scroller.scrollTo({ top: 0, behavior: "instant" });
    else window.scrollTo({ top: 0, behavior: "instant" });
  }, [step, targetYear, focusedSource, loading]);

  useLayoutEffect(() => {
    const bar = navigationRef.current;
    if (!bar) return;
    const measure = () => setNavigationHeight(Math.ceil(bar.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [loading, step]);

  const baseDraft = useMemo<AnnualSetupDraft>(() => {
    const ts: any = taxSettings ?? {};
    const fresh = prefillAnnualSetupDraft({
      targetYear,
      streams: streams ?? [],
      companies: (companies ?? []) as any,
      closedCompanyIds: closedCompanyIdsOn(closurePeriods ?? [], `${targetYear}-01-01`),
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
    return reconcileDraftWithSchedules(normalizeAnnualSetupDraft(saved, fresh), fresh, record?.active_inputs);
  }, [targetYear, streams, companies, taxSettings, record, closurePeriods]);

  // Edits live in the draft only; saved companies, schedules and paychecks are never written here.
  const [edited, setEdited] = useState<AnnualSetupDraft | null>(null);
  useEffect(() => { setEdited(null); }, [targetYear]);
  const draft = edited && edited.targetYear === targetYear ? edited : baseDraft;

  /** `sourceKey` opens that employer's withholding on page 2; any other move clears it. */
  const goTo = (next: number, sourceKey?: string, section?: string) =>
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set("year", String(targetYear));
      p.set("step", String(clampStep(next)));
      if (sourceKey && clampStep(next) === 2) p.set("source", sourceKey); else p.delete("source");
      // Which group of that employer's fields opens (default: withholding).
      if (sourceKey && section && clampStep(next) === 2) p.set("section", section); else p.delete("section");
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

  const move = async (next: number, sourceKey?: string, section?: string) => {
    if (await persist(next)) {
      goTo(next, sourceKey, section);
    }
  };

  const saveAndExit = async () => {
    if (await persist(step)) {
      if (available) toast.success(`Your ${targetYear} setup is saved. You can continue any time.`);
      navigate("/");
    }
  };

  const approving = save.isPending || prepareApproval.isPending || approvePlan.isPending;
  const unsaved = !record || stableJson(record.draft_inputs) !== stableJson(draft);
  // Approved means the saved revision is the approved one; saved changes still wait for approval.
  const approvalState = setupApprovalState(record, unsaved);
  const alreadyApproved = approvalState === "approved";
  // Approval needs the saved setup (database change 0012), a finished summary and nothing left to fix.
  const canApprove = plannerApprovalAllowed(plannerAccess) && available && !!planContext && planContext.draft === draft && planContext.blockingCount === 0
    && (planContext.baseline != null || record?.status === "active") && !alreadyApproved && !approving;

  /** Save what is on screen, then check it against every safeguard. Nothing is applied yet. */
  const reviewApproval = async () => {
    if (!canApprove || !planContext) return;
    setApprovalIssues([]);
    try {
      // The revision the user is looking at; saving their latest changes makes a new one.
      const savedNow = unsaved
        ? await save.mutateAsync({ existingId: record?.id ?? null, targetYear, currentStep: TOTAL, draft })
        : { id: record!.id, revision: record!.revision };
      if (!savedNow) throw new Error("not saved");
      const result = await prepareApproval.mutateAsync({
        setupId: savedNow.id, reviewedRevision: savedNow.revision, draft, staged: planContext.staged, baseline: planContext.baseline,
        savedStreams: streams ?? [], savedBonuses: savedBonuses ?? [],
      });
      if (!result.canActivate) {
        setApprovalIssues([...result.blockers, ...(result.ready ? result.pending : [])].map((b) => b.message));
        return;
      }
      setPrepared(result);
    } catch {
      setApprovalIssues(["Your plan could not be checked. Nothing was changed. Please try again."]);
    }
  };

  const confirmApproval = async () => {
    const request = prepared;
    setPrepared(null);
    if (!request) return;
    const outcome = await approvePlan.mutateAsync(request);
    if (outcome.ok === true) {
      setEdited(null);
      toast.success(`Your ${targetYear} plan is approved. Your Income Planner and tax estimates are updated.`);
      const r = outcome.removals;
      if (r?.deleted.length) toast.success(`Deleted: ${r.deleted.join(", ")}.`);
      for (const c of r?.closed ?? []) toast.success(`${c.name} has past records, so it stays in your history and is closed from ${c.closeOn}.`);
      for (const k of r?.kept ?? []) toast.warning(`${k.name} was not deleted: ${k.reason}.`);
      return;
    }
    setApprovalIssues([outcome.message]);
  };

  if (recordsLoading || streamsLoading || settingsLoading || companiesLoading) {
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
    <div ref={wizardRef} data-testid="annual-setup-wizard" className="mx-auto max-w-3xl space-y-5" style={{ paddingBottom: navigationHeight + 16 }}>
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
          <p>
            {approvalState === "approved"
              ? `Your ${targetYear} plan is already approved. This shows the details saved with it.`
              : approvalState === "saved_changes"
                ? `Your ${targetYear} plan is approved, but the changes saved here are not part of it yet. They apply once you approve the plan again.`
                : `Your ${targetYear} plan is approved. Changes you make here apply once you approve the plan again.`}
          </p>
        </div>
      )}

      <div className="flex gap-3 rounded-lg border border-border p-3 text-sm text-muted-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <p>
          {step <= 4
            ? "These details are filled in from what you already have. Changes you make here stay in this setup; your current income, paychecks and settings are not changed."
            : "This summary is built from your earlier answers. Nothing in your current income, paychecks or tax settings changes until you approve the plan."}
        </p>
      </div>

      <section className="space-y-3">
        {step === 1 && <CompaniesStep draft={draft} companies={(companies ?? []) as any} onChange={setEdited} canCloseCompanies />}
        {step === 2 && <IncomeStep draft={draft} companies={(companies ?? []) as any} onChange={setEdited} />}
        {step === 3 && <RetirementStep draft={draft} companies={(companies ?? []) as any} onChange={setEdited} onEdit={(key) => move(2, key, "deductions")} />}
        {step === 4 && <TaxProfileStep draft={draft} onChange={setEdited} />}
        {step > 4 && <PlanSummaryStep draft={draft} companies={(companies ?? []) as any} onEditStep={move} onApprovalContext={onApprovalContext} onChange={setEdited} />}
      </section>

      {step === TOTAL && (
        <p className="text-sm text-muted-foreground" data-testid="annual-setup-update-notice">
          Feel free to update your responses or financial information before January 1, {targetYear}, by visiting Settings → Annual
          Financial Setup. You can also make adjustments throughout the year as your financial situation changes.
        </p>
      )}

      {step === TOTAL && approvalIssues.length > 0 && (
        <div className="flex gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm" role="alert" data-testid="annual-setup-approval-issues">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
          <div>
            <p className="font-medium text-foreground">Your plan was not approved</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">{approvalIssues.map((m, n) => <li key={n}>{m}</li>)}</ul>
          </div>
        </div>
      )}

      <footer ref={navigationRef} aria-label="Annual Setup navigation" data-testid="annual-setup-navigation"
        className="fixed bottom-0 left-0 right-0 z-30 border-t border-border bg-card shadow-[0_-2px_8px_rgba(0,0,0,0.06)] lg:left-60"
        style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 0.75rem)", paddingLeft: "max(env(safe-area-inset-left, 0px), 1rem)", paddingRight: "max(env(safe-area-inset-right, 0px), 1rem)" }}>
        <div className="mx-auto grid max-w-3xl grid-cols-[1fr_auto_1fr] items-stretch gap-2 pt-3 sm:flex sm:items-center">
          <Button variant="outline" className="min-h-10 sm:min-w-24" onClick={() => move(step - 1)} disabled={step === 1 || save.isPending}>
            Back
          </Button>
          <Button variant="ghost" className="min-h-10 px-2 sm:px-4" onClick={saveAndExit} disabled={save.isPending} data-testid="annual-setup-save-exit">
            Save & Exit
          </Button>
          {step < TOTAL && (
            <Button className="min-h-10 sm:ml-auto sm:min-w-24" onClick={() => move(step + 1)} disabled={save.isPending}>
              Next
            </Button>
          )}
          {step === TOTAL && (
            // Enabled only when the setup can be saved and the summary shows nothing to fix; every safeguard runs again on click.
            <Button
              className="h-auto min-h-10 whitespace-normal px-2 py-2 text-center leading-tight sm:ml-auto sm:px-4"
              disabled={!canApprove}
              title={plannerApprovalTitle(plannerAccess) ?? (!available ? "Approving a plan isn't available yet" : alreadyApproved ? "This plan is already approved" : undefined)}
              onClick={reviewApproval}
              data-testid="annual-setup-approve"
            >
              {approving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
              Approve {targetYear} plan
            </Button>
          )}
        </div>
      </footer>

      <AlertDialog open={!!prepared} onOpenChange={(open) => { if (!open) setPrepared(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Approve your {targetYear} plan?</AlertDialogTitle>
            <AlertDialogDescription>
              {approvalSummary(prepared, targetYear)}
              {prepared?.companyRemovals.length ? ` It also removes ${prepared.companyRemovals.map((c) => c.companyName).join(", ")}: a company with past records is kept in your history instead of being deleted.` : ""}
              {" "}Paychecks already recorded and earlier years are not changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmApproval} data-testid="annual-setup-approve-confirm">Approve plan</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
