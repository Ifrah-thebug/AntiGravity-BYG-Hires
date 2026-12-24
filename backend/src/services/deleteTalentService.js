/**
 * Admin: remove a talent from the system for good.
 *
 * Removed: login, profile, CV/photo/portfolio files, interviews, assessments, chats, invites, bank details.
 * Kept: signed contracts, invoices, payouts and referral rewards — they are business records
 * and hold their own copy of the name and terms.
 */
const { supabaseAdmin } = require('../middleware/requireAdmin');

const BUCKET = 'talent-files';

function fail(status, code, message, extra = {}) {
  throw Object.assign(new Error(message), { status, code, ...extra });
}

async function run(query, { optional = false } = {}) {
  const { data, error } = await query;
  if (error) {
    if (optional) {
      console.warn('[delete-talent] skipped:', error.message);
      return [];
    }
    throw new Error(error.message);
  }
  return data || [];
}

/** Exact, case-insensitive match: "_" and "%" in an address must not act as wildcards. */
const exact = (email) => email.replace(/[\\%_]/g, '\\$&');

async function getProfile(profileId) {
  const [profile] = await run(supabaseAdmin.from('profiles').select('id, user_id, name, email').eq('id', profileId).limit(1));
  if (!profile) fail(404, 'NOT_FOUND', 'This profile does not exist any more.');
  return { ...profile, email: String(profile.email || '').trim().toLowerCase() };
}

/** What stands in the way, and what else hangs on the same login. */
async function inspect(profile) {
  const from = (t, cols) => supabaseAdmin.from(t).select(cols);
  const none = Promise.resolve([]);
  const byUser = (t, cols) => (profile.user_id ? run(from(t, cols).eq('user_id', profile.user_id)) : none);
  const byEmail = (t, cols, col) => (profile.email ? run(from(t, cols).ilike(col, exact(profile.email))) : none);
  const engCols = 'id, status, client_name';

  const [admins, clientsByUser, clientsByEmail, ambassadors, engByEmail, engByUser, calls] = await Promise.all([
    byUser('admins', 'user_id'),
    byUser('clients', 'id'),
    byEmail('clients', 'id', 'email'),
    byUser('ambassadors', 'id'),
    byEmail('wf_engagements', engCols, 'talent_email'),
    profile.user_id ? run(from('wf_engagements', engCols).eq('talent_user_id', profile.user_id)) : none,
    run(
      from('intro_bookings', 'id, start_at')
        .in('talent_id', [profile.id, profile.user_id].filter(Boolean))
        .in('status', ['pending', 'confirmed', 'accepted'])
        .gt('start_at', new Date().toISOString())
    ),
  ]);
  const engagements = [...new Map([...engByEmail, ...engByUser].map((e) => [e.id, e])).values()];
  const ids = engagements.map((e) => e.id);
  const [invoices, payouts] = ids.length
    ? await Promise.all([
        run(from('wf_invoices', 'id, status').in('engagement_id', ids)),
        run(from('wf_payouts', 'id, status').in('engagement_id', ids)),
      ])
    : [[], []];

  const blockers = [];
  if (admins.length) blockers.push('This person is an admin. Remove their admin access first.');
  const open = engagements.filter((e) => e.status !== 'ended');
  if (open.length) {
    const names = [...new Set(open.map((e) => e.client_name).filter(Boolean))].join(', ');
    blockers.push(`They have a hire that has not ended${names ? ` (${names})` : ''}. End it in Workforce first.`);
  }
  if (invoices.some((i) => !['paid', 'void'].includes(i.status))) {
    blockers.push('A client still has an unpaid invoice for them. Collect or void it first.');
  }
  if (payouts.some((p) => ['pending', 'failed'].includes(p.status))) blockers.push('They are still owed a payout. Settle it first.');
  if (calls.length) blockers.push('They have an upcoming interview call. Cancel it in Intro Calls first, so the client is told.');

  return {
    blockers,
    keepsRecords: engagements.length > 0,
    // The same login may also be a client or an ambassador account.
    keepsLogin: clientsByUser.length + clientsByEmail.length + ambassadors.length > 0,
  };
}

const confirmText = (profile) => profile.email || 'DELETE';

async function checkDelete(profileId) {
  const profile = await getProfile(profileId);
  return { ...(await inspect(profile)), confirmText: confirmText(profile) };
}

/** Every file under a folder, including subfolders. */
async function listFiles(folder) {
  const files = [];
  for (let offset = 0; ; offset += 100) {
    const items = await run(supabaseAdmin.storage.from(BUCKET).list(folder, { limit: 100, offset }));
    for (const item of items) {
      const path = `${folder}/${item.name}`;
      if (item.id) files.push(path);
      else files.push(...(await listFiles(path)));
    }
    if (items.length < 100) return files;
  }
}

async function deleteTalent(profileId, { confirm, actorEmail }) {
  const profile = await getProfile(profileId);
  if (String(confirm || '').trim().toLowerCase() !== confirmText(profile).toLowerCase()) {
    fail(400, 'CONFIRMATION_REQUIRED', `Type ${confirmText(profile)} to confirm.`);
  }
  const { blockers, keepsRecords, keepsLogin } = await inspect(profile);
  if (blockers.length) fail(409, 'DELETE_BLOCKED', blockers.join(' '), { blockers });

  const del = (t) => supabaseAdmin.from(t).delete();
  const ids = [profile.id, profile.user_id].filter(Boolean);
  const { user_id: userId, email } = profile;

  // Files first: once the database rows are gone nothing points at them.
  const inviteCols = 'id, cv_storage_path';
  const invites = [
    ...(userId ? await run(supabaseAdmin.from('talent_invites').select(inviteCols).eq('user_id', userId)) : []),
    ...(email ? await run(supabaseAdmin.from('talent_invites').select(inviteCols).ilike('email', exact(email))) : []),
  ];
  const files = [...new Set([...(userId ? await listFiles(userId) : []), ...invites.map((i) => i.cv_storage_path).filter(Boolean)])];
  for (let i = 0; i < files.length; i += 100) await run(supabaseAdmin.storage.from(BUCKET).remove(files.slice(i, i + 100)));

  if (invites.length) await run(del('talent_invites').in('id', invites.map((i) => i.id)));
  await run(del('intro_bookings').in('talent_id', ids));
  await run(del('talent_intro_slots').in('talent_id', ids));
  await run(del('voice_interview_requests').in('talent_id', ids));
  await run(del('voice_interview_results').in('talent_id', ids));
  await run(del('skill_assessments').in('talent_id', ids));
  await run(del('portfolio_access_requests').in('talent_id', ids));
  await run(del('talent_portfolio_projects').eq('profile_id', profile.id));
  await run(del('portfolio_view_notifications').in('talent_profile_id', ids), { optional: true });
  if (userId) {
    await run(del('skill_assessments').eq('user_id', userId));
    const sessions = await run(supabaseAdmin.from('talent_chat_sessions').select('id').eq('user_id', userId));
    if (sessions.length) {
      await run(del('talent_chat_messages').in('session_id', sessions.map((s) => s.id)));
      await run(del('talent_chat_sessions').eq('user_id', userId));
    }
  }
  if (email) {
    await run(del('voice_interview_results').ilike('candidate_email', exact(email)));
    await run(del('wf_job_candidates').ilike('talent_email', exact(email)));
    await run(del('wf_payment_accounts').eq('owner_type', 'talent').ilike('owner_email', exact(email)));
  }

  // Login last (it takes the profile with it): if anything above failed, the admin can simply try again.
  if (userId && !keepsLogin) {
    const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (error && error.status !== 404) throw new Error(`Could not remove the login: ${error.message}`);
  }
  const left = await run(supabaseAdmin.from('profiles').select('id').eq('id', profile.id));
  if (left.length) {
    const { error } = await del('profiles').eq('id', profile.id);
    if (error) {
      if (/permission denied/i.test(error.message)) fail(503, 'SCHEMA_MISSING', 'Run supabase/admin_delete_talent.sql in Supabase, then try again.');
      throw new Error(error.message);
    }
  }

  // No personal data in the log: just who deleted which record.
  await run(
    supabaseAdmin.from('wf_audit_events').insert({
      actor_email: actorEmail,
      action: 'talent.deleted',
      entity_type: 'profile',
      entity_id: profile.id,
      meta: { files: files.length, keepsRecords, keepsLogin },
    }),
    { optional: true }
  );
  return { deleted: true, keepsRecords, keepsLogin };
}

module.exports = { checkDelete, deleteTalent };
