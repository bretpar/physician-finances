/**
 * Canonical, tax-year-aware investment calculation.
 *
 * ONE place turns every investment ledger into taxable numbers:
 *   • investment_income_entries (modern Investments page)
 *   • stock_transactions (legacy Stocks page)
 *   • investment-style Personal Income rows (short/long-term gain, loss)
 *
 * Rules:
 *   • Sales are taxed on realized gain/loss — never on proceeds.
 *   • Short- and long-term results are netted (Schedule D order) before any
 *     federal tax or NIIT math.
 *   • Qualified dividends stay preferential and are never netted with losses.
 *   • A net capital loss offsets ordinary income up to $3,000 ($1,500 MFS);
 *     the rest is reported as carryforward.
 *   • Records are never edited, merged or deleted. Cross-ledger duplicates are
 *     counted once only when proven; otherwise they are flagged.
 */
import { classifyPersonalIncome } from "@/lib/incomeClassification";
import type { FilingStatus } from "@/lib/taxBrackets";

export type InvestmentLedger = "investment" | "stock" | "personal";
export type InvestmentKind = "short_term" | "long_term" | "qualified_dividend" | "ordinary_dividend";

export interface InvestmentRecord {
  /** `${ledger}:${id}` — stable across renders. */
  key: string;
  ledger: InvestmentLedger;
  id: string;
  date: string;
  kind: InvestmentKind;
  label: string;
  /** Informational / cash-flow only. Never taxed. */
  proceeds: number | null;
  costBasis: number | null;
  /** Realized gain/loss for sales, taxable amount for dividends. */
  gain: number;
}

export type InvestmentAmbiguityType = "missing_basis" | "gain_mismatch" | "unknown_holding" | "suspected_duplicate" | "ambiguous_loss";

export interface InvestmentAmbiguity {
  type: InvestmentAmbiguityType;
  keys: string[];
  message: string;
  /** Sale left out of taxable income because neither basis nor gain is known — the estimate may be too low. */
  understatesTax?: boolean;
  /** Present for suspected duplicates: the key that, once confirmed, counts the pair once. */
  confirmKey?: string;
}

export interface InvestmentPosition {
  taxYear: number;
  /** Records counted for this year/scope (proven duplicates removed). */
  records: InvestmentRecord[];
  /** Informational totals for counted sales. */
  saleProceeds: number;
  saleCostBasis: number;
  /** Per-holding-period results from this year's sales (before carryforward). */
  shortTermRealized: number;
  longTermRealized: number;
  realizedGainLoss: number;
  qualifiedDividends: number;
  nonQualifiedDividends: number;
  dividends: number;
  /** After carryforward and cross-category netting. */
  netShortTermGain: number;
  netLongTermGain: number;
  netCapitalLoss: number;
  capitalLossDeduction: number;
  capitalLossLimit: number;
  carryforwardApplied: number;
  carryforwardShort: number;
  carryforwardLong: number;
  capitalLossCarryforward: number;
  /** Ordinary-rate slice: net short-term gain + ordinary dividends − loss deduction (may be negative). */
  ordinaryInvestmentIncome: number;
  /** Preferential slice: net long-term gain + qualified dividends. */
  preferentialInvestmentIncome: number;
  /** Amount added to total income this year. */
  taxableInvestmentIncome: number;
  /** §1411 net investment income from these ledgers, floored at zero (display). */
  netInvestmentIncome: number;
  /**
   * The same figure before the floor: negative when the deductible capital
   * loss exceeds this ledger's other investment income, so it can offset
   * investment income recorded elsewhere. Combine with `combineNetInvestmentIncome`.
   */
  netInvestmentIncomeSigned: number;
  /** Personal Income row ids this calculation owns (callers must not count them again). */
  personalIdsHandled: Set<string>;
  ambiguities: InvestmentAmbiguity[];
}

export const INVESTMENT_DUPLICATE_PREFIX = "investment-duplicate:";
const REF_RE = /\[paycheckmd-investment-ref:([0-9a-zA-Z-]+)\]/g;

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => `$${Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export function capitalLossLimit(filingStatus: FilingStatus | string | undefined): number {
  return filingStatus === "married_filing_separately" || filingStatus === "mfs" ? 1500 : 3000;
}

/** Order-independent confirmation key for a cross-ledger pair. */
export function investmentDuplicateKey(a: string, b: string): string {
  return `${INVESTMENT_DUPLICATE_PREFIX}${[a, b].sort().join("|")}`;
}

interface Normalized {
  record: InvestmentRecord;
  notes: string;
  flags: InvestmentAmbiguity[];
}

function saleGain(args: {
  key: string; label: string; recorded: number | null; proceeds: number; basis: number | null;
}): { gain: number; flags: InvestmentAmbiguity[] } {
  const { key, label, recorded, proceeds, basis } = args;
  if (recorded != null && recorded !== 0) return { gain: recorded, flags: [] };
  if (basis != null && basis > 0) {
    const gain = r2(proceeds - basis);
    const flags: InvestmentAmbiguity[] = recorded === 0 && Math.abs(gain) >= 0.005
      ? [{ type: "gain_mismatch", keys: [key], message: `${label}: the recorded gain is $0, but proceeds minus cost basis is ${gain < 0 ? "−" : ""}${fmt(gain)}. The calculated amount is used.` }]
      : [];
    return { gain, flags };
  }
  if (proceeds > 0) {
    return {
      gain: 0,
      flags: [{ type: "missing_basis", understatesTax: true, keys: [key], message: `${label}: ${fmt(proceeds)} of proceeds has no cost basis or realized gain recorded, so it is not counted as taxable income yet. Estimated taxes may be understated until you add it.` }],
    };
  }
  return { gain: 0, flags: [] };
}

function normalizeInvestmentEntry(e: any): Normalized {
  const key = `investment:${e.id}`;
  const label = `${e.asset_name_or_ticker || "Investment"} (${e.entry_date})`;
  const flags: InvestmentAmbiguity[] = [];
  let kind: InvestmentKind;
  if (e.investment_income_type === "dividend") kind = e.is_qualified_dividend === false ? "ordinary_dividend" : "qualified_dividend";
  else kind = e.investment_income_type === "long_term_sale" ? "long_term" : "short_term";
  const isSale = kind === "short_term" || kind === "long_term";
  const proceeds = isSale && e.sale_proceeds != null ? num(e.sale_proceeds) : null;
  const costBasis = isSale && e.cost_basis != null ? num(e.cost_basis) : null;
  // taxable_amount is the user's explicit figure (including an explicit $0).
  const gain = num(e.taxable_amount);
  if (isSale && proceeds != null && proceeds > 0 && costBasis == null && Math.abs(gain - proceeds) < 0.005) {
    flags.push({ type: "missing_basis", keys: [key], message: `${label}: the taxable amount equals the full sale proceeds and no cost basis is recorded.` });
  }
  return { record: { key, ledger: "investment", id: String(e.id), date: e.entry_date, kind, label, proceeds, costBasis, gain }, notes: String(e.notes ?? ""), flags };
}

function normalizeStockTransaction(s: any): Normalized {
  const key = `stock:${s.id}`;
  const label = `Stock sale (${s.sale_date})`;
  const flags: InvestmentAmbiguity[] = [];
  const type = String(s.sale_type ?? "").toLowerCase();
  const kind: InvestmentKind = type.startsWith("long") ? "long_term" : "short_term";
  if (!type.startsWith("long") && !type.startsWith("short")) {
    flags.push({ type: "unknown_holding", keys: [key], message: `${label}: no holding period is recorded, so it is treated as short-term.` });
  }
  const proceeds = num(s.total_sale_amount);
  const basis = s.cost_basis == null ? null : num(s.cost_basis);
  const g = saleGain({ key, label, recorded: s.gain_loss == null ? null : num(s.gain_loss), proceeds, basis });
  flags.push(...g.flags);
  return { record: { key, ledger: "stock", id: String(s.id), date: s.sale_date, kind, label, proceeds, costBasis: basis, gain: g.gain }, notes: String(s.notes ?? ""), flags };
}

const lower = (v: unknown) => String(v ?? "").toLowerCase().trim();

/**
 * True when a Personal Income row is EXPLICITLY a capital sale/loss owned by
 * this calculation. A generic "Loss" row (no capital subtype, no cost basis,
 * no realized gain/loss) is not an investment loss: it keeps its established
 * ordinary treatment and never enters Schedule D or a carryforward.
 */
export function isPersonalInvestmentRow(row: any): boolean {
  const cat = classifyPersonalIncome(row);
  if (cat === "capital_gains") return true;
  if (cat !== "loss") return false;
  if (lower(row.ui_income_subtype) === "capital_loss" || lower(row.income_type) === "capital_loss") return true;
  const taxCat = lower(row.tax_category);
  if (taxCat === "capital_gains" || taxCat === "capital_gain" || taxCat === "capital_loss") return true;
  return row.cost_basis != null || row.realized_gain_loss != null;
}

/** A Personal Income loss that is not identified as an investment loss. */
export function isAmbiguousPersonalLoss(row: any): boolean {
  return classifyPersonalIncome(row) === "loss" && !isPersonalInvestmentRow(row);
}

const NIIT_PERSONAL_SUBTYPES = new Set(["dividend", "dividends", "interest"]);
const isTaxExempt = (row: any) =>
  /tax[_\s-]?exempt|municipal/.test(`${lower(row.ui_income_subtype)} ${lower(row.income_type)} ${lower(row.tax_category)}`);

/**
 * §1411 investment income recorded as ordinary Personal Income rows: taxable
 * dividends and taxable interest. These rows are already in ordinary taxable
 * income through the personal aggregate — this adds them to the NIIT base
 * only. Tax-exempt interest and rows owned by the capital calculation are
 * excluded.
 */
export function personalNetInvestmentIncome(rows: any[] | null | undefined): number {
  let total = 0;
  for (const row of rows ?? []) {
    if (isTaxExempt(row) || isPersonalInvestmentRow(row)) continue;
    if (classifyPersonalIncome(row) !== "ordinary") continue;
    const subtype = lower(row.ui_income_subtype) || lower(row.income_type);
    if (!NIIT_PERSONAL_SUBTYPES.has(subtype)) continue;
    total += Math.max(0, num(row.gross_amount));
  }
  return r2(total);
}

function normalizePersonalRow(e: any): Normalized {
  const key = `personal:${e.id}`;
  const label = `${e.name || e.company || "Personal income sale"} (${e.income_date})`;
  const flags: InvestmentAmbiguity[] = [];
  const subtype = String(e.ui_income_subtype || e.income_type || "").toLowerCase();
  const cat = classifyPersonalIncome(e);
  let kind: InvestmentKind = "short_term";
  if (subtype === "long_term_gain") kind = "long_term";
  else if (subtype !== "short_term_gain") {
    flags.push({ type: "unknown_holding", keys: [key], message: `${label}: no holding period is recorded, so it is treated as short-term.` });
  }
  const gross = num(e.gross_amount);
  const basis = e.cost_basis == null ? null : num(e.cost_basis);
  const recorded = e.realized_gain_loss == null ? null : num(e.realized_gain_loss);
  let gain: number;
  if (cat === "loss") {
    // Legacy "loss" rows store the loss itself as the amount.
    gain = -Math.abs(recorded != null && recorded !== 0 ? recorded : gross);
  } else {
    const g = saleGain({ key, label, recorded, proceeds: gross, basis });
    gain = g.gain;
    flags.push(...g.flags);
  }
  return {
    record: { key, ledger: "personal", id: String(e.id), date: e.income_date, kind, label, proceeds: cat === "loss" ? null : gross, costBasis: basis, gain },
    notes: String(e.notes ?? ""),
    flags,
  };
}

/** Realized gain/loss the canonical calculation uses for one Personal Income sale row. */
export function personalInvestmentGain(row: any): number {
  return normalizePersonalRow(row).record.gain;
}

const LEDGER_RANK: Record<InvestmentLedger, number> = { investment: 0, stock: 1, personal: 2 };
const isSale = (k: InvestmentKind) => k === "short_term" || k === "long_term";

function looksIdentical(a: InvestmentRecord, b: InvestmentRecord): boolean {
  if (a.ledger === b.ledger) return false; // same-ledger twins are separate legitimate trades
  if (a.date !== b.date || a.kind !== b.kind) return false;
  if (Math.abs(a.gain - b.gain) >= 0.005) return false;
  if (a.proceeds != null && b.proceeds != null && Math.abs(a.proceeds - b.proceeds) >= 0.005) return false;
  return isSale(a.kind) ? a.gain !== 0 || (a.proceeds ?? 0) > 0 : a.gain !== 0;
}

export interface InvestmentPositionArgs {
  investmentEntries?: any[] | null;
  stockTransactions?: any[] | null;
  /** Reportable Personal Income rows (any category — only capital rows are used). */
  personalEntries?: any[] | null;
  taxYear: number;
  /** Inclusive YYYY-MM-DD cut-off for "actual" scope. Omit for the full year. */
  asOf?: string | null;
  filingStatus?: FilingStatus | string;
  /** Explicit prior-year capital-loss carryforward into `taxYear` (positive amounts). */
  carryforward?: { short?: number; long?: number } | null;
  /** `investment-duplicate:<a>|<b>` keys the user confirmed as the same sale. */
  confirmedDuplicateKeys?: Iterable<string> | null;
  /** Edit mode: modern entry replaced by the current draft. */
  excludeInvestmentEntryId?: string | null;
  /** Unsaved draft records to evaluate on top of the saved ledgers. */
  extraRecords?: InvestmentRecord[];
}

export function computeInvestmentPosition(args: InvestmentPositionArgs): InvestmentPosition {
  const { taxYear, asOf } = args;
  const personalIdsHandled = new Set<string>();
  const normalized: Normalized[] = [];

  for (const e of args.investmentEntries ?? []) {
    if (args.excludeInvestmentEntryId && e.id === args.excludeInvestmentEntryId) continue;
    normalized.push(normalizeInvestmentEntry(e));
  }
  for (const s of args.stockTransactions ?? []) normalized.push(normalizeStockTransaction(s));
  const ambiguousLosses: InvestmentAmbiguity[] = [];
  for (const e of args.personalEntries ?? []) {
    if (isAmbiguousPersonalLoss(e)) {
      const d = String(e.income_date ?? "");
      if (Number(d.slice(0, 4)) === taxYear && (!asOf || d <= asOf)) {
        ambiguousLosses.push({
          type: "ambiguous_loss",
          keys: [`personal:${e.id}`],
          message: `${e.name || e.company || "Loss"} (${d}): this Personal Income loss is not identified as an investment loss, so it stays an ordinary loss and is not netted against capital gains or carried forward. Review its type if it was an investment sale.`,
        });
      }
      continue;
    }
    if (!isPersonalInvestmentRow(e)) continue;
    // Owned here in every year so a prior-year sale can never leak into
    // current-year personal income through the generic aggregate.
    personalIdsHandled.add(String(e.id));
    normalized.push(normalizePersonalRow(e));
  }
  for (const record of args.extraRecords ?? []) normalized.push({ record, notes: "", flags: [] });

  const inScope = normalized.filter(({ record }) => {
    if (Number(String(record.date ?? "").slice(0, 4)) !== taxYear) return false;
    return !asOf || record.date <= asOf;
  });

  // ── Cross-ledger duplicates: count once only when proven ──
  const confirmed = new Set(args.confirmedDuplicateKeys ?? []);
  const refs = new Map<string, Set<string>>();
  for (const n of inScope) {
    const ids = new Set<string>();
    for (const m of n.notes.matchAll(REF_RE)) ids.add(m[1]);
    refs.set(n.record.key, ids);
  }
  const dropped = new Set<string>();
  const paired = new Set<string>();
  const ambiguities: InvestmentAmbiguity[] = [...ambiguousLosses];
  const ordered = [...inScope].sort((a, b) => LEDGER_RANK[a.record.ledger] - LEDGER_RANK[b.record.ledger]);
  for (let i = 0; i < ordered.length; i++) {
    const a = ordered[i].record;
    if (dropped.has(a.key)) continue;
    for (let j = i + 1; j < ordered.length; j++) {
      const b = ordered[j].record;
      if (dropped.has(b.key) || paired.has(b.key) || a.ledger === b.ledger) continue;
      const referenced = refs.get(a.key)?.has(b.id) || refs.get(b.key)?.has(a.id);
      const confirmKey = investmentDuplicateKey(a.key, b.key);
      if (referenced || (confirmed.has(confirmKey) && looksIdentical(a, b))) {
        dropped.add(b.key); // keep the higher-priority ledger's record
        continue;
      }
      if (!paired.has(a.key) && looksIdentical(a, b)) {
        paired.add(a.key);
        paired.add(b.key);
        ambiguities.push({
          type: "suspected_duplicate",
          keys: [a.key, b.key],
          confirmKey,
          message: `${a.label} and ${b.label} look like the same sale recorded in two places. Both are counted until you confirm.`,
        });
      }
    }
  }

  const counted = inScope.filter((n) => !dropped.has(n.record.key));
  for (const n of counted) ambiguities.push(...n.flags);
  const records = counted.map((n) => n.record);

  let shortTermRealized = 0, longTermRealized = 0, qualifiedDividends = 0, nonQualifiedDividends = 0;
  let saleProceeds = 0, saleCostBasis = 0;
  for (const r of records) {
    if (r.kind === "short_term") shortTermRealized += r.gain;
    else if (r.kind === "long_term") longTermRealized += r.gain;
    else if (r.kind === "qualified_dividend") qualifiedDividends += r.gain;
    else nonQualifiedDividends += r.gain;
    if (isSale(r.kind)) {
      saleProceeds += r.proceeds ?? 0;
      saleCostBasis += r.costBasis ?? 0;
    }
  }
  qualifiedDividends = Math.max(0, qualifiedDividends);
  nonQualifiedDividends = Math.max(0, nonQualifiedDividends);

  // ── Schedule D netting ──
  const cfShortIn = Math.max(0, num(args.carryforward?.short));
  const cfLongIn = Math.max(0, num(args.carryforward?.long));
  let st = shortTermRealized - cfShortIn;
  let lt = longTermRealized - cfLongIn;
  if (st < 0 && lt > 0) { const x = Math.min(-st, lt); st += x; lt -= x; }
  else if (lt < 0 && st > 0) { const x = Math.min(-lt, st); lt += x; st -= x; }
  const netShortTermGain = Math.max(0, st);
  const netLongTermGain = Math.max(0, lt);
  const lossShort = Math.max(0, -st);
  const lossLong = Math.max(0, -lt);
  const netCapitalLoss = lossShort + lossLong;
  const limit = capitalLossLimit(args.filingStatus);
  const capitalLossDeduction = Math.min(netCapitalLoss, limit);
  const dedShort = Math.min(lossShort, capitalLossDeduction);
  const carryforwardShort = r2(lossShort - dedShort);
  const carryforwardLong = r2(lossLong - (capitalLossDeduction - dedShort));

  const ordinaryInvestmentIncome = r2(netShortTermGain + nonQualifiedDividends - capitalLossDeduction);
  const preferentialInvestmentIncome = r2(netLongTermGain + qualifiedDividends);
  const dividends = qualifiedDividends + nonQualifiedDividends;

  return {
    taxYear,
    records,
    saleProceeds: r2(saleProceeds),
    saleCostBasis: r2(saleCostBasis),
    shortTermRealized: r2(shortTermRealized),
    longTermRealized: r2(longTermRealized),
    realizedGainLoss: r2(shortTermRealized + longTermRealized),
    qualifiedDividends: r2(qualifiedDividends),
    nonQualifiedDividends: r2(nonQualifiedDividends),
    dividends: r2(dividends),
    netShortTermGain: r2(netShortTermGain),
    netLongTermGain: r2(netLongTermGain),
    netCapitalLoss: r2(netCapitalLoss),
    capitalLossDeduction: r2(capitalLossDeduction),
    capitalLossLimit: limit,
    carryforwardApplied: r2(cfShortIn + cfLongIn),
    carryforwardShort,
    carryforwardLong,
    capitalLossCarryforward: r2(carryforwardShort + carryforwardLong),
    ordinaryInvestmentIncome,
    preferentialInvestmentIncome,
    taxableInvestmentIncome: r2(ordinaryInvestmentIncome + preferentialInvestmentIncome),
    netInvestmentIncome: Math.max(0, r2(ordinaryInvestmentIncome + preferentialInvestmentIncome)),
    netInvestmentIncomeSigned: r2(ordinaryInvestmentIncome + preferentialInvestmentIncome),
    personalIdsHandled,
    ambiguities,
  };
}

/**
 * §1411 net investment income: add every signed component first (the
 * deductible capital loss is negative), then floor once. Flooring a component
 * early would stop an allowed loss from offsetting interest or dividends.
 */
export function combineNetInvestmentIncome(signedComponents: number[]): number {
  return Math.max(0, r2(signedComponents.reduce((sum, n) => sum + num(n), 0)));
}

/** Carryforward recorded in tax settings applies only to the year it was entered for. */
export function carryforwardForYear(
  settings: { capitalLossCarryforwardShort?: number; capitalLossCarryforwardLong?: number; capitalLossCarryforwardYear?: number | null } | null | undefined,
  taxYear: number,
): { short: number; long: number } {
  if (!settings || settings.capitalLossCarryforwardYear !== taxYear) return { short: 0, long: 0 };
  return { short: Math.max(0, num(settings.capitalLossCarryforwardShort)), long: Math.max(0, num(settings.capitalLossCarryforwardLong)) };
}
