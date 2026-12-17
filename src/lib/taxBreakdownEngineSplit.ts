import { calcBracketTax, type Bracket } from "@/lib/taxBrackets";

/** Engine outputs the Tax Breakdown displays for the federal income-tax split. */
export interface EngineIncomeTaxOutputs {
  taxableIncome: number;
  preferentialTaxableIncome: number;
  ordinaryFederalTaxBeforeCredits: number;
  preferentialFederalTaxBeforeCredits: number;
  niit: number;
}

/**
 * Ordinary / preferential taxable income and tax for the Tax Breakdown, read
 * from the canonical engine (never rebuilt from page-local gain totals). The
 * bracket lines are a display of the engine's own ordinary taxable income.
 */
export function engineIncomeTaxSplit(estimate: EngineIncomeTaxOutputs, ordinaryBrackets: Bracket[]) {
  const taxableLTCG = Math.max(0, Number(estimate.preferentialTaxableIncome) || 0);
  const taxableOrdinaryIncome = Math.max(0, (Number(estimate.taxableIncome) || 0) - taxableLTCG);
  return {
    taxableOrdinaryIncome,
    taxableLTCG,
    ordinaryBracketCalc: {
      lines: calcBracketTax(taxableOrdinaryIncome, ordinaryBrackets).lines,
      total: Number(estimate.ordinaryFederalTaxBeforeCredits) || 0,
    },
    ltcgBracketCalc: { lines: [], total: Number(estimate.preferentialFederalTaxBeforeCredits) || 0 },
    niit: Number(estimate.niit) || 0,
  };
}
