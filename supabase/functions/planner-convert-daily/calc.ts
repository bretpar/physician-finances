// deno-lint-ignore-file no-explicit-any
// Pure calculation helpers for the daily conversion job (unit-tested from src/test).
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
import { occurrenceFicaWages, pricePlannedPaycheck, plannedSavedPayrollAmounts, socialSecurityWageBaseFor, automaticPayrollParts, hasPayrollTreatmentNotes, buildPayrollEmployerIdentity, payrollAccumulatorKey, resolvePayrollTaxpayer, type PayrollTaxpayer } from "../_shared/payrollTaxCore.ts";
import { resolveElectionRole } from "../_shared/companyYearElectionsCore.ts";
import { occurrencePayrollDetail, postTaxTotal, retirementCashSplit, section125Detail, readPayrollDetail, withPayrollDetail } from "../_shared/payrollDetailCore.ts";
import { scoreRecordedIncomeMatch, scoreRecordedBusinessMatch, pickLikelyMatch } from "../_shared/plannerMatchCore.ts";
// ── Mirrors src/hooks/useProjectedIncome.ts resolveOccurrenceDetail and
// src/lib/plannerOccurrenceLedger.ts (splitStreamTax, buildOccurrenceLedgerFields).
// Edge runtime cannot import app code; keep these in sync.
const num = (v: unknown) => Number(v || 0);
export function splitStreamTax(s: Row) {
  const agg = num(s.taxes_withheld);
  const payroll = num(s.federal_withholding) + num(s.ss_withholding) + num(s.medicare_withholding);
  const state = num(s.state_withholding);
  const near = (a: number, b: number) => Math.abs(a - b) < 0.005;
  if (payroll + state > 0 && (near(agg, payroll) || near(agg, payroll + state))) {
    return { taxesWithheld: Math.round(payroll * 100) / 100, stateSeparate: true };
  }
  return { taxesWithheld: agg, stateSeparate: false };
}
/**
 * Edited occurrence Tax: when withholding components are classified, Tax is
 * federal + SS + Medicare (state deducted once separately) — even if a legacy
 * saved total included state. Aggregate-only totals stay untouched.
 */
export function splitOverrideTax(ov: Row) {
  const payroll = num(ov.federal_withholding) + num(ov.ss_withholding) + num(ov.medicare_withholding);
  if (payroll + num(ov.state_withholding) > 0) {
    return { taxesWithheld: Math.round(payroll * 100) / 100, stateSeparate: true };
  }
  return { taxesWithheld: num(ov.taxes_withheld), stateSeparate: false };
}
export function resolveOccurrence(s: Row, ov: Row | undefined, date: string) {
  const modified = ov?.action === "modify";
  const detailed = modified && !!ov?.has_detailed_breakdown;
  const snapshot = modified && (detailed || [
    ov?.federal_withholding, ov?.state_withholding, ov?.ss_withholding, ov?.medicare_withholding,
    ov?.healthcare_deduction, ov?.hsa_contribution, ov?.additional_tax_reserve,
  ].some((v) => num(v) > 0));
  const pick = (o: unknown, sv: unknown) => num(snapshot ? o : sv);
  const wpick = (o: unknown, sv: unknown) => num(modified ? o : sv);
  const tax = modified && ov ? splitOverrideTax(ov) : splitStreamTax(s);
  return {
    date: modified && ov?.new_date ? ov.new_date : date,
    amount: modified ? num(ov?.paycheck_amount) : num(s.paycheck_amount),
    taxesWithheld: tax.taxesWithheld,
    stateSeparate: tax.stateSeparate,
    retirement401k: modified ? num(ov?.retirement_401k) : num(s.retirement_401k),
    employerRetirement: modified ? num(ov?.employer_retirement_contribution) : num(s.employer_retirement_contribution),
    preTaxDeductions: modified ? num(ov?.pre_tax_deductions) : num(s.pre_tax_deductions),
    fsaNotes: modified ? ov?.notes : s.notes,
    // Labelled detail (dental, vision, after-tax, retirement classification): same rule as the app.
    payrollDetail: occurrencePayrollDetail(s.notes, ov?.notes, !!modified),
    healthcareDeduction: pick(ov?.healthcare_deduction, s.healthcare_deduction),
    hsaContribution: pick(ov?.hsa_contribution, s.hsa_contribution),
    // Withholding classifications come only from the edited occurrence (never inherited).
    federalWithholding: wpick(ov?.federal_withholding, s.federal_withholding),
    stateWithholding: wpick(ov?.state_withholding, s.state_withholding),
    ssWithholding: wpick(ov?.ss_withholding, s.ss_withholding),
    medicareWithholding: wpick(ov?.medicare_withholding, s.medicare_withholding),
    additionalTaxReserve: pick(ov?.additional_tax_reserve, s.additional_tax_reserve),
    hasDetailedBreakdown: detailed,
    isModified: !!modified,
    copiedPayrollTreatment: !modified && hasPayrollTreatmentNotes(s.notes),
    isSkipped: ov?.action === "skip",
  };
}
export function ledgerFields(o: Row, employerReduces: boolean) {
  const healthcare = num(o.healthcareDeduction), hsa = num(o.hsaContribution);
  const rem = num(o.preTaxDeductions) - healthcare - hsa;
  const otherPre = o.hasDetailedBreakdown ? (rem > 0 ? Math.round(rem * 100) / 100 : 0) : num(o.preTaxDeductions);
  const gross = num(o.amount), taxes = num(o.taxesWithheld), ret = num(o.retirement401k);
  // Shared funding rule (mirrors buildOccurrenceLedgerFields): the occurrence's own methods, else the company setting.
  const cash = retirementCashSplit({ employee: ret, employer: o.employerRetirement, funding: o.payrollDetail?.fund, employerReducesByDefault: employerReduces });
  const deposited = Math.round(Math.max(0, gross - taxes - (o.stateSeparate ? num(o.stateWithholding) : 0) - otherPre - cash.fromDeposit
    - healthcare - hsa
    - (o.type === "bonus" ? 0 : postTaxTotal(o.payrollDetail))) * 100) / 100;
  return {
    gross_amount: gross, paycheck_amount: gross, deposited_amount: deposited,
    federal_withholding: num(o.federalWithholding), state_withholding: num(o.stateWithholding),
    ss_withholding: num(o.ssWithholding), medicare_withholding: num(o.medicareWithholding),
    taxes_withheld: taxes, pre_tax_deductions: otherPre, retirement_401k: ret,
    fsa_health: num(o.fsaDeductions?.health),
    fsa_dependent_care: num(o.fsaDeductions?.dependent_care),
    fsa_limited_purpose: num(o.fsaDeductions?.limited_purpose),
    employer_retirement_contribution: num(o.employerRetirement),
    healthcare_deduction: healthcare, hsa_contribution: hsa,
    additional_tax_reserve: num(o.additionalTaxReserve),
  };
}

/** Notes for a paycheck recorded by the job, carrying its labelled payroll detail (mirrors plannerRecordNotes). */
export function recordNotes(o: Row): string {
  const bonus = o.type === "bonus";
  return withPayrollDetail(`From planner${bonus ? " (bonus)" : ""}`, bonus ? null : o.payrollDetail);
}

/** Edge equivalent of projectFsa; parity tested, no inferred FSA from unlabeled money. */
export function applyFsa(o: Row, metadata: Row, w2: boolean) {
  // Bonuses keep their own explicit deductions; never inherit paycheck defaults.
  if (!w2 || o.type === "bonus") return o;
  const cfg = metadata?.fsa_deductions || {};
  let included: Row = {};
  try { included = JSON.parse(/\[paycheckmd-fsa:(\{[^\n]*\})\]/.exec(o.fsaNotes || "")?.[1] || "{}"); } catch { /* malformed legacy notes */ }
  const amounts: Row = {};
  let added = 0;
  for (const k of ["health", "dependent_care", "limited_purpose"]) {
    const c = cfg[k];
    const explicit = included[k] != null && Number.isFinite(Number(included[k])) && Number(included[k]) >= 0;
    const automatic = c?.enabled && (!c.startDate || o.date >= c.startDate) && (!c.endDate || o.date <= c.endDate)
      ? Math.max(0, num(c.perPaycheck)) : 0;
    amounts[k] = explicit ? Number(included[k]) : automatic;
    if (!explicit) added += automatic;
  }
  return { ...o, preTaxDeductions: Math.max(0, num(o.preTaxDeductions)) + added, fsaDeductions: amounts };
}

/** Mirrors resolveHealthcarePretaxPayroll: W-2 premium designated a pre-tax payroll benefit. */
export function healthcarePretax(companyType: unknown, metadata: Row | null | undefined): boolean {
  const t = String(companyType || "").toLowerCase().trim();
  if (!["w2", "w2_user", "w2_partner", "scorp_w2"].includes(t)) return false;
  const v = metadata || {};
  if ((v.healthcare_deduction ?? v.owner_healthcare) === false) return false;
  return v.healthcare_pretax_payroll === true || v.healthcare_pretax_payroll === "pretax";
}

/** Recorded paycheck → Social Security / Medicare wages (mirrors paycheckSection125). */
export function recordedFicaWages(row: Row, pretax: boolean): number {
  return occurrenceFicaWages({
    gross: num(row.paycheck_amount), otherPreTax: num(row.pre_tax_deductions),
    fsaTotal: Math.max(0, num(row.fsa_health)) + Math.max(0, num(row.fsa_dependent_care)) + Math.max(0, num(row.fsa_limited_purpose))
      + section125Detail(readPayrollDetail(row.notes)),
    hsa: num(row.hsa_contribution), healthcare: num(row.healthcare_deduction), healthcarePretax: pretax,
  });
}

/**
 * Shared payroll walk for one scheduled occurrence (same rule as the app's
 * applyPlannedPayrollTax): priced from the employer's recorded year-to-date
 * wages. Edited occurrences, bonuses and unclassified totals keep their
 * amounts. Always returns `ficaWages` so the caller can advance the
 * employer's year-to-date after recording.
 */
export function applyPayrollTax(
  o: Row,
  opts: { w2: boolean; healthcarePretax?: boolean; baseline?: { actualWages?: number; actualSocialSecurityWithheld?: number } },
) {
  const fsa = o.fsaDeductions || {};
  const healthcare = num(o.healthcareDeduction), hsa = num(o.hsaContribution);
  const rem = num(o.preTaxDeductions) - healthcare - hsa;
  const otherPreTax = o.hasDetailedBreakdown ? (rem > 0 ? rem : 0) : num(o.preTaxDeductions);
  const ficaWages = occurrenceFicaWages({
    gross: num(o.amount), otherPreTax,
    fsaTotal: Math.max(0, num(fsa.health)) + Math.max(0, num(fsa.dependent_care)) + Math.max(0, num(fsa.limited_purpose))
      + (o.type === "bonus" ? 0 : section125Detail(o.payrollDetail)),
    hsa, healthcare, healthcarePretax: !!opts.healthcarePretax,
  });
  const wageBase = socialSecurityWageBaseFor(Number(String(o.date).slice(0, 4)));
  // Same rule as the app: an edited paycheck keeps typed-in amounts, but one
  // whose Social Security / Medicare were left automatic still follows the limits.
  // Social Security and Medicare are tracked separately: typing one in keeps the other calculated.
  const payrollTreatment = !!o.isModified || !!o.copiedPayrollTreatment;
  const parts = payrollTreatment ? automaticPayrollParts(o.fsaNotes) : { socialSecurity: false, medicare: false };
  const ownAmounts = o.type === "bonus" || !o.stateSeparate;
  const edited = payrollTreatment || !!o.hasDetailedBreakdown;
  const fixedSocialSecurity = ownAmounts || (edited && !parts.socialSecurity);
  const fixedMedicare = ownAmounts || (edited && !parts.medicare);
  const fixed = fixedSocialSecurity && fixedMedicare;
  if (!opts.w2 || fixed || !wageBase) return { ...o, ficaWages: opts.w2 ? ficaWages : 0 };
  const priced = pricePlannedPaycheck({
    wageBase,
    employer: { key: "employer", ...(opts.baseline || {}) },
    paycheck: {
      date: o.date, employerKey: "employer", ficaWages,
      // Same rule as the app: a calculated amount with nothing saved is priced at the standard rate.
      ...plannedSavedPayrollAmounts({ socialSecurity: o.ssWithholding, medicare: o.medicareWithholding, fixedSocialSecurity, fixedMedicare, automatic: parts }),
      fixedSocialSecurity, fixedMedicare,
    },
  });
  return {
    ...o,
    ficaWages,
    ssWithholding: priced.socialSecurity,
    medicareWithholding: priced.medicare,
    taxesWithheld: Math.round((num(o.taxesWithheld) - priced.takeHomeChange) * 100) / 100,
  };
}

const BUSINESS_INCOME_TYPES = new Set(["1099", "1099_schedule_c", "k1", "k1_partnership", "scorp_distribution"]);
const isBusinessIncome = (t: unknown) => BUSINESS_INCOME_TYPES.has(String(t || "").toLowerCase().trim());

/**
 * The Planner's likely-match review rule, for the scheduled job: the recorded
 * row (personal income entry or business income transaction) that the Planner
 * would show as a match for this occurrence, or null. A match means the
 * paycheck may already be recorded, so the job must not create another draft
 * until the user confirms or dismisses it in the Planner.
 *
 * `used` holds rows already claimed by an earlier occurrence in this run and
 * is updated here; `owners` maps a ledger row to the occurrence that already
 * owns it through a saved conversion.
 */
export function findLikelyRecordedMatch(
  occ: { date: string; amount: number; bonusId?: string | null },
  stream: { id: string; company?: string | null; source_id?: string | null; company_type?: string | null },
  rows: ReadonlyArray<Row>,
  opts: { bucket: "personal" | "business"; used: Set<string>; owners?: Map<string, string> },
): Row | null {
  const selfKey = occ.bonusId ? `bonus:${occ.bonusId}` : `stream:${stream.id}:${occ.date}`;
  const planned = { date: occ.date, grossAmount: num(occ.amount), label: String(stream.company || ""), sourceId: stream.source_id ?? null };
  const plannedBusiness = isBusinessIncome(stream.company_type);
  const candidates: Array<{ row: Row; score: number }> = [];
  for (const r of rows) {
    if (opts.used.has(r.id)) continue;
    const owner = opts.owners?.get(r.id);
    if (owner && owner !== selfKey) continue;
    if (stream.source_id && r.source_id && stream.source_id !== r.source_id) continue;
    let score: number | null;
    if (opts.bucket === "business") {
      if (r.status !== "active" || r.transaction_type !== "income") continue;
      score = scoreRecordedBusinessMatch(planned, r);
    } else {
      if (r.status === "projected") continue;
      // Never across W-2 and business income.
      if (r.income_type && stream.company_type && isBusinessIncome(r.income_type) !== plannedBusiness) continue;
      score = scoreRecordedIncomeMatch(planned, r);
    }
    if (score != null) candidates.push({ row: r, score });
  }
  const best = pickLikelyMatch(candidates);
  if (!best) return null;
  opts.used.add(best.row.id);
  return best.row;
}


/**
 * Employer + person identity for paychecks dated in ONE calendar year.
 * Who works a job follows the election in force in the paycheck's own year,
 * never the day the job runs: a December 31 paycheck recorded by a January
 * run keeps December's assignment, and an election approved for next year
 * does not reach back. Mirrors payrollCompaniesForYear + buildPlannerPayrollIdentity.
 */
export function payrollIdentityForYear(
  companies: ReadonlyArray<{ id: string; name?: string | null; advanced_field_visibility?: unknown; employee_role?: string | null }>,
  streams: ReadonlyArray<{ source_id?: string | null; company?: string | null; ui_income_subtype?: string | null }>,
  year: number,
) {
  const identity = buildPayrollEmployerIdentity([
    ...companies.map((c) => ({ id: c.id, name: c.name, role: resolveElectionRole(c.advanced_field_visibility, c.employee_role, year) })),
    ...streams.map((st) => ({ id: st.source_id, name: st.company })),
  ]);
  const planned = new Map<string, Set<PayrollTaxpayer>>();
  for (const st of streams) {
    const id = identity.employerId(st.source_id, st.company);
    if (!planned.has(id)) planned.set(id, new Set());
    planned.get(id)!.add(resolvePayrollTaxpayer(identity.role(id), st.ui_income_subtype));
  }
  return {
    year,
    employerId: (sourceId: unknown, name: unknown) => identity.employerId(sourceId, name),
    taxpayerForStream(st: { source_id?: string | null; company?: string | null; ui_income_subtype?: string | null }): PayrollTaxpayer {
      return resolvePayrollTaxpayer(identity.role(identity.employerId(st.source_id, st.company)), st.ui_income_subtype);
    },
    keyForStream(st: { source_id?: string | null; company?: string | null; ui_income_subtype?: string | null }): string {
      return payrollAccumulatorKey(identity.employerId(st.source_id, st.company), this.taxpayerForStream(st));
    },
    keyForEntry(r: { source_id?: string | null; company?: string | null; ui_income_subtype?: string | null; income_type?: string | null }): string {
      const id = identity.employerId(r.source_id, r.company);
      const role = identity.role(id);
      const p = planned.get(id);
      const taxpayer: PayrollTaxpayer = role === "primary" || role === "spouse"
        ? role
        : p && p.size === 1 ? [...p][0] : resolvePayrollTaxpayer(null, r.ui_income_subtype ?? r.income_type);
      return payrollAccumulatorKey(id, taxpayer);
    },
  };
}
