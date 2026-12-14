/**
 * Extra payroll detail carried with a recurring schedule, a single-paycheck
 * edit and a recorded paycheck, shared by the app and the scheduled
 * conversion job. It is a labelled breakdown stored in the row's notes:
 *
 *   [paycheckmd-detail:{"dental":40,"vision":8,"postTax":25,"ret":{"roth_401k":500}}]
 *
 * Rules (same idea as the FSA breakdown):
 *   • pre-tax dental and vision are INCLUDED in the row's Other Pre-Tax total
 *     (never an additional subtraction) and are Section 125 amounts, so they
 *     leave Social Security and Medicare wages;
 *   • after-tax deductions (general after-tax, and dental or vision marked
 *     after-tax) are in no other field: they only lower the net deposit and
 *     never change taxable wages;
 *   • the retirement breakdown classifies the row's employee retirement
 *     amount. Whatever is not classified keeps the legacy interpretation
 *     (traditional, counted against the shared employee deferral limit).
 *
 * A row with no tag is a legacy row and behaves exactly as before.
 * Pure: no imports, no I/O.
 */

export type RetirementKind =
  | "traditional_401k" | "roth_401k"
  | "traditional_403b" | "roth_403b"
  | "gov_457b" | "roth_gov_457b"
  | "solo_401k_employee" | "roth_solo_401k_employee";

export const RETIREMENT_KINDS: RetirementKind[] = [
  "traditional_401k", "roth_401k", "traditional_403b", "roth_403b",
  "gov_457b", "roth_gov_457b", "solo_401k_employee", "roth_solo_401k_employee",
];

export const RETIREMENT_KIND_LABELS: Record<RetirementKind, string> = {
  traditional_401k: "Traditional 401(k)",
  roth_401k: "Roth 401(k)",
  traditional_403b: "Traditional 403(b)",
  roth_403b: "Roth 403(b)",
  gov_457b: "Governmental 457(b)",
  roth_gov_457b: "Roth governmental 457(b)",
  solo_401k_employee: "Solo 401(k) employee contribution",
  roth_solo_401k_employee: "Roth Solo 401(k) employee contribution",
};

const ROTH_KINDS = new Set<RetirementKind>(["roth_401k", "roth_403b", "roth_gov_457b", "roth_solo_401k_employee"]);
const GOV_457_KINDS = new Set<RetirementKind>(["gov_457b", "roth_gov_457b"]);
export const isRothKind = (k: RetirementKind) => ROTH_KINDS.has(k);
export const isGovernmental457Kind = (k: RetirementKind) => GOV_457_KINDS.has(k);

export interface PayrollDetail {
  dental?: number;
  vision?: number;
  /** false = dental and vision are taken after tax. Default: pre-tax (Section 125). */
  dentalVisionPretax?: boolean;
  /** General after-tax deductions per paycheck (not dental or vision). */
  postTax?: number;
  /** Classification of the row's employee retirement amount. */
  ret?: Partial<Record<RetirementKind, number>>;
}

const TAG = /\n?\[paycheckmd-detail:(\{[^\n]*\})\]/g;
const ONE = /\[paycheckmd-detail:(\{[^\n]*\})\]/;
const pos = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};

/** True when the notes carry a detail tag at all (an empty tag means "explicitly none"). */
export function hasPayrollDetail(notes?: string | null): boolean {
  return ONE.test(String(notes ?? ""));
}

export function normalizePayrollDetail(raw: unknown): PayrollDetail {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: PayrollDetail = {};
  if (pos(r.dental) > 0) out.dental = pos(r.dental);
  if (pos(r.vision) > 0) out.vision = pos(r.vision);
  if (r.dentalVisionPretax === false && (out.dental || out.vision)) out.dentalVisionPretax = false;
  if (pos(r.postTax) > 0) out.postTax = pos(r.postTax);
  if (r.ret && typeof r.ret === "object") {
    const ret: Partial<Record<RetirementKind, number>> = {};
    for (const k of RETIREMENT_KINDS) {
      const v = pos((r.ret as Record<string, unknown>)[k]);
      if (v > 0) ret[k] = v;
    }
    if (Object.keys(ret).length) out.ret = ret;
  }
  return out;
}

export function readPayrollDetail(notes?: string | null): PayrollDetail {
  const match = ONE.exec(String(notes ?? ""));
  if (!match) return {};
  try { return normalizePayrollDetail(JSON.parse(match[1])); } catch { return {}; }
}

/** Notes without the tag (what a notes text box should show). */
export function stripPayrollDetail(notes?: string | null): string {
  return String(notes ?? "").replace(TAG, "");
}

/** Replace the tag. `keepEmpty` writes an explicit empty tag (an edit that removed every amount). */
export function withPayrollDetail(notes: string | null | undefined, detail: PayrollDetail | null | undefined, keepEmpty = false): string {
  const text = stripPayrollDetail(notes);
  const d = normalizePayrollDetail(detail);
  if (Object.keys(d).length === 0) return keepEmpty ? `${text}\n[paycheckmd-detail:{}]` : text;
  return `${text}\n[paycheckmd-detail:${JSON.stringify(d)}]`;
}

/** Carry a row's existing tag onto notes rebuilt by an editor that does not edit the detail. */
export function carryPayrollDetail(nextNotes: string | null | undefined, previousNotes: string | null | undefined): string {
  if (!hasPayrollDetail(previousNotes)) return stripPayrollDetail(nextNotes);
  return withPayrollDetail(nextNotes, readPayrollDetail(previousNotes), true);
}

/**
 * Detail that applies to one occurrence: the single-paycheck edit's own tag
 * when it has one, otherwise the schedule's (an edit made by a form that does
 * not know about the detail must not silently drop it).
 */
export function occurrencePayrollDetail(streamNotes?: string | null, overrideNotes?: string | null, modified = false): PayrollDetail {
  if (modified && hasPayrollDetail(overrideNotes)) return readPayrollDetail(overrideNotes);
  return readPayrollDetail(streamNotes);
}

/** After-tax money in no other field: lowers the deposit only. */
export function postTaxTotal(d: PayrollDetail | null | undefined): number {
  if (!d) return 0;
  return pos(pos(d.postTax) + (d.dentalVisionPretax === false ? pos(d.dental) + pos(d.vision) : 0));
}

/** Pre-tax dental and vision: part of Other Pre-Tax and Section 125 (FICA-exempt). */
export function section125Detail(d: PayrollDetail | null | undefined): number {
  if (!d || d.dentalVisionPretax === false) return 0;
  return pos(pos(d.dental) + pos(d.vision));
}

export interface DeferralSplit {
  /** Traditional money sharing the employee elective-deferral limit (401(k), 403(b), Solo 401(k) and anything unclassified). */
  sharedTraditional: number;
  /** Roth money sharing the same limit. Never reduces taxable income. */
  sharedRoth: number;
  /** Governmental 457(b): its own separate limit. */
  gov457Traditional: number;
  gov457Roth: number;
  /** Part of the amount with no classification (legacy interpretation: shared traditional). */
  unclassified: number;
}

/**
 * Split one row's employee retirement amount by tax treatment. Classified
 * amounts above the row's total are scaled down; the unclassified remainder
 * keeps the legacy treatment.
 */
export function splitEmployeeDeferral(amount: unknown, detail?: PayrollDetail | null): DeferralSplit {
  const total = pos(amount);
  const ret = detail?.ret ?? {};
  const classified = RETIREMENT_KINDS.reduce((s, k) => s + pos(ret[k]), 0);
  const scale = classified > total && classified > 0 ? total / classified : 1;
  const out: DeferralSplit = { sharedTraditional: 0, sharedRoth: 0, gov457Traditional: 0, gov457Roth: 0, unclassified: 0 };
  for (const k of RETIREMENT_KINDS) {
    const v = pos(ret[k]) * scale;
    if (v <= 0) continue;
    if (isGovernmental457Kind(k)) out[isRothKind(k) ? "gov457Roth" : "gov457Traditional"] += v;
    else out[isRothKind(k) ? "sharedRoth" : "sharedTraditional"] += v;
  }
  out.unclassified = Math.max(0, total - Math.min(total, classified));
  out.sharedTraditional += out.unclassified;
  for (const k of Object.keys(out) as Array<keyof DeferralSplit>) out[k] = Math.round(out[k] * 100) / 100;
  return out;
}
