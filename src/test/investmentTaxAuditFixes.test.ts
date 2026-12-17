/**
 * Regression tests for the four defects confirmed by the independent
 * investment tax audit: reserve recommendation, NIIT floor, quarterly
 * weights with losses, and Tax Breakdown reconciliation.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { computeInvestmentPosition, combineNetInvestmentIncome, type InvestmentRecord } from "@/lib/investmentCalculation";
import { computeUnifiedTaxEstimate } from "@/lib/taxCalculationService";
import { makeInput } from "@/lib/taxValidation/defaults";
import {
  calculateIncrementalInvestmentTax, federalLiabilityOf, investmentRecommendationFromEstimates,
} from "@/lib/investmentTaxRecommendation";
import { buildQuarterRecommendation, investmentWeightAmount } from "@/lib/quarterRecommendation";
import { engineIncomeTaxSplit } from "@/lib/taxBreakdownEngineSplit";
import { getTaxYearConfig } from "@/lib/taxBrackets";

const YEAR = 2026;
const entry = (o: Record<string, unknown>) => ({
  id: "m1", entry_date: "2026-03-01", investment_income_type: "long_term_sale", asset_name_or_ticker: "VTI",
  sale_proceeds: null, cost_basis: null, taxable_amount: 0, is_qualified_dividend: true, notes: "", ...o,
});
const draft = (gain: number, kind: InvestmentRecord["kind"] = "long_term", date = "2026-06-01"): InvestmentRecord =>
  ({ key: "draft", ledger: "investment", id: "draft", date, kind, label: "Draft", proceeds: null, costBasis: null, gain });

/** Full household estimate for a set of investment records, the way useTaxEstimate assembles it. */
const household = (args: { investmentEntries?: any[]; extraRecords?: InvestmentRecord[]; excludeInvestmentEntryId?: string | null; interest?: number; wages?: number; children?: number; filingStatus?: any }) => {
  const filingStatus = args.filingStatus ?? "married_filing_jointly";
  const pos = computeInvestmentPosition({
    taxYear: YEAR, filingStatus, investmentEntries: args.investmentEntries ?? [],
    extraRecords: args.extraRecords, excludeInvestmentEntryId: args.excludeInvestmentEntryId,
  });
  const wages = args.wages ?? 395_000;
  const interest = args.interest ?? 0;
  const { estimate } = computeUnifiedTaxEstimate(makeInput({
    filingStatus,
    personalIncome: wages + interest,
    personalW2: wages,
    personalNonW2Income: interest,
    netStockGain: pos.ordinaryInvestmentIncome,
    longTermCapitalGains: pos.preferentialInvestmentIncome,
    netInvestmentIncome: combineNetInvestmentIncome([pos.netInvestmentIncomeSigned, interest]),
    qualifyingChildrenCount: args.children ?? 0,
  }));
  return { pos, estimate };
};

describe("1. investment reserve recommendation = full household before/after", () => {
  it("includes the income-dependent credit the simplified slice math missed", () => {
    const before = household({ children: 2 }).estimate;
    const after = household({ children: 2, extraRecords: [draft(20_000)] }).estimate;
    const rec = investmentRecommendationFromEstimates(before, after)!;
    // 15% long-term rate + 3.8% NIIT + $750 of child credit phased out ($50 per $1,000 over $400k).
    expect(after.taxCredits).toBe(before.taxCredits - 750);
    expect(rec.total).toBeCloseTo(20_000 * 0.15 + 20_000 * 0.038 + 750, 2);
    expect(rec.total).toBeCloseTo(federalLiabilityOf(after) - federalLiabilityOf(before), 2);
    // The replaced bracket-only calculation was $750 short on the same inputs.
    const simplified = calculateIncrementalInvestmentTax({
      filingStatus: "married_filing_jointly", taxYear: YEAR,
      baseOrdinaryTaxableIncome: before.taxableIncome - before.preferentialTaxableIncome,
      basePreferentialTaxableIncome: before.preferentialTaxableIncome,
      baseMagi: before.agi, baseNetInvestmentIncome: before.niitComputation.netInvestmentIncome,
      deltaOrdinary: 0, deltaPreferential: 20_000, deltaNetInvestmentIncome: 20_000,
    });
    expect(rec.total - simplified.total).toBeCloseTo(750, 2);
  });

  it("an existing entry is left out of the baseline once, so editing it is not priced twice", () => {
    const saved = [entry({ id: "e1", taxable_amount: 20_000 })];
    const before = household({ investmentEntries: saved, excludeInvestmentEntryId: "e1" });
    const after = household({ investmentEntries: saved, excludeInvestmentEntryId: "e1", extraRecords: [draft(20_000)] });
    expect(before.pos.preferentialInvestmentIncome).toBe(0);
    expect(after.pos.preferentialInvestmentIncome).toBe(20_000);
    const fresh = investmentRecommendationFromEstimates(household({}).estimate, household({ extraRecords: [draft(20_000)] }).estimate)!;
    expect(investmentRecommendationFromEstimates(before.estimate, after.estimate)!.total).toBeCloseTo(fresh.total, 2);
  });

  it("compares liabilities before withholding and payments, and never falls back to a simplified figure", () => {
    const before = household({}).estimate;
    const after = household({ extraRecords: [draft(20_000)] }).estimate;
    const paid = { ...after, taxesAlreadyWithheld: 999_999, remainingLiability: 0 };
    expect(investmentRecommendationFromEstimates(before, paid)!.total)
      .toBe(investmentRecommendationFromEstimates(before, after)!.total);
    expect(investmentRecommendationFromEstimates(null, after)).toBeNull();
    expect(investmentRecommendationFromEstimates(before, null)).toBeNull();
  });

  it("a draft dated in another tax year changes nothing in this year's calculation", () => {
    const other = household({ extraRecords: [draft(20_000, "long_term", "2027-02-01")] }).estimate;
    expect(investmentRecommendationFromEstimates(household({}).estimate, other)!.total).toBe(0);
  });

  it("the Investments form prices both sides for the entry's own tax year", () => {
    const src = readFileSync("src/pages/InvestmentIncome.tsx", "utf8");
    expect(src).toContain("useTaxEstimate({ excludeInvestmentEntryId: editingId, taxYear: draftTaxYear })");
    expect(src).toMatch(/taxYear: draftTaxYear,\s+extraInvestmentRecords:/);
    expect(src).not.toContain("calculateIncrementalInvestmentTax");
    expect(src).not.toContain("calculateInvestmentTaxRecommendation");
  });
});

describe("2. NIIT: allowed capital loss offsets other investment income", () => {
  it("$10,000 interest and a $9,000 capital loss → $266 NIIT, not $380", () => {
    const { pos, estimate } = household({
      filingStatus: "single", wages: 300_000, interest: 10_000,
      investmentEntries: [entry({ taxable_amount: -9_000 })],
    });
    expect(pos.capitalLossDeduction).toBe(3_000);
    expect(pos.netInvestmentIncome).toBe(0); // display figure stays floored
    expect(pos.netInvestmentIncomeSigned).toBe(-3_000);
    expect(estimate.niitComputation.netInvestmentIncome).toBe(7_000);
    expect(estimate.niit).toBeCloseTo(266, 2);
    // The premature floor produced $380.
    expect((Math.max(0, pos.netInvestmentIncome) + 10_000) * 0.038).toBeCloseTo(380, 2);
  });

  it("the single final floor never turns a net loss into negative investment income", () => {
    expect(combineNetInvestmentIncome([-3_000, 1_000])).toBe(0);
    expect(combineNetInvestmentIncome([-3_000, 10_000, 500])).toBe(7_500);
    expect(combineNetInvestmentIncome([5_000, 2_000])).toBe(7_000);
  });
});

describe("3. quarterly targets reconcile to the annual target when losses occur", () => {
  const wages = [
    { id: "w1", income_date: "2026-02-15", gross_amount: 100_000 },
    { id: "w2", income_date: "2026-04-15", gross_amount: 10_000 },
    { id: "w3", income_date: "2026-07-15", gross_amount: 100_000 },
    { id: "w4", income_date: "2026-10-15", gross_amount: 100_000 },
  ];
  const investmentEntries = [
    entry({ id: "g1", entry_date: "2026-02-20", taxable_amount: 40_000 }),
    entry({ id: "l1", entry_date: "2026-04-20", taxable_amount: -50_000 }),
  ] as any[];
  const targets = (extra: Record<string, unknown> = {}) => ([1, 2, 3, 4] as const).map((quarter) => buildQuarterRecommendation({
    annualTaxLiability: 60_000, quarterMethod: "dynamic", year: YEAR, quarter,
    personalEntries: wages, investmentEntries, now: new Date(YEAR, 1, 1), ...extra,
  } as any).quarterTarget);

  it("the four income-weighted targets add up to the annual liability", () => {
    const t = targets();
    expect(t.reduce((s, n) => s + n, 0)).toBeCloseTo(60_000, 2);
    // Weights: gains and wages only. Q1 140k, Q2 10k, Q3 100k, Q4 100k of 350k.
    expect(t[0]).toBeCloseTo(60_000 * 140 / 350, 2);
    expect(t[1]).toBeCloseTo(60_000 * 10 / 350, 2);
    // Signed weights gave Q1 140/300, Q2 0, Q3 and Q4 100/300 each: $68,000 for a $60,000 year.
    expect(60_000 * (140 + 0 + 100 + 100) / 300).toBeCloseTo(68_000, 2);
  });

  it("a loss weighs nothing; a gain weighs its taxable amount", () => {
    expect(investmentWeightAmount({ taxable_amount: -50_000 })).toBe(0);
    expect(investmentWeightAmount({ taxable_amount: 40_000 })).toBe(40_000);
    expect(investmentWeightAmount({ taxable_amount: null })).toBe(0);
  });

  it("a frozen closed quarter still only caps its own target; open quarters are unchanged", () => {
    const open = targets();
    const q1Frozen = buildQuarterRecommendation({
      annualTaxLiability: 60_000, quarterMethod: "dynamic", year: YEAR, quarter: 1,
      personalEntries: wages, investmentEntries, frozenQuarterTarget: 20_000, now: new Date(YEAR, 6, 1),
    } as any).quarterTarget;
    expect(q1Frozen).toBe(20_000);
    expect(targets({ now: new Date(YEAR, 6, 1) }).slice(1)).toEqual(open.slice(1));
  });

  it("the even method is untouched", () => {
    expect(targets({ quarterMethod: "even" })).toEqual([15_000, 15_000, 15_000, 15_000]);
  });
});

describe("4. Tax Breakdown reads the engine's split and shows NIIT", () => {
  const { estimate } = household({
    filingStatus: "single", wages: 300_000, interest: 10_000,
    investmentEntries: [entry({ taxable_amount: 50_000 }), entry({ id: "m2", investment_income_type: "short_term_sale", taxable_amount: -20_000 })],
  });
  const split = engineIncomeTaxSplit(estimate, getTaxYearConfig(YEAR).ordinaryBrackets.single);

  it("ordinary and preferential taxable income and tax are the engine's own", () => {
    expect(split.taxableLTCG).toBe(estimate.preferentialTaxableIncome);
    expect(split.taxableLTCG).toBe(30_000); // $50k long-term gain net of the $20k short-term loss
    expect(split.taxableOrdinaryIncome + split.taxableLTCG).toBeCloseTo(estimate.taxableIncome, 2);
    expect(split.ordinaryBracketCalc.total).toBe(estimate.ordinaryFederalTaxBeforeCredits);
    expect(split.ltcgBracketCalc.total).toBe(estimate.preferentialFederalTaxBeforeCredits);
    expect(split.ordinaryBracketCalc.lines.reduce((s, l) => s + l.taxInBracket, 0)).toBeCloseTo(split.ordinaryBracketCalc.total, 2);
  });

  it("the visible components add up to the total liability once NIIT has its own line", () => {
    expect(split.niit).toBeGreaterThan(0);
    const visible = split.ordinaryBracketCalc.total + split.ltcgBracketCalc.total - estimate.taxCredits
      + estimate.seTax.total + (estimate.additionalMedicareWageTax ?? 0) + estimate.stateTax + split.niit;
    expect(visible).toBeCloseTo(estimate.totalTaxLiability, 2);
    expect(visible - split.niit).not.toBeCloseTo(estimate.totalTaxLiability, 2);
  });

  it("the summary renders the NIIT line and the hook no longer rebuilds the split", () => {
    expect(readFileSync("src/components/tax-breakdown/TaxSummary.tsx", "utf8")).toContain("Net investment income tax (3.8%)");
    expect(readFileSync("src/components/tax-breakdown/TaxBreakdown.tsx", "utf8")).toContain("Net investment income tax (3.8%)");
    const hook = readFileSync("src/hooks/useTaxBreakdown.ts", "utf8");
    expect(hook).toContain("engineIncomeTaxSplit(estimate, ordBrackets)");
    expect(hook).not.toContain("federalTaxBeforeCredits - ordinaryBracketCalc.total");
  });
});
