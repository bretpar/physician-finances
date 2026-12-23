# Fix five Planner conversion defects (QA of 7598613c)

Scope is limited to the five defects below. No publish, no deploy, no changes to saved payments or schedules.

## What I confirmed in the code and database

1. **Moved-payment suggested match.** `useConfirmSuggestedMatch` looks up the single-payment edit with `override_date = occurrenceDate`, but a moved payment is identified by its final date (`new_date`). The edit is not found, so the schedule's default gross, deductions and insurance choice are saved instead. Both callers (Planner row, Taxes match review) pass the final date.
2. **Manual W-2 bonus conversion.** `handleConvert` in the Planner page fills federal, state and tax-reserve amounts from the parent schedule (`resolveOccurrenceDetail(stream, …)`) for every row, bonuses included, so a bonus inherits the paycheck's withholding and its net amount is wrong.
3. **Matched business bonus.** Confirming a business match keeps the bank deposit as the transaction amount and stores the bonus gross on the linked payment record. The tax calculation sums `transactions.amount`, so the net deposit is taxed instead of the confirmed gross. The existing gross-over-deposit rule only covers merge groups.
4. **Daily job, irregular schedules.** `generateOccurrences` in `planner-convert-daily/index.ts` has no branch for `irregular`; it falls into the recurring loop, where the shared pay-date rule defaults unknown frequencies to every 14 days. The Planner itself creates irregular payments only from explicit single-payment entries.
5. **Recurring bonus.** A bonus conversion is identified by the bonus alone: the app, the in-app auto conversion, the daily job and the database's unique index (`planner_conversions_unique_bonus_event` on `bonus_event_id`) all ignore the date. Converting one quarterly bonus marks every later quarter as converted. Live data holds one bonus conversion, for a one-time bonus, with matching dates.

## Changes

1. **Moved-payment match** (`src/hooks/useProjectedIncome.ts`, `src/pages/ProjectedIncome.tsx`)
   - The Planner passes the resolved occurrence for paychecks as it already does for bonuses; the hook maps it with the existing `buildOccurrenceLedgerFields` and `plannerRecordNotes` (gross, deductions, insurance deductible/nondeductible).
   - When no occurrence is supplied (Taxes match review), the edit is found by final date: `new_date` first, then `override_date`.
   - Existing safeguards stay: saved payments keep their own financial values; only raw bank-import rows are enriched.

2. **Manual W-2 bonus** (`src/pages/ProjectedIncome.tsx`)
   - For a bonus row, build the conversion input from the occurrence itself via the existing `buildPlannerOccurrenceConvertInput`; the parent schedule's withholding and reserve are never read. Paycheck rows are unchanged.

3. **Business bonus gross** (`src/lib/taxRecordSelection.ts`, `src/lib/lineageContext.ts`)
   - Extend the single gross-vs-deposit pass: an active bank deposit confirmed as a Planner **bonus** match, with exactly one linked payment record carrying the same conversion and a saved gross above zero, counts at that gross. In memory only, marked the same way as merge lineage so Dashboard, Reports and the estimate read one amount. Anything ambiguous keeps the deposit and is flagged, never repaired.

4. **Daily irregular schedules** (`supabase/functions/planner-convert-daily/`)
   - Move `generateOccurrences` into the pure `calc.ts` and add the Planner's irregular rule: only explicit single-payment entries, dated by their final date, no generated recurrence.

5. **Recurring bonus identity** (app hook, `src/lib/plannerConversion.ts`, `DuplicateConversionsReview.tsx`, daily job, one migration)
   - A recurring (quarterly) bonus occurrence is identified by bonus + occurrence date everywhere a conversion is looked up, claimed or shown as converted. One-time and annual bonuses keep matching by bonus alone, so existing conversions still resolve.
   - Migration: replace the unique index on `bonus_event_id` with one on `(bonus_event_id, occurrence_date)`. No rows are changed. This is the only database change and is needed for a second quarter to be recorded at all.

## Tests (only these five)

Extend `src/test/plannerConversionQaPaths.test.tsx` and add a daily fixture beside `plannerDailyLegacyOverrideTax.test.ts`:
- moved payment confirmed as a match saves the edited gross, deductions and nondeductible insurance;
- manual W-2 bonus saves the bonus's own withholding and net, not the paycheck's;
- matched business bonus counts confirmed gross in the tax calculation while the bank amount is untouched;
- daily generation returns no payments for an irregular schedule without entries, and exactly the entered ones otherwise;
- converting Q1 of a quarterly bonus leaves Q2–Q4 scheduled, in the app and the daily job.

## Not included (will be reported, not changed)

- Regular (non-bonus) business payments confirmed against a bank deposit use the same deposit amount for tax; defect 3 names bonuses only.
- Taxes match review does not pass bonus identity for a bonus row.
- The daily job changes take effect only after `planner-convert-daily` is redeployed, which this request excludes.
