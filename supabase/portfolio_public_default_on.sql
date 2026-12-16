-- Portfolio visibility: public by default, and "a client is viewing your portfolio" emails.
-- Run in the Supabase SQL Editor. Access itself is enforced by the backend
-- (/api/portfolio-access/view); a NULL flag is treated as public there too.

-- 1) New talent profiles start with the public portfolio link ON.
ALTER TABLE public.profiles
  ALTER COLUMN portfolio_public_enabled SET DEFAULT true;

-- 2) Existing talent: switch everyone back to ON.
--    Run this only if you ran the old portfolio_public_default_off.sql (which turned
--    everyone off). Otherwise skip it, so talent who chose private stay private.
-- UPDATE public.profiles
-- SET portfolio_public_enabled = true
-- WHERE portfolio_public_enabled = false;

COMMENT ON COLUMN public.profiles.portfolio_public_enabled IS
  'Default true: anyone with the portfolio URL can view it. When false, only the talent, BYG admins, activated hiring clients and holders of the private share link can.';

-- 3) Throttle for "someone is viewing your portfolio" emails:
--    one row per (talent, viewing client); at most one email per 24h.
CREATE TABLE IF NOT EXISTS public.portfolio_view_notifications (
  talent_profile_id UUID NOT NULL,
  viewer_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  last_notified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (talent_profile_id, viewer_user_id)
);

-- Backend-only table (service role); no client access.
ALTER TABLE public.portfolio_view_notifications ENABLE ROW LEVEL SECURITY;
