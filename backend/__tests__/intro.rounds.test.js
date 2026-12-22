/**
 * Interview rounds: a client can hold up to 3 interviews with one talent, one at a time.
 * Runs the real intro routes + introSlotsService against an in-memory Supabase fake;
 * Cal.com (bookAutoSlot / live slots / sync) and emails are stubbed.
 */
const { createFakeSupabase } = require('./helpers/fakeSupabase');

jest.mock('@supabase/supabase-js', () => ({
  // Proxy → each test can swap the fake DB behind the module-level client.
  createClient: () => new Proxy({}, { get: (_, key) => global.__fakeDb[key] }),
}));
jest.mock('../src/middleware/requireAdmin', () => ({
  supabaseAdmin: null,
  requireAdmin: (req, res, next) => next(),
}));

const express = require('express');
const request = require('supertest');

const TALENT_ID = 'talent-1';
const CLIENT = 'boss@acme.com';
const HOUR = 3600 * 1000;
const iso = (msFromNow) => new Date(Date.now() + msFromNow).toISOString();

function booking(overrides = {}) {
  return {
    id: `b-${Math.random().toString(36).slice(2)}`,
    talent_id: TALENT_ID,
    client_email: CLIENT,
    guest_email: CLIENT,
    guest_name: 'Boss',
    company: 'Acme',
    title: 'Intro Interview · Round 1',
    start_at: iso(-48 * HOUR),
    status: 'confirmed',
    round: 1,
    created_at: iso(-72 * HOUR),
    ...overrides,
  };
}

let introSlots;
let calls;

function setup({ bookings = [], missingColumns = [], failEmails = false } = {}) {
  global.__fakeDb = createFakeSupabase({
    tables: {
      intro_bookings: bookings,
      profiles: [{ id: TALENT_ID, user_id: 'u-1', cal_username: 'talent', email: 't@x.com', name: 'Tal Ent' }],
    },
    missingColumns,
  });
  jest.resetModules();
  introSlots = require('../src/services/introSlotsService');
  const introCalSync = require('../src/services/introCalSync');
  const clientActivation = require('../src/services/clientActivationService');

  const emailService = require('../src/services/resendEmailService');

  calls = { bookAutoSlot: [], bookedEmails: [] };
  jest.spyOn(emailService, 'sendInterviewBookedEmail').mockImplementation(async (mail) => {
    calls.bookedEmails.push(mail);
    if (failEmails) throw new Error('resend down');
    return { id: 'mail' };
  });
  jest.spyOn(introSlots, 'reconcileBookedSlotsForTalent').mockResolvedValue([]);
  jest.spyOn(introCalSync, 'syncClientTalentBooking').mockResolvedValue({ action: 'none' });
  jest.spyOn(clientActivation, 'sendPostBookingActivation').mockResolvedValue({ sent: false, reason: 'test' });
  jest.spyOn(introSlots, 'buildAutoSlots').mockResolvedValue({
    slots: [{ id: iso(30 * HOUR), start: iso(30 * HOUR) }],
    talentTimeZone: 'Asia/Karachi',
    availability: { hrTimeZone: 'Asia/Karachi' },
  });
  jest.spyOn(introSlots, 'bookAutoSlot').mockImplementation(async (args) => {
    calls.bookAutoSlot.push(args);
    return {
      calSaved: { uid: `cal-${calls.bookAutoSlot.length}`, title: 'Cal event title', start: args.startIso, end: null, meetingUrl: 'https://meet.example/x' },
      slotId: 'slot-1',
      startIso: args.startIso,
    };
  });

  const app = express();
  app.use(express.json());
  app.use('/api/intro', require('../src/routes/intro'));
  return app;
}

const book = (app) =>
  request(app)
    .post('/api/intro/book')
    .send({ start: iso(30 * HOUR), talentId: TALENT_ID, name: 'Boss', email: CLIENT, company: 'Acme' });

beforeAll(() => {
  process.env.SUPABASE_URL = 'http://fake.local';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  process.env.CAL_USERNAME = 'hr';
  process.env.CAL_EVENT_SLUG = 'intro';
  process.env.CAL_API_KEY = 'fake';
  delete process.env.CAL_BOOKING_TITLE;
});

afterEach(() => jest.restoreAllMocks());

describe('getInterviewProgress', () => {
  test('no interviews yet → round 1 is next', async () => {
    setup();
    const p = await introSlots.getInterviewProgress(TALENT_ID, CLIENT);
    expect(p).toMatchObject({ maxRounds: 3, rounds: [], upcoming: null, nextRound: 1 });
  });

  test('upcoming interview blocks booking the next one', async () => {
    setup({ bookings: [booking({ start_at: iso(5 * HOUR) })] });
    const p = await introSlots.getInterviewProgress(TALENT_ID, CLIENT);
    expect(p.upcoming).toMatchObject({ round: 1, state: 'upcoming' });
    expect(p.nextRound).toBeNull();
  });

  test('round 1 done → round 2 is next; a cancelled round 2 frees the round', async () => {
    setup({
      bookings: [
        booking(),
        booking({ round: 2, start_at: iso(-HOUR), status: 'cancelled', title: 'Intro Interview · Round 2' }),
      ],
    });
    const p = await introSlots.getInterviewProgress(TALENT_ID, CLIENT);
    expect(p.rounds).toHaveLength(1);
    expect(p.completedCount).toBe(1);
    expect(p.nextRound).toBe(2);
  });

  test('3 done → nothing left to book', async () => {
    setup({
      bookings: [
        booking({ round: 1, start_at: iso(-72 * HOUR) }),
        booking({ round: 2, start_at: iso(-48 * HOUR) }),
        booking({ round: 3, start_at: iso(-24 * HOUR) }),
      ],
    });
    const p = await introSlots.getInterviewProgress(TALENT_ID, CLIENT);
    expect(p.completedCount).toBe(3);
    expect(p.nextRound).toBeNull();
  });

  test('ignores other clients and HR screening calls', async () => {
    setup({
      bookings: [
        booking({ client_email: 'other@x.com', guest_email: 'other@x.com' }),
        booking({ title: 'BYG screening call' }),
      ],
    });
    const p = await introSlots.getInterviewProgress(TALENT_ID, CLIENT);
    expect(p.rounds).toHaveLength(0);
    expect(p.nextRound).toBe(1);
  });

  test('old rows that all read round 1 are numbered by date', async () => {
    setup({
      bookings: [booking({ start_at: iso(-72 * HOUR) }), booking({ start_at: iso(-24 * HOUR) })],
    });
    const p = await introSlots.getInterviewProgress(TALENT_ID, CLIENT);
    expect(p.rounds.map((r) => r.round)).toEqual([1, 2]);
    expect(p.nextRound).toBe(3);
  });
});

describe('POST /api/intro/book', () => {
  test('first booking is round 1 with a round title (unchanged flow)', async () => {
    const app = setup();
    const res = await book(app);
    expect(res.status).toBe(201);
    expect(res.body.booking).toMatchObject({ round: 1, title: 'Intro Interview · Round 1' });
    expect(calls.bookAutoSlot[0].title).toBe('Intro Interview · Round 1');
    const rows = global.__fakeDb._tables.intro_bookings;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ round: 1, title: 'Intro Interview · Round 1', status: 'confirmed' });
  });

  test('second booking while interview 1 is upcoming → 409, nothing created in Cal', async () => {
    const app = setup({ bookings: [booking({ start_at: iso(5 * HOUR) })] });
    const res = await book(app);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CLIENT_TALENT_ALREADY_BOOKED');
    expect(res.body.booking.round).toBe(1);
    expect(calls.bookAutoSlot).toHaveLength(0);
  });

  test('after interview 1 has taken place → books round 2', async () => {
    const app = setup({ bookings: [booking()] });
    const res = await book(app);
    expect(res.status).toBe(201);
    expect(res.body.booking.round).toBe(2);
    expect(calls.bookAutoSlot[0].title).toBe('Intro Interview · Round 2');
    expect(global.__fakeDb._tables.intro_bookings.map((r) => r.round)).toEqual([1, 2]);
  });

  test('booking emails a confirmation to the client and the talent', async () => {
    const app = setup({ bookings: [booking()] });
    const res = await book(app);
    expect(res.body.confirmationEmails).toEqual({ client: 'sent', talent: 'sent' });
    const byAudience = Object.fromEntries(calls.bookedEmails.map((m) => [m.audience, m]));
    expect(byAudience.client).toMatchObject({ to: CLIENT, otherParty: 'Tal Ent', round: 2, meetingUrl: 'https://meet.example/x' });
    expect(byAudience.talent).toMatchObject({ to: 't@x.com', otherParty: 'Acme', round: 2 });
  });

  test('a failed confirmation email does not fail the booking', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const app = setup({ failEmails: true });
    const res = await book(app);
    expect(res.status).toBe(201);
    expect(res.body.confirmationEmails).toEqual({ client: 'failed', talent: 'failed' });
  });

  test('a refused booking sends no confirmation', async () => {
    const app = setup({ bookings: [booking({ start_at: iso(5 * HOUR) })] });
    await book(app);
    expect(calls.bookedEmails).toHaveLength(0);
  });

  test('3 interviews held → 409 MAX_ROUNDS_REACHED, nothing created in Cal', async () => {
    const app = setup({
      bookings: [booking({ round: 1 }), booking({ round: 2 }), booking({ round: 3 })],
    });
    const res = await book(app);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('MAX_ROUNDS_REACHED');
    expect(calls.bookAutoSlot).toHaveLength(0);
  });

  describe('before supabase/intro_interview_rounds.sql is run', () => {
    const missingColumns = ['round', 'reminder_stage', 'reminder_sent_at'];

    test('round 1 still books (saved without the new columns)', async () => {
      const app = setup({ missingColumns });
      const res = await book(app);
      expect(res.status).toBe(201);
      const rows = global.__fakeDb._tables.intro_bookings;
      expect(rows).toHaveLength(1);
      expect(rows[0].round).toBeUndefined();
    });

    test('round 2 is refused before anything is created in Cal', async () => {
      const app = setup({ bookings: [booking({ round: undefined })], missingColumns });
      const res = await book(app);
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('ROUNDS_NOT_ENABLED');
      expect(calls.bookAutoSlot).toHaveLength(0);
    });
  });
});

describe('GET /api/intro/client-slots', () => {
  const load = (app) =>
    request(app).get(`/api/intro/client-slots/${TALENT_ID}`).query({ clientEmail: CLIENT, timeZone: 'UTC' });

  test('returns interview steps with times when the next round is bookable', async () => {
    const app = setup({ bookings: [booking()] });
    const res = await load(app);
    expect(res.status).toBe(200);
    expect(res.body.slots).toHaveLength(1);
    expect(res.body.interviews).toMatchObject({ nextRound: 2, completedCount: 1, maxRounds: 3 });
  });

  test('upcoming interview → existingBooking with its round', async () => {
    const app = setup({ bookings: [booking({ round: 2, start_at: iso(5 * HOUR) }), booking()] });
    const res = await load(app);
    expect(res.body.existingBooking.round).toBe(2);
    expect(res.body.slots).toEqual([]);
  });

  test('all 3 done → MAX_ROUNDS_REACHED and no times', async () => {
    const app = setup({
      bookings: [booking({ round: 1 }), booking({ round: 2 }), booking({ round: 3 })],
    });
    const res = await load(app);
    expect(res.body.code).toBe('MAX_ROUNDS_REACHED');
    expect(res.body.slots).toEqual([]);
  });

  test('no client email → times only (guest flow unchanged)', async () => {
    const app = setup();
    const res = await request(app).get(`/api/intro/client-slots/${TALENT_ID}`);
    expect(res.status).toBe(200);
    expect(res.body.slots).toHaveLength(1);
    expect(res.body.interviews).toBeNull();
  });
});

describe('reschedule resets the talent reminder ladder', () => {
  test('moveBookingToTime sets reminder_stage back to 0', async () => {
    setup({ bookings: [booking({ id: 'b-move', start_at: iso(20 * HOUR), reminder_stage: 2 })] });
    jest.spyOn(introSlots, 'reserveBookedSlot').mockResolvedValue({ id: 'slot-2' });
    const row = global.__fakeDb._tables.intro_bookings[0];
    await introSlots.moveBookingToTime({ ...row }, { start: iso(40 * HOUR), timeZone: 'UTC' });
    expect(global.__fakeDb._tables.intro_bookings[0].reminder_stage).toBe(0);
  });
});
