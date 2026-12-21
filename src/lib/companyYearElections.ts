/**
 * Year-specific employer elections for app code. See the shared core for the
 * storage rule. `companyForTaxYear` is the one way a calculation reads who
 * works a job, the Step 4(c) extra withholding and the Form W-4 entries for
 * a given tax year.
 */
import {
  ANNUAL_ELECTIONS_KEY, electionInForce, readCompanyYearElections,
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
