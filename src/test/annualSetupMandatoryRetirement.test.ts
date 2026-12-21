/**
 * Mandatory employee retirement / pension contributions in Annual Setup.
 *   • Pre-tax (TRS-style): lowers federal taxable wages, never Social Security
 *     or Medicare wages; staged inside the schedule's Other Pre-Tax total.
 *   • Post-tax (FERS-style): lowers the deposit only.
 * Either way the contribution is separate from elective 401(k)/403(b) limits
 * and leaves the paycheck exactly once on page 2, page 3, the staged schedule,
 * the Planner occurrence and the shared paycheck classification.
 */
import { describe, expect, it } from "vitest";
import { prefillAnnualSetupDraft, resolveSetupPaycheck, stageAnnualSetup, type AnnualSetupDraft, type SetupCompany } from "@/lib/annualSetup";
import { setSetupSourceAction } from "@/lib/annualSetupEdits";
import { buildAnnualFinancialPreview } from "@/lib/annualFinancialPreview";
import { buildSetupRetirementSummary } from "@/lib/annualSetupRetirement";
import { employeeDeferralExclusionLimits } from "@/lib/employeeDeferralExclusion";
import { classifyPaycheck, postTaxTotal, readPayrollDetail, withPayrollDetail } from "@/lib/payrollDetail";
import { buildPaycheckMoneyPayload, hydrateOtherPreTax, type PaycheckMoneyForm } from "@/lib/personalPaycheckPayload";
import { dropElectionFields, mandatoryPensionTaxForYear } from "@/lib/companyYearElections";
import { buildPlannerClassified, hydratePlannerClassified, plannerClassifiedSource } from "@/lib/plannerPaycheckDetail";
import { buildYtdClassified, hydrateYtdClassified, hydrateYtdOtherPretax, ytdSummaryDetail, ytdSummaryPension } from "@/lib/ytdClassifiedPayroll";
import { employerRetirementReducesByStream, generateYearScopedProjectedPaychecks } from "@/hooks/useProjectedIncome";

const YEAR = 2027;
const company = (id: string, meta: Record<string, unknown>): SetupCompany => ({ id, name: id, companyType: "w2", advancedFieldVisibility: meta } as SetupCompany);

/** A new monthly $10,000 paycheck: $1,000 federal entered, $500 elective 403(b), and a mandatory contribution. */
function plan(c: SetupCompany, pension: number, patch: Partial<AnnualSetupDraft["sources"][number]> = {}) {
  let draft = prefillAnnualSetupDraft({ targetYear: YEAR, companies: [c], streams: [], taxSettings: { filingStatus: "single" } });
  const key = draft.sources.find((s) => s.companyId === c.id)!.key;
  draft = setSetupSourceAction(draft, key, "new");
  draft = {
    ...draft,
    sources: draft.sources.map((s) => (s.key !== key ? s : {
      ...s, payFrequency: "monthly", grossPerPaycheck: 10000, retirementKinds: { traditional_403b: 500 },
      fields: { ...s.fields, federal: { mode: "entered" as const, amount: 1000 }, retirement: 500, pension },
      ...patch,
    })),
  };
  const source = draft.sources.find((s) => s.key === key)!;
  const staged = stageAnnualSetup(draft, { streams: [], bonuses: [], companies: [c] });
  const stream: any = staged.streams.find((s) => s.id === staged.streamIdBySource[key])!;
  const paychecks = generateYearScopedProjectedPaychecks(staged.streams, [], [], [], [], [], employerRetirementReducesByStream(staged.streams, [c] as any), null, undefined, undefined, YEAR);
  const limits = employeeDeferralExclusionLimits(YEAR, null);
  const preview = buildAnnualFinancialPreview({
    taxYear: YEAR, filingStatus: "single", paychecks, streams: staged.streams, companies: [c] as any, incomeEntries: [], conversions: [],
    employeeDeferralLimit: limits,
  } as any);
  const retirement = buildSetupRetirementSummary({ draft, staged, paychecks, preview, sharedLimit: limits, governmental457Limit: limits, effectiveFrom: `${YEAR}-01-01` });
  return { key, source, paycheck: resolveSetupPaycheck(source, YEAR), staged, stream, occurrences: paychecks.filter((p) => p.streamId === stream.id), retirement };
}

describe("pre-tax mandatory contribution (TRS-style)", () => {
  const r = plan(company("District", { mandatory_pension: true, mandatory_pension_tax: "pretax" }), 800);

  it("takes the employer's pre-tax setting and lowers federal wages only", () => {
    expect(r.source.pensionPretax).toBe(true);
    expect(r.paycheck.federalTaxableWages).toBe(8700); // 10,000 − 500 elective − 800 mandatory
    expect(r.paycheck.ficaWages).toBe(10000);
    expect(r.paycheck.socialSecurity).toBe(620);
    expect(r.paycheck.medicare).toBe(145);
  });

  it("leaves the paycheck exactly once on page 2, the schedule, the Planner and the shared classification", () => {
    expect(r.paycheck.net).toBe(6935); // 10,000 − 1,000 − 620 − 145 − 500 − 800
    expect(r.stream.pre_tax_deductions).toBe(800);
    expect(r.stream.retirement_401k).toBe(500);
    const detail = readPayrollDetail(r.stream.notes);
    expect(detail.pension).toBe(800);
    expect(detail.pensionPretax).toBe(true);
    expect(postTaxTotal(detail)).toBe(0); // already inside the pre-tax total, never a second deduction
    expect(r.occurrences).toHaveLength(12);
    for (const p of r.occurrences) expect(p.netAmount).toBe(6935);
    const c = classifyPaycheck({ gross: 10000, retirement: 500, preTaxDeductions: r.stream.pre_tax_deductions, withholding: 1765, detail });
    expect(c.federalTaxableWages).toBe(8700);
    expect(c.ficaWages).toBe(10000);
    expect(c.employeeCashDeductions).toBe(1300);
    expect(c.calculatedNetPay).toBe(6935);
    expect(c.retirement.mandatoryPensionPreTax).toBe(800);
    expect(c.retirement.mandatoryPensionAfterTax).toBe(0);
  });

  it("stays out of the elective limit and is reported once on page 3", () => {
    const row = r.retirement.bySource[r.key];
    expect(row.employee).toBe(6000);
    expect(row.mandatory).toBe(9600);
    expect(row.mandatoryPreTax).toBe(9600);
    expect(r.retirement.people[0].shared.projected).toBe(6000);
    expect(readPayrollDetail(r.stream.notes).ret).toEqual({ traditional_403b: 500 });
  });
});

describe("post-tax mandatory contribution (FERS-style)", () => {
  const r = plan(company("Agency", { mandatory_pension: true }), 440);

  it("keeps the post-tax treatment: taxable wages unchanged, deposit lowered once", () => {
    expect(r.source.pensionPretax).toBe(false);
    expect(r.paycheck.federalTaxableWages).toBe(9500);
    expect(r.paycheck.ficaWages).toBe(10000);
    expect(r.paycheck.net).toBe(7295); // 10,000 − 1,000 − 620 − 145 − 500 − 440
    expect(r.stream.pre_tax_deductions).toBe(0);
    const detail = readPayrollDetail(r.stream.notes);
    expect(detail.pension).toBe(440);
    expect(detail.pensionPretax).toBeUndefined();
    expect(postTaxTotal(detail)).toBe(440);
    for (const p of r.occurrences) expect(p.netAmount).toBe(7295);
    const c = classifyPaycheck({ gross: 10000, retirement: 500, preTaxDeductions: 0, withholding: 1765, detail });
    expect(c.federalTaxableWages).toBe(9500);
    expect(c.employeeCashDeductions).toBe(940);
    expect(c.calculatedNetPay).toBe(7295);
    expect(c.retirement.mandatoryPensionAfterTax).toBe(440);
  });

  it("is reported once on page 3, outside the elective limit", () => {
    const row = r.retirement.bySource[r.key];
    expect(row.mandatory).toBe(5280);
    expect(row.mandatoryPreTax).toBe(0);
    expect(r.retirement.people[0].shared.projected).toBe(6000);
  });
});

describe("existing classifications and other entry points", () => {
  it("a saved post-tax schedule stays post-tax when the employer setting later becomes pre-tax", () => {
    const c = company("Agency", { mandatory_pension: true, mandatory_pension_tax: "pretax" });
    const stream: any = {
      id: "s1", source_id: c.id, company: c.name, company_type: "w2", ui_income_subtype: "w2_user", user_id: "u", organization_id: null,
      is_active: true, include_in_tax: true, start_date: "2026-01-01", end_date: null, pay_frequency: "monthly", custom_interval_days: null,
      paycheck_amount: 10000, federal_withholding: 1000, taxes_withheld: 1765, state_withholding: 0, ss_withholding: 620, medicare_withholding: 145,
      retirement_401k: 500, employer_retirement_contribution: 0, pre_tax_deductions: 0, healthcare_deduction: 0, hsa_contribution: 0,
      additional_tax_reserve: 0, forecast_expense_per_period: 0, notes: withPayrollDetail("", { pension: 440 }),
    };
    const draft = prefillAnnualSetupDraft({ targetYear: YEAR, companies: [c], streams: [stream], taxSettings: { filingStatus: "single" } });
    const source = draft.sources.find((s) => s.streamId === "s1")!;
    expect(source.pensionPretax).toBe(false);
    expect(source.fields.pension).toBe(440);
    expect(source.fields.otherPreTax).toBe(0);
    // Choosing Pre-tax on page 2 moves the same dollars: the deposit is unchanged, federal wages fall by the contribution.
    const post = resolveSetupPaycheck(source, YEAR);
    const pre = resolveSetupPaycheck({ ...source, pensionPretax: true }, YEAR);
    expect(pre.net).toBe(post.net);
    expect(post.federalTaxableWages - pre.federalTaxableWages).toBe(440);
    expect(pre.ficaWages).toBe(post.ficaWages);
  });

  it("a staged pre-tax schedule reopens with the contribution in its own field, not in Other pre-tax", () => {
    const c = company("District", { mandatory_pension: true, mandatory_pension_tax: "pretax" });
    const r = plan(c, 800);
    const saved = { ...r.stream, id: "saved", is_active: true, include_in_tax: true, user_id: "u", organization_id: null };
    const draft = prefillAnnualSetupDraft({ targetYear: YEAR + 1, companies: [c], streams: [saved], taxSettings: { filingStatus: "single" } });
    const source = draft.sources.find((s) => s.streamId === "saved")!;
    expect(source.fields.pension).toBe(800);
    expect(source.fields.otherPreTax).toBe(0);
    expect(source.pensionPretax).toBe(true);
  });

  it("a new recorded paycheck follows the employer setting and a saved one keeps its own", () => {
    const form = {
      gross_amount: "10000", net_received: "", federal_withholding: "1000", state_withholding: "0", ss_withholding: "620", medicare_withholding: "145",
      total_federal_payroll_taxes: "1765", retirement_pretax: "500", retirement_roth: "0", mandatory_pension: "800", employer_db_pension: "0",
      after_tax_deductions: "0", deductions_pre_tax: "0", fsa_health: "0", fsa_dependent_care: "0", fsa_limited_purpose: "0", healthcare_deduction: "0",
      hsa_contribution: "0", employer_hsa_contribution: "0", employer_retirement_contribution: "0", notes: "",
    } as PaycheckMoneyForm;
    const fresh = buildPaycheckMoneyPayload(form, { stateIncomeTaxEnabled: false, pensionPretax: true });
    expect(fresh.pre_tax_deductions).toBe(800);
    expect(fresh.deposited_amount).toBe(6935);
    expect(readPayrollDetail(fresh.notes).pensionPretax).toBe(true);
    // Reopened: the contribution has its own field, so Other pre-tax shows only the rest; saving again counts it once.
    expect(hydrateOtherPreTax(fresh)).toBe(0);
    const again = buildPaycheckMoneyPayload(form, { stateIncomeTaxEnabled: false, pensionPretax: true, savedNotes: fresh.notes, savedRetirement: 500 });
    expect(again.pre_tax_deductions).toBe(800);
    expect(again.deposited_amount).toBe(6935);
    // A paycheck saved post-tax keeps that treatment although the employer is now pre-tax.
    const legacy = buildPaycheckMoneyPayload(form, { stateIncomeTaxEnabled: false, pensionPretax: true, savedNotes: withPayrollDetail("", { pension: 800 }), savedRetirement: 500 });
    expect(legacy.pre_tax_deductions).toBe(0);
    expect(legacy.deposited_amount).toBe(6935);
    expect(readPayrollDetail(legacy.notes).pensionPretax).toBeUndefined();
  });
});

describe("approval and the employer's setting, by tax year", () => {
  const c = company("Agency", { mandatory_pension: true, mandatory_pension_tax: "pretax" });
  const patchOf = (r: ReturnType<typeof plan>) => r.staged.plan.company_meta.find((m) => m.id === c.id)?.patch ?? {};

  it("an inherited post-tax treatment never overwrites the Pre-tax setting chosen in Settings", () => {
    expect(patchOf(plan(c, 440, { pensionPretax: false }))).not.toHaveProperty("mandatory_pension_tax");
  });

  it("a choice approved before the plan year is saved for that year only and read by year", () => {
    const post = company("District", { mandatory_pension: true });
    let draft = prefillAnnualSetupDraft({ targetYear: YEAR, companies: [post], streams: [], taxSettings: { filingStatus: "single" } });
    const key = draft.sources.find((s) => s.companyId === post.id)!.key;
    draft = setSetupSourceAction(draft, key, "new");
    draft = { ...draft, sources: draft.sources.map((s) => (s.key !== key ? s : {
      ...s, payFrequency: "monthly", grossPerPaycheck: 10000, pensionPretax: true, pensionPretaxChosen: true,
      fields: { ...s.fields, federal: { mode: "entered" as const, amount: 1000 }, pension: 800 },
    })) };
    // Approved in December of the year before: the running year must not change.
    const dated = stageAnnualSetup(draft, { streams: [], bonuses: [], companies: [post], today: `${YEAR - 1}-12-21` });
    const patch = dated.plan.company_meta.find((m) => m.id === post.id)!.patch as Record<string, any>;
    expect(patch).not.toHaveProperty("mandatory_pension_tax");
    expect(patch.annual_elections[String(YEAR)].pensionTax).toBe("pretax");
    const meta = { ...post.advancedFieldVisibility, ...patch };
    expect(mandatoryPensionTaxForYear(meta, YEAR - 1)).toBe("posttax");
    expect(mandatoryPensionTaxForYear(meta, YEAR)).toBe("pretax");
    expect(mandatoryPensionTaxForYear(meta, YEAR + 1)).toBe("pretax");
    // The schedule that the Planner and the scheduled conversion read carries the treatment itself.
    const stream: any = dated.streams.find((x) => x.id === dated.streamIdBySource[key])!;
    expect(readPayrollDetail(stream.notes).pensionPretax).toBe(true);
    expect(stream.pre_tax_deductions).toBe(800);
    // Approved inside its own year: the employer's setting itself changes.
    const inYear = stageAnnualSetup(draft, { streams: [], bonuses: [], companies: [post], today: `${YEAR}-02-01` });
    expect((inYear.plan.company_meta.find((m) => m.id === post.id)!.patch as any).mandatory_pension_tax).toBe("pretax");
    // A direct change in Settings replaces the election in force, and later years keep theirs.
    const dropped = dropElectionFields(meta, ["pensionTax"], YEAR) as Record<string, any>;
    expect(mandatoryPensionTaxForYear({ ...meta, annual_elections: dropped }, YEAR)).toBe("posttax");
  });
});

describe("year-to-date catch-up", () => {
  it("a new pre-tax summary keeps the contribution out of Other pre-tax and counts it once", () => {
    const built = buildYtdClassified({ traditional: "3000", roth: "", pension: "4800", employerDb: "", pensionTax: "pretax" }, null);
    expect(built.retirement_401k).toBe(3000);
    expect(built.preTaxPension).toBe(4800);
    const saved = { retirement_401k: built.retirement_401k, notes: built.notes, other_pretax: 250 + built.preTaxPension };
    expect(ytdSummaryDetail(saved).pensionPretax).toBe(true);
    expect(ytdSummaryPension(saved)).toBe(0); // inside the pre-tax total, never a second deduction
    expect(hydrateYtdOtherPretax(saved)).toBe(250);
    expect(hydrateYtdClassified(saved)).toMatchObject({ pension: "4800", pensionTax: "pretax" });
    // Editing only Other pre-tax leaves the contribution alone, and the reverse.
    const edited = buildYtdClassified({ ...hydrateYtdClassified(saved), pension: "5000" }, saved);
    expect(hydrateYtdOtherPretax(saved) + edited.preTaxPension).toBe(5250);
  });

  it("a post-tax summary and an existing record are unchanged", () => {
    const legacy = { retirement_401k: 3000, notes: withPayrollDetail("Summary", { pension: 2640 }), other_pretax: 250 };
    const h = hydrateYtdClassified(legacy);
    expect(h.pensionTax).toBe("posttax");
    const rebuilt = buildYtdClassified(h, legacy);
    expect(rebuilt.notes).toBe(legacy.notes);
    expect(rebuilt.preTaxPension).toBe(0);
    expect(hydrateYtdOtherPretax(legacy)).toBe(250);
    expect(ytdSummaryPension(legacy)).toBe(2640);
  });
});

describe("Planner editors keep the mandatory amount apart from Other pre-tax", () => {
  it("only the change of the pre-tax contribution moves the saved pre-tax total", () => {
    const source = plannerClassifiedSource({ retirement_401k: 500, notes: withPayrollDetail("", { pension: 800, pensionPretax: true }) });
    const form = hydratePlannerClassified(source);
    expect(buildPlannerClassified(form, source).preTaxPensionDelta).toBe(0);
    expect(buildPlannerClassified({ ...form, mandatory_pension: "900" }, source).preTaxPensionDelta).toBe(100);
    expect(buildPlannerClassified({ ...form, mandatory_pension: "" }, source).preTaxPensionDelta).toBe(-800);
    // A new plan at a pre-tax employer adds the whole amount; at a post-tax employer nothing.
    const fresh = { ...form, mandatory_pension: "800" };
    expect(buildPlannerClassified(fresh, null, { employerAmount: 0, pensionPretax: true }).preTaxPensionDelta).toBe(800);
    expect(buildPlannerClassified(fresh, null, { employerAmount: 0, pensionPretax: false }).preTaxPensionDelta).toBe(0);
  });
});
