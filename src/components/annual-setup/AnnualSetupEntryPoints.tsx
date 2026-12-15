/**
 * Entry points to Annual Financial Setup: the Dashboard invitation, the
 * Settings row and the Income Planner link. Each renders nothing while the
 * setup record is unavailable, so no control leads to a dead end.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { CalendarCheck, ChevronRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAnnualSetupRecords } from "@/hooks/useAnnualSetup";
import { annualSetupCopy, resolveAnnualSetupTarget } from "@/lib/annualSetup";
import { getTodayLocalDateString } from "@/lib/localDate";

const DISMISS_DAYS = 7;
const dismissKey = (year: number) => `paycheckmd-annual-setup-dismissed-${year}`;

function isDismissed(year: number, today: string): boolean {
  try {
    const at = localStorage.getItem(dismissKey(year));
    if (!at) return false;
    const days = (new Date(`${today}T12:00:00`).getTime() - new Date(`${at}T12:00:00`).getTime()) / 86_400_000;
    return days >= 0 && days < DISMISS_DAYS;
  } catch {
    return false;
  }
}

export const annualSetupPath = (year: number) => `/annual-setup?year=${year}`;

/** Compact Dashboard invitation, shown from December 15 or while a draft is unfinished. */
export function AnnualSetupInvitation() {
  const today = getTodayLocalDateString();
  const { available, records } = useAnnualSetupRecords();
  const target = resolveAnnualSetupTarget(today, records);
  const [hidden, setHidden] = useState(() => isDismissed(target.targetYear, today));
  if (!available || !target.invite || hidden || isDismissed(target.targetYear, today)) return null;
  const copy = annualSetupCopy(target.targetYear, today, target.hasDraft);
  const dismiss = () => {
    try { localStorage.setItem(dismissKey(target.targetYear), today); } catch { /* session only */ }
    setHidden(true);
  };
  return (
    <section data-testid="annual-setup-invitation" className="relative rounded-xl border border-primary/20 bg-primary/5 p-4 pr-10">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">{copy.heading}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{copy.explanation} This is optional.</p>
        </div>
        <Button asChild size="sm" className="shrink-0">
          <Link to={annualSetupPath(target.targetYear)}>{copy.button}</Link>
        </Button>
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Hide for now"
        className="absolute right-2 top-2 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </section>
  );
}

/** Permanent Settings row. */
export function AnnualSetupSettingsLink() {
  const today = getTodayLocalDateString();
  const { available, records } = useAnnualSetupRecords();
  if (!available) return null;
  const target = resolveAnnualSetupTarget(today, records);
  return (
    <nav aria-label="Annual Financial Setup" className="glass-card rounded-xl overflow-hidden">
      <Link
        data-testid="settings-annual-setup-link"
        to={annualSetupPath(target.targetYear)}
        className="flex items-center gap-3 px-4 py-3 min-h-[56px] hover:bg-muted/50 transition-colors"
      >
        <CalendarCheck className="h-4 w-4 text-primary flex-shrink-0" aria-hidden />
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold text-card-foreground">Annual Financial Setup</span>
          <span className="block text-xs text-muted-foreground truncate">
            Review employers, paychecks, retirement and tax details for {target.targetYear}
          </span>
        </span>
        <ChevronRight className="h-4 w-4 text-muted-foreground flex-shrink-0" aria-hidden />
      </Link>
    </nav>
  );
}

/** Income Planner link for the year being planned (current or upcoming years only). */
export function AnnualSetupPlannerLink({ year }: { year: number }) {
  const today = getTodayLocalDateString();
  const { available, records } = useAnnualSetupRecords();
  if (!available || year < Number(today.slice(0, 4))) return null;
  const record = records.find((r) => r.target_year === year);
  const verb = !record ? "Start" : record.status === "active" ? "Review" : "Continue";
  return (
    <Link
      data-testid="planner-annual-setup-link"
      to={annualSetupPath(year)}
      className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
    >
      <CalendarCheck className="h-4 w-4" aria-hidden />
      {verb} {year} Annual Financial Setup
    </Link>
  );
}
