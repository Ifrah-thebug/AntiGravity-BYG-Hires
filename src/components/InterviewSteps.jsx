import React from 'react';
import { CheckCircle2, CalendarClock, Circle } from 'lucide-react';
import { formatIntroDate, formatIntroTime } from '../lib/clientSchedulingTimezone';

/**
 * Interview steps for one client + talent (up to `maxRounds`, usually 3).
 * `interviews` comes from GET /api/intro/client-slots: { maxRounds, rounds[], nextRound }.
 * Every round is optional — the client stops whenever they have decided.
 * `compact`: steps side by side without the heading and note (client dashboard cards).
 */
export default function InterviewSteps({ interviews, clientTimeZone, compact = false }) {
  if (!interviews) return null;
  const maxRounds = Number(interviews.maxRounds) || 3;
  const byRound = new Map((interviews.rounds || []).map((r) => [Number(r.round), r]));

  const steps = Array.from({ length: maxRounds }, (_, i) => {
    const round = i + 1;
    const booking = byRound.get(round);
    if (booking?.state === 'completed') {
      return { round, kind: 'done', detail: `Done · ${formatIntroDate(booking.start, clientTimeZone)}` };
    }
    if (booking?.state === 'upcoming') {
      return {
        round,
        kind: 'scheduled',
        detail: `${formatIntroDate(booking.start, clientTimeZone)} · ${formatIntroTime(booking.start, clientTimeZone)}`,
      };
    }
    if (interviews.nextRound === round) return { round, kind: 'next', detail: 'Book now' };
    return { round, kind: 'later', detail: 'Optional' };
  });

  const styles = {
    done: { box: 'border-green-200 bg-green-50', icon: <CheckCircle2 size={16} className="text-green-600" />, label: 'text-green-800' },
    scheduled: { box: 'border-amber-300 bg-amber-50', icon: <CalendarClock size={16} className="text-amber-600" />, label: 'text-amber-900' },
    next: { box: 'border-red bg-red/5', icon: <Circle size={16} className="text-red" />, label: 'text-red' },
    later: { box: 'border-gray-100 bg-gray-50', icon: <Circle size={16} className="text-gray-300" />, label: 'text-gray-400' },
  };

  return (
    <div data-testid="interview-steps">
      {!compact && (
        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">Interview steps</p>
      )}
      <ol className={compact ? 'grid grid-cols-1 sm:grid-cols-3 gap-2' : 'space-y-2'}>
        {steps.map((s) => {
          const st = styles[s.kind];
          return (
            <li key={s.round} className={`rounded-xl border-2 px-2.5 py-2.5 sm:px-3 ${st.box}`}>
              <div className="flex items-center gap-1.5">
                {st.icon}
                <span className={`text-xs font-black ${st.label}`}>Interview {s.round}</span>
              </div>
              <p className="text-[10px] sm:text-[11px] text-gray-600 font-semibold mt-1 leading-snug">{s.detail}</p>
            </li>
          );
        })}
      </ol>
      {!compact && (
        <p className="text-[11px] text-gray-500 font-medium mt-2 leading-relaxed">
          Hold up to {maxRounds} interviews with this talent, one at a time. Stop whenever you have decided.
        </p>
      )}
    </div>
  );
}
