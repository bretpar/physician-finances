ALTER TABLE public.tax_settings
  ADD COLUMN IF NOT EXISTS capital_loss_carryforward_short numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS capital_loss_carryforward_long numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS capital_loss_carryforward_year integer;