import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Calendar, CheckCircle2, Loader2, User } from 'lucide-react';
import {
  formatIntroWeekday,
  formatIntroDate,
  formatIntroTime,
  formatIntroSlotSummary,
} from '../lib/clientSchedulingTimezone';
import { useClientSchedulingTimezone } from '../hooks/useClientSchedulingTimezone';

const API_BASE = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/$/, '');

async function parseApiJson(resp) {
  const text = await resp.text();
  if (text.trim().startsWith('<')) {
    throw new Error('Scheduling server is unavailable. Restart the backend and try again.');
  }
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new Error('Invalid response from scheduling server.');
  }
}

/** Turn API errors into plain English (no JSON blobs). */
function messageFromApi(data, fallback) {
  if (!data) return fallback;
  const code = data.code;
  const err = typeof data.error === 'string' ? data.error : '';

  if (code === 'CLIENT_TALENT_ALREADY_BOOKED') {
    return err || 'You already have an intro scheduled with this talent.';
  }
  if (code === 'SLOT_UNAVAILABLE' || code === 'SLOT_NOT_FOUND') {
    return err || 'That time is no longer available. Please pick another.';
  }
  if (code === 'DAY_BOOKED') {
    return err || 'This talent already has an intro that day. Choose another date.';
  }
  if (code === 'HR_OR_TALENT_BUSY') {
    return err || 'That time is no longer available with our team. Pick another slot.';
  }
  if (err) return err;
  if (typeof data.message === 'string') return data.message;
  return fallback;
}

function ExistingIntroPanel({
  booking,
  talentId,
  talentName,
  isRepeatVisit,
  syncNotice,
  clientTimeZone,
  activation,
  isLoggedInClient = false,
  interviews = null,
}) {
  const summary = formatIntroSlotSummary(booking.start, clientTimeZone);
  const hireHref = talentId
    ? `/client/workforce?hire=${encodeURIComponent(talentId)}&name=${encodeURIComponent(talentName || '')}`
    : '/client/workforce';
  const round = Number(booking.round) || 1;
  const maxRounds = Number(interviews?.maxRounds) || 3;
  const label = `Interview ${round}`;

  return (
    <div className="py-10 sm:py-16 px-4 sm:px-8 text-center max-w-md mx-auto">
      <CheckCircle2 size={40} className="text-amber-500 mx-auto mb-4" />
      {syncNotice?.type === 'rescheduled' && (
        <p className="text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 mb-4 font-medium">
          {syncNotice.message}
        </p>
      )}
      <h4 className="font-black text-lg mb-2 text-gray-900">
        {isRepeatVisit ? `${label} is scheduled` : `${label} booked`}
      </h4>
      <p className="text-sm text-gray-600 font-medium mb-3 leading-relaxed">
        {isRepeatVisit ? (
          <>
            {label} with <span className="font-bold text-black">{talentName}</span> is already on
            your calendar.
          </>
        ) : (
          <>{label} with <span className="font-bold text-black">{talentName}</span> is confirmed.</>
        )}
        {round < maxRounds && (
          <> If you want another interview, you can book interview {round + 1} after this one.</>
        )}
      </p>
      <p className="text-sm font-bold text-gray-800">{summary.dayLine}</p>
      <p className="text-sm text-red font-black mt-1">{summary.timeLine}</p>
      <p className="text-[10px] text-gray-400 mt-2">Shown in your local time</p>
      {booking.meetingUrl && (
        <a
          href={booking.meetingUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block mt-5 text-sm font-bold text-red hover:underline"
        >
          Open meeting link
        </a>
      )}
      <p className="text-[11px] text-gray-400 mt-5">
        Check your email ({booking.guestEmail || 'your inbox'}) for the Cal.com calendar invite.
      </p>
      {!isLoggedInClient && activation?.sent && (
        <p className="text-[11px] text-gray-700 bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 mt-4 font-semibold leading-relaxed">
          {isRepeatVisit ? 'We sent another ' : 'We also sent a '}
          <span className="font-black text-black">client portal activation</span> email to{' '}
          {booking.guestEmail || 'your inbox'}. Click the link to set your password.
        </p>
      )}
      {!isLoggedInClient && activation?.reason === 'already_active' && (
        <p className="text-[11px] text-gray-500 mt-4">
          Your client account is already active.{' '}
          <a href="/login" className="font-bold text-red hover:underline">
            Log in here
          </a>
          .
        </p>
      )}
      {isLoggedInClient && (
        <div className="mt-6 space-y-3">
          <p className="text-[11px] text-gray-500">
            After the call, hire here to start the BYG contract — salary, sign, invoice.
          </p>
          <a
            href={hireHref}
            className="inline-flex items-center justify-center w-full rounded-xl bg-black text-white px-5 py-3.5 text-xs font-black uppercase tracking-widest hover:bg-red transition-colors"
          >
            Hire {talentName || 'this talent'}
          </a>
          <p className="text-[11px] text-gray-500">
            Or open your{' '}
            <a href="/client" className="font-bold text-red hover:underline">
              client dashboard
            </a>
            .
          </p>
        </div>
      )}
    </div>
  );
}

export default function IntroSlotPicker({
  talentId,
  talentName = 'this talent',
  guestName: guestNameProp = '',
  guestEmail: guestEmailProp = '',
  guestCompany = '',
  identityLocked = false,
  isLoggedInClient = false,
  bookingTitle = 'Intro Interview',
  /** Called with (interviews, clientTimeZone) so the page can show the interview steps. */
  onInterviewsChange,
  onBooked,
}) {
  const { timeZone: clientTimeZone, timeZoneLabel } = useClientSchedulingTimezone();

  const [slots, setSlots] = useState([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedSlotId, setSelectedSlotId] = useState('');
  const [selectedDayKey, setSelectedDayKey] = useState('');
  const [booking, setBooking] = useState(false);
  const [existingIntro, setExistingIntro] = useState(null);
  const [syncNotice, setSyncNotice] = useState(null);
  const [justBooked, setJustBooked] = useState(null);
  const [activationInfo, setActivationInfo] = useState(null);
  const [guestName, setGuestName] = useState(guestNameProp);
  const [guestEmail, setGuestEmail] = useState(guestEmailProp);
  const [checkedEmail, setCheckedEmail] = useState('');
  /** Interview steps for this client + talent ({ maxRounds, rounds, nextRound }) from the API. */
  const [interviews, setInterviews] = useState(null);
  /** No-slots reason from the API: MAX_ROUNDS_REACHED | ROUNDS_NOT_ENABLED. */
  const [blockedNotice, setBlockedNotice] = useState(null);
  const nextRound = Number(interviews?.nextRound) || 1;

  useEffect(() => {
    onInterviewsChange?.(interviews, clientTimeZone);
  }, [interviews, clientTimeZone, onInterviewsChange]);

  const normalizedGuestEmail = useMemo(
    () => guestEmail.trim().toLowerCase(),
    [guestEmail]
  );

  const emailPendingCheck =
    Boolean(normalizedGuestEmail && normalizedGuestEmail.includes('@')) &&
    normalizedGuestEmail !== checkedEmail;

  const selectedSlot = useMemo(
    () => slots.find((s) => s.id === selectedSlotId) || null,
    [slots, selectedSlotId]
  );

  /** Slots grouped by calendar day in the client's timezone. */
  const slotsByDay = useMemo(() => {
    const keyFmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: clientTimeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const map = new Map();
    for (const slot of [...slots].sort((a, b) => new Date(a.start) - new Date(b.start))) {
      const key = keyFmt.format(new Date(slot.start));
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(slot);
    }
    return [...map.entries()].map(([key, daySlots]) => ({ key, slots: daySlots }));
  }, [slots, clientTimeZone]);

  /** One day is shown at a time; falls back to the first day with free times. */
  const activeDay = slotsByDay.find((d) => d.key === selectedDayKey) || slotsByDay[0] || null;

  useEffect(() => {
    setGuestName(guestNameProp);
    setGuestEmail(guestEmailProp);
  }, [guestNameProp, guestEmailProp]);

  useEffect(() => {
    const em = normalizedGuestEmail;
    if (!em || !em.includes('@')) {
      setCheckedEmail('');
      setExistingIntro(null);
      setInterviews(null);
      setBlockedNotice(null);
      setSyncNotice(null);
      setSlots([]);
      setSlotsLoading(false);
      return undefined;
    }

    if (identityLocked) {
      setCheckedEmail(em);
      return undefined;
    }

    const timer = setTimeout(() => {
      setCheckedEmail(em);
    }, 500);
    return () => clearTimeout(timer);
  }, [normalizedGuestEmail, identityLocked]);

  const loadSlots = useCallback(
    async ({ silent = false } = {}) => {
      if (!talentId) return;
      try {
        if (!silent) setSlotsLoading(true);
        setError('');
        const params = new URLSearchParams();
        if (checkedEmail) params.set('clientEmail', checkedEmail);
        params.set('timeZone', clientTimeZone);
        const qs = `?${params.toString()}`;
        const resp = await fetch(
          `${API_BASE}/api/intro/client-slots/${encodeURIComponent(talentId)}${qs}`
        );
        const data = await parseApiJson(resp);
        if (!resp.ok) {
          throw new Error(messageFromApi(data, 'Could not load availability'));
        }

        setInterviews(data.interviews || null);
        setBlockedNotice(
          data.code === 'MAX_ROUNDS_REACHED' || data.code === 'ROUNDS_NOT_ENABLED'
            ? { code: data.code, message: data.message || '' }
            : null
        );

        if (data.existingBooking) {
          setExistingIntro(data.existingBooking);
          setSyncNotice(data.syncNotice || null);
          setJustBooked(null);
          setSlots([]);
          setSelectedSlotId('');
          return;
        }

        setExistingIntro(null);
        setSyncNotice(data.syncNotice || null);
        const nextSlots = data.slots || [];
        setSlots(nextSlots);
        setSelectedSlotId((prev) =>
          prev && nextSlots.some((s) => s.id === prev) ? prev : ''
        );
      } catch (err) {
        setError(err.message || 'Could not load slots');
        setSlots([]);
      } finally {
        if (!silent) setSlotsLoading(false);
      }
    },
    [talentId, checkedEmail, clientTimeZone]
  );

  useEffect(() => {
    if (!talentId || !checkedEmail) return;
    loadSlots({ silent: false });
  }, [talentId, checkedEmail, loadSlots]);

  function selectDay(dayKey) {
    if (dayKey === activeDay?.key) return;
    setSelectedDayKey(dayKey);
    // Never leave a time selected on a day that is no longer visible.
    setSelectedSlotId('');
  }

  function selectSlot(slot) {
    if (!guestEmail.trim() || !guestEmail.includes('@')) {
      setError('Enter your work email before choosing a time.');
      return;
    }
    setError('');
    setSelectedSlotId(slot.id);
  }

  async function confirmBooking() {
    if (!selectedSlotId || !guestName.trim() || !guestEmail.trim()) return;
    if (emailPendingCheck) {
      setError('Still checking your email — wait a moment, then confirm again.');
      return;
    }
    if (normalizedGuestEmail !== checkedEmail) {
      setError('Email changed — wait for times to reload for this address.');
      return;
    }
    try {
      setBooking(true);
      setError('');
      const resp = await fetch(`${API_BASE}/api/intro/book`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Auto slots: id is the ISO start time; send it explicitly as `start`.
          start: selectedSlot?.start || selectedSlotId,
          slotId: selectedSlotId,
          talentId,
          name: guestName.trim(),
          email: guestEmail.trim(),
          company: guestCompany.trim() || undefined,
          clientTimeZone,
        }),
      });
      const data = await parseApiJson(resp);

      if (resp.status === 409 && data?.booking) {
        setExistingIntro(data.booking);
        if (data.interviews) setInterviews(data.interviews);
        setJustBooked(null);
        setActivationInfo(data.activation || null);
        setError('');
        return;
      }

      if (!resp.ok) {
        throw new Error(messageFromApi(data, 'Booking failed'));
      }

      const bookedRound = Number(data.booking?.round) || nextRound;
      setInterviews((prev) => {
        const base = prev || { maxRounds: 3, rounds: [] };
        const rounds = [
          ...(base.rounds || []).filter((r) => Number(r.round) !== bookedRound),
          { ...data.booking, round: bookedRound, state: 'upcoming' },
        ].sort((a, b) => a.round - b.round);
        return { ...base, rounds, upcoming: rounds.find((r) => r.round === bookedRound), nextRound: null };
      });
      setJustBooked({ ...data.booking, round: bookedRound });
      setActivationInfo(data.activation || null);
      setExistingIntro(null);
      onBooked?.(data.booking);
    } catch (err) {
      setError(err.message || 'Could not complete booking');
      await loadSlots({ silent: true });
    } finally {
      setBooking(false);
    }
  }

  if (existingIntro) {
    return (
      <ExistingIntroPanel
        booking={existingIntro}
        talentId={talentId}
        talentName={talentName}
        isRepeatVisit
        syncNotice={syncNotice}
        clientTimeZone={clientTimeZone}
        activation={activationInfo}
        isLoggedInClient={isLoggedInClient}
        interviews={interviews}
      />
    );
  }

  if (justBooked) {
    return (
      <ExistingIntroPanel
        booking={justBooked}
        talentId={talentId}
        talentName={talentName}
        isRepeatVisit={false}
        clientTimeZone={clientTimeZone}
        activation={activationInfo}
        isLoggedInClient={isLoggedInClient}
        interviews={interviews}
      />
    );
  }

  const canConfirm =
    selectedSlotId &&
    guestName.trim() &&
    guestEmail.trim().includes('@') &&
    !booking &&
    !emailPendingCheck &&
    normalizedGuestEmail === checkedEmail;

  const confirmBar = checkedEmail && !slotsLoading && slots.length > 0 && (
    <div className="fixed bottom-0 left-0 right-0 z-40 sm:static sm:z-auto bg-white border-t border-gray-200 shadow-[0_-8px_30px_rgba(0,0,0,0.08)] sm:shadow-none sm:border-0 px-4 py-3 sm:px-0 sm:py-0 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-0">
      {selectedSlot && (
        <p className="text-[11px] text-gray-600 font-medium mb-2 sm:mb-4 sm:bg-gray-50 sm:border sm:border-gray-100 sm:rounded-xl sm:px-4 sm:py-3 leading-snug">
          <span className="sm:hidden font-black text-gray-900 block mb-0.5">Selected time</span>
          <span className="font-bold text-gray-900">
            {formatIntroWeekday(selectedSlot.start, clientTimeZone)},{' '}
            {formatIntroDate(selectedSlot.start, clientTimeZone)} ·{' '}
            {formatIntroTime(selectedSlot.start, clientTimeZone)}
          </span>
          <span className="hidden sm:inline"> ({timeZoneLabel})</span>
        </p>
      )}
      {error && (
        <p className="text-xs text-red-600 font-medium mb-2 sm:mb-4">{error}</p>
      )}
      <button
        type="button"
        disabled={!canConfirm}
        onClick={confirmBooking}
        className="w-full min-h-[44px] px-8 py-3.5 sm:py-4 bg-black hover:bg-red disabled:opacity-40 disabled:cursor-not-allowed text-white font-black text-xs uppercase tracking-widest rounded-xl transition-colors flex items-center justify-center gap-2"
      >
        {booking ? (
          <>
            <Loader2 size={16} className="animate-spin" />
            Booking…
          </>
        ) : nextRound > 1 ? (
          `Confirm interview ${nextRound}`
        ) : (
          'Confirm intro call'
        )}
      </button>
    </div>
  );

  return (
    <div className={`p-4 sm:p-6 md:p-8 ${confirmBar ? 'pb-36 sm:pb-8' : ''}`}>
      <p className="text-[11px] text-gray-500 font-semibold mb-4">
        {identityLocked ? (
          <>
            Pick a time in <span className="text-gray-700">{timeZoneLabel}</span> (your local time).
            HR and the talent must both be free.
          </>
        ) : (
          <>
            Enter your details, then pick a time in{' '}
            <span className="text-gray-700">{timeZoneLabel}</span> (your local time). HR and the talent
            must both be free.
          </>
        )}
      </p>

      {identityLocked ? (
        <div className="flex items-start gap-3 bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 mb-6">
          <div className="w-9 h-9 rounded-lg bg-white border border-gray-200 flex items-center justify-center shrink-0">
            <User size={16} className="text-gray-500" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-0.5">
              Booking as
            </p>
            <p className="text-sm font-black text-gray-900 truncate">
              {guestName.trim() || 'Client'}
            </p>
            <p className="text-xs text-gray-600 font-medium truncate">{guestEmail}</p>
            {guestCompany.trim() && (
              <p className="text-[11px] text-gray-500 font-medium mt-0.5 truncate">
                {guestCompany.trim()}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6">
          <div>
            <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">
              Your name
            </label>
            <input
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              className="w-full px-4 py-3 border border-gray-200 rounded-xl text-base sm:text-sm font-bold"
              placeholder="Full name"
            />
          </div>
          <div>
            <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">
              Work email
            </label>
            <input
              type="email"
              value={guestEmail}
              onChange={(e) => {
                setGuestEmail(e.target.value);
                setSelectedSlotId('');
                setJustBooked(null);
                setExistingIntro(null);
                setActivationInfo(null);
                setSlots([]);
                setSyncNotice(null);
                setInterviews(null);
                setBlockedNotice(null);
              }}
              className="w-full px-4 py-3 border border-gray-200 rounded-xl text-base sm:text-sm font-bold"
              placeholder="you@company.com"
            />
          </div>
        </div>
      )}

      {isLoggedInClient && checkedEmail && !slotsLoading && !blockedNotice && nextRound > 1 && (
        <div className="bg-green-50 border border-green-200 rounded-xl px-4 py-4 mb-6" role="status">
          <p className="flex items-center gap-2 font-black text-sm text-green-900">
            <CheckCircle2 size={18} className="text-green-600 shrink-0" />
            Interview {nextRound - 1} completed
          </p>
          <p className="text-xs text-green-900 font-medium mt-1.5 leading-relaxed">
            Would you like {nextRound === 2 ? 'a second' : 'a third'} interview with{' '}
            {talentName || 'this talent'}? Pick a time below. If you have already decided, you can hire now.
          </p>
          <a
            href={`/client/workforce?hire=${encodeURIComponent(talentId)}&name=${encodeURIComponent(talentName || '')}`}
            className="inline-flex items-center justify-center mt-3 rounded-lg bg-black text-white px-4 py-2.5 text-[11px] font-black uppercase tracking-widest hover:bg-red transition-colors"
          >
            Hire {talentName || 'this talent'}
          </a>
        </div>
      )}

      {checkedEmail && !slotsLoading && blockedNotice && (
        <div className="py-8 text-center mb-4" role="status">
          <CheckCircle2 size={28} className="text-green-500 mx-auto mb-2" />
          <p className="font-black text-sm text-gray-900">
            {blockedNotice.code === 'MAX_ROUNDS_REACHED' ? 'All interviews completed' : 'Next interview unavailable'}
          </p>
          <p className="text-xs text-gray-500 mt-1 max-w-sm mx-auto">{blockedNotice.message}</p>
          {isLoggedInClient && blockedNotice.code === 'MAX_ROUNDS_REACHED' && (
            <a
              href={`/client/workforce?hire=${encodeURIComponent(talentId)}&name=${encodeURIComponent(talentName || '')}`}
              className="inline-flex items-center justify-center mt-5 rounded-xl bg-black text-white px-5 py-3 text-xs font-black uppercase tracking-widest hover:bg-red transition-colors"
            >
              Hire {talentName || 'this talent'}
            </a>
          )}
        </div>
      )}

      {!identityLocked && !checkedEmail && (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4">
          Enter your work email below to load available times and check for an existing intro with this
          talent.
        </p>
      )}

      {!identityLocked && emailPendingCheck && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4">
          Checking <span className="font-bold">{normalizedGuestEmail}</span> for an existing intro…
        </p>
      )}

      {checkedEmail && syncNotice?.type === 'cancelled' && !slotsLoading && (
        <div
          className="text-sm text-amber-900 bg-amber-50 border border-amber-300 rounded-xl px-4 py-3 mb-4"
          role="status"
        >
          <p className="font-black text-amber-950 mb-1">Previous intro cancelled</p>
          <p className="text-xs font-medium leading-relaxed">{syncNotice.message}</p>
        </div>
      )}

      {checkedEmail && slotsLoading && (
        <div className="flex items-center gap-2 py-10 sm:py-8 justify-center mb-4 min-h-[120px]">
          <Loader2 size={18} className="text-red animate-spin" />
          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">
            Checking times with HR and talent…
          </p>
        </div>
      )}

      {checkedEmail && error && !slotsLoading && !slots.length && (
        <p className="text-xs text-red-600 font-medium mb-4">{error}</p>
      )}

      {checkedEmail && !slotsLoading && !slots.length && !error && !blockedNotice && (
        <div className="py-8 text-center mb-4">
          <Calendar size={28} className="text-gray-300 mx-auto mb-2" />
          <p className="font-black text-sm text-gray-900">No intro times available</p>
          <p className="text-xs text-gray-500 mt-1 max-w-sm mx-auto">
            This talent and our team have no shared free time in the next 15 days, or those days are
            fully booked. Try again later.
          </p>
        </div>
      )}

      {checkedEmail && !slotsLoading && activeDay && (
        <div className="space-y-4 mb-4 sm:mb-6">
          <div>
            <p className="text-xs font-black text-gray-900 mb-2.5">Choose a day</p>
            <div className="grid grid-cols-4 sm:grid-cols-6 gap-2" role="group" aria-label="Choose a day">
              {slotsByDay.map((day) => {
                const active = day.key === activeDay.key;
                const start = day.slots[0].start;
                return (
                  <button
                    key={day.key}
                    type="button"
                    aria-pressed={active}
                    aria-label={`${formatIntroWeekday(start, clientTimeZone)}, ${formatIntroDate(start, clientTimeZone)}`}
                    onClick={() => selectDay(day.key)}
                    className={`min-h-[52px] rounded-xl border-2 px-1 py-2 text-center transition-colors ${
                      active
                        ? 'border-black bg-black text-white'
                        : 'border-gray-100 bg-white text-gray-800 hover:border-gray-300'
                    }`}
                  >
                    <span className={`block text-[11px] font-semibold ${active ? 'text-white/70' : 'text-gray-500'}`}>
                      {formatIntroWeekday(start, clientTimeZone).slice(0, 3)}
                    </span>
                    <span className="block text-sm font-black whitespace-nowrap">
                      {formatIntroDate(start, clientTimeZone).split(',')[0]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="rounded-xl sm:rounded-2xl border border-gray-100 bg-gray-50/70 p-3 sm:p-4">
            <p className="text-xs font-black text-gray-900 mb-2.5">
              {formatIntroWeekday(activeDay.slots[0].start, clientTimeZone)}
              <span className="text-gray-500 font-medium">
                {' · '}
                {formatIntroDate(activeDay.slots[0].start, clientTimeZone)}
              </span>
            </p>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {activeDay.slots.map((slot) => {
                const active = selectedSlotId === slot.id;
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectSlot(slot)}
                    className={`min-h-[44px] rounded-xl border-2 px-1 sm:px-3 py-2 text-sm font-bold transition-all ${
                      active
                        ? 'border-red bg-red/5 text-red shadow-md'
                        : 'border-gray-100 bg-white text-gray-800 hover:border-gray-300'
                    }`}
                  >
                    {formatIntroTime(slot.start, clientTimeZone)}
                  </button>
                );
              })}
            </div>
          </div>
          <p className="text-[10px] text-gray-400 uppercase tracking-wide">
            30 min · {bookingTitle}
          </p>
        </div>
      )}

      {/* LEGACY (published intro slots): flat card grid, one card per published slot.
      {checkedEmail && !slotsLoading && slots.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3 mb-4 sm:mb-6">
          {slots.map((slot) => {
            const active = selectedSlotId === slot.id;
            return (
              <button
                key={slot.id}
                type="button"
                onClick={() => selectSlot(slot)}
                className={`text-left border-2 rounded-xl sm:rounded-2xl p-3.5 sm:p-4 transition-all min-h-[44px] ${
                  active
                    ? 'border-red bg-red/5 shadow-md'
                    : 'border-gray-100 hover:border-gray-300 bg-white'
                }`}
              >
                <div className="font-black text-sm text-gray-900">
                  {formatIntroWeekday(slot.start, clientTimeZone)}
                </div>
                <div className="text-xs text-gray-500 font-medium mt-0.5">
                  {formatIntroDate(slot.start, clientTimeZone)}
                </div>
                <div className={`mt-2 text-sm font-bold ${active ? 'text-red' : 'text-gray-800'}`}>
                  {formatIntroTime(slot.start, clientTimeZone)}
                </div>
                <div className="text-[10px] text-gray-400 mt-1 uppercase tracking-wide">
                  30 min · {bookingTitle}
                </div>
              </button>
            );
          })}
        </div>
      )}
      END LEGACY */}

      {confirmBar}
    </div>
  );
}
