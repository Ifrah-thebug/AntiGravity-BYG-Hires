/**
 * Interview reminder emails to talents: 24h, 12h, 6h, 1h and 15 min before each client interview.
 * Triggered by POST /api/internal/cron/intro-reminders (VPS crontab every 5 minutes + CRON_SECRET).
 *
 * intro_bookings.reminder_stage records the last reminder sent (0 = none … 5 = 15 min), so each
 * reminder goes out once. A reschedule resets it to 0 (see introSlotsService).
 * Reminders whose time had already passed when the interview was booked are skipped
 * (booked 20h ahead → no "24h" email, the 12h one is the first).
 * Needs supabase/intro_interview_rounds.sql; until then the job reports migration_not_run.
 */

const { supabaseAdmin: defaultSupabase } = require('../middleware/requireAdmin');
const { sendInterviewReminderEmail } = require('./resendEmailService');
const { DISPLAY_TZ } = require('./introSlotsService');

const REMINDER_STAGES = [
  { stage: 1, minutes: 24 * 60, startsIn: 'in about 24 hours', includeReschedule: true },
  { stage: 2, minutes: 12 * 60, startsIn: 'in about 12 hours', includeReschedule: true },
  { stage: 3, minutes: 6 * 60, startsIn: 'in about 6 hours', includeReschedule: true },
  { stage: 4, minutes: 60, startsIn: 'in about 1 hour', includeReschedule: false },
  { stage: 5, minutes: 15, startsIn: 'in about 15 minutes', includeReschedule: false },
];
const FINAL_STAGE = REMINDER_STAGES[REMINDER_STAGES.length - 1].stage;
const ACTIVE_STATUSES = ['pending', 'confirmed', 'accepted'];
/** A booking made up to this long before a reminder's window still gets that reminder. */
const BOOKED_GRACE_MS = 2 * 60 * 1000;

function isScreeningRow(row) {
  return /screen/i.test(String(row?.title || ''));
}

/**
 * Which reminder (if any) is due for this booking right now.
 * @returns {null | { stage, minutes, startsIn, includeReschedule, send: boolean }}
 *   send=false: the stage is due but the booking was made inside its window → mark it, don't email.
 */
function pickReminderStage(row, nowMs = Date.now()) {
  const startMs = new Date(row?.start_at).getTime();
  if (!Number.isFinite(startMs) || startMs <= nowMs) return null;

  const minutesUntil = (startMs - nowMs) / 60000;
  const due = REMINDER_STAGES.filter((s) => minutesUntil <= s.minutes);
  if (!due.length) return null;

  const target = due[due.length - 1]; // the closest reminder to the interview that is due
  if (target.stage <= (Number(row.reminder_stage) || 0)) return null;

  const createdMs = new Date(row.created_at).getTime();
  const windowOpenedMs = startMs - target.minutes * 60000;
  const bookedBeforeWindow = !Number.isFinite(createdMs) || createdMs <= windowOpenedMs + BOOKED_GRACE_MS;
  // After a reschedule the booking is old, so the new time still gets its reminders.
  return { ...target, send: bookedBeforeWindow };
}

function isMissingReminderColumn(error) {
  return /reminder_stage|reminder_sent_at/.test(String(error?.message || ''));
}

function getCronEmailDelayMs() {
  const n = parseInt(process.env.CRON_EMAIL_DELAY_MS, 10);
  return Number.isFinite(n) && n >= 0 ? n : 600;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadTalents(supabase, ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  let { data, error } = await supabase
    .from('profiles')
    .select('id, name, email, scheduling_timezone')
    .in('id', unique);
  if (error && /scheduling_timezone/.test(error.message || '')) {
    ({ data, error } = await supabase.from('profiles').select('id, name, email').in('id', unique));
  }
  if (error) throw error;
  return new Map((data || []).map((p) => [p.id, p]));
}

async function loadClients(supabase, ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const { data, error } = await supabase.from('clients').select('id, name, company').in('id', unique);
  if (error) {
    console.warn('[intro-reminders] client lookup failed:', error.message);
    return new Map();
  }
  return new Map((data || []).map((c) => [c.id, c]));
}

/** Client company for the subject line; falls back to the client's name. */
function resolveCompanyName(row, client) {
  return (
    String(row.company || '').trim() ||
    String(client?.company || '').trim() ||
    String(row.guest_name || '').trim() ||
    String(client?.name || '').trim() ||
    'your interviewer'
  );
}

/** Claim the stage atomically so overlapping cron runs never send the same reminder twice. */
async function claimStage(supabase, row, stage, nowIso) {
  const { data, error } = await supabase
    .from('intro_bookings')
    .update({ reminder_stage: stage, reminder_sent_at: nowIso })
    .eq('id', row.id)
    .eq('reminder_stage', Number(row.reminder_stage) || 0)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return Boolean(data?.id);
}

async function releaseStage(supabase, row, stage) {
  await supabase
    .from('intro_bookings')
    .update({ reminder_stage: Number(row.reminder_stage) || 0 })
    .eq('id', row.id)
    .eq('reminder_stage', stage);
}

async function runIntroReminders({
  supabase = defaultSupabase,
  sendEmail = sendInterviewReminderEmail,
  now = Date.now(),
  delayMs = getCronEmailDelayMs(),
} = {}) {
  const result = { ok: true, checked: 0, sent: 0, skipped: 0, failed: 0, details: [] };
  if (!supabase) return { ...result, ok: false, reason: 'database_not_configured' };

  const nowIso = new Date(now).toISOString();
  const horizonIso = new Date(now + REMINDER_STAGES[0].minutes * 60000).toISOString();

  const { data, error } = await supabase
    .from('intro_bookings')
    .select('id, talent_id, client_id, title, start_at, meeting_url, company, guest_name, created_at, reminder_stage, status')
    .in('status', ACTIVE_STATUSES)
    .gt('start_at', nowIso)
    .lte('start_at', horizonIso)
    .lt('reminder_stage', FINAL_STAGE)
    .order('start_at', { ascending: true });
  if (error) {
    if (isMissingReminderColumn(error)) return { ...result, ok: false, reason: 'migration_not_run' };
    throw error;
  }

  const rows = (data || []).filter((r) => !isScreeningRow(r));
  result.checked = rows.length;
  if (!rows.length) return result;

  const talents = await loadTalents(supabase, rows.map((r) => r.talent_id));
  const clients = await loadClients(supabase, rows.map((r) => r.client_id));
  let sentAny = false;

  for (const row of rows) {
    const pick = pickReminderStage(row, now);
    if (!pick) continue;

    const talent = talents.get(row.talent_id);
    const detail = { bookingId: row.id, stage: pick.stage, startsIn: pick.startsIn };

    try {
      if (!(await claimStage(supabase, row, pick.stage, nowIso))) continue; // another run took it

      if (!pick.send) {
        result.skipped += 1;
        result.details.push({ ...detail, action: 'skipped_booked_late' });
        continue;
      }
      if (!talent?.email) {
        result.skipped += 1;
        result.details.push({ ...detail, action: 'skipped_no_talent_email' });
        continue;
      }

      if (sentAny && delayMs) await sleep(delayMs);
      try {
        await sendEmail({
          to: talent.email,
          talentName: talent.name || '',
          companyName: resolveCompanyName(row, clients.get(row.client_id)),
          startIso: row.start_at,
          timeZone: talent.scheduling_timezone || DISPLAY_TZ,
          meetingUrl: row.meeting_url || null,
          startsInLabel: pick.startsIn,
          includeReschedule: pick.includeReschedule,
        });
      } catch (mailErr) {
        // Give the stage back so the next run retries it.
        await releaseStage(supabase, row, pick.stage).catch(() => {});
        throw mailErr;
      }
      sentAny = true;
      result.sent += 1;
      result.details.push({ ...detail, action: 'sent' });
    } catch (err) {
      result.failed += 1;
      result.details.push({ ...detail, action: 'failed', error: err?.message || String(err) });
      console.warn('[intro-reminders] booking', row.id, err?.message || err);
    }
  }

  return result;
}

module.exports = {
  REMINDER_STAGES,
  pickReminderStage,
  resolveCompanyName,
  runIntroReminders,
};
