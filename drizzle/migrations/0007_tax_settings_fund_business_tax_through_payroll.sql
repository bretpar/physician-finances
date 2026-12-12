ALTER TABLE public.tax_settings
  ADD COLUMN IF NOT EXISTS fund_business_tax_through_payroll boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.tax_settings.fund_business_tax_through_payroll IS
  'Explicit user election: fund federal business tax (income tax share + self-employment tax) through W-2 payroll withholding instead of business reserves. Default false.';