/**
 * Super-admin: intro + screening calls (intro_bookings) — list, cancel, reschedule.
 *
 * Cancel / reschedule go through Cal.com as the organizer (HR API key), so Cal emails the
 * client, talent and HR. Our DB is then updated straight away; the Cal webhook that follows
 * is a no-op for these (see introWebhookService).
 */
const express = require('express');
const { requireAdmin, supabaseAdmin } = require('../middleware/requireAdmin');
const introSlots = require('../services/introSlotsService');
const calSchedule = require('../services/calScheduleHelpers');
const introCalSync = require('../services/introCalSync');

const router = express.Router();
router.use(requireAdmin);

const ACTIVE = new Set(['pending', 'confirmed', 'accepted']);
const LIST_LIMIT = 500;

function isActive(row) {
  return ACTIVE.has(String(row?.status || '').toLowerCase());
}

function isFuture(row) {
  const t = new Date(row?.start_at || 0).getTime();
  return Number.isFinite(t) && t > Date.now();
}

function callKind(row) {
  return /screen/i.test(String(row?.title || '')) ? 'screening' : 'intro';
}

function mapRow(row, talentById) {
  const talent = talentById.get(row.talent_id) || null;
  const active = isActive(row);
  const future = isFuture(row);
  return {
    id: row.id,
    kind: callKind(row),
    title: row.title || 'Intro call',
    round: Number(row.round) || 1,
    talentId: row.talent_id,
    talentName: talent?.name || null,
    talentJobTitle: talent?.job_title || null,
    talentCalConnected: Boolean(talent?.cal_username),
    clientName: row.guest_name || null,
    clientEmail: row.client_email || row.guest_email || null,
    company: row.company || null,
    startAt: row.start_at,
    endAt: row.end_at,
    meetingUrl: row.meeting_url || null,
    status: row.status || 'confirmed',
    calUid: row.cal_uid || null,
    createdAt: row.created_at,
    canManage: active && future && Boolean(row.cal_uid),
  };
}

async function fetchTalents(ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const { data, error } = await supabaseAdmin
    .from('profiles')
    .select('id, name, job_title, cal_username')
    .in('id', unique);
  if (error) throw error;
  return new Map((data || []).map((p) => [p.id, p]));
}

async function loadBookingOr404(req, res) {
  const id = String(req.params.id || '').trim();
  if (!id) {
    res.status(400).json({ error: 'Booking id is required.' });
    return null;
  }
  const row = await introSlots.getBookingById(id);
  if (!row) {
    res.status(404).json({ error: 'Call not found.' });
    return null;
  }
  return row;
}

function sendError(res, err, fallback) {
  const status = Number(err?.status) || 500;
  return res.status(status).json({ error: err?.message || fallback, code: err?.code || null });
}

function requireDb(res) {
  if (supabaseAdmin) return true;
  res.status(503).json({ error: 'Server database is not configured.' });
  return false;
}

/** GET /api/admin/intros — all intro + screening calls (newest first) with stats. */
router.get('/', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { data, error } = await supabaseAdmin
      .from('intro_bookings')
      .select('*')
      .order('start_at', { ascending: false })
      .limit(LIST_LIMIT);
    if (error) throw error;

    const rows = data || [];
    const talentById = await fetchTalents(rows.map((r) => r.talent_id));
    const calls = rows.map((r) => mapRow(r, talentById));

    const todayKey = introSlots.dateKeyInTimezone(new Date().toISOString());
    const stats = {
      total: calls.length,
      upcoming: calls.filter(
        (c) => ACTIVE.has(String(c.status).toLowerCase()) && isFuture({ start_at: c.startAt })
      ).length,
      today: calls.filter(
        (c) =>
          ACTIVE.has(String(c.status).toLowerCase()) &&
          c.startAt &&
          introSlots.dateKeyInTimezone(c.startAt) === todayKey
      ).length,
      cancelled: calls.filter((c) => !ACTIVE.has(String(c.status).toLowerCase())).length,
    };

    return res.json({
      calls,
      stats,
      timezone: introSlots.DISPLAY_TZ,
      maxPerDay: introSlots.INTRO_MAX_PER_DAY,
    });
  } catch (err) {
    console.error('[admin/intros list]', err?.message || err);
    return res.status(500).json({ error: err?.message || 'Could not load calls.' });
  }
});

/** GET /api/admin/intros/:id/slots — every time HR and the talent are both free (for reschedule). */
router.get('/:id/slots', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const row = await loadBookingOr404(req, res);
    if (!row) return;

    const ctx = await introSlots.resolveTalentContext(row.talent_id);
    if (!ctx?.calUsername) {
      return res.status(400).json({
        error: 'This talent has no Cal.com calendar connected, so free times cannot be checked.',
        code: 'TALENT_CAL_NOT_CONNECTED',
      });
    }

    const talentTz = await introSlots.getTalentSchedulingTimezone(ctx.talentKey);
    const availability = await calSchedule.fetchAvailabilitySets({
      hrUsername: String(process.env.CAL_USERNAME || '').trim().toLowerCase(),
      talentUsername: ctx.calUsername,
      daysAhead: introSlots.INTRO_PUBLISH_DAYS,
      talentTimeZone: talentTz,
    });

    // Booked times for this talent, not counting the call being moved.
    const ownSlotId = row.slot_id || null;
    const booked = (await introSlots.listSlotsForTalent(ctx.talentKey, { statuses: ['booked'] }))
      .filter((s) => s.id !== ownSlotId);
    const bookedStarts = new Set(booked.map((s) => introSlots.normalizeInstant(s.start)));
    const counts = new Map();
    for (const s of booked) counts.set(s.dayKey, (counts.get(s.dayKey) || 0) + 1);

    const now = Date.now();
    const currentStart = row.start_at ? introSlots.normalizeInstant(row.start_at) : null;
    const free = availability.mutual.filter((s) => {
      const key = introSlots.normalizeInstant(s.start);
      return new Date(key).getTime() > now && !bookedStarts.has(key) && key !== currentStart;
    });

    const byDay = calSchedule.groupSlotsByDay(free, availability.talentTimeZone);
    const days = [...byDay.keys()].sort().map((dayKey) => {
      const bookedCount = counts.get(dayKey) || 0;
      return {
        dayKey,
        bookedCount,
        full: bookedCount >= introSlots.INTRO_MAX_PER_DAY,
        slots: byDay.get(dayKey).map((s) => {
          const start = introSlots.normalizeInstant(s.start);
          return { start, end: introSlots.slotEndFromStart(start) };
        }),
      };
    });

    return res.json({
      days,
      talentTimeZone: availability.talentTimeZone,
      maxPerDay: introSlots.INTRO_MAX_PER_DAY,
      currentStart,
    });
  } catch (err) {
    console.error('[admin/intros slots]', err?.message || err);
    return sendError(res, err, 'Could not load free times from Cal.com.');
  }
});

/** POST /api/admin/intros/:id/cancel  { reason? } */
router.post('/:id/cancel', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const row = await loadBookingOr404(req, res);
    if (!row) return;
    if (!isActive(row)) {
      return res.status(409).json({ error: 'This call is already cancelled.', code: 'ALREADY_CANCELLED' });
    }

    const reason = String(req.body?.reason || '').trim() || 'Cancelled by BYG Hires';
    let calNote = null;

    if (row.cal_uid) {
      try {
        await calSchedule.cancelCalBooking(row.cal_uid, reason);
      } catch (calErr) {
        // Already cancelled / gone in Cal → still free the time on our side.
        const cal = introCalSync.mapCalBooking(await introCalSync.fetchCalBookingByUid(row.cal_uid));
        if (!(cal.gone || cal.inactive)) {
          console.error('[admin/intros cancel] Cal:', calErr?.message || calErr);
          return res.status(502).json({
            error: `Cal.com could not cancel this call: ${calErr?.message || 'unknown error'}. Nothing was changed.`,
            code: 'CAL_CANCEL_FAILED',
          });
        }
        calNote = 'Already cancelled in Cal.com.';
      }
    } else {
      calNote = 'No Cal.com booking linked — only our records were updated.';
    }

    await introSlots.cancelBookingAndReopenSlot(row);
    console.log(`[admin/intros] cancelled booking ${row.id} by admin ${req.adminUser?.id || '?'}`);

    const fresh = await introSlots.getBookingById(row.id);
    const talentById = await fetchTalents([row.talent_id]);
    return res.json({ ok: true, call: mapRow(fresh || { ...row, status: 'cancelled' }, talentById), note: calNote });
  } catch (err) {
    console.error('[admin/intros cancel]', err?.message || err);
    return sendError(res, err, 'Could not cancel the call.');
  }
});

/** POST /api/admin/intros/:id/reschedule  { start, reason?, allowOverLimit? } */
router.post('/:id/reschedule', async (req, res) => {
  if (!requireDb(res)) return;
  let reservedId = null;
  try {
    const row = await loadBookingOr404(req, res);
    if (!row) return;
    if (!isActive(row)) {
      return res.status(409).json({ error: 'Cancelled calls cannot be rescheduled.', code: 'NOT_ACTIVE' });
    }
    if (!row.cal_uid) {
      return res.status(409).json({ error: 'This call has no Cal.com booking to move.', code: 'NO_CAL_BOOKING' });
    }

    const startRaw = req.body?.start;
    const t = new Date(startRaw || '').getTime();
    if (!startRaw || Number.isNaN(t)) {
      return res.status(400).json({ error: 'Pick a valid new time.', code: 'INVALID_START' });
    }
    if (t <= Date.now()) {
      return res.status(400).json({ error: 'The new time has already passed.', code: 'INVALID_START' });
    }
    const start = introSlots.normalizeInstant(startRaw);
    if (row.start_at && introSlots.normalizeInstant(row.start_at) === start) {
      return res.status(400).json({ error: 'That is the current time of this call.', code: 'SAME_TIME' });
    }

    const ctx = await introSlots.resolveTalentContext(row.talent_id);
    if (!ctx?.calUsername) {
      return res.status(400).json({
        error: 'This talent has no Cal.com calendar connected.',
        code: 'TALENT_CAL_NOT_CONNECTED',
      });
    }
    const talentTz = await introSlots.getTalentSchedulingTimezone(ctx.talentKey);

    // Daily limit (the call being moved does not count against its new day).
    const dayKey = introSlots.dateKeyInTimezone(start, talentTz);
    const booked = (await introSlots.listSlotsForTalent(ctx.talentKey, { statuses: ['booked'] }))
      .filter((s) => s.id !== row.slot_id);
    const dayCount = booked.filter((s) => s.dayKey === dayKey).length;
    if (dayCount >= introSlots.INTRO_MAX_PER_DAY && req.body?.allowOverLimit !== true) {
      return res.status(409).json({
        error: `This talent already has ${dayCount} calls that day (limit ${introSlots.INTRO_MAX_PER_DAY}).`,
        code: 'DAY_FULL',
      });
    }

    // Live check: HR and talent both free at the new time.
    const { hrSet, talentSet, mutualSet } = await calSchedule.fetchAvailabilitySets({
      hrUsername: String(process.env.CAL_USERNAME || '').trim().toLowerCase(),
      talentUsername: ctx.calUsername,
      daysAhead: introSlots.INTRO_PUBLISH_DAYS,
      talentTimeZone: talentTz,
    });
    if (!calSchedule.isInstantBookable(start, hrSet, talentSet, mutualSet)) {
      return res.status(409).json({
        error: 'HR or the talent is no longer free at that time. Pick another time.',
        code: 'HR_OR_TALENT_BUSY',
      });
    }

    // Hold the new time on our side first so no client can take it meanwhile.
    const reserved = await introSlots.reserveBookedSlot(ctx.talentKey, start, talentTz);
    reservedId = reserved.id;

    let moved;
    try {
      moved = await calSchedule.rescheduleCalBooking(
        row.cal_uid,
        start,
        String(req.body?.reason || '').trim() || 'Rescheduled by BYG Hires'
      );
    } catch (calErr) {
      await introSlots.releaseReservedSlot(reservedId).catch(() => {});
      reservedId = null;
      console.error('[admin/intros reschedule] Cal:', calErr?.message || calErr);
      return res.status(502).json({
        error: `Cal.com could not move this call: ${calErr?.message || 'unknown error'}. Nothing was changed.`,
        code: 'CAL_RESCHEDULE_FAILED',
      });
    }

    let meetingUrl = moved.meetingUrl;
    if (!meetingUrl && moved.uid) {
      meetingUrl = await calSchedule.waitForCalMeetingUrl(moved.uid, { attempts: 3, delayMs: 1000 }).catch(() => null);
    }

    const updated = await introSlots.moveBookingToTime(row, {
      uid: moved.uid || row.cal_uid,
      start: moved.start || start,
      end: moved.end,
      meetingUrl: meetingUrl || row.meeting_url || null,
      timeZone: talentTz,
      reservedSlotId: reservedId,
    });
    reservedId = null;
    console.log(`[admin/intros] rescheduled booking ${row.id} to ${start} by admin ${req.adminUser?.id || '?'}`);

    const talentById = await fetchTalents([row.talent_id]);
    return res.json({ ok: true, call: mapRow(updated || row, talentById) });
  } catch (err) {
    if (reservedId) await introSlots.releaseReservedSlot(reservedId).catch(() => {});
    console.error('[admin/intros reschedule]', err?.message || err);
    return sendError(res, err, 'Could not reschedule the call.');
  }
});

module.exports = router;
