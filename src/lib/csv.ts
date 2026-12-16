export type CsvCell = string | number | null | undefined;

/**
 * Spreadsheet applications may evaluate string cells beginning with a formula
 * marker even when the CSV field is quoted. Prefix those strings with an
 * apostrophe so they are displayed as text. Numeric values remain numeric.
 */
export function escapeCsvCell(value: CsvCell): string {
  let text = String(value ?? "");
  if (typeof value === "string" && (/^[\s]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text))) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

export function toCsv(rows: CsvCell[][]): string {
  return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\n");
}
