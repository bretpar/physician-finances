/**
 * Canonical investment calculation — regression cases from the investment
 * income / tax engine correction. Baseline: $400,000 W-2 wages.
 */
import { describe, expect, it } from "vitest";
import { computeInvestmentPosition, investmentDuplicateKey, personalNetInvestmentIncome, type InvestmentPositionArgs } from "@/lib/investmentCalculation";
import { computeUnifiedTaxEstimate } from "@/lib/taxCalculationService";
import { makeInput } from "@/lib/taxValidation/defaults";
import { calculateIncrementalInvestmentTax } from "@/lib/investmentTaxRecommendation";
import { sourceCardGross } from "@/lib/recordSelectionBridge";

const YEAR = 2026;
const modern = (o: Record<string, unknown>) => ({
  id: "m1", entry_date: "2026-03-01", investment_income_type: "short_term_sale", asset_name_or_ticker: "VTI",
  sale_proceeds: null, cost_basis: null, taxable_amount: 0, is_qualified_dividend: true, notes: "", ...o,
});
const legacy = (o: Record<string, unknown>) => ({
  id: "s1", sale_date: "2026-03-01", total_sale_amount: 0, cost_basis: 0, gain_loss: 0, sale_type: "short_term", notes: "", ...o,
});
const personal = (o: Record<string, unknown>) => ({
  id: "p1", income_date: "2026-03-01", name: "Sale", income_type: "short_term_gain", ui_income_subtype: "short_term_gain",
  tax_category: "capital_gain", gross_amount: 0, cost_basis: null, realized_gain_loss: null, notes: "", ...o,
});
const position = (args: Partial<InvestmentPositionArgs>) => computeInvestmentPosition({ taxYear: YEAR, filingStatus: "single", ...args });
const run = (args: Partial<InvestmentPositionArgs>, filingStatus: any = "single") => {
  const pos = position({ filingStatus, ...args });
  const result = computeUnifiedTaxEstimate(makeInput({
    filingStatus,
    personalIncome: 400_000,
    personalW2: 400_000,
    netStockGain: pos.ordinaryInvestmentIncome,
    longTermCapitalGains: pos.preferentialInvestmentIncome,
    netInvestmentIncome: pos.netInvestmentIncome,
  }));
  return { pos, estimate: result.estimate, total: result.debug.totalGrossIncome };
};

describe("canonical investment calculation", () => {
  it("taxes realized gain, not proceeds: $100k proceeds / $80k basis → $420k total income (every ledger)", () => {
    expect(run({ investmentEntries: [modern({ sale_proceeds: 100_000, cost_basis: 80_000, taxable_amount: 20_000 })] }).total).toBe(420_000);
    expect(run({ stockTransactions: [legacy({ total_sale_amount: 100_000, cost_basis: 80_000, gain_loss: 20_000 })] }).total).toBe(420_000);
    const viaPersonal = run({ personalEntries: [personal({ gross_amount: 100_000, cost_basis: 80_000, realized_gain_loss: 20_000 })] });
    expect(viaPersonal.total).toBe(420_000);
    expect(viaPersonal.pos.saleProceeds).toBe(100_000);
    expect(viaPersonal.pos.saleCostBasis).toBe(80_000);
    expect(viaPersonal.pos.personalIdsHandled.has("p1")).toBe(true);
  });

  it("$100k proceeds / $100k basis → $400k total income; an explicit $0 taxable amount is respected", () => {
    expect(run({ personalEntries: [personal({ gross_amount: 100_000, cost_basis: 100_000, realized_gain_loss: 0 })] }).total).toBe(400_000);
    expect(run({ investmentEntries: [modern({ sale_proceeds: 100_000, cost_basis: 80_000, taxable_amount: 0 })] }).total).toBe(400_000);
  });

  it("legacy sale with no basis or gain is flagged and never taxed on proceeds", () => {
    const r = run({ personalEntries: [personal({ gross_amount: 100_000, cost_basis: 0, realized_gain_loss: 0 })] });
    expect(r.total).toBe(400_000);
    expect(r.pos.ambiguities.map((a) => a.type)).toContain("missing_basis");
  });

  it("nets a $20k short-term gain against a $5k long-term loss → $415k total income", () => {
    const r = run({ investmentEntries: [
      modern({ id: "a", taxable_amount: 20_000 }),
      modern({ id: "b", investment_income_type: "long_term_sale", taxable_amount: -5_000 }),
    ] });
    expect(r.total).toBe(415_000);
    expect(r.pos.netShortTermGain).toBe(15_000);
    expect(r.estimate.preferentialTaxableIncome).toBe(0);
  });

  it("$20k long-term gain is taxed preferentially, including legacy records", () => {
    for (const args of [
      { investmentEntries: [modern({ investment_income_type: "long_term_sale", taxable_amount: 20_000 })] },
      { stockTransactions: [legacy({ sale_type: "long_term", total_sale_amount: 50_000, cost_basis: 30_000, gain_loss: 20_000 })] },
      { personalEntries: [personal({ income_type: "long_term_gain", ui_income_subtype: "long_term_gain", gross_amount: 50_000, cost_basis: 30_000, realized_gain_loss: 20_000 })] },
    ]) {
      const r = run(args);
      expect(r.total).toBe(420_000);
      expect(r.estimate.preferentialTaxableIncome).toBe(20_000);
      expect(r.estimate.preferentialFederalTaxBeforeCredits).toBe(3_000); // 15%
    }
  });

  it("$5k net capital loss: $3,000 deduction and $2,000 carryforward (single); $1,500 for MFS", () => {
    const loss = { investmentEntries: [modern({ taxable_amount: -5_000 })] };
    const single = run(loss);
    expect(single.pos.capitalLossDeduction).toBe(3_000);
    expect(single.pos.capitalLossCarryforward).toBe(2_000);
    expect(single.total).toBe(397_000);
    const mfs = run(loss, "married_filing_separately");
    expect(mfs.pos.capitalLossDeduction).toBe(1_500);
    expect(mfs.pos.capitalLossCarryforward).toBe(3_500);
    expect(mfs.total).toBe(398_500);
  });

  it("qualified dividends stay preferential and are not consumed by capital losses", () => {
    const r = run({ investmentEntries: [
      modern({ id: "d", investment_income_type: "dividend", taxable_amount: 5_000 }),
      modern({ id: "l", taxable_amount: -10_000 }),
    ] });
    expect(r.pos.preferentialInvestmentIncome).toBe(5_000);
    expect(r.pos.capitalLossDeduction).toBe(3_000);
    expect(r.pos.capitalLossCarryforward).toBe(7_000);
  });

  it("applies an explicit prior-year carryforward before the annual limit", () => {
    const pos = position({ investmentEntries: [modern({ investment_income_type: "long_term_sale", taxable_amount: 4_000 })], carryforward: { short: 0, long: 10_000 } });
    expect(pos.netLongTermGain).toBe(0);
    expect(pos.capitalLossDeduction).toBe(3_000);
    expect(pos.capitalLossCarryforward).toBe(3_000);
  });

  it("counts a proven cross-ledger duplicate once, and flags an unproven one without removing it", () => {
    const entries = {
      investmentEntries: [modern({ sale_proceeds: 100_000, cost_basis: 80_000, taxable_amount: 20_000 })],
      stockTransactions: [legacy({ total_sale_amount: 100_000, cost_basis: 80_000, gain_loss: 20_000 })],
    };
    const unproven = run(entries);
    expect(unproven.total).toBe(440_000);
    const flag = unproven.pos.ambiguities.find((a) => a.type === "suspected_duplicate");
    expect(flag?.confirmKey).toBe(investmentDuplicateKey("investment:m1", "stock:s1"));
    expect(run({ ...entries, confirmedDuplicateKeys: [flag!.confirmKey!] }).total).toBe(420_000);
    // Proven by a shared record reference in notes.
    expect(run({
      investmentEntries: entries.investmentEntries,
      stockTransactions: [legacy({ total_sale_amount: 100_000, cost_basis: 80_000, gain_loss: 20_000, notes: "[paycheckmd-investment-ref:m1]" })],
    }).total).toBe(420_000);
  });

  it("counts separate identical trades in the same ledger and never flags them", () => {
    const r = run({ investmentEntries: [modern({ id: "a", taxable_amount: 20_000 }), modern({ id: "b", taxable_amount: 20_000 })] });
    expect(r.total).toBe(440_000);
    expect(r.pos.ambiguities).toHaveLength(0);
  });

  it("excludes prior-year and future-dated sales from current-year actual income", () => {
    const rows = [
      modern({ id: "old", entry_date: "2025-12-30", taxable_amount: 20_000 }),
      modern({ id: "future", entry_date: "2026-12-20", taxable_amount: 7_000 }),
    ];
    const old = personal({ id: "p-old", income_date: "2025-06-01", gross_amount: 90_000, cost_basis: 10_000, realized_gain_loss: 80_000 });
    const actual = run({ investmentEntries: rows, personalEntries: [old], asOf: "2026-06-30" });
    expect(actual.total).toBe(400_000);
    expect(actual.pos.personalIdsHandled.has("p-old")).toBe(true);
    expect(run({ investmentEntries: rows, personalEntries: [old] }).total).toBe(407_000); // projected stays distinct
  });

  it("counts $5,000 of dividends once, including in the diagnostic reconciliation", () => {
    const r = run({ investmentEntries: [modern({ investment_income_type: "dividend", taxable_amount: 5_000 })] });
    expect(r.total).toBe(405_000);
    const card = { kind: "capital_gains", net: r.pos.taxableInvestmentIncome, dividends: r.pos.dividends };
    expect(sourceCardGross([card] as any).capitalGains).toBe(5_000);
  });

  it("modern entries that were already correct stay correct", () => {
    const r = run({ investmentEntries: [
      modern({ id: "st", sale_proceeds: 30_000, cost_basis: 20_000, taxable_amount: 10_000 }),
      modern({ id: "lt", investment_income_type: "long_term_sale", sale_proceeds: 50_000, cost_basis: 35_000, taxable_amount: 15_000 }),
      modern({ id: "qd", investment_income_type: "dividend", taxable_amount: 2_000 }),
      modern({ id: "od", investment_income_type: "dividend", is_qualified_dividend: false, taxable_amount: 1_000 }),
    ] });
    expect(r.pos.ordinaryInvestmentIncome).toBe(11_000);
    expect(r.pos.preferentialInvestmentIncome).toBe(17_000);
    expect(r.total).toBe(428_000);
  });
});

describe("incremental investment withholding recommendation", () => {
  // $195,000 wages (single), baseline already excludes the entry being priced.
  const base = { filingStatus: "single" as const, baseOrdinaryTaxableIncome: 180_000, basePreferentialTaxableIncome: 0, baseMagi: 195_000, baseNetInvestmentIncome: 0 };

  it("$20k short-term gain on $195k wages → $570 incremental NIIT", () => {
    const before = position({});
    const after = position({ investmentEntries: [modern({ taxable_amount: 20_000 })] });
    const r = calculateIncrementalInvestmentTax({
      ...base,
      deltaOrdinary: after.ordinaryInvestmentIncome - before.ordinaryInvestmentIncome,
      deltaPreferential: after.preferentialInvestmentIncome - before.preferentialInvestmentIncome,
      deltaNetInvestmentIncome: after.netInvestmentIncome - before.netInvestmentIncome,
    });
    expect(r.niit).toBe(570);
    expect(r.federalIncomeTax).toBeGreaterThan(0);
    expect(r.total).toBe(r.federalIncomeTax + 570);
  });

  it("Edit excludes the saved entry exactly once before pricing its replacement", () => {
    const saved = [modern({ id: "edit-me", taxable_amount: 20_000 }), modern({ id: "other", taxable_amount: 5_000 })];
    const baseline = position({ investmentEntries: saved, excludeInvestmentEntryId: "edit-me" });
    expect(baseline.ordinaryInvestmentIncome).toBe(5_000);
    const replaced = position({
      investmentEntries: saved,
      excludeInvestmentEntryId: "edit-me",
      extraRecords: [{ key: "draft", ledger: "investment", id: "draft", date: "2026-03-01", kind: "short_term", label: "Draft", proceeds: null, costBasis: null, gain: 20_000 }],
    });
    expect(replaced.ordinaryInvestmentIncome - baseline.ordinaryInvestmentIncome).toBe(20_000);
  });
});

describe("final investment accuracy corrections", () => {
  it("a generic Personal Income loss is not a capital loss: no Schedule D netting, no carryforward, flagged for review", () => {
    const generic = { id: "g1", income_date: "2026-04-01", name: "Rental write-off", income_type: "other", ui_income_subtype: "loss", tax_category: "loss", gross_amount: 10_000, cost_basis: null, realized_gain_loss: null, notes: "" };
    const pos = position({ personalEntries: [generic], investmentEntries: [modern({ taxable_amount: 8_000 })] });
    expect(pos.personalIdsHandled.has("g1")).toBe(false); // stays on its established ordinary path
    expect(pos.netShortTermGain).toBe(8_000);              // not netted against the gain
    expect(pos.netCapitalLoss).toBe(0);
    expect(pos.capitalLossCarryforward).toBe(0);
    expect(pos.ambiguities.filter((a) => a.type === "ambiguous_loss").map((a) => a.keys)).toEqual([["personal:g1"]]);
    // Outside the year → no flag.
    expect(position({ personalEntries: [{ ...generic, income_date: "2025-04-01" }] }).ambiguities).toEqual([]);

    // Explicit capital loss still nets and carries forward.
    const explicit = position({ personalEntries: [{ ...generic, id: "c1", ui_income_subtype: "capital_loss" }] });
    expect(explicit.personalIdsHandled.has("c1")).toBe(true);
    expect(explicit.capitalLossDeduction).toBe(3_000);
    expect(explicit.capitalLossCarryforward).toBe(7_000);
    expect(explicit.ambiguities.some((a) => a.type === "ambiguous_loss")).toBe(false);
  });

  it("a legacy sale with no basis and no gain is flagged as understating tax, never taxed as zero-basis, and clears once corrected", () => {
    const incomplete = position({ stockTransactions: [legacy({ total_sale_amount: 50_000 })] });
    expect(incomplete.taxableInvestmentIncome).toBe(0); // not assumed to be a $50k gain
    expect(incomplete.ambiguities).toHaveLength(1);
    expect(incomplete.ambiguities[0]).toMatchObject({ type: "missing_basis", understatesTax: true, keys: ["stock:s1"] });

    const corrected = position({ stockTransactions: [legacy({ total_sale_amount: 50_000, cost_basis: 30_000, gain_loss: 20_000 })] });
    expect(corrected.ambiguities).toEqual([]);
    expect(corrected.taxableInvestmentIncome).toBe(20_000);
  });

  it("$400k W-2 + $5k Personal Income dividends + $5k taxable interest → $380 NIIT; tax-exempt interest excluded; ordinary income not doubled", () => {
    const row = (o: Record<string, unknown>) => ({ income_date: "2026-05-01", income_type: "other", tax_category: "ordinary", gross_amount: 5_000, cost_basis: null, realized_gain_loss: null, ...o });
    const rows = [
      row({ id: "d", ui_income_subtype: "dividend" }),
      row({ id: "i", ui_income_subtype: "interest" }),
      row({ id: "x", ui_income_subtype: "tax_exempt_interest", gross_amount: 9_000 }),
      row({ id: "o", ui_income_subtype: "other_income", gross_amount: 2_000 }),
      row({ id: "w", income_type: "w2", ui_income_subtype: "w2_user", tax_category: "w2", gross_amount: 400_000 }),
    ];
    expect(personalNetInvestmentIncome(rows)).toBe(10_000);
    const pos = position({ personalEntries: rows });
    expect(pos.netInvestmentIncome).toBe(0); // the capital ledgers do not also count them
    const result = computeUnifiedTaxEstimate(makeInput({
      filingStatus: "single",
      personalIncome: 410_000, // wages + the dividends and interest, once
      personalW2: 400_000,
      netInvestmentIncome: pos.netInvestmentIncome + personalNetInvestmentIncome(rows),
    }));
    expect(result.estimate.niit).toBe(380);
    expect(result.debug.totalGrossIncome).toBe(410_000);
  });
});
