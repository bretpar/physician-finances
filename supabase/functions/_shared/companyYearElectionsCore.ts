/**
 * Employer elections that start with a tax year (Annual Financial Setup).
 *
 * A plan approved before its year begins must not change the running year,
 * so Form W-4 entries, normal and Step 4(c) extra withholding, who works the job and the
 * tax treatment of the mandatory retirement / pension contribution are
 * stored per starting year in the company's settings
 * (`advanced_field_visibility.annual_elections["2027"]`) instead of in the
 * company's own columns. An election applies to its year and every later
 * year until a newer one; earlier years keep the company's saved values.
 * Shared by the app and the scheduled Planner job. Pure.
 */
export const ANNUAL_ELECTIONS_KEY = "annual_elections";

export type ElectionRole = "primary" | "spouse";
export interface CompanyYearElection {
  /** First day the election applies (January 1 of its year). */
  effectiveFrom: string;
  employeeRole?: ElectionRole;
  /** Form W-4 Step 4(c) extra federal withholding each paycheck. */
  extraW4?: number;
  /** Normal federal income tax withholding each paycheck, before Step 4(c), as approved for the year. */
  federalNormal?: number;
  /** Form W-4 entries, in the shape saved under `w4_elections`. */
  w4?: Record<string, unknown>;
  /** Tax treatment of the mandatory employee retirement / pension contribution on NEW payments. */
  pensionTax?: PensionTaxElection;
}
export type PensionTaxElection = "pretax" | "posttax";
export type ElectionField = "employeeRole" | "extraW4" | "federalNormal" | "w4" | "pensionTax";
const FIELDS: ElectionField[] = ["employeeRole", "extraW4", "federalNormal", "w4", "pensionTax"];
/** Company setting the election overlays (see `resolveMandatoryPensionTax`). */
export const MANDATORY_PENSION_TAX_SETTING = "mandatory_pension_tax";

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Saved elections by starting year, earliest first. Malformed entries are ignored. */
export function readCompanyYearElections(meta: unknown): Array<{ year: number; election: CompanyYearElection }> {
  const raw = asObject(asObject(meta)[ANNUAL_ELECTIONS_KEY]);
  const out: Array<{ year: number; election: CompanyYearElection }> = [];
  for (const [key, value] of Object.entries(raw)) {
    const year = Number(key);
    const v = asObject(value);
    if (!Number.isInteger(year) || year < 2000 || year > 2200) continue;
    const election: CompanyYearElection = { effectiveFrom: `${year}-01-01` };
    if (v.employeeRole === "primary" || v.employeeRole === "spouse") election.employeeRole = v.employeeRole;
    if (v.extraW4 != null && Number.isFinite(Number(v.extraW4))) election.extraW4 = Math.max(0, Number(v.extraW4));
    if (v.federalNormal != null && Number.isFinite(Number(v.federalNormal))) election.federalNormal = Math.max(0, Number(v.federalNormal));
    if (v.w4 && typeof v.w4 === "object") election.w4 = v.w4 as Record<string, unknown>;
    if (v.pensionTax === "pretax" || v.pensionTax === "posttax") election.pensionTax = v.pensionTax;
    if (FIELDS.some((f) => election[f] !== undefined)) out.push({ year, election });
  }
  return out.sort((a, b) => a.year - b.year);
}

/** The value of one election in force for a tax year, or undefined when the company's saved value applies. */
export function electionInForce<F extends ElectionField>(meta: unknown, taxYear: number, field: F): CompanyYearElection[F] | undefined {
  let value: CompanyYearElection[F] | undefined;
  for (const { year, election } of readCompanyYearElections(meta)) {
    if (year > taxYear) break;
    if (election[field] !== undefined) value = election[field];
  }
  return value;
}

/** Who works the job in a tax year: the election in force, else the company's saved role. */
export function resolveElectionRole(meta: unknown, savedRole: unknown, taxYear: number): string | null {
  return electionInForce(meta, taxYear, "employeeRole") ?? (typeof savedRole === "string" && savedRole ? savedRole : null);
}

/**
 * Tax treatment of the mandatory retirement / pension contribution for new
 * payments dated in a tax year: the election in force, else the company's own
 * setting (absent = post-tax). A saved payment keeps the treatment recorded with it.
 */
export function mandatoryPensionTaxForYear(meta: unknown, taxYear: number): PensionTaxElection {
  return electionInForce(meta, taxYear, "pensionTax") ?? (asObject(meta)[MANDATORY_PENSION_TAX_SETTING] === "pretax" ? "pretax" : "posttax");
}

/** The `annual_elections` value with this year's election merged in (other years kept). */
export function mergeCompanyYearElection(meta: unknown, year: number, election: Partial<Omit<CompanyYearElection, "effectiveFrom">>): Record<string, unknown> {
  const all = { ...asObject(asObject(meta)[ANNUAL_ELECTIONS_KEY]) };
  const next: Record<string, unknown> = { ...asObject(all[String(year)]), effectiveFrom: `${year}-01-01` };
  for (const f of FIELDS) if (election[f] !== undefined) next[f] = election[f];
  all[String(year)] = next;
  return all;
}

/**
 * The `annual_elections` value once the user changes a value directly: that
 * value is removed from every election already in force (starting year on or
 * before `throughYear`), so the direct change is what applies. Elections for
 * later years are kept. Null = the company has no elections to adjust.
 */
export function dropElectionFields(meta: unknown, fields: ReadonlyArray<ElectionField>, throughYear: number): Record<string, unknown> | null {
  const saved = asObject(meta)[ANNUAL_ELECTIONS_KEY];
  if (!saved || typeof saved !== "object") return null;
  const all: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(asObject(saved))) {
    const entry = { ...asObject(value) };
    if (Number(key) <= throughYear) for (const f of fields) delete entry[f];
    if (FIELDS.some((f) => entry[f] !== undefined)) all[key] = entry;
  }
  return all;
}
