/** DELETE /api/admin/talents/:id: removes everything personal, keeps business records, never deletes someone else. */
const { createFakeSupabase } = require('./helpers/fakeSupabase');

let mockAdmin = true;
jest.mock('../src/middleware/requireAdmin', () => ({
  supabaseAdmin: new Proxy({}, { get: (_, key) => global.__fakeDb[key] }),
  requireAdmin: (req, res, next) => {
    if (!mockAdmin) return res.status(403).json({ error: 'no' });
    req.adminUser = { email: 'ops@byghires.com' };
    return next();
  },
}));

const express = require('express');
const request = require('supertest');

const EMAIL = 'a_b@x.com';
const LOOKALIKE = 'acb@x.com'; // "_" is a wildcard in SQL LIKE
const past = '2020-01-01T10:00:00Z';
let files;
let deletedUsers;

function setup(extra = {}) {
  mockAdmin = true;
  deletedUsers = [];
  files = { 'u1/cv.pdf': 1, 'u1/photo.jpg': 1, 'u1/portfolio/p.png': 1, 'invites/a.pdf': 1, 'u2/cv.pdf': 1 };
  const both = (table, fn) => ({ [table]: [fn('p1', 'u1', EMAIL), fn('p2', 'u2', LOOKALIKE)] });
  const db = createFakeSupabase({
    tables: {
      ...both('profiles', (id, user_id, email) => ({ id, user_id, email, name: id })),
      ...both('intro_bookings', (talent_id) => ({ id: talent_id, talent_id, status: 'confirmed', start_at: past })),
      ...both('talent_intro_slots', (talent_id) => ({ talent_id })),
      ...both('skill_assessments', (_p, user_id) => ({ talent_id: user_id, user_id })),
      ...both('voice_interview_results', (_p, _u, candidate_email) => ({ talent_id: null, candidate_email })),
      ...both('wf_payment_accounts', (_p, _u, owner_email) => ({ owner_type: 'talent', owner_email })),
      ...both('talent_chat_sessions', (_p, user_id) => ({ id: `s-${user_id}`, user_id })),
      ...both('talent_chat_messages', (_p, user_id) => ({ session_id: `s-${user_id}` })),
      talent_invites: [{ id: 'i1', user_id: null, email: EMAIL, cv_storage_path: 'invites/a.pdf' }],
      wf_engagements: [{ id: 'e1', talent_email: EMAIL, status: 'ended', client_name: 'Acme' }],
      wf_contracts: [{ id: 'c1', engagement_id: 'e1' }],
      wf_invoices: [{ id: 'n1', engagement_id: 'e1', status: 'paid' }],
      wf_payouts: [{ id: 'o1', engagement_id: 'e1', status: 'sent' }],
      ...extra,
    },
  });
  db.storage = {
    from: () => ({
      list: async (folder) => {
        const names = new Map();
        for (const p of Object.keys(files)) {
          if (!p.startsWith(`${folder}/`)) continue;
          const [name, ...rest] = p.slice(folder.length + 1).split('/');
          names.set(name, { name, id: rest.length ? null : p });
        }
        return { data: [...names.values()], error: null };
      },
      remove: async (paths) => {
        paths.forEach((p) => delete files[p]);
        return { data: [], error: null };
      },
    }),
  };
  db.auth = {
    admin: {
      deleteUser: async (id) => {
        deletedUsers.push(id);
        db._tables.profiles = db._tables.profiles.filter((p) => p.user_id !== id); // ON DELETE CASCADE
        return { error: null };
      },
    },
  };
  global.__fakeDb = db;
  const app = express();
  app.use(express.json());
  app.use('/api/admin/talents', require('../src/routes/adminTalents'));
  return app;
}

const del = (app, confirm = EMAIL) => request(app).delete('/api/admin/talents/p1').send({ confirm });
const rows = (t) => global.__fakeDb._tables[t];

test('removes all personal data and files, and nobody else’s', async () => {
  const app = setup();
  expect((await del(app)).body).toMatchObject({ deleted: true, keepsRecords: true, keepsLogin: false });
  for (const t of ['profiles', 'intro_bookings', 'talent_intro_slots', 'skill_assessments', 'voice_interview_results', 'wf_payment_accounts', 'talent_chat_sessions', 'talent_chat_messages']) {
    expect([t, rows(t).length]).toEqual([t, 1]);
  }
  expect(rows('profiles')[0].id).toBe('p2');
  expect(rows('wf_payment_accounts')[0].owner_email).toBe(LOOKALIKE);
  expect(rows('talent_invites')).toHaveLength(0);
  expect(Object.keys(files)).toEqual(['u2/cv.pdf']);
  expect(deletedUsers).toEqual(['u1']);
  // Business records stay, and the log holds no personal data.
  for (const t of ['wf_engagements', 'wf_contracts', 'wf_invoices', 'wf_payouts']) expect(rows(t)).toHaveLength(1);
  expect(JSON.stringify(rows('wf_audit_events'))).not.toContain(EMAIL);
  expect((await del(app)).status).toBe(404);
});

test('needs an admin and the typed email', async () => {
  const app = setup();
  expect((await del(app, 'nope')).body.code).toBe('CONFIRMATION_REQUIRED');
  mockAdmin = false;
  expect((await del(app)).status).toBe(403);
  expect(rows('profiles')).toHaveLength(2);
  expect(Object.keys(files)).toHaveLength(5);
});

test.each([
  ['open hire', { wf_engagements: [{ id: 'e1', talent_email: 'old@x.com', talent_user_id: 'u1', status: 'active', client_name: 'Acme' }] }, /hire that has not ended \(Acme\)/],
  ['unpaid invoice', { wf_invoices: [{ id: 'n', engagement_id: 'e1', status: 'sent' }] }, /unpaid invoice/],
  ['pending payout', { wf_payouts: [{ id: 'o', engagement_id: 'e1', status: 'pending' }] }, /owed a payout/],
  ['upcoming call', { intro_bookings: [{ id: 'b', talent_id: 'p1', status: 'confirmed', start_at: '2099-01-01T00:00:00Z' }] }, /upcoming interview/],
  ['admin account', { admins: [{ user_id: 'u1' }] }, /is an admin/],
])('refuses while there is an %s, and changes nothing', async (_n, extra, message) => {
  const app = setup(extra);
  const check = await request(app).get('/api/admin/talents/p1/delete-check');
  expect(check.body.blockers.join()).toMatch(message);
  const res = await del(app);
  expect([res.status, res.body.code]).toEqual([409, 'DELETE_BLOCKED']);
  expect(rows('profiles')).toHaveLength(2);
  expect(Object.keys(files)).toHaveLength(5);
});

test('keeps the login when it is also a client account', async () => {
  const app = setup({ clients: [{ id: 'c', user_id: 'u1', email: EMAIL }] });
  expect((await del(app)).body.keepsLogin).toBe(true);
  expect(deletedUsers).toEqual([]);
  expect(rows('profiles').map((p) => p.id)).toEqual(['p2']);
  expect(rows('clients')).toHaveLength(1);
});
