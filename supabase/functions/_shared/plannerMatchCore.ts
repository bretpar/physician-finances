// Likely-match rules between a planned Planner occurrence and a recorded
// ledger row, shared by the Income Planner (src/) and the scheduled
// conversion job so both decide "this may already be recorded" the same way.
// Pure: no imports, no Deno or browser APIs.
//
// A likely match is never a stored link: the user confirms or dismisses it in
// the Planner. Ownership (a row already linked to another occurrence), ledger
// bucket and income-type boundaries are checked by the caller.

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

/** Minimum score for a likely match. */
export const LIKELY_MATCH_THRESHOLD = 45;

const STOPWORDS = new Set([
  "llc", "inc", "pc", "pllc", "corp", "corporation", "co", "company", "the", "of", "and",
  "hospital", "hospitals", "medical", "health", "healthcare", "clinic", "group", "md",
  "payroll", "direct", "dep", "deposit", "ach", "llp", "pa", "llc.", "assoc", "associates",
]);

function companyTokens(s: string): Set<string> {
  return new Set(
    (s || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
      .filter((t) => t.length >= 3 && !STOPWORDS.has(t)),
  );
}

export function companyMatchStrength(paycheckLabel: string, entryCompany: string): "strong" | "none" {
  const p = (paycheckLabel || "").toLowerCase().trim();
  const e = (entryCompany || "").toLowerCase().trim();
  if (!p || !e) return "none";
  if (p === e || p.includes(e) || e.includes(p)) return "strong";
  const et = companyTokens(e);
  for (const t of companyTokens(p)) if (et.has(t)) return "strong";
  return "none";
}

/** A bank-imported cash row: its amount is the net deposit, not gross pay. */
export function isImportedCashRow(e: Row): boolean {
  const origin = String(e.origin_type || "").toLowerCase();
  if (origin === "plaid_import" || origin === "imported") return true;
  if (origin === "planner_converted" || origin === "ytd_catchup") return false;
  const payroll =
    Number(e.federal_withholding || 0) + Number(e.state_withholding || 0) +
    Number(e.ss_withholding || 0) + Number(e.medicare_withholding || 0) +
    Number(e.pre_tax_deductions || 0) + Number(e.retirement_401k || 0) +
    Number(e.healthcare_deduction || 0) + Number(e.hsa_contribution || 0);
  if (payroll > 0) return false;
  if (String(e.notes || "").toLowerCase().includes("imported from")) return true;
  const linkedTx = Boolean(e.linked_transaction_id);
  const gross = Number(e.gross_amount || 0);
  const dep = Number(e.deposited_amount || 0);
  if (linkedTx && gross > 0 && Math.abs(gross - dep) < 0.01) return true;
  return linkedTx;
}

/** Whole-day distance between two YYYY-MM-DD dates (local calendar days). */
function dayDistance(a: string, b: string): number {
  const at = (s: string) => {
    const [y, m, d] = String(s).slice(0, 10).split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1).getTime();
  };
  return Math.abs(at(a) - at(b)) / (1000 * 60 * 60 * 24);
}

function dateScore(a: string, b: string): number | null {
  const days = dayDistance(a, b);
  if (days === 0) return 40;
  if (days <= 1) return 30;
  if (days <= 3) return 15;
  return null;
}

function amountScore(reference: number, planned: number): { score: number; pct: number } | null {
  if (!(reference > 0) || !(planned > 0)) return null;
  const pct = Math.abs(reference - planned) / planned;
  if (pct === 0) return { score: 30, pct };
  if (pct <= 0.02) return { score: 25, pct };
  if (pct <= 0.05) return { score: 15, pct };
  if (pct <= 0.10) return { score: 5, pct };
  return { score: 0, pct };
}

export interface PlannedOccurrenceForMatch {
  date: string;
  grossAmount: number;
  /** Company name shown on the occurrence. */
  label: string;
  sourceId?: string | null;
}

/**
 * Score of a recorded personal income row against a planned paycheck, or null
 * when it is not a likely match. Date within three days and an identity
 * signal (same company id or a strong company-name match) are required;
 * date and amount alone are never enough.
 */
export function scoreRecordedIncomeMatch(occurrence: PlannedOccurrenceForMatch, entry: Row): number | null {
  let score = dateScore(occurrence.date, String(entry.income_date));
  if (score == null) return null;

  let identity = false;
  if (occurrence.sourceId && entry.source_id && occurrence.sourceId === entry.source_id) {
    score += 30;
    identity = true;
  } else if (companyMatchStrength(occurrence.label || "", entry.company || "") === "strong") {
    score += 30;
    identity = true;
  }

  // An accounting row carries its own gross; an imported cash row only the net deposit.
  const grossOnEntry = Number(entry.gross_amount || 0);
  const amount = amountScore(grossOnEntry > 0 ? grossOnEntry : Number(entry.paycheck_amount), Number(occurrence.grossAmount));
  if (amount) {
    score += amount.score;
    // Imported net-only row with a strong identity and date signal is not disqualified on amount.
    if (amount.score === 0 && amount.pct > 0.10 && amount.pct <= 0.5 && identity && isImportedCashRow(entry)) score += 5;
  }

  if (!identity) return null;
  return score >= LIKELY_MATCH_THRESHOLD ? score : null;
}

/** Same rule for a recorded business income transaction. */
export function scoreRecordedBusinessMatch(occurrence: PlannedOccurrenceForMatch, tx: Row): number | null {
  let score = dateScore(occurrence.date, String(tx.transaction_date));
  if (score == null) return null;

  let identity = false;
  if (occurrence.sourceId && tx.source_id && occurrence.sourceId === tx.source_id) {
    score += 30;
    identity = true;
  } else {
    const p = (occurrence.label || "").toLowerCase();
    const t = String(tx.vendor || "").toLowerCase();
    if (p && t && (p.includes(t) || t.includes(p))) {
      score += 30;
      identity = true;
    }
  }

  const amount = amountScore(Number(tx.amount), Number(occurrence.grossAmount));
  if (amount) score += amount.score;

  if (!identity) return null;
  return score >= LIKELY_MATCH_THRESHOLD ? score : null;
}

/** Highest score wins; several equally likely rows are ambiguous and match nothing. */
export function pickLikelyMatch<T>(candidates: ReadonlyArray<{ row: T; score: number }>): { row: T; score: number } | null {
  let best: { row: T; score: number } | null = null;
  for (const c of candidates) if (!best || c.score > best.score) best = c;
  if (!best) return null;
  return candidates.filter((c) => c.score === best!.score).length > 1 ? null : best;
}
