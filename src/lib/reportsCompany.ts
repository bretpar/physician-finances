/**
 * Reports → which company a record belongs to.
 *
 * A record is tied to its company by the saved company id (`source_id` /
 * `company_id`), so renaming a company keeps its history together. The name
 * saved on the record is only a fallback for older records that carry no id
 * (or an id that no longer matches a company). Same order as the tax
 * estimate's income classifier. Nothing is rewritten: records keep the name
 * they were saved with, and reports show the company's current name.
 */
type Row = Record<string, any>;

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const savedId = (row: Row) => row.source_id ?? row.company_id ?? row.companyId ?? null;
const savedName = (row: Row) => String(row.entity ?? row.company ?? row.company_name ?? row.companyName ?? "").trim();

export interface ReportCompanyResolver<C extends Row = Row> {
  /** The company a record belongs to: by saved id, then by saved name. */
  companyOf: (row: Row | null | undefined) => C | undefined;
  /** The company's current name, or the record's own saved name when it has no company. */
  nameOf: (row: Row | null | undefined) => string | undefined;
  /** True when the record belongs to the selected company ("all" matches everything). */
  matches: (row: Row | null | undefined, filter: string) => boolean;
  /** One option per company, plus saved names that match no company. */
  options: (rows: readonly Row[]) => string[];
}

export function buildReportCompanyResolver<C extends Row>(companies: readonly C[]): ReportCompanyResolver<C> {
  const byId = new Map(companies.map((c) => [String(c.id), c] as const));
  const byName = new Map(companies.map((c) => [norm(c.name), c] as const));

  const companyOf = (row: Row | null | undefined): C | undefined => {
    if (!row) return undefined;
    const id = savedId(row);
    const name = norm(savedName(row));
    return (id != null && id !== "" ? byId.get(String(id)) : undefined)
      || (name && name !== "unassigned" ? byName.get(name) : undefined);
  };
  const nameOf = (row: Row | null | undefined) =>
    (companyOf(row)?.name as string | undefined) ?? (row ? savedName(row) || undefined : undefined);
  const matches = (row: Row | null | undefined, filter: string) => filter === "all" || nameOf(row) === filter;
  const options = (rows: readonly Row[]) => {
    const names = new Set<string>();
    for (const c of companies) if (c.name) names.add(String(c.name));
    for (const r of rows) { const n = nameOf(r); if (n) names.add(n); }
    return [...names].filter((n) => norm(n) !== "unassigned").sort();
  };
  return { companyOf, nameOf, matches, options };
}
