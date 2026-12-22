import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, CalendarCheck, Link as LinkIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { clientHireUrl } from '../lib/clientHireUrl';
import InterviewSteps from './InterviewSteps';

const API_BASE = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/$/, '');

async function fetchInterviews() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Not signed in');
  const resp = await fetch(`${API_BASE}/api/client/dashboard/interviews`, {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (!resp.ok) throw new Error(`Interviews request failed (${resp.status})`);
  return (await resp.json()).talents || [];
}

function statusLine({ upcoming, nextRound, completedCount, maxRounds }) {
  if (upcoming) return `Interview ${upcoming.round} is scheduled`;
  if (nextRound) return `Interview ${completedCount} completed. Would you like another one?`;
  return `All ${maxRounds} interviews completed`;
}

const button =
  'inline-flex items-center gap-2 rounded-xl px-5 py-3 font-black text-xs uppercase tracking-widest transition-colors';

/** Client dashboard: one card per talent with interviews 1–3 and what to do next. */
export default function ClientInterviewsSection({ timeZone }) {
  const [talents, setTalents] = useState(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setTalents(await fetchInterviews());
      setFailed(false);
    } catch (err) {
      console.warn('[client interviews]', err?.message || err);
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    load();
    // An interview may have been booked or finished while this tab was in the background.
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  if (!talents && !failed) return null;

  return (
    <section
      className="my-10 rounded-[2rem] border-2 border-gray-200 bg-gray-50 p-5 md:p-8"
      aria-labelledby="client-interviews-title"
    >
      <div className="flex items-start gap-4 mb-6">
        <div className="w-10 h-10 shrink-0 rounded-2xl bg-red flex items-center justify-center text-white">
          <CalendarCheck size={18} />
        </div>
        <div>
          <h2 id="client-interviews-title" className="text-xl md:text-2xl font-black text-black tracking-tight">
            Your interviews
          </h2>
          <p className="text-gray-600 text-sm font-medium mt-1">
            Up to 3 interviews with each talent, one at a time. Hire whenever you have decided.
          </p>
        </div>
      </div>

      {!talents ? (
        <div className="bg-white border border-gray-200 rounded-2xl p-5 text-sm font-semibold text-gray-700">
          We could not load your interviews.{' '}
          <button type="button" onClick={load} className="font-black text-red hover:underline">
            Try again
          </button>
        </div>
      ) : talents.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-2xl p-5 text-sm font-semibold text-gray-700">
          No interviews yet.{' '}
          <Link to="/talent" className="font-black text-red hover:underline">
            Browse talent
          </Link>{' '}
          to book your first one.
        </div>
      ) : (
        <div className="space-y-3">
          {talents.map(({ talentId, talentName, interviews }) => (
            <article key={talentId} className="bg-white border border-gray-200 rounded-2xl shadow-sm p-5 md:p-6">
              <h3 className="text-lg font-black text-black">{talentName || 'Your talent'}</h3>
              <p className="text-gray-600 text-sm font-semibold mt-1 mb-4">{statusLine(interviews)}</p>

              <InterviewSteps interviews={interviews} clientTimeZone={timeZone} compact />

              <div className="mt-4 flex flex-wrap gap-3">
                {interviews.upcoming?.meetingUrl && (
                  <a
                    href={interviews.upcoming.meetingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`${button} bg-red text-white hover:bg-[#c41e1e]`}
                  >
                    Open meeting <LinkIcon size={14} />
                  </a>
                )}
                {interviews.nextRound && (
                  <Link
                    to={`/request-intro?id=${encodeURIComponent(talentId)}`}
                    className={`${button} bg-red text-white hover:bg-[#c41e1e]`}
                  >
                    Book interview {interviews.nextRound} <ArrowRight size={14} />
                  </Link>
                )}
                <Link
                  to={clientHireUrl({ talentId, talentName })}
                  className={`${button} bg-black text-white hover:bg-red`}
                >
                  Hire {talentName || 'talent'} <ArrowRight size={14} />
                </Link>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
