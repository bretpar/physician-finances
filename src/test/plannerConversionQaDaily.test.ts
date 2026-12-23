import { describe, it, expect } from "vitest";
import { generateOccurrences, bonusOccurrenceKey, findLikelyRecordedMatch } from "../../supabase/functions/planner-convert-daily/calc";
import { resolveLineageForTaxContext, confirmedGrossByTransactionId, confirmedBonusTransactionIds } from "@/lib/lineageContext";

const stream = (extra: Record<string, unknown> = {}) => ({
  id: "s1", company: "Locums Group", company_type: "1099_schedule_c", source_id: "c1", is_active: true, include_in_tax: true,
  pay_frequency: "irregular", custom_interval_days: null, start_date: "2027-01-04", end_date: null,
  paycheck_amount: 4000, taxes_withheld: 0, retirement_401k: 0, pre_tax_deductions: 0, notes: "", ...extra,
});
const entry = (date: string, newDate: string | null, amount: number) => ({
  stream_id: "s1", override_date: date, new_date: newDate, action: "modify", paycheck_amount: amount,
  taxes_withheld: 0, retirement_401k: 0, pre_tax_deductions: 0, notes: "",
});

describe("daily conversion: QA defects after 7598613c", () => {
  it("4. an irregular schedule produces only the payments entered one by one", () => {
    expect(generateOccurrences([stream()], [], [], "2027-06-30")).toEqual([]);
    const due = generateOccurrences([stream()], [],
      [entry("2027-03-10", "2027-03-12", 3000), entry("2027-09-01", null, 5000)], "2027-06-30");
    expect(due.map((o) => [o.date, o.amount, o.type])).toEqual([["2027-03-12", 3000, "paycheck"]]);
    // A regular schedule is unaffected.
    expect(generateOccurrences([stream({ pay_frequency: "monthly" })], [], [], "2027-03-31").map((o) => o.date))
      .toEqual(["2027-01-04", "2027-02-04", "2027-03-04"]);
  });

  it("5. each quarter of a recurring bonus has its own conversion identity", () => {
    const bonus = { id: "b1", stream_id: "s1", amount: 1000, taxes_withheld: 100, frequency: "quarterly", scheduled_date: "2027-01-15" };
    const occ = generateOccurrences([stream({ pay_frequency: "monthly", start_date: "2028-01-01" })], [bonus], [], "2027-07-20");
    expect(occ.map((o) => [o.date, o.bonusRecurring])).toEqual([["2027-01-15", true], ["2027-04-15", true], ["2027-07-15", true]]);
    const keys = occ.map((o) => bonusOccurrenceKey(o.bonusId, o.date, o.bonusRecurring));
    expect(new Set(keys).size).toBe(3);
    // A deposit owned by the first quarter is not offered to the second.
    const rows = [{ id: "tx1", status: "active", transaction_type: "income", amount: 1000, transaction_date: "2027-04-15", source_id: "c1", vendor: "Locums Group" }];
    const owners = new Map([["tx1", keys[0]]]);
    expect(findLikelyRecordedMatch({ date: "2027-04-15", amount: 1000, bonusId: "b1", bonusRecurring: true }, stream(), rows,
      { bucket: "business", used: new Set(), owners })).toBeNull();
    // A recurring bonus that began in an earlier year is never back-recorded for that year.
    const old = generateOccurrences([stream({ pay_frequency: "monthly", start_date: "2028-01-01" })],
      [{ ...bonus, scheduled_date: "2025-01-15" }], [], "2027-07-20");
    expect(old.map((o) => o.date)).toEqual(["2027-01-15", "2027-04-15", "2027-07-15"]);
    // One-time bonuses keep their existing identity.
    expect(bonusOccurrenceKey("b2", "2027-05-01", false)).toBe("bonus:b2");
  });
});

describe("3. a matched business bonus counts its confirmed gross, not the bank deposit", () => {
  const bank = (extra: Record<string, unknown> = {}) => ({ id: "bank-bonus", amount: 900, status: "active", transaction_type: "income",
    source_type: "plaid", origin_type: "planner_converted", origin_planner_conversion_id: "conv1", ...extra });
  const payment = (extra: Record<string, unknown> = {}) => ({ id: "pay1", linked_transaction_id: "bank-bonus", paycheck_amount: 1000,
    deposited_amount: 900, origin_planner_conversion_id: "conv1", status: "received", ...extra });
  const run = (tx: any, entries: any[], conversions: any[]) => resolveLineageForTaxContext({
    activeTransactions: [tx], transactionHistory: [tx], allIncomeEntries: entries, countedIncomeEntries: entries,
    confirmedBonusTransactionIds: confirmedBonusTransactionIds(conversions),
  });
  const bonusConversion = { bonus_event_id: "b1", transaction_id: "bank-bonus", status: "converted" };

  it("uses the confirmed gross in memory and leaves the bank amount untouched", () => {
    const tx = bank();
    const res = run(tx, [payment()], [bonusConversion]);
    expect(res.transactions[0].amount).toBe(1000);
    expect(res.transactions[0].lineage_net_deposit).toBe(900);
    expect(confirmedGrossByTransactionId(res.transactions).get("bank-bonus")).toBe(1000);
    expect(tx.amount).toBe(900);
    expect(res.incomeEntries).toHaveLength(1);
  });

  it("keeps the deposit when the records do not prove it", () => {
    // Not a bonus conversion.
    expect(run(bank(), [payment()], [{ ...bonusConversion, bonus_event_id: null }]).transactions[0].amount).toBe(900);
    // Two payment records claim the deposit.
    expect(run(bank(), [payment(), payment({ id: "pay2" })], [bonusConversion]).transactions[0].amount).toBe(900);
    // The payment record belongs to another conversion, or has no gross.
    expect(run(bank(), [payment({ origin_planner_conversion_id: "other" })], [bonusConversion]).transactions[0].amount).toBe(900);
    expect(run(bank(), [payment({ paycheck_amount: 0 })], [bonusConversion]).transactions[0].amount).toBe(900);
  });
});
