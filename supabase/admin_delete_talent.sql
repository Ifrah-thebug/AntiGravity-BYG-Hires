-- Lets the backend (service_role) remove a talent profile completely.
-- Run once in the Supabase SQL editor. Changes permissions only, no data.
GRANT SELECT, UPDATE, DELETE ON public.profiles TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.portfolio_view_notifications TO service_role;
