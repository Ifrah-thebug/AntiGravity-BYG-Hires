-- Portfolio visibility: signed-in BYG clients see approved talent portfolios;
-- "public to anyone" becomes opt-in by the talent (off by default).
-- Access itself is enforced by the backend (/api/portfolio-access/view).

-- 1) New talent profiles start with the public portfolio link OFF.
ALTER TABLE public.profiles
  ALTER COLUMN portfolio_public_enabled SET DEFAULT false;

-- 2) Existing talent: switch everyone to OFF.
--    The old default was ON, so we cannot tell who turned it on deliberately.
--    Talent can switch it back on in Portal → "Share your work".
--    Skip this statement if you prefer to keep existing talent public.
UPDATE public.profiles
SET portfolio_public_enabled = false
WHERE portfolio_public_enabled = true;

COMMENT ON COLUMN public.profiles.portfolio_public_enabled IS
  'When true, anyone with the portfolio URL can view it. When false, only the talent, BYG admins, activated hiring clients and holders of the private share link can.';
