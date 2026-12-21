import { describe, it, expect } from "vitest";
import {
  ANNUAL_ELECTIONS_KEY, companyForTaxYear, directWithholdingElectionMeta, savedCompanyMeta,
} from "@/lib/companyYearElections";
import { closureWindowForYear, isClosedOn, type ClosureLookup } from "@/lib/companyClosure";

/** A made-up employer as the app loads it: the company's own saved amounts plus its settings. */
const employer = (meta: Record<string, unknown> = {}, extra = 75, expected: number | null = 400) => ({
  id: "co1", name: "Sample Health", employeeRole: "primary",
  currentExtraW4Withholding: extra, expectedFederalWithholdingPerPaycheck: expected,
  advancedFieldVisibility: meta,
});
const after = (c: ReturnType<typeof employer>, meta: Record<string, unknown> | null) => ({ ...c, advancedFieldVisibility: meta! });
const step4c = (c: any, year: number) => companyForTaxYear(c, year).currentExtraW4Withholding;
const expected = (c: any, year: number) => companyForTaxYear(c, year).expectedFederalWithholdingPerPaycheck;

describe("a withholding change made directly in Settings or Taxes → W-4", () => {
  it("a legacy employer with no elections: 2027 becomes $125, 2026 and earlier stay $75", () => {
    const legacy = employer();
    const saved = after(legacy, directWithholdingElectionMeta(legacy, { currentExtraW4Withholding: 125 }, 2027));
    expect(step4c(saved, 2027)).toBe(125);
    expect(step4c(saved, 2028)).toBe(125);
    expect(step4c(saved, 2026)).toBe(75);
    expect(step4c(saved, 2025)).toBe(75);
    // The company's own amounts are untouched: the change lives only in the 2027 election.
    expect(saved.currentExtraW4Withholding).toBe(75);
    expect(Object.keys(saved.advancedFieldVisibility[ANNUAL_ELECTIONS_KEY] as object)).toEqual(["2027"]);
    expect(expected(saved, 2026)).toBe(400);
  });

  it("an approved 2027 election is updated in place and the 2026 election is kept", () => {
    const meta = { [ANNUAL_ELECTIONS_KEY]: {
      "2026": { effectiveFrom: "2026-01-01", extraW4: 75, federalNormal: 300, w4: { filingStatus: "single" } },
      "2027": { effectiveFrom: "2027-01-01", extraW4: 420, federalNormal: 310, w4: { filingStatus: "married" } },
    } };
    // The app shows the company laid over with the running year (2027) before the edit.
    const shown = companyForTaxYear(employer(meta, 50), 2027);
    const next = directWithholdingElectionMeta(shown, { currentExtraW4Withholding: 125 }, 2027)!;
    const elections = next[ANNUAL_ELECTIONS_KEY] as Record<string, any>;
    expect(elections["2026"]).toEqual((meta[ANNUAL_ELECTIONS_KEY] as any)["2026"]);
    expect(elections["2027"]).toEqual({ effectiveFrom: "2027-01-01", extraW4: 125, federalNormal: 310, w4: { filingStatus: "married" } });
    const saved = after(employer(meta, 50), next);
    expect(step4c(saved, 2027)).toBe(125);
    expect(expected(saved, 2027)).toBe(435);
    expect(step4c(saved, 2026)).toBe(75);
    expect(expected(saved, 2026)).toBe(375);
    expect(step4c(saved, 2025)).toBe(50);
  });

  it("the year's Form W-4 entries on screen are never written over the company's own", () => {
    const meta = { w4_elections: { filingStatus: "single" }, [ANNUAL_ELECTIONS_KEY]: { "2027": { effectiveFrom: "2027-01-01", w4: { filingStatus: "married" } } } };
    const shown = companyForTaxYear(employer(meta), 2027);
    expect((shown.advancedFieldVisibility as any).w4_elections).toEqual({ filingStatus: "married" });
    expect(savedCompanyMeta(shown).w4_elections).toEqual({ filingStatus: "single" });
    const next = directWithholdingElectionMeta(shown, { currentExtraW4Withholding: 125 }, 2027)!;
    expect(next.w4_elections).toEqual({ filingStatus: "single" });
  });

  it("the expected federal withholding is the total: normal is saved once, Step 4(c) once", () => {
    const legacy = employer();
    const next = directWithholdingElectionMeta(legacy, { expectedFederalWithholdingPerPaycheck: 500, currentExtraW4Withholding: 125 }, 2027)!;
    expect((next[ANNUAL_ELECTIONS_KEY] as any)["2027"]).toEqual({ effectiveFrom: "2027-01-01", extraW4: 125, federalNormal: 375 });
    const saved = after(legacy, next);
    expect(expected(saved, 2027)).toBe(500);
    expect(expected(saved, 2026)).toBe(400);
  });

  it("an intentional $0 is kept, and clearing the expected amount falls back without touching earlier years", () => {
    const legacy = employer();
    const zero = after(legacy, directWithholdingElectionMeta(legacy, { currentExtraW4Withholding: 0 }, 2027));
    expect(step4c(zero, 2027)).toBe(0);
    expect(step4c(zero, 2026)).toBe(75);
    const cleared = after(zero, directWithholdingElectionMeta(zero, { expectedFederalWithholdingPerPaycheck: null }, 2027));
    expect(expected(cleared, 2026)).toBe(400);
    expect(step4c(cleared, 2027)).toBe(0);
  });

  it("a change that is not a withholding amount writes no election", () => {
    expect(directWithholdingElectionMeta(employer(), {}, 2027)).toBeNull();
  });
});

describe("closing a company in 2027 leaves 2026 as it was", () => {
  const lookup: ClosureLookup = {
    periods: [{ id: "p", companyId: "co1", closedOn: "2027-04-01", reopenedOn: null }],
    companies: [{ id: "co1", name: "Sample Health" }],
  };
  it("no 2026 date is closed and the 2026 window is the whole year", () => {
    expect(isClosedOn(lookup.periods, "co1", "2026-12-31")).toBe(false);
    expect(isClosedOn(lookup.periods, "co1", "2027-03-31")).toBe(false);
    expect(isClosedOn(lookup.periods, "co1", "2027-04-01")).toBe(true);
    // The closure does not touch 2026 at all; only 2027 gets a shortened window.
    expect(closureWindowForYear(lookup.periods, "co1", "2026-06-01", 2026)).toBeNull();
    expect(closureWindowForYear(lookup.periods, "co1", "2027-01-01", 2027)).toEqual({ openRemainingDays: 90, remainingDays: 365, yearDays: 365 });
  });
});
