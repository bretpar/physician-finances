/**
 * Annual Setup page 5: estimated payments, safe harbor and reserves for a
 * mixed W-2 / 1099 household, from the staged year, the shared safe-harbor
 * and quarterly helpers, and the same estimate the W-4 recommendations use.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  employerRetirementReducesByStream, fsaConfigsByStream, generateYearScopedProjectedPaychecks, healthcarePretaxByStream,
} from "@/hooks/useProjectedIncome";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import { prefillAnnualSetupDraft, stageAnnualSetup, type AnnualSetupDraft } from "@/lib/annualSetup";
import { addSetupIncomeSource, setSetupPlannedFederalPayment, updateSetupSource, updateSetupTaxProfile } from "@/lib/annualSetupEdits";
import { buildSetupPlanView, setupTaxFiguresFromEstimate } from "@/lib/annualSetupSummary";
import { buildSetupW4Recommendations } from "@/lib/annualSetupW4";
import { buildSetupEstimatedTaxPlan, type SetupRecordedPayment } from "@/lib/annualSetupEstimatedTax";
import { calculateFullEstimate } from "@/lib/taxEngine";

const YEAR = 2027;
const SE = 120000;

function household(): { draft: AnnualSetupDraft; locums: string } {
  const empty = prefillAnnualSetupDraft({ targetYear: YEAR, streams: [], companies: [], taxSettings: { filingStatus: "single" } });
  const w2 = addSetupIncomeSource(empty, { newCompany: { name: "Hospital A", companyType: "w2", employeeRole: "primary" } });
  let draft = updateSetupSource(w2.draft, w2.key, (s: any) => ({
    ...s, effectiveDate: `${YEAR}-01-15`, payFrequency: "biweekly", grossPerPaycheck: 7000, fields: { ...s.fields, federal: { mode: "entered", amount: 900 } },
  }));
  const locums = addSetupIncomeSource(draft, { newCompany: { name: "Locums LLC", companyType: "1099_schedule_c", employeeRole: "primary" } });
  draft = updateSetupSource(locums.draft, locums.key, (s: any) => ({
    ...s, payFrequency: "monthly", effectiveDate: `${YEAR}-01-15`, grossPerPaycheck: 10000, fields: { ...s.fields, taxReserve: 1500 },
  }));
  return { draft, locums: locums.key };
}

/** The staged year priced the way page 5 does it. */
function project(draft: AnnualSetupDraft, recordedPayments: SetupRecordedPayment[] = []) {
  const staged = stageAnnualSetup(draft, { streams: [], bonuses: [], companies: [] });
  const sc = staged.companies as any[];
  const paychecks = generateYearScopedProjectedPaychecks(
    staged.streams, staged.bonuses, [], [], [], [], employerRetirementReducesByStream(staged.streams, sc), null, undefined,
    fsaConfigsByStream(staged.streams, sc), YEAR, healthcarePretaxByStream(staged.streams, sc), sc,
  );
  const preview = buildAnnualFinancialPreview({
    taxYear: YEAR, filingStatus: "single" as any, paychecks, streams: staged.streams, companies: sc, incomeEntries: [], conversions: [],
  });
  const estimate = calculateFullEstimate({
    totalIncome: preview.annual.grossCompensation + SE, w2Income: preview.annual.grossCompensation, seIncome: SE, preTaxDeductions: 0, retirement401k: 0,
    businessDeductions: 0, mileageDeduction: 0, taxesWithheld: preview.annual.federalWithholding, filingStatus: "single", lastYearTax: 0, taxYear: YEAR,
  });
  const recordedTotal = recordedPayments.reduce((s, p) => s + Number(p.amount), 0);
  const tax = setupTaxFiguresFromEstimate(estimate, preview, recordedTotal, { recordedPayments: recordedPayments.map((p) => ({ date: p.payment_date, amount: Number(p.amount) })) });
  const view = buildSetupPlanView({ draft, staged, preview, tax });
  const w4 = buildSetupW4Recommendations({ draft, sources: view.sources, estimate, fundBusinessThroughPayroll: false, excessSocialSecurityCredit: preview.anticipatedExcessSocialSecurityCredit });
  const plan = buildSetupEstimatedTaxPlan({ draft, view, paychecks: preview.paychecks, estimate, w4, recordedPayments });
  return { plan, w4, view, staged };
}

const sum = (xs: number[]) => Math.round(xs.reduce((s, x) => s + x, 0) * 100) / 100;

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 20, 12)); });
afterAll(() => { vi.useRealTimers(); });

describe("mixed W-2 and 1099 household", () => {
  it("shows federal funding against the safe-harbor amount, with reserves never counted as paid", () => {
    const { plan, w4, view } = project(household().draft);
    expect(plan.status).toBe("ready");
    expect(plan.federalTax).toBeCloseTo(w4.projectedFederalTax!, 2);
    expect(plan.withholdingAndCredits).toBeCloseTo(view.funding.federalWithholding + view.funding.anticipatedExcessSocialSecurityCredit, 2);
    // Nothing paid or planned yet beyond withholding; $18,000 is set aside and is not in it.
    expect(plan.reserves.planned).toBe(18000);
    expect(plan.paidOrScheduled).toBe(plan.withholdingAndCredits);
    expect(plan.leftToPay).toBeCloseTo(plan.federalTax - plan.withholdingAndCredits, 2);

    // No prior-year tax entered: only the 90% test, and no promise about penalties.
    expect(plan.safeHarbor.basisUsed).toBe("current_year_90");
    expect(plan.safeHarbor.requiredAnnualPayment).toBeCloseTo(plan.federalTax * 0.9, 2);
    expect(plan.safeHarbor.shortfall).toBeCloseTo(plan.federalTax * 0.9 - plan.paidOrScheduled, 2);
    expect(plan.safeHarbor.totalMeetsRequiredAmount).toBe(false);
    expect(plan.safeHarbor.notes.join(" ")).toMatch(/penalty can still apply/i);
  });

  it("quarterly payments and the W-4 ask together cover the uncovered tax once", () => {
    const { plan, w4 } = project(household().draft);
    expect(plan.withholdingShortfallLeftToW4).toBe(w4.shortfall);
    expect(plan.quarters.map((q) => q.quarter)).toEqual(["Q1", "Q2", "Q3", "Q4"]);
    expect(plan.quarters.map((q) => q.dueDate)).toEqual([`${YEAR}-04-15`, `${YEAR}-06-15`, `${YEAR}-09-15`, `${YEAR + 1}-01-15`]);
    expect(plan.recommendedPaymentsTotal).toBeCloseTo(plan.outsidePaychecks, 1);
    expect(plan.recommendedPaymentsTotal + plan.withholdingShortfallLeftToW4).toBeCloseTo(plan.federalTax - plan.withholdingAndCredits, 1);
    // Business tax left to reserves and payments is exactly what the W-4 card says it left out.
    expect(plan.outsidePaychecks).toBeCloseTo(w4.businessFundedSeparately, 1);
  });

  it("recommends more reserve where the planned reserve does not fund the payments, shared once across the year", () => {
    const h = household();
    const { plan } = project(h.draft);
    const r = plan.reserves;
    expect(r.available).toBe(18000);
    expect(r.needed).toBeCloseTo(plan.recommendedPaymentsTotal + r.neededForStateTax, 2);
    expect(r.shortfall).toBeCloseTo(r.needed - 18000, 2);
    expect(r.shortfall).toBeGreaterThan(0);
    expect(r.sources).toHaveLength(1);
    expect(r.sources[0].sourceKey).toBe(h.locums);
    expect(r.sources[0].recommendedAnnual).toBeCloseTo(18000 + r.shortfall, 2);
    expect(r.sources[0].morePerPeriod).toBe(Math.ceil(r.shortfall / 12));
    // Each quarter's reserve is the money set aside from that quarter's income.
    expect(sum(plan.quarters.map((q) => q.reserved))).toBe(18000);
  });

  it("editing the draft revises the projections: planned payments, prior-year figures and the reserve", () => {
    const h = household();
    const before = project(h.draft).plan;

    // Plan each suggested payment and enter last year's return.
    let draft = h.draft;
    for (const q of before.quarters) draft = setSetupPlannedFederalPayment(draft, q.quarter, q.recommended, q.dueDate);
    draft = updateSetupTaxProfile(draft, { priorYearTax: 30000, priorYearAgi: 140000, priorYearBasis: "final" });
    draft = updateSetupSource(draft, h.locums, (s: any) => ({ ...s, fields: { ...s.fields, taxReserve: 1500 + before.reserves.sources[0].morePerPeriod } }));
    const after = project(draft).plan;

    expect(after.federalTax).toBe(before.federalTax);
    expect(after.plannedFederalPayments).toBeCloseTo(before.recommendedPaymentsTotal, 2);
    expect(after.paidOrScheduled).toBeCloseTo(before.paidOrScheduled + before.recommendedPaymentsTotal, 2);
    expect(after.paymentsNotPlannedTotal).toBe(0);
    // The suggestion itself does not shrink because a payment is only planned.
    expect(after.recommendedPaymentsTotal).toBeCloseTo(before.recommendedPaymentsTotal, 2);
    // What is still uncovered is the paycheck shortfall left to the W-4 recommendations: nothing asked twice.
    expect(after.leftToPay).toBeCloseTo(after.withholdingShortfallLeftToW4, 1);
    // Prior-year test now applies: 100% of last year's tax (AGI under $150,000), and the plan reaches it.
    expect(after.safeHarbor.basisUsed).toBe("prior_year");
    expect(after.safeHarbor.requiredAnnualPayment).toBe(30000);
    expect(after.safeHarbor.totalMeetsRequiredAmount).toBe(true);
    // The larger reserve now funds the payments.
    expect(after.reserves.shortfall).toBe(0);
    expect(after.reserves.sources[0].recommendedAnnual).toBe(after.reserves.sources[0].plannedAnnual);

    // Re-planning a quarter replaces its amount; 0 removes it. Other quarters are untouched.
    const replaced = setSetupPlannedFederalPayment(draft, "Q2", 1000, before.quarters[1].dueDate);
    expect(replaced.plannedPayments.filter((p) => p.quarter === "Q2")).toHaveLength(1);
    expect(project(replaced).plan.quarters[1].planned).toBe(1000);
    expect(setSetupPlannedFederalPayment(replaced, "Q2", 0, "").plannedPayments).toHaveLength(3);
  });

  it("a payment already made counts as paid once and uses that quarter's reserve; a state or unmarked payment is not federal", () => {
    const h = household();
    const base = project(h.draft).plan;
    const paid: SetupRecordedPayment[] = [
      { payment_date: `${YEAR}-04-10`, amount: 3000, applied_tax_year: YEAR, applied_quarter: "Q1", jurisdiction: "federal" },
      { payment_date: `${YEAR}-04-10`, amount: 500, applied_tax_year: YEAR, applied_quarter: "Q1", jurisdiction: "state" },
      { payment_date: `${YEAR}-06-10`, amount: 700, applied_tax_year: YEAR, applied_quarter: "Q2", jurisdiction: null },
      { payment_date: `${YEAR - 1}-06-10`, amount: 9000, applied_tax_year: YEAR - 1, applied_quarter: "Q2", jurisdiction: "federal" },
    ];
    const { plan } = project(h.draft, paid);
    expect(plan.recordedFederalPayments).toBe(3000);
    expect(plan.unclassifiedPayments).toBe(700);
    expect(plan.paidOrScheduled).toBeCloseTo(base.paidOrScheduled + 3000, 2);
    expect(plan.quarters[0].paid).toBe(3000);
    expect(plan.quarters[0].recommended).toBeCloseTo(base.quarters[0].recommended - 3000, 2);
    // Q1 set aside $4,500; $3,500 of payments dated to it have left the reserve, whatever they were marked.
    expect(plan.quarters[0].reserved).toBe(4500);
    expect(plan.quarters[0].reservedAvailable).toBe(1000);
    expect(plan.reserves.usedByRecordedPayments).toBe(3500 + 700);
    expect(plan.reserves.planned).toBe(18000);
  });

  it("carries a Q1 federal overpayment forward without overfunding the annual requirement", () => {
    const h = household();
    const base = project(h.draft).plan;
    const excess = 1000;
    const amount = base.quarters[0].target + excess;
    const payment: SetupRecordedPayment = {
      payment_date: `${YEAR}-04-10`, amount, applied_tax_year: YEAR, applied_quarter: "Q1", jurisdiction: "federal",
    };
    const { plan } = project(h.draft, [payment]);
    expect(plan.quarters[0].recommended).toBe(0);
    expect(plan.quarters[1].recommended).toBeCloseTo(base.quarters[1].recommended - excess, 2);
    expect(plan.quarters[2].recommended).toBe(base.quarters[2].recommended);
    expect(plan.quarters[3].recommended).toBe(base.quarters[3].recommended);
    expect(plan.recommendedPaymentsTotal).toBeCloseTo(base.outsidePaychecks - amount, 2);
    expect(plan.paymentsNotPlannedTotal).toBeCloseTo(plan.recommendedPaymentsTotal, 2);
    expect(plan.reserves.neededForFederalPayments).toBe(plan.recommendedPaymentsTotal);
    expect(plan.quarters[1].reserveShortfall).toBeCloseTo(Math.max(0, plan.quarters[1].recommended - plan.quarters[1].reservedAvailable), 2);
    expect(plan.quarters.map((q) => q.dueDate)).toEqual(base.quarters.map((q) => q.dueDate));
    expect(plan.safeHarbor.requiredAnnualPayment).toBe(base.safeHarbor.requiredAnnualPayment);
    expect(plan.safeHarbor.totalPaid).toBeCloseTo(base.paidOrScheduled + amount, 2);

    // The same excess in an optional draft payment reduces subsequent asks,
    // but remains scheduled rather than recorded as paid.
    const draft = setSetupPlannedFederalPayment(h.draft, "Q1", amount, base.quarters[0].dueDate);
    const scheduled = project(draft).plan;
    expect(scheduled.recordedFederalPayments).toBe(0);
    expect(scheduled.quarters[1].recommended).toBeCloseTo(base.quarters[1].recommended - excess, 2);
    expect(scheduled.paymentsNotPlannedTotal).toBeCloseTo(base.outsidePaychecks - amount, 2);

    // An overpayment covering the entire year leaves no further payment ask.
    const covered = project(h.draft, [{ ...payment, amount: base.outsidePaychecks + 1000 }]).plan;
    expect(covered.recommendedPaymentsTotal).toBe(0);
    expect(covered.paymentsNotPlannedTotal).toBe(0);
  });

  it("changes nothing in the draft or the staged Planner schedules", () => {
    const h = household();
    const snapshot = JSON.stringify(h.draft);
    const a = project(h.draft);
    expect(JSON.stringify(h.draft)).toBe(snapshot);
    const planned = setSetupPlannedFederalPayment(h.draft, "Q1", 5000, `${YEAR}-04-15`);
    const b = project(planned);
    // A planned payment never reaches the Planner: the staged schedules are identical.
    expect(JSON.stringify(b.staged.streams)).toBe(JSON.stringify(a.staged.streams));
    expect(JSON.stringify(b.staged.bonuses)).toBe(JSON.stringify(a.staged.bonuses));
  });
});
