-- Auto intro slots: talents only connect Cal.com; clients see up to 3 times per day
-- computed live from HR ∩ talent availability. Talents can have several intros per day
-- (limit set by INTRO_MAX_PER_DAY in the backend env, default 4).
--
-- Run once in the Supabase SQL editor. Safe to re-run.
-- The app keeps working before this is run, but a talent stays limited to 1 intro per day
-- until step 1 is applied.

-- 1. Allow more than one booked intro per talent per day.
DROP INDEX IF EXISTS public.idx_talent_intro_slots_one_booked_per_day;

-- Each talent still can't be booked twice at the same time:
-- idx_talent_intro_slots_talent_start (talent_id, start_at) stays in place.

-- 2. Talent's scheduling timezone (filled from Cal.com on connect, or the talent's browser).
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS scheduling_timezone text;

-- Backfill from the timezone talents used when they last published slots.
UPDATE public.profiles p
SET scheduling_timezone = s.timezone
FROM (
  SELECT DISTINCT ON (talent_id) talent_id, timezone
  FROM public.talent_intro_slots
  WHERE timezone IS NOT NULL
  ORDER BY talent_id, updated_at DESC
) s
WHERE p.id = s.talent_id
  AND p.scheduling_timezone IS NULL;

-- 3. Retire old published-but-unbooked slots (no longer used). Booked intros are untouched.
UPDATE public.talent_intro_slots
SET status = 'cancelled',
    held_until = NULL,
    held_by_email = NULL,
    updated_at = now()
WHERE status IN ('open', 'held', 'expired');
