/**
 * Year-specific employer elections for app code. See the shared core for the
 * storage rule. `companyForTaxYear` is the one way a calculation reads who
 * works a job, the Step 4(c) extra withholding and the Form W-4 entries for
 * a given tax year.
 */
import {
  ANNUAL_ELECTIONS_KEY, electionInForce, mergeCompanyYearElection, readCompanyYearElections, resolveElectionRole,
} from "../../supabase/functions/_shared/companyYearElectionsCore";
import { W4_ELECTIONS_KEY } from "./federalWithholdingEstimate";

export * from "../../supabase/functions/_shared/companyYearElectionsCore";

interface ElectionCompany {
  employeeRole?: unknown;
  currentExtraW4Withholding?: unknown;
  expectedFederalWithholdingPerPaycheck?: unknown;
  advancedFieldVisibility?: unknown;
  /** The company's own saved values, kept when a year view is laid over them. */
  electionBase?: { employeeRole: unknown; currentExtraW4Withholding: unknown; w4: unknown; expectedFederalWithholdingPerPaycheck?: unknown } | null;
}

const metaOf = (c: ElectionCompany): Record<string, unknown> =>
  (c.advancedFieldVisibility && typeof c.advancedFieldVisibility === "object" ? (c.advancedFieldVisibility as Record<string, unknown>) : {});

export const hasCompanyYearElections = (c: ElectionCompany): boolean => !!metaOf(c)[ANNUAL_ELECTIONS_KEY] && readCompanyYearElections(metaOf(c)).length > 0;

/**
 * The company as it stands in one tax year. A company without elections is
 * returned as is. Safe to apply to a company that already shows another year.
 */
export function companyForTaxYear<T extends ElectionCompany>(company: T, taxYear: number): T {
  if (!hasCompanyYearElections(company)) return company;
  const meta = metaOf(company);
  const base = company.electionBase ?? { employeeRole: company.employeeRole ?? null, currentExtraW4Withholding: company.currentExtraW4Withholding ?? 0, w4: meta[W4_ELECTIONS_KEY], expectedFederalWithholdingPerPaycheck: company.expectedFederalWithholdingPerPaycheck ?? null };
  const w4 = electionInForce(meta, taxYear, "w4") ?? base.w4;
  const nextMeta = { ...meta };
  if (w4 === undefined) delete nextMeta[W4_ELECTIONS_KEY]; else nextMeta[W4_ELECTIONS_KEY] = w4;
  const extraW4 = electionInForce(meta, taxYear, "extraW4") ?? base.currentExtraW4Withholding;
  const federalNormal = electionInForce(meta, taxYear, "federalNormal");
  return {
    ...company,
    employeeRole: electionInForce(meta, taxYear, "employeeRole") ?? base.employeeRole,
    currentExtraW4Withholding: extraW4,
    // The approved federal withholding each paycheck (normal plus Step 4(c)), where the company carries that figure.
    ...("expectedFederalWithholdingPerPaycheck" in company || federalNormal !== undefined
      ? { expectedFederalWithholdingPerPaycheck: federalNormal !== undefined ? Math.round((federalNormal + (Number(extraW4) || 0)) * 100) / 100 : base.expectedFederalWithholdingPerPaycheck ?? null }
      : {}),
    advancedFieldVisibility: nextMeta,
    electionBase: base,
  };
}

/** Every company for one tax year. The same list is returned when no company has elections. */
export function companiesForTaxYear<T extends ElectionCompany>(companies: ReadonlyArray<T>, taxYear: number): T[] {
  const list = companies as T[];
  return list.some(hasCompanyYearElections) ? list.map((c) => companyForTaxYear(c, taxYear)) : list;
}

/** The company's settings as saved: a year view's Form W-4 entries are put back to the company's own. */
export function savedCompanyMeta(company: ElectionCompany | null | undefined, meta?: unknown): Record<string, unknown> {
  const next = { ...((meta && typeof meta === "object" ? meta : company ? metaOf(company) : {}) as Record<string, unknown>) };
  const base = company?.electionBase;
  if (base) { if (base.w4 === undefined) delete next[W4_ELECTIONS_KEY]; else next[W4_ELECTIONS_KEY] = base.w4; }
  return next;
}

/**
 * A year-specific employer setting changed directly (Settings, Taxes → W-4)
 * is saved as the selected tax year's election, the way Annual Setup saves
 * it: who works the job (self or spouse), Step 4(c) and the expected federal
 * withholding. The company's own columns are what earlier years without an
 * election read, so they are never rewritten, and earlier years' elections
 * are kept. The year and later ones follow the change until a newer election.
 *
 * `expectedFederalWithholdingPerPaycheck` is the total each paycheck (normal
 * plus Step 4(c)); clearing it removes that year's own normal amount.
 * Returns the settings to save, or null when none of these changed.
 */
export function directYearElectionMeta(
  company: ElectionCompany,
  updates: { employeeRole?: unknown; currentExtraW4Withholding?: number | null; expectedFederalWithholdingPerPaycheck?: number | null },
  taxYear: number,
  meta?: unknown,
): Record<string, unknown> | null {
  const role = updates.employeeRole === "primary" || updates.employeeRole === "spouse" ? updates.employeeRole : undefined;
  const extraEdited = updates.currentExtraW4Withholding !== undefined;
  const totalEdited = updates.expectedFederalWithholdingPerPaycheck !== undefined;
  if (!role && !extraEdited && !totalEdited) return null;
  const amount = (v: unknown) => Math.max(0, Math.round((Number(v) || 0) * 100) / 100);
  const saved = savedCompanyMeta(company, meta);
  const extra = amount(extraEdited ? updates.currentExtraW4Withholding : companyForTaxYear(company, taxYear).currentExtraW4Withholding);
  const total = updates.expectedFederalWithholdingPerPaycheck;
  const all = mergeCompanyYearElection(saved, taxYear, {
    ...(role ? { employeeRole: role } : {}),
    ...(extraEdited ? { extraW4: extra } : {}),
    ...(totalEdited && total != null ? { federalNormal: amount(amount(total) - extra) } : {}),
  });
  if (totalEdited && total == null) {
    const entry = { ...(all[String(taxYear)] as Record<string, unknown>) };
    delete entry.federalNormal;
    all[String(taxYear)] = entry;
  }
  return { ...saved, [ANNUAL_ELECTIONS_KEY]: all };
}
/** @deprecated use `directYearElectionMeta`. */
export const directWithholdingElectionMeta = directYearElectionMeta;

/**
 * What to save on a company row (database column names) when its W-2 job is
 * set to Self or Spouse outside Settings, e.g. when onboarding is run again:
 * nothing when the year already reads that person, the company's own setting
 * when it never had one, otherwise the year's election, so earlier years keep
 * the attribution they had.
 */
export function ownershipChangePatch(
  row: { employee_role?: unknown; advanced_field_visibility?: unknown },
  role: "primary" | "spouse",
  taxYear: number,
): { employee_role?: "primary" | "spouse"; advanced_field_visibility?: Record<string, unknown> } {
  const meta = row.advanced_field_visibility;
  if (resolveElectionRole(meta, row.employee_role, taxYear) === role) return {};
  const unset = row.employee_role !== "primary" && row.employee_role !== "spouse";
  if (unset && electionInForce(meta, taxYear, "employeeRole") === undefined) return { employee_role: role };
  return { advanced_field_visibility: directYearElectionMeta({ employeeRole: row.employee_role, advancedFieldVisibility: meta }, { employeeRole: role }, taxYear)! };
}
