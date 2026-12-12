/**
 * "Review payments" destination: the payment list on Tax Overview, opened on
 * the tax year the warning is about (not whatever year the header shows).
 */
export const REVIEW_YEAR_PARAM = "reviewYear";

export function reviewPaymentsPath(taxYear: number): string {
  return `/taxes?${REVIEW_YEAR_PARAM}=${taxYear}#payment-history`;
}

/** Year named by a Review payments link, or null when the URL has none. */
export function reviewYearFromSearch(search: string | null | undefined): number | null {
  const raw = new URLSearchParams(search || "").get(REVIEW_YEAR_PARAM);
  if (!raw) return null;
  const y = Number(raw);
  return Number.isInteger(y) && y > 1900 && y < 3000 ? y : null;
}
