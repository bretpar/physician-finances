/**
 * Tax-year date scope shared by the tax estimate pipeline.
 * Dates are YYYY-MM-DD strings, so string comparison is chronological.
 *
 *   • full year  → every record dated inside the tax year (incl. future-dated)
 *   • actual     → the same, cut off at today
 *
 * Records are only filtered in memory — nothing is edited or deleted.
 */
export function isInTaxYear(date: string | null | undefined, taxYear: number): boolean {
  const d = String(date ?? "");
  return d.length >= 10 && d.slice(0, 4) === String(taxYear);
}

export function isActualInTaxYear(date: string | null | undefined, taxYear: number, today: string): boolean {
  return isInTaxYear(date, taxYear) && String(date) <= today;
}
