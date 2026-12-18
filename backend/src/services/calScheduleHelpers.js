/**
 * Shared Cal.com slot + booking helpers for intro MVP.
 */
const CAL_API_VERSION = process.env.CAL_API_VERSION || '2024-06-14';
const CAL_SLOTS_API_VERSION = process.env.CAL_SLOTS_API_VERSION || '2024-06-14';
const CAL_DYNAMIC_SLOTS_API_VERSION = process.env.CAL_DYNAMIC_SLOTS_API_VERSION || '2024-09-04';
const CAL_API_BASE = (process.env.CAL_API_BASE || 'https://api.cal.com').replace(/\/+$/, '');
const DEFAULT_BOOKING_TIMEZONE = process.env.CAL_BOOKING_TIMEZONE || 'Asia/Karachi';

function getCalApiKey() {
  return process.env.CAL_API_KEY;
}

function formatCalApiError(data, fallback = 'Cal.com API error') {
  if (!data) return fallback;
  const err = data.error ?? data;
  if (typeof err === 'string') return err;
  if (typeof err?.message === 'string') return err.message;
  try {
    return JSON.stringify(err?.details || err);
  } catch {
    return fallback;
  }
}

function calApiHeaders(accessToken, apiVersion = CAL_API_VERSION) {
  const headers = {
    'cal-api-version': apiVersion,
    'Content-Type': 'application/json',
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return headers;
}

async function calFetch(path, { method = 'GET', body, accessToken, apiVersion } = {}) {
  const url = `${CAL_API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
  const resp = await fetch(url, {
    method,
    headers: calApiHeaders(accessToken, apiVersion ?? CAL_API_VERSION),
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(formatCalApiError(data, `Cal.com API error (${resp.status})`));
  }
  return data;
}

function flattenCalSlotsResponse(payload) {
  const slotsByDate = payload?.data?.slots ?? payload?.slots;
  if (!slotsByDate || typeof slotsByDate !== 'object') return [];

  const flat = [];
  for (const [date, entries] of Object.entries(slotsByDate)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      let start = null;
      if (typeof entry === 'string') {
        start = entry.includes('T') ? entry : `${date}T${entry}`;
      } else if (entry && typeof entry === 'object') {
        start = entry.time || entry.start;
      }
      if (!start) continue;
      const iso = new Date(start).toISOString();
      if (!Number.isNaN(new Date(iso).getTime())) flat.push({ start: iso });
    }
  }
  return flat.sort((a, b) => new Date(a.start) - new Date(b.start));
}

function normalizeEventSlug(raw) {
  let slug = String(raw || '30min').trim().toLowerCase();
  slug = slug.split('?')[0].split('/')[0];
  if (!slug || slug === 'dynamic' || slug.startsWith('dynamic')) slug = '30min';
  return slug;
}

async function resolveEventTypeId(username, slug) {
  const data = await calFetch(
    `/v2/event-types?username=${encodeURIComponent(username)}`,
    { accessToken: getCalApiKey(), apiVersion: CAL_SLOTS_API_VERSION }
  );
  const list = data?.data ?? [];
  const match = list.find((e) => String(e.slug || '').toLowerCase() === slug.toLowerCase());
  return match?.id ?? null;
}

async function fetchSlotsForUser({ username, eventTypeId, startDate, endDate, timeZone }) {
  const params = new URLSearchParams({
    eventTypeId: String(eventTypeId),
    startTime: `${startDate}T00:00:00Z`,
    endTime: `${endDate}T23:59:59Z`,
    timeZone,
  });
  const data = await calFetch(`/v2/slots/available?${params.toString()}`, {
    accessToken: getCalApiKey(),
    apiVersion: CAL_SLOTS_API_VERSION,
  });
  return flattenCalSlotsResponse(data);
}

/** GET /v2/slots (2024-09-04) returns { data: { "YYYY-MM-DD": [{ start }] } }. */
function flattenSlotsByDate(payload) {
  const byDate = payload?.data?.slots ?? payload?.data ?? payload?.slots;
  if (!byDate || typeof byDate !== 'object' || Array.isArray(byDate)) return [];
  const flat = [];
  for (const entries of Object.values(byDate)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const raw = typeof entry === 'string' ? entry : entry?.start || entry?.time;
      if (!raw) continue;
      const t = new Date(raw).getTime();
      if (!Number.isNaN(t)) flat.push({ start: new Date(t).toISOString() });
    }
  }
  return flat.sort((a, b) => new Date(a.start) - new Date(b.start));
}

/**
 * Times when ALL usernames are free (Cal dynamic group availability).
 * Needs no event type on the talent's own Cal account — only a connected calendar.
 */
async function fetchDynamicGroupSlots({ usernames, startDate, endDate, timeZone, duration = 30 }) {
  const params = new URLSearchParams({
    usernames: usernames.join(','),
    // Cal rejects a usernames query without this field (verified live); empty = users not in a
    // Cal organization. Set CAL_ORGANIZATION_SLUG if HR/talents ever move into a Cal org.
    organizationSlug: String(process.env.CAL_ORGANIZATION_SLUG || ''),
    start: startDate,
    end: endDate,
    timeZone,
    duration: String(duration),
  });
  // Public endpoint: no API key needed (and an expired key would make it fail).
  const data = await calFetch(`/v2/slots?${params.toString()}`, {
    apiVersion: CAL_DYNAMIC_SLOTS_API_VERSION,
  });
  return flattenSlotsByDate(data);
}

/**
 * Pick `count` times spread across the day: split the sorted list into equal parts
 * and take the middle of each part. Deterministic, so every visitor sees the same times.
 */
function pickSpreadSlots(daySlots, count = 3) {
  const sorted = [...(daySlots || [])].sort((a, b) => new Date(a.start) - new Date(b.start));
  if (sorted.length <= count) return sorted;
  const picked = [];
  for (let i = 0; i < count; i += 1) {
    const idx = Math.floor(((i + 0.5) * sorted.length) / count);
    picked.push(sorted[Math.min(idx, sorted.length - 1)]);
  }
  return picked;
}

function normalizeSlotInstant(iso) {
  return new Date(iso).toISOString();
}

function intersectSlotLists(slotsA, slotsB) {
  const setB = new Set(slotsB.map((s) => normalizeSlotInstant(s.start)));
  return slotsA.filter((s) => setB.has(normalizeSlotInstant(s.start)));
}

function resolveIanaTimezone(raw, fallback = DEFAULT_BOOKING_TIMEZONE) {
  const tz = String(raw || '').trim();
  if (!tz || tz.length > 64) return fallback;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return fallback;
  }
}

function dateKeyInTimezone(isoString, timeZone = DEFAULT_BOOKING_TIMEZONE) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(isoString));
}

function groupSlotsByDay(slots, timeZone = DEFAULT_BOOKING_TIMEZONE) {
  const byDay = new Map();
  for (const slot of slots) {
    const day = dateKeyInTimezone(slot.start, timeZone);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(slot);
  }
  return byDay;
}

async function fetchAvailabilitySets({
  hrUsername,
  talentUsername,
  daysAhead = 15,
  talentTimeZone,
}) {
  const eventSlug = normalizeEventSlug(process.env.CAL_EVENT_SLUG);
  const hrTimeZone = DEFAULT_BOOKING_TIMEZONE;
  const talentTz = resolveIanaTimezone(talentTimeZone, DEFAULT_BOOKING_TIMEZONE);
  const start = new Date();
  const end = new Date(start.getTime() + daysAhead * 24 * 60 * 60 * 1000);
  const startStr = start.toISOString().slice(0, 10);
  const endStr = end.toISOString().slice(0, 10);

  const hrEventTypeId = await resolveEventTypeId(hrUsername, eventSlug);
  if (!hrEventTypeId) {
    throw new Error(`HR Cal account "${hrUsername}" has no event type "${eventSlug}".`);
  }

  // HR side: HR's real intro event type (respects its notice period, buffers and limits).
  const hrSlotsPromise = fetchSlotsForUser({
    username: hrUsername,
    eventTypeId: hrEventTypeId,
    startDate: startStr,
    endDate: endStr,
    timeZone: hrTimeZone,
  });
  // Mark handled now; awaited (and rethrown) below. Avoids an unhandled rejection crash
  // if the talent-side request throws first.
  hrSlotsPromise.catch(() => {});

  // Talent side: Cal dynamic-group availability for HR + talent together. This reads the
  // talent's connected calendar + working hours and needs no event type on their account.
  // Never fall back to HR's event type here — that would silently ignore the talent's calendar.
  let talentSlots;
  try {
    talentSlots = await fetchDynamicGroupSlots({
      usernames: [hrUsername, talentUsername],
      startDate: startStr,
      endDate: endStr,
      timeZone: talentTz,
    });
  } catch (dynamicErr) {
    const talentEventTypeId = await resolveEventTypeId(talentUsername, eventSlug).catch(() => null);
    if (!talentEventTypeId) {
      throw new Error(
        `Could not read Cal.com availability for "${talentUsername}": ${dynamicErr?.message || dynamicErr}`
      );
    }
    console.warn('[cal] dynamic slots failed, using talent event type:', dynamicErr?.message || dynamicErr);
    talentSlots = await fetchSlotsForUser({
      username: talentUsername,
      eventTypeId: talentEventTypeId,
      startDate: startStr,
      endDate: endStr,
      timeZone: talentTz,
    });
  }
  const hrSlots = await hrSlotsPromise;

  const mutual = intersectSlotLists(hrSlots, talentSlots);
  const hrSet = new Set(hrSlots.map((s) => normalizeSlotInstant(s.start)));
  const talentSet = new Set(talentSlots.map((s) => normalizeSlotInstant(s.start)));
  const mutualSet = new Set(mutual.map((s) => normalizeSlotInstant(s.start)));

  return {
    hrSlots,
    talentSlots,
    mutual,
    hrSet,
    talentSet,
    mutualSet,
    eventSlug,
    hrTimeZone,
    talentTimeZone: talentTz,
    /** @deprecated use talentTimeZone */
    timeZone: talentTz,
  };
}

function isInstantBookable(iso, hrSet, talentSet, mutualSet) {
  const key = normalizeSlotInstant(iso);
  return mutualSet.has(key) && hrSet.has(key) && talentSet.has(key);
}

async function createCalIntroBooking({
  talentId,
  slotId,
  hrUsername,
  talentUsername,
  talentEmail,
  talentName,
  startIso,
  name,
  email,
  title,
}) {
  const eventSlug = normalizeEventSlug(process.env.CAL_EVENT_SLUG);
  const bookingTitle = String(title || process.env.CAL_BOOKING_TITLE || 'Intro Interview').trim();
  const dynamicUsername = `${hrUsername}+${talentUsername}`;
  const clientEmail = String(email).trim().toLowerCase();
  const talentEmailNorm = String(talentEmail || '').trim().toLowerCase();

  const hrEventTypeId = await resolveEventTypeId(hrUsername, eventSlug);
  if (!hrEventTypeId) {
    throw new Error(`HR event "${eventSlug}" not found on Cal account ${hrUsername}`);
  }

  // Cal sends calendar mail to: attendee (client), organizer/host (HR), and guests[].
  // Dynamic hr+talent username does not always email the talent co-host — add explicitly.
  const guests = [];
  if (talentEmailNorm && talentEmailNorm !== clientEmail) {
    guests.push(talentEmailNorm);
  }

  const bookingBody = {
    start: startIso,
    eventTypeId: hrEventTypeId,
    username: dynamicUsername,
    attendee: {
      name: String(name).trim(),
      email: clientEmail,
      timeZone: DEFAULT_BOOKING_TIMEZONE,
      language: 'en',
    },
    bookingFieldsResponses: { title: bookingTitle },
    metadata: {
      talentId: String(talentId),
      slotId: String(slotId),
      talentUsername: String(talentUsername),
      talentEmail: talentEmailNorm || null,
      talentName: talentName || null,
    },
  };

  if (guests.length) {
    bookingBody.guests = guests;
  }

  const created = await calFetch('/v2/bookings', {
    method: 'POST',
    body: bookingBody,
    accessToken: getCalApiKey(),
    apiVersion: '2024-08-13',
  });

  const booking = created?.data ?? created;
  return {
    uid: booking?.uid,
    title: booking?.title || bookingTitle,
    start: booking?.start,
    end: booking?.end,
    meetingUrl: extractMeetingUrl(booking),
    status: booking?.status,
    raw: booking,
  };
}

/** Pull Meet/Zoom/etc. URL from Cal create/get booking payloads. */
function extractMeetingUrl(booking) {
  if (!booking || typeof booking !== 'object') return null;
  const candidates = [
    booking.meetingUrl,
    booking.videoCallUrl,
    typeof booking.location === 'string' ? booking.location : null,
    booking.location?.link,
    booking.location?.value,
    booking.location?.joinUrl,
    booking.videoCallData?.url,
    booking.videoCallData?.uri,
    booking.conferenceData?.entryPoints?.[0]?.uri,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && /^https?:\/\//i.test(c.trim())) return c.trim();
  }
  const refs = []
    .concat(Array.isArray(booking.references) ? booking.references : [])
    .concat(Array.isArray(booking.apps) ? booking.apps : []);
  for (const r of refs) {
    const u = r?.meetingUrl || r?.url || r?.link || r?.joinUrl;
    if (typeof u === 'string' && /^https?:\/\//i.test(u.trim())) return u.trim();
  }
  return null;
}

/**
 * Google Meet links are often attached a second after create.
 * Poll Cal GET /v2/bookings/:uid a few times so Resend can include Join.
 */
async function waitForCalMeetingUrl(uid, { attempts = 5, delayMs = 1200 } = {}) {
  const id = String(uid || '').trim();
  if (!id || !getCalApiKey()) return null;

  for (let i = 0; i < attempts; i += 1) {
    if (i > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    try {
      const data = await calFetch(`/v2/bookings/${encodeURIComponent(id)}`, {
        accessToken: getCalApiKey(),
        apiVersion: '2024-08-13',
      });
      const booking = data?.data ?? data;
      const url = extractMeetingUrl(booking);
      if (url) return url;
    } catch (err) {
      console.warn('[cal] meetingUrl poll:', err?.message || err);
    }
  }
  return null;
}

/** Bookings API version used for create/get/cancel/reschedule (HR's API key is the organizer). */
const CAL_BOOKINGS_API_VERSION = process.env.CAL_BOOKINGS_API_VERSION || '2024-08-13';

/** Cancel a Cal booking as the organizer. Cal emails everyone. Returns Cal's booking data. */
async function cancelCalBooking(uid, reason) {
  const id = String(uid || '').trim();
  if (!id) throw new Error('Cal booking uid is required.');
  if (!getCalApiKey()) throw new Error('CAL_API_KEY is not set.');
  const data = await calFetch(`/v2/bookings/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    body: { cancellationReason: String(reason || 'Cancelled by BYG Hires').slice(0, 500) },
    accessToken: getCalApiKey(),
    apiVersion: CAL_BOOKINGS_API_VERSION,
  });
  return data?.data ?? data;
}

/**
 * Move a Cal booking to a new start time as the organizer. Cal creates a NEW booking uid
 * (old one is marked rescheduled) and emails everyone. Returns { uid, start, end, meetingUrl, title }.
 */
async function rescheduleCalBooking(uid, startIso, reason) {
  const id = String(uid || '').trim();
  if (!id) throw new Error('Cal booking uid is required.');
  if (!getCalApiKey()) throw new Error('CAL_API_KEY is not set.');
  const body = { start: new Date(startIso).toISOString() };
  if (reason) body.reschedulingReason = String(reason).slice(0, 500);
  const data = await calFetch(`/v2/bookings/${encodeURIComponent(id)}/reschedule`, {
    method: 'POST',
    body,
    accessToken: getCalApiKey(),
    apiVersion: CAL_BOOKINGS_API_VERSION,
  });
  const booking = data?.data ?? data;
  return {
    uid: booking?.uid || null,
    start: booking?.start || booking?.startTime || body.start,
    end: booking?.end || booking?.endTime || null,
    meetingUrl: extractMeetingUrl(booking),
    title: booking?.title || null,
    raw: booking,
  };
}

module.exports = {
  DEFAULT_BOOKING_TIMEZONE,
  resolveIanaTimezone,
  normalizeEventSlug,
  dateKeyInTimezone,
  groupSlotsByDay,
  pickSpreadSlots,
  fetchDynamicGroupSlots,
  fetchAvailabilitySets,
  isInstantBookable,
  normalizeSlotInstant,
  createCalIntroBooking,
  extractMeetingUrl,
  waitForCalMeetingUrl,
  getCalApiKey,
  cancelCalBooking,
  rescheduleCalBooking,
};
