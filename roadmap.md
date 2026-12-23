# Planner conversion QA — three targeted paths
- [x] Convert Anyway preserves resolved occurrence overrides and payroll details.
- [x] Linked business income-entry reuse preserves health insurance deductibility.
- [x] Suggested bonus confirmation uses its own amounts and bonus conversion identity.
- [x] Three mock-only conversion fixtures passed; no real records changed, publishing or deployment.

# Payment reconciliation around one authoritative payment record
- [x] The saved payment decides gross, taxes, retirement and deductions; linked deposits are evidence of cash. No confirmation can change saved amounts.
- [x] Business ledger: one row per payment at the saved gross, expandable to its saved inputs, expected net, combined deposits, each deposit and status.
- [x] "Connect to Payment" for selected rows: an existing payment, or a new payment recorded in the usual form; refuses two payments or a deposit already used.
- [x] Deposits compared with the payment's expected net; differences stay in Link Review (edit payment, add/remove deposits, confirm with explanation, review later).
- [x] Focused tests, build, read-only check on the account. Unpublished.
- [x] Owner decided: no separate retirement contribution linking for now (deferred to a future release).
- [x] Expected net respects the company setting "Employer retirement contribution reduces my paycheck"; history keeps the treatment saved on each payment.
- [x] Expected net distinguishes employee retirement withheld from the payment vs made separately, without erasing or duplicating the saved amount.
- [x] Saved for taxes is read from the payment record; owner confirmed Vituity Nov 15 keeps $265.
- [x] Retirement funding method per payment (deducted before deposit / contributed after deposit / employer-funded in addition to pay), employer defaults for new payments, "Expected bank deposit" label, remaining cash shown. Focused tests pass. Unpublished.
- [ ] On publish: redeploy the daily Planner conversion so it keeps the funding method on payments it records.

# Investment release blockers (Codex QA)
- [x] Normalize nonnegative quarterly allocation weights; preserve frozen caps and payment handling.
- [x] Block new positive investment gains when the household recommendation is unavailable; retain calculated zero and edit snapshots.
- [x] Run focused regression tests and production build; leave unpublished for Codex retest.

# Phase 2 — financial-year selection and historical tax reporting
- [x] Shared financial-year control (header; Reports and Tax Savings year controls read/write the same selection); Dashboard, Income, Business, Planner, Tax Savings, Tax Overview and Reports follow it.
- [x] Finished year = recorded actuals only (no annualizing, no remaining paychecks, balance shown); future year = full-year projection.
- [x] Reports/PDF/CSV use the selected year's own estimate; payments counted by applied year with their own cutoff ($500 Jan 15, 2027 → 2026 Q4 once).
- [x] Tax Overview payment form saves applied year and quarter explicitly on create and edit; Dashboard link initializes both.
- [x] A due quarter is priced from its own tax year (2026 Q4 never from 2027); tracker stays inside its year; saved closed-quarter targets respected.
- [x] Safe harbor: prior-year tax and prior-year AGI per tax year, 100%/110%, $75,000 MFS threshold, estimate vs filed return, no penalty guarantee.
- [x] 28 focused tests; related suites run; signed-in browser check of the year control. Unpublished.
- Later (not in this phase): Annual Financial Setup; employer/paycheck settings by year; W-4 for a future year; 2027 mileage rate; default dates for new entries when viewing another year; prior-year figures prefilled from the app's own estimate.

# Phase 1 — year-context correction (Codex review of a71278f0)
- [x] Saved-employer forecast counts remaining paychecks in the selected tax year ($350,000 / $36,000 on both Dec 31, 2026 and Jan 1, 2027).
- [x] Current Pace and reserve periods use the selected year's as-of date; a finished year is not re-annualized ($85,634.25, not $1,504,000.25).
- [x] Targeted tests only; unpublished for Codex verification.

# Phase 1 — tax-year architecture and 2027 foundation
- [x] Explicit tax year + local as-of date threaded through the tax engine, shared estimate, breakdown, payroll/SE tax, savings rates, investments, Quick Estimate and retirement/HSA/FSA limits.
- [x] Official 2027 federal parameters added (Rev. Proc. 2026-35, Notice 2026-66, Rev. Proc. 2026-24, SSA wage base, §164(b)(7) SALT); 2027 mileage rate marked unavailable ($0, no fallback).
- [x] Two confirmed 2026 head-of-household table errors corrected; 2026 joint student-loan phase-out corrected.
- [x] Focused regression tests (15) plus related tax/retirement/planner tests; no publishing.
- [ ] Phase 2 (not started, needs go-ahead): tax-year selector / Annual Financial Setup, next-year Planner view, 2027 mileage rate once the IRS publishes it.

# December 8 financial integrity corrections
- [x] Saved-paycheck overwrite protection: enrichment needs affirmative proof of an unedited raw import.
- [x] Signed expense refunds across Business Activity, Dashboard, P&L, Annual Tax Summary, Tax Overview, PDF and CSV ($92,000 fixture).
- [x] Gross liability with each credit applied once ($1,050 / $550 fixture); quarterly rows show estimated payments only.
- [x] Owner-level standalone retirement from the deduplicated records; possible duplicates kept as review items.
- [x] 17 new focused tests plus related report/tax tests pass; typecheck clean. No browser QA, no publishing (Codex verifies).

# Final investment and tax-year accuracy corrections
- [x] Generic Personal Income losses no longer enter capital-loss netting or carryforward; flagged for review.
- [x] Sales missing basis and gain: fix action on Investments plus incomplete-estimate warning on Dashboard, Tax Overview, Income Planner and W-4.
- [x] Personal Income dividends and taxable interest added to NIIT once ($380 fixture); tax-exempt interest excluded.
- [x] Tax-year filter applied across the shared estimate ($400k fixture); records untouched.
- [x] Focused tests (22) and related page/W-4 tests pass; only the known plannerDetailedBreakdown failure remains. No browser QA, no publishing.

# Investment income and tax engine correction
- [x] Repair the four stale Planner paycheck test fixtures; 73 Planner/FSA/investment tests passed, no application changes. Broader check found one unchanged out-of-scope failure in plannerDetailedBreakdown.test.ts (legacy split inheritance).
- [x] One shared investment calculation across all three ledgers (realized gains, netting, loss limit, carryforward, tax-year scope).
- [x] Proven-only cross-ledger de-duplication; suspected duplicates flagged with a non-destructive confirmation.
- [x] Add/Edit recommendation priced against the correct baseline (Edit excluded once), incremental federal tax + NIIT.
- [x] Dashboard, Investments, Tax Breakdown, Reports and diagnostics reconciled; dividend double count removed.
- [x] Focused regression tests and typecheck; no publishing, no record changes.

# Focused monitoring fixes
- [x] Refine employer-match estimate/manual labels, explicit acceptance on actual paycheck saving, and visible manual-zero Planner details; 19 focused tests and signed-in desktop/mobile paycheck save/read-back passed; temporary data removed, no publishing.
- [x] Correct ordinary Planner deduction semantics and exclude recurring FSA defaults from scheduled bonuses; 39 focused tests passed, existing FSA columns verified, no deployment/publishing. Final Codex verification remains external.
- [x] Keep unconfirmed employer match estimates out of actual Planner conversions; confirmed/manual contributions transfer once. Signed-in conversion and Personal Income read-back verified; temporary records removed.
- [x] Preserve intentional $0 employer contributions in occurrence, recurring-stream and actual-paycheck overrides; 40 focused tests passed, preview build OK. No database changes or publishing requested/performed by this task.
- [x] Fix FSA recommendations, employer/date defaults, classified FICA wages, shared limits, and save failures.
- [x] Protect Planner pre-tax amounts that already include FSA; carry FSA consistently into forecasts without changing historical actuals.
- [x] Preserve the three FSA breakdowns through idempotent paycheck conversion and Dashboard/Tax Overview projections; browser and release QA deferred to Codex as requested.
- [x] Run focused regression coverage (76 passed); automatic preview type/build checks passed; target database has all three FSA columns. No deployment or publishing.
- [x] Simplify Retirement presentation: one shared employee bar, company-level employer cards and optional explanations; unchanged calculations/history, 23 focused tests passed, signed-in desktop/mobile checked, no publishing.
- [x] Trace automatic retirement inputs: mixed WWEP 401(k)/Solo labels and same-limit unresolved payroll unnecessarily blocked company capacity; Vituity lacks partnership plan terms, not financial data.
- [x] Correct company-level options, precise statuses, partnership estimate and year-scoped planned expenses; 53 focused tests passed and signed-in desktop/mobile calculator verified without record changes or publishing.
- [x] Replace retirement presentation with labeled contribution bars and compact year-end room summary.
- [x] Show company-grouped self-employed opportunities conservatively; preserve history and editing. Account-specific joint employee allocation and hypothetical scenarios deferred because canonical outputs do not establish them.
- [x] Run focused tests (32 passed) and a signed-in desktop/mobile visual check; do not publish.
- [x] Reject closed-period manual Planner conversions before writes; fresh lookup failures block writes, existing conversions remain no-ops.
- [x] Preserve original retirement recurrence anchors across closures; $800 × 10 = $8,000 verified; 61 focused tests passed, preview build OK; no real-record writes or publishing.
- [x] Preserve historical HSA limits for years before recorded coverage periods; verify regression.
- [x] Exclude unavailable taxpayer workplace-plan room in spouse-only households; verify regression.
- [x] Resolve both monitoring findings after verification.

# Simplified onboarding forecast
- [x] Integrate W-2 historical estimates into shared forecast with edit-safe provenance; business history deliberately deferred without expense provenance.
- [x] Recognize detailed YTD before creating plans and reuse shared Planner breakdown.
- [x] Run focused onboarding forecast tests (18 passed); automatic preview checks passed; no browser QA or publishing.

# Accountant report accuracy (Dec 7 audit)
- [x] One recorded-actuals dataset for Reports summary, worksheets, PDF appendix and CSV (cutoff, unreviewed conversions, transfers, excluded rows).
- [x] Confirmed gross via merge lineage; legacy legal/vehicle category labels; mileage/home-office-only businesses; recorded vs deductible vs review amounts.
- [x] Schedule C separate from active K-1; owner-level adjustments separate; mileage/home office shown once.
- [x] Liability vs withholding vs payments vs reserves vs funding gap; investment detail; selected year drives every source; 0.75% rate formatting.
- [x] 31 focused tests passed. No browser QA suite, no publishing (left for Codex).


# Accountant report — remaining gaps (Dec 8)
- [x] Recorded vs tax-adjusted business profit reconciliation (meals 50% as an adjustment; uncertain items stay in review, never assumed deductible).
- [x] Recorded retirement contributions: payroll deferrals, employer money, standalone, 1099/Solo and partnership; by owner, side and tax treatment; through the cutoff.
- [x] Profit & Loss follows the selected range for mileage and home office; refunds keep their sign.
- [x] Quarterly planning estimate labelled as forecast-based and separated from recorded payments.
- [x] Preview, PDF, CSV and worksheets share the new fields. 20 focused tests passed. No browser QA, no publishing (left for Codex).


# Phase 2 final corrections (Dec 11)
- [x] Estimated payments carry a federal/state/unknown jurisdiction (existing = unknown); federal safe harbor counts only reviewed federal withholding + federal payments; projected withholding shown separately.
- [x] Dashboard quarterly payment amount and action wait for the saved-target lookup; nothing is frozen on failure.
- [x] 10 focused tests. No browser QA, no publishing (left for Codex).


# Phase 3 — annual paycheck and Income Planner foundation (Dec 12)
- [x] Change pay or deductions from a date (successor schedule, earlier paychecks untouched); recurring schedules already continue into later years.
- [x] Three paycheck setup methods (previous paycheck, gross per paycheck, annual salary) with fixed / percentage / automatic amounts and confirmed-vs-estimate labels.
- [x] Annual Social Security / Medicare reconciliation by employer and taxpayer; anticipated excess Social Security credit exposed on the tax estimate (not netted into any figure).
- [x] Late-December paychecks stay eligible for conversion for 31 days after New Year (app + daily job code).
- [x] Shared annual financial preview builder (per paycheck, month, company, year; non-W-2 revenue, expenses, profit, reserves).
- [x] 11 focused tests passed; typecheck clean. No browser QA, no publishing.
- [ ] Deploy `planner-convert-daily` with the rollover window — waits on explicit authorization.
- [ ] Phase 5: use the anticipated excess Social Security credit in W-4 and reserve recommendations.


# Phase 3 — financial calculation consistency (Dec 12)
- [x] One dated payroll walk (`supabase/functions/_shared/payrollTaxCore.ts`) for Planner paychecks, annual preview, manual/in-app conversion and the scheduled job; each employer counts its own Social Security wages (shared across that employer's schedules, spouses separate); excess is a per-taxpayer return credit.
- [x] Pay changes recalculate automatic Social Security / Medicare ($5,000 → $6,000 = $372 / $87).
- [x] One recurrence rule for Planner and scheduled job (Jan 31 monthly → Feb 28, Mar 28).
- [x] Planner company and year totals from the selected year's dated paychecks (27 × $10,000 = $270,000; twelve × $6,000 = $72,000); confirmed recorded paychecks replace projections.
- [x] 20 focused tests pass; typecheck and function check clean.
- [ ] Deploy `planner-convert-daily` (shared walk, recurrence rule, rollover window) — waits on explicit authorization.


# Phase 3 — final payroll, retirement and reconciliation corrections (Dec 13)
- [x] Single-paycheck edit opens with the calculated Social Security / Medicare; unchanged amounts stay automatic (notes or date edits never restore stopped withholding, a moved paycheck is priced at its new date); typed amounts are kept.
- [x] Social Security wages counted per employer, person and year in the Planner, annual preview, tax estimate and both conversion paths; recorded and planned paychecks resolve the employer the same way.
- [x] Saved retirement elections used everywhere; limit, remaining capacity, projected excess and separate employer money reported; contribution change suggested separately ($30,000 vs $25,500 → $4,500 over, $6,000 employer).
- [x] Scheduled and in-app conversion wait on a likely recorded match and on earlier unresolved paychecks of the same employer and person ($620, then $142.60).
- [x] Paycheck details list each withholding, the total and "Social Security wage base reached".
- [x] 18 focused tests pass; typecheck and function check clean; no regressions in related suites.
- [ ] Deploy `planner-convert-daily` — waits on explicit authorization.
- [ ] A dismissed likely match is not saved, so automatic conversion keeps waiting on it (manual conversion still works) — needs a decision.


# Phase 3 — final tax and payroll override corrections (Dec 13)
- [x] Employee deferrals above a person's annual limit no longer reduce taxable income ($360,000 wages, $30,000 deferred → $25,500 excluded, taxable income $317,900, federal income tax $79,021.50); payroll deductions, the $4,500 warning and $6,000 employer money unchanged.
- [x] Social Security and Medicare overrides on one paycheck tracked separately (Social Security typed as $100 keeps $145 Medicare + $90 Additional Medicare; total $2,335, net $7,665), same in the Planner, annual preview and both conversion paths.
- [x] 13 focused tests pass; typecheck and function check clean.
- [ ] Deploy `planner-convert-daily` and publish — waits on explicit authorization.
- [x] Saved-for-taxes totals read the payment record (May 7 $1,855; Vituity Feb/Mar/Apr $7,285).
- [x] Linking deposits is safe to fail; any linked deposit, the primary one included, can be removed.
- [ ] Waiting on the owner: Vituity Nov 15 saved-for-taxes, $265 on the payment vs $650 on its linked deposit row (only $265 is counted).
