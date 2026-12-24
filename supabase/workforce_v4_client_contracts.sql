-- BYG Workforce v4 — client's own company contract next to the BYG contract.
-- Run AFTER workforce_v3_production.sql. Safe to re-run. Only adds; existing contracts are untouched.

-- 1. A contract is either the BYG agreement or the client's own document.
ALTER TABLE public.wf_contracts
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'byg',
  ADD COLUMN IF NOT EXISTS document jsonb;

ALTER TABLE public.wf_contracts DROP CONSTRAINT IF EXISTS wf_contracts_kind_check;
ALTER TABLE public.wf_contracts ADD CONSTRAINT wf_contracts_kind_check
  CHECK (kind = 'byg' OR (kind = 'client' AND document IS NOT NULL));

-- 2. Which contracts were sent for a hire, and the BYG platform terms the client
--    accepted when no BYG contract is part of it.
ALTER TABLE public.wf_engagements
  ADD COLUMN IF NOT EXISTS contract_mode text NOT NULL DEFAULT 'byg',
  ADD COLUMN IF NOT EXISTS platform_terms jsonb;

ALTER TABLE public.wf_engagements DROP CONSTRAINT IF EXISTS wf_engagements_contract_mode_check;
ALTER TABLE public.wf_engagements ADD CONSTRAINT wf_engagements_contract_mode_check
  CHECK (contract_mode IN ('byg', 'both') OR (contract_mode = 'client' AND platform_terms IS NOT NULL));

-- 3. One reusable company contract per client.
CREATE TABLE IF NOT EXISTS public.wf_client_contract_templates (
  client_id uuid PRIMARY KEY REFERENCES public.clients (id) ON DELETE CASCADE,
  name text NOT NULL,
  file_name text,
  document jsonb NOT NULL,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.wf_client_contract_templates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wf_client_contract_templates FROM anon, authenticated;
GRANT ALL ON public.wf_client_contract_templates TO service_role;

NOTIFY pgrst, 'reload schema';
