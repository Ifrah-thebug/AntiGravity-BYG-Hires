/**
 * Talent intro scheduling + client bookings.
 *
 * Talents only connect Cal.com — they do not publish slots. Bookable times are computed live
 * from HR ∩ talent Cal availability; we show up to INTRO_SLOTS_PER_DAY times per day, spread
 * across the day. talent_intro_slots rows are written only when a time is booked
 * (status 'booked'), and power per-day limits, reconcile and Cal sync.
 */
const { createClient } = require('@supabase/supabase-js');
const db = require('./dbService');
const calSchedule = require('./calScheduleHelpers');

const DISPLAY_TZ = process.env.CAL_BOOKING_TIMEZONE || 'Asia/Karachi';
const INTRO_PUBLISH_DAYS = Math.min(30, Math.max(1, parseInt(process.env.INTRO_PUBLISH_DAYS, 10) || 15));
const HOLD_MINUTES = Math.min(30, Math.max(3, parseInt(process.env.INTRO_HOLD_MINUTES, 10) || 8));
const SLOT_DURATION_MS = 30 * 60 * 1000;
/** Max confirmed intros per talent per calendar day (talent's timezone). */
const INTRO_MAX_PER_DAY = Math.min(12, Math.max(1, parseInt(process.env.INTRO_MAX_PER_DAY, 10) || 4));
/** How many times per day clients are offered for a talent. */
const INTRO_SLOTS_PER_DAY = Math.min(12, Math.max(1, parseInt(process.env.INTRO_SLOTS_PER_DAY, 10) || 3));
/** Interviews a client can hold with one talent (client chooses to stop after 1, 2 or 3). */
const MAX_INTERVIEW_ROUNDS = 3;

/** Columns added by supabase/intro_interview_rounds.sql — dropped from writes until it is run. */
const OPTIONAL_BOOKING_COLUMNS = ['round', 'reminder_stage', 'reminder_sent_at'];

function isMissingOptionalColumnError(error) {
  const msg = String(error?.message || '');
  return OPTIONAL_BOOKING_COLUMNS.some((col) => msg.includes(`'${col}'`) || msg.includes(`"${col}"`))
    && /column/i.test(msg);
}

function withoutOptionalColumns(payload) {
  const next = { ...payload };
  for (const col of OPTIONAL_BOOKING_COLUMNS) delete next[col];
  return next;
}

/** Update intro_bookings, retrying without the optional columns if the migration has not run. */
async function updateBookingRow(id, updates) {
  let result = await supabaseAdmin.from('intro_bookings').update(updates).eq('id', id).select().maybeSingle();
  if (result.error && isMissingOptionalColumnError(result.error)) {
    result = await supabaseAdmin
      .from('intro_bookings')
      .update(withoutOptionalColumns(updates))
      .eq('id', id)
      .select()
      .maybeSingle();
  }
  return result;
}

let roundsEnabledCache = false;

/** True once supabase/intro_interview_rounds.sql has been run (round column exists). */
async function interviewRoundsEnabled() {
  if (roundsEnabledCache) return true;
  if (!supabaseAdmin) return true; // local JSON store has no schema
  const { error } = await supabaseAdmin.from('intro_bookings').select('round').limit(1);
  if (!error) roundsEnabledCache = true;
  return roundsEnabledCache;
}

function interviewTitle(round, baseTitle) {
  const base = String(baseTitle || process.env.CAL_BOOKING_TITLE || 'Intro Interview').trim();
  const n = Number(round) || 1;
  return `${base} · Round ${n}`;
}

function isScreeningRow(row) {
  return /screen/i.test(String(row?.title || ''));
}

function introError(message, code, status = 409) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

const supabaseAdmin =
  process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

const ACTIVE_BOOKING_STATUSES = new Set(['pending', 'confirmed', 'accepted']);

function throwIfSupabaseError(error, context) {
  if (error) throw new Error(`${context}: ${error.message || error}`);
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function dateKeyInTimezone(isoString, timeZone = DISPLAY_TZ) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(isoString));
}

function normalizeInstant(iso) {
  return new Date(iso).toISOString();
}

function slotEndFromStart(startIso) {
  return new Date(new Date(startIso).getTime() + SLOT_DURATION_MS).toISOString();
}

function mapSlotRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    talentId: row.talent_id || row.talentId,
    start: row.start_at || row.start,
    end: row.end_at || row.end,
    dayKey: row.day_key || row.dayKey,
    status: row.status,
    heldUntil: row.held_until || row.heldUntil || null,
    heldByEmail: row.held_by_email || row.heldByEmail || null,
  };
}

async function resolveTalentContext(talentId) {
  const tid = String(talentId || '').trim();
  if (!tid) return null;

  if (supabaseAdmin) {
    let { data, error } = await supabaseAdmin
      .from('profiles')
      .select('id, user_id, cal_username, email, name')
      .eq('user_id', tid)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      const byId = await supabaseAdmin
        .from('profiles')
        .select('id, user_id, cal_username, email, name')
        .eq('id', tid)
        .maybeSingle();
      if (byId.error) throw byId.error;
      data = byId.data;
    }
    if (!data) return null;
    return {
      profileId: data.id,
      userId: data.user_id,
      talentKey: data.id,
      calUsername: data.cal_username || null,
      email: data.email || '',
      name: data.name || '',
    };
  }

  const local = await db.getCalConnectionByTalentId(tid);
  return {
    profileId: tid,
    userId: tid,
    talentKey: tid,
    calUsername: local?.username || null,
    email: local?.email || '',
    name: '',
  };
}

async function releaseExpiredHolds(talentKey) {
  const now = new Date().toISOString();
  if (supabaseAdmin) {
    const q = supabaseAdmin
      .from('talent_intro_slots')
      .update({ status: 'open', held_until: null, held_by_email: null, updated_at: now })
      .eq('status', 'held')
      .lt('held_until', now);
    if (talentKey) q.eq('talent_id', talentKey);
    await q;
    return;
  }
  await db.releaseExpiredIntroHolds(talentKey, now);
}

async function listSlotsForTalent(talentKey, { statuses } = {}) {
  await releaseExpiredHolds(talentKey);
  const statusList = statuses || ['open', 'held', 'booked'];

  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin
      .from('talent_intro_slots')
      .select('*')
      .eq('talent_id', talentKey)
      .in('status', statusList)
      .gte('start_at', new Date().toISOString())
      .order('start_at', { ascending: true });
    if (error) throw error;
    return (data || []).map(mapSlotRow);
  }

  return (await db.listIntroSlots(talentKey, { statuses: statusList })).map(mapSlotRow);
}

async function getTalentSchedulingTimezone(talentKey) {
  if (supabaseAdmin) {
    // Preferred: saved on the profile (Cal.com profile timezone or talent's browser).
    // Column is added by supabase/intro_auto_slots.sql — ignore if not migrated yet.
    const prof = await supabaseAdmin
      .from('profiles')
      .select('scheduling_timezone')
      .eq('id', talentKey)
      .maybeSingle();
    if (!prof.error && prof.data?.scheduling_timezone) {
      return calSchedule.resolveIanaTimezone(prof.data.scheduling_timezone, DISPLAY_TZ);
    }
    const { data, error } = await supabaseAdmin
      .from('talent_intro_slots')
      .select('timezone')
      .eq('talent_id', talentKey)
      .not('timezone', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!error && data?.timezone) {
      return calSchedule.resolveIanaTimezone(data.timezone, DISPLAY_TZ);
    }
  }
  return DISPLAY_TZ;
}

// ── LEGACY (published intro slots) — talents no longer publish slots. Kept commented for reference/rollback. ──
// async function replaceOpenPublishedSlots(talentKey, slotStarts, talentTimeZone = DISPLAY_TZ) {
//   const tz = calSchedule.resolveIanaTimezone(talentTimeZone, DISPLAY_TZ);
//   const now = new Date().toISOString();
//   const bookedDays = await getBookedDayKeys(talentKey);
//   const rows = [];
//   const seenDays = new Set();
//
//   for (const start of slotStarts) {
//     const startIso = normalizeInstant(start);
//     const dayKey = dateKeyInTimezone(startIso, tz);
//     if (bookedDays.has(dayKey)) {
//       throw new Error(
//         `You already have a booked intro on ${dayKey}. Only one interview per day is allowed.`
//       );
//     }
//     if (seenDays.has(dayKey)) {
//       throw new Error('Only one slot per day is allowed.');
//     }
//     seenDays.add(dayKey);
//     rows.push({
//       talent_id: talentKey,
//       start_at: startIso,
//       end_at: slotEndFromStart(startIso),
//       day_key: dayKey,
//       timezone: tz,
//       status: 'open',
//       held_until: null,
//       held_by_email: null,
//       updated_at: now,
//     });
//   }
//
//   if (supabaseAdmin) {
//     const startAts = rows.map((r) => r.start_at);
//     if (startAts.length) {
//       const { data: bookedAtStart, error: conflictErr } = await supabaseAdmin
//         .from('talent_intro_slots')
//         .select('id, start_at, day_key')
//         .eq('talent_id', talentKey)
//         .in('start_at', startAts)
//         .eq('status', 'booked');
//       throwIfSupabaseError(conflictErr, 'check booked slot conflicts');
//       if (bookedAtStart?.length) {
//         const dk = bookedAtStart[0].day_key;
//         throw new Error(
//           `You already have a booked intro on ${dk}. Only one interview per day is allowed.`
//         );
//       }
//     }
//
//     const { error: clearErr } = await supabaseAdmin
//       .from('talent_intro_slots')
//       .delete()
//       .eq('talent_id', talentKey)
//       .in('status', ['open', 'held']);
//     throwIfSupabaseError(clearErr, 'clear open talent_intro_slots');
//
//     if (rows.length === 0) return [];
//
//     // Reuse expired/cancelled rows at the same start_at (unique on talent_id + start_at).
//     const { data, error } = await supabaseAdmin
//       .from('talent_intro_slots')
//       .upsert(rows, { onConflict: 'talent_id,start_at' })
//       .select();
//     throwIfSupabaseError(error, 'upsert talent_intro_slots');
//     return (data || []).map(mapSlotRow);
//   }
//
//   const saved = await db.replaceOpenIntroSlots(talentKey, rows);
//   return saved.map(mapSlotRow);
// }
// ── END LEGACY ──

/** Remember the talent's scheduling timezone (Cal.com profile or their browser). Best effort. */
async function saveTalentSchedulingTimezone(talentKey, timeZone) {
  const tz = calSchedule.resolveIanaTimezone(timeZone, '');
  if (!talentKey || !tz || !supabaseAdmin) return false;
  const { error } = await supabaseAdmin
    .from('profiles')
    .update({ scheduling_timezone: tz })
    .eq('id', talentKey);
  if (error) {
    // Column missing until supabase/intro_auto_slots.sql is run — not fatal.
    if (!/scheduling_timezone/i.test(error.message || '')) {
      console.warn('saveTalentSchedulingTimezone:', error.message);
    }
    return false;
  }
  return true;
}

async function getActiveBookingRowForPair(talentKey, clientEmail) {
  const email = normalizeEmail(clientEmail);
  if (!email) return null;

  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin
      .from('intro_bookings')
      .select('*')
      .eq('talent_id', talentKey)
      .or(`client_email.eq.${email},guest_email.eq.${email}`)
      .in('status', Array.from(ACTIVE_BOOKING_STATUSES))
      .gte('start_at', new Date().toISOString())
      .order('start_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  return db.getIntroBookingByClientTalent(talentKey, email);
}

async function getActiveBookingForPair(talentKey, clientEmail) {
  return getActiveBookingRowForPair(talentKey, clientEmail);
}

/** Every active (not cancelled) interview for this client + talent, past and upcoming, oldest first. */
async function listActiveBookingRowsForPair(talentKey, clientEmail) {
  const email = normalizeEmail(clientEmail);
  if (!email) return [];

  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin
      .from('intro_bookings')
      .select('*')
      .eq('talent_id', talentKey)
      .or(`client_email.eq.${email},guest_email.eq.${email}`)
      .in('status', Array.from(ACTIVE_BOOKING_STATUSES))
      .order('start_at', { ascending: true });
    if (error) throw error;
    return (data || []).filter((row) => !isScreeningRow(row));
  }

  return db.listIntroBookingsByClientTalent
    ? db.listIntroBookingsByClientTalent(talentKey, email, Array.from(ACTIVE_BOOKING_STATUSES))
    : [];
}

/**
 * Interview steps for a client + talent: which rounds are done, which is upcoming, and which
 * (if any) the client can book next. Rounds unlock one at a time: the next round can be booked
 * once the previous interview's time has passed. Cancelled interviews free their round.
 */
async function getInterviewProgress(talentKey, clientEmail) {
  return progressFromRows(await listActiveBookingRowsForPair(talentKey, clientEmail));
}

/** Interview steps from one client + talent's active rows, oldest first. */
function progressFromRows(rows) {
  const now = Date.now();
  const usedRounds = new Set();

  const rounds = rows.slice(0, MAX_INTERVIEW_ROUNDS).map((row, index) => {
    let round = Number(row.round) || index + 1;
    // Rows booked before the rounds migration all read round 1 — number them by date instead.
    if (usedRounds.has(round)) round = index + 1;
    usedRounds.add(round);
    const start = row.start_at || row.start;
    return {
      ...formatBookingForClient(row),
      round,
      state: new Date(start).getTime() > now ? 'upcoming' : 'completed',
    };
  });

  const upcoming = rounds.find((r) => r.state === 'upcoming') || null;
  let nextRound = null;
  if (!upcoming && rounds.length < MAX_INTERVIEW_ROUNDS) {
    for (let n = 1; n <= MAX_INTERVIEW_ROUNDS; n += 1) {
      if (!usedRounds.has(n)) {
        nextRound = n;
        break;
      }
    }
  }

  return {
    maxRounds: MAX_INTERVIEW_ROUNDS,
    rounds,
    upcoming,
    completedCount: rounds.filter((r) => r.state === 'completed').length,
    nextRound,
  };
}

/**
 * Interview steps for every talent this client has interviewed or booked (cancelled ones excluded).
 * Talents with an upcoming interview come first (soonest first), then the most recently interviewed.
 */
async function listInterviewProgressForClient(clientEmail) {
  const email = normalizeEmail(clientEmail);
  if (!email || !supabaseAdmin) return [];

  const { data, error } = await supabaseAdmin
    .from('intro_bookings')
    .select('*')
    .or(`client_email.eq.${email},guest_email.eq.${email}`)
    .in('status', Array.from(ACTIVE_BOOKING_STATUSES))
    .order('start_at', { ascending: true });
  throwIfSupabaseError(error, 'list client interviews');

  const byTalent = new Map();
  for (const row of data || []) {
    if (!row.talent_id || isScreeningRow(row)) continue;
    if (!byTalent.has(row.talent_id)) byTalent.set(row.talent_id, []);
    byTalent.get(row.talent_id).push(row);
  }
  if (!byTalent.size) return [];

  const { data: profiles, error: profileErr } = await supabaseAdmin
    .from('profiles')
    .select('id, name')
    .in('id', [...byTalent.keys()]);
  throwIfSupabaseError(profileErr, 'list interviewed talents');
  const names = new Map((profiles || []).map((p) => [p.id, p.name]));

  const time = (r) => new Date(r.start).getTime();
  return [...byTalent.entries()]
    .map(([talentId, rows]) => ({
      talentId,
      talentName: names.get(talentId) || null,
      interviews: progressFromRows(rows),
    }))
    .sort((a, b) => {
      const ua = a.interviews.upcoming;
      const ub = b.interviews.upcoming;
      if (ua && ub) return time(ua) - time(ub);
      if (ua || ub) return ua ? -1 : 1;
      return time(b.interviews.rounds.at(-1)) - time(a.interviews.rounds.at(-1));
    });
}

/** Most recent intro_bookings row for this client + talent (any status). */
async function getLatestBookingRowForPair(talentKey, clientEmail) {
  const email = normalizeEmail(clientEmail);
  if (!email) return null;

  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin
      .from('intro_bookings')
      .select('*')
      .eq('talent_id', talentKey)
      .or(`client_email.eq.${email},guest_email.eq.${email}`)
      .order('start_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  return db.getLatestIntroBookingByClientTalent(talentKey, email);
}

function cancelledIntroNotice() {
  return {
    type: 'cancelled',
    message:
      'Your previous intro with this talent was cancelled. You can choose a new time below.',
  };
}

async function getBookingById(id) {
  if (!id) return null;
  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin
      .from('intro_bookings')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data;
  }
  return db.getIntroBookingById(id);
}

async function listActiveBookingRowsForTalent(talentKey) {
  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin
      .from('intro_bookings')
      .select('*')
      .eq('talent_id', talentKey)
      .in('status', Array.from(ACTIVE_BOOKING_STATUSES))
      .gte('start_at', new Date().toISOString())
      .order('start_at', { ascending: true });
    if (error) throw error;
    return data || [];
  }
  return db.listActiveIntroBookingsForTalent(talentKey);
}

async function reopenSlotById(slotId) {
  const id = String(slotId || '').trim();
  if (!id) return false;
  const now = new Date().toISOString();

  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin
      .from('talent_intro_slots')
      .update({
        status: 'open',
        held_until: null,
        held_by_email: null,
        updated_at: now,
      })
      .eq('id', id)
      .eq('status', 'booked')
      .select('id')
      .maybeSingle();
    throwIfSupabaseError(error, 'reopen talent_intro_slots');
    return Boolean(data?.id);
  }

  return db.reopenIntroSlotById(id, now);
}

async function getLatestBookingRowBySlotId(slotId) {
  const id = String(slotId || '').trim();
  if (!id) return null;

  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin
      .from('intro_bookings')
      .select('*')
      .eq('slot_id', id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    throwIfSupabaseError(error, 'lookup intro_bookings by slot_id');
    return data;
  }

  return db.getLatestIntroBookingBySlotId(id);
}

/**
 * Booked slots must have an active intro_bookings row. Cancelled or missing rows → reopen slot.
 */
async function reconcileBookedSlotsForTalent(talentKey) {
  const results = [];
  const bookedSlots = await listSlotsForTalent(talentKey, { statuses: ['booked'] });

  for (const slot of bookedSlots) {
    try {
      const row = await getLatestBookingRowBySlotId(slot.id);
      const status = String(row?.status || '').toLowerCase();

      if (!row || !ACTIVE_BOOKING_STATUSES.has(status)) {
        const reopened = await reopenSlotById(slot.id);
        if (reopened) {
          results.push({
            action: row ? 'reopened_cancelled_slot' : 'reopened_orphan_slot',
            slotId: slot.id,
            bookingId: row?.id || null,
            dayKey: slot.dayKey,
          });
        }
      }
    } catch (err) {
      console.warn('reconcileBookedSlots slot failed:', slot.id, err?.message || err);
    }
  }

  return results;
}

async function cancelBookingAndReopenSlot(row) {
  const now = new Date().toISOString();
  const bookingId = row.id;
  const slotId = row.slot_id || row.slotId;

  if (supabaseAdmin) {
    const { error: bookingErr } = await supabaseAdmin
      .from('intro_bookings')
      .update({ status: 'cancelled' })
      .eq('id', bookingId);
    throwIfSupabaseError(bookingErr, 'cancel intro_bookings');

    if (slotId) {
      await reopenSlotById(slotId);
    }
  } else {
    await db.cancelIntroBookingAndReopenSlot({ bookingId, slotId, now });
  }

  // LEGACY (published slots): reactivate other talents' expired published slots at this time.
  // const startIso = row.start_at || row.start;
  // const talentKey = row.talent_id || row.talentId;
  // if (startIso && talentKey) {
  //   try {
  //     await reactivatePeerExpiredSlotsAtStart(startIso, talentKey);
  //   } catch (peerErr) {
  //     console.warn('reactivatePeerExpiredSlotsAtStart failed:', peerErr?.message || peerErr);
  //   }
  // }
}

async function updateBookingAndSlotFromCal(row, cal) {
  const now = new Date().toISOString();
  const startIso = normalizeInstant(cal.start);
  const endIso = cal.end ? normalizeInstant(cal.end) : slotEndFromStart(startIso);
  const dayKey = dateKeyInTimezone(startIso);

  if (supabaseAdmin) {
    const prevStart = row.start_at || row.start;
    const moved = !prevStart || normalizeInstant(prevStart) !== startIso;
    const updates = {
      cal_uid: cal.uid || row.cal_uid,
      // Keep our own title ("… · Round N"); Cal may report its event-type name instead.
      title: row.title || cal.title,
      start_at: startIso,
      end_at: endIso,
      meeting_url: cal.meetingUrl || null,
      status: 'confirmed',
    };
    // New time → talent gets the reminder ladder again.
    if (moved) Object.assign(updates, { reminder_stage: 0, reminder_sent_at: null });
    const { error: bookingErr } = await updateBookingRow(row.id, updates);
    throwIfSupabaseError(bookingErr, 'update intro_bookings from Cal');

    const slotId = row.slot_id || row.slotId;
    if (slotId) {
      const { error: slotErr } = await supabaseAdmin
        .from('talent_intro_slots')
        .update({
          start_at: startIso,
          end_at: endIso,
          day_key: dayKey,
          status: 'booked',
          updated_at: now,
        })
        .eq('id', slotId);
      throwIfSupabaseError(slotErr, 'update talent_intro_slots from Cal');
    }
    return;
  }

  await db.updateIntroBookingAndSlotFromCal({
    bookingId: row.id,
    slotId: row.slot_id || row.slotId,
    cal,
    startIso,
    endIso,
    dayKey,
    now,
  });
}

async function getBookedDayKeys(talentKey) {
  const slots = await listSlotsForTalent(talentKey, { statuses: ['booked'] });
  return new Set(slots.map((s) => s.dayKey));
}

// ── LEGACY (published intro slots) — slots are computed live from Cal now. Kept commented for reference/rollback. ──
// /**
//  * Open/held publishes must stay in live HR ∩ talent availability.
//  * Reopened or stale slots where HR is now busy → expired (hidden from talent + clients).
//  */
// async function expireUnbookableOpenSlots(talentKey, { hrSet, talentSet, mutualSet }) {
//   const openSlots = await listSlotsForTalent(talentKey, { statuses: ['open', 'held'] });
//   const toExpire = openSlots.filter(
//     (slot) => !calSchedule.isInstantBookable(slot.start, hrSet, talentSet, mutualSet)
//   );
//   if (!toExpire.length) return [];
//
//   const now = new Date().toISOString();
//   const ids = toExpire.map((s) => s.id);
//
//   if (supabaseAdmin) {
//     const { error } = await supabaseAdmin
//       .from('talent_intro_slots')
//       .update({
//         status: 'expired',
//         held_until: null,
//         held_by_email: null,
//         updated_at: now,
//       })
//       .in('id', ids);
//     throwIfSupabaseError(error, 'expire unbookable talent_intro_slots');
//     return ids;
//   }
//
//   return db.expireIntroSlotsByIds(ids, now);
// }
//
// /** Restore a slot that was auto-expired when HR was busy elsewhere. */
// async function reactivateExpiredSlotById(slotId) {
//   const id = String(slotId || '').trim();
//   if (!id) return false;
//   const now = new Date().toISOString();
//
//   if (supabaseAdmin) {
//     const { data, error } = await supabaseAdmin
//       .from('talent_intro_slots')
//       .update({
//         status: 'open',
//         held_until: null,
//         held_by_email: null,
//         updated_at: now,
//       })
//       .eq('id', id)
//       .eq('status', 'expired')
//       .select('id')
//       .maybeSingle();
//     throwIfSupabaseError(error, 'reactivate expired talent_intro_slots');
//     return Boolean(data?.id);
//   }
//
//   return db.reactivateExpiredIntroSlotById(id, now);
// }
//
// /**
//  * When HR becomes free again, bring back this talent's expired publishes (no republish needed).
//  */
// async function reactivateBookableExpiredSlots(talentKey, { hrSet, talentSet, mutualSet }) {
//   const expiredSlots = await listSlotsForTalent(talentKey, { statuses: ['expired'] });
//   if (!expiredSlots.length) return [];
//
//   const bookedDays = await getBookedDayKeys(talentKey);
//   const liveSlots = await listSlotsForTalent(talentKey, {
//     statuses: ['open', 'held', 'booked'],
//   });
//   const liveDays = new Set(liveSlots.map((s) => s.dayKey));
//   const reactivated = [];
//
//   for (const slot of expiredSlots) {
//     if (bookedDays.has(slot.dayKey) || liveDays.has(slot.dayKey)) continue;
//     if (!calSchedule.isInstantBookable(slot.start, hrSet, talentSet, mutualSet)) continue;
//     const ok = await reactivateExpiredSlotById(slot.id);
//     if (ok) {
//       reactivated.push(slot.id);
//       liveDays.add(slot.dayKey);
//     }
//   }
//
//   return reactivated;
// }
//
// /** Expire slots HR can no longer take; reactivate expired slots HR can take again. */
// async function syncPublishedSlotsWithAvailability(talentKey, availability) {
//   const expired = await expireUnbookableOpenSlots(talentKey, availability);
//   const reactivated = await reactivateBookableExpiredSlots(talentKey, availability);
//   return { expired, reactivated };
// }
//
// /**
//  * When Talent A cancels, auto-restore other talents' expired slots at the same time
//  * (they already published; HR is free again).
//  */
// async function reactivatePeerExpiredSlotsAtStart(startIso, sourceTalentKey) {
//   const startNorm = normalizeInstant(startIso);
//   const sourceKey = String(sourceTalentKey || '').trim();
//   if (!startNorm || !sourceKey) return [];
//
//   const hrUsername = String(process.env.CAL_USERNAME || '').trim().toLowerCase();
//   if (!hrUsername || !calSchedule.getCalApiKey()) return [];
//
//   let peers = [];
//   if (supabaseAdmin) {
//     const { data, error } = await supabaseAdmin
//       .from('talent_intro_slots')
//       .select('id, talent_id, day_key, start_at, timezone')
//       .eq('status', 'expired')
//       .eq('start_at', startNorm)
//       .neq('talent_id', sourceKey);
//     throwIfSupabaseError(error, 'list peer expired talent_intro_slots');
//     peers = data || [];
//   } else {
//     peers = await db.listExpiredIntroSlotsAtStart(startNorm, sourceKey);
//   }
//
//   const results = [];
//   const availabilityCache = new Map();
//
//   for (const row of peers) {
//     try {
//       const talentKey = row.talent_id || row.talentId;
//       const dayKey = row.day_key || row.dayKey;
//       const bookedDays = await getBookedDayKeys(talentKey);
//       if (bookedDays.has(dayKey)) continue;
//
//       const liveSlots = await listSlotsForTalent(talentKey, {
//         statuses: ['open', 'held', 'booked'],
//       });
//       if (liveSlots.some((s) => s.dayKey === dayKey)) continue;
//
//       let availability = availabilityCache.get(talentKey);
//       if (!availability) {
//         const ctx = await resolveTalentContext(talentKey);
//         if (!ctx?.calUsername) continue;
//         const tz = calSchedule.resolveIanaTimezone(
//           row.timezone,
//           await getTalentSchedulingTimezone(talentKey)
//         );
//         availability = await calSchedule.fetchAvailabilitySets({
//           hrUsername,
//           talentUsername: ctx.calUsername,
//           daysAhead: INTRO_PUBLISH_DAYS,
//           talentTimeZone: tz,
//         });
//         availabilityCache.set(talentKey, availability);
//       }
//
//       if (
//         !calSchedule.isInstantBookable(
//           startNorm,
//           availability.hrSet,
//           availability.talentSet,
//           availability.mutualSet
//         )
//       ) {
//         continue;
//       }
//
//       const ok = await reactivateExpiredSlotById(row.id);
//       if (ok) results.push({ slotId: row.id, talentId: talentKey });
//     } catch (err) {
//       console.warn('reactivatePeerExpiredSlotsAtStart row failed:', err?.message || err);
//     }
//   }
//
//   return results;
// }
//
// async function holdSlot(slotId, clientEmail) {
//   const email = normalizeEmail(clientEmail);
//   if (!email) throw new Error('Email is required to reserve a slot.');
//
//   await releaseExpiredHolds();
//
//   const heldUntil = new Date(Date.now() + HOLD_MINUTES * 60 * 1000).toISOString();
//   const now = new Date().toISOString();
//
//   if (supabaseAdmin) {
//     const { data: slot, error: fetchErr } = await supabaseAdmin
//       .from('talent_intro_slots')
//       .select('*')
//       .eq('id', slotId)
//       .maybeSingle();
//     if (fetchErr) throw fetchErr;
//     if (!slot || slot.status !== 'open') {
//       throw new Error('SLOT_UNAVAILABLE');
//     }
//
//     const { data, error } = await supabaseAdmin
//       .from('talent_intro_slots')
//       .update({
//         status: 'held',
//         held_until: heldUntil,
//         held_by_email: email,
//         updated_at: now,
//       })
//       .eq('id', slotId)
//       .eq('status', 'open')
//       .select()
//       .single();
//     if (error) throw error;
//     if (!data) throw new Error('SLOT_UNAVAILABLE');
//     return { slot: mapSlotRow(data), heldUntil, holdMinutes: HOLD_MINUTES };
//   }
//
//   const held = await db.holdIntroSlot(slotId, email, heldUntil);
//   if (!held) throw new Error('SLOT_UNAVAILABLE');
//   return { slot: mapSlotRow(held), heldUntil, holdMinutes: HOLD_MINUTES };
// }
//
// async function markSlotBooked(slotId) {
//   const now = new Date().toISOString();
//   if (supabaseAdmin) {
//     const { data: slot, error: sErr } = await supabaseAdmin
//       .from('talent_intro_slots')
//       .select('*')
//       .eq('id', slotId)
//       .single();
//     if (sErr) throw sErr;
//
//     await supabaseAdmin
//       .from('talent_intro_slots')
//       .update({ status: 'booked', held_until: null, held_by_email: null, updated_at: now })
//       .eq('id', slotId);
//
//     await supabaseAdmin
//       .from('talent_intro_slots')
//       .update({ status: 'expired', updated_at: now })
//       .eq('talent_id', slot.talent_id)
//       .eq('day_key', slot.day_key)
//       .eq('status', 'open');
//
//     await supabaseAdmin
//       .from('talent_intro_slots')
//       .update({ status: 'expired', held_until: null, held_by_email: null, updated_at: now })
//       .eq('talent_id', slot.talent_id)
//       .eq('day_key', slot.day_key)
//       .eq('status', 'held');
//
//     return mapSlotRow(slot);
//   }
//
//   return db.markIntroSlotBooked(slotId, now);
// }
// ── END LEGACY ──

/** dayKey → number of booked intros (upcoming) for this talent. */
async function getBookedCountsByDay(talentKey) {
  const slots = await listSlotsForTalent(talentKey, { statuses: ['booked'] });
  const counts = new Map();
  for (const s of slots) counts.set(s.dayKey, (counts.get(s.dayKey) || 0) + 1);
  return counts;
}

/** Days where the talent already has INTRO_MAX_PER_DAY bookings. */
async function getFullDayKeys(talentKey) {
  const counts = await getBookedCountsByDay(talentKey);
  const full = new Set();
  for (const [dayKey, n] of counts.entries()) {
    if (n >= INTRO_MAX_PER_DAY) full.add(dayKey);
  }
  return full;
}

function hrUsernameFromEnv() {
  return String(process.env.CAL_USERNAME || '').trim().toLowerCase();
}

/**
 * Live bookable times for a talent: HR ∩ talent free (from Cal), minus already booked times
 * and full days, then up to INTRO_SLOTS_PER_DAY per day spread across the day.
 * Slot ids are the ISO start time (no DB row exists until a time is booked).
 */
async function buildAutoSlots(ctx, { perDay = INTRO_SLOTS_PER_DAY } = {}) {
  const talentTz = await getTalentSchedulingTimezone(ctx.talentKey);
  const availability = await calSchedule.fetchAvailabilitySets({
    hrUsername: hrUsernameFromEnv(),
    talentUsername: ctx.calUsername,
    daysAhead: INTRO_PUBLISH_DAYS,
    talentTimeZone: talentTz,
  });

  const booked = await listSlotsForTalent(ctx.talentKey, { statuses: ['booked'] });
  const bookedStarts = new Set(booked.map((s) => normalizeInstant(s.start)));
  const counts = new Map();
  for (const s of booked) counts.set(s.dayKey, (counts.get(s.dayKey) || 0) + 1);

  const now = Date.now();
  const free = availability.mutual.filter((s) => {
    const key = normalizeInstant(s.start);
    return new Date(key).getTime() > now && !bookedStarts.has(key);
  });

  const byDay = calSchedule.groupSlotsByDay(free, availability.talentTimeZone);
  const slots = [];
  for (const dayKey of [...byDay.keys()].sort()) {
    if ((counts.get(dayKey) || 0) >= INTRO_MAX_PER_DAY) continue;
    for (const s of calSchedule.pickSpreadSlots(byDay.get(dayKey), perDay)) {
      const start = normalizeInstant(s.start);
      slots.push({ id: start, start, end: slotEndFromStart(start), dayKey, status: 'open' });
    }
  }

  return { slots, availability, talentTimeZone: availability.talentTimeZone };
}

/**
 * Claim a time for a talent before creating the Cal booking (status 'booked').
 * Unique (talent_id, start_at) stops two clients taking the same time.
 */
async function reserveBookedSlot(talentKey, startIso, timeZone) {
  const start = normalizeInstant(startIso);
  const dayKey = dateKeyInTimezone(start, timeZone);
  const now = new Date().toISOString();
  const row = {
    talent_id: talentKey,
    start_at: start,
    end_at: slotEndFromStart(start),
    day_key: dayKey,
    timezone: timeZone,
    status: 'booked',
    held_until: null,
    held_by_email: null,
    updated_at: now,
  };

  if (!supabaseAdmin) {
    const saved = await db.reserveIntroSlot(row);
    if (!saved) throw introError('That time was just booked. Please pick another.', 'SLOT_UNAVAILABLE');
    return mapSlotRow(saved);
  }

  const { data: existing, error: findErr } = await supabaseAdmin
    .from('talent_intro_slots')
    .select('id, status')
    .eq('talent_id', talentKey)
    .eq('start_at', start)
    .maybeSingle();
  throwIfSupabaseError(findErr, 'lookup talent_intro_slots');

  let result;
  if (existing) {
    if (existing.status === 'booked') {
      throw introError('That time was just booked. Please pick another.', 'SLOT_UNAVAILABLE');
    }
    // Reuse an old cancelled/expired/open row at the same time.
    result = await supabaseAdmin
      .from('talent_intro_slots')
      .update(row)
      .eq('id', existing.id)
      .neq('status', 'booked')
      .select()
      .maybeSingle();
  } else {
    result = await supabaseAdmin.from('talent_intro_slots').insert(row).select().maybeSingle();
  }

  if (result.error) {
    const msg = String(result.error.message || '');
    if (msg.includes('one_booked_per_day')) {
      // Legacy 1-per-day DB index still present (supabase/intro_auto_slots.sql not run yet).
      throw introError('This talent has no more intro times that day. Choose another date.', 'DAY_BOOKED');
    }
    if (result.error.code === '23505' || msg.includes('duplicate key')) {
      throw introError('That time was just booked. Please pick another.', 'SLOT_UNAVAILABLE');
    }
    throwIfSupabaseError(result.error, 'reserve talent_intro_slots');
  }
  if (!result.data) {
    throw introError('That time was just booked. Please pick another.', 'SLOT_UNAVAILABLE');
  }
  return mapSlotRow(result.data);
}

/** Undo a reservation when the Cal booking could not be created. */
async function releaseReservedSlot(slotId) {
  if (!slotId) return;
  const now = new Date().toISOString();
  if (supabaseAdmin) {
    const { error } = await supabaseAdmin
      .from('talent_intro_slots')
      .update({ status: 'cancelled', updated_at: now })
      .eq('id', slotId);
    throwIfSupabaseError(error, 'release talent_intro_slots');
    return;
  }
  await db.setIntroSlotStatus(slotId, 'cancelled', now);
}

/** Re-assert 'booked' after Cal succeeds (a concurrent reconcile may have touched the row). */
async function confirmReservedSlot(slotId) {
  if (!slotId) return;
  const now = new Date().toISOString();
  if (supabaseAdmin) {
    const { error } = await supabaseAdmin
      .from('talent_intro_slots')
      .update({ status: 'booked', updated_at: now })
      .eq('id', slotId);
    throwIfSupabaseError(error, 'confirm talent_intro_slots');
    return;
  }
  await db.setIntroSlotStatus(slotId, 'booked', now);
}

/**
 * Validate a requested time live against Cal, reserve it, and create the Cal booking.
 * Throws introError codes: SLOT_UNAVAILABLE | DAY_BOOKED | HR_OR_TALENT_BUSY.
 */
async function bookAutoSlot({ ctx, startIso, attendeeName, attendeeEmail, title }) {
  const t = new Date(startIso || '').getTime();
  if (!startIso || Number.isNaN(t)) {
    throw introError('Please pick a valid time.', 'SLOT_UNAVAILABLE', 400);
  }
  if (t <= Date.now()) {
    throw introError('That time has already passed. Please pick another.', 'SLOT_UNAVAILABLE');
  }
  const start = normalizeInstant(startIso);

  const talentTz = await getTalentSchedulingTimezone(ctx.talentKey);
  const dayKey = dateKeyInTimezone(start, talentTz);
  const counts = await getBookedCountsByDay(ctx.talentKey);
  if ((counts.get(dayKey) || 0) >= INTRO_MAX_PER_DAY) {
    throw introError('This talent has no more intro times that day. Choose another date.', 'DAY_BOOKED');
  }

  const hrUsername = hrUsernameFromEnv();
  const { hrSet, talentSet, mutualSet } = await calSchedule.fetchAvailabilitySets({
    hrUsername,
    talentUsername: ctx.calUsername,
    daysAhead: INTRO_PUBLISH_DAYS,
    talentTimeZone: talentTz,
  });
  if (!calSchedule.isInstantBookable(start, hrSet, talentSet, mutualSet)) {
    throw introError(
      'This time is no longer available with our team. Please pick another slot.',
      'HR_OR_TALENT_BUSY'
    );
  }

  const reserved = await reserveBookedSlot(ctx.talentKey, start, talentTz);

  // Two bookings racing for the last place on a day: re-count and back out if over.
  const after = await getBookedCountsByDay(ctx.talentKey);
  if ((after.get(dayKey) || 0) > INTRO_MAX_PER_DAY) {
    await releaseReservedSlot(reserved.id).catch(() => {});
    throw introError('This talent has no more intro times that day. Choose another date.', 'DAY_BOOKED');
  }

  let calSaved;
  try {
    calSaved = await calSchedule.createCalIntroBooking({
      talentId: ctx.talentKey,
      slotId: reserved.id,
      hrUsername,
      talentUsername: ctx.calUsername,
      talentEmail: ctx.email,
      talentName: ctx.name,
      startIso: start,
      name: attendeeName,
      email: attendeeEmail,
      title,
    });
  } catch (err) {
    try {
      await releaseReservedSlot(reserved.id);
    } catch (relErr) {
      console.warn('release reserved slot failed:', relErr?.message || relErr);
    }
    throw err;
  }

  await confirmReservedSlot(reserved.id);
  return { calSaved, slotId: reserved.id, startIso: start, dayKey };
}

async function upsertClientByEmail({ email, name, company }) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const now = new Date().toISOString();
  const row = {
    email: normalized,
    name: name || null,
    company: company || null,
    updated_at: now,
  };

  if (supabaseAdmin) {
    const { data: existing } = await supabaseAdmin
      .from('clients')
      .select('id, name, company')
      .eq('email', normalized)
      .maybeSingle();

    if (existing?.id) {
      const updates = { updated_at: now };
      if (name && !existing.name) updates.name = name;
      if (company && !existing.company) updates.company = company;
      if (Object.keys(updates).length > 1) {
        await supabaseAdmin.from('clients').update(updates).eq('id', existing.id);
      }
      return existing.id;
    }

    const { data, error } = await supabaseAdmin
      .from('clients')
      .insert({ ...row, created_at: now })
      .select('id')
      .single();
    if (error) throw error;
    return data?.id || null;
  }

  return db.upsertClient({ email: normalized, name, company, now });
}

async function saveBookingRecord({
  talentKey,
  slotId,
  clientId,
  clientEmail,
  clientName,
  company,
  calUid,
  title,
  start,
  end,
  meetingUrl,
  status,
  round,
}) {
  const payload = {
    round: Number(round) || 1,
    talent_id: talentKey,
    slot_id: slotId,
    client_id: clientId || null,
    client_email: normalizeEmail(clientEmail),
    guest_name: clientName || null,
    guest_email: normalizeEmail(clientEmail),
    company: company || null,
    cal_uid: calUid || null,
    title: title || 'Intro Interview',
    start_at: new Date(start).toISOString(),
    end_at: end ? new Date(end).toISOString() : null,
    meeting_url: meetingUrl || null,
    status: status || 'confirmed',
  };

  if (supabaseAdmin) {
    let { data, error } = await supabaseAdmin
      .from('intro_bookings')
      .insert(payload)
      .select()
      .single();
    if (error && isMissingOptionalColumnError(error)) {
      if (payload.round > 1) {
        throw introError(
          'Second and third interviews are not enabled yet. Please contact support.',
          'ROUNDS_NOT_ENABLED',
          503
        );
      }
      ({ data, error } = await supabaseAdmin
        .from('intro_bookings')
        .insert(withoutOptionalColumns(payload))
        .select()
        .single());
    }
    if (error) throw error;
    return data;
  }

  return db.saveIntroBookingV2({
    round: payload.round,
    talentId: talentKey,
    slotId,
    clientId: payload.client_id,
    clientEmail: payload.client_email,
    clientName,
    company,
    calUid: payload.cal_uid,
    title: payload.title,
    start: payload.start_at,
    end: payload.end_at,
    meetingUrl: payload.meeting_url,
    status: payload.status,
  });
}

/** intro_bookings row by its Cal booking uid (webhooks, admin actions). */
async function getBookingByCalUid(calUid) {
  const uid = String(calUid || '').trim();
  if (!uid) return null;
  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin
      .from('intro_bookings')
      .select('*')
      .eq('cal_uid', uid)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    throwIfSupabaseError(error, 'lookup intro_bookings by cal_uid');
    return data;
  }
  return db.getIntroBookingByCalUid ? db.getIntroBookingByCalUid(uid) : null;
}

/**
 * Move a booking to a new time after Cal has moved it (admin reschedule or Cal webhook).
 * Reserves a slot row at the new time, frees the old one, and points the booking at it.
 * Cal is already the source of truth here, so a clash on our side never blocks the update:
 * if the new slot cannot be reserved the booking is still updated (slot_id kept as is).
 */
async function moveBookingToTime(row, { uid, start, end, meetingUrl, title, timeZone, reservedSlotId } = {}) {
  if (!row?.id) throw new Error('Booking row is required.');
  if (!start || Number.isNaN(new Date(start).getTime())) {
    throw new Error('A valid new start time is required.');
  }
  const startIso = normalizeInstant(start);
  const endIso = end && !Number.isNaN(new Date(end).getTime()) ? normalizeInstant(end) : slotEndFromStart(startIso);
  const talentKey = row.talent_id || row.talentId;
  const oldSlotId = row.slot_id || row.slotId || null;
  const rawOldStart = row.start_at || row.start;
  const oldStart = rawOldStart && !Number.isNaN(new Date(rawOldStart).getTime()) ? normalizeInstant(rawOldStart) : null;
  const tz = timeZone || (talentKey ? await getTalentSchedulingTimezone(talentKey) : DISPLAY_TZ);

  let newSlotId = oldSlotId;
  if (reservedSlotId) {
    // Caller already reserved the new time (admin reschedule reserves before calling Cal).
    newSlotId = reservedSlotId;
    if (oldSlotId && oldSlotId !== newSlotId) {
      await releaseReservedSlot(oldSlotId).catch((err) =>
        console.warn('moveBookingToTime release old slot:', err?.message || err)
      );
    }
  } else if (talentKey && oldStart !== startIso) {
    try {
      const reserved = await reserveBookedSlot(talentKey, startIso, tz);
      newSlotId = reserved.id;
      if (oldSlotId && oldSlotId !== newSlotId) {
        await releaseReservedSlot(oldSlotId).catch((err) =>
          console.warn('moveBookingToTime release old slot:', err?.message || err)
        );
      }
    } catch (err) {
      console.warn('moveBookingToTime reserve new slot:', err?.message || err);
    }
  }

  const updates = {
    cal_uid: uid || row.cal_uid || null,
    start_at: startIso,
    end_at: endIso,
    status: 'confirmed',
    slot_id: newSlotId,
  };
  if (meetingUrl !== undefined) updates.meeting_url = meetingUrl || row.meeting_url || null;
  if (title) updates.title = title;
  // New time → talent gets the reminder ladder again.
  if (oldStart !== startIso) Object.assign(updates, { reminder_stage: 0, reminder_sent_at: null });

  if (supabaseAdmin) {
    const { data, error } = await updateBookingRow(row.id, updates);
    throwIfSupabaseError(error, 'move intro_bookings');
    return data;
  }
  await db.updateIntroBookingAndSlotFromCal({
    bookingId: row.id,
    slotId: oldSlotId,
    cal: { uid: updates.cal_uid, title: updates.title || row.title, meetingUrl: updates.meeting_url },
    startIso,
    endIso,
    dayKey: dateKeyInTimezone(startIso, tz),
    now: new Date().toISOString(),
  });
  return getBookingById(row.id);
}

function formatBookingForClient(row) {
  if (!row) return null;
  return {
    uid: row.cal_uid || row.calUid,
    round: Number(row.round) || 1,
    title: row.title,
    start: row.start_at || row.start,
    end: row.end_at || row.end,
    meetingUrl: row.meeting_url || row.meetingUrl,
    guestName: row.guest_name || row.guestName,
    guestEmail: row.guest_email || row.guestEmail || row.client_email,
  };
}

module.exports = {
  DISPLAY_TZ,
  INTRO_PUBLISH_DAYS,
  HOLD_MINUTES,
  SLOT_DURATION_MS,
  normalizeEmail,
  dateKeyInTimezone,
  normalizeInstant,
  slotEndFromStart,
  resolveTalentContext,
  releaseExpiredHolds,
  listSlotsForTalent,
  getTalentSchedulingTimezone,
  saveTalentSchedulingTimezone,
  // replaceOpenPublishedSlots, // legacy: talents no longer publish slots
  getActiveBookingForPair,
  getActiveBookingRowForPair,
  listActiveBookingRowsForPair,
  getInterviewProgress,
  MAX_INTERVIEW_ROUNDS,
  interviewRoundsEnabled,
  interviewTitle,
  isScreeningRow,
  getLatestBookingRowForPair,
  listInterviewProgressForClient,
  cancelledIntroNotice,
  getBookingById,
  listActiveBookingRowsForTalent,
  cancelBookingAndReopenSlot,
  reopenSlotById,
  getLatestBookingRowBySlotId,
  reconcileBookedSlotsForTalent,
  // Legacy published-slot helpers (commented out above):
  // expireUnbookableOpenSlots, reactivateBookableExpiredSlots,
  // syncPublishedSlotsWithAvailability, reactivatePeerExpiredSlotsAtStart, holdSlot, markSlotBooked,
  updateBookingAndSlotFromCal,
  getBookedDayKeys,
  INTRO_MAX_PER_DAY,
  INTRO_SLOTS_PER_DAY,
  getBookedCountsByDay,
  getFullDayKeys,
  buildAutoSlots,
  reserveBookedSlot,
  releaseReservedSlot,
  confirmReservedSlot,
  getBookingByCalUid,
  moveBookingToTime,
  bookAutoSlot,
  upsertClientByEmail,
  saveBookingRecord,
  formatBookingForClient,
  mapSlotRow,
};
