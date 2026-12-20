/**
 * Annual Financial Setup, page 5: the combined plan view. Every figure is
 * read from the staged annual preview (the same dated paychecks pages 2 and 3
 * show) and the shared plan summary; nothing is forecast again here.
 *
 * Kept apart on purpose:
 *   • taxable income vs cash received (K-1 allocation vs distribution);
 *   • tax reserves (cash set aside) vs tax payments (money sent);
 *   • employer retirement (never employee cash);
 *   • estimated payments paid out of reserves are subtracted from cash once.
 *
 * Pure and read-only.
 */
import type { ForecastIncomeAddOn } from "./annualSetup";
import { emptyPreviewAmounts, type AnnualFinancialPreview, type PreviewAmounts } from "./annualFinancialPreview";
import {
  buildAnnualBaseline, buildAnnualPlanSummary, k1CashRow, setupBenefitLabel,
  type AnnualPlanSummary, type AnnualPlanTaxFigures, type AnnualSetupDraft, type SetupIncomeType, type SetupSource, type StagedAnnualSetup,
} from "./annualSetup";

const cents = (x: number) => Math.round(x * 100) / 100;
const pos = (v: unknown) => Math.max(0, Number(v) || 0);
const AMOUNT_KEYS = Object.keys(emptyPreviewAmounts()) as Array<keyof PreviewAmounts>;
const addInto = (into: PreviewAmounts, row: PreviewAmounts) => {
  for (const k of AMOUNT_KEYS) into[k] = cents(into[k] + (Number(row[k]) || 0));
};

export interface SetupPlanSourceRow {
  key: string;
  name: string;
  incomeType: SetupIncomeType;
  taxpayer: "primary" | "spouse";
  /** The year's totals of every schedule this source reads (K-1 cash follows the distribution). */
  amounts: PreviewAmounts;
  /** Business: income that is taxed. W-2: 0. */
  taxableIncome: number;
  /** Business: cash that actually arrives (K-1: distributions). W-2: 0. */
  cashReceipts: number;
  /** Planned reserve as a percent of taxable income; null without income. */
  reservePct: number | null;
  /** W-2: first paycheck with no Social Security because this employer's annual ceiling is reached. */
  socialSecurityStopsOn: string | null;
  /** Paychecks already recorded and confirmed (the rest are estimates). */
  recordedCount: number;
  /** Regular paychecks in the year and their gross pay, bonuses left out (the per-paycheck basis for W-4 amounts). */
  regularPaycheckCount: number;
  regularPaycheckGross: number;
}

export interface SetupPlanMonth extends PreviewAmounts {
  /** 0–11. */
  month: number;
  income: number;
  /** Planned estimated tax payments dated in this month. */
  plannedPayments: number;
  /** Recorded and planned payments paid this month. Paid from reserves first. */
  estimatedPayments: number;
  /** The part of this month's payments the reserves did not cover; already taken out of `availableCash`. */
  paymentsBeyondReserves: number;
  /** What changes this month: Social Security stopping, pay, benefit and retirement changes. */
  notes: string[];
}

export interface SetupPlanFunding {
  /** Estimated annual household tax; null when it could not be calculated. */
  liability: number | null;
  federalWithholding: number;
  stateWithholding: number;
  anticipatedExcessSocialSecurityCredit: number;
  /** Cash set aside for tax. Not a payment. */
  plannedReserves: number;
  recordedEstimatedPayments: number;
  plannedEstimatedPayments: number;
  /** Recorded and planned payments paid out of the reserves. Counted once. */
  paymentsFundedByReserves: number;
  /** Reserves left after the payments they fund. */
  reservesAfterPayments: number;
  /** withholding + credit + recorded payments + planned payments + reserves left over. */
  totalFunding: number;
  /** Tax not yet covered by any of the above; 0 when covered; null without a liability. */
  gap: number | null;
  /** Funding beyond the estimated tax; null without a liability. */
  surplus: number | null;
}

export interface SetupPlanView {
  taxYear: number;
  summary: AnnualPlanSummary;
  totalProjectedIncome: number;
  w2Compensation: number;
  business1099: { revenue: number; expenses: number; profit: number };
  k1: { taxableIncome: number; cashDistributions: number; expenses: number };
  /** Recorded investment income plus the anticipated amount still ahead, as the tax estimate counts it. */
  investmentIncome: number;
  recordedInvestmentIncome: number;
  otherIncome: number;
  /** Deposits, expenses, reserves and cash for the year (K-1 cash follows the distribution). */
  annual: PreviewAmounts;
  sources: SetupPlanSourceRow[];
  months: SetupPlanMonth[];
  funding: SetupPlanFunding;
  availableCashAfterAllocations: number;
  /** Paychecks in the plan, and how many are already recorded and confirmed. */
  paycheckCount: number;
  recordedPaycheckCount: number;
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const setupMonthName = (month: number) => MONTH_NAMES[month] ?? "";

export function buildSetupPlanView(input: {
  draft: AnnualSetupDraft;
  staged: StagedAnnualSetup;
  preview: AnnualFinancialPreview;
  tax: AnnualPlanTaxFigures;
}): SetupPlanView {
  const { draft, staged, preview, tax } = input;
  const year = draft.targetYear;
  const summary = buildAnnualPlanSummary(input);

  const sourceByStream = new Map<string, SetupSource>();
  for (const s of draft.sources) for (const id of staged.streamIdsBySource[s.key] ?? []) sourceByStream.set(id, s);

  const rowFor = new Map<string, SetupPlanSourceRow>();
  const sources: SetupPlanSourceRow[] = [];
  const months: SetupPlanMonth[] = Array.from({ length: 12 }, (_, month) => ({ ...emptyPreviewAmounts(), month, income: 0, plannedPayments: 0, estimatedPayments: 0, paymentsBeyondReserves: 0, notes: [] }));
  const annual = emptyPreviewAmounts();
  const additionalMedicareSeen = new Set<string>();
  let recordedPaycheckCount = 0;

  // A recorded paycheck outside any schedule belongs to the source that employer already has.
  const sourceByCompany = new Map<string, SetupSource>();
  for (const raw of preview.paychecks) {
    const src = sourceByStream.get(raw.streamId);
    if (src && !sourceByCompany.has(`${raw.kind}:${raw.companyKey}`)) sourceByCompany.set(`${raw.kind}:${raw.companyKey}`, src);
  }

  for (const raw of preview.paychecks) {
    const src = sourceByStream.get(raw.streamId) ?? (raw.streamId ? undefined : sourceByCompany.get(`${raw.kind}:${raw.companyKey}`));
    // K-1: cash follows the distribution; the taxable allocation is untouched.
    const row = k1CashRow(raw, src);
    const key = src?.key ?? `company:${raw.kind}:${raw.companyKey}`;
    let out = rowFor.get(key);
    if (!out) {
      out = {
        key,
        name: src?.companyName || raw.companyName,
        incomeType: src?.incomeType ?? (raw.kind === "w2" ? "w2" : raw.kind === "business" ? "1099" : "other"),
        taxpayer: src?.taxpayer ?? "primary",
        amounts: emptyPreviewAmounts(), taxableIncome: 0, cashReceipts: 0, reservePct: null, socialSecurityStopsOn: null, recordedCount: 0,
        regularPaycheckCount: 0, regularPaycheckGross: 0,
      };
      rowFor.set(key, out);
      sources.push(out);
    }
    addInto(out.amounts, row);
    addInto(annual, row);
    if (row.recorded) { out.recordedCount += 1; recordedPaycheckCount += 1; }
    if (row.type === "paycheck") { out.regularPaycheckCount += 1; out.regularPaycheckGross = cents(out.regularPaycheckGross + row.grossCompensation); }
    const m = row.month >= 0 && row.month < 12 ? months[row.month] : null;
    if (m) addInto(m, row);
    if (row.socialSecurityCeilingApplied && !out.socialSecurityStopsOn) {
      out.socialSecurityStopsOn = row.date;
      m?.notes.push(`Social Security withholding stops at ${out.name}, so deposits there rise.`);
    }
    if (row.additionalMedicareApplied && !additionalMedicareSeen.has(key)) {
      additionalMedicareSeen.add(key);
      m?.notes.push(`Additional Medicare withholding (0.9%) begins at ${out.name}.`);
    }
  }

  for (const out of sources) {
    if (out.incomeType === "w2") continue;
    out.taxableIncome = cents(out.amounts.businessRevenue + out.amounts.grossCompensation);
    out.cashReceipts = out.amounts.expectedDeposits;
    out.reservePct = out.taxableIncome > 0 ? Math.round((out.amounts.taxReserves / out.taxableIncome) * 10000) / 100 : null;
  }

  // Dated changes the user planned, shown in the month they begin.
  const inYear = (d: string | undefined) => typeof d === "string" && d.startsWith(`${year}-`);
  const note = (date: string, text: string) => { months[Number(date.slice(5, 7)) - 1]?.notes.push(text); };
  for (const s of draft.sources) {
    const name = s.companyName || "Income";
    // A change that takes effect on January 1 is the whole plan, not a mid-year change.
    const midYear = (d: string | undefined): d is string => inYear(d) && d! > `${year}-01-01`;
    if (s.action === "modify" && midYear(s.effectiveDate)) note(s.effectiveDate, `${name}: pay changes.`);
    if (s.action === "end" && inYear(s.effectiveDate)) note(s.effectiveDate, `${name}: last payment.`);
    if (s.action === "new" && midYear(s.effectiveDate)) note(s.effectiveDate, `${name}: first payment.`);
    for (const c of s.benefitChanges ?? []) {
      if (midYear(c.effectiveDate)) note(c.effectiveDate, `${name}: ${setupBenefitLabel(c.field)} ${pos(c.amount) > 0 ? "changes" : "ends"}.`);
    }
    for (const b of s.bonuses ?? []) if (inYear(b.date) && s.action !== "none") note(b.date, `${name}: ${b.name || "bonus"}.`);
  }
  for (const a of draft.deferralAdjustments ?? []) {
    const s = draft.sources.find((x) => x.key === a.sourceKey);
    if (s && inYear(a.effectiveDate)) note(a.effectiveDate, `${s.companyName || "Income"}: retirement contribution changes.`);
  }
  // Payments by month, from the shared summary: the part the reserves did not
  // cover leaves that month's available cash, so the months add up to the year.
  for (const m of months) {
    const s = summary.months[m.month];
    m.income = cents(m.grossCompensation + m.businessRevenue);
    if (!s) continue;
    m.plannedPayments = s.plannedPayments;
    m.estimatedPayments = s.estimatedPayments;
    m.paymentsBeyondReserves = s.paymentsBeyondReserves;
    m.availableCash = cents(m.availableCash - s.paymentsBeyondReserves);
  }

  const k1Rows = sources.filter((s) => s.incomeType === "k1");
  const k1Taxable = cents(k1Rows.reduce((s, r) => s + r.taxableIncome, 0));
  const k1Expenses = cents(k1Rows.reduce((s, r) => s + r.amounts.businessExpenses, 0));
  const revenue1099 = cents(annual.businessRevenue - k1Taxable);
  const expenses1099 = cents(annual.businessExpenses - k1Expenses);

  // Tax funding. Reserves are cash set aside; a planned payment is paid out of
  // them first, so that payment and the reserve behind it count once.
  const reserves = summary.plannedReserves;
  const planned = summary.plannedEstimatedPayments;
  const fundedByReserves = summary.paymentsFundedByReserves;
  const reservesAfterPayments = cents(reserves - fundedByReserves);
  const credit = summary.anticipatedExcessSocialSecurityCredit;
  const totalFunding = cents(tax.federalWithholding + tax.stateWithholding + credit + tax.recordedEstimatedPayments + planned + reservesAfterPayments);
  const liability = tax.totalLiability;

  return {
    taxYear: year,
    summary,
    totalProjectedIncome: cents(annual.grossCompensation + annual.businessRevenue + summary.investmentIncome + summary.otherIncome),
    w2Compensation: annual.grossCompensation,
    business1099: { revenue: revenue1099, expenses: expenses1099, profit: cents(revenue1099 - expenses1099) },
    k1: { taxableIncome: k1Taxable, cashDistributions: cents(k1Rows.reduce((s, r) => s + r.cashReceipts, 0)), expenses: k1Expenses },
    investmentIncome: summary.investmentIncome,
    recordedInvestmentIncome: summary.recordedInvestmentIncome,
    otherIncome: summary.otherIncome,
    annual,
    sources,
    months,
    funding: {
      liability,
      federalWithholding: cents(tax.federalWithholding),
      stateWithholding: cents(tax.stateWithholding),
      anticipatedExcessSocialSecurityCredit: credit,
      plannedReserves: reserves,
      recordedEstimatedPayments: cents(tax.recordedEstimatedPayments),
      plannedEstimatedPayments: planned,
      paymentsFundedByReserves: fundedByReserves,
      reservesAfterPayments,
      totalFunding,
      gap: liability == null ? null : cents(Math.max(0, liability - totalFunding)),
      surplus: liability == null ? null : cents(Math.max(0, totalFunding - liability)),
    },
    availableCashAfterAllocations: summary.availableCashAfterAllocations,
    paycheckCount: annual.paycheckCount,
    recordedPaycheckCount,
  };
}

/**
 * The plan exactly as shown, ready to be kept as the baseline when the user
 * approves it. Building it saves nothing; approval is a separate step.
 */
export function prepareSetupBaseline(input: {
  draft: AnnualSetupDraft;
  staged: StagedAnnualSetup;
  preview: AnnualFinancialPreview;
  tax: AnnualPlanTaxFigures;
  approvedOn: string;
}) {
  const view = buildSetupPlanView(input);
  return buildAnnualBaseline({
    draft: input.draft, preview: input.preview, summary: view.summary, tax: input.tax, approvedOn: input.approvedOn,
    assumptions: { taxProfile: input.draft.taxProfile, forecastIncome: input.draft.forecastIncome },
  });
}

/**
 * Tax figures for the plan from the shared annual tax estimate. The liability
 * is gross (before any withholding); state withholding counts only up to the
 * state tax it pays, so it never funds federal tax. Without an estimate the
 * liability is unknown (null) and withholding is the staged paychecks' own.
 */
export function setupTaxFiguresFromEstimate(
  estimate: {
    totalTaxLiability: number; stateTax: number; federalWithheld: number;
    personalStateWithheldCredited?: number; businessStateWithheldCredited?: number; additionalMedicareWithheld?: number;
  } | null | undefined,
  preview: Pick<AnnualFinancialPreview, "annual">,
  recordedEstimatedPayments: number,
  extra: Pick<AnnualPlanTaxFigures, "recordedPayments" | "forecastIncome"> = {},
): AnnualPlanTaxFigures {
  if (!estimate) {
    return {
      ...extra,
      totalLiability: null, federalLiability: null, stateLiability: null,
      federalWithholding: preview.annual.federalWithholding, stateWithholding: preview.annual.stateWithholding,
      recordedEstimatedPayments: cents(pos(recordedEstimatedPayments)),
    };
  }
  const stateCredited = pos(estimate.personalStateWithheldCredited) + pos(estimate.businessStateWithheldCredited);
  const stateLiability = cents(pos(estimate.stateTax) + stateCredited);
  const federalLiability = cents(pos(estimate.totalTaxLiability) - pos(estimate.stateTax));
  return {
    ...extra,
    totalLiability: cents(federalLiability + stateLiability),
    federalLiability,
    stateLiability,
    federalWithholding: cents(pos(estimate.federalWithheld) + pos(estimate.additionalMedicareWithheld)),
    stateWithholding: cents(stateCredited),
    recordedEstimatedPayments: cents(pos(recordedEstimatedPayments)),
  };
}

/**
 * The estimate page 5 prices the plan with: always the full-year figure
 * (recorded income plus what is still planned), whatever the app-wide Actual
 * Only / Projected display choice is. That choice is left untouched.
 */
export function setupPlanEstimate<T>(result: { forecastEstimate: T | null; estimate?: T | null }): T | null {
  return result.forecastEstimate ?? null;
}

/** Anticipated income as the full-year tax estimate counted it (recorded first, then the forecast still ahead). */
export function setupForecastIncomeFromInputs(canonicalInputs: { includePlannedTaxInputs: unknown } | null | undefined): ForecastIncomeAddOn | null {
  const addOn = (canonicalInputs?.includePlannedTaxInputs as { forecastIncomeAddOn?: ForecastIncomeAddOn } | null | undefined)?.forecastIncomeAddOn;
  return addOn ?? null;
}
