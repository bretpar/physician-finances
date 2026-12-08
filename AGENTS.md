# AGENTS.md

## Testing / Playwright visibility rules

When running Playwright E2E tests for user flows, prefer a visual/debuggable test-patient workflow.

Default behavior:
- Use Playwright UI mode when available:
  `npx playwright test --ui`
- If UI mode is unavailable, use headed mode:
  `npx playwright test --headed`
- If the Codex environment cannot display a live browser window, do not block the task.
  Instead, save visual artifacts:
  - Playwright trace
  - Screenshots at each major step
  - Video when available
  - Diagnostic markdown report

Required artifacts for patient-flow tests:
- Login or signup
- Onboarding step 1
- Company/employer setup
- Income/paycheck entry
- Personal Income ledger
- Tax Overview
- Settings if reset/delete is involved

Do not change app code just to make the browser visible.
Only change app code if the test reveals a real app bug.
- Planner → Business Activity conversion (manual, in-app auto, and daily job) must write the single linked income_entries mirror via `upsertBusinessIncomeMirror` (or its edge-function equivalent) — owner deductions like employee/employer retirement live there, and reusing by linked_transaction_id keeps retries duplicate-free.
- Link Review (/link-review) builds its list in the pure `src/lib/linkReview.ts` from the canonical record-selection bridge and resolves only via the existing linking hooks; "reviewed" state lives in `link_review_dismissals`, so dismissing never edits tax records.
- Business income gross vs net-deposit selection for merge groups goes only through `applyMergeLineageGross` (src/lib/taxRecordSelection.ts), applied once in useTaxEstimate before scoping — in-memory only; exact proof applies automatically, near-proof shapes (deposit-mirror entry, cents-truncated Net Received) apply only after a `lineage-confirm:<groupId>` key exists in `link_review_dismissals`; ambiguous groups are flagged, never repaired. Why: user must confirm any correction not provable from records.
- Onboarding annual-income plans go through `buildOnboardingIncomePlan` (src/lib/onboardingIncomePlan.ts): one Planner stream per company starting today, metadata in `advanced_field_visibility.onboarding_income_plan`; never ledger rows or withholding. Why: earlier-in-year income stays an estimate and cannot be double-counted or auto-converted.
- Onboarding historical W-2 estimates enter only forecast assembly through `buildOnboardingForecast`, using canonical counted records, overlap-adjusted catch-ups, active occurrences, and a fixed original historical ceiling in company metadata; Planner displays that shared breakdown. Why: actuals replace estimates while edits/deletions cannot refill future income; business history is deferred without historical expense provenance.
- Company closure lives only in `company_closure_periods` (close/reopen via `close_company`/`reopen_company` RPCs; `closed_on` = first inactive day, `reopened_on` = first active day). Closed companies stay in `companies`, history, summaries and tax calculations; forward-looking inputs check the occurrence's own date via `src/lib/companyClosure.ts` (`generateProjectedPaychecks` closure arg, `closureWindowForYear` for saved annual targets, original anchored retirement dates filtered with `isClosedOn`), and the daily job duplicates that rule. Manual conversion reads fresh closure history and fails closed before writes. Why: closure must be reversible, never touch saved records, and never backfill or reanchor closed-period income.
- Settings deep links (`/settings?company=<id>[&open=withholding]`, `/settings?section=companies`) resolve in the pure `src/lib/settingsDeepLink.ts`, and the Companies `SectionCard` is controlled (`open`/`onOpenChange`) so the link itself reveals the section; a later manual header click wins over the URL. Why: a collapsed section would hide the employer and withholding fields the warning told the user to open.
- Retirement capacity: plans are attributed per company + plan kind (payroll money resolves before aggregation: no explicit plan → default kind, one → that kind, several → its own flagged `payroll_unresolved` plan; plan ids are aggregation keys, sorted) and same-employer plans share one §415(c)/formula capacity in `applySharedEmployerLimits`; all business plans of one earner (any capacity) across multiple businesses are flagged `capacityUnverified` and excluded from the headline (`computeRetirementHeadline`). Actual = through today; future recurring rows and active Planner occurrences enter only the projected run as scheduled. Why: the same eligible earnings must never fund two independent capacities, and related-employer status isn't recorded.
- Related-business retirement settings live in `companies.advanced_field_visibility.retirement_relationship` (src/lib/businessRelationships.ts): named groups share one combined annual-additions limit (optional recorded cap), "unrelated" keeps separate room, absent = unverified. Why: metadata only; never edits income or tax records.
- W-2 employer match/profit-sharing formulas live in `companies.advanced_field_visibility.employer_contribution_formula` (src/lib/employerContributionFormula.ts): match/tiered/flat kinds produce an estimated employer contribution that the engine counts toward used room (capacity, headroom, shared-employer groups) but never toward recorded totals. Why: metadata only; estimates must reduce room without fabricating actual contributions.
- Retirement visual business opportunities select canonical `computeRetirementHeadline` room with shared employee capacity reserved first; saved Schedule C 401(k)/Solo/SEP plans share capacity irrespective of account labels, and per-business employee options consume the global bucket bounded by canonical compensation/headroom. Partnership default is 401(k), not personal Solo; earnings-only estimates stay separate from available room until sponsorship and discretionary plan terms are known. Why: saved mixed labels are not missing financial facts, but tax classification alone cannot establish plan control.
- Retirement presentation shows one primary shared employee meter and one employer card per company ID; spouse, distinct plan buckets, and IRA retain separate limits, while history uses original rows and all capacity comes from canonical outputs. Why: compact grouping must not duplicate employee or employer room or imply control of conditional partnership funding.
- Partnership plan terms live in `companies.advanced_field_visibility.partnership_plan_terms` (src/lib/partnershipPlanTerms.ts); they only choose which planner follow-up appears and never create eligible compensation or turn a conditional estimate into room. Retirement planner actions link to existing Settings sections via `settingsLink`/`?section=employer-match|related-businesses|partnership-plan&company=<id>`. Why: one editor per setting, no duplicate controls.
- FSA payroll deductions: per-employer config in `companies.advanced_field_visibility.fsa_deductions`; paycheck `fsa_health/fsa_dependent_care/fsa_limited_purpose` are INCLUDED in `pre_tax_deductions`. Federal wages use the total; FICA uses only classified Section 125 amounts via `paycheckSection125`. Why: no double counting or assumed Other Pre-Tax FICA exemption; settings never rewrite saved paychecks.
- Per-paycheck employer match estimates go only through src/lib/employerMatchPaycheck.ts: W-2/S-corp W-2 match or tiered formulas only (flat annual stays a Retirement-Planner annual estimate), applied to new paychecks in auto mode (entered/saved amounts are manual and win) and to Planner occurrences with no explicit employer amount via the `employerMatchFormulas` arg of `generateProjectedPaychecks`. The engine fills only the gap `max(0, estimate − recorded/scheduled employer)`. Why: one formula drives paychecks, Planner and retirement room without double counting.
- Planner FSA: `projectFsa` adds only effective-dated defaults not explicitly classified as included in stream/override notes (`[paycheckmd-fsa:{...}]`, via dedicated fields); occurrence edits strip only automatic additions. Shared generators feed Planner, Dashboard and Tax Overview, conversion preserves breakdown within the pre-tax total, and daily `applyFsa` is parity-tested. Why: no dollar-amount guessing, duplicate subtraction or historical rewrites.
- Company `updateCompany` rejects failed/zero-row saves and awaits reload; settings drafts clear only after it resolves. Why: persistence errors must not report success or lose drafts.
- Planner employer overrides use `plannerEmployerMode`/`plannerEmployerNotes` in existing notes metadata: manual zero wins; unmarked legacy zero remains automatic. `buildOccurrenceLedgerFields` excludes `employerMatchEstimated` amounts unless explicitly confirmed at conversion. Why: preserve user intent without inventing actual contributions or changing historical rows.
- Saving an actual paycheck with a formula estimate needs explicit acceptance (save label + pay-statement reminder), stored as manual provenance; saved paychecks hydrate in manual mode. Why: estimates are not deposits and formula edits must not change history.
- Settings is a five-group landing (`?group=`, `settingsGroupForParams`); `?company`/`?section` links land in Companies; Link Review lives under Help. Why: deep links must still reveal their editor.
- Confirming a Planner match goes through `buildConfirmMatchPatch`: financial enrichment only when `isImportedOnlyIncomeRow` proves an unedited raw import (import origin + linked bank row + import note + deposit, no payroll detail, gross equal to deposit); otherwise lineage and empty identity only. Why: uncertain provenance must never overwrite recorded payroll.
- Investment taxable income comes only from `computeInvestmentPosition`: it owns explicitly capital Personal Income rows; generic losses stay ordinary and flagged; duplicates count once only when proven; no-basis sales count $0, flagged; personal dividends/interest join only NIIT. Why: one figure, records untouched.
- `useTaxEstimate` scopes dated records via `isInTaxYear` in `scopedTaxData`; unfiltered sets only for matching.
- Dashboard Business Profit scopes `computeBusinessSummary` by `taxYear`/`asOf`; Reports/PDF/CSV only via `src/lib/reports*.ts` builders (`reconciliation` is disclosure only). Why: no page-local math.
- Business expense totals read amounts only through `applySameYearRefunds` (src/lib/signedExpense.ts): a negative expense is a refund of its own business/category/year; refunds that do not fit are held at $0 and flagged. Why: `Math.abs` turned refunds into expenses; stored signs are never rewritten.
- `buildReportsTaxSummary` takes gross liabilities and credits withholding once (state capped at state tax); recorded estimated payments come only from `buildRecordedEstimatedPayments` and never include withholding. Why: engine state tax is already net of withholding.
- Reports owner-level standalone retirement comes from `buildReportsRetirement().standaloneEmployee` and is never added to the owner-level total. Why: recorded is not an established deduction.
