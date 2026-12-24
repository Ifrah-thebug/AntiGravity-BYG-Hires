-- Lower pay during probation. Run after workforce_v4_client_contracts.sql. Safe to run twice.
-- probation_amount is what the talent receives (after the platform fee), like amount.
-- Billing periods that start within probation_months of the start date use it.
ALTER TABLE public.wf_salary_schedules
  ADD COLUMN IF NOT EXISTS probation_amount numeric(12, 2),
  ADD COLUMN IF NOT EXISTS probation_months smallint;

ALTER TABLE public.wf_salary_schedules DROP CONSTRAINT IF EXISTS wf_salary_probation_check;
ALTER TABLE public.wf_salary_schedules ADD CONSTRAINT wf_salary_probation_check CHECK (
  (probation_amount IS NULL AND probation_months IS NULL)
  OR (probation_amount IS NOT NULL AND probation_months IS NOT NULL
      AND probation_amount > 0 AND probation_amount <= amount AND probation_months BETWEEN 1 AND 12)
);

NOTIFY pgrst, 'reload schema';
