ALTER TABLE public.tax_payments
  ADD COLUMN IF NOT EXISTS jurisdiction text NOT NULL DEFAULT 'unknown';

ALTER TABLE public.tax_payments
  ADD CONSTRAINT tax_payments_jurisdiction_check
  CHECK (jurisdiction IN ('federal', 'state', 'unknown'));

COMMENT ON COLUMN public.tax_payments.jurisdiction IS
  'Who the estimated payment was made to: federal, state or unknown. Existing rows stay unknown until the user classifies them; unknown is never counted as federal.';