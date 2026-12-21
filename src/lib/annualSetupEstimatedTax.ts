/**
 * Annual Financial Setup, page 5: federal estimated payments, safe harbor and
 * tax reserves for the staged year.
 *
 * Not a calculation of its own:
 *   • the federal tax is the plan's full-year estimate;
 *   • the safe-harbor amount is `computeSafeHarbor` over that tax and the
 *     draft's prior-year figures;
 *   • each quarter is `buildQuarterRecommendation` run over the staged year as
 *     its record set (as of the year's end, so every planned amount counts in
 *     its own quarter).
 *
 * Counted once:
 *   • withholding and payroll credits come off the tax before the quarters;
 *   • a paycheck shortfall the W-4 recommendations already ask for is left to
 *     them and is not asked for again as an estimated payment;
 *   • reserves are money set aside, never tax paid; a payment draws on its own
 *     quarter's reserves first (the helper's `resolveReserveFunding`).
 *
 * Nothing is saved and nothing in the draft is changed from here.
 * Pure and read-only.
 */
import type { TaxEstimate } from "./taxEngine";
import type { AnnualSetupDraft } from "./annualSetup";
import type { PreviewPaycheckRow } from "./annualFinancialPreview";
import type { SetupPlanView } from "./annualSetupSummary";
import type { SetupW4Recommendations } from "./annualSetupW4";
import { buildQuarterRecommendation, type QuarterNum } from "./quarterRecommendation";
import { computeSafeHarbor, type SafeHarborResult } from "./safeHarbor";
import { normalizePaymentJurisdiction } from "./federalCoverage";
import { additionalFundingNeeded } from "./taxReserves";

const cents = (x: number) => Math.round(x * 100) / 100;
const pos = (v: unknown) => Math.max(0, Number(v) || 0);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export type SetupQuarterLabel = "Q1" | "Q2" | "Q3" | "Q4";

export interface SetupRecordedPayment {
  payment_date: string;
  amount: number | string;
  applied_tax_year?: number | null;
  applied_quarter?: string | null;
  quarter?: string | null;
  jurisdiction?: string | null;
}

export interface SetupEstimatedQuarter {
  quarter: SetupQuarterLabel;
  /** Due date of this instalment (YYYY-MM-DD; the fourth falls in January of the next year). */
  dueDate: string;
  /** This quarter's share of the federal tax not handled through paychecks. */
  target: number;
  /** Federal estimated payments already recorded for this quarter. */
  paid: number;
  /** Payment still to send for this quarter, before anything the draft plans. */
  recommended: number;
  /** Federal payment the draft plans for this quarter. */
  planned: number;
  /** Recommended payment the draft does not plan yet. */
  notPlanned: number;
  /** Set aside from this quarter's income in the plan, before any payment. */
  reserved: number;
  /** Of that, still set aside after payments already made. */
  reservedAvailable: number;
  /** Recommended payment the quarter's reserves do not cover. */
  reserveShortfall: number;
}

export interface SetupReserveSource {
  /** Draft source to open on page 2; null for income recorded outside the plan. */
  sourceKey: string | null;
  rowKey: string;
  name: string;
  /** Periods planned in the year. */
  periods: number;
  plannedAnnual: number;
  /** Planned reserve as a percent of the income that is taxed; null without income. */
  plannedPct: number | null;
  /** Planned amount plus this source's share of what is missing. Equal to planned when reserves cover the need. */
  recommendedAnnual: number;
  recommendedPct: number | null;
  /** More to set aside each period over the year; 0 when covered. */
  morePerPeriod: number;
}

export type SetupEstimatedTaxStatus = "ready" | "no_estimate";

export interface SetupEstimatedTaxPlan {
  taxYear: number;
  status: SetupEstimatedTaxStatus;
  /** Federal income, self-employment, net investment and Additional Medicare tax for the year. */
  federalTax: number;
  /** Federal withholding from paychecks plus payroll credits on the return, as the plan stands. */
  withholdingAndCredits: number;
  /** Federal estimated payments already recorded for the year. */
  recordedFederalPayments: number;
  /** Federal estimated payments the draft plans. */
  plannedFederalPayments: number;
  /** withholding and credits + recorded + planned payments. Reserves are never in it. */
  paidOrScheduled: number;
  /** Federal tax left after everything paid or scheduled; 0 when covered. */
  leftToPay: number;
  /** Paid or scheduled beyond the projected federal tax. */
  paidBeyondTax: number;
  /** Paycheck shortfall the W-4 recommendations cover; not in any quarterly payment. */
  withholdingShortfallLeftToW4: number;
  /** Federal tax to pay outside paychecks: the basis of the quarterly payments. */
  outsidePaychecks: number;
  /** Recorded payments for the year not marked federal or state; credited to nothing until classified. */
  unclassifiedPayments: number;
  safeHarbor: SafeHarborResult;
  quarters: SetupEstimatedQuarter[];
  recommendedPaymentsTotal: number;
  paymentsNotPlannedTotal: number;
  reserves: {
    /** Set aside in the plan across the year, before any payment. */
    planned: number;
    /** Of that, paid out as estimated payments already recorded. */
    usedByRecordedPayments: number;
    /** Still set aside: planned − used. */
    available: number;
    /** Recommended federal payments still to send. */
    neededForFederalPayments: number;
    /** State tax still due after state withholding and recorded state payments. */
    neededForStateTax: number;
    needed: number;
    /** Needed beyond what is available; 0 when covered. */
    shortfall: number;
    /** Available beyond what is needed. */
    surplus: number;
    sources: SetupReserveSource[];
  };
}

export function buildSetupEstimatedTaxPlan(input: {
  draft: Pick<AnnualSetupDraft, "targetYear" | "plannedPayments" | "taxProfile" | "sources">;
  /** `buildSetupPlanView(...)` over the staged year. */
  view: Pick<SetupPlanView, "funding" | "sources">;
  /** The staged preview's dated paychecks and business payments. */
  paychecks: ReadonlyArray<PreviewPaycheckRow>;
  /** The plan's full-year estimate (`setupPlanEstimate`); null while it is unknown. */
  estimate: TaxEstimate | null | undefined;
  /** The W-4 recommendations built from the same estimate; null when there are none. */
  w4: Pick<SetupW4Recommendations, "status" | "shortfall"> | null | undefined;
  /** Saved estimated payments (any year; filtered here). */
  recordedPayments: ReadonlyArray<SetupRecordedPayment>;
  /** The saved quarterly method: equal quarters, or weighted by when income arrives. */
  quarterMethod?: "even" | "dynamic";
}): SetupEstimatedTaxPlan {
  const { draft, view, estimate } = input;
  const year = draft.targetYear;
  const e = estimate ?? null;

  const federalTax = cents(pos(e?.federalTax) + pos(e?.seTax?.total) + pos(e?.niit) + pos(e?.additionalMedicareWageTax));
  const withholdingAndCredits = cents(view.funding.federalWithholding + view.funding.anticipatedExcessSocialSecurityCredit);

  const forYear = input.recordedPayments.filter((p) => Number(p.applied_tax_year) === year);
  const recorded = forYear.map((p) => ({
    payment_date: p.payment_date, amount: pos(p.amount), applied_tax_year: year,
    applied_quarter: String(p.applied_quarter || p.quarter || "Q1"), jurisdiction: normalizePaymentJurisdiction(p.jurisdiction),
  }));
  const sumBy = (j: string) => cents(recorded.filter((p) => p.jurisdiction === j).reduce((s, p) => s + p.amount, 0));
  const recordedFederalPayments = sumBy("federal");
  const plannedFederal = draft.plannedPayments.filter((p) => p.appliedTaxYear === year && p.jurisdiction === "federal");
  const plannedState = draft.plannedPayments.filter((p) => p.appliedTaxYear === year && p.jurisdiction === "state");
  const plannedFederalPayments = cents(plannedFederal.reduce((s, p) => s + pos(p.amount), 0));
  const paidOrScheduled = cents(withholdingAndCredits + recordedFederalPayments + plannedFederalPayments);

  const safeHarbor = computeSafeHarbor({
    filingStatus: draft.taxProfile.filingStatus,
    currentYearTax: federalTax,
    totalPaid: paidOrScheduled,
    prior: {
      priorYearTax: draft.taxProfile.priorYearTax ?? null,
      priorYearAgi: draft.taxProfile.priorYearAgi ?? null,
      basis: draft.taxProfile.priorYearBasis === "final" ? "final" : "estimated",
    },
  });

  // A paycheck shortfall is the W-4 recommendations' to cover; it is not asked for twice.
  const withholdingShortfallLeftToW4 = input.w4?.status === "ready" ? cents(pos(input.w4.shortfall)) : 0;
  const outsidePaychecks = e ? cents(Math.max(0, federalTax - withholdingAndCredits - withholdingShortfallLeftToW4)) : 0;

  // The staged year as the helper's records: business payments carry their reserve; paychecks carry
  // nothing here because their withholding is already off the tax above.
  const business = input.paychecks.filter((p) => p.kind !== "w2");
  const incomeEntries = business.map((p, i) => ({
    id: `setup-${i}`, income_date: p.date, company: p.companyName, source_id: p.companyKey, income_type: "1099",
    additional_tax_reserve: pos(p.taxReserves), federal_withholding: 0,
  }));
  const weightTransactions = business.map((p) => ({
    transaction_type: "income", transaction_date: p.date,
    amount: Math.max(0, pos(p.businessRevenue) + pos(p.grossCompensation) - pos(p.businessExpenses)),
  }));
  const weighted = weightTransactions.some((t) => t.amount > 0);
  const asOf = new Date(year + 1, 0, 1);

  // Keep the helper's dated targets and reserve treatment. Only excess federal
  // funding rolls forward; a later payment must not erase an earlier deadline.
  let excessFederalFunding = 0;
  let recommendationRoom = cents(Math.max(0, outsidePaychecks - recordedFederalPayments));
  let unplannedRoom = cents(Math.max(0, recommendationRoom - plannedFederalPayments));
  const quarters: SetupEstimatedQuarter[] = ([1, 2, 3, 4] as QuarterNum[]).map((q) => {
    const rec = buildQuarterRecommendation({
      annualTaxLiability: outsidePaychecks,
      year, quarter: q, now: asOf,
      quarterMethod: input.quarterMethod === "dynamic" && weighted ? "dynamic" : "even",
      incomeEntries, personalEntries: [], transactions: [], weightTransactions, weightPersonalEntries: [],
      payments: recorded,
    });
    const label = rec.label as SetupQuarterLabel;
    const planned = cents(plannedFederal.filter((p) => p.quarter === label).reduce((s, p) => s + pos(p.amount), 0));
    const recommended = cents(Math.min(recommendationRoom, Math.max(0, rec.recommendedPaymentToMake - excessFederalFunding)));
    const notPlanned = cents(Math.min(unplannedRoom, Math.max(0, recommended - planned)));
    recommendationRoom = cents(Math.max(0, recommendationRoom - recommended));
    unplannedRoom = cents(Math.max(0, unplannedRoom - notPlanned));
    excessFederalFunding = cents(Math.max(0, excessFederalFunding + rec.federalPaymentsThisQuarter + planned - rec.quarterTarget));
    return {
      quarter: label,
      dueDate: iso(rec.deadline),
      target: cents(rec.quarterTarget),
      paid: cents(rec.federalPaymentsThisQuarter),
      recommended,
      planned,
      notPlanned,
      reserved: cents(rec.rawSavedThisQuarter),
      reservedAvailable: cents(rec.savedThisQuarter),
      reserveShortfall: cents(additionalFundingNeeded(recommended, rec.savedThisQuarter)),
    };
  });

  const recommendedPaymentsTotal = cents(quarters.reduce((s, q) => s + q.recommended, 0));
  const reservesPlanned = cents(quarters.reduce((s, q) => s + q.reserved, 0));
  const reservesAvailable = cents(quarters.reduce((s, q) => s + q.reservedAvailable, 0));
  // `stateTax` is what is left after the state withholding credited against it.
  const neededForStateTax = e
    ? cents(Math.max(0, pos(e.stateTax) - sumBy("state") - plannedState.reduce((s, p) => s + pos(p.amount), 0)))
    : 0;
  const needed = cents(recommendedPaymentsTotal + neededForStateTax);
  const shortfall = cents(additionalFundingNeeded(needed, reservesAvailable));

  // What is missing is shared by taxed income; no source is asked to set aside less.
  const rows = view.sources.filter((r) => r.incomeType !== "w2" && (r.taxableIncome > 0 || r.amounts.taxReserves > 0));
  const profit = (r: (typeof rows)[number]) => Math.max(0, r.taxableIncome - r.amounts.businessExpenses);
  const totalProfit = rows.reduce((s, r) => s + profit(r), 0);
  const draftKeys = new Set(draft.sources.map((s) => s.key));
  const pct = (amount: number, income: number) => (income > 0 ? Math.round((amount / income) * 10000) / 100 : null);
  const sources: SetupReserveSource[] = rows.map((r) => {
    const more = totalProfit > 0 ? cents(shortfall * (profit(r) / totalProfit)) : 0;
    const periods = r.amounts.paycheckCount;
    return {
      sourceKey: draftKeys.has(r.key) ? r.key : null,
      rowKey: r.key,
      name: r.name,
      periods,
      plannedAnnual: cents(r.amounts.taxReserves),
      plannedPct: pct(r.amounts.taxReserves, r.taxableIncome),
      recommendedAnnual: cents(r.amounts.taxReserves + more),
      recommendedPct: pct(r.amounts.taxReserves + more, r.taxableIncome),
      morePerPeriod: periods > 0 ? Math.ceil(more / periods) : 0,
    };
  });

  return {
    taxYear: year,
    status: e ? "ready" : "no_estimate",
    federalTax,
    withholdingAndCredits,
    recordedFederalPayments,
    plannedFederalPayments,
    paidOrScheduled,
    leftToPay: cents(Math.max(0, federalTax - paidOrScheduled)),
    paidBeyondTax: cents(Math.max(0, paidOrScheduled - federalTax)),
    withholdingShortfallLeftToW4,
    outsidePaychecks,
    unclassifiedPayments: sumBy("unknown"),
    safeHarbor,
    quarters,
    recommendedPaymentsTotal,
    paymentsNotPlannedTotal: cents(quarters.reduce((s, q) => s + q.notPlanned, 0)),
    reserves: {
      planned: reservesPlanned,
      usedByRecordedPayments: cents(reservesPlanned - reservesAvailable),
      available: reservesAvailable,
      neededForFederalPayments: recommendedPaymentsTotal,
      neededForStateTax,
      needed,
      shortfall,
      surplus: cents(Math.max(0, reservesAvailable - needed)),
      sources,
    },
  };
}
