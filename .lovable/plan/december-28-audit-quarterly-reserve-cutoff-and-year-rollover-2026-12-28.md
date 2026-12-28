# December 28 audit: quarterly reserve cutoff and year rollover

## What I confirmed in the code

1. Quarterly tracker reserves
   - The tracker (Dashboard and Tax Overview) hands every saved payment to the quarterly calculation with no payment-date cutoff, so a future-dated estimated payment already reduces available reserves and the recommended payment.
   - Reserves count whenever their date falls in the quarter, whatever the selected view, so Actual Only and Forecast show the same available amount.
   - Reports already does this correctly: reserves stop at the report cutoff and payments stop at `paymentReportCutoff(today)`, while the quarter still comes from the payment's assigned tax year and quarter.

2. Year rollover
   - There is no shared "today". Each page reads the clock when it renders (`getTodayLocalDateString()`, `localToday()`, `new Date()`), and the year context is memoized on the selected year only.
   - An app left open across midnight therefore keeps yesterday's date. A 2027 forecast opened in December stays labelled a future projection on January 1 until something else forces a redraw.

## Changes

### 1. Quarterly reserves and payments
- Add two optional dates to the quarterly calculation: a reserve cutoff and a payment cutoff. When absent, behaviour is exactly as today, so every other caller is unaffected.
  - Reserve cutoff: reserves dated after it are left out of gross and available reserves.
  - Payment cutoff: payments dated after it are neither credited as paid nor drawn from reserves. The quarter is still read from the saved assigned year and quarter.
- The tracker, the Dashboard payment callout and the Dashboard recommendation pass:
  - Actual Only: reserve cutoff = the existing report cutoff (today for the running year, Dec 31 for a finished year).
  - Forecast: reserve cutoff = end of the tax year, so later-dated reserves count.
  - Both views: payment cutoff = `paymentReportCutoff(today)`, the same rule as Reports.
- Reports keeps its own figures; a parity test confirms the tracker's Actual Only quarters add up to the Reports reserve total.

### 2. Shared date that refreshes
- New small shared date store holding today's local date, read by pages through one hook.
- It refreshes at local midnight (timer re-armed each day) and whenever the app returns to the foreground (tab becomes visible, window regains focus, page restored from the back/forward cache). Listeners are notified only when the date actually changes.
- The financial-year store listens to it:
  - a year that has become the current year (2027 on January 1) switches to "follow the current year", so it shows as current;
  - a deliberately selected earlier year (for example 2025) is left exactly as chosen;
  - someone following the current year moves from 2026 to 2027, as the store already intends.
- The year context in the estimate hook and the year hook, the Reports cutoff, and the tracker/callout "now" read the shared date, so their figures recalculate when it changes.

## Verification (tests only, no browser session in the owner's account)
- Reserve fixture: $450 of reserves dated on or before today plus $200 dated later in the quarter. Actual Only shows $450 available, Forecast $650.
- Future payment: not deducted from reserves or the recommendation before its date; deducted from that date on.
- January 1 payment assigned to 2026 Q4: not credited on December 31, credited from January 1, under 2026 Q4 and counted once.
- Simulated midnight (fake timers) and simulated app resume: 2027 forecast becomes the current year; a selected 2025 stays 2025.
- Existing reserve, quarterly and tax-year tests rerun.

The audit fixture files are not saved in this project, so I will rebuild the fixture from the figures above. If the audit's $450/$650 came from different inputs, tell me and I will match them.

## Not included
- No live jobs, record changes, schema changes or publishing.
- No change to tax formulas, closed-quarter targets, safe harbor or the Reports figures.
- Form defaults that read the clock at the moment they open (for example a new entry's date) are already correct and stay as they are.

## Technical details
- `src/lib/quarterRecommendation.ts`: `reserveCutoff?` / `paymentCutoff?` (YYYY-MM-DD) on `QuarterRecommendationInput`; applied to the four saved sums and to the payment list before `getQuarterPaymentsByJurisdiction`.
- `src/components/dashboard/QuarterlyTracker.tsx`, `QuarterlyPaymentCallout.tsx`, `src/pages/Dashboard.tsx`: pass cutoffs from `taxMode`, `reportCutoff` and `paymentReportCutoff`; replace render-time `new Date()` with the shared date.
- New `src/lib/localDateStore.ts` (`useLocalToday`, `refreshLocalToday`, `startLocalDateRefresh`), started once from the app root.
- `src/lib/financialYearStore.ts`: subscribe to the date store, normalise `selected`, notify; `useFinancialYear` memoizes on `[year, today]`.
- `src/hooks/useTaxEstimate.ts`: `buildTaxYearContext({ taxYear, today })`. `src/pages/Reports.tsx`: `today` from the hook.
- New test `src/test/dec28AuditFixes.test.ts(x)`; one rule added to AGENTS.md for the shared date.
