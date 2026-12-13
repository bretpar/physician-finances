# Phase 3 final corrections: retirement tax exclusion and independent payroll-tax overrides

Scope is limited to the two defects Codex confirmed against commit `6ed3ac92`. Nothing is deployed, migrated or published; the result stays unpublished for Codex verification.

## What was confirmed in the code

1. Retirement exclusion. The tax estimate passes the full sum of saved and planned paycheck deferrals (`personalRetirement`, `projectedRetirement`) to the tax calculation, which subtracts all of it from taxable income. No limit is applied on that path, so $30,000 is excluded instead of $25,500 (taxable income $313,400 instead of $317,900). The excess warning comes from a separate calculation and is correct.
2. Override intent. A single-paycheck edit carries one "automatic" marker covering both Social Security and Medicare, and the shared payroll calculation has one `fixed` flag per paycheck. Changing either amount drops the marker, so both become manual and the Additional Medicare part is zeroed.

## Fix 1: limit the tax exclusion, not the contributions

- Add one small pure helper, `src/lib/employeeDeferralExclusion.ts`, that takes each taxpayer's confirmed and planned traditional paycheck deferrals plus that person's limit for the tax year, and returns the excludable amount and the excess for two views:
  - Actual Only: confirmed deferrals, up to the limit.
  - Full Year: confirmed deferrals first, then planned deferrals up to the room that is left.
- Limits come from the existing helpers (`getEmployeeDeferralLimit`, `getCatchUpForDateOfBirth`): the primary taxpayer gets the age-based catch-up, the spouse gets the base limit (no spouse birth date is stored), and the two are never pooled.
- `useTaxEstimate` groups paycheck deferrals by taxpayer using the same earner resolution it already uses for payroll wages (company role, year-to-date catch-up owner, planned paycheck employer key), then sends only the excludable amounts to the tax calculation. The excess is exposed on the estimate result for display; it is never subtracted twice and never added to wages.
- Employee deferrals recorded outside paychecks that share the same limit use the room left after paycheck deferrals; first implementation step is to confirm whether the existing retirement routing already limits those, and apply the shared room only if it does not. Roth amounts stay non-deductible as today; employer contributions stay separate and untouched.
- Not changed: saved paychecks, planned deductions, expected deposits, the $4,500 warning, the suggested per-paycheck amounts, retirement elections. `taxEngine.ts` is only touched if the limited amounts cannot be passed through existing inputs.

Expected fixture (2027, $360,000 wages, $30,000 deferred, $25,500 limit, $6,000 employer):

```text
                          before        after
Payroll deductions        $30,000       $30,000
Excluded from income      $30,000       $25,500
Excess warning            $4,500        $4,500
Taxable income            $313,400      $317,900
Federal income tax        $77,446.50    $79,021.50
After July adjustment is confirmed: deductions $25,500, taxable income and tax unchanged
```

## Fix 2: track Social Security and Medicare overrides separately

- Shared payroll calculation (`payrollTaxCore.ts`): a paycheck can hold Social Security fixed, Medicare fixed, or both. The existing `fixed` flag keeps meaning both, so bonuses, totals without a split and previously saved manual edits behave exactly as now.
- Notes marker: the existing automatic marker keeps meaning "both automatic". Two new markers record "Social Security automatic only" and "Medicare automatic only". Existing saved edits without a marker stay fully manual.
- `plannerPayrollOverride.ts`: compare each amount with what the form opened with.
  - Social Security changed only: save the typed Social Security; Medicare stays calculated, including the Additional Medicare part.
  - Medicare changed only: save the typed Medicare as the full Medicare amount; Social Security keeps following the employer's annual limit.
  - Neither changed (notes, date, other amounts): both stay calculated, as today.
  - Both changed: both manual, as today.
- Planner paycheck metadata and the withholding detail lines read the per-part flags, so Additional Medicare stays its own line and federal + Social Security + Medicare + Additional Medicare equals total withholding and the net deposit.
- Annual preview, manual conversion and in-app conversion already read the priced paycheck, so they follow automatically; the scheduled job's own pricing step (`planner-convert-daily/calc.ts`) gets the same per-part rule. Recurrence and match logic in the job are not touched.

Expected fixture ($195,000 already recorded, $10,000 paycheck):

```text
                       before edit   Social Security typed as $100
Federal withholding    $2,000        $2,000
Social Security        $0            $100
Regular Medicare       $145          $145
Additional Medicare    $90           $90
Total withholding      $2,235        $2,335
Net deposit            $7,765        $7,665
```

## Tests and checks

- New focused file `src/test/phase3OverrideAndDeferralExclusion.test.ts`:
  - $317,900 taxable income and $79,021.50 federal tax for the fixture; deductions still $30,000; excess still $4,500; employer $6,000 unaffected.
  - After the July adjustment: deductions $25,500, same taxable income and tax.
  - Actual Only uses confirmed deferrals only; spouse limit separate from primary; catch-up respected.
  - Social Security-only edit keeps $145 + $90; Medicare-only edit keeps the Social Security limit; notes-only edit keeps both; an older unmarked edit stays manual; app and scheduled-job pricing agree.
- Re-run the existing Phase 3 test files, typecheck, and `deno check` on the scheduled job. Unrelated pre-existing failures are left alone and compared against the current baseline.

## Delivery

- One commit; report the commit id, fixture results, test results and remaining blockers.
- Deployment needed later, only with approval: redeploy the scheduled conversion job and publish the app. No database change.
- Still deferred: dismissed likely matches are not remembered; W-4 optimization and annual onboarding.

## Technical details

- Files: `src/lib/employeeDeferralExclusion.ts` (new), `src/hooks/useTaxEstimate.ts`, `supabase/functions/_shared/payrollTaxCore.ts`, `src/lib/plannerPayrollOverride.ts`, `src/hooks/useProjectedIncome.ts` (`applyPlannedPayrollTax` flags and `payrollTax` metadata), `src/pages/ProjectedIncome.tsx` (hydration state and detail fields only), `supabase/functions/planner-convert-daily/calc.ts`, new test file, one rule line in `src/lib/AGENTS.md`.
- Walk input gains `fixedSocialSecurity` / `fixedMedicare`; `fixed` sets both. Additional Medicare is computed whenever Medicare is not fixed.
- Markers: `[paycheckmd-payroll:auto]` (both), `[paycheckmd-payroll:auto-ss]`, `[paycheckmd-payroll:auto-medicare]`. A job version that predates this change reads the new markers as manual, which is the safe direction.
- Paychecks store one deferral field with no Roth flag, so paycheck deferrals are treated as traditional, as today; self-employed planned deferrals keep their current path.
