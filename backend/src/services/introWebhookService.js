/**
 * Cal.com webhook → intro / screening calls (byg-talent-call bookings made by our server).
 *
 * Bookings are created by our server (POST /api/intro/book, ambassador screens), so
 * BOOKING_CREATED is ignored here. When a call is cancelled or moved inside Cal.com
 * (HR's Cal dashboard, or the Cancel/Reschedule links in the invite email), Cal calls
 * the webhook and we update intro_bookings + talent_intro_slots so the time is freed / moved.
 *
 * Only bookings we already know (matched by Cal booking uid) are touched; anything else is ignored.
 */
const introSlots = require('./introSlotsService');
const calSchedule = require('./calScheduleHelpers');

const ACTIVE = new Set(['pending', 'confirmed', 'accepted']);

function str(v) {
  return String(v == null ? '' : v).trim();
}

/** Every uid in the payload that could point at our stored booking (new and original). */
function candidateUids(payload) {
  const p = payload || {};
  const list = [
    p.rescheduleUid,
    p.fromReschedule,
    p.rescheduledFromUid,
    p.originalRescheduledBooking?.uid,
    p.uid,
    p.bookingUid,
  ].map(str);
  return [...new Set(list.filter(Boolean))];
}

async function findIntroBooking(payload) {
  for (const uid of candidateUids(payload)) {
    const row = await introSlots.getBookingByCalUid(uid);
    if (row) return row;
  }
  return null;
}

function payloadTimes(payload) {
  const start = payload?.startTime || payload?.start || null;
  const end = payload?.endTime || payload?.end || null;
  return { start, end };
}

function payloadMeetingUrl(payload) {
  const fromMeta = str(payload?.metadata?.videoCallUrl);
  if (/^https?:\/\//i.test(fromMeta)) return fromMeta;
  return calSchedule.extractMeetingUrl(payload) || null;
}

async function handleIntroBookingCancelled(payload) {
  // A reschedule marks the old booking cancelled too; the RESCHEDULED event handles that case.
  if (payload?.rescheduled === true || str(payload?.rescheduledToUid)) {
    return { handled: false, reason: 'intro_cancel_is_reschedule' };
  }
  const row = await findIntroBooking(payload);
  if (!row) return { handled: false, reason: 'not_intro_booking' };

  const status = str(row.status).toLowerCase();
  if (!ACTIVE.has(status)) {
    return { handled: true, kind: 'intro', action: 'already_cancelled', bookingId: row.id };
  }
  await introSlots.cancelBookingAndReopenSlot(row);
  return { handled: true, kind: 'intro', action: 'cancelled', bookingId: row.id };
}

async function handleIntroBookingRescheduled(payload) {
  const row = await findIntroBooking(payload);
  if (!row) return { handled: false, reason: 'not_intro_booking' };

  const { start, end } = payloadTimes(payload);
  if (!start || Number.isNaN(new Date(start).getTime())) {
    return { handled: false, reason: 'intro_missing_start', bookingId: row.id };
  }

  const newUid = str(payload?.uid) || row.cal_uid;
  const sameUid = newUid === row.cal_uid;
  const sameStart =
    row.start_at && new Date(row.start_at).getTime() === new Date(start).getTime();
  if (sameUid && sameStart && ACTIVE.has(str(row.status).toLowerCase())) {
    // Already applied (e.g. admin rescheduled from our site, then Cal sent this webhook).
    return { handled: true, kind: 'intro', action: 'unchanged', bookingId: row.id };
  }

  await introSlots.moveBookingToTime(row, {
    uid: newUid,
    start,
    end,
    meetingUrl: payloadMeetingUrl(payload) || undefined,
  });
  return { handled: true, kind: 'intro', action: 'rescheduled', bookingId: row.id };
}

module.exports = {
  candidateUids,
  handleIntroBookingCancelled,
  handleIntroBookingRescheduled,
};
