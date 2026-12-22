// Canonical dated-paycheck payroll tax walk, shared by the app (src/) and the
// scheduled conversion job. Pure: no imports, no Deno or browser APIs.
//
// One rule for Social Security, Medicare and Additional Medicare on a planned
// paycheck: each employer is walked in pay-date order from its own recorded
// year-to-date wages.
//   • Social Security stops at the year's wage base, per employer.
//   • Regular Medicare never stops.
//   • The employer adds 0.9% only on its own wages above $200,000.
// Saved amounts are respected: a paycheck with its own saved Social Security
// or Medicare keeps it until a limit changes it; `fixed` paychecks (edited by
// hand, bonuses, unclassified totals) are never changed and only add wages.

export const EMPLOYEE_SOCIAL_SECURITY_RATE = 0.062;
export const REGULAR_MEDICARE_RATE = 0.0145;
export const ADDITIONAL_MEDICARE_RATE = 0.009;
export const EMPLOYER_ADDITIONAL_MEDICARE_THRESHOLD = 200000;

/** Annual Social Security wage base. Parity-tested against the app's tax-year tables. */
export const SOCIAL_SECURITY_WAGE_BASES: Record<number, number> = {
  2025: 176100,
  2026: 184500,
  2027: 192300,
};

/** Wage base for a year, or null when that year's rules are not published (never substituted). */
export function socialSecurityWageBaseFor(year: number): number | null {
  return SOCIAL_SECURITY_WAGE_BASES[year] ?? null;
}

const pos = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const cents = (n: number) => Math.round(n * 100) / 100;

/** Social Security / Medicare wages of one paycheck: gross minus Section 125 amounts (FSA inside other pre-tax, payroll HSA, designated pre-tax premiums). */
export function occurrenceFicaWages(o: {
  gross: number;
  otherPreTax?: number;
  fsaTotal?: number;
  hsa?: number;
  healthcare?: number;
  healthcarePretax?: boolean;
}): number {
  const section125 = Math.min(pos(o.otherPreTax), pos(o.fsaTotal)) + pos(o.hsa) + (o.healthcarePretax ? pos(o.healthcare) : 0);
  return Math.max(0, pos(o.gross) - section125);
}

export interface PayrollWalkEmployer {
  key: string;
  /** Recorded Social Security / Medicare wages already paid this year. */
  actualWages?: number;
  /** Social Security recorded as withheld on those paychecks. */
  actualSocialSecurityWithheld?: number;
}

export interface PayrollWalkPaycheck {
  id?: string;
  date: string;
  employerKey: string;
  ficaWages: number;
  /** Saved per-paycheck Social Security. Omitted = estimate 6.2% of wages. 0 = none classified. */
  savedSocialSecurity?: number | null;
  /** Saved per-paycheck regular Medicare. Omitted = estimate 1.45% of wages. 0 = none classified. */
  savedMedicare?: number | null;
  /** Amounts entered for this one paycheck: kept exactly, wages still count toward the limits. */
  fixed?: boolean;
  /** Only Social Security was entered for this paycheck; Medicare stays calculated. */
  fixedSocialSecurity?: boolean;
  /** Only Medicare was entered for this paycheck; Social Security stays calculated. */
  fixedMedicare?: boolean;
}

export interface PayrollWalkRow {
  id?: string;
  date: string;
  employerKey: string;
  ficaWages: number;
  socialSecurityWages: number;
  socialSecurity: number;
  /** Regular Medicare only. */
  medicare: number;
  additionalMedicare: number;
  /** True when this employer's Social Security wages reached the base on or before this paycheck. */
  socialSecurityCeilingReached: boolean;
}

export interface PayrollWalkEmployerState {
  key: string;
  wages: number;
  socialSecurityWages: number;
  actualSocialSecurityWithheld: number;
  projectedSocialSecurityWithheld: number;
  socialSecurityStopsOn: string | null;
  medicareWithheld: number;
  additionalMedicareWithheld: number;
}

export function walkPayrollTax(input: {
  wageBase: number;
  employers?: ReadonlyArray<PayrollWalkEmployer>;
  paychecks: ReadonlyArray<PayrollWalkPaycheck>;
}): { paychecks: PayrollWalkRow[]; employers: PayrollWalkEmployerState[] } {
  const wageBase = pos(input.wageBase);
  const maximum = cents(wageBase * EMPLOYEE_SOCIAL_SECURITY_RATE);
  type State = PayrollWalkEmployerState & { estimatedWages: number; estimatedWithheld: number };
  const states = new Map<string, State>();
  const employer = (key: string): State => {
    let e = states.get(key);
    if (!e) {
      e = {
        key, wages: 0, socialSecurityWages: 0, actualSocialSecurityWithheld: 0,
        projectedSocialSecurityWithheld: 0, socialSecurityStopsOn: null,
        medicareWithheld: 0, additionalMedicareWithheld: 0, estimatedWages: 0, estimatedWithheld: 0,
      };
      states.set(key, e);
    }
    return e;
  };

  for (const b of input.employers ?? []) {
    const e = employer(b.key);
    const wages = pos(b.actualWages);
    e.wages += wages;
    e.socialSecurityWages = Math.min(wageBase, e.socialSecurityWages + wages);
    // An employer may not keep more than the annual maximum.
    e.actualSocialSecurityWithheld = Math.min(maximum, e.actualSocialSecurityWithheld + pos(b.actualSocialSecurityWithheld));
  }

  const ordered = input.paychecks
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.date.localeCompare(b.p.date) || a.i - b.i);
  const rows: PayrollWalkRow[] = [];
  for (const { p } of ordered) {
    const e = employer(p.employerKey);
    const wages = pos(p.ficaWages);
    const ssWages = Math.min(wages, Math.max(0, wageBase - e.socialSecurityWages));
    const room = Math.max(0, cents(maximum - e.actualSocialSecurityWithheld - e.projectedSocialSecurityWithheld));
    const reached = wages > 0 && ssWages < wages;

    const fixedSocialSecurity = !!p.fixed || !!p.fixedSocialSecurity;
    const fixedMedicare = !!p.fixed || !!p.fixedMedicare;

    let ss: number;
    if (fixedSocialSecurity) {
      ss = pos(p.savedSocialSecurity);
    } else if (p.savedSocialSecurity == null) {
      // Cumulative rounding: estimated withholding always sums to 6.2% of estimated wages.
      ss = Math.max(0, Math.min(cents(cents((e.estimatedWages + ssWages) * EMPLOYEE_SOCIAL_SECURITY_RATE) - e.estimatedWithheld), room));
      e.estimatedWages += ssWages;
      e.estimatedWithheld = cents(e.estimatedWithheld + ss);
    } else if (pos(p.savedSocialSecurity) <= 0 || wages <= 0) {
      ss = 0;
    } else if (!reached) {
      ss = Math.min(pos(p.savedSocialSecurity), room);
    } else {
      const share = cents(pos(p.savedSocialSecurity) * ssWages / wages);
      // On the paycheck that reaches the base, absorb cent drift so the
      // employer's total lands exactly on the annual maximum.
      ss = ssWages > 0 && room - share >= 0 && room - share <= 0.05 ? room : Math.min(share, room);
    }
    ss = cents(ss);

    const overBefore = Math.max(0, e.wages - EMPLOYER_ADDITIONAL_MEDICARE_THRESHOLD);
    const overAfter = Math.max(0, e.wages + wages - EMPLOYER_ADDITIONAL_MEDICARE_THRESHOLD);
    let additionalMedicare = cents(cents(overAfter * ADDITIONAL_MEDICARE_RATE) - cents(overBefore * ADDITIONAL_MEDICARE_RATE));
    let medicare: number;
    if (fixedMedicare) {
      medicare = pos(p.savedMedicare);
      additionalMedicare = 0;
    } else if (p.savedMedicare == null) {
      medicare = cents(wages * REGULAR_MEDICARE_RATE);
    } else if (pos(p.savedMedicare) <= 0) {
      medicare = 0;
      additionalMedicare = 0;
    } else {
      medicare = cents(pos(p.savedMedicare));
    }

    if (reached && !e.socialSecurityStopsOn) e.socialSecurityStopsOn = p.date;
    e.socialSecurityWages += ssWages;
    e.wages += wages;
    e.projectedSocialSecurityWithheld = cents(e.projectedSocialSecurityWithheld + ss);
    e.medicareWithheld = cents(e.medicareWithheld + medicare);
    e.additionalMedicareWithheld = cents(e.additionalMedicareWithheld + additionalMedicare);

    rows.push({
      id: p.id, date: p.date, employerKey: p.employerKey, ficaWages: wages,
      socialSecurityWages: ssWages, socialSecurity: ss, medicare, additionalMedicare,
      socialSecurityCeilingReached: reached,
    });
  }

  return {
    paychecks: rows,
    employers: [...states.values()].map(({ estimatedWages: _w, estimatedWithheld: _h, ...e }) => e),
  };
}

/**
 * A planned paycheck's saved Social Security / Medicare as the walk reads them.
 * A calculated amount with nothing saved is `null` (the standard rate, through
 * the employer's limits), never "none":
 *   • one explicitly left calculated on an edit or copy (`automatic`), or
 *   • an unedited schedule that saves neither amount.
 * A typed-in amount (`fixed…`) keeps its value, $0 included, and a schedule
 * that saves one of the two keeps the other's $0. The single rule for the
 * Planner, the forecast reconciliation and the scheduled job.
 */
export function plannedSavedPayrollAmounts(input: {
  socialSecurity: unknown;
  medicare: unknown;
  fixedSocialSecurity: boolean;
  fixedMedicare: boolean;
  automatic?: { socialSecurity?: boolean; medicare?: boolean };
}): { savedSocialSecurity: number | null; savedMedicare: number | null } {
  const ss = pos(input.socialSecurity), medicare = pos(input.medicare);
  const neitherSaved = !input.fixedSocialSecurity && !input.fixedMedicare && ss <= 0 && medicare <= 0;
  return {
    savedSocialSecurity: !input.fixedSocialSecurity && ss <= 0 && (neitherSaved || !!input.automatic?.socialSecurity) ? null : ss,
    savedMedicare: !input.fixedMedicare && medicare <= 0 && (neitherSaved || !!input.automatic?.medicare) ? null : medicare,
  };
}

/**
 * One planned paycheck priced from its employer's year-to-date position.
 * Returns the paycheck's Social Security, Medicare (including the 0.9%) and
 * the change in take-home pay against its saved amounts.
 */
export function pricePlannedPaycheck(input: {
  wageBase: number;
  employer?: PayrollWalkEmployer;
  paycheck: PayrollWalkPaycheck;
}): { socialSecurity: number; medicare: number; additionalMedicare: number; takeHomeChange: number; socialSecurityCeilingReached: boolean } {
  const key = input.paycheck.employerKey;
  const row = walkPayrollTax({
    wageBase: input.wageBase,
    employers: input.employer ? [{ ...input.employer, key }] : [],
    paychecks: [input.paycheck],
  }).paychecks[0];
  const medicare = cents(row.medicare + row.additionalMedicare);
  const takeHomeChange = cents(
    (pos(input.paycheck.savedSocialSecurity) - row.socialSecurity) + (pos(input.paycheck.savedMedicare) - medicare),
  );
  return {
    socialSecurity: row.socialSecurity, medicare, additionalMedicare: row.additionalMedicare,
    takeHomeChange, socialSecurityCeilingReached: row.socialSecurityCeilingReached,
  };
}

/* ─── Recurring pay dates ─── */

function plusDays(d: Date, n: number): Date {
  const r = new Date(d.getTime());
  r.setDate(r.getDate() + n);
  return r;
}

/** Month arithmetic that keeps the day when it exists and otherwise uses the month's last day (Jan 31 → Feb 28). */
function plusMonths(d: Date, n: number): Date {
  const day = d.getDate();
  const r = new Date(d.getTime());
  r.setDate(1);
  r.setMonth(r.getMonth() + n);
  const lastDay = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate();
  r.setDate(Math.min(day, lastDay));
  return r;
}

/** The pay date after `current`. The single recurrence rule for the Planner and the scheduled job. */
export function nextRecurringPayDate(current: Date, frequency: string, customDays?: number | null): Date {
  switch (frequency) {
    case "weekly": return plusDays(current, 7);
    case "biweekly": return plusDays(current, 14);
    case "monthly": return plusMonths(current, 1);
    case "quarterly": return plusMonths(current, 3);
    case "annual": return plusMonths(current, 12);
    case "custom": return plusDays(current, customDays || 14);
    default: return plusDays(current, 14);
  }
}

export const addRecurringMonths = plusMonths;

/* ─── Employer and taxpayer identity ─── */

/**
 * Social Security wages are counted per employer, per person and per calendar
 * year. One accumulator key = one employer for one taxpayer; the year is the
 * walk itself. Two spouses at the same employer never share a wage base, and
 * every schedule of one person at one employer does.
 */
export type PayrollTaxpayer = "primary" | "spouse";

/** The employer's saved "who works here" wins; otherwise the record's own W-2 type. */
export function resolvePayrollTaxpayer(role: unknown, subtype?: unknown): PayrollTaxpayer {
  if (role === "spouse" || role === "primary") return role;
  return String(subtype ?? "").toLowerCase().trim() === "w2_partner" ? "spouse" : "primary";
}

export function payrollAccumulatorKey(employerId: string, taxpayer: PayrollTaxpayer): string {
  return taxpayer === "spouse" ? `${employerId}::spouse` : employerId;
}

export function payrollTaxpayerOfKey(key: string): PayrollTaxpayer {
  return key.endsWith("::spouse") ? "spouse" : "primary";
}

const normalizedName = (v: unknown) => String(v ?? "").trim().toLowerCase();

/**
 * One employer id for recorded paychecks and planned occurrences alike:
 * the saved company id, else the single known company with exactly that
 * name, else the name itself. Similar or shared names are never merged.
 */
export function buildPayrollEmployerIdentity(
  known: ReadonlyArray<{ id?: string | null; name?: string | null; role?: unknown }>,
) {
  const idsByName = new Map<string, Set<string>>();
  const roles = new Map<string, unknown>();
  for (const k of known) {
    if (!k.id) continue;
    const name = normalizedName(k.name);
    if (name) {
      if (!idsByName.has(name)) idsByName.set(name, new Set());
      idsByName.get(name)!.add(String(k.id));
    }
    if (k.role === "primary" || k.role === "spouse") roles.set(String(k.id), k.role);
  }
  return {
    employerId(sourceId: unknown, name: unknown): string {
      if (sourceId) return String(sourceId);
      const n = normalizedName(name);
      const ids = n ? idsByName.get(n) : undefined;
      return ids && ids.size === 1 ? [...ids][0] : `name::${n || "unknown"}`;
    },
    role(employerId: string): unknown {
      return roles.get(employerId) ?? null;
    },
  };
}

/* ─── Single-paycheck edits ─── */

const PAYROLL_TREATMENT_NOTE = /\n?\[paycheckmd-payroll:(?:auto(?:-ss|-medicare)?|manual)\]/g;
const HAS_PAYROLL_TREATMENT_NOTE = /\[paycheckmd-payroll:(?:auto(?:-ss|-medicare)?|manual)\]/;

/**
 * A single-paycheck edit whose Social Security and Medicare were left on the
 * calculated amounts carries this marker in its notes: the edit keeps its own
 * pay, date and deductions while payroll tax still follows the employer's
 * annual limits. Without the marker the amounts were typed in and are kept.
 */
export function isAutomaticPayrollNotes(notes: unknown): boolean {
  return /\[paycheckmd-payroll:auto\]/.test(String(notes ?? ""));
}

export function withAutomaticPayrollNote(notes: string, automatic: boolean): string {
  return withAutomaticPayrollParts(notes, { socialSecurity: automatic, medicare: automatic });
}

/** Which of the two payroll taxes a single-paycheck edit left on the calculated amounts. */
export interface AutomaticPayrollParts {
  socialSecurity: boolean;
  medicare: boolean;
}

/**
 * Social Security and Medicare are tracked separately: typing one in never
 * makes the other manual. `auto` = both calculated, `auto-ss` = only Social
 * Security, `auto-medicare` = only Medicare, no marker or `manual` = both typed in.
 */
export function automaticPayrollParts(notes: unknown): AutomaticPayrollParts {
  const text = String(notes ?? "");
  const both = isAutomaticPayrollNotes(text);
  return {
    socialSecurity: both || /\[paycheckmd-payroll:auto-ss\]/.test(text),
    medicare: both || /\[paycheckmd-payroll:auto-medicare\]/.test(text),
  };
}

export function withAutomaticPayrollParts(notes: string, parts: AutomaticPayrollParts): string {
  const text = String(notes ?? "").replace(PAYROLL_TREATMENT_NOTE, "");
  if (parts.socialSecurity && parts.medicare) return `${text}\n[paycheckmd-payroll:auto]`;
  if (parts.socialSecurity) return `${text}\n[paycheckmd-payroll:auto-ss]`;
  if (parts.medicare) return `${text}\n[paycheckmd-payroll:auto-medicare]`;
  return text;
}

/** True when notes explicitly carry a paycheck's payroll-tax treatment (used by one-time copies). */
export function hasPayrollTreatmentNotes(notes: unknown): boolean {
  return HAS_PAYROLL_TREATMENT_NOTE.test(String(notes ?? ""));
}

/** Mark a one-time copy whose Social Security and Medicare were both typed in. */
export function withManualPayrollNote(notes: string): string {
  return `${withAutomaticPayrollParts(notes, { socialSecurity: false, medicare: false })}\n[paycheckmd-payroll:manual]`;
}

/** Hide payroll-treatment markers in the editor without losing them when that editor saves. */
export function carryPayrollTaxTreatment(nextNotes: string, previousNotes: unknown): string {
  const carried = withAutomaticPayrollParts(nextNotes, automaticPayrollParts(previousNotes));
  return /\[paycheckmd-payroll:manual\]/.test(String(previousNotes ?? "")) ? withManualPayrollNote(carried) : carried;
}

/* ─── Chronological conversion ─── */

/**
 * Automatic conversion records an employer's paychecks in pay-date order,
 * because each one is priced from the wages recorded before it. When an
 * earlier paycheck of the same employer, person and year could not be
 * recorded (it failed, or a likely recorded match is still awaiting review),
 * the later ones wait until it is resolved. Other employers and people are
 * never held back.
 */
export function createPayrollConversionSequence() {
  const waiting = new Set<string>();
  const id = (accumulatorKey: string, date: string) => `${accumulatorKey}|${String(date).slice(0, 4)}`;
  return {
    /** An earlier paycheck of this employer, person and year is unresolved. */
    mustWait(accumulatorKey: string | null | undefined, date: string): boolean {
      return !!accumulatorKey && waiting.has(id(accumulatorKey, date));
    },
    /** This paycheck stays unresolved: later ones of the same employer, person and year wait. */
    hold(accumulatorKey: string | null | undefined, date: string): void {
      if (accumulatorKey) waiting.add(id(accumulatorKey, date));
    },
  };
}
