import { describe, expect, it } from "vitest";
import { escapeCsvCell, toCsv } from "@/lib/csv";

describe("CSV spreadsheet injection protection", () => {
  it.each(["=1+1", "+SUM(A1:A2)", "-2+3", "@SUM(A1:A2)", "  =1+1", "\t=1+1"])(
    "neutralizes formula-leading string %j",
    (value) => {
      expect(escapeCsvCell(value)).toBe(`"'${value}"`);
    },
  );

  it("preserves ordinary text and escapes quotes", () => {
    expect(escapeCsvCell('Acme "West"')).toBe('"Acme ""West"""');
  });

  it("keeps numeric cells numeric, including negative amounts", () => {
    expect(escapeCsvCell(-42.5)).toBe('"-42.5"');
    expect(escapeCsvCell(0)).toBe('"0"');
  });

  it("applies protection to every string cell in a downloaded row", () => {
    expect(toCsv([["Company", "Amount"], ["=HYPERLINK(\"bad\")", -10]])).toBe(
      '"Company","Amount"\n"\'=HYPERLINK(""bad"")","-10"',
    );
  });
});
