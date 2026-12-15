/**
 * Business (1099 / K-1) year-to-date summaries vs. recorded receipts.
 *
 * A summary stands for income earned before itemized tracking began. Every
 * recorded receipt of the same business dated inside the summary's period
 * REPLACES that much of the summary; a receipt outside the period is extra
 * income. The result is the same whether the summary's ledger mirror row
 * exists, is missing, holds the full summary or only what is left:
 *
 *   counted for the summary = max(0, summary gross − in-period receipts)
 *
 * That remainder is carried by the mirror row when a countable one exists
 * (at the remainder, not at its saved amount), otherwise by the summary
 * itself. In-memory only: no record is changed, and nothing here repairs or
 * depends on the mirror.
 *
 * With a reporting cutoff (`asOf`) ONE date decides everything:
 *   • a receipt replaces a summary only when dated on or before it,
 *   • a mirror row carries the remainder only when dated on or before it
 *     (a later-dated or other-year mirror counts 0; the summary carries),
 *   • a summary whose period ends after it is not historical actual income:
 *     nothing in the records says how much was earned by the cutoff, so it
 *     counts 0 until the cutoff reaches its period end (`beyondCutoff`).
 */
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { isProvisionalPayroll } from "@/lib/payrollConfirmation";

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const yearOf = (d: unknown) => Number(String(d ?? "").slice(0, 4));

/**
 * Identity of an employer/business for year-to-date matching. The linked
 * company ID decides; a name is used only for records without one, and only
 * when it points to exactly one saved company (or to none). Null = several
 * companies share the name, so the record cannot be attributed.
 */
export function buildYtdIdentityKey(companies: ReadonlyArray<{ id: string; name: string }>) {
  const knownIds = new Set(companies.map((c) => String(c.id)));
  const nameKey = (name: unknown): string | null => {
    const n = norm(name);
    if (!n) return "none";
    const named = companies.filter((c) => norm(c.name) === n);
    if (named.length === 1) return `id:${named[0].id}`;
    return named.length === 0 ? `name:${n}` : null;
  };
  return (id: unknown, name: unknown): string | null =>
    id && knownIds.has(String(id)) ? `id:${id}` : id && !norm(name) ? `id:${id}` : nameKey(name);
}

/**
 * A receipt that counts as ACTUAL income: confirmed by the user (not an
 * unconfirmed Planner estimate) and dated on or before `asOf`. Only these
 * replace a summary in actual-only views; projected rows never do.
 */
export function isConfirmedRecordedReceipt(
  tx: { transaction_date?: string | null; origin_type?: string | null; needs_review?: boolean | null },
  asOf: string,
): boolean {
  return !isProvisionalPayroll(tx as any) && String(tx.transaction_date || "") <= asOf;
}

/**
 * A year-to-date summary is historical actual income at `cutoff` only when its
 * whole period has ended by then. No cutoff = always (full-year view).
 */
export function isYtdSummaryWithinCutoff(periodEnd: unknown, cutoff: string | null | undefined): boolean {
  return !cutoff || String(periodEnd ?? "").slice(0, 10) <= cutoff;
}

export interface YtdBusinessSummaryRow {
  id: string;
  tax_year: number;
  source_type: string;
  period_start: string;
  period_end: string;
  gross_income: number | string | null;
  company_id?: string | null;
  company_name?: string | null;
}

export interface YtdBusinessReconciliation {
  /** Summary id → recorded receipts inside its period (each receipt once). */
  receiptsById: Map<string, number>;
  /** Summary id → gross the summary still stands for after those receipts. */
  residualById: Map<string, number>;
  /** Summaries whose remainder is carried by a countable ledger mirror row. */
  carriedByMirror: Set<string>;
  /** Mirror transaction id → the amount it counts for (never its saved amount). */
  mirrorAmountByTxId: Map<string, number>;
  /** Summaries whose period ends after the cutoff: counted 0 in this view. */
  beyondCutoff: Set<string>;
}

export interface YtdBusinessReconciliationArgs {
  catchups: ReadonlyArray<YtdBusinessSummaryRow> | null | undefined;
  transactions: readonly any[] | null | undefined;
  companies: ReadonlyArray<{ id: string; name: string }>;
  /** Extra eligibility for a receipt (canonical classification). */
  isCountedReceipt?: (tx: any) => boolean;
  /** Record being edited: released so its own pricing does not see it. */
  excludeTransactionId?: string | null;
  /**
   * Effective reporting cutoff (YYYY-MM-DD). Omitted = full year: every
   * counted receipt, mirror and summary is eligible whatever its date.
   */
  asOf?: string | null;
}

export function reconcileBusinessYtdSummaries(args: YtdBusinessReconciliationArgs): YtdBusinessReconciliation {
  const keyOf = buildYtdIdentityKey(args.companies);
  const asOf = args.asOf || null;
  const summaries = [...(args.catchups || [])]
    .filter((c) => c.source_type === "1099_k1")
    .sort((x, y) =>
      String(x.period_start).localeCompare(String(y.period_start))
      || String(x.period_end).localeCompare(String(y.period_end))
      || String(x.id).localeCompare(String(y.id)));
  const keys = summaries.map((c) => keyOf(c.company_id, c.company_name));
  const byId = new Map(summaries.map((c) => [String(c.id), c] as const));

  const receiptsById = new Map<string, number>();
  const mirrorsById = new Map<string, any[]>();
  // Mirrors of a known summary that cannot carry it here (dated outside the
  // summary's tax year or after the cutoff): they count 0, never their saved
  // amount, so the summary is not counted a second time under another date.
  const idleMirrorIds: string[] = [];
  for (const t of args.transactions || []) {
    if (t.transaction_type !== "income") continue;
    if (t.status && t.status !== "active") continue;
    if (isExcludedFromBusiness(t)) continue;
    if (args.excludeTransactionId && String(t.id) === String(args.excludeTransactionId)) continue;
    const d = String(t.transaction_date || "");
    if (!d) continue;
    const ownId = t.origin_ytd_catchup_id ? String(t.origin_ytd_catchup_id) : null;
    if (ownId || t.origin_type === "ytd_catchup") {
      // A summary's own mirror is never a receipt. It can carry the remainder
      // only while it is dated inside the summary's tax year.
      const own = ownId ? byId.get(ownId) : undefined;
      if (own && yearOf(d) === Number(own.tax_year) && (!asOf || d <= asOf)) {
        const list = mirrorsById.get(ownId!) || [];
        list.push(t);
        mirrorsById.set(ownId!, list);
      } else if (own) {
        idleMirrorIds.push(String(t.id));
      }
      continue;
    }
    if (args.isCountedReceipt && !args.isCountedReceipt(t)) continue;
    if (asOf && d > asOf) continue; // a later receipt never reduces earlier reported income
    const entity = norm(t.entity) === "unassigned" ? "" : t.entity;
    const tKey = keyOf(t.source_id, entity);
    if (!tKey) continue;
    // First matching summary only: overlapping summaries never both take it.
    const i = summaries.findIndex((c, idx) =>
      keys[idx] === tKey && yearOf(d) === Number(c.tax_year) && d >= c.period_start && d <= c.period_end);
    if (i < 0) continue;
    const id = String(summaries[i].id);
    receiptsById.set(id, (receiptsById.get(id) || 0) + Math.abs(Number(t.amount) || 0));
  }

  const residualById = new Map<string, number>();
  const carriedByMirror = new Set<string>();
  const mirrorAmountByTxId = new Map<string, number>();
  const beyondCutoff = new Set<string>();
  for (const id of idleMirrorIds) mirrorAmountByTxId.set(id, 0);
  for (const c of summaries) {
    const id = String(c.id);
    const eligible = isYtdSummaryWithinCutoff(c.period_end, asOf);
    if (!eligible) beyondCutoff.add(id);
    const residual = eligible ? Math.max(0, (Number(c.gross_income) || 0) - (receiptsById.get(id) || 0)) : 0;
    residualById.set(id, residual);
    const mirrors = (mirrorsById.get(id) || []).sort((a, b) =>
      String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id).localeCompare(String(b.id)));
    mirrors.forEach((m, idx) => mirrorAmountByTxId.set(String(m.id), idx === 0 ? residual : 0));
    if (mirrors.length > 0) carriedByMirror.add(id);
  }
  return { receiptsById, residualById, carriedByMirror, mirrorAmountByTxId, beyondCutoff };
}

/** In-memory copies of mirror rows at the amount they count for. */
export function applyYtdMirrorAmounts<T extends { id: string; amount: number | string }>(
  transactions: readonly T[],
  mirrorAmountByTxId: ReadonlyMap<string, number> | null | undefined,
): T[] {
  if (!mirrorAmountByTxId || mirrorAmountByTxId.size === 0) return transactions as T[];
  return transactions.map((t) => {
    const amount = mirrorAmountByTxId.get(String(t.id));
    return amount === undefined || amount === Math.abs(Number(t.amount) || 0) ? t : { ...t, amount };
  });
}
