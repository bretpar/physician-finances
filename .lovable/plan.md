# Fix two AGI defects from Solo 401(k) QA

## What is wrong today (confirmed in the code)

1. Recorded business employee contributions. The business retirement deduction and its QBI slice add the full employee amount on every business-linked income record. The Roth/traditional split that paychecks and the shared-limit calculation already use is never applied there, so a recorded Roth employee contribution lowers AGI and QBI.
2. Scheduled self-employed employer contributions. The Planner totals carry the employer amount, but the forecast retirement deduction is built from employee amounts only. The forecast QBI slice already includes the employer amount, so today QBI is reduced while AGI is not.
3. Related, same root: the forecast QBI slice also includes scheduled Roth employee amounts on 1099 / K-1 schedules, although the forecast deduction already removes them.

## Changes

### 1. Recorded Roth employee contributions (useTaxEstimate.ts, business summary)
- For each business-linked record, classify the employee amount with the existing `splitEmployeeDeferral(amount, readPayrollDetail(notes))`.
- Deductible business retirement = traditional part (shared plus 457(b) traditional) plus, for non-W-2 records only, the employer amount. Roth part contributes nothing.
- QBI slice = the same traditional employee part plus employer amount, non-W-2 records only.
- Unclassified amounts stay traditional, as everywhere else. Employer amounts, W-2 employer exclusion, display rows and the records used for shared-limit room stay as they are.

### 2. Scheduled self-employed employer contributions (forecast)
- In `getProjectedTotals` (useProjectedIncome.ts), add one new total: employer contributions on active 1099 / K-1 occurrences only. W-2 and S-corp W-2 occurrences, including formula match estimates, are never added.
- In `useTaxEstimate.ts`, add that total to the forecast retirement deduction once, outside the employee-limit excess subtraction (employer money is not an employee deferral).
- Rebuild the forecast QBI slice from the same eligible amounts: scheduled traditional employee amounts on 1099 / K-1 schedules plus the eligible employer total. Scheduled Roth is excluded.
- The amount is read from the occurrence itself, so it is the same whether the contribution is withheld from the payment or funded separately; funding method only affects cash, as today.

### 3. Exactly-once checks before coding
- Confirm that a scheduled Planner employer contribution does not also produce a future standalone contribution row in the forecast routing (`selfEmployedEmployerDeduction`). If one path does, count the Planner amount only when no standalone row represents it, and report it.
- Confirm converted, skipped and matched occurrences stay excluded (active only), so a converted payment counts once through its recorded entry.

### 4. Tax Breakdown and JSON
- Both read the engine result; no separate math is added. If the Tax Breakdown employer-contribution display rows list recorded amounts only, add the scheduled eligible amounts to the same display list in the forecast view so the breakdown explains the total.

## Verification (tests only, no account data)
New focused test file with $1,000 fixtures:
- Recorded Roth employee on 1099 income: AGI and QBI unchanged versus no contribution.
- Control, recorded traditional employee: AGI and QBI adjustment each lower by $1,000.
- Scheduled traditional employer on 1099: forecast AGI lower by $1,000 exactly once; QBI adjustment $1,000; recorded-only view unchanged.
- Control, scheduled W-2 employer match: no AGI or QBI change.
- Withheld versus separately funded variants give the same deduction.
- Tax Breakdown figures and the JSON export agree for each fixture.
- Re-run existing retirement, shared-limit, Planner conversion and export tests.

## Not changed
Standalone contribution handling, retirement limits and room, funding methods, retirement totals, payroll tax, conversion, the daily job, database records. No new contribution types. No publish.

## Reporting
Concise summary, test results, commit ID, and any household tax changes listed separately (expected: higher tax where recorded Roth was deducted; lower forecast tax where scheduled employer contributions were missing).

## Technical details
- Files: `src/hooks/useTaxEstimate.ts` (business summary reducer near `businessRetirement` / `businessRetirementQbi`; `projectedRetirement` / `projectedSeRetirement`), `src/hooks/useProjectedIncome.ts` (`getProjectedTotals`, `se` bucket), one new test under `src/test`.
- `taxCalculationService.ts` is untouched: it already sums `projectedRetirement` into the deduction and uses `projectedSeRetirement` for QBI.
- Pace annualization continues to scale the corrected `businessRetirement`.
