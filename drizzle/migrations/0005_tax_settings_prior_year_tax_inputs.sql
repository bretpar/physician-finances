ALTER TABLE public.tax_settings
  ADD COLUMN IF NOT EXISTS prior_year_tax_inputs jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.tax_settings.prior_year_tax_inputs IS
  'Per tax year: {"<taxYear>": {"priorYearTax": number|null, "priorYearAgi": number|null, "basis": "final"|"estimated"}}. Prior-year figures used for the estimated-tax safe-harbor test of <taxYear>. last_year_tax is preserved as the legacy single value.';