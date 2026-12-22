-- Interview rounds (up to 3 per client + talent) and talent reminder tracking.
--
-- Run once in the Supabase SQL editor. Safe to re-run.
-- Needed before a client can book a 2nd/3rd interview with the same talent, and before
-- interview reminder emails are sent. Round-1 bookings keep working before it is run.

-- 1. Which interview this booking is for the client + talent pair (1, 2 or 3).
ALTER TABLE public.intro_bookings
  ADD COLUMN IF NOT EXISTS round smallint NOT NULL DEFAULT 1;

ALTER TABLE public.intro_bookings
  DROP CONSTRAINT IF EXISTS intro_bookings_round_check;
ALTER TABLE public.intro_bookings
  ADD CONSTRAINT intro_bookings_round_check CHECK (round BETWEEN 1 AND 3);

-- 2. One active booking per client + talent + round (was: one per client + talent ever).
DROP INDEX IF EXISTS public.idx_intro_bookings_client_talent_active;
CREATE UNIQUE INDEX IF NOT EXISTS idx_intro_bookings_client_talent_round_active
  ON public.intro_bookings (talent_id, client_email, round)
  WHERE (
    client_email IS NOT NULL
    AND client_email <> ''
    AND status IN ('pending', 'confirmed', 'accepted')
  );

-- 3. Talent reminder ladder: last stage sent (0 none, 1 = 24h, 2 = 12h, 3 = 6h, 4 = 1h, 5 = 15m).
--    Reset to 0 when an interview is rescheduled.
ALTER TABLE public.intro_bookings
  ADD COLUMN IF NOT EXISTS reminder_stage smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reminder_sent_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_intro_bookings_reminder_due
  ON public.intro_bookings (start_at)
  WHERE status IN ('pending', 'confirmed', 'accepted') AND reminder_stage < 5;
