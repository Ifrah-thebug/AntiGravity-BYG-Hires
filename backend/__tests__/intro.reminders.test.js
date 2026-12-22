/**
 * Talent interview reminders (24h, 12h, 6h, 1h, 15 min before) — stage logic, job, email copy.
 */
const { createFakeSupabase } = require('./helpers/fakeSupabase');

jest.mock('../src/middleware/requireAdmin', () => ({
  supabaseAdmin: null,
  requireAdmin: (req, res, next) => next(),
}));

const {
  pickReminderStage,
  runIntroReminders,
  resolveCompanyName,
} = require('../src/services/introReminderService');
const { buildInterviewReminderEmailHtml, formatInterviewDateTime } = require('../src/services/resendEmailService');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = Date.parse('2026-12-22T10:00:00Z');
const at = (ms) => new Date(NOW + ms).toISOString();

function row(overrides = {}) {
  return {
    id: 'b1',
    talent_id: 'talent-1',
    client_id: 'client-1',
    title: 'Intro Interview · Round 1',
    start_at: at(23 * HOUR),
    meeting_url: 'https://meet.example/abc',
    company: 'Acme Corp',
    guest_name: 'Jane Client',
    created_at: at(-3 * 24 * HOUR),
    reminder_stage: 0,
    status: 'confirmed',
    ...overrides,
  };
}

describe('pickReminderStage', () => {
  test.each([
    [25 * HOUR, null],
    [23 * HOUR, 1],
    [11 * HOUR, 2],
    [5 * HOUR, 3],
    [50 * MIN, 4],
    [10 * MIN, 5],
  ])('interview in %i ms → stage %p', (until, stage) => {
    const pick = pickReminderStage(row({ start_at: at(until) }), NOW);
    expect(pick ? pick.stage : null).toBe(stage);
  });

  test('already sent stage is not sent again', () => {
    expect(pickReminderStage(row({ reminder_stage: 1 }), NOW)).toBeNull();
  });

  test('cron missed several stages → only the latest due one', () => {
    expect(pickReminderStage(row({ start_at: at(50 * MIN), reminder_stage: 1 }), NOW).stage).toBe(4);
  });

  test('booked inside a window → that stage is marked but not emailed', () => {
    const pick = pickReminderStage(row({ start_at: at(20 * HOUR), created_at: at(-10 * MIN) }), NOW);
    expect(pick).toMatchObject({ stage: 1, send: false });
  });

  test('past interviews get nothing', () => {
    expect(pickReminderStage(row({ start_at: at(-MIN) }), NOW)).toBeNull();
  });

  test('reschedule offer only on 24h/12h/6h reminders', () => {
    expect(pickReminderStage(row({ start_at: at(5 * HOUR) }), NOW).includeReschedule).toBe(true);
    expect(pickReminderStage(row({ start_at: at(50 * MIN) }), NOW).includeReschedule).toBe(false);
    expect(pickReminderStage(row({ start_at: at(10 * MIN) }), NOW).includeReschedule).toBe(false);
  });
});

describe('runIntroReminders', () => {
  function db(bookings, extra = {}) {
    return createFakeSupabase({
      tables: {
        intro_bookings: bookings,
        profiles: [{ id: 'talent-1', name: 'Ali Khan', email: 'ali@example.com', scheduling_timezone: 'Asia/Karachi' }],
        clients: [{ id: 'client-1', name: 'Jane Client', company: 'Acme From Clients' }],
      },
      ...extra,
    });
  }

  test('sends once to the talent with system data, then not again', async () => {
    const supabase = db([row()]);
    const sendEmail = jest.fn().mockResolvedValue({ id: 'x' });

    const first = await runIntroReminders({ supabase, sendEmail, now: NOW, delayMs: 0 });
    expect(first).toMatchObject({ sent: 1, failed: 0 });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ali@example.com',
        talentName: 'Ali Khan',
        companyName: 'Acme Corp',
        startIso: at(23 * HOUR),
        timeZone: 'Asia/Karachi',
        meetingUrl: 'https://meet.example/abc',
        includeReschedule: true,
      })
    );
    expect(supabase._tables.intro_bookings[0].reminder_stage).toBe(1);

    const second = await runIntroReminders({ supabase, sendEmail, now: NOW + 5 * MIN, delayMs: 0 });
    expect(second.sent).toBe(0);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  test('walks the full ladder 24h → 15m', async () => {
    const supabase = db([row({ start_at: at(24 * HOUR) })]);
    const sendEmail = jest.fn().mockResolvedValue({});
    for (const t of [0, 12 * HOUR, 18 * HOUR, 23 * HOUR, 23 * HOUR + 45 * MIN]) {
      await runIntroReminders({ supabase, sendEmail, now: NOW + t, delayMs: 0 });
    }
    expect(sendEmail.mock.calls.map((c) => c[0].startsInLabel)).toEqual([
      'in about 24 hours',
      'in about 12 hours',
      'in about 6 hours',
      'in about 1 hour',
      'in about 15 minutes',
    ]);
  });

  test('skips cancelled interviews and HR screening calls', async () => {
    const supabase = db([
      row({ id: 'c', status: 'cancelled' }),
      row({ id: 's', title: 'BYG screening call' }),
    ]);
    const sendEmail = jest.fn();
    const res = await runIntroReminders({ supabase, sendEmail, now: NOW, delayMs: 0 });
    expect(res.checked).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test('a failed send is retried on the next run', async () => {
    const supabase = db([row()]);
    const sendEmail = jest.fn().mockRejectedValueOnce(new Error('resend down')).mockResolvedValue({});
    const first = await runIntroReminders({ supabase, sendEmail, now: NOW, delayMs: 0 });
    expect(first.failed).toBe(1);
    expect(supabase._tables.intro_bookings[0].reminder_stage).toBe(0);
    const second = await runIntroReminders({ supabase, sendEmail, now: NOW + 5 * MIN, delayMs: 0 });
    expect(second.sent).toBe(1);
  });

  test('before the migration → reports migration_not_run, sends nothing', async () => {
    const supabase = db([row()], { missingColumns: ['reminder_stage'] });
    const sendEmail = jest.fn();
    const res = await runIntroReminders({ supabase, sendEmail, now: NOW, delayMs: 0 });
    expect(res).toMatchObject({ ok: false, reason: 'migration_not_run' });
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('resolveCompanyName', () => {
  test('booking company, then client company, then client name', () => {
    expect(resolveCompanyName({ company: 'Acme' }, { company: 'Other' })).toBe('Acme');
    expect(resolveCompanyName({ company: '' }, { company: 'Other' })).toBe('Other');
    expect(resolveCompanyName({ guest_name: 'Jane' }, null)).toBe('Jane');
  });
});

describe('reminder email', () => {
  const base = {
    talentName: 'Ali Khan',
    companyName: 'Acme Corp',
    dateLabel: 'Wednesday, December 23, 2026',
    timeLabel: '3:00 PM (Pakistan Standard Time)',
    meetingUrl: 'https://meet.example/abc',
    portalUrl: 'https://app.example/portal',
  };

  test('matches the approved copy', () => {
    const html = buildInterviewReminderEmailHtml({ ...base, includeReschedule: true });
    expect(html).toContain('Hi Ali Khan,');
    expect(html).toContain('upcoming interview with <strong>Acme Corp</strong>');
    expect(html).toContain('Wednesday, December 23, 2026');
    expect(html).toContain('3:00 PM (Pakistan Standard Time)');
    expect(html).toContain('https://meet.example/abc');
    expect(html).toContain('log in to your BYG Hires portal');
    expect(html).toContain('reschedule your interview to another day');
    expect(html).toContain('Best regards,<br/>HR BYG Hires');
    expect(html).not.toMatch(/monday/i);
  });

  test('booking confirmation uses the same template with a confirmed opening', () => {
    const html = buildInterviewReminderEmailHtml({ ...base, includeReschedule: true, confirmed: true });
    expect(html).toContain('Your interview with <strong>Acme Corp</strong> is confirmed.');
    expect(html).not.toContain('friendly reminder');
    expect(html).toContain('log in to your BYG Hires portal');
  });

  test('1h / 15m reminders leave out the reschedule offer', () => {
    const html = buildInterviewReminderEmailHtml({ ...base, includeReschedule: false });
    expect(html).not.toContain('reschedule');
  });

  test('escapes names', () => {
    const html = buildInterviewReminderEmailHtml({ ...base, talentName: '<b>x</b>', includeReschedule: false });
    expect(html).toContain('Hi &lt;b&gt;x&lt;/b&gt;,');
  });

  test('subject matches the template, on one line', () => {
    const { buildInterviewSubject } = require('../src/services/resendEmailService');
    expect(buildInterviewSubject('Interview Reminder', 'Acme\r\nCorp')).toBe('Interview Reminder: Acme Corp');
  });

  test('formats date and time in the talent timezone', () => {
    const { dateLabel, timeLabel } = formatInterviewDateTime('2026-12-23T10:00:00Z', 'Asia/Karachi');
    expect(dateLabel).toBe('Wednesday, December 23, 2026');
    expect(timeLabel).toMatch(/^3:00\sPM \(/);
  });
});
