// Tax Breakdown reconciliation rows — PRESENTATION ONLY.
// Every amount is a canonical engine output or a difference of two of them, so
// each chain (gross income → AGI → taxable income, taxes → total, payments →
// counted) adds up to the engine's own totals. No tax rule lives here.

export interface RetirementCompanyAmount {
  companyName: string;
  amount: number;
}

export interface ReconciliationInput {
  /** Engine income components. When absent the chain starts at total return income. */
  engineW2Income?: number;
  engineGrossBusinessIncome?: number;
  engineNetBusinessProfit?: number;
  engineOtherIncome?: number;
  totalReturnIncomeBeforeAdjustments: number;
  w2PreTaxDeductions: number;
  w2TaxableIncomeBase: number;
  preTaxDeductions: number;
  retirement401k: number;
  healthInsuranceDeduction: number;
  studentLoanInterestDeduction: number;
  seDeductibleHalf: number;
  agi: number;
  deductionApplied: number;
  qbiDeduction?: number;
  totalTaxableIncome: number;
  federalTaxBeforeCredits?: number;
  federalTaxAfterCredits?: number;
  seTax?: { total: number };
  additionalMedicareWageTax?: number;
  niit?: number;
  personalStateTax?: number;
  businessStateTax?: number;
  totalEstimatedTax?: number;
  federalWithheldPaid?: number;
  estimatedPaymentsMade?: number;
  additionalMedicareWithheld?: number;
  excessSocialSecurityCredit?: number;
  countedCreditsTotal?: number;
  remainingTaxDue?: number;
  retirementDetail?: {
    selfEmployedEmployer: RetirementCompanyAmount[];
    employeeByCompany: RetirementCompanyAmount[];
    /** Employee money recorded outside paychecks (standalone records), by company. */
    standaloneEmployeeByCompany?: RetirementCompanyAmount[];
    /** Recorded on a merged payment record and counted nowhere: shown, never summed. */
    recordedNotDeducted?: RetirementCompanyAmount[];
  };
}

const n = (v: unknown) => Number(v) || 0;
const CENT = 0.005;

function mergeByCompany(rows: RetirementCompanyAmount[] | undefined): RetirementCompanyAmount[] {
  const map = new Map<string, number>();
  for (const r of rows ?? []) {
    if (!(n(r.amount) > CENT)) continue;
    const name = r.companyName || "Unassigned";
    map.set(name, (map.get(name) ?? 0) + n(r.amount));
  }
  return Array.from(map, ([companyName, amount]) => ({ companyName, amount }));
}

/** Employee vs self-employed employer split of the engine's retirement deduction. */
export function splitRetirementDeduction(d: Pick<ReconciliationInput, "retirement401k" | "retirementDetail">) {
  const total = n(d.retirement401k);
  const employerCompanies = mergeByCompany(d.retirementDetail?.selfEmployedEmployer);
  const selfEmployedEmployer = Math.min(total, employerCompanies.reduce((s, r) => s + r.amount, 0));
  const employee = total - selfEmployedEmployer;
  const employeeCompanies = mergeByCompany(d.retirementDetail?.employeeByCompany);
  // Standalone records keep their own company line, at the recorded amount.
  const standaloneCompanies = mergeByCompany(d.retirementDetail?.standaloneEmployeeByCompany);
  // What the company lines do not explain, so they still add up to the
  // employee total: below zero it is money over an annual limit, above zero it
  // is deductible money no company record carries.
  const employeeOther =
    employee - employeeCompanies.reduce((s, r) => s + r.amount, 0) - standaloneCompanies.reduce((s, r) => s + r.amount, 0);
  const limitAdjustment = employeeOther < -CENT ? employeeOther : 0;
  const unattributed = employeeOther > CENT ? employeeOther : 0;
  const recordedNotDeducted = mergeByCompany(d.retirementDetail?.recordedNotDeducted);
  return {
    total, employee, selfEmployedEmployer, employeeCompanies, standaloneCompanies, employeeOther,
    limitAdjustment, unattributed, recordedNotDeducted, employerCompanies,
  };
}

export function buildTaxBreakdownReconciliation(d: ReconciliationInput) {
  const hasEngineIncome = d.engineW2Income != null && d.engineGrossBusinessIncome != null;
  const w2Income = n(d.engineW2Income);
  const grossBusiness = n(d.engineGrossBusinessIncome);
  const otherIncome = n(d.engineOtherIncome);
  const returnIncome = n(d.totalReturnIncomeBeforeAdjustments);

  const grossIncome = hasEngineIncome ? w2Income + grossBusiness + otherIncome : returnIncome;
  const businessExpenses = hasEngineIncome ? grossBusiness - n(d.engineNetBusinessProfit) : 0;
  // What actually came off W-2 wages (the engine never takes wages below $0).
  const w2PreTax = hasEngineIncome ? w2Income - n(d.w2TaxableIncomeBase) : 0;
  const incomeAfterBusinessExpenses = grossIncome - businessExpenses;

  const adjustments =
    n(d.preTaxDeductions) + n(d.retirement401k) + n(d.healthInsuranceDeduction) +
    n(d.studentLoanInterestDeduction) + n(d.seDeductibleHalf);
  const agi = n(d.agi);

  const taxableBeforeQbi = Math.max(0, agi - n(d.deductionApplied));
  const deductionUsed = Math.max(0, agi) - taxableBeforeQbi;
  const taxable = n(d.totalTaxableIncome);
  const qbiUsed = n(d.qbiDeduction) > CENT ? taxableBeforeQbi - taxable : 0;

  const federalAfterCredits = n(d.federalTaxAfterCredits);
  const creditsUsed = n(d.federalTaxBeforeCredits) - federalAfterCredits;
  const taxComponents =
    federalAfterCredits + n(d.seTax?.total) + n(d.additionalMedicareWageTax) + n(d.niit) +
    n(d.personalStateTax) + n(d.businessStateTax);
  const paymentComponents =
    n(d.federalWithheldPaid) + n(d.estimatedPaymentsMade) + n(d.additionalMedicareWithheld) +
    n(d.excessSocialSecurityCredit);

  return {
    hasEngineIncome,
    grossIncome,
    businessExpenses,
    incomeAfterBusinessExpenses,
    w2PreTax,
    returnIncome,
    adjustments,
    agi,
    deductionUsed,
    taxableBeforeQbi,
    qbiUsed,
    taxable,
    creditsUsed,
    retirement: splitRetirementDeduction(d),
    /** Each should be ~0: displayed rows minus the engine total they lead to. */
    residuals: {
      returnIncome: grossIncome - businessExpenses - w2PreTax - returnIncome,
      agi: returnIncome - adjustments - agi,
      taxableIncome: Math.max(0, agi) - deductionUsed - qbiUsed - taxable,
      totalTax: taxComponents - n(d.totalEstimatedTax),
      payments: paymentComponents - n(d.countedCreditsTotal),
      remaining: Math.max(0, n(d.totalEstimatedTax) - n(d.countedCreditsTotal)) - n(d.remainingTaxDue),
    },
  };
}

/** Reconciliation fields read straight off the engine's debug breakdown. */
export function engineReconciliationFields(debug: {
  w2Income: number; grossBusinessIncome: number; netBusinessProfit: number; otherIncome: number; qbiDeduction: number;
}) {
  return {
    engineW2Income: n(debug.w2Income),
    engineGrossBusinessIncome: n(debug.grossBusinessIncome),
    engineNetBusinessProfit: n(debug.netBusinessProfit),
    engineOtherIncome: n(debug.otherIncome),
    qbiDeduction: n(debug.qbiDeduction),
  };
}
