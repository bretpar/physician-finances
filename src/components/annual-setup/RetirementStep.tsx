/**
 * Annual Financial Setup, page 3: the year's retirement picture. Annual
 * projections, limits, remaining room and contributions made outside regular
 * payroll, all read from the same staged plan page 2 prices. Recurring
 * contribution amounts are entered once, on page 2 (Benefits and deductions);
 * each card links back to that employer's fields. Elections are never capped:
 * contributions above a limit are shown as anticipated excess, with the
 * existing suggestion to lower them.
 */
import { AlertTriangle, Pencil } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import {
  resolveSetupPaycheck, setupEmployerFsa,
  type AnnualSetupDraft, type SetupCompany, type SetupPaycheckPreview, type SetupSource,
} from "@/lib/annualSetup";
import { applySetupDeferralAdjustment, removeSetupDeferralAdjustment } from "@/lib/annualSetupEdits";
import type { RetirementLimitBucket, SetupRetirementSourceYear, SetupRetirementSummary } from "@/lib/annualSetupRetirement";
import { setupEmployerFundingHint } from "./RetirementInputs";
import { PreviewRow, SETUP_INCOME_TYPE_LABEL, setupMoney, SourceSection } from "./SetupFields";
import { useStagedSetupYear } from "./useStagedSetupYear";

const money2 = (v: number) => setupMoney(v, 2);
const shortDate = (iso: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "no date yet";

interface Props {
  draft: AnnualSetupDraft;
  companies: ReadonlyArray<SetupCompany>;
  onChange: (next: AnnualSetupDraft) => void;
  /** Opens that employer's Benefits and deductions on page 2, where the amounts are entered. */
  onEdit?: (sourceKey: string) => void;
}

export function RetirementStep({ draft, companies, onChange, onEdit }: Props) {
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
            onEdit={onEdit ? () => onEdit(s.key) : undefined}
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

function RetirementSource({ source, year, company, paycheck, yearRow, fundingNotes, adjustment, onEdit, onRemoveAdjustment }: {
  source: SetupSource;
  year: number;
  company: SetupCompany | null;
  paycheck: SetupPaycheckPreview;
  yearRow: SetupRetirementSourceYear | null;
  fundingNotes?: string | null;
  adjustment: { effectiveDate: string; perPaycheck: number } | null;
  onEdit?: () => void;
  onRemoveAdjustment: () => void;
}) {
  const isW2 = source.incomeType === "w2";
  const each = isW2 ? "paycheck" : "period";
  const who = isW2 ? (source.taxpayer === "spouse" ? " · Spouse" : " · You") : "";
  const { hint: employerFundingHint } = useMemo(() => setupEmployerFundingHint({ source, company, fundingNotes }), [source, company, fundingNotes]);
  const mandatoryPerPaycheck = paycheck.pension;
  const mandatoryTax = paycheck.pensionPreTax > 0 ? "pre-tax" : "post-tax";

  return (
    <div className="[&>div>button]:flex-wrap [&>div>button>span:last-child]:w-full sm:[&>div>button>span:last-child]:w-auto [&>div>button>span:last-child]:justify-between [&>div>button>span:last-child>span]:whitespace-pre-line">
      <SourceSection
        testId={`setup-retirement-${source.key}`}
        title={source.companyName}
        subtitle={`${SETUP_INCOME_TYPE_LABEL[source.incomeType] ?? "Income"}${who}`}
        summary={`${money2(paycheck.retirement)} / ${each}${yearRow ? `\n${setupMoney(yearRow.employee)} employee / year · ${setupMoney(yearRow.employer)} employer / year` : ""}`}
        defaultOpen={false}
        compact
      >
        <div className="rounded-lg border border-border p-3" data-testid="setup-retirement-annual-preview">
          <p className="text-xs font-medium text-muted-foreground">All of {year}</p>
          {yearRow ? (
            <div className="mt-1 divide-y divide-border">
              <PreviewRow label="Employee contributions" value={setupMoney(yearRow.employee)} strong />
              <PreviewRow label={isW2 ? "Employer contributions" : "Employer / business contributions"} value={setupMoney(yearRow.employer)} strong />
              {yearRow.outsidePayroll > 0 && (
                <PreviewRow label={`Of these, contributed outside regular ${isW2 ? "payroll" : "payments"} (funded separately)`} value={setupMoney(yearRow.outsidePayroll)} />
              )}
              {yearRow.mandatory > 0 && (
                <PreviewRow label={`Mandatory employee retirement / pension (${yearRow.mandatoryPreTax > 0 ? "pre-tax" : "post-tax"})`} value={setupMoney(yearRow.mandatory)} />
              )}
              {yearRow.employerPension > 0 && <PreviewRow label="Employer pension funding" value={setupMoney(yearRow.employerPension)} />}
            </div>
          ) : <p className="mt-2 text-xs text-muted-foreground">Year totals appear once the pay on Page 2 is complete.</p>}
          {yearRow && yearRow.mandatory > 0 && (
            <p className="mt-2 text-xs text-muted-foreground" data-testid="setup-retirement-mandatory-note">
              Mandatory contributions are separate from the 401(k) limits above and are not counted in them.
            </p>
          )}
        </div>

        <div className="divide-y divide-border" data-testid="setup-retirement-per-paycheck">
          <PreviewRow label={`Your contribution each ${each}`} value={money2(paycheck.retirement)} />
          <PreviewRow label={`${isW2 ? "Employer" : "Employer / business"} contribution each ${each}`} value={money2(paycheck.employerRetirement)} />
          {mandatoryPerPaycheck > 0 && <PreviewRow label={`Mandatory retirement / pension each paycheck (${mandatoryTax})`} value={money2(mandatoryPerPaycheck)} />}
        </div>
        {paycheck.employerRetirement > 0 && <p className="text-xs text-muted-foreground">{employerFundingHint}</p>}

        {adjustment && (
          <div className="flex items-start justify-between gap-3 rounded-lg border border-primary/20 bg-primary/5 p-3" data-testid="setup-retirement-adjustment">
            <p className="text-sm text-card-foreground">
              From {shortDate(adjustment.effectiveDate)}, your contribution becomes {money2(adjustment.perPaycheck)} each paycheck. Earlier paychecks keep {money2(paycheck.retirement)}.
            </p>
            <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={onRemoveAdjustment}>Undo</Button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">Recurring contributions are entered on Page 2, under Benefits and deductions.</p>
          {onEdit && (
            <Button type="button" variant="outline" size="sm" onClick={onEdit} data-testid="setup-retirement-edit">
              <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Edit on Page 2
            </Button>
          )}
        </div>
      </SourceSection>
    </div>
  );
}
