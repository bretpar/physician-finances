/**
 * Expected net deposit follows the company's existing "Employer retirement
 * contribution reduces my paycheck" setting and the payment's own "made
 * separately" marker. Saved amounts and classification never change; a future
 * tax reserve never reduces the expected deposit.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({}), auth: {} } }));
vi.mock("@/hooks/useOrgId", () => ({ getUserOrgId: async () => "org" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/contexts/CompanyContext", () => ({ useCompanies: () => ({ companies: [] }) }));

import {
  acceptanceMatches, buildAcceptance, calculatedNetOfRecord, computeReconciliation, expectedNetFromRecord, fromCents,
} from "@/lib/depositReconciliation";
import {
  cashTreatmentResolver, isRetirementMadeSeparately, resolvePaymentCashTreatment, stripRetirementSeparate, withRetirementSeparate,
} from "@/lib/paymentCashTreatment";
import { paymentInputRows } from "@/lib/authoritativePayment";
import { buildBusinessReconciliation, buildPersonalReconciliation } from "@/hooks/useDepositReconciliation";
import { buildOccurrenceLedgerFields } from "@/lib/plannerOccurrenceLedger";
import { EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY } from "@/lib/filingTypes";

const company = (id: string, companyType: string, reduces: boolean, extra: Record<string, boolean> = {}) => ({
  id, name: id, companyType,
  advancedFieldVisibility: { employer_retirement_contribution: true, [EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY]: reduces, ...extra },
});
const vituityOn = company("vituity", "k1_partnership", true);
const vituityOff = company("vituity", "k1_partnership", false);

/** Vituity K-1: $15,670 gross, $159 employee, $310 employer, $200 HSA, $2,493 healthcare, $3,500 future tax reserve. */
const vituity = (o: Record<string, any> = {}) => ({
  id: "e1", linked_transaction_id: "pay", source_id: "vituity", income_type: "k1_partnership", company: "Vituity",
  paycheck_amount: 15670, gross_amount: 15670, deposited_amount: 0, retirement_401k: 159, employer_retirement_contribution: 310,
  hsa_contribution: 200, healthcare_deduction: 2493, additional_tax_reserve: 3500, taxes_withheld: 0, notes: "", ...o,
});
const payTx = (o: Record<string, any> = {}) => ({
  id: "pay", amount: 15670, transaction_type: "income", status: "active", source_type: "manual", origin_type: "manual",
  source_id: "vituity", vendor: "Vituity", transaction_date: "2026-03-16", linked_group_id: "g", actual_withholding: 3500, ...o,
});
const depositTx = (amount: number, id = "dep") => ({
  id, amount, transaction_type: "income", status: "merged", source_type: "plaid", origin_type: "manual", vendor: "ACH VITUITY",
  transaction_date: "2026-03-17", linked_group_id: "g",
});
const items = (txs: any[]) => txs.map((t) => ({ itemId: t.id, transaction: t, source: t.source_type === "plaid" ? "imported" : "manual", isCanonical: t.id === "pay" })) as any[];
const reconcile = (companies: any[], e = vituity(), deposits = [depositTx(12505.98)], acceptances?: Map<string, any>) =>
  buildBusinessReconciliation(payTx(), items([payTx(), ...deposits]), new Map([["pay", e]]), acceptances, undefined, undefined, cashTreatmentResolver(companies))!;

describe("employer retirement follows the company's existing setting", () => {
  it("Vituity K-1 with the setting on: expected net $12,508, deposit $12,505.98, discrepancy −$2.02", () => {
    const r = reconcile([vituityOn]).reconciliation;
    expect(fromCents(r.expectedCents)).toBe(12508);
    expect(fromCents(r.receivedCents)).toBe(12505.98);
    expect(fromCents(r.differenceCents)).toBe(-2.02);
  });

  it("identical inputs with the setting off: expected net $12,818", () => {
    expect(fromCents(reconcile([vituityOff]).reconciliation.expectedCents)).toBe(12818);
    // No company on file, or no setting passed at all, never reduces the deposit.
    expect(fromCents(reconcile([]).reconciliation.expectedCents)).toBe(12818);
    expect(expectedNetFromRecord(vituity())).toBe(12818);
  });

  it("the $3,500 future tax reserve never reduces the expected deposit", () => {
    const on = { treatment: resolvePaymentCashTreatment(vituity(), [vituityOn]) };
    expect(expectedNetFromRecord(vituity(), on)).toBe(12508);
    expect(expectedNetFromRecord(vituity({ additional_tax_reserve: 0 }), on)).toBe(12508);
    expect(expectedNetFromRecord(vituity({ additional_tax_reserve: 9000 }), on)).toBe(12508);
  });

  it("standard W-2 employer matching does not reduce expected net when the setting is off", () => {
    const w2 = {
      id: "p1", source_id: "hospital", income_type: "w2", gross_amount: 5000, paycheck_amount: 5000, deposited_amount: 0,
      federal_withholding: 600, ss_withholding: 310, medicare_withholding: 72.5, taxes_withheld: 982.5,
      retirement_401k: 300, employer_retirement_contribution: 250,
    };
    const off = cashTreatmentResolver([company("hospital", "w2", false)]);
    const on = cashTreatmentResolver([company("hospital", "w2", true)]);
    expect(buildPersonalReconciliation(w2, null, undefined, undefined, undefined, off)).not.toBeNull();
    expect(expectedNetFromRecord(w2, { treatment: off(w2) })).toBe(3717.5);
    expect(expectedNetFromRecord(w2, { treatment: on(w2) })).toBe(3467.5);
  });

  it("the setting is ignored while the employer retirement field itself is turned off", () => {
    const hidden = { ...vituityOn, advancedFieldVisibility: { employer_retirement_contribution: false, [EMPLOYER_RETIREMENT_REDUCES_PAYCHECK_KEY]: true } };
    expect(resolvePaymentCashTreatment(vituity(), [hidden]).employerRetirementReducesPaycheck).toBe(false);
  });

  it("Planner conversion saves the same net the reconciliation expects", () => {
    const src = { grossAmount: 15670, taxesWithheld: 0, retirement401k: 159, employerRetirementContribution: 310, preTaxDeductions: 0, healthcareDeduction: 2493, hsaContribution: 200, additionalTaxReserve: 3500 } as any;
    expect(buildOccurrenceLedgerFields({ ...src, employerRetirementReducesPaycheck: true }).deposited_amount).toBe(12508);
    expect(buildOccurrenceLedgerFields({ ...src, employerRetirementReducesPaycheck: false }).deposited_amount).toBe(12818);
  });
});

describe("classification, amounts and history are preserved", () => {
  it("the employer and employee amounts stay on the payment whatever the cash treatment", () => {
    const e = vituity();
    const before = JSON.stringify(e);
    for (const c of [vituityOn, vituityOff]) {
      const t = resolvePaymentCashTreatment(e, [c]);
      expectedNetFromRecord(e, { treatment: t });
      const rows = paymentInputRows(e, 0, t);
      expect(rows.find((r) => r.label.startsWith("Employer retirement"))!.amount).toBe(310);
      expect(rows.find((r) => r.label.startsWith("Employee retirement"))!.amount).toBe(159);
    }
    expect(JSON.stringify(e)).toBe(before);
    expect(paymentInputRows(e, 0, resolvePaymentCashTreatment(e, [vituityOn])).map((r) => r.label)).toContain("Employer retirement (deducted before deposit)");
    expect(paymentInputRows(e, 0, resolvePaymentCashTreatment(e, [vituityOff])).map((r) => r.label)).toContain("Employer retirement (employer-funded in addition to pay)");
  });

  it("a payment with a saved Net Received keeps it when the company setting changes", () => {
    const saved = vituity({ deposited_amount: 12508 });
    expect(fromCents(reconcile([vituityOn], saved).reconciliation.expectedCents)).toBe(12508);
    expect(fromCents(reconcile([vituityOff], saved).reconciliation.expectedCents)).toBe(12508);
  });
});

describe("a saved Net Received that is only the conversion's estimate", () => {
  it("Vituity May 15 as saved ($12,818 estimate, setting on): expected $12,508, deposit $12,505.98, −$2.02", () => {
    const asSaved = vituity({ deposited_amount: 12818 });
    const r = reconcile([vituityOn], asSaved).reconciliation;
    expect(fromCents(r.expectedCents)).toBe(12508);
    expect(fromCents(r.differenceCents)).toBe(-2.02);
    expect(asSaved.deposited_amount).toBe(12818);
    // Setting off: the same saved amount is simply the expected net.
    expect(fromCents(reconcile([vituityOff], asSaved).reconciliation.expectedCents)).toBe(12818);
  });

  it("an entered or bank-matched Net Received is never replaced", () => {
    for (const saved of [12600, 12505.98, 12508]) {
      expect(expectedNetFromRecord(vituity({ deposited_amount: saved }), { treatment: resolvePaymentCashTreatment(vituity(), [vituityOn]) })).toBe(saved);
    }
  });
});

describe("employee retirement withheld from the payment vs made separately", () => {
  it("withheld by default; the marker keeps the saved amount and only changes the expected deposit", () => {
    const separate = vituity({ notes: withRetirementSeparate("March draw", true) });
    expect(isRetirementMadeSeparately(separate.notes)).toBe(true);
    expect(stripRetirementSeparate(separate.notes)).toBe("March draw");
    expect(withRetirementSeparate(separate.notes, true)).toBe(separate.notes);
    expect(withRetirementSeparate(separate.notes, false)).toBe("March draw");
    expect(fromCents(reconcile([vituityOn], separate).reconciliation.expectedCents)).toBe(12667);
    expect(fromCents(reconcile([vituityOn]).reconciliation.expectedCents)).toBe(12508);
    expect(separate.retirement_401k).toBe(159);
    expect(calculatedNetOfRecord(separate, { treatment: resolvePaymentCashTreatment(separate, [vituityOff]) })).toBe(12977);
  });

  it("the marker on the ledger row is read when the income record has no notes", () => {
    const t = resolvePaymentCashTreatment(vituity({ notes: null }), [vituityOn], { notes: withRetirementSeparate("", true) });
    expect(t.retirementMadeSeparately).toBe(true);
  });
});

describe("linking, confirming, refreshing and undoing stay consistent", () => {
  it("a second deposit, a confirmed difference, a rebuild and an undo all use the same $12,508", () => {
    const one = reconcile([vituityOn]);
    expect(one.reconciliation.status).toBe("partially_matched");

    // Confirm the −$2.02 difference: the saved answer holds the expected net it was given.
    const acceptance = buildAcceptance(12508, one.reconciliation.deposits);
    const accepted = new Map([[one.acceptanceKey, acceptance]]);
    const confirmed = reconcile([vituityOn], vituity(), [depositTx(12505.98)], accepted).reconciliation;
    expect(confirmed.status).toBe("confirmed_difference");
    expect(fromCents(confirmed.differenceCents)).toBe(-2.02);

    // Refresh: rebuilt from the same saved records, same answer.
    expect(reconcile([vituityOn], vituity(), [depositTx(12505.98)], accepted).reconciliation).toEqual(confirmed);

    // Undo the confirmation: back to the open difference at the same expected net.
    const undone = reconcile([vituityOn]).reconciliation;
    expect(undone).toEqual(one.reconciliation);

    // Linking another deposit: received rises, expected stays $12,508.
    const two = reconcile([vituityOn], vituity(), [depositTx(12505.98), depositTx(2.02, "dep2")]).reconciliation;
    expect(fromCents(two.expectedCents)).toBe(12508);
    expect(two.status).toBe("reconciled");

    // A changed setting never passes silently under an old confirmation.
    expect(acceptanceMatches(acceptance, 12818, [{ id: "dep", amount: 12505.98 }] as any)).toBe(false);
    expect(computeReconciliation({ expectedNet: 12818, deposits: one.reconciliation.deposits, acceptance }).status).not.toBe("confirmed_difference");
  });
});
