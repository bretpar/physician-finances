/**
 * Pure helpers for W-2 paycheck recommendation display.
 *
 * Personal Income's per-paycheck guide can show either:
 *  - "paycheck_target": per-paycheck target = gross × effective rate (existing)
 *  - "annual_w4": annual W-4 gap based messaging that references the W-4 card
 *
 * Setting is `w2PaycheckRecMethod` on tax_settings. Default is "annual_w4" so
 * W-2-only users no longer see confusing "save extra hundreds on this paycheck"
 * messaging when their W-4 is already on track.
 */
import type { W2PaycheckRecMethod } from "@/hooks/useTaxSettings";

export interface W2PaycheckRecInput {
  method: W2PaycheckRecMethod;
  isW2: boolean;
  /** Signed annual W-4 federal gap. Positive = under-withheld. */
  signedAnnualGap: number;
  /** Extra per-paycheck recommended by the W-4 calculator for this employer. */
  extraPerPaycheck: number;
}

export type W2PaycheckRecMode =
  | "paycheck_target"   // show existing per-paycheck target UI
  | "w4_on_track"       // annual_w4 + gap ≤ 0
  | "w4_extra_needed";  // annual_w4 + gap > 0

export interface W2PaycheckRecDisplay {
  mode: W2PaycheckRecMode;
  /** Section heading shown in the per-paycheck guide. */
  heading: string;
  /** Primary headline message. */
  primary: string;
  /** Supporting description shown beneath the headline. */
  secondary: string;
  /** Amount to show large on the right side; null = hide. */
  amount: number | null;
  /** Right-side label under the amount. */
  rightLabel: string;
}

const fmtMoney = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString()}`;

/**
 * Decide what to display for a W-2 paycheck guide. Non-W-2 entries always
 * fall back to the existing paycheck-target behaviour (the caller renders it).
 */
export function decideW2PaycheckRecDisplay(
  input: W2PaycheckRecInput,
): W2PaycheckRecDisplay | null {
  const { method, isW2, signedAnnualGap, extraPerPaycheck } = input;

  // Non-W-2 income or paycheck_target mode → caller keeps the existing
  // effective-rate target card. Return null to signal "use legacy display".
  if (!isW2 || method === "paycheck_target") return null;

  // Annual W-4 method:
  if (signedAnnualGap <= 0) {
    return {
      mode: "w4_on_track",
      heading: "W-4 adjustment",
      primary: "No extra W-4 withholding recommended",
      secondary:
        "Your projected W-2 withholding appears to cover your annual federal tax estimate. See the W-4 Calculator tab for details.",
      amount: null,
      rightLabel: "On track",
    };
  }

  const perPaycheck = Math.max(0, Math.round(extraPerPaycheck));
  return {
    mode: "w4_extra_needed",
    heading: "W-4 adjustment",
    primary: `W-4 adjustment recommended: ${fmtMoney(perPaycheck)} extra per paycheck`,
    secondary:
      "Based on your annual federal tax gap after counting W-2 withholding, estimated payments, and savings. See the W-4 Calculator tab for full details.",
    amount: perPaycheck,
    rightLabel: "Extra per paycheck",
  };
}


/** Readiness shared with the W-4 Calculator (`useW4Calculation().status`). */
export type W4GuideStatus = "calculating" | "unavailable" | "provisional" | "ready";

export interface W4GuideEmployerAmount {
  employer: string;
  perPaycheck: number;
  remainingPaychecks: number;
}

export type W2PaycheckGuide =
  | { kind: "calculating" }
  | { kind: "unavailable" }
  | { kind: "provisional"; excludedUnclassifiedPayments: number }
  /** One employer's own amount (or the household "on track" message). */
  | { kind: "single"; display: W2PaycheckRecDisplay }
  /** The selected employer has no eligible paycheck left this year. */
  | { kind: "no_paychecks"; employer: string | null; awaitingRecordPaychecks: number }
  /** No single employer applies: each employer's own amount, never a sum. */
  | { kind: "by_employer"; reason: "none_selected" | "not_found"; employers: W4GuideEmployerAmount[] };

/**
 * What the Income paycheck guide may say under the annual W-4 method.
 *
 * Same safeguards as the W-4 Calculator: nothing while inputs load, an
 * unavailable state when a request failed, no amount while payments are
 * unclassified. A Step 4(c) amount belongs to ONE employer — amounts for
 * different employers are listed separately and never added together.
 */
export function resolveW2PaycheckGuide(input: {
  method: W2PaycheckRecMethod;
  isW2: boolean;
  status: W4GuideStatus;
  signedAnnualGap: number;
  excludedUnclassifiedPayments?: number;
  /** Employer name typed on the paycheck form ("" when none or when a saved employer is selected). */
  employerName: string;
  /**
   * Saved employer selected on the form (its company record id). This is the
   * employer's identity: when set, the guide shows that employer only,
   * whatever the free-text name holds.
   */
  employerCompanyId?: string | null;
  /** Name of the selected saved employer — used only when no calculation row carries its id. */
  employerCompanyName?: string | null;
  /** Employers with at least one eligible paycheck left. */
  allocations: ReadonlyArray<{ company?: string | null; employerName?: string | null; companyId?: string | null; step4cPerPaycheck?: number; remainingPaychecks?: number }>;
  /** Every W-2 employer the calculation knows, including ones with no paychecks left. */
  rows: ReadonlyArray<{ company?: string | null; companyId?: string | null; remainingPaychecks?: number; awaitingRecordPaychecks?: number }>;
  normalize: (name: string) => string;
}): W2PaycheckGuide | null {
  if (!input.isW2 || input.method === "paycheck_target") return null;
  if (input.status === "unavailable") return { kind: "unavailable" };
  if (input.status === "calculating") return { kind: "calculating" };
  if (input.status === "provisional") {
    return { kind: "provisional", excludedUnclassifiedPayments: Number(input.excludedUnclassifiedPayments) || 0 };
  }
  const base = { method: input.method, isW2: true, signedAnnualGap: input.signedAnnualGap };
  if (input.signedAnnualGap <= 0) {
    return { kind: "single", display: decideW2PaycheckRecDisplay({ ...base, extraPerPaycheck: 0 })! };
  }
  const nameOf = (a: { company?: string | null; employerName?: string | null }) => String(a.employerName ?? a.company ?? "");
  const single = (a: { step4cPerPaycheck?: number }): W2PaycheckGuide => ({
    kind: "single",
    display: decideW2PaycheckRecDisplay({ ...base, extraPerPaycheck: Number(a.step4cPerPaycheck) || 0 })!,
  });
  const noPaychecks = (r: { company?: string | null; awaitingRecordPaychecks?: number }, fallbackName: string): W2PaycheckGuide => ({
    kind: "no_paychecks",
    employer: String(r.company ?? fallbackName),
    // Planned paychecks whose date passed unrecorded: not "nothing left".
    awaitingRecordPaychecks: Math.max(0, Math.floor(Number(r.awaitingRecordPaychecks) || 0)),
  });

  // 1) Linked employer id — the selected employer's own recommendation only.
  const companyId = input.employerCompanyId || null;
  if (companyId) {
    const match = input.allocations.find((a) => a.companyId === companyId);
    if (match) return single(match);
    const row = input.rows.find((r) => r.companyId === companyId);
    if (row) return noPaychecks(row, input.employerCompanyName || input.employerName);
  }
  // 2) Name: the typed name, or the selected employer's name when no row carries its id.
  const selectedName = (companyId ? input.employerCompanyName : null) || input.employerName || "";
  const key = input.normalize(selectedName);
  if (key) {
    const match = input.allocations.find((a) => input.normalize(nameOf(a)) === key);
    if (match) return single(match);
    const row = input.rows.find((r) => input.normalize(String(r.company ?? "")) === key);
    if (row) return noPaychecks(row, selectedName);
  }
  const employers = input.allocations
    .filter((a) => (Number(a.remainingPaychecks) || 0) > 0)
    .map((a) => ({
      employer: nameOf(a),
      perPaycheck: Math.max(0, Math.round(Number(a.step4cPerPaycheck) || 0)),
      remainingPaychecks: Math.max(0, Math.floor(Number(a.remainingPaychecks) || 0)),
    }));
  if (employers.length === 0) {
    const awaiting = input.rows.reduce((n, r) => n + Math.max(0, Math.floor(Number(r.awaitingRecordPaychecks) || 0)), 0);
    return { kind: "no_paychecks", employer: null, awaitingRecordPaychecks: awaiting };
  }
  return { kind: "by_employer", reason: key ? "not_found" : "none_selected", employers };
}
