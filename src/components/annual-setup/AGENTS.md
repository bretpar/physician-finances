# Annual Financial Setup wizard pages

- Every page reads the staged year from `useStagedSetupYear` (one staging + Planner generator + annual preview). Why: pages 2 and 3 must show the same paychecks.
- Retirement amounts resolve only through `resolveSetupRetirement` (percent follows page 2 gross; plan shares scale); limits and excess come from `buildSetupRetirementSummary` (shared limit from the payroll reconciliation, governmental 457(b) totalled apart). Elections are never capped. Why: employers don't stop contributions; excess must stay visible.
- Accepted contribution suggestions are `draft.deferralAdjustments`, staged as dated changes like benefit changes. Why: earlier paychecks keep the saved election.
- Page 4 edits only `draft.taxProfile` / `draft.forecastIncome`; recorded investment rows and saved Tax Profile are never written. Why: forecast is replaced by recorded income, never added to it.
- Page 5 reads only `buildSetupPlanView` (src/lib/annualSetupSummary.ts) over the staged preview, with tax from `useTaxEstimate({ planOverride })` via `setupTaxFiguresFromEstimate`; approval stays disabled. Why: one set of paychecks on every page; liability is gross and reserve-funded payments count once.
