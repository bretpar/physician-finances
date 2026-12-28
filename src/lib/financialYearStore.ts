/**
 * Shared financial-year selection.
 *
 * One selected tax year for every financial page (Dashboard, Income,
 * Business, Planner, Tax Savings, Tax Overview, Reports). Kept in memory for
 * the open app only: every fresh open starts on the user's current local
 * calendar year, and navigating between pages keeps the selection.
 *
 * No tax math lives here — pages pass the year into the existing
 * calculations through `buildTaxYearContext`.
 */
import { useMemo, useSyncExternalStore } from "react";
import { buildTaxYearContext, currentTaxYear, type TaxYearContext, type TaxYearPosition } from "@/lib/taxYearContext";
import { isTaxYearSupported, SUPPORTED_TAX_YEARS } from "@/lib/taxBrackets";
import { subscribeLocalToday, useLocalToday } from "@/lib/localDateStore";

/** null = follow the current local calendar year (also across midnight on Dec 31). */
let selected: number | null = null;
const listeners = new Set<() => void>();

export function getSelectedFinancialYear(): number {
  return selected ?? currentTaxYear();
}

export function setSelectedFinancialYear(year: number | null): void {
  const next = year != null && Number.isInteger(year) && year !== currentTaxYear() ? year : null;
  if (next === selected) return;
  selected = next;
  for (const l of listeners) l();
}

/** Back to the current calendar year (sign-out, tests). */
export function resetSelectedFinancialYear(): void {
  setSelectedFinancialYear(null);
}

/**
 * The local date changed (midnight, or the app resumed on a later day).
 * A selected year that has become the current year (a 2027 plan on Jan 1)
 * returns to "follow the current year"; a deliberately selected earlier year
 * is kept. Every reader is told to look again either way.
 */
export function handleLocalDateChange(): void {
  if (selected != null && selected === currentTaxYear()) selected = null;
  for (const l of [...listeners]) l();
}
subscribeLocalToday(handleLocalDateChange);

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/**
 * Years offered by the selector, newest first: next year once its federal
 * rules are published, the current year, and earlier years back to the first
 * year with rules. Extra years (for example ones that hold saved records)
 * can be merged in by the caller.
 */
export function financialYearOptions(thisYear: number = currentTaxYear(), extraYears: readonly number[] = []): number[] {
  const years = new Set<number>([thisYear]);
  if (isTaxYearSupported(thisYear + 1)) years.add(thisYear + 1);
  const earliest = Math.min(...SUPPORTED_TAX_YEARS);
  for (let y = thisYear - 1; y >= earliest; y--) years.add(y);
  for (const y of extraYears) if (Number.isInteger(y) && y > 1900 && y <= thisYear + 1) years.add(y);
  return [...years].sort((a, b) => b - a);
}

export const FINANCIAL_YEAR_POSITION_LABEL: Record<TaxYearPosition, string> = {
  past: "Past year · recorded actuals",
  current: "Current year",
  future: "Future year · projection",
};

/** Year a quarterly view should open on for a tax year: today's quarter when
 *  the year is running, Q4 once it is finished, Q1 before it starts. */
export function defaultQuarterForYear(ctx: TaxYearContext, currentQuarter: 1 | 2 | 3 | 4): 1 | 2 | 3 | 4 {
  return ctx.position === "past" ? 4 : ctx.position === "future" ? 1 : currentQuarter;
}

export function useSelectedFinancialYear(): number {
  return useSyncExternalStore(subscribe, getSelectedFinancialYear, getSelectedFinancialYear);
}

export function useFinancialYear(): { year: number; setYear: (y: number) => void; context: TaxYearContext; position: TaxYearPosition; isCurrent: boolean } {
  const year = useSelectedFinancialYear();
  const today = useLocalToday();
  const context = useMemo(() => buildTaxYearContext({ taxYear: year, today }), [year, today]);
  return { year, setYear: setSelectedFinancialYear, context, position: context.position, isCurrent: context.position === "current" };
}
