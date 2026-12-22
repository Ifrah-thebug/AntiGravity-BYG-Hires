/** GET /api/client/dashboard/interviews: interview steps per talent, for the logged-in client only. */
const { createFakeSupabase } = require('./helpers/fakeSupabase');

const mockDb = () => new Proxy({}, { get: (_, key) => global.__fakeDb[key] });
jest.mock('@supabase/supabase-js', () => ({ createClient: () => mockDb() }));
jest.mock('../src/middleware/requireAdmin', () => ({
  supabaseAdmin: mockDb(),
  requireAdmin: (req, res, next) => next(),
}));

const express = require('express');
const request = require('supertest');

const HOUR = 3600 * 1000;
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const row = (talent, round, ms, extra = {}) => ({
  id: `${talent}-${round}-${ms}`,
  talent_id: talent,
  client_email: 'boss@acme.com',
  guest_email: 'boss@acme.com',
  title: `BYG Talent Call · Round ${round}`,
  start_at: iso(ms),
  status: 'confirmed',
  round,
  ...extra,
});

function setup(bookings = []) {
  process.env.SUPABASE_URL = 'http://fake.local';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  const client = (n, email, confirmed = iso(-HOUR)) => ({
    id: `c-${n}`, user_id: `u-${n}`, email, name: n, company: 'Acme', account_confirmed_at: confirmed,
  });
  global.__fakeDb = createFakeSupabase({
    tables: {
      intro_bookings: bookings,
      profiles: ['a', 'b', 'c'].map((id) => ({ id, name: `Talent ${id.toUpperCase()}` })),
      clients: [client('boss', 'boss@acme.com'), client('other', 'other@x.com'), client('new', 'new@x.com', null)],
    },
  });
  global.__fakeDb.auth = {
    getUser: async (token) =>
      token.startsWith('u-') ? { data: { user: { id: token } }, error: null } : { data: { user: null }, error: { message: 'bad' } },
  };
  jest.resetModules();
  const app = express();
  app.use('/api/client', require('../src/routes/client'));
  return (token) => {
    const r = request(app).get('/api/client/dashboard/interviews?userId=u-boss');
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };
}

test('needs a valid login from an activated client, whatever userId is in the URL', async () => {
  const get = setup([row('a', 1, -HOUR)]);
  expect((await get()).status).toBe(401);
  expect((await get('nope')).status).toBe(401);
  expect((await get('u-new')).status).toBe(403);
  const other = await get('u-other');
  expect(other.status).toBe(200);
  expect(other.body.talents).toEqual([]);
});

test('groups interviews per talent: upcoming first, then most recent', async () => {
  const get = setup([
    row('a', 1, -72 * HOUR),
    row('b', 1, -48 * HOUR),
    row('b', 2, -24 * HOUR),
    row('c', 1, 5 * HOUR),
  ]);
  const { body } = await get('u-boss');
  expect(body.talents.map((t) => [t.talentName, t.interviews.completedCount, t.interviews.nextRound])).toEqual([
    ['Talent C', 0, null],
    ['Talent B', 2, 3],
    ['Talent A', 1, 2],
  ]);
  expect(body.talents[0].interviews.upcoming).toMatchObject({ round: 1, state: 'upcoming' });
});

test('leaves out cancelled interviews, screening calls and other clients', async () => {
  const get = setup([
    row('a', 1, -HOUR, { status: 'cancelled' }),
    row('b', 1, -HOUR, { title: 'BYG screening call' }),
    row('c', 1, -HOUR, { client_email: 'other@x.com', guest_email: 'other@x.com' }),
  ]);
  expect((await get('u-boss')).body.talents).toEqual([]);
});
