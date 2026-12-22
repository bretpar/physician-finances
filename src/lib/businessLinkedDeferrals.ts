/**
 * Employee retirement contributions recorded on business income records
 * (1099 / K-1 / business-booked W-2) that share a person's annual
 * elective-deferral limit with their paycheck deferrals.
 *
 * Their tax deduction is the business retirement deduction and is untouched
 * here: this only says how much of each person's limit that money uses.
 *
 * Counted once per taxpayer:
 *  - a record already counted as a recorded paycheck is skipped;
 *  - a year-to-date summary's ledger copy is skipped (the summary counts it);
 *  - only plans that take elective deferrals under the shared limit count
 *    (401(k)/403(b)/TSP/Solo 401(k)); SEP, SIMPLE and governmental 457(b)
 *    money is left to its own rule, as is any 457(b) part classified on the row;
 *  - money on a merged payment record that is not confirmed is held against the
 *    limit (it may have reached the plan), exactly as the Retirement Planner does.
 *
 * Pure. No records are read or written.
 */
import { getDeferralBucket, type RetirementPlanKind } from "./retirementOpportunityEngine";
import { readPayrollDetail, splitEmployeeDeferral } from "./payrollDetail";
import { emptyDeferrals, type DeferralByTaxpayer, type DeferralTaxpayer } from "./employeeDeferralExclusion";
import type { UncountedRetirementRecord } from "./taxRecordSelection";

const cents = (x: number) => Math.round(x * 100) / 100;

export interface BusinessLinkedDeferralInput {
  /** Income records linked to a counted business payment (the estimate's own selection). */
  linkedEntries: ReadonlyArray<Record<string, any>>;
  /** Ids of records already counted as recorded paychecks. */
  paycheckEntryIds: ReadonlySet<string>;
  /** Retirement money on unconfirmed merged payment records. */
  unresolved?: ReadonlyArray<UncountedRetirementRecord>;
  /** Actual Only: unresolved records dated after this day are left out. */
  asOf?: string | null;
  /** Plan kind of a company's payroll/income-record money (`payrollPlanKindResolver`); null = unresolved. */
  planKindOf: (companyId: string | null) => RetirementPlanKind | null;
  earnerOf: (companyId: string | null, companyName: string | null) => DeferralTaxpayer;
}

export function sumBusinessLinkedEmployeeDeferrals(input: BusinessLinkedDeferralInput): DeferralByTaxpayer {
  const out = emptyDeferrals();
  const seen = new Set<string>();
  // An unresolved plan is treated as the company's ordinary 401(k)-type plan, as the room engine does.
  const sharesLimit = (companyId: string | null) => getDeferralBucket(input.planKindOf(companyId) ?? "401k") === "402g";
  for (const e of input.linkedEntries) {
    const id = String(e.id ?? "");
    if (!id || seen.has(id) || input.paycheckEntryIds.has(id) || e.linked_ytd_catchup_id) continue;
    seen.add(id);
    const companyId = e.source_id ? String(e.source_id) : null;
    if (!sharesLimit(companyId)) continue;
    const split = splitEmployeeDeferral(e.retirement_401k, readPayrollDetail(e.notes));
    const amount = split.sharedTraditional + split.sharedRoth;
    if (amount > 0) out[input.earnerOf(companyId, e.company ? String(e.company) : null)] += amount;
  }
  for (const r of input.unresolved ?? []) {
    if (seen.has(r.incomeEntryId) || input.paycheckEntryIds.has(r.incomeEntryId)) continue;
    if (input.asOf && String(r.date ?? "") > input.asOf) continue;
    seen.add(r.incomeEntryId);
    if (!(r.employee > 0) || !sharesLimit(r.companyId)) continue;
    out[input.earnerOf(r.companyId, r.companyName || null)] += r.employee;
  }
  return { primary: cents(out.primary), spouse: cents(out.spouse) };
}
