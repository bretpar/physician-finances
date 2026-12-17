/**
 * Recorded retirement contributions for the accountant report.
 *
 * Not a retirement engine: it only selects recorded money for one tax year up
 * to the reporting cutoff and arranges it. Every rule is reused:
 *   • recurring amounts        → `annualizeContributionAmount` (canonical annualizer)
 *   • payroll/standalone twins → `dedupeRetirementSources`
 *   • employee / employer / IRA sorting, SEP review → `buildPlannerHistory`
 *   • report period and unreviewed conversions → `reportsEligibility`
 *   • traditional / Roth split and year-to-date summaries → `ledgerRetirementAmounts`
 * Planner occurrences and formula estimates are never passed in, so projected
 * contributions and unconfirmed employer-match estimates cannot appear.
 * Mandatory after-tax pension and employer pension funding are reported apart
 * and are never part of the employee, employer or grand totals.
 */
import { annualizeContributionAmount, getAccountTypeLabel } from "@/hooks/useRetirementContributions";
import { dedupeRetirementSources } from "@/lib/retirementCanonicalInput";
import { buildPlannerHistory } from "@/lib/retirementPlannerView";
import { normalizeFilingType } from "@/lib/filingTypes";
import { inReportPeriod, isAwaitingActualReview } from "@/lib/reportsEligibility";
import type { ClosurePeriod } from "@/lib/companyClosure";
import { describeUncountedRetirement, type UncountedRetirementRecord } from "@/lib/taxRecordSelection";
import { mandatoryPensionTotal, readPayrollDetail } from "@/lib/payrollDetail";
import { isReconciledYtdLedgerCopy, ledgerRetirementAmounts, type ReconciledYtdRetirement } from "@/lib/ytdClassifiedPayroll";

type Row = Record<string, any>;
const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => Number(v) || 0;

export type ReportEarner = "taxpayer" | "spouse" | "not_recorded";
export const EARNER_LABEL: Record<ReportEarner, string> = {
  taxpayer: "Taxpayer",
  spouse: "Spouse",
  not_recorded: "Owner not recorded",
};

export interface ReportRetirementLine {
  earner: ReportEarner;
  earnerLabel: string;
  side: "employee" | "employer" | "ira" | "review";
  label: string;
  /** Pre-tax / Roth / employer classification, only as far as the records establish it. */
  treatment: string;
  amount: number;
}

export interface ReportsRetirement {
  lines: ReportRetirementLine[];
  /** Every employee plan contribution (traditional + Roth): what counts toward the elective limit. */
  employeeTotal: number;
  /** Roth part of `employeeTotal` recorded on paychecks and year-to-date summaries: never a deduction. */
  employeeRothTotal: number;
  /** `employeeTotal` less the Roth part. */
  employeePretaxTotal: number;
  employerTotal: number;
  iraTotal: number;
  /**
   * Pension money recorded on paychecks, kept out of every total above:
   * mandatory after-tax employee contributions and employer pension funding.
   * `inSummaries` is what year-to-date summaries record for their whole
   * period and may repeat paychecks already in `recorded`.
   */
  pension: { employee: number; employer: number; employeeInSummaries: number; employerInSummaries: number };
  /** Recorded but not classified (e.g. SEP IRA employee money). Not in the totals above. */
  reviewTotal: number;
  total: number;
  byEarner: Array<{ earner: ReportEarner; earnerLabel: string; employee: number; employer: number; ira: number }>;
  /** Standalone records that may repeat a paycheck amount — both kept, flagged. */
  possibleDuplicateAmount: number;
  /**
   * Standalone employee plan contributions (not through payroll), from the same
   * deduplicated records as the lines above. Records linked to a paycheck are
   * already excluded. None of these is an established deduction.
   */
  standaloneEmployee: {
    /** Dated one-time records. */
    recorded: number;
    /** Derived from a recurring schedule — individual deposits are not confirmed. */
    scheduleDerived: number;
    /** Matches a paycheck amount and may be the same money — unresolved, not an additional amount. */
    possibleDuplicate: number;
  };
  notes: string[];
}

export interface ReportsRetirementArgs {
  taxYear: number;
  cutoff: string;
  /** "all" or a company name. */
  companyFilter?: string;
  companies: readonly Row[];
  /** income_entries rows (paychecks and linked business income). Read only. */
  paychecks: readonly Row[];
  /** retirement_contributions rows. Read only. */
  contributions: readonly Row[];
  closurePeriods?: ClosurePeriod[];
  /**
   * Reconciled year-to-date summaries (`useTaxEstimate().reconciledYtdSummaries`)
   * so a summary's ledger copy counts only what its paychecks did not replace.
   */
  ytdSummaries?: ReadonlyArray<ReconciledYtdRetirement>;
  /**
   * `useTaxEstimate().uncountedRetirementRecords`: recorded on a merged payment
   * record the canonical selection does not count. Disclosed in a note only.
   */
  uncountedRecords?: ReadonlyArray<UncountedRetirementRecord>;
}

const PRE_TAX = "Pre-tax (traditional) — reduces federal taxable wages; counts toward the elective deferral limit";
const ROTH = "Roth (after-tax) — counts toward the elective deferral limit; does not reduce taxable wages";
const STANDALONE_PRE_TAX = "Pre-tax as recorded (standalone records do not record a Roth split)";

export function buildReportsRetirement(args: ReportsRetirementArgs): ReportsRetirement {
  const { taxYear, cutoff, companyFilter = "all" } = args;
  const companies = args.companies as Row[];
  const byId = new Map(companies.map((c) => [String(c.id), c]));
  const byName = new Map(companies.map((c) => [String(c.name), c]));

  // Recorded paychecks: in the period, counted, confirmed as actual, once each.
  const seen = new Set<string>();
  const rothOf = new Map<string, number>();
  const pension = { employee: 0, employer: 0, employeeInSummaries: 0, employerInSummaries: 0 };
  const paychecks = (args.paychecks as Row[]).flatMap((e) => {
    if (!e?.id || seen.has(String(e.id))) return [];
    if (e.status === "merged" || e.is_actual === false) return [];
    // A year-to-date summary's ledger copy is saved outside the tax estimate so its
    // income is not taxed twice, but it is the only ledger row carrying the summary's
    // retirement money: it qualifies when the estimate counts its summary, and then
    // only at the reconciled remainder. Every other excluded row stays out.
    if (e.include_in_tax_estimate === false && !isReconciledYtdLedgerCopy(e, args.ytdSummaries)) return [];
    if (isAwaitingActualReview(e) || !inReportPeriod(e.income_date, taxYear, cutoff)) return [];
    seen.add(String(e.id));
    const company = (e.source_id && byId.get(String(e.source_id))) || byName.get(String(e.company || ""));
    // Traditional + Roth, a year-to-date ledger copy at its reconciled remainder.
    const amounts = ledgerRetirementAmounts(e, args.ytdSummaries);
    rothOf.set(String(e.id), Math.max(0, r2(amounts.employee - amounts.pretax)));
    if (companyFilter === "all" || company?.name === companyFilter) {
      const detail = readPayrollDetail(e.notes);
      const summary = !!e.linked_ytd_catchup_id;
      pension[summary ? "employeeInSummaries" : "employee"] += mandatoryPensionTotal(detail);
      pension[summary ? "employerInSummaries" : "employer"] += num(detail.employerDb);
    }
    return [{
      incomeEntryId: String(e.id),
      companyId: company ? String(company.id) : null,
      employee: amounts.employee,
      employer: num(e.employer_retirement_contribution),
      // A summary's ledger copy never adds wages: its income is counted from the summary itself.
      wages: e.include_in_tax_estimate === false ? 0 : num(e.paycheck_amount),
      date: e.income_date as string,
    }];
  });

  // Standalone records: amount actually due on or before the cutoff.
  const accountTypeOf = new Map<string, string>();
  const standalone = (args.contributions as Row[]).flatMap((c) => {
    const companyId = c.company_id ? String(c.company_id) : null;
    const opts = { taxYear, payFrequency: (companyId && byId.get(companyId)?.payFrequency) || null, closurePeriods: args.closurePeriods, companyId };
    let actual = 0;
    let date: string | null = null;
    if (c.frequency === "one_time") {
      date = c.contribution_date || c.start_date || null;
      if (!inReportPeriod(date, taxYear, cutoff)) return [];
      actual = annualizeContributionAmount(c as any, opts).annual;
    } else {
      date = c.start_date || c.contribution_date || null;
      if (!date || String(date) > cutoff) return [];
      const end = c.end_date && String(c.end_date) < cutoff ? c.end_date : cutoff;
      actual = annualizeContributionAmount({ ...(c as any), end_date: end }, opts).annual;
    }
    if (actual <= 0) return [];
    accountTypeOf.set(String(c.id), String(c.account_type));
    return [{
      id: String(c.id), companyId, accountType: String(c.account_type), contributionType: String(c.contribution_type || "employee"),
      annualAmount: actual, contributionDate: c.frequency === "one_time" ? date : null,
      linkedIncomeEntryId: c.linked_income_entry_id ?? null, frequency: String(c.frequency), date,
    }];
  });

  const sources = dedupeRetirementSources({ paychecks, standalone });
  const frequencyOf = new Map(standalone.map((s) => [s.id, s]));
  const history = buildPlannerHistory({
    taxYear,
    todayISO: cutoff,
    companies: companies.map((c) => ({ id: String(c.id), companyType: c.companyType })),
    paychecks: sources.paychecks.map((p) => ({ id: p.incomeEntryId, companyId: p.companyId, date: p.date ?? null, employee: p.employee, employer: p.employer })),
    scheduledPaychecks: [],
    standalone: sources.standalone.map((s) => ({
      id: s.id, companyId: s.companyId, accountType: s.accountType, accountLabel: getAccountTypeLabel(s.accountType),
      contributionType: s.contributionType, frequency: frequencyOf.get(s.id)?.frequency ?? "one_time",
      date: frequencyOf.get(s.id)?.date ?? null, perContribution: 0, actual: s.annualAmount, scheduled: 0,
    })),
    ambiguousIds: sources.ambiguous.map((d) => d.standaloneId),
  }).filter((r) => !r.scheduled);

  const segmentOf = (companyId: string | null) => {
    const ft = normalizeFilingType(companyId ? byId.get(companyId)?.companyType : null);
    if (!companyId) return "No company";
    if (ft === "1099_schedule_c") return "1099 / Solo 401(k)";
    if (ft === "k1_partnership") return "Partnership";
    return "W-2";
  };

  const lines = new Map<string, ReportRetirementLine>();
  let possibleDuplicateAmount = 0;
  const standaloneEmployee = { recorded: 0, scheduleDerived: 0, possibleDuplicate: 0 };
  let scheduleDerivedTotal = 0;
  let employeeRoth = 0;
  for (const r of history) {
    // IRA rows carry no company in the history view; use the saved record's company for the filter.
    const original = args.contributions.find((c) => String(c.id) === r.recordId) as Row | undefined;
    const companyId = r.companyId ?? (original?.company_id ? String(original.company_id) : null);
    const company = companyId ? byId.get(companyId) : undefined;
    if (companyFilter !== "all" && company?.name !== companyFilter) continue;
    const earner: ReportEarner = !company ? "not_recorded" : company.employeeRole === "spouse" ? "spouse" : "taxpayer";
    const seg = segmentOf(companyId);
    const accountType = accountTypeOf.get(r.recordId);
    let side: ReportRetirementLine["side"];
    let label: string;
    let treatment: string;
    if (r.reviewNote) {
      side = "review"; label = `${seg} — ${r.accountLabel ?? "SEP IRA"} employee contribution`; treatment = "Needs review — not counted as a deferral or employer deposit";
    } else if (r.category === "ira") {
      side = "ira"; label = r.accountLabel ?? "IRA";
      treatment = accountType === "roth_ira" ? "Roth (after-tax)" : "Traditional — deductibility not determined";
    } else if (r.funding === "Employer") {
      side = "employer"; treatment = "Employer-funded";
      label = r.source === "Paycheck" ? `${seg} employer contributions (recorded with pay)` : `${seg} employer contributions — standalone ${r.accountLabel ?? ""}`.trim();
    } else {
      side = "employee"; treatment = r.source === "Paycheck" ? PRE_TAX : STANDALONE_PRE_TAX;
      label = r.source === "Paycheck"
        ? (seg === "W-2" ? "W-2 paycheck deferrals (employee)" : `${seg} employee contributions (recorded with income)`)
        : `${seg} standalone employee contributions — ${r.accountLabel ?? ""}`.trim();
    }
    if (r.possibleDuplicate) possibleDuplicateAmount += r.amount;
    // A recurring standalone record is a schedule, not a confirmed deposit.
    const fromSchedule = r.source !== "Paycheck" && (frequencyOf.get(r.recordId)?.frequency ?? "one_time") !== "one_time";
    if (fromSchedule) {
      scheduleDerivedTotal += r.amount;
      label += " (from a recurring schedule — deposits not individually confirmed)";
    }
    if (side === "employee" && r.source !== "Paycheck") {
      if (r.possibleDuplicate) standaloneEmployee.possibleDuplicate += r.amount;
      else if (fromSchedule) standaloneEmployee.scheduleDerived += r.amount;
      else standaloneEmployee.recorded += r.amount;
    }
    const add = (lineLabel: string, lineTreatment: string, amount: number) => {
      if (!(amount > 0)) return;
      const key = `${earner}|${side}|${lineLabel}`;
      const line = lines.get(key) ?? { earner, earnerLabel: EARNER_LABEL[earner], side, label: lineLabel, treatment: lineTreatment, amount: 0 };
      line.amount += amount;
      lines.set(key, line);
    };
    // A paycheck's Roth part is its own line: same limit, no deduction.
    const roth = side === "employee" && r.source === "Paycheck" ? Math.min(r.amount, rothOf.get(r.recordId) ?? 0) : 0;
    employeeRoth += roth;
    add(label, treatment, r.amount - roth);
    add(seg === "W-2" ? "W-2 paycheck Roth deferrals (employee)" : `${seg} Roth employee contributions (recorded with income)`, ROTH, roth);
  }

  const order: ReportEarner[] = ["taxpayer", "spouse", "not_recorded"];
  const sideOrder = ["employee", "employer", "ira", "review"];
  const out = [...lines.values()]
    .map((l) => ({ ...l, amount: r2(l.amount) }))
    .sort((a, b) => order.indexOf(a.earner) - order.indexOf(b.earner) || sideOrder.indexOf(a.side) - sideOrder.indexOf(b.side) || a.label.localeCompare(b.label));
  const sum = (side: string, earner?: ReportEarner) => r2(out.filter((l) => l.side === side && (!earner || l.earner === earner)).reduce((s, l) => s + l.amount, 0));
  const employeeTotal = sum("employee"), employerTotal = sum("employer"), iraTotal = sum("ira"), reviewTotal = sum("review");

  const notes: string[] = [
    `Recorded retirement contributions dated ${taxYear}-01-01 through ${cutoff}. Planned paychecks, future scheduled contributions and employer-match estimates that were not accepted on a saved paycheck are not included.`,
    "Roth deferrals are listed separately where a paycheck or year-to-date summary records them; deferrals with no Roth amount recorded are shown as pre-tax. Both count toward the elective deferral limit; only pre-tax deferrals reduce federal taxable wages. Confirm the split against pay statements.",
  ];
  const money = (n: number) => `$${r2(n).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  if (pension.employee > 0 || pension.employer > 0) notes.push(`Pension, not included in any total above: ${money(pension.employee)} of mandatory after-tax employee pension contributions and ${money(pension.employer)} of employer pension funding recorded on paychecks. Neither is an elective deferral or an employer plan contribution here.`);
  if (pension.employeeInSummaries > 0 || pension.employerInSummaries > 0) notes.push(`Year-to-date summaries record ${money(pension.employeeInSummaries)} of mandatory employee pension contributions and ${money(pension.employerInSummaries)} of employer pension funding for their whole periods; these may repeat paychecks recorded in the same period and are not included in any total.`);
  if (out.some((l) => l.earner === "not_recorded")) notes.push("Contributions with no company (such as IRAs) do not record whether they belong to the taxpayer or the spouse.");
  if (sources.droppedDuplicateIds.length > 0) notes.push(`${sources.droppedDuplicateIds.length} standalone ${sources.droppedDuplicateIds.length === 1 ? "record is" : "records are"} linked to a paycheck and counted once, on the paycheck.`);
  if (possibleDuplicateAmount > 0) notes.push(`$${r2(possibleDuplicateAmount).toLocaleString("en-US", { minimumFractionDigits: 2 })} of standalone contributions matches a paycheck amount and may be the same money; both are shown until confirmed.`);
  if (scheduleDerivedTotal > 0) notes.push(`$${r2(scheduleDerivedTotal).toLocaleString("en-US", { minimumFractionDigits: 2 })} comes from recurring contribution schedules up to the cutoff. These are scheduled amounts, not verified payments; confirm against account statements.`);
  const uncountedNote = describeUncountedRetirement(
    (args.uncountedRecords ?? []).filter((r) => inReportPeriod(r.date, taxYear, cutoff) && (companyFilter === "all" || r.companyName === companyFilter)),
  );
  if (uncountedNote) notes.push(uncountedNote);
  if (reviewTotal > 0) notes.push("SEP IRA employee contributions are listed for review and are not included in the employee or employer totals.");

  return {
    lines: out, employeeTotal, employeeRothTotal: r2(employeeRoth), employeePretaxTotal: r2(employeeTotal - employeeRoth), employerTotal, iraTotal, reviewTotal,
    pension: { employee: r2(pension.employee), employer: r2(pension.employer), employeeInSummaries: r2(pension.employeeInSummaries), employerInSummaries: r2(pension.employerInSummaries) },
    total: r2(employeeTotal + employerTotal + iraTotal),
    byEarner: order
      .map((earner) => ({ earner, earnerLabel: EARNER_LABEL[earner], employee: sum("employee", earner), employer: sum("employer", earner), ira: sum("ira", earner) }))
      .filter((e) => e.employee || e.employer || e.ira),
    possibleDuplicateAmount: r2(possibleDuplicateAmount),
    standaloneEmployee: { recorded: r2(standaloneEmployee.recorded), scheduleDerived: r2(standaloneEmployee.scheduleDerived), possibleDuplicate: r2(standaloneEmployee.possibleDuplicate) },
    notes,
  };
}
